"""One-time migration: retire duplicated runtimes and reproducible audit caches.

Explicit --apply is required. All targets are inspected again, and the current
runtime, personal profiles, settings, images, reports and original logs survive.
"""
from pathlib import Path
from contextlib import ExitStack
import argparse,gzip,json,os,shutil,subprocess,time
from runtime_retention import (ROOT,checked_path,record,tree_stamp,inspect_processes,running,
                               maintenance_lock,exclusive_executable)
from managed_storage import write_json,file_hash,remove_owned_tree,inventory


def preload_fixtures(root):
    records=[]
    for adapter in (root/'adapters').glob('*.json'):
        data=json.loads(adapter.read_text(encoding='utf-8-sig'));version=data['packageVersion']
        source=root/('diagnostics/source-cache' if version=='26.1027.30824' else 'diagnostics/update-'+version+'/source')/'.vite/build/preload.js'
        if not source.exists():continue
        expected=data['sourceFiles']['.vite/build/preload.js']
        if file_hash(source)!=expected:raise ValueError('Native preload fixture differs from adapter')
        target=root/'tests/fixtures/preload'/f'{version}.cjs'
        target.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(source,target)
        if file_hash(target)!=expected:raise ValueError('Fixture copy failed')
        records.append(str(target.relative_to(root)))
    return records


def edge_commands(root):
    shell=Path(os.environ.get('SystemRoot',r'C:\Windows'))/'System32/WindowsPowerShell/v1.0/powershell.exe'
    result=subprocess.run([str(shell),'-NoProfile','-NonInteractive','-Command',"$ErrorActionPreference='Stop';[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false);@((Get-CimInstance Win32_Process -Filter \"Name='msedge.exe'\").CommandLine) | ConvertTo-Json -Compress"],capture_output=True,timeout=30,creationflags=subprocess.CREATE_NO_WINDOW)
    if result.returncode:raise ValueError('Cannot inspect test browser ownership')
    return json.loads(result.stdout.decode('utf-8-sig') or '[]') or []


def plan(root):
    current=json.loads((root/'runtime/current.json').read_text());runtime=checked_path(root,root/current['runtime'])
    current_record=record(root,runtime);processes=inspect_processes(root)
    launch=json.loads((root/'diagnostics/last-launch.json').read_text())
    if launch.get('state')!='running-after-startup' or launch.get('buildManifestSha256')!=current_record['stage']['buildManifestSha256']:
        raise ValueError('Current runtime has not passed its startup observation')
    candidates=[]
    for folder in (root/'runtime').iterdir():
        if folder.is_dir() and folder!=runtime:
            old=record(root,folder)
            if running(folder,processes):raise ValueError('An older runtime is still running')
            candidates.append({'kind':'runtime','path':str(folder.relative_to(root)),**tree_stamp(root,folder)})
    commands=edge_commands(root)
    for top in (root/'diagnostics').iterdir():
        if not top.is_dir() or top.name in ('managed-updates-0.2.0','update-26.1123.101703'):continue
        folders=[top] if top.name=='source-cache' else [p for p in top.iterdir() if p.is_dir() and (p.name=='source' or p.name.startswith('edge-layout-cdp') or p.name in ('edge-desktop','edge-short'))]
        for folder in folders:
            if any(str(folder).casefold() in (c or '').casefold() for c in commands):continue
            candidates.append({'kind':'audit-cache','path':str(folder.relative_to(root)),**tree_stamp(root,folder)})
    active_log=Path(launch.get('logPath',''))
    logs=[p for p in (root/'logs').glob('*.log') if p.resolve()!=active_log.resolve() and not p.name.startswith('managed-')]
    return {'schemaVersion':1,'runtime':current['runtime'],'currentStageSha256':current_record['stageSha256'],
            'candidates':candidates,'logs':[{'path':str(p.relative_to(root)),'sha256':file_hash(p),'bytes':p.stat().st_size} for p in logs],
            'reclaimBytes':sum(p['bytes'] for p in candidates),'activeLogPreserved':str(active_log)}


def apply(root,saved):
    with maintenance_lock(root),ExitStack() as locks:
        fresh=plan(root)
        if fresh!=saved:raise ValueError('Migration plan changed; inspect again')
        for item in fresh['candidates']:
            if item['kind']=='runtime':locks.enter_context(exclusive_executable(root/item['path']/'ChatGPT.exe'))
        preload_fixtures(root)
        test=root/'tests/preload.test.mjs'
        text=test.read_text(encoding='utf-8-sig')
        text=text.replace('../diagnostics/${source}/.vite/build/preload.js','./fixtures/preload/${version}.cjs')
        test.write_text(text,encoding='utf-8')
        result={'state':'applying','plan':fresh,'removed':[],'compressedLogs':[]}
        output=root/'diagnostics/managed-updates-0.2.0/storage-migration.json'
        write_json(root,output,result)
        # Every raw log remains recoverable in this one gzip-compressed bundle.
        archive=root/'logs/history.jsonl.gz'
        with gzip.open(archive,'wt',encoding='utf-8',compresslevel=6) as stream:
            import base64
            for item in fresh['logs']:
                p=checked_path(root,root/item['path'])
                if file_hash(p)!=item['sha256']:raise ValueError('Log changed during migration')
                stream.write(json.dumps({'path':item['path'],'sha256':item['sha256'],'base64':base64.b64encode(p.read_bytes()).decode()})+'\n')
        # Read and hash before deleting even a disposable historical log.
        with gzip.open(archive,'rt',encoding='utf-8') as stream:
            import hashlib,base64
            for line in stream:
                item=json.loads(line)
                if hashlib.sha256(base64.b64decode(item['base64'])).hexdigest()!=item['sha256']:raise ValueError('Log archive verification failed')
                p=checked_path(root,root/item['path'])
                if file_hash(p)!=item['sha256']:raise ValueError('Historical log is in use')
                p.unlink();result['compressedLogs'].append(item['path'])
        for item in fresh['candidates']:
            folder=checked_path(root,root/item['path'])
            if item['kind']=='runtime' and running(folder,inspect_processes(root)):raise ValueError('Runtime started during migration')
            if tree_stamp(root,folder)!={k:item[k] for k in ['bytes','files','treeStamp']}:raise ValueError('Candidate changed during migration')
            remove_owned_tree(root,folder,allowed_parent=folder.parent)
            result['removed'].append(item['path']);write_json(root,output,result)
        result['state']='complete';result['storage']=inventory(root);write_json(root,output,result)
        return result

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--apply',action='store_true');args=parser.parse_args()
    target=ROOT/'diagnostics/managed-updates-0.2.0/storage-plan.json'
    if args.apply:
        result=apply(ROOT,json.loads(target.read_text()));print(json.dumps({'state':result['state'],'storage':result['storage']},ensure_ascii=False))
    else:
        value=plan(ROOT);write_json(ROOT,target,value)
        print(json.dumps({'candidates':[{k:p[k] for k in ['path','kind','bytes']} for p in value['candidates']],'reclaimGB':round(value['reclaimBytes']/1e9,3),'logsToCompress':len(value['logs']),'activeLogPreserved':value['activeLogPreserved']},ensure_ascii=False))
