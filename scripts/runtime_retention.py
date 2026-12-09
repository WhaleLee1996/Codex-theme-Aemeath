"""Preview bounded runtime retention; apply only a reviewed, unchanged plan.

Keep current + newest older build + every running/unknown/newer directory.
This tool never runs during startup or staging and never deletes user data.
"""
from pathlib import Path
from contextlib import contextmanager, ExitStack
import argparse
import ctypes
import datetime
import hashlib
import json
import os
import re
import shutil
import subprocess

ROOT = Path(__file__).resolve().parent.parent
SHARE = Path('share/Codex-theme-Aemeath')
VERSION = re.compile(r'\d+\.\d+\.\d+\Z')


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def checked_path(root, path):
    """Check lexical AND resolved containment and reject every reparse parent."""
    root, path = Path(root).absolute(), Path(path).absolute()
    if path == root or not path.is_relative_to(root):
        raise ValueError(f'Path outside project: {path}')
    cursor = root
    for part in path.relative_to(root).parts:
        if part in ('..', '.'):
            raise ValueError('Unsafe path component')
        cursor /= part
        if cursor.exists() or cursor.is_symlink():
            info = cursor.lstat()
            if cursor.is_symlink() or getattr(info, 'st_file_attributes', 0) & 0x400:
                raise ValueError(f'Reparse point is not a cleanup target: {cursor}')
    if not path.resolve().is_relative_to(root.resolve()):
        raise ValueError(f'Resolved path outside project: {path}')
    return path


def tree_stamp(root, folder):
    folder = checked_path(root, folder)
    stack, entries, size, count = [folder], [], 0, 0
    while stack:
        for item in sorted(os.scandir(stack.pop()), key=lambda e: e.name):
            path = Path(item.path)
            info = item.stat(follow_symlinks=False)
            if item.is_symlink() or getattr(info, 'st_file_attributes', 0) & 0x400:
                raise ValueError(f'Reparse point inside runtime: {path}')
            if item.is_dir(follow_symlinks=False):
                stack.append(path)
            elif item.is_file(follow_symlinks=False):
                size += info.st_size
                count += 1
                entries.append((path.relative_to(folder).as_posix(), info.st_size, info.st_mtime_ns))
            else:
                raise ValueError(f'Unexpected runtime entry: {path}')
    stamp = hashlib.sha256(json.dumps(sorted(entries)).encode()).hexdigest()
    return {'bytes': size, 'files': count, 'treeStamp': stamp}


def record(root, folder):
    folder = checked_path(root, folder)
    marker = checked_path(root, folder / 'aemeath-stage.json')
    stage = read_json(marker)
    version, theme = stage.get('appVersion', ''), stage.get('themeVersion', '')
    if not VERSION.fullmatch(version) or not VERSION.fullmatch(theme):
        raise ValueError('Unrecognized version metadata')
    managed_name = stage.get('managedRuntime') is True and re.fullmatch(re.escape(version)+r'-theme-\d+\.\d+\.\d+',folder.name)
    if not managed_name and folder.name not in (version, version + '-theme-' + theme):
        raise ValueError('Folder name does not match its stage metadata')
    if not stage.get('sourceFilesUnchanged') or not stage.get('archiveReplacementsVerified'):
        raise ValueError('Runtime staging was not verified')
    for name in ['ChatGPT.exe', 'resources/app.asar']:
        if not checked_path(root, folder / name).is_file():
            raise ValueError('Incomplete runtime')
    return {'path': folder.relative_to(root).as_posix(), 'themeVersion': theme,
            'appVersion': version, 'stageSha256': digest(marker), 'stage': stage}


def version_key(record):
    return tuple(map(int, record['themeVersion'].split('.')))


def inspect_processes(root):
    if os.name != 'nt':
        raise ValueError('Live runtime cleanup is Windows-only')
    shell = Path(os.environ.get('SystemRoot', r'C:\Windows')) / 'System32/WindowsPowerShell/v1.0/powershell.exe'
    result = subprocess.run([str(shell), '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
                             '-File', str(root / 'scripts/inspect-launch.ps1')],
                            capture_output=True, timeout=30, creationflags=subprocess.CREATE_NO_WINDOW)
    if result.returncode:
        raise ValueError('Cannot verify running Codex processes; no cleanup is allowed')
    probe = json.loads(result.stdout.decode('utf-8-sig'))
    processes = probe.get('processes')
    if not isinstance(processes, list) or any(not p.get('path') for p in processes):
        raise ValueError('A Codex process path is unknown; no cleanup is allowed')
    return processes


def running(folder, processes):
    return any(Path(p['path']).resolve().is_relative_to(folder.resolve()) for p in processes)


def make_plan(root, processes, include_share=False):
    root = Path(root).absolute()
    if any(not p.get('path') for p in processes):
        raise ValueError('A Codex process path is unknown')
    manifest_path = checked_path(root, root / 'runtime/current.json')
    manifest = read_json(manifest_path)
    relative = Path(manifest['runtime'])
    if relative.is_absolute() or len(relative.parts) != 2 or relative.parts[0] != 'runtime':
        raise ValueError('Invalid current runtime path')
    current = checked_path(root, root / relative)
    current_record = record(root, current)
    if manifest.get('version') != current_record['appVersion']:
        raise ValueError('Current manifest version mismatch')
    launch = read_json(root / 'diagnostics/last-launch.json')
    launch_ok = (launch.get('state') == 'running-after-startup' and
                 Path(launch.get('executable', '')).resolve() == (current / 'ChatGPT.exe').resolve() and
                 launch.get('buildManifestSha256') == current_record['stage'].get('buildManifestSha256'))
    kept, candidates, unknown, records = [], [], [], []
    for folder in sorted((root / 'runtime').iterdir()):
        if not folder.is_dir() and not folder.is_symlink():
            continue
        try:
            records.append(record(root, folder))
        except (ValueError, OSError, KeyError, json.JSONDecodeError) as error:
            unknown.append({'path': folder.relative_to(root).as_posix(), 'reason': str(error)})
    older = [r for r in records if version_key(r) < version_key(current_record)]
    backup = max(older, key=version_key)['path'] if older else None
    for item in records:
        folder = root / item['path']
        reason = ('current' if folder == current else 'previous-build' if item['path'] == backup else
                  'running' if running(folder, processes) else
                  'same-or-newer-version' if version_key(item) >= version_key(current_record) else None)
        if reason:
            kept.append({'path': item['path'], 'reason': reason})
        else:
            try:
                candidates.append({**item, **tree_stamp(root, folder)})
            except (ValueError, OSError) as error:
                unknown.append({'path': item['path'], 'reason': str(error)})
    share_pointer = None
    share_runtime = checked_path(root, root / SHARE / 'runtime')
    if include_share and share_runtime.is_dir():
        pointer = checked_path(root, share_runtime / 'current.json')
        if pointer.is_file():
            value = read_json(pointer)
            relative = Path(value['runtime'])
            if relative.is_absolute() or len(relative.parts) != 2 or relative.parts[0] != 'runtime':
                raise ValueError('Invalid share runtime path')
            checked_path(root, root / SHARE / relative)
            share_pointer = {'path': pointer.relative_to(root).as_posix(),
                             'sha256': digest(pointer), 'value': value}
        for folder in sorted(share_runtime.iterdir()):
            if not folder.is_dir() and not folder.is_symlink():
                continue
            try:
                item = record(root, folder)
                if running(folder, processes):
                    kept.append({'path': item['path'], 'reason': 'running-share-build'})
                else:
                    candidates.append({**item, **tree_stamp(root, folder)})
            except (ValueError, OSError, KeyError, json.JSONDecodeError) as error:
                unknown.append({'path': folder.relative_to(root).as_posix(), 'reason': str(error)})
    return {'schemaVersion': 1, 'root': str(root), 'includeShare': include_share,
            'currentManifestSha256': digest(manifest_path), 'current': current_record['path'],
            'currentStageSha256': current_record['stageSha256'], 'currentStartupObserved': launch_ok,
            'kept': kept, 'preservedUnknown': unknown, 'candidates': candidates,
            'sharePointer': share_pointer, 'reclaimBytes': sum(r['bytes'] for r in candidates)}


def save_report(root, path, value):
    path = checked_path(root, path)
    if not path.is_relative_to(root / 'diagnostics'):
        raise ValueError('Cleanup records must stay under project diagnostics')
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + '.tmp')
    checked_path(root, temporary).write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    os.replace(temporary, path)


@contextmanager
def maintenance_lock(root):
    path = checked_path(root, root / 'profiles/launcher.lock')
    path.parent.mkdir(parents=True, exist_ok=True)
    # Share the launcher's lock; never remove an existing or uncertain owner.
    with path.open('x', encoding='utf-8') as stream:
        stream.write(str(os.getpid()))
    try:
        yield
    finally:
        if path.read_text(encoding='utf-8') == str(os.getpid()):
            path.unlink()


@contextmanager
def exclusive_executable(path):
    """Prevent another process starting the candidate while deletion is in progress."""
    if os.name != 'nt':
        yield
        return
    from ctypes import wintypes
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD,
                                  ctypes.c_void_p, wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    kernel.CreateFileW.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    # Read access; allow deletion, but no new reader/writer (including image load).
    handle = kernel.CreateFileW(str(path), 0x80000000, 0x4, None, 3, 0x80, None)
    if handle == ctypes.c_void_p(-1).value:
        raise ValueError(f'Runtime executable is in use or inaccessible: {path}')
    try:
        yield
    finally:
        kernel.CloseHandle(handle)


def apply_plan(root, saved, report_path, confirmed_current=False, inspect=inspect_processes):
    root = Path(root).absolute()
    if not confirmed_current:
        raise ValueError('Confirm the current version works before pruning older runtimes')
    if saved.get('root') != str(root) or saved.get('schemaVersion') != 1:
        raise ValueError('Plan belongs to a different project or schema')
    with maintenance_lock(root), ExitStack() as locks:
        fresh = make_plan(root, inspect(root), bool(saved.get('includeShare')))
        if fresh != saved:
            raise ValueError('Runtime plan changed; preview again before applying')
        if not fresh['currentStartupObserved']:
            raise ValueError('The current build has not passed its startup check')
        # Acquire every candidate before deleting any; a locked file aborts the whole plan.
        for item in fresh['candidates']:
            folder = checked_path(root, root / item['path'])
            if folder.parent not in (root / 'runtime', root / SHARE / 'runtime'):
                raise ValueError('Candidate is not a direct runtime child')
            locks.enter_context(exclusive_executable(folder / 'ChatGPT.exe'))
        report = {'state': 'applying', 'plan': fresh, 'removed': [], 'removedBytes': 0,
                  'recordedAt': datetime.datetime.now(datetime.timezone.utc).isoformat()}
        save_report(root, report_path, report)
        try:
            for item in fresh['candidates']:
                if digest(root / 'runtime/current.json') != fresh['currentManifestSha256']:
                    raise ValueError('Active runtime changed during cleanup')
                if fresh['sharePointer'] and digest(root / fresh['sharePointer']['path']) != fresh['sharePointer']['sha256']:
                    raise ValueError('Share runtime pointer changed during cleanup')
                folder = checked_path(root, root / item['path'])
                if running(folder, inspect(root)):
                    raise ValueError('A candidate started during cleanup')
                if record(root, folder)['stageSha256'] != item['stageSha256'] or tree_stamp(root, folder) != {k:item[k] for k in ['bytes','files','treeStamp']}:
                    raise ValueError('Candidate contents changed during cleanup')
                # The absolute target and complete tree were checked above. No links are followed.
                shutil.rmtree(folder)
                report['removed'].append(item['path'])
                report['removedBytes'] += item['bytes']
                save_report(root, report_path, report)
            pointer = fresh['sharePointer']
            if pointer:
                relative = Path(pointer['value']['runtime'])
                # Only retire the generated pointer to a successfully removed test build.
                target = checked_path(root, root / SHARE / relative)
                if target.relative_to(root).as_posix() in report['removed']:
                    if digest(root / pointer['path']) != pointer['sha256']:
                        raise ValueError('Share runtime pointer changed during cleanup')
                    checked_path(root, root / pointer['path']).unlink()
                    report['sharePointerRetired'] = pointer['path']
            report['state'] = 'complete'
        except Exception as error:
            report.update(state='stopped', error=str(error))
            save_report(root, report_path, report)
            raise
        save_report(root, report_path, report)
        return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--include-share', action='store_true', help='Include generated local sharing-test runtimes')
    parser.add_argument('--output', type=Path, help='Save a dry-run plan under diagnostics')
    parser.add_argument('--apply-plan', type=Path, help='Apply an unchanged plan previously saved with --output')
    parser.add_argument('--confirmed-current', action='store_true', help='Current version has been confirmed usable')
    args = parser.parse_args()
    if args.apply_plan:
        path = checked_path(ROOT, args.apply_plan.resolve())
        saved = read_json(path)
        report_path = path.with_name(path.stem + '-result.json')
        report = apply_plan(ROOT, saved, report_path, args.confirmed_current)
        print(json.dumps({'state': report['state'], 'removed': len(report['removed']),
                          'reclaimedGiB': round(report['removedBytes']/2**30, 3),
                          'report': str(report_path)}, ensure_ascii=False))
    else:
        plan = make_plan(ROOT, inspect_processes(ROOT), args.include_share)
        if args.output:
            save_report(ROOT, args.output.resolve(), plan)
        print(json.dumps({'mode': 'dry-run', 'current': plan['current'], 'kept': plan['kept'],
                          'preservedUnknown': plan['preservedUnknown'],
                          'candidates': [{'path':r['path'],'GiB':round(r['bytes']/2**30,3)} for r in plan['candidates']],
                          'reclaimGiB': round(plan['reclaimBytes']/2**30,3),
                          'currentStartupObserved': plan['currentStartupObserved']}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        raise SystemExit(f'Runtime cleanup stopped: {error}')
