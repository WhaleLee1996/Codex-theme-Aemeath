import sys,json,copy,unittest,subprocess,os
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
sys.path.insert(0,str(Path(__file__).resolve().parent))
import test_managed_runtime as prior
from test_application_archives import asar,pe,record
import native_update as n
import managed_runtime as m
from managed_storage import write_json,file_hash,inventory
from packaging_integrity import asar_header_digest

class NativeTests(prior.ManagedTests):
 # Reuse the fixture setup, but not ManagedTests' theme-only tests.
 def setUp(self):
  super().setUp();self.addCleanup(patch.stopall)
  patch('native_update.read_fuses',return_value={'fixture':'unchanged'}).start()
  self.source=self.root/'official/app';self.source.mkdir(parents=True)
  asar(self.source/'resources/app.asar',{'package.json':b'{"version":"2.0.0"}', '.vite/build/early-bootstrap.js':b'originalBootstrap();','.vite/build/preload.js':b'originalPreload();'})
  asar(self.source/'resources/webview.asar',{'webview/index.html':b'<html><body>Native UI</body></html>','webview/unchanged.js':b'original functionality'})
  (self.source/'engine.dll').write_bytes(b'new native engine')
  (self.runtime/'obsolete.dll').write_bytes(b'old engine part')
  (self.source/'ChatGPT.exe').write_bytes(pe([record(p,asar_header_digest(self.source/p)) for p in ['resources/app.asar','resources/webview.asar']]))
  self.audit={'packageVersion':'2.0.0','contracts':{'exports':['fixture']},'archiveHeaderSha256':{p:asar_header_digest(self.source/p) for p in ['resources/app.asar','resources/webview.asar']}}
  self.adapter={**self.audit,'autoContracts':self.audit['contracts'],'adapterVersion':'2.0.0-r1','sourceFiles':{},'nativePatches':[],'loader':{'module':'./native.js'}}
  (self.root/'adapters').mkdir();write_json(self.root,self.root/'adapters/2.0.0.json',self.adapter)
  self.before={str(p.relative_to(self.runtime)):p.read_bytes() for p in self.runtime.rglob('*') if p.is_file()}
  self.personal=self.root/'data/keep-chat.sqlite';self.personal.parent.mkdir(exist_ok=True);self.personal.write_bytes(b'personal messages never restored')
  self.settings={'original':{'authorizedAt':'yes','appVersion':'1.0.0','msixVersion':'1.0','installedApp':'original','codexHome':'original-code','appData':'original-app','browserData':'original-browser'}}
  write_json(self.root,self.root/'data/launch-profile.json',self.settings)
 def prepare_native(self):return n.prepare(self.root,self.source,'2.0',audit=self.audit)
 def test_native_prepare_preserves_running_runtime_and_personal_files(self):
  self.prepare_native();self.assert_original();self.assertEqual(self.personal.read_bytes(),b'personal messages never restored')
  f=self.root/n.state(self.root)['folder'];self.assertTrue((f/'rollback.zip').is_file());self.assertFalse((f/'chrome.dll').exists())
 def test_native_apply_refuses_live_process(self):
  self.prepare_native()
  with self.assertRaisesRegex(ValueError,'完全退出'):n.apply(self.root,inspect=lambda r:[{'path':'live'}])
  self.assert_original();self.assertEqual(n.state(self.root)['phase'],'prepared')
 def test_offline_install_allows_separate_official_window_without_touching_its_files(self):
  self.prepare_native();official=(self.source/'engine.dll').read_bytes()
  n.apply(self.root,inspect=lambda r:[{'path':str(self.source/'ChatGPT.exe')}],offline=True)
  self.assertEqual(n.state(self.root)['phase'],'probe');self.assertEqual((self.source/'engine.dll').read_bytes(),official)
  self.assertEqual(self.personal.read_bytes(),b'personal messages never restored')
  n.restore(self.root,inspect=lambda r:[{'path':str(self.source/'ChatGPT.exe')}],offline=True);self.assert_original()
 def test_offline_install_still_refuses_runtime_helpers_and_unknown_paths(self):
  self.prepare_native()
  for process in [{'path':str(self.runtime/'resources/node.exe')},{'path':None},{'path':'unresolved'}]:
   with self.assertRaisesRegex(ValueError,'完全退出'):n.apply(self.root,inspect=lambda r:[process],offline=True)
  self.assert_original();self.assertEqual(n.state(self.root)['phase'],'prepared')
 def test_locked_probe_cleanup_is_deferred_without_reverting_readiness(self):
  import uuid
  folder=self.root/'updates/probes'/str(uuid.uuid4());folder.mkdir(parents=True)
  write_json(self.root,folder/'owner.json',{'kind':'aemeath-startup-probe'})
  n.save(self.root,{'phase':'ready','probeToken':'verified'})
  with patch('native_update.remove_owned_tree',side_effect=PermissionError('Windows handle still open')):
   n.cleanup_probes(self.root,inspect=self.clean)
  self.assertEqual(n.state(self.root)['phase'],'ready');self.assertTrue(folder.exists())
  self.assertEqual(len(n.read_json(self.root/'updates/probe-cleanup.json')['deferred']),1)
 def test_native_transaction_switches_all_files_then_waits_for_isolated_probe(self):
  self.prepare_native();n.apply(self.root,inspect=self.clean)
  self.assertEqual(m.active(self.root)[1]['appVersion'],'2.0.0');self.assertEqual(n.state(self.root)['phase'],'probe')
  self.assertFalse((self.runtime/'obsolete.dll').exists());self.assertEqual((self.runtime/'engine.dll').read_bytes(),b'new native engine')
  with self.assertRaises(ValueError):n.probe_confirm(self.root,'fresh')
  write_json(self.root,self.root/'updates/health.json',{'token':'fresh','probe':True,'themeVersion':'2.0.0','appVersion':'2.0.0'})
  n.probe_confirm(self.root,'fresh');self.assertEqual(n.state(self.root)['phase'],'ready')
  n.personal_open(self.root);self.assertTrue(n.state(self.root)['profileOpened'])
  with self.assertRaisesRegex(ValueError,'禁止降级'):n.restore(self.root,inspect=self.clean)
  with self.assertRaises(ValueError):n.confirm(self.root,'fresh') # probe signal cannot confirm real profile
  write_json(self.root,self.root/'updates/health.json',{'token':'personal','probe':False,'themeVersion':'2.0.0','appVersion':'2.0.0'})
  n.confirm(self.root,'personal');self.assertEqual(n.state(self.root)['phase'],'stable')
  self.assertFalse((self.root/n.state(self.root)['folder']/'rollback.zip').exists())
  self.assertEqual(self.personal.read_bytes(),b'personal messages never restored')
 def test_native_probe_failure_restores_engine_and_profile_path_metadata(self):
  self.prepare_native();n.apply(self.root,inspect=self.clean);n.restore(self.root,inspect=self.clean)
  self.assert_original();self.assertFalse((self.runtime/'engine.dll').exists());self.assertEqual(m.active(self.root)[1]['appVersion'],'1.0.0')
  self.assertEqual(json.loads((self.root/'data/launch-profile.json').read_text()),self.settings)
 def test_native_power_loss_recovers_without_current_pointer_or_stage(self):
  self.prepare_native()
  class PowerLoss(BaseException):pass
  def fault(i):raise PowerLoss()
  with self.assertRaises(PowerLoss):n.apply(self.root,inspect=self.clean,fault=fault)
  (self.runtime/'aemeath-stage.json').unlink(missing_ok=True);(self.root/'runtime/current.json').unlink(missing_ok=True)
  n.restore(self.root,inspect=self.clean);self.assert_original();self.assertEqual(m.active(self.root)[1]['appVersion'],'1.0.0')
 def test_explicit_resume_after_interrupted_install_keeps_checkpoint_and_finishes(self):
  self.prepare_native()
  class Interrupted(BaseException):pass
  with self.assertRaises(Interrupted):n.apply(self.root,inspect=self.clean,fault=lambda i:(_ for _ in ()).throw(Interrupted()))
  self.assertEqual(n.state(self.root)['phase'],'applying')
  n.apply(self.root,inspect=self.clean,resume=True)
  self.assertEqual(n.state(self.root)['phase'],'probe');self.assertEqual((self.runtime/'engine.dll').read_bytes(),b'new native engine')
  n.restore(self.root,inspect=self.clean);self.assert_original()
 def test_transaction_budget_accounts_each_write_without_repeated_inventory(self):
  folder=self.root/'budget-test';folder.mkdir();first=folder/'a';first.write_bytes(b'old')
  with patch('native_update.reserve',wraps=n.reserve) as scans:
   budget=n.TransactionBudget(self.root);base=budget.used
   for i in range(20):
    data=b'new data';n.write_stream(self.root,first,[data],{'bytes':len(data),'sha256':n.digest(data)},replace_backed_up=True,budget=budget)
   self.assertEqual(scans.call_count,1);self.assertEqual(budget.used,base+len(data)-3)
   with patch('native_update.LIMIT',budget.used):
    with self.assertRaisesRegex(ValueError,'4 GB'):budget.require(1)
 def test_native_abrupt_process_exit_releases_locks_and_recovers(self):
  self.prepare_native()
  code="import sys,os;from pathlib import Path;sys.path.insert(0,sys.argv[1]);import native_update as n;import managed_runtime as m;m.read_fuses=n.read_fuses=lambda p:{'fixture':'unchanged'};n.apply(Path(sys.argv[2]),inspect=lambda r:[],fault=lambda i:os._exit(85))"
  out=subprocess.run([sys.executable,'-B','-c',code,str(m.ROOT/'scripts'),str(self.root)],capture_output=True,timeout=30)
  self.assertEqual(out.returncode,85,out.stderr);n.restore(self.root,inspect=self.clean);self.assert_original()
 def test_changed_official_source_and_tampered_backup_stop_before_mutation(self):
  self.prepare_native();(self.source/'engine.dll').write_bytes(b'changed')
  with self.assertRaisesRegex(ValueError,'源文件'):n.apply(self.root,inspect=self.clean)
  self.assert_original()
  (self.source/'engine.dll').write_bytes(b'new native engine');f=self.root/n.state(self.root)['folder'];(f/'rollback.zip').write_bytes(b'broken')
  with self.assertRaisesRegex(ValueError,'Rollback'):n.apply(self.root,inspect=self.clean)
  self.assert_original()
 def test_unknown_contract_and_budget_refuse_without_runtime_changes(self):
  wrong=copy.deepcopy(self.audit);wrong['contracts']={'different':['x']}
  with self.assertRaises(ValueError):n.prepare(self.root,self.source,'2.0',audit=wrong)
  with patch('native_update.LIMIT',inventory(self.root)['bytes']+20_000):
   with self.assertRaisesRegex(ValueError,'4 GB'):self.prepare_native()
  self.assert_original()
 def test_forward_repair_never_changes_personal_data_or_downgrades(self):
  self.prepare_native();n.apply(self.root,inspect=self.clean)
  s=n.state(self.root);n.save(self.root,{**s,'phase':'trial','profileOpened':True})
  (self.runtime/'engine.dll').write_bytes(b'corrupt');(self.runtime/'aemeath-stage.json').unlink()
  n.repair(self.root,inspect=self.clean);self.assertEqual(m.active(self.root)[1]['appVersion'],'2.0.0')
  self.assertEqual((self.runtime/'engine.dll').read_bytes(),b'new native engine');self.assertEqual(self.personal.read_bytes(),b'personal messages never restored')
 def test_incomplete_file_write_is_recovered_from_the_verified_checkpoint(self):
  self.prepare_native();original=n.file_parts
  def broken(p):
   if p.name=='engine.dll':yield b'new';raise OSError('Disk interrupted')
   yield from original(p)
  with patch('native_update.file_parts',side_effect=broken):
   with self.assertRaises(OSError):n.apply(self.root,inspect=self.clean)
  self.assert_original()
 def test_newer_personal_theme_is_never_replaced_by_an_older_local_build(self):
  stage=m.read_json(self.runtime/'aemeath-stage.json');stage['themeVersion']='3.0.0';write_json(self.root,self.runtime/'aemeath-stage.json',stage)
  with patch('native_update.verify_runtime',return_value=True):
   with self.assertRaisesRegex(ValueError,'旧主题'):self.prepare_native()

 def test_theme_update_after_native_upgrade_refreshes_the_forward_repair_recipe(self):
  self.prepare_native();n.apply(self.root,inspect=self.clean)
  state=n.state(self.root);n.save(self.root,{**state,'phase':'trial','profileOpened':True})
  # Simulate another signed theme update on this same native engine.
  build=json.loads((self.build/'build-manifest.json').read_text());build.update(appVersion='2.0.0',themeVersion='3.0.0');write_json(self.root,self.build/'build-manifest.json',build)
  m.prepare_theme(self.root);m.apply_pending(self.root,inspect=self.clean)
  write_json(self.root,self.root/'updates/health.json',{'token':'latest','themeVersion':'3.0.0','appVersion':'2.0.0'})
  m.confirm(self.root,'latest')
  (self.runtime/'engine.dll').write_bytes(b'broken')
  n.repair(self.root,inspect=self.clean)
  self.assertEqual(m.active(self.root)[1]['themeVersion'],'3.0.0');self.assertEqual(self.personal.read_bytes(),b'personal messages never restored')

# unittest inheritance would otherwise run the old suite twice.
for _name in list(vars(prior.ManagedTests)):
 if _name.startswith('test_') and _name not in vars(NativeTests):setattr(NativeTests,_name,None)
