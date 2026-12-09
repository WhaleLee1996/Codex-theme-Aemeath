"""Bounded, workspace-owned storage. User records are never cleanup targets."""
from pathlib import Path
import hashlib
import json
import os
import shutil
import time
import stat
from runtime_retention import checked_path

LIMIT = 4_000_000_000
EXCLUDED_BACKGROUNDS = {'backgrounds_dark', 'backgrounds_light'}


def file_hash(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for chunk in iter(lambda: stream.read(4 * 1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def write_json(root, path, data):
    path = checked_path(root, path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = checked_path(root, path.with_name(path.name + '.writing'))
    raw = (json.dumps(data, ensure_ascii=False, indent=2) + '\n').encode('utf-8')
    if len(raw) > 16_000_000:
        raise ValueError('管理记录过大')
    with temporary.open('wb') as stream:
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary, path)


def read_json(path, default=None):
    try:
        return json.loads(Path(path).read_text(encoding='utf-8-sig'))
    except FileNotFoundError:
        return default


def inventory(root):
    root = Path(root).absolute()
    groups, errors, excluded, links = {}, [], 0, []
    for top in root.iterdir():
        if top.name in EXCLUDED_BACKGROUNDS and top.is_dir():
            # Only the two existing background libraries are excluded. Other
            # images, user data, backups and files outside runtime count normally.
            excluded += 1
            continue
        total = 0
        stack = [top]
        while stack:
            p = stack.pop()
            try:
                info = p.lstat()
                if p.is_symlink() or getattr(info, 'st_file_attributes', 0) & 0x400:
                    # Existing shared-plugin links are counted as links, never
                    # followed into another installation or used as cleanup targets.
                    total += info.st_size
                    links.append(str(p.relative_to(root)))
                    continue
                # Only descend through this lstat-confirmed ordinary directory;
                # existing links are handled above. Re-resolving every ancestor
                # of every cache file made a read-only size check unnecessarily slow.
                if stat.S_ISDIR(info.st_mode):
                    stack.extend(p.iterdir())
                elif stat.S_ISREG(info.st_mode):
                    total += info.st_size
            except FileNotFoundError:
                continue
            except (OSError, ValueError) as error:
                errors.append(str(error))
        groups[top.name] = total
    return {'bytes': sum(groups.values()), 'limitBytes': LIMIT, 'groups': groups,
            'excludedBackgroundFolders': excluded, 'unfollowedExistingLinks': links, 'errors': errors,
            'withinBudget': not errors and sum(groups.values()) <= LIMIT}


def reserve(root, additional, *, limit=LIMIT):
    if not isinstance(additional, int) or additional < 0:
        raise ValueError('Invalid space reservation')
    report = inventory(root)
    if report['errors']:
        raise ValueError('无法完整核算项目大小，已暂停写入：' + report['errors'][0])
    if report['bytes'] + additional > limit:
        raise ValueError('本次操作会超过 4 GB 预算；当前可用版本保持不变。')
    free = shutil.disk_usage(root).free
    if free < additional + 64_000_000:
        raise ValueError('磁盘可用空间不足；当前可用版本保持不变。')
    return report


def remove_owned_tree(root, path, *, allowed_parent):
    root, path = Path(root).absolute(), checked_path(root, path)
    parent = checked_path(root, allowed_parent)
    if path.parent != parent or not path.is_dir():
        raise ValueError('只允许删除指定容器的直接子目录')
    # Inspect the complete tree before deletion; reject junctions and symlinks.
    for base, dirs, files in os.walk(path, followlinks=False):
        for name in dirs + files:
            checked_path(root, Path(base, name))
    shutil.rmtree(path)


def prune_cache(root, *, inactive=False, now=None):
    """Only explicitly disposable caches. No sessions, SQL, auth, settings or plugins."""
    root = Path(root).absolute()
    now = time.time() if now is None else now
    removed = []
    # Never touch a live Chromium profile or arbitrary files named 'cache'.
    candidates = [root/'.npm-cache']
    if inactive:
        for base in [root/'profiles/app', root/'profiles/app/Default']:
            candidates.extend(base/n for n in ['Cache', 'Code Cache', 'GPUCache',
                                                'GrShaderCache', 'GraphiteDawnCache', 'component_crx_cache'])
    for folder in candidates:
        if not folder.exists():
            continue
        folder = checked_path(root, folder)
        for child in list(folder.iterdir()):
            checked_path(root, child)
            if child.is_dir():
                remove_owned_tree(root, child, allowed_parent=folder)
            else:
                child.unlink()
            removed.append(str(child.relative_to(root)))
    # Own interrupted update work only; committed candidates and recovery are
    # handled by the updater journal, never age-based cleanup.
    scratch = root/'updates/scratch'
    if scratch.is_dir():
        for folder in list(scratch.iterdir()):
            if folder.is_dir() and now - folder.stat().st_mtime > 24 * 3600:
                remove_owned_tree(root, folder, allowed_parent=scratch)
                removed.append(str(folder.relative_to(root)))
    return removed
