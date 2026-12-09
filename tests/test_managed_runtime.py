import unittest,sys,json,tempfile,hashlib,sqlite3,subprocess,os
from pathlib import Path
from unittest.mock import patch
from contextlib import closing
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
sys.path.insert(0,str(Path(__file__).resolve().parent))
import managed_runtime as managed
from managed_storage import inventory,reserve,write_json,file_hash,remove_owned_tree
from profile_guard import witness
from test_application_archives import asar,pe,record
from packaging_integrity import asar_header_digest

class ManagedTests(unittest.TestCase):
 def setUp(self):
  base=managed.ROOT/'.test-tmp';base.mkdir(exist_ok=True)
  self.temp=tempfile.TemporaryDirectory(prefix='managed-',dir=base);self.root=Path(self.temp.name);self.addCleanup(self.temp.cleanup)
  self.fuses=patch('managed_runtime.read_fuses',return_value={'fixture':'unchanged'});self.fuses.start();self.addCleanup(self.fuses.stop)
  self.runtime=self.root/'runtime/base';self.runtime.mkdir(parents=True)
  write_json(self.root,self.root/'runtime/current.json',{'runtime':'runtime/base','version':'1.0.0'})
  self.config={'themeVersion':'1.0.0','themeIds':['plum'],'workspaceRoot':'../..','runtimeRoot':'.','pathMode':'runtime-relative','assets':[]}
  asar(self.runtime/'resources/app.asar',{'package.json':b'{"version":"1.0.0"}', '.vite/build/aemeath_wish/config.json':json.dumps(self.config).encode(), '.vite/build/preload.js':b'original();\n// Appended to the copied original preload.\nold();'})
  asar(self.runtime/'resources/webview.asar',{'webview/index.html':b'original CSP and runtime entry','webview/native.js':b'native original functionality','webview/aemeath-wish/runtime.mjs':b'old theme'})
  records=[record(name,asar_header_digest(self.runtime/name)) for name in ['resources/app.asar','resources/webview.asar']]
  (self.runtime/'ChatGPT.exe').write_bytes(pe(records))
  stage={'appVersion':'1.0.0','themeVersion':'1.0.0','adapterVersion':'1','buildManifestSha256':'old','stagedExecutableSha256':file_hash(self.runtime/'ChatGPT.exe'),'executableFuses':{'fixture':'unchanged'}}
  write_json(self.root,self.runtime/'aemeath-stage.json',stage)
  self.build=self.root/'dist';self.build.mkdir()
  files={'runtime.mjs':b'new theme','host-main.cjs':b'host','preload-extension.cjs':b'// Appended to the copied original preload.\nnew bridge;'}
  for n,b in files.items():(self.build/n).write_bytes(b)
  write_json(self.root,self.build/'build-manifest.json',{'appVersion':'1.0.0','themeVersion':'2.0.0','adapterVersion':'1','files':[{'name':n,'sha256':hashlib.sha256(b).hexdigest(),'bytes':len(b)} for n,b in files.items()]})
  self.before={str(p.relative_to(self.runtime)):p.read_bytes() for p in self.runtime.rglob('*') if p.is_file()}
  self.clean=lambda root:[]
 def assert_original(self):
  for n,b in self.before.items():self.assertEqual((self.runtime/n).read_bytes(),b,n)
 def prepare(self):return managed.prepare_theme(self.root)
 def test_prepare_does_not_modify_active_files_or_copy_engine(self):
  self.prepare();self.assert_original();s=managed.state(self.root);candidate=self.root/s['candidate']
  self.assertEqual(s['phase'],'prepared');self.assertFalse((candidate/'chrome.dll').exists())
  a=managed.ApplicationArchives(candidate)
  self.assertEqual(a.read('webview/native.js'),b'native original functionality')
  self.assertEqual(a.read('webview/index.html'),b'original CSP and runtime entry')
 def test_live_process_blocks_apply_without_any_mutation(self):
  self.prepare()
  with self.assertRaisesRegex(ValueError,'完全退出'):managed.apply_pending(self.root,inspect=lambda root:[{'path':str(self.runtime/'ChatGPT.exe')}])
  self.assert_original();self.assertEqual(managed.state(self.root)['phase'],'prepared')
 def test_apply_requires_fresh_window_health_and_can_restore_exact_original(self):
  self.prepare();managed.apply_pending(self.root,inspect=self.clean)
  self.assertEqual(managed.state(self.root)['phase'],'trial')
  with self.assertRaisesRegex(ValueError,'就绪'):managed.confirm(self.root,'new-token')
  write_json(self.root,self.root/'updates/health.json',{'token':'stale','themeVersion':'2.0.0','appVersion':'1.0.0'})
  with self.assertRaises(ValueError):managed.confirm(self.root,'new-token')
  write_json(self.root,self.root/'updates/health.json',{'token':'new-token','themeVersion':'2.0.0','appVersion':'1.0.0'})
  self.assertTrue(managed.confirm(self.root,'new-token')['confirmed'])
  managed.restore(self.root,inspect=self.clean);self.assert_original()
 def test_exception_mid_replace_restores_every_original_file(self):
  self.prepare()
  def fail(index):
   if index==1:raise RuntimeError('simulated disk error')
  with self.assertRaisesRegex(RuntimeError,'disk error'):managed.apply_pending(self.root,inspect=self.clean,fault=fail)
  self.assert_original();self.assertEqual(managed.state(self.root)['phase'],'rolled-back')
 def test_interrupted_process_recovers_before_any_launch(self):
  self.prepare()
  class SimulatedPowerLoss(BaseException):pass
  def fail(index):raise SimulatedPowerLoss()
  with self.assertRaises(SimulatedPowerLoss):managed.apply_pending(self.root,inspect=self.clean,fault=fail)
  self.assertEqual(managed.state(self.root)['phase'],'applying')
  managed.restore(self.root,inspect=self.clean);self.assert_original()
 def test_os_releases_update_lock_after_abrupt_child_exit(self):
  self.prepare()
  code="import sys,os;from pathlib import Path;sys.path.insert(0,sys.argv[1]);import managed_runtime as m;m.read_fuses=lambda p:{'fixture':'unchanged'};m.apply_pending(Path(sys.argv[2]),inspect=lambda r:[],fault=lambda i:os._exit(86))"
  child=subprocess.run([sys.executable,'-B','-c',code,str(managed.ROOT/'scripts'),str(self.root)],capture_output=True,timeout=20)
  self.assertEqual(child.returncode,86,child.stderr)
  self.assertEqual(managed.state(self.root)['phase'],'applying')
  self.assertTrue((self.root/'profiles/launcher.lock').exists())
  managed.restore(self.root,inspect=self.clean);self.assert_original()
 def test_a_live_update_lock_cannot_be_stolen(self):
  with managed.operation_lock(self.root):
   code='import sys\nfrom pathlib import Path\nsys.path.insert(0,sys.argv[1])\nimport managed_runtime as m\ntry:\n with m.operation_lock(Path(sys.argv[2])):sys.exit(9)\nexcept ValueError:sys.exit(0)'
   result=subprocess.run([sys.executable,'-B','-c',code,str(managed.ROOT/'scripts'),str(self.root)],capture_output=True,timeout=20)
   self.assertEqual(result.returncode,0,result.stderr)
 def test_rebuilding_same_theme_does_not_accumulate_dead_archive_bytes(self):
  self.prepare();s=managed.state(self.root);candidate=self.root/s['candidate']
  original=candidate/'resources/webview.asar';size=original.stat().st_size
  for n in range(4):
   target=self.root/f'compact-{n}.asar';managed.archive_rewrite(original,target,{'webview/aemeath-wish/runtime.mjs':b'new theme'})
   self.assertEqual(target.stat().st_size,size);original=target
 def test_orphan_cleanup_preserves_pending_candidate_and_user_data(self):
  self.prepare();s=managed.state(self.root)
  import uuid
  orphan=self.root/'updates/candidates'/str(uuid.uuid4());orphan.mkdir()
  write_json(self.root,orphan/'owner.json',{'schemaVersion':1,'kind':'aemeath-update-candidate'})
  (orphan/'partial.asar').write_bytes(b'partial')
  unknown=self.root/'updates/candidates/user-notes';unknown.mkdir();(unknown/'keep.txt').write_text('keep')
  with managed.operation_lock(self.root):managed.prune_orphans(self.root)
  self.assertFalse(orphan.exists());self.assertTrue((self.root/s['candidate']).exists());self.assertTrue(unknown.exists())
 def test_tampered_payload_and_stale_runtime_are_rejected(self):
  self.prepare();s=managed.state(self.root);p=self.root/s['candidate']/'resources/webview.asar';p.write_bytes(b'tamper')
  with self.assertRaisesRegex(ValueError,'校验'):managed.apply_pending(self.root,inspect=self.clean)
  self.assert_original()
 def test_unknown_codex_version_stays_on_working_client(self):
  b=json.loads((self.build/'build-manifest.json').read_text());b['appVersion']='9.0.0';write_json(self.root,self.build/'build-manifest.json',b)
  with self.assertRaisesRegex(ValueError,'另一版'):self.prepare()
  self.assert_original();self.assertFalse((self.root/'updates/candidates').exists())
 def test_budget_rejection_leaves_active_version_and_state_intact(self):
  with patch('managed_runtime.reserve',side_effect=ValueError('4 GB')):
   with self.assertRaisesRegex(ValueError,'4 GB'):self.prepare()
  self.assert_original();self.assertFalse((self.root/'updates/candidates').exists())
 def test_cancel_prepared_update_keeps_current_and_rollback(self):
  self.prepare();s=managed.state(self.root)
  self.assertTrue(managed.cancel_prepared(self.root)['cancelled']);self.assert_original()
  self.assertFalse((self.root/s['candidate']).exists());self.assertTrue((self.root/s['recovery']/'rollback.zip').exists())
  self.assertEqual(managed.state(self.root)['phase'],'idle');self.prepare()
 def test_local_build_cannot_downgrade_installed_theme(self):
  manifest=json.loads((self.build/'build-manifest.json').read_text());manifest['themeVersion']='0.9.0';write_json(self.root,self.build/'build-manifest.json',manifest)
  with self.assertRaisesRegex(ValueError,'当前主题更新'):self.prepare()
  self.assert_original()
 def test_embedded_build_manifest_survives_removal_of_original_distribution(self):
  self.prepare();managed.apply_pending(self.root,inspect=self.clean)
  self.assertTrue(managed.verify_runtime(self.runtime))
  manifest=managed.ApplicationArchives(self.runtime).read('.vite/build/aemeath_wish/build-manifest.json')
  self.assertEqual(manifest,(self.build/'build-manifest.json').read_bytes())
 def test_corrupt_recovery_does_not_replace_a_single_file(self):
  self.prepare();managed.apply_pending(self.root,inspect=self.clean)
  after={p:p.read_bytes() for p in self.runtime.rglob('*') if p.is_file()}
  (self.root/managed.state(self.root)['recovery']/'rollback.zip').write_bytes(b'broken')
  with self.assertRaisesRegex(ValueError,'损坏'):managed.restore(self.root,inspect=self.clean)
  for p,b in after.items():self.assertEqual(p.read_bytes(),b)
 def test_inventory_counts_backups_cache_and_temporary_files(self):
  write_json(self.root,self.root/'data/settings.json',{'keep':'personal'})
  for relative in ['backgrounds_dark/image.png','backgrounds_light/image.png','updates/backup.bin','profiles/temp/upload.png']:
   p=self.root/relative;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(b'x'*1000)
  report=inventory(self.root)
  self.assertNotIn('backgrounds_dark',report['groups']);self.assertGreaterEqual(report['groups']['updates'],1000)
  self.assertGreaterEqual(report['groups']['profiles'],1000)
  with self.assertRaisesRegex(ValueError,'4 GB'):reserve(self.root,100,limit=report['bytes']+99)
 def test_cleanup_cannot_escape_scope(self):
  for p in [self.root,self.root/'data',self.root.parent/'outside']:
   with self.assertRaises(ValueError):remove_owned_tree(self.root,p,allowed_parent=self.root/'updates/candidates')
 def test_profile_witness_ignores_message_rows_but_catches_schema_and_browser_changes(self):
  folders={k:self.root/k for k in ['appData','browserData','codexHome']}
  for p in folders.values():p.mkdir()
  original={k:str(v) for k,v in folders.items()};db=folders['codexHome']/'state.sqlite'
  with closing(sqlite3.connect(db)) as conn:conn.execute('CREATE TABLE messages(body TEXT)');conn.commit()
  (folders['browserData']/'Last Version').write_text('158.0.1')
  first=witness(original)
  with closing(sqlite3.connect(db)) as conn:conn.execute('INSERT INTO messages VALUES (?)',('private message',));conn.commit()
  self.assertEqual(first,witness(original));self.assertNotIn('private',json.dumps(first))
  with closing(sqlite3.connect(db)) as conn:conn.execute('ALTER TABLE messages ADD COLUMN extra TEXT');conn.commit()
  self.assertNotEqual(first['sha256'],witness(original)['sha256'])
  before=witness(original);(folders['browserData']/'Last Version').write_text('159.0.0')
  self.assertNotEqual(before['sha256'],witness(original)['sha256'])

if __name__=='__main__':unittest.main()
