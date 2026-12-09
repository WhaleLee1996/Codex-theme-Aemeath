import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {maintain} from './auto-policy.mjs';
import {runUpdate} from './update-client.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const read=(name,otherwise=null)=>{try{return JSON.parse(fs.readFileSync(path.join(root,name),'utf8').replace(/^\uFEFF/,''));}catch(e){if(e.code==='ENOENT')return otherwise;throw e;}};
export function python(script,action,...args){
 let raw;try{raw=execFileSync('python',['-B',path.join(root,'scripts',script),action,...args],{cwd:root,windowsHide:true,encoding:'utf8',env:{...process.env,PYTHONIOENCODING:'utf-8'},timeout:600000,maxBuffer:3_000_000});}
 catch(e){let value;try{value=JSON.parse(e.stdout);}catch{}throw Error(value?.error||e.stderr?.trim()||e.message);}
 return JSON.parse(raw);
}
export function inspect(){
 const powershell=path.join(process.env.SystemRoot??'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
 const value=JSON.parse(execFileSync(powershell,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(root,'scripts/inspect-launch.ps1')],{encoding:'utf8',windowsHide:true,timeout:30000}).replace(/^\uFEFF/,''));
 if(!Array.isArray(value.processes)||!Array.isArray(value.packages))throw Error('无法确认运行中的窗口');
 return value;
}
const nativeState=()=>read('updates/native-state.json',{phase:'idle'}),themeState=()=>read('updates/state.json',{phase:'idle'});
function current(){const p=read('runtime/current.json');return read(path.join(p.runtime,'aemeath-stage.json'));}
function writeReport(report){const file=path.join(root,'updates/auto-status.json');fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file+'.writing',JSON.stringify({...report,at:new Date().toISOString()},null,2)+'\n');fs.renameSync(file+'.writing',file);}
export function progress(message,state='working'){const file=path.join(root,'updates/startup-progress.json'),s=read('updates/startup-progress.json');if(!s||s.token!==process.env.AEMEATH_PROGRESS_TOKEN)return;fs.writeFileSync(file+'.writing',JSON.stringify({...s,state,message}));fs.renameSync(file+'.writing',file);}
export async function probeNative({offline=false}={}){
 progress('新版已安装，正在用空资料验证启动…');
 const pointer=read('runtime/current.json'),runtime=path.join(root,pointer.runtime),token=crypto.randomUUID();
 const isBusy=()=>inspect().processes.some(p=>!offline||!p.path||!path.isAbsolute(p.path)||(()=>{const rel=path.relative(path.join(root,'runtime'),p.path);return !rel.startsWith('..')&&!path.isAbsolute(rel);})());
 if(isBusy())throw Error('小爱运行副本仍在使用，不能启动隔离检查');
 python('managed_runtime.py','reserve','--bytes','80000000');
 const parent=path.join(root,'updates/probes'),folder=path.join(parent,token);
 for(const p of [path.join(root,'updates'),parent]){if(fs.existsSync(p)&&fs.lstatSync(p).isSymbolicLink())throw Error('探测目录不能是链接');fs.mkdirSync(p,{recursive:true});}
 fs.mkdirSync(folder);fs.writeFileSync(path.join(folder,'owner.json'),JSON.stringify({kind:'aemeath-startup-probe'}));
 for(const n of ['app','codex','temp'])fs.mkdirSync(path.join(folder,n));
 const env={...process.env,CODEX_ELECTRON_USER_DATA_PATH:path.join(folder,'app'),CODEX_HOME:path.join(folder,'codex'),TEMP:path.join(folder,'temp'),TMP:path.join(folder,'temp'),AEMEATH_STARTUP_PROBE:'1',AEMEATH_LAUNCH_TOKEN:token};delete env.AEMEATH_WISH_DISABLE;
 const log=path.join(root,'diagnostics/last-native-probe.log');fs.mkdirSync(path.dirname(log),{recursive:true});fs.writeFileSync(log,'');let logged=0;
 const child=spawn(path.join(runtime,'ChatGPT.exe'),['--user-data-dir='+path.join(folder,'app'),'--disk-cache-size=16777216','--media-cache-size=16777216','--disable-gpu-shader-disk-cache','--enable-logging=stderr'],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
 const record=b=>{const part=b.subarray(0,Math.max(0,1_000_000-logged));if(part.length){fs.appendFileSync(log,part);logged+=part.length;}};child.stdout.on('data',record);child.stderr.on('data',record);
 let timer;
 try{
  await new Promise((resolve,reject)=>{timer=setTimeout(()=>reject(Error('隔离启动检查超时；等待它正常退出后再恢复')),65000);child.once('error',reject);child.once('exit',()=>resolve());});
  for(let i=0;i<10;i++){if(!isBusy())break;await new Promise(r=>setTimeout(r,1000));}
  if(isBusy())throw Error('隔离检查的进程仍在退出，已停止切换');
  python('native_update.py','probe-confirm','--token',token);
 }finally{
  clearTimeout(timer);
  // Python checks reparse points recursively before deleting this owned profile.
  try{if(!isBusy())python('native_update.py','cleanup-probes',...(offline?['--offline']:[]));}catch(error){
   // Neither deferred cleanup nor warning persistence can invalidate readiness.
   try{fs.writeFileSync(path.join(root,'updates/probe-cleanup-warning.json'),JSON.stringify({message:error.message,at:Date.now()}));}catch{}
  }
 }
}
async function recoverInterrupted(){
 let s=nativeState();
 if(['applying','restoring','probe'].includes(s.phase)&&!s.profileOpened)python('native_update.py','recover');
 else if(s.phase==='repairing'||s.phase==='trial'&&s.profileOpened)python('native_update.py','repair');
 const t=themeState();
 if(['applying','restoring'].includes(t.phase)||t.phase==='trial'&&process.env.AEMEATH_RESUME_TRIAL!=='1')python('managed_runtime.py','recover');
}
async function verifyOrRepair(){
 try{return python('managed_runtime.py','verify');}catch(error){
  const n=nativeState(),t=themeState();
  if(n.profileOpened&&n.folder)python('native_update.py','repair');
  else if(n.folder&&['prepared','probe','ready','applying','restoring'].includes(n.phase))python('native_update.py','recover');
  else if(t.recovery&&['stable','trial','applying','restoring'].includes(t.phase))python('managed_runtime.py','recover');
  else throw error;
  return python('managed_runtime.py','verify');
 }
}
export async function automaticCare(options={}){
 progress('正在自检、确认版本和可用空间…');
 const operations={inspect,recoverInterrupted,verifyOrRepair,
  cleanup:async()=>{python('native_update.py','cleanup');},
  refreshTheme:async()=>{
   const previous=read('updates/auto-network.json',{}),stage=current();
   if(!options.force&&previous.appVersion===stage.appVersion&&Date.now()-previous.checkedAt<6*3600_000)return;
   try{await runUpdate('cache');}finally{fs.writeFileSync(path.join(root,'updates/auto-network.json'),JSON.stringify({appVersion:stage.appVersion,checkedAt:Date.now()}));}
  },
  status:async()=>{const c=current();return {appVersion:c.appVersion,themeVersion:c.themeVersion,buildVersion:read('dist/build-manifest.json').themeVersion,theme:themeState(),native:nativeState()};},
  installedVersion:async probe=>{const installed=probe.packages.find(p=>p.name==='OpenAI.Codex');if(!installed)return null;const app=path.join(installed.installLocation,'app');return {...python('native_update.py','version','--app',app),app,msix:installed.version};},
  prepareNative:async installed=>{progress('正在准备新版和压缩恢复包，首次可能需要几分钟…');return python('native_update.py','prepare','--app',installed.app,'--msix',installed.msix);},
  prepareTheme:async()=>python('native_update.py','prepare-theme'),
  applyNative:async()=>{progress('正在校验并安装新版，保持单份运行环境…');return python('native_update.py','apply');},probeNative,
  restoreNative:async()=>python('native_update.py','recover'),
  applyTheme:async()=>python('managed_runtime.py','apply')
 };
 const report=await maintain(operations,options);writeReport(report);return report;
}
const cli=process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url);
if(cli){const action=process.argv[2]??'prepare';Promise.resolve().then(async()=>{
 if(action==='install'){
  let n=nativeState();
  if(['prepared','applying','probe'].includes(n.phase)&&!n.profileOpened){
   try{if(n.phase!=='probe')python('native_update.py','apply','--offline',...(n.phase==='applying'?['--resume']:[]));await probeNative({offline:true});}
   catch(error){n=nativeState();if(!n.profileOpened&&['prepared','applying','restoring','probe','ready'].includes(n.phase))python('native_update.py','recover','--offline');throw error;}
  }else if(n.phase==='restoring'&&!n.profileOpened)python('native_update.py','recover','--offline');
  else if(themeState().phase==='prepared')python('managed_runtime.py','apply');
  python('managed_runtime.py','verify');
  const requiresExit=inspect().processes.length>0;
  return {prepared:true,requiresExit,message:requiresExit?'小爱程序已准备好。请保存当前内容并从菜单完全退出 Codex，再打开小爱日常入口。':'小爱程序已准备好，可以打开。'};
 }
 if(action==='status'){const base=python('managed_runtime.py','status');return {...base,nativeUpdate:nativeState(),automatic:read('updates/auto-status.json')};}
 if(action==='check')return await runUpdate('check');
 if(action==='recover'){const n=nativeState();if(n.folder&&['prepared','probe','ready','trial','applying','restoring','repairing'].includes(n.phase))return python('native_update.py',n.profileOpened?'repair':'recover');return python('managed_runtime.py','recover');}
 if(action==='repair'){await recoverInterrupted();await verifyOrRepair();return {repaired:true};}
 if(action==='prepare'||action==='download'){const r=await automaticCare({prepareOnly:true,force:true});return {...r,message:r.notes?.length?r.notes.map(x=>x.message).join('\n'):'自动检查完成，已准备可验证的更新；退出后从日常入口打开即可。'};}
 if(action==='start')return automaticCare();throw Error('未知维护操作');
}).then(v=>console.log(JSON.stringify(v))).catch(e=>{console.log(JSON.stringify({error:e.message}));process.exitCode=1;});}
