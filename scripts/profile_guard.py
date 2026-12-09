"""Read-only compatibility witness for the profiles used by the pinned client.

Only browser version and SQL schema hashes are retained, never rows, tokens,
messages, selection or drafts. Unknown changes fail closed into the updater.
"""
from pathlib import Path
from contextlib import closing
import argparse
import hashlib
import json
import sqlite3
import sys
import time
from managed_storage import read_json, write_json
from managed_runtime import ROOT, active
from runtime_retention import inspect_processes


def witness(original):
    identity = {k: str(Path(original[k]).resolve()).casefold() for k in ('appData','browserData','codexHome')}
    paths = {'app': Path(original['appData']), 'browser': Path(original['browserData']), 'codex': Path(original['codexHome'])}
    versions, schemas = {}, {}
    for label, folder in paths.items():
        if not folder.is_dir(): raise ValueError('原资料目录不存在')
        version = folder/'Last Version'
        if version.is_file():
            versions[label] = version.read_text(encoding='utf-8').strip()[:100]
        candidates = list(folder.glob('*.sqlite'))
        if label == 'browser':
            candidates += [folder/'Default'/n for n in ('History','Web Data','Login Data') if (folder/'Default'/n).is_file()]
        for path in candidates:
            # sqlite3's read-only URI preserves WAL consistency. No user data
            # query or checkpoint is issued, and busy/invalid files stop launch.
            with closing(sqlite3.connect(path.as_uri()+'?mode=ro', uri=True, timeout=2)) as db:
                db.execute('PRAGMA query_only=ON')
                version_number = db.execute('PRAGMA user_version').fetchone()[0]
                rows = db.execute("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").fetchall()
            schemas[label+'/'+path.relative_to(folder).as_posix()] = hashlib.sha256(json.dumps([version_number, rows], sort_keys=True).encode()).hexdigest()
    value = {'identity': identity, 'browserVersions': versions, 'databaseSchemas': schemas}
    return {'sha256': hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest(),
            'browserVersions': versions, 'schemaCount': len(schemas)}


def capture(root=ROOT, *, inspect=inspect_processes):
    runtime, stage = active(root)
    processes = inspect(root)
    if any(not p.get('path') or not Path(p['path']).resolve().is_relative_to(runtime.resolve()) for p in processes):
        raise ValueError('发现其他 Codex 实例；没有登记资料兼容基线')
    original = read_json(root/'data/launch-profile.json')['original']
    value = {'schemaVersion': 1, 'appVersion': stage['appVersion'], 'witness': witness(original), 'recordedAt': time.time()}
    write_json(root, root/'data/managed-profile.json', value)
    return {'recorded': True, 'appVersion': stage['appVersion'], 'schemaCount': value['witness']['schemaCount']}


def check(root=ROOT):
    _, stage = active(root)
    baseline = read_json(root/'data/managed-profile.json')
    if not baseline or baseline.get('appVersion') != stage['appVersion']:
        return {'compatible': False, 'reason': '当前运行版本没有资料兼容记录'}
    original = read_json(root/'data/launch-profile.json')['original']
    actual = witness(original)
    compatible = actual['sha256'] == baseline['witness']['sha256']
    return {'compatible': compatible, 'reason': None if compatible else '资料结构或浏览器资料版本已变化；请先使用更新与恢复入口', 'appVersion': stage['appVersion']}

if __name__ == '__main__':
    parser = argparse.ArgumentParser(); parser.add_argument('action', choices=['capture','check']); args = parser.parse_args()
    try: print(json.dumps(capture() if args.action == 'capture' else check(), ensure_ascii=False))
    except Exception as error:
        print(json.dumps({'compatible': False, 'error': str(error)}, ensure_ascii=False)); sys.exit(1)
