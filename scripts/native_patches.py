"""Exact, hash-guarded native compatibility fixes for the workspace copy only."""
import hashlib
from pathlib import PurePosixPath


def native_replacements(source, adapter):
    replacements, records = {}, []
    seen = set()
    for patch in adapter.get('nativePatches', []):
        name, patch_id = patch['file'], patch['id']
        parts = PurePosixPath(name).parts
        if (not name.startswith('webview/assets/') or not name.endswith('.js')
                or '..' in parts or '\\' in name or name not in adapter['sourceFiles']):
            raise ValueError('Unpinned native patch path: ' + name)
        if not patch_id or patch_id in seen:
            raise ValueError('Invalid or duplicate native patch ID')
        seen.add(patch_id)
        original = source.read(name)
        if hashlib.sha256(original).hexdigest() != adapter['sourceFiles'][name]:
            raise ValueError('Native patch source hash changed: ' + name)
        before, after = patch['before'].encode(), patch['after'].encode()
        current = replacements.get(name, original)
        if not before or not after or before == after or current.count(before) != 1 or after in current:
            raise ValueError('Native patch requires exactly one unchanged target: ' + patch_id)
        result = current.replace(before, after, 1)
        replacements[name] = result
        records.append({'id': patch_id, 'file': name,
                        'sourceSha256': hashlib.sha256(original).hexdigest(),
                        'resultSha256': hashlib.sha256(result).hexdigest()})
    return replacements, records
