import copy
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

PROJECT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT / 'scripts'))
import runtime_retention as retention


class RuntimeRetentionTests(unittest.TestCase):
    def setUp(self):
        parent = PROJECT / '.test-tmp'
        parent.mkdir(exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(prefix='retention-', dir=parent)
        self.root = Path(self.temp.name).absolute()
        assert self.root.resolve().is_relative_to(parent.resolve())
        self.paths = {n:self.runtime(n) for n in [1, 9, 10, 23, 24]}
        self.write('runtime/current.json', {'runtime':self.paths[24], 'version':'26.1111.71704'})
        self.write('diagnostics/last-launch.json', {'state':'running-after-startup',
                   'executable':str(self.root/self.paths[24]/'ChatGPT.exe'), 'buildManifestSha256':'build-24'})
        self.write('data/settings.json', {'theme':'plum', 'sentinel':'keep-settings'})
        self.write('profiles/chat.json', {'sentinel':'keep-chat'})
        self.write('backgrounds_dark/image.json', {'sentinel':'keep-image'})
        self.report = self.root/'diagnostics/result.json'

    def tearDown(self):
        assert self.root.resolve().is_relative_to((PROJECT/'.test-tmp').resolve())
        self.temp.cleanup()

    def write(self, name, value):
        path = self.root/name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(value), encoding='utf-8')

    def runtime(self, n, share=False):
        prefix = retention.SHARE/'runtime' if share else Path('runtime')
        folder = prefix/f'26.1111.71704-theme-0.1.{n}'
        self.write(folder/'aemeath-stage.json', {'appVersion':'26.1111.71704','themeVersion':f'0.1.{n}',
                   'sourceFilesUnchanged':True,'archiveReplacementsVerified':20,'buildManifestSha256':f'build-{n}'})
        self.write(folder/'ChatGPT.exe', {'fake':'executable'})
        self.write(folder/'resources/app.asar', {'fake':'archive'})
        return folder.as_posix()

    def plan(self, processes=None, share=False):
        return retention.make_plan(self.root, processes or [], share)

    def apply(self, plan, processes=None, confirmed=True):
        return retention.apply_plan(self.root, plan, self.report, confirmed, inspect=lambda _:processes or [])

    def test_numeric_order_keeps_current_and_only_latest_older(self):
        plan=self.plan()
        self.assertEqual({x['path'] for x in plan['kept']},{self.paths[24],self.paths[23]})
        self.assertEqual({x['path'] for x in plan['candidates']},{self.paths[1],self.paths[9],self.paths[10]})
        self.assertTrue(plan['currentStartupObserved'])
        self.assertFalse(self.report.exists())

    def test_running_future_incomplete_and_unknown_folders_stay(self):
        self.runtime(25)
        (self.root/'runtime/user-notes').mkdir()
        incomplete=self.runtime(8)
        (self.root/incomplete/'resources/app.asar').unlink()
        processes=[{'path':str(self.root/self.paths[1]/'ChatGPT.exe')}]
        plan=self.plan(processes)
        self.assertEqual({x['path'] for x in plan['candidates']},{self.paths[9],self.paths[10]})
        self.assertEqual(len(plan['preservedUnknown']),2)
        self.assertEqual(len(plan['kept']),4)

    def test_confirmation_and_successful_current_start_are_required(self):
        with self.assertRaisesRegex(ValueError,'Confirm'):
            self.apply(self.plan(),confirmed=False)
        self.write('diagnostics/last-launch.json',{'state':'exited-before-startup-check'})
        with self.assertRaisesRegex(ValueError,'startup'):
            self.apply(self.plan())
        self.assertTrue((self.root/self.paths[1]).exists())
        self.assertFalse((self.root/'profiles/launcher.lock').exists())

    def test_current_pointer_changes_abort_before_any_delete(self):
        plan=self.plan()
        self.write('runtime/current.json',{'runtime':self.paths[23],'version':'26.1111.71704'})
        with self.assertRaisesRegex(ValueError,'changed'):
            self.apply(plan)
        self.assertTrue((self.root/self.paths[1]).exists())

    def test_changed_or_tampered_candidate_plans_abort(self):
        plan=self.plan()
        tampered=copy.deepcopy(plan)
        tampered['candidates'][0]['path']='data'
        with self.assertRaisesRegex(ValueError,'changed'):
            self.apply(tampered)
        self.write(Path(self.paths[1])/'new-file.json', {'unexpected':True})
        with self.assertRaisesRegex(ValueError,'changed'):
            self.apply(plan)
        self.assertTrue((self.root/self.paths[1]).exists())

    def test_new_running_process_or_unknown_path_aborts(self):
        plan=self.plan()
        with self.assertRaisesRegex(ValueError,'changed'):
            self.apply(plan,[{'path':str(self.root/self.paths[1]/'ChatGPT.exe')}])
        with self.assertRaisesRegex(ValueError,'unknown'):
            self.apply(plan,[{'path':None}])
        self.assertTrue((self.root/self.paths[1]).exists())

    def test_outside_root_and_nested_runtime_paths_rejected(self):
        with self.assertRaises(ValueError):
            retention.checked_path(self.root,self.root/'runtime/../../outside')
        self.write('runtime/current.json',{'runtime':'runtime/a/nested','version':'26.1111.71704'})
        with self.assertRaises(ValueError):
            self.plan()

    def test_reparse_attribute_blocks_tree_and_path(self):
        target=self.root/self.paths[1]
        original=Path.lstat
        def fake_lstat(path,*args,**kwargs):
            if path==target:
                class Reparse:
                    st_mode=0o040755
                    st_file_attributes=0x400
                return Reparse()
            return original(path,*args,**kwargs)
        with patch.object(Path,'lstat',fake_lstat):
            with self.assertRaisesRegex(ValueError,'Reparse'):
                retention.checked_path(self.root,target)
        original_stat=os.DirEntry.stat
        def fake_stat(entry,*args,**kwargs):
            value=original_stat(entry,*args,**kwargs)
            if entry.name=='ChatGPT.exe':
                class Reparse:
                    st_file_attributes=0x400
                return Reparse()
            return value
        with patch.object(os.DirEntry,'stat',fake_stat):
            with self.assertRaisesRegex(ValueError,'Reparse'):
                retention.tree_stamp(self.root,target)

    @unittest.skipUnless(os.name=='nt','Windows executable locking')
    def test_executable_lock_aborts_all_candidates_before_deletion(self):
        plan=self.plan()
        with retention.exclusive_executable(self.root/self.paths[10]/'ChatGPT.exe'):
            with self.assertRaisesRegex(ValueError,'in use'):
                self.apply(plan)
        self.assertTrue(all((self.root/self.paths[n]).exists() for n in self.paths))

    def test_existing_launcher_lock_is_never_removed(self):
        lock=self.root/'profiles/launcher.lock';lock.write_text('12345')
        with self.assertRaises(FileExistsError):
            self.apply(self.plan())
        self.assertEqual(lock.read_text(),'12345')

    def test_apply_preserves_data_current_backup_and_records_deleted_stages(self):
        before={p:p.read_bytes() for base in ['data','profiles','backgrounds_dark',self.paths[23],self.paths[24]] for p in (self.root/base).rglob('*') if p.is_file()}
        report=self.apply(self.plan())
        self.assertEqual(report['state'],'complete')
        self.assertEqual(len(report['removed']),3)
        self.assertEqual(len(retention.read_json(self.report)['plan']['candidates']),3)
        for p,data in before.items():self.assertEqual(p.read_bytes(),data)
        self.assertFalse((self.root/self.paths[1]).exists())
        self.assertFalse((self.root/'profiles/launcher.lock').exists())

    def test_invalid_share_pointer_aborts_before_any_delete(self):
        self.runtime(18,True)
        self.write(retention.SHARE/'runtime/current.json',{'runtime':'../../data'})
        with self.assertRaisesRegex(ValueError,'Invalid share'):
            self.plan(share=True)
        self.assertTrue(all((self.root/self.paths[n]).exists() for n in self.paths))

    def test_share_cleanup_requires_explicit_inclusion_and_retires_pointer(self):
        a,b=self.runtime(11,True),self.runtime(18,True)
        self.write(retention.SHARE/'runtime/current.json',{'runtime':'runtime/'+Path(b).name,'version':'26.1111.71704'})
        self.write(retention.SHARE/'src/keep.json',{'source':True})
        self.assertEqual(len(self.plan()['candidates']),3)
        report=self.apply(self.plan(share=True))
        self.assertEqual(len(report['removed']),5)
        self.assertFalse((self.root/retention.SHARE/'runtime/current.json').exists())
        self.assertTrue((self.root/retention.SHARE/'src/keep.json').exists())


if __name__=='__main__':
    unittest.main()
