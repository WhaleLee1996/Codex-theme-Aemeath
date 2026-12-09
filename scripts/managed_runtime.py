"""Transactional theme updates on one retained runtime, with an independent recovery path.

No user database is replaced or rolled back. An interrupted file transaction is
recovered before launching Codex. The running application is never overwritten.
"""
from pathlib import Path
from contextlib import contextmanager
import argparse
import copy
import json
import os
import re
import shutil
import struct
import sys
import time
import uuid
import zipfile
from managed_storage import (LIMIT, checked_path, file_hash, inventory, read_json,
                             reserve, write_json, remove_owned_tree)
from runtime_retention import inspect_processes, maintenance_lock
from stage_runtime import ApplicationArchives, Asar, require_closed_runtime
from packaging_integrity import asar_header_digest, packaged_executable, read_fuses, integrity_resources

ROOT = Path(__file__).resolve().parent.parent
HOST_FILES = ('host-main.cjs', 'host-storage.cjs', 'host-backgrounds.cjs')


@contextmanager
def operation_lock(root):
    # An OS byte-range lock is released even on process termination or power
    # loss. Keep the file: unlinking a lock would allow two different inodes.
    path = checked_path(root, root/'updates/operation.lock')
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('a+b') as stream:
        if path.stat().st_size == 0:
            stream.write(b'0'); stream.flush()
        stream.seek(0)
        try:
            if os.name == 'nt':
                import msvcrt
                msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise ValueError('另一个更新操作尚未结束；当前版本保持不变') from error
        owner_path=checked_path(root,root/'updates/operation-owner.json')
        write_json(root,owner_path,{'pid':os.getpid()})
        try:
            bootstrap=read_json(root/'profiles/bootstrap-owner.json',{})
            if bootstrap.get('pid') and process_alive(bootstrap['pid']):raise ValueError('启动器正在更新维护程序，请稍后再试')
            yield
        finally:
            write_json(root,owner_path,{'pid':0})
            stream.seek(0)
            if os.name == 'nt':
                msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(stream, fcntl.LOCK_UN)


def prune_orphans(root):
    # Called only while holding operation_lock. Never remove the candidate
    # referenced by the transaction journal, even if that journal is damaged.
    current = state(root)
    for group, field, kind in [('candidates','candidate','aemeath-update-candidate'),('recovery','recovery','aemeath-update-recovery')]:
        keep = current.get(field)
        parent = checked_path(root, root/'updates'/group)
        if not parent.is_dir(): continue
        for folder in parent.iterdir():
            try: uuid.UUID(folder.name)
            except ValueError: continue
            if str(folder.relative_to(root)) == keep or not folder.is_dir(): continue
            marker = read_json(checked_path(root, folder/'owner.json'))
            if marker == {'schemaVersion':1,'kind':kind}:
                remove_owned_tree(root, folder, allowed_parent=parent)


def process_alive(pid):
    if not isinstance(pid, int) or pid <= 0: return True
    if os.name != 'nt':
        try: os.kill(pid, 0); return True
        except ProcessLookupError: return False
        except PermissionError: return True
    import ctypes
    from ctypes import wintypes
    api = ctypes.WinDLL('kernel32', use_last_error=True)
    api.OpenProcess.argtypes = [wintypes.DWORD,wintypes.BOOL,wintypes.DWORD]
    api.OpenProcess.restype = wintypes.HANDLE
    api.GetExitCodeProcess.argtypes = [wintypes.HANDLE,ctypes.POINTER(wintypes.DWORD)]
    api.CloseHandle.argtypes = [wintypes.HANDLE]
    handle = api.OpenProcess(0x1000,False,pid)
    if not handle: return ctypes.get_last_error() != 87
    try:
        code=wintypes.DWORD()
        return not api.GetExitCodeProcess(handle,ctypes.byref(code)) or code.value == 259
    finally: api.CloseHandle(handle)


@contextmanager
def managed_launch_lock(root):
    # Publish a fully written PID atomically; a crash cannot leave an empty
    # launcher lock. A dead owner can be reclaimed, an uncertain/live one cannot.
    lock = checked_path(root,root/'profiles/launcher.lock')
    lock.parent.mkdir(parents=True,exist_ok=True)
    claim = checked_path(root,lock.with_name('launcher-claim-'+str(uuid.uuid4())))
    claim.write_text(str(os.getpid()),encoding='utf-8')
    try:
        for attempt in range(3):
            try: os.link(claim,lock); break
            except FileExistsError:
                raw=lock.read_text(encoding='utf-8')
                try: owner=int(raw)
                except ValueError: raise ValueError('另一个启动器正在准备，请稍后再试')
                if process_alive(owner): raise ValueError('另一个启动器仍在运行，请稍后再试')
                if lock.read_text(encoding='utf-8') == raw: lock.unlink()
        else: raise ValueError('无法取得启动锁')
        try: yield
        finally:
            if lock.exists() and lock.read_text(encoding='utf-8') == str(os.getpid()): lock.unlink()
    finally: claim.unlink(missing_ok=True)


def recovery_folder(root, current):
    folder = checked_path(root, root/current['recovery'])
    if folder.parent != root/'updates/recovery': raise ValueError('恢复目录不正确')
    if file_hash(folder/'manifest.json') != current['recoverySha256']: raise ValueError('恢复清单损坏')
    return folder


def prune_old_recovery(root, keep):
    parent = root/'updates/recovery'
    if not parent.is_dir(): return
    for folder in parent.iterdir():
        if folder == keep or not folder.is_dir(): continue
        try: uuid.UUID(folder.name)
        except ValueError: continue
        if read_json(folder/'owner.json') == {'schemaVersion':1,'kind':'aemeath-update-recovery'}:
            remove_owned_tree(root, folder, allowed_parent=parent)


def active(root):
    value = read_json(root/'runtime/current.json')
    if not value or not isinstance(value.get('runtime'), str):
        raise ValueError('缺少当前版本记录；请打开更新与恢复入口')
    runtime = checked_path(root, root/value['runtime'])
    if runtime.parent != root/'runtime':
        raise ValueError('当前运行目录不正确')
    stage = read_json(runtime/'aemeath-stage.json')
    if not stage or stage.get('appVersion') != value.get('version'):
        raise ValueError('当前版本记录不一致')
    return runtime, stage


def closed(root, inspect=inspect_processes):
    processes = inspect(root)
    if processes:
        raise ValueError('请先保存草稿，从应用菜单完全退出 Codex；更新已准备的内容会保留。')


def state(root):
    return read_json(root/'updates/state.json', {'schemaVersion': 1, 'phase': 'idle'})


def write_state(root, value):
    write_json(root, root/'updates/state.json', value)


def archive_rewrite(source, destination, replacements):
    """Stream a compact archive; overwritten theme bytes never accumulate."""
    archive = Asar(source)
    entries = []
    def walk(node, prefix=''):
        for name, child in node.get('files', {}).items():
            logical = prefix+name
            if 'files' in child:
                walk(child, logical+'/')
            elif 'offset' in child and not child.get('unpacked'):
                entries.append((logical, child, int(child['offset']), child['size']))
    walk(archive.header)
    entries.sort(key=lambda entry: entry[2])
    names = {name for name, *_ in entries}
    for name in sorted(replacements.keys()-names):
        entries.append((name, archive.entry(name, create=True), 0, 0))
    import hashlib
    offset = 0
    for name, entry, original_offset, size in entries:
        if name in replacements:
            data = replacements[name]; size = len(data); block = 4*1024*1024
            entry.clear()
            entry.update(size=size, integrity={'algorithm':'SHA256', 'hash':hashlib.sha256(data).hexdigest(),
                         'blockSize':block, 'blocks':[hashlib.sha256(data[i:i+block]).hexdigest() for i in range(0,size,block)]})
        entry['offset'] = str(offset)
        offset += size
    raw = json.dumps(archive.header, separators=(',', ':'), ensure_ascii=False).encode()
    pad = (-len(raw)) % 4
    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open('xb') as output, archive.path.open('rb') as original:
        output.write(struct.pack('<4I',4,len(raw)+pad+8,len(raw)+pad+4,len(raw))+raw+bytes(pad))
        for name, entry, original_offset, size in entries:
            if name in replacements:
                output.write(replacements[name]); continue
            original.seek(archive.body_offset+original_offset)
            remaining = size
            while remaining:
                part = original.read(min(4*1024*1024,remaining))
                if not part: raise ValueError('原归档不完整')
                output.write(part); remaining -= len(part)
        output.flush(); os.fsync(output.fileno())


def verify_runtime(runtime, stage=None):
    stage = stage or read_json(runtime/'aemeath-stage.json')
    if not stage or file_hash(runtime/'ChatGPT.exe') != stage['stagedExecutableSha256']:
        raise ValueError('程序文件校验失败')
    records = integrity_resources((runtime/'ChatGPT.exe').read_bytes())
    archives = ApplicationArchives(runtime)
    if set(records) != set(archives.archives):
        raise ValueError('程序与界面归档不匹配')
    for name, record in records.items():
        if record['digest'] != asar_header_digest(runtime/name):
            raise ValueError('归档摘要不匹配：'+name)
    if read_fuses(runtime) != stage['executableFuses']:
        raise ValueError('运行时保护开关发生变化')
    config = json.loads(archives.read('.vite/build/aemeath_wish/config.json'))
    if config['themeVersion'] != stage['themeVersion']:
        raise ValueError('主题与运行记录不匹配')
    if stage.get('managedSchemaVersion') == 1:
        import hashlib
        raw=archives.read('.vite/build/aemeath_wish/build-manifest.json')
        if hashlib.sha256(raw).hexdigest()!=stage['buildManifestSha256']: raise ValueError('内嵌构建记录不匹配')
        manifest=json.loads(raw)
        for item in manifest['files']:
            name=item['name']
            if name in HOST_FILES: logical='.vite/build/aemeath_wish/'+name
            elif name.endswith(('.mjs','.css')): logical='webview/aemeath-wish/'+name
            else: continue
            if hashlib.sha256(archives.read(logical)).hexdigest()!=item['sha256']: raise ValueError('已安装主题文件不匹配：'+name)
    return True


def prepare_theme(root, build=None):
    root = Path(root).absolute()
    with operation_lock(root):
        prune_orphans(root)
        return _prepare_theme(root, build)


def _prepare_theme(root, build=None):
    root = Path(root).absolute()
    build = checked_path(root, build or root/'dist')
    runtime, old = active(root)
    build_manifest = read_json(build/'build-manifest.json')
    version_key=lambda value: tuple(map(int,value.split('.'))) if isinstance(value,str) and re.fullmatch(r'\d+\.\d+\.\d+',value) else ()
    if not version_key(build_manifest.get('themeVersion')) or version_key(build_manifest['themeVersion']) <= version_key(old['themeVersion']):
        raise ValueError('更新必须比当前主题更新；恢复旧版请使用恢复入口')
    if build_manifest['appVersion'] != old['appVersion']:
        raise ValueError('此主题包需要另一版 Codex；已保留当前可用版本，等待对应运行适配。')
    if state(root)['phase'] not in ('idle', 'stable', 'rolled-back'):
        raise ValueError('已有待处理的更新；请先完成或恢复该次更新')
    verify_runtime(runtime, old)
    for item in build_manifest['files']:
        target = checked_path(root, build/item['name'])
        if target.parent != build or file_hash(target) != item['sha256']:
            raise ValueError('主题构建文件校验失败')
    source = ApplicationArchives(runtime)
    config = json.loads(source.read('.vite/build/aemeath_wish/config.json'))
    config.update(themeVersion=build_manifest['themeVersion'], adapterVersion=build_manifest['adapterVersion'])
    replacements = {'.vite/build/aemeath_wish/config.json': json.dumps(config, ensure_ascii=False).encode(),
                    '.vite/build/aemeath_wish/build-manifest.json':(build/'build-manifest.json').read_bytes()}
    for item in build_manifest['files']:
        name = item['name']
        if name in HOST_FILES:
            replacements['.vite/build/aemeath_wish/'+name] = (build/name).read_bytes()
        elif name.endswith(('.mjs', '.css')):
            replacements['webview/aemeath-wish/'+name] = (build/name).read_bytes()
    preload = source.read('.vite/build/preload.js')
    marker = b'// Appended to the copied original preload.'
    if preload.count(marker) != 1:
        raise ValueError('无法识别原主题桥接边界；停止更新')
    replacements['.vite/build/preload.js'] = preload.split(marker)[0] + (build/'preload-extension.cjs').read_bytes()
    bytes_needed = sum(a.path.stat().st_size for a in source.archives.values())
    bytes_needed += (runtime/'ChatGPT.exe').stat().st_size + sum(map(len, replacements.values())) + 8_000_000
    reserve(root, bytes_needed)
    parent = checked_path(root, root/'updates/candidates')
    parent.mkdir(parents=True, exist_ok=True)
    candidate = checked_path(root, parent/str(uuid.uuid4()))
    candidate.mkdir()
    recovery = None
    write_json(root, candidate/'owner.json', {'schemaVersion':1,'kind':'aemeath-update-candidate'})
    try:
        buckets = {name: {} for name in source.archives}
        for name, data in replacements.items():
            buckets[source.owner(name)][name] = data
        for name, archive in source.archives.items():
            archive_rewrite(archive.path, candidate/name, buckets[name])
        packed = (runtime/'ChatGPT.exe').read_bytes()
        records = []
        for name in source.archives:
            packed, record = packaged_executable(packed, asar_header_digest(runtime/name),
                                                asar_header_digest(candidate/name), name)
            records.append(record)
        (candidate/'ChatGPT.exe').write_bytes(packed)
        current = copy.deepcopy(old)
        current.update(themeVersion=build_manifest['themeVersion'], adapterVersion=build_manifest['adapterVersion'],
                       buildManifestSha256=file_hash(build/'build-manifest.json'),
                       stagedExecutableSha256=file_hash(candidate/'ChatGPT.exe'),
                       managedRuntime=True, managedSchemaVersion=1, nativeUiVerified=False,
                       updateBaseTheme=old['themeVersion'],
                       packagingIntegrity={'archives': records, 'onlyPackagingDigestChanged': True,
                                           'originalPublisherSignaturePreserved': False})
        write_json(root, candidate/'aemeath-stage.json', current)
        # The candidate intentionally has no duplicate Electron libraries. Verify
        # its changed archives and executable against the unchanged live base.
        candidate_archives = ApplicationArchives(candidate)
        for name, expected in replacements.items():
            if candidate_archives.read(name) != expected:
                raise ValueError('候选主题内容核验失败：'+name)
        for name, record in integrity_resources(packed).items():
            if record['digest'] != asar_header_digest(candidate/name):
                raise ValueError('候选程序归档摘要错误')
        entries = []
        for name in [*source.archives, 'ChatGPT.exe', 'aemeath-stage.json']:
            entries.append({'path': name, 'before': file_hash(runtime/name),
                            'after': file_hash(candidate/name), 'bytes': (candidate/name).stat().st_size})
        plan = {'schemaVersion': 1, 'kind': 'theme-overlay', 'runtime': str(runtime.relative_to(root)),
                'baseStageSha256': file_hash(runtime/'aemeath-stage.json'), 'appVersion': old['appVersion'],
                'fromTheme': old['themeVersion'], 'toTheme': current['themeVersion'], 'files': entries}
        write_json(root, candidate/'plan.json', plan)
        recovery = make_backup(root, runtime, plan)
        write_state(root, {'schemaVersion': 1, 'phase': 'prepared', 'candidate': str(candidate.relative_to(root)),
                          'planSha256': file_hash(candidate/'plan.json'), 'fromTheme': plan['fromTheme'],
                          'toTheme': plan['toTheme'], 'appVersion': plan['appVersion'],
                          'recovery':str(recovery.relative_to(root)), 'recoverySha256':file_hash(recovery/'manifest.json')})
        prune_old_recovery(root, recovery)
        return {'prepared': True, 'themeVersion': current['themeVersion'], 'bytes': sum(x['bytes'] for x in entries),
                'requiresExit': True, 'nativeVisualAcceptance': False}
    except BaseException:
        if state(root).get('candidate') != str(candidate.relative_to(root)):
            remove_owned_tree(root, candidate, allowed_parent=parent)
            if recovery and recovery.exists(): remove_owned_tree(root, recovery, allowed_parent=root/'updates/recovery')
        raise


def pending_plan(root, current):
    candidate = checked_path(root, root/current['candidate'])
    if candidate.parent != root/'updates/candidates':
        raise ValueError('更新目录不正确')
    plan_file = candidate/'plan.json'
    if file_hash(plan_file) != current['planSha256']:
        raise ValueError('更新计划已变化')
    plan = read_json(plan_file)
    runtime, old = active(root)
    if plan['runtime'] != str(runtime.relative_to(root)):
        raise ValueError('当前运行目录已变化')
    if plan['kind'] != 'theme-overlay' or plan['appVersion'] != old['appVersion']:
        raise ValueError('更新不适用于此运行版本')
    allowed = {'ChatGPT.exe', 'resources/app.asar', 'resources/webview.asar', 'aemeath-stage.json'}
    names = [x['path'] for x in plan['files']]
    if len(names) != len(set(names)) or not set(names) <= allowed or not {'ChatGPT.exe','resources/app.asar','aemeath-stage.json'} <= set(names):
        raise ValueError('更新包含未经允许的路径')
    return candidate, plan, runtime


def make_backup(root, runtime, plan):
    folder = checked_path(root, root/'updates/recovery'/str(uuid.uuid4()))
    temporary = checked_path(root, folder/'rollback.zip.writing')
    folder.mkdir(parents=True, exist_ok=True)
    write_json(root,folder/'owner.json',{'schemaVersion':1,'kind':'aemeath-update-recovery'})
    # Limit actual compressed output, including temporary files. This allows
    # replacing the previous rollback safely without assuming a compression ratio.
    usage = reserve(root, 0)
    capacity = min(LIMIT-usage['bytes']-16_000_000, shutil.disk_usage(root).free-64_000_000)
    class BoundedOutput:
        def __init__(self, file): self.file=file
        def write(self, data):
            if self.file.tell()+len(data)>capacity: raise ValueError('恢复副本会超过 4 GB 预算；当前版本保持不变')
            return self.file.write(data)
        def tell(self): return self.file.tell()
        def seek(self,*args): return self.file.seek(*args)
        def flush(self): return self.file.flush()
    try:
        with temporary.open('w+b') as destination, zipfile.ZipFile(BoundedOutput(destination), 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=1) as output:
            for item in plan['files']:
                output.write(runtime/item['path'], item['path'])
        with zipfile.ZipFile(temporary) as backup:
            for item in plan['files']:
                import hashlib
                h = hashlib.sha256()
                with backup.open(item['path']) as source:
                    for part in iter(lambda: source.read(4*1024*1024), b''):
                        h.update(part)
                if h.hexdigest() != item['before']:
                    raise ValueError('恢复副本校验失败')
        final = folder/'rollback.zip'
        os.replace(temporary, final)
        write_json(root, folder/'manifest.json', {'schemaVersion': 1, 'runtime': str(runtime.relative_to(root)),
                   'appVersion': plan['appVersion'], 'fromTheme': plan['fromTheme'],
                   'files': plan['files'], 'zipSha256': file_hash(final)})
        return folder
    except BaseException:
        remove_owned_tree(root, folder, allowed_parent=root/'updates/recovery')
        raise
    finally:
        if temporary.exists():
            temporary.unlink()


def apply_pending(root, *, inspect=inspect_processes, fault=None):
    root = Path(root).absolute()
    with operation_lock(root), managed_launch_lock(root):
        closed(root, inspect)
        current = state(root)
        if current['phase'] != 'prepared':
            return {'applied': False, 'phase': current['phase']}
        candidate, plan, runtime = pending_plan(root, current)
        if file_hash(runtime/'aemeath-stage.json') != plan['baseStageSha256']:
            raise ValueError('运行基线已改变；保留现状，不套用旧更新')
        for item in plan['files']:
            if file_hash(runtime/item['path']) != item['before'] or file_hash(candidate/item['path']) != item['after']:
                raise ValueError('更新文件校验失败')
        recovery = recovery_folder(root, current)
        manifest = read_json(recovery/'manifest.json')
        if manifest['files'] != plan['files'] or file_hash(recovery/'rollback.zip') != manifest['zipSha256']:
            raise ValueError('更新的恢复副本不匹配')
        write_state(root, {**current, 'phase': 'applying'})
        try:
            for index, item in enumerate(plan['files']):
                closed(root, inspect)
                os.replace(checked_path(root, candidate/item['path']), checked_path(root, runtime/item['path']))
                if fault:
                    fault(index)
            verify_runtime(runtime)
            write_state(root, {**current, 'phase': 'trial', 'installedAt': time.time()})
            return {'applied': True, 'themeVersion': plan['toTheme'], 'awaitingHealthyLaunch': True}
        except Exception:
            restore(root, inspect=inspect, already_locked=True)
            raise


def cancel_prepared(root):
    root=Path(root).absolute()
    with operation_lock(root):
        current=state(root)
        if current['phase']!='prepared': raise ValueError('只有尚未安装的更新可以取消')
        candidate,plan,runtime=pending_plan(root,current)
        if any(file_hash(runtime/item['path'])!=item['before'] for item in plan['files']):
            raise ValueError('当前运行文件已变化，不能按未安装更新处理')
        write_state(root,{'schemaVersion':1,'phase':'idle','recovery':current['recovery'],'recoverySha256':current['recoverySha256']})
        remove_owned_tree(root,candidate,allowed_parent=root/'updates/candidates')
        return {'cancelled':True,'themeVersion':plan['fromTheme']}


def restore(root, *, inspect=inspect_processes, already_locked=False):
    root = Path(root).absolute()
    if not already_locked and state(root)['phase']=='prepared': return cancel_prepared(root)
    if not already_locked:
        with operation_lock(root), managed_launch_lock(root):
            return restore(root, inspect=inspect, already_locked=True)
    closed(root, inspect)
    current = state(root)
    if current['phase'] not in ('applying', 'trial', 'stable', 'restoring'):
        raise ValueError('没有需要恢复的已安装更新')
    folder = recovery_folder(root, current)
    recovery = read_json(folder/'manifest.json')
    archive = checked_path(root, folder/'rollback.zip')
    if not recovery or file_hash(archive) != recovery['zipSha256']:
        raise ValueError('恢复副本损坏；保留现有文件并停止')
    runtime, installed = active(root) if current['phase'] not in ('applying','restoring') else (checked_path(root, root/recovery['runtime']), None)
    if recovery['runtime'] != str(runtime.relative_to(root)):
        raise ValueError('恢复副本属于另一运行目录')
    # A theme-only transaction never migrates or restores personal data.
    if installed and installed['appVersion'] != recovery['appVersion']:
        raise ValueError('禁止跨 Codex 资料版本自动回退')
    with zipfile.ZipFile(archive) as backup:
        expected = {item['path'] for item in recovery['files']}
        if set(backup.namelist()) != expected:
            raise ValueError('恢复文件列表不匹配')
        write_state(root, {**current, 'phase':'restoring'})
        for item in recovery['files']:
            destination = checked_path(root, runtime/item['path'])
            temporary = checked_path(root, destination.with_name(destination.name+'.restoring'))
            reserve(root, backup.getinfo(item['path']).file_size + 1_000_000)
            try:
                with backup.open(item['path']) as source, temporary.open('wb') as target:
                    shutil.copyfileobj(source, target, 4*1024*1024)
                    target.flush(); os.fsync(target.fileno())
                if file_hash(temporary) != item['before']:
                    raise ValueError('恢复内容校验失败')
                os.replace(temporary, destination)
            finally:
                if temporary.exists(): temporary.unlink()
    verify_runtime(runtime)
    write_state(root, {**current, 'phase': 'rolled-back', 'restoredTheme': recovery['fromTheme']})
    candidate = root/current.get('candidate', 'missing')
    if candidate.is_dir() and candidate.parent == root/'updates/candidates':
        remove_owned_tree(root, candidate, allowed_parent=root/'updates/candidates')
    return {'restored': True, 'themeVersion': recovery['fromTheme']}


def confirm(root, token):
    root = Path(root).absolute()
    with operation_lock(root):
        return _confirm(root, token)


def _confirm(root, token):
    root = Path(root).absolute()
    current = state(root)
    health = read_json(root/'updates/health.json')
    runtime, stage = active(root)
    if current['phase'] != 'trial':
        return {'confirmed': False, 'phase': current['phase']}
    if not token or not health or health.get('token') != token or health.get('themeVersion') != stage['themeVersion'] or health.get('appVersion') != stage['appVersion']:
        raise ValueError('尚未收到本次真实窗口的主题就绪信号')
    from native_update import record_theme_recipe
    record_theme_recipe(root)
    write_state(root, {**current, 'phase': 'stable', 'healthyAt': time.time()})
    candidate = checked_path(root, root/current['candidate'])
    if candidate.exists():
        remove_owned_tree(root, candidate, allowed_parent=root/'updates/candidates')
    return {'confirmed': True, 'themeVersion': stage['themeVersion']}


def status(root):
    root = Path(root).absolute()
    try:
        runtime, stage = active(root)
        version = stage['themeVersion']; app_version = stage['appVersion']
    except Exception:
        version = None; app_version = None
    usage = inventory(root)
    return {'schemaVersion': 1, 'themeVersion': version, 'appVersion': app_version,
            'update': state(root), 'storage': usage}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['status','prepare','apply','recover','confirm','reserve','cancel','verify'])
    parser.add_argument('--token')
    parser.add_argument('--bytes', type=int, default=0)
    parser.add_argument('--build', type=Path)
    args = parser.parse_args()
    actions = {'status': lambda: status(ROOT), 'verify':lambda:{'valid':verify_runtime(active(ROOT)[0])}, 'prepare': lambda: prepare_theme(ROOT, args.build),
               'apply': lambda: apply_pending(ROOT), 'cancel':lambda:cancel_prepared(ROOT), 'recover': lambda: restore(ROOT),
               'confirm': lambda: confirm(ROOT, args.token), 'reserve': lambda: reserve(ROOT, args.bytes)}
    try:
        print(json.dumps(actions[args.action](), ensure_ascii=False))
    except Exception as error:
        print(json.dumps({'error': str(error)}, ensure_ascii=False))
        sys.exit(1)

if __name__ == '__main__':
    main()
