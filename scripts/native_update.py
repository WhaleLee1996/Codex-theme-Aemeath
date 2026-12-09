"""One native runtime, a bounded rollback archive and a crash-safe journal.

A whole old runtime is verified in a compressed checkpoint before any file is
replaced. Large files are rebuilt inside the locked transaction after unlinking
only their backed-up old copy, avoiding a second 1.7 GB installation. Personal
profiles never enter the transaction. Downgrade stops before personal first use.
"""
from pathlib import Path, PurePosixPath
import argparse,copy,hashlib,json,os,re,shutil,struct,subprocess,sys,time,uuid,zipfile
from managed_storage import LIMIT,checked_path,file_hash,inventory,read_json,reserve,write_json,remove_owned_tree,prune_cache
from managed_runtime import (ROOT,active,operation_lock,managed_launch_lock,closed,verify_runtime,
                             state as theme_state,write_state as write_theme_state,prune_old_recovery)
from stage_runtime import ApplicationArchives,Asar
from native_patches import native_replacements
from packaging_integrity import asar_header_digest,packaged_executable,integrity_resources,read_fuses
from runtime_retention import inspect_processes

HEADROOM=48_000_000

def digest(b): return hashlib.sha256(b).hexdigest()
def state(root): return read_json(root/'updates/native-state.json',{'phase':'idle'})
def save(root,value): write_json(root,root/'updates/native-state.json',value)
def safe_rel(name):
    if not isinstance(name,str) or '\\' in name or ':' in name or name.startswith('/') or any(x in ('','.','..') for x in name.split('/')): raise ValueError('Unsafe runtime path')
    return name

def closed_for_update(root,inspect=inspect_processes,offline=False):
    if not offline:return closed(root,inspect)
    # Offline maintenance touches only this project's program files. A separate
    # official app may stay open; no personal profile is opened or modified.
    runtime_parent=checked_path(root,root/'runtime').resolve()
    for process in inspect(root):
        executable=process.get('path')
        if not executable or not Path(executable).is_absolute() or Path(executable).resolve().is_relative_to(runtime_parent):
            raise ValueError('小爱运行副本仍在使用或进程来源无法确认；请完全退出小爱后再安装')


def files(folder):
    found={}
    for base,dirs,names in os.walk(folder,followlinks=False):
        for n in dirs+names:
            p=Path(base,n);s=p.lstat()
            if p.is_symlink() or getattr(s,'st_file_attributes',0)&0x400:raise ValueError('Runtime contains a reparse point')
        for n in names:
            p=Path(base,n);found[safe_rel(p.relative_to(folder).as_posix())]=p
    return found

def layout(source,replacements):
    a=Asar(source);entries=[]
    def walk(n,p=''):
        for k,v in n.get('files',{}).items():
            name=p+k
            if 'files'in v:walk(v,name+'/')
            elif 'offset'in v and not v.get('unpacked'):entries.append((name,v,int(v['offset']),v['size']))
    walk(a.header);entries.sort(key=lambda v:v[2]);names={n for n,*_ in entries}
    for n in sorted(replacements.keys()-names):entries.append((n,a.entry(n,True),0,0))
    offset=0
    for n,e,old_offset,size in entries:
        if n in replacements:
            b=replacements[n];size=len(b);block=4*1024*1024;e.clear();e.update(size=size,integrity={'algorithm':'SHA256','hash':digest(b),'blockSize':block,'blocks':[digest(b[i:i+block]) for i in range(0,size,block)]})
        e['offset']=str(offset);offset+=size
    raw=json.dumps(a.header,separators=(',',':'),ensure_ascii=False).encode();pad=(-len(raw))%4
    header=struct.pack('<4I',4,len(raw)+pad+8,len(raw)+pad+4,len(raw))+raw+bytes(pad)
    return a,entries,header,digest(raw),len(header)+offset

def chunks(source,replacements):
    a,entries,header,_,_=layout(source,replacements);yield header
    with a.path.open('rb') as stream:
        for n,_,offset,size in entries:
            if n in replacements:yield replacements[n];continue
            stream.seek(a.body_offset+offset)
            while size:
                part=stream.read(min(size,4*1024*1024))
                if not part:raise ValueError('Native archive truncated')
                yield part;size-=len(part)

def hashed_chunks(parts):
    h=hashlib.sha256();size=0
    for b in parts:h.update(b);size+=len(b)
    return h.hexdigest(),size

def adapter_for(root,app,audit):
    version=audit['packageVersion'];p=root/'adapters'/f'{version}.json'
    if p.is_file():
        a=read_json(p)
        if a.get('autoContracts')!=audit['contracts'] or a.get('archiveHeaderSha256')!=audit['archiveHeaderSha256']:raise ValueError('Official package differs from its reviewed adapter')
        return a
    # Rebind asset hashes/entry names only when ALL interface factories are identical.
    for p in sorted((root/'adapters').glob('*.json'),reverse=True):
        a=read_json(p)
        if a.get('autoContracts')==audit['contracts']:
            a=copy.deepcopy(a);a.update({k:audit[k] for k in ['packageVersion','sourceFiles','runtimeBinaries','nativePatches','archiveFiles','archiveHeaderSha256']})
            a['adapterVersion']=version+'-auto1';a['loader']['module']=audit['loader'];a['nativeUiVerified']=False
            return a
    raise ValueError('新版原生接口尚未验证，继续保留当前小爱；下次将自动检查新的适配包。')

def rebind_build(root,build,destination,adapter):
    manifest=read_json(build/'build-manifest.json');destination.mkdir()
    for item in manifest['files']:
        name=safe_rel(item['name']);source=build/name
        if '/'in name or file_hash(source)!=item['sha256'] or source.stat().st_size!=item['bytes']:raise ValueError('Theme build changed')
        shutil.copyfile(source,destination/name)
    raw=(json.dumps(adapter,ensure_ascii=False,indent=2)+'\n').encode()
    (destination/'compatibility.mjs').write_text('export const compatibility='+json.dumps(adapter,ensure_ascii=False,separators=(',',':'))+';\n',encoding='utf-8')
    manifest.update(appVersion=adapter['packageVersion'],adapterVersion=adapter['adapterVersion'],adapterSha256=digest(raw))
    manifest['files']=[{'name':i['name'],'sha256':file_hash(destination/i['name']),'bytes':(destination/i['name']).stat().st_size} for i in manifest['files']]
    write_json(root,destination/'build-manifest.json',manifest)
    return manifest

def replacements(app,build,adapter,config):
    src=ApplicationArchives(app);fixes,records=native_replacements(src,adapter);m=read_json(build/'build-manifest.json')
    config=copy.deepcopy(config);config.update(themeVersion=m['themeVersion'],adapterVersion=m['adapterVersion'])
    repl={**fixes,'.vite/build/aemeath_wish/config.json':json.dumps(config,ensure_ascii=False).encode(),'.vite/build/aemeath_wish/build-manifest.json':(build/'build-manifest.json').read_bytes()}
    for i in m['files']:
        n=i['name'];b=(build/n).read_bytes()
        if digest(b)!=i['sha256']:raise ValueError('Candidate theme changed')
        if n in ('host-main.cjs','host-storage.cjs','host-backgrounds.cjs'):repl['.vite/build/aemeath_wish/'+n]=b
        elif n.endswith(('.mjs','.css')):repl['webview/aemeath-wish/'+n]=b
    bootstrap=b'try { require("./aemeath_wish/host-main.cjs").install(require("electron"), require("./aemeath_wish/config.json")); } catch (e) { console.warn("[Aemeath Wish] Host unavailable:", e.message); }\n'
    repl['.vite/build/early-bootstrap.js']=bootstrap+src.read('.vite/build/early-bootstrap.js')
    repl['.vite/build/preload.js']=src.read('.vite/build/preload.js')+b'\n'+(build/'preload-extension.cjs').read_bytes()
    html=src.read('webview/index.html')
    if html.count(b'</body>')!=1:raise ValueError('Unknown native HTML')
    repl['webview/index.html']=html.replace(b'</body>',b'<script type="module" src="./aemeath-wish/runtime.mjs"></script>\n</body>')
    buckets={n:{} for n in src.archives}
    for n,b in repl.items():buckets[src.owner(n)][n]=b
    return src,buckets,records

def checked_folder(root,current):
    f=checked_path(root,root/current['folder'])
    if f.parent!=root/'updates/native' or read_json(f/'owner.json')!={'kind':'aemeath-native-transaction','schemaVersion':1}:raise ValueError('Native transaction folder mismatch')
    if file_hash(f/'plan.json')!=current['planSha256']:raise ValueError('Native transaction plan changed')
    return f,read_json(f/'plan.json')

def prepare(root,app,msix,build=None,audit=None):
    root=Path(root).absolute();app=Path(app).absolute();build=Path(build or root/'dist')
    with operation_lock(root):
        if state(root)['phase'] not in ('idle','stable','rolled-back'):raise ValueError('已有原生更新待处理')
        if theme_state(root)['phase'] not in ('idle','stable','rolled-back'):raise ValueError('先完成已准备的主题更新')
        runtime,old=active(root);verify_runtime(runtime)
        if audit is None:
            result=subprocess.run(['node',str(root/'scripts/native-audit.mjs'),str(app)],capture_output=True,text=True,encoding='utf-8',timeout=90)
            if result.returncode:raise ValueError(result.stderr.strip()[:500])
            audit=json.loads(result.stdout)
        adapter=adapter_for(root,app,audit)
        if tuple(map(int,adapter['packageVersion'].split('.')))<=tuple(map(int,old['appVersion'].split('.'))):raise ValueError('Native upgrade must advance the app version')
        reserve(root,8_000_000)
        f=checked_path(root,root/'updates/native'/str(uuid.uuid4()));f.mkdir(parents=True)
        write_json(root,f/'owner.json',{'kind':'aemeath-native-transaction','schemaVersion':1})
        try:
            manifest=rebind_build(root,build,f/'build',adapter);
            if tuple(map(int,manifest['themeVersion'].split('.')))<tuple(map(int,old['themeVersion'].split('.'))):raise ValueError('拒绝用旧主题覆盖现有功能')
            write_json(root,f/'adapter.json',adapter)
            config=json.loads(ApplicationArchives(runtime).read('.vite/build/aemeath_wish/config.json'))
            write_json(root,f/'config.json',config)
            src,buckets,fixes=replacements(app,f/'build',adapter,config)
            native_files=files(app);original_files=files(runtime)
            source_hashes={n:{'sha256':file_hash(p),'bytes':p.stat().st_size} for n,p in native_files.items()}
            before={n:{'sha256':file_hash(p),'bytes':p.stat().st_size} for n,p in original_files.items()}
            after=copy.deepcopy(source_hashes);packed=(app/'ChatGPT.exe').read_bytes();records=[]
            for n in src.archives:
                _,_,_,header_sha,size=layout(app/n,buckets[n]);h,total=hashed_chunks(chunks(app/n,buckets[n]));after[n]={'sha256':h,'bytes':total}
                packed,record=packaged_executable(packed,asar_header_digest(app/n),header_sha,n);records.append(record)
            (f/'ChatGPT.exe').write_bytes(packed);after['ChatGPT.exe']={'sha256':digest(packed),'bytes':len(packed)}
            stage={'themeVersion':manifest['themeVersion'],'appVersion':adapter['packageVersion'],'adapterVersion':adapter['adapterVersion'],'sourceApp':str(app),'runtime':str(runtime),'buildManifestSha256':file_hash(f/'build/build-manifest.json'),'archiveFiles':list(src.archives),'sourceFilesUnchanged':True,'nativeUiVerified':False,'nativeCompatibilityFixes':fixes,'executableFuses':read_fuses(app),'packagingIntegrity':{'archives':records,'onlyPackagingDigestChanged':True,'originalPublisherSignaturePreserved':False},'stagedExecutableSha256':digest(packed),'managedRuntime':True,'managedSchemaVersion':1}
            write_json(root,f/'aemeath-stage.json',stage);after['aemeath-stage.json']={'sha256':file_hash(f/'aemeath-stage.json'),'bytes':(f/'aemeath-stage.json').stat().st_size}
            metadata={n:read_json(root/n) for n in ['runtime/current.json','data/launch-profile.json','data/managed-profile.json']}
            plan={'schemaVersion':1,'runtime':str(runtime.relative_to(root)),'sourceApp':str(app),'msixVersion':msix,'before':before,'after':after,'sourceFiles':source_hashes,'metadata':metadata,'fromApp':old['appVersion'],'toApp':adapter['packageVersion'],'fromTheme':old['themeVersion'],'toTheme':manifest['themeVersion']}
            write_json(root,f/'plan.json',plan)
            usage=reserve(root,0);capacity=min(LIMIT-usage['bytes']-HEADROOM,shutil.disk_usage(root).free-64_000_000)
            class Bound:
                def __init__(self,stream):self.s=stream
                def write(self,b):
                    if self.s.tell()+len(b)>capacity:raise ValueError('压缩恢复包将超过 4 GB 预算，保留现有小爱')
                    return self.s.write(b)
                def tell(self):return self.s.tell()
                def seek(self,*a):return self.s.seek(*a)
                def flush(self):return self.s.flush()
            with (f/'rollback.zip').open('w+b') as stream,zipfile.ZipFile(Bound(stream),'w',zipfile.ZIP_DEFLATED,compresslevel=6) as z:
                for n,p in original_files.items():z.write(p,n)
            verify_backup(f,plan)
            # Reject a concurrent source change or an externally changed runtime.
            for n,item in before.items():
                if file_hash(runtime/n)!=item['sha256']:raise ValueError('Current runtime changed during backup')
            save(root,{'phase':'prepared','folder':str(f.relative_to(root)),'planSha256':file_hash(f/'plan.json'),'backupSha256':file_hash(f/'rollback.zip'),'preparedAt':time.time(),'fromApp':plan['fromApp'],'toApp':plan['toApp']})
            # One verified native checkpoint now covers the current theme as well.
            write_theme_state(root,{'schemaVersion':1,'phase':'idle'});prune_old_recovery(root,None)
            return {'prepared':True,'appVersion':plan['toApp'],'themeVersion':plan['toTheme'],'bytes':inventory(root)['bytes'],'requiresExit':True}
        except BaseException:
            if state(root).get('folder')!=str(f.relative_to(root)):remove_owned_tree(root,f,allowed_parent=root/'updates/native')
            raise

def verify_backup(folder,plan):
    with zipfile.ZipFile(folder/'rollback.zip') as z:
        if set(z.namelist())!=set(plan['before']) or len(z.namelist())!=len(plan['before']):raise ValueError('Rollback inventory mismatch')
        for n,item in plan['before'].items():
            with z.open(n) as stream:h,size=hashed_chunks(iter(lambda:stream.read(4*1024*1024),b''))
            if h!=item['sha256'] or size!=item['bytes']:raise ValueError('Rollback verification failed')

class TransactionBudget:
    """Track our exact deltas, periodically rescan for unrelated file growth."""
    def __init__(self,root):
        self.root=root;self.used=reserve(root,0)['bytes'];self.checked=time.monotonic()
    def require(self,additional):
        if time.monotonic()-self.checked>=10:
            self.used=reserve(self.root,0)['bytes'];self.checked=time.monotonic()
        if self.used+additional>LIMIT:raise ValueError('本次操作会超过 4 GB 预算；安装将恢复')
        if shutil.disk_usage(self.root).free<additional+64_000_000:raise ValueError('磁盘可用空间不足；安装将恢复')
    def account(self,delta):self.used+=delta


def write_stream(root,dest,parts,expected,*,replace_backed_up=False,budget=None):
    dest=checked_path(root,dest);dest.parent.mkdir(parents=True,exist_ok=True)
    temporary=checked_path(root,dest.with_name(dest.name+'.native-writing'))
    if temporary.exists():temporary.unlink()
    old_size=dest.stat().st_size if dest.exists() else 0
    additional=max(0,expected['bytes']-(old_size if replace_backed_up else 0))+1_000_000
    if budget:budget.require(additional)
    else:reserve(root,additional)
    # This path is used only after the full rollback checkpoint and applying
    # journal are durable. A crash here restores before any normal app launch.
    if replace_backed_up and dest.exists():dest.unlink()
    h=hashlib.sha256();total=0
    try:
        with temporary.open('xb') as output:
            for b in parts:
                total+=len(b)
                if total>expected['bytes']:raise ValueError('Source grew during installation')
                output.write(b);h.update(b)
            output.flush();os.fsync(output.fileno())
        if total!=expected['bytes'] or h.hexdigest()!=expected['sha256']:raise ValueError('Installed file verification failed')
        os.replace(temporary,dest)
        if budget:budget.account(expected['bytes']-old_size)
    finally:temporary.unlink(missing_ok=True)

def file_parts(path):
    with path.open('rb') as stream:
        yield from iter(lambda:stream.read(4*1024*1024),b'')

def apply(root,inspect=inspect_processes,fault=None,offline=False,resume=False):
    root=Path(root).absolute()
    with operation_lock(root),managed_launch_lock(root):
        closed_for_update(root,inspect,offline);current=state(root)
        continuing=resume and current['phase']=='applying' and not current.get('profileOpened')
        if current['phase']!='prepared' and not continuing:return {'applied':False,'phase':current['phase']}
        f,plan=checked_folder(root,current);runtime=checked_path(root,root/plan['runtime']);app=Path(plan['sourceApp'])
        if file_hash(f/'rollback.zip')!=current['backupSha256']:raise ValueError('Rollback archive changed')
        for n,item in plan['sourceFiles'].items():
            if file_hash(app/safe_rel(n))!=item['sha256']:raise ValueError('官方源文件已变化；本次安装取消，现有小爱不变')
        if not continuing:
            for n,item in plan['before'].items():
                if file_hash(runtime/safe_rel(n))!=item['sha256']:raise ValueError('Current runtime changed')
        src,buckets,_=replacements(app,f/'build',read_json(f/'adapter.json'),read_json(f/'config.json'))
        reserve(root,max(0,sum(x['bytes'] for x in plan['after'].values())-sum(x['bytes'] for x in plan['before'].values()))+HEADROOM)
        save(root,{**current,'phase':'applying'})
        try:
            # Removed native files are also in the verified checkpoint.
            for n in plan['before'].keys()-plan['after'].keys():checked_path(root,runtime/safe_rel(n)).unlink(missing_ok=True)
            budget=TransactionBudget(root);last_check=time.monotonic()
            for i,(n,item) in enumerate(sorted(plan['after'].items(),key=lambda p:-plan['before'].get(p[0],{}).get('bytes',0))):
                if time.monotonic()-last_check>10:closed_for_update(root,inspect,offline);last_check=time.monotonic()
                safe_rel(n)
                if continuing:
                    if (runtime/n).is_file() and file_hash(runtime/n)==item['sha256']:continue
                elif plan['before'].get(n)==item:continue
                parts=chunks(app/n,buckets[n]) if n in buckets else file_parts(f/n if n in ('ChatGPT.exe','aemeath-stage.json') else app/n)
                write_stream(root,runtime/n,parts,item,replace_backed_up=True,budget=budget)
                if fault:fault(i)
            verify_runtime(runtime)
            for n,item in plan['after'].items():
                if file_hash(runtime/n)!=item['sha256']:raise ValueError('Final runtime verification failed')
            for n in plan['metadata']:
                old=copy.deepcopy(plan['metadata'][n])
                if n=='runtime/current.json':old['version']=plan['toApp']
                elif n=='data/launch-profile.json' and old and old.get('original'):old['original'].update(appVersion=plan['toApp'],msixVersion=plan['msixVersion'],installedApp=plan['sourceApp'])
                elif n=='data/managed-profile.json':continue
                if old is not None:write_json(root,root/n,old)
            save(root,{**current,'phase':'probe','installedAt':time.time(),'profileOpened':False})
            return {'applied':True,'requiresProbe':True,'appVersion':plan['toApp']}
        except Exception:
            restore(root,inspect=inspect,locked=True,offline=offline);raise

def restore(root,inspect=inspect_processes,locked=False,offline=False):
    root=Path(root).absolute()
    if not locked:
        with operation_lock(root),managed_launch_lock(root):return restore(root,inspect,True,offline=offline)
    closed_for_update(root,inspect,offline);current=state(root);f,plan=checked_folder(root,current)
    if current.get('profileOpened'):raise ValueError('新版已打开个人资料，禁止降级；只能修复当前版本，不回滚聊天数据')
    if current['phase'] not in ('prepared','applying','restoring','probe','ready'):raise ValueError('No native recovery required')
    if file_hash(f/'rollback.zip')!=current['backupSha256']:raise ValueError('Rollback archive changed')
    verify_backup(f,plan);runtime=checked_path(root,root/plan['runtime']);save(root,{**current,'phase':'restoring'})
    for n in plan['after'].keys()-plan['before'].keys():checked_path(root,runtime/safe_rel(n)).unlink(missing_ok=True)
    budget=TransactionBudget(root)
    with zipfile.ZipFile(f/'rollback.zip') as z:
        for n,item in sorted(plan['before'].items(),key=lambda p:-plan['after'].get(p[0],{}).get('bytes',0)):
            safe_rel(n)
            if (runtime/n).is_file() and file_hash(runtime/n)==item['sha256']:continue
            with z.open(n) as stream:write_stream(root,runtime/n,iter(lambda:stream.read(4*1024*1024),b''),item,replace_backed_up=True,budget=budget)
    for n,value in plan['metadata'].items():
        if value is not None:write_json(root,root/n,value)
        else:checked_path(root,root/n).unlink(missing_ok=True)
    verify_runtime(runtime);save(root,{**current,'phase':'rolled-back','blockedApp':plan['toApp'],'blockedTheme':plan['toTheme'],'recoveredAt':time.time()})
    (f/'rollback.zip').unlink()
    return {'restored':True,'appVersion':plan['fromApp']}

def probe_confirm(root,token):
    with operation_lock(root):
        s=state(root);_,stage=active(root);h=read_json(root/'updates/health.json',{})
        if s['phase']!='probe' or h.get('token')!=token or not h.get('probe') or h.get('themeVersion')!=stage['themeVersion'] or h.get('appVersion')!=stage['appVersion']:raise ValueError('未收到隔离启动检查的有效就绪信号')
        save(root,{**s,'phase':'ready','probeToken':token});return {'ready':True}

def personal_open(root):
    with operation_lock(root):
        s=state(root)
        if s['phase']=='ready':save(root,{**s,'phase':'trial','profileOpened':True,'personalOpenedAt':time.time()})
        return {'phase':state(root)['phase']}

def confirm(root,token):
    with operation_lock(root):
        s=state(root);_,stage=active(root);h=read_json(root/'updates/health.json',{})
        if s['phase']=='stable':
            f,_=checked_folder(root,s);(f/'rollback.zip').unlink(missing_ok=True);return {'confirmed':True}
        if s['phase']!='trial':return {'confirmed':False}
        if h.get('token')!=token or h.get('probe') or h.get('themeVersion')!=stage['themeVersion'] or h.get('appVersion')!=stage['appVersion']:raise ValueError('No fresh personal-window readiness signal')
        f,plan=checked_folder(root,s);save(root,{**s,'phase':'stable','healthyAt':time.time()})
        # The old engine is no longer a safe downgrade once personal schemas may
        # have migrated. Retain the exact repair recipe, not an unusable 800 MB copy.
        (f/'rollback.zip').unlink(missing_ok=True)
        return {'confirmed':True}

def repair(root,inspect=inspect_processes):
    """Reconstruct the same native version; never downgrade a used profile."""
    with operation_lock(root),managed_launch_lock(root):
        closed(root,inspect);current=state(root);f,plan=checked_folder(root,current)
        if not current.get('profileOpened'):raise ValueError('Use checkpoint recovery before first personal launch')
        app=Path(plan['sourceApp']);runtime=checked_path(root,root/plan['runtime'])
        for n,item in plan['sourceFiles'].items():
            if file_hash(app/safe_rel(n))!=item['sha256']:raise ValueError('同版本修复源暂不可用，已保留个人资料')
        _,buckets,_=replacements(app,f/'build',read_json(f/'adapter.json'),read_json(f/'config.json'))
        save(root,{**current,'phase':'repairing'})
        for n,item in plan['after'].items():
            safe_rel(n)
            if (runtime/n).is_file() and file_hash(runtime/n)==item['sha256']:continue
            parts=chunks(app/n,buckets[n]) if n in buckets else file_parts(f/n if n in ('ChatGPT.exe','aemeath-stage.json') else app/n)
            write_stream(root,runtime/n,parts,item,replace_backed_up=True)
        pointer=copy.deepcopy(plan['metadata']['runtime/current.json']);pointer['version']=plan['toApp'];write_json(root,root/'runtime/current.json',pointer)
        verify_runtime(runtime);save(root,{**current,'phase':'trial','repairedAt':time.time()})
        return {'repaired':True,'appVersion':plan['toApp']}


def prepare_theme(root):
    """Compile the signed generic theme against the currently verified adapter."""
    import managed_runtime
    runtime,stage=active(root);adapter=read_json(root/'adapters'/f"{stage['appVersion']}.json")
    if not adapter:
        f,_=checked_folder(root,state(root));adapter=read_json(f/'adapter.json')
    if adapter['adapterVersion']!=stage['adapterVersion']:raise ValueError('Current adapter changed; no theme applied')
    parent=root/'updates/builds';folder=checked_path(root,parent/str(uuid.uuid4()));parent.mkdir(exist_ok=True,parents=True)
    reserve(root,8_000_000)
    try:
        rebind_build(root,root/'dist',folder,adapter)
        return managed_runtime.prepare_theme(root,folder)
    finally:
        if folder.exists():remove_owned_tree(root,folder,allowed_parent=parent)

def record_theme_recipe(root):
    """Called inside the theme transaction lock AFTER real-window confirmation.
    Save a new immutable repair recipe, then atomically switch the recipe pointer.
    A later native repair must not restore an obsolete theme or drop new features.
    """
    current=state(root)
    if not current.get('profileOpened'):return
    old,plan=checked_folder(root,current);runtime,stage=active(root)
    if stage['appVersion']!=plan['toApp']:raise ValueError('Repair recipe app version mismatch')
    if stage['themeVersion']==plan['toTheme']:return
    reserve(root,16_000_000);f=checked_path(root,root/'updates/native'/str(uuid.uuid4()));f.mkdir()
    write_json(root,f/'owner.json',{'kind':'aemeath-native-transaction','schemaVersion':1})
    try:
        a=ApplicationArchives(runtime);manifest=json.loads(a.read('.vite/build/aemeath_wish/build-manifest.json'))
        (f/'build').mkdir()
        for item in manifest['files']:
            name=safe_rel(item['name'])
            if name=='preload-extension.cjs':data=b'// Appended to the copied original preload.'+a.read('.vite/build/preload.js').split(b'// Appended to the copied original preload.',1)[1]
            elif name in ('host-main.cjs','host-storage.cjs','host-backgrounds.cjs'):data=a.read('.vite/build/aemeath_wish/'+name)
            else:data=a.read('webview/aemeath-wish/'+name)
            if digest(data)!=item['sha256']:raise ValueError('Cannot capture current theme repair file')
            (f/'build'/name).write_bytes(data)
        (f/'build/build-manifest.json').write_bytes(a.read('.vite/build/aemeath_wish/build-manifest.json'))
        (f/'config.json').write_bytes(a.read('.vite/build/aemeath_wish/config.json'))
        shutil.copyfile(old/'adapter.json',f/'adapter.json')
        for name in ['ChatGPT.exe','aemeath-stage.json']:shutil.copyfile(runtime/name,f/name)
        plan=copy.deepcopy(plan);plan['toTheme']=stage['themeVersion']
        for name in [*stage['archiveFiles'],'ChatGPT.exe','aemeath-stage.json']:plan['after'][name]={'sha256':file_hash(runtime/name),'bytes':(runtime/name).stat().st_size}
        write_json(root,f/'plan.json',plan)
        save(root,{**current,'folder':str(f.relative_to(root)),'planSha256':file_hash(f/'plan.json'),'phase':'stable','healthyAt':time.time()})
    except BaseException:
        if state(root).get('folder')!=str(f.relative_to(root)):remove_owned_tree(root,f,allowed_parent=root/'updates/native')
        raise


def status(root):
    value=state(root)
    return {'nativeUpdate':value,'storage':inventory(root)}

def cleanup(root,inspect=inspect_processes):
    with operation_lock(root):
        inactive=not inspect(root);removed=prune_cache(root,inactive=inactive)
        current=state(root);parent=root/'updates/native'
        if parent.is_dir():
            for f in parent.iterdir():
                if str(f.relative_to(root))==current.get('folder') or not f.is_dir():continue
                try:uuid.UUID(f.name)
                except ValueError:continue
                if read_json(f/'owner.json')=={'kind':'aemeath-native-transaction','schemaVersion':1}:
                    remove_owned_tree(root,f,allowed_parent=parent);removed.append(str(f.relative_to(root)))
        if inactive:removed.extend(cleanup_probe_folders(root))
        return {'removed':removed,'storage':inventory(root)}


def cleanup_probe_folders(root):
    parent=root/'updates/probes';removed=[];deferred=[]
    if parent.is_dir():
        for f in parent.iterdir():
            if not f.is_dir():continue
            try:uuid.UUID(f.name)
            except ValueError:continue
            if read_json(f/'owner.json')=={'kind':'aemeath-startup-probe'}:
                try:
                    remove_owned_tree(root,f,allowed_parent=parent);removed.append(str(f.relative_to(root)))
                except (OSError,ValueError) as error:
                    # Windows can retain handles briefly after normal process
                    # exit. Cleanup is retryable, not a failed application probe.
                    deferred.append({'folder':str(f.relative_to(root)),'reason':str(error)[:500]})
    write_json(root,root/'updates/probe-cleanup.json',{'deferred':deferred,'checkedAt':time.time()})
    return removed


def cleanup_probes(root,inspect=inspect_processes,offline=False):
    with operation_lock(root):
        closed_for_update(root,inspect,offline);return {'removed':cleanup_probe_folders(root)}


def main():
    p=argparse.ArgumentParser();p.add_argument('action',choices=['status','prepare','apply','recover','probe-confirm','personal-open','confirm','repair','version','cleanup','cleanup-probes','prepare-theme']);p.add_argument('--app',type=Path);p.add_argument('--msix');p.add_argument('--build',type=Path);p.add_argument('--token');p.add_argument('--offline',action='store_true');p.add_argument('--resume',action='store_true');a=p.parse_args()
    actions={'status':lambda:status(ROOT),'prepare-theme':lambda:prepare_theme(ROOT),'version':lambda:{'version':json.loads(ApplicationArchives(a.app).read('package.json'))['version']},'repair':lambda:repair(ROOT),'cleanup':lambda:cleanup(ROOT),'cleanup-probes':lambda:cleanup_probes(ROOT,offline=a.offline),'prepare':lambda:prepare(ROOT,a.app,a.msix,a.build),'apply':lambda:apply(ROOT,offline=a.offline,resume=a.resume),'recover':lambda:restore(ROOT,offline=a.offline),'probe-confirm':lambda:probe_confirm(ROOT,a.token),'personal-open':lambda:personal_open(ROOT),'confirm':lambda:confirm(ROOT,a.token)}
    try:print(json.dumps(actions[a.action](),ensure_ascii=False))
    except Exception as e:print(json.dumps({'error':str(e)},ensure_ascii=False));sys.exit(1)
if __name__=='__main__':main()
