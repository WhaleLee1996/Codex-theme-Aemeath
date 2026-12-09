import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {automaticCare,progress} from './auto-care.mjs';
import {parseLaunchArgs,createLaunchPlan,launchProblems,validateLaunchFiles,acquireLaunchLock,resolveRuntime} from './launch-plan.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const read=name=>JSON.parse(fs.readFileSync(path.join(root,name),'utf8').replace(/^\uFEFF/,''));
const optional=name=>{try{return read(name);}catch(error){if(error.code==='ENOENT')return null;throw error;}};
function python(script,action,...args){
 const raw=execFileSync('python',['-B',path.join(root,'scripts',script),action,...args],{cwd:root,windowsHide:true,encoding:'utf8',env:{...process.env,PYTHONIOENCODING:'utf-8'},timeout:300000,maxBuffer:2_000_000});
 return JSON.parse(raw);
}
function inspect(){
 if(process.platform!=='win32')throw Error('日常启动入口仅支持 Windows。');
 const powershell=path.join(process.env.SystemRoot??'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
 const value=JSON.parse(execFileSync(powershell,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(root,'scripts/inspect-launch.ps1')],{encoding:'utf8',windowsHide:true,timeout:30000}).replace(/^\uFEFF/,''));
 if(!Array.isArray(value.processes)||!Array.isArray(value.packages))throw Error('无法检查运行实例');
 try{value.profileCompatibility=python('profile_guard.py','check');}catch{value.profileCompatibility={compatible:false};}
 return value;
}
function boundedLog(buffer){
 const folder=path.join(root,'logs'),file=path.join(folder,'managed-current.log');fs.mkdirSync(folder,{recursive:true});
 if(fs.existsSync(file)&&fs.statSync(file).size+buffer.length>5_000_000){
  const previous=path.join(folder,'managed-previous.log');if(fs.existsSync(previous))fs.unlinkSync(previous);fs.renameSync(file,previous);
 }
 fs.appendFileSync(file,buffer.length>1_000_000?buffer.subarray(buffer.length-1_000_000):buffer);
}
const runToken=crypto.randomUUID();
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function main(){
 const options=parseLaunchArgs(process.argv.slice(2));
 let probe=inspect();
 if(!options.check&&!probe.processes.length){await automaticCare({native:options.native});probe=inspect();}
 const manifest=read('runtime/current.json'),stage=read(path.relative(root,path.join(resolveRuntime(root,manifest),'aemeath-stage.json'))),settings=optional('data/launch-profile.json');
 const plan=createLaunchPlan({root,manifest,stage,settings,options});validateLaunchFiles(plan);
 const summary={executable:plan.executable,profileMode:plan.profileMode,appData:plan.appData,browserData:plan.browserData,codexHome:plan.codexHome,themeDisabled:plan.themeDisabled};
 const problems=launchProblems(plan,settings,probe);
 if(options.check){console.log(JSON.stringify({...summary,readyToLaunch:!problems.length,problems,probe,checkOnly:true},null,2));return;}
 if(problems.length)throw Error(problems.join('\n'));
 python('managed_runtime.py','reserve','--bytes','16000000');
 const release=acquireLaunchLock(root);
 let child;
 try{
  if(plan.profileMode==='isolated')for(const dir of [plan.appData,plan.codexHome])fs.mkdirSync(dir,{recursive:true});
  fs.mkdirSync(plan.temp,{recursive:true});fs.mkdirSync(path.join(root,'diagnostics'),{recursive:true});
  const token=crypto.randomUUID();plan.env.AEMEATH_LAUNCH_TOKEN=token;
  const startedAt=new Date().toISOString();
  const record={...summary,startedAt,launcherToken:runToken,themeVersion:stage.themeVersion,buildManifestSha256:stage.buildManifestSha256,adapterVersion:stage.adapterVersion,nativeVisualAcceptance:false};
  if(optional('updates/native-state.json')?.phase==='ready')python('native_update.py','personal-open');
  progress('检查完成，正在打开小爱…');
  child=spawn(plan.executable,plan.args,{cwd:root,env:plan.env,detached:true,stdio:['ignore','pipe','pipe'],windowsHide:false});
  child.stdout.on('data',boundedLog);child.stderr.on('data',boundedLog);
  const writeRecord=()=>fs.writeFileSync(path.join(root,'diagnostics/last-launch.json'),JSON.stringify(record,null,2)+'\n');
  record.pid=child.pid;record.state='starting';writeRecord();
  let healthy=false,launched=false,finished=false;
  const timer=setInterval(()=>{
   if(finished)return;
   try{
   const elapsed=Date.now()-Date.parse(startedAt);
   const health=optional('updates/health.json');
   if(!healthy&&health?.token===token&&health.themeVersion===stage.themeVersion&&health.appVersion===stage.appVersion){
    if(optional('updates/state.json')?.phase==='trial')python('managed_runtime.py','confirm','--token',token);
    if(['trial','stable'].includes(optional('updates/native-state.json')?.phase))python('native_update.py','confirm','--token',token);
    healthy=true;progress('小爱已就绪','ready');record.themeReadyObserved=true;writeRecord();
   }
   if(!launched&&elapsed>=8000){
    launched=true;progress('小爱已打开','ready');release();Object.assign(record,{state:'running-after-startup',observedAt:new Date().toISOString(),observedForMs:elapsed,themeReadyObserved:healthy});writeRecord();
   }
   }catch(error){boundedLog(Buffer.from('[launcher] '+error.message+'\n'));}
  },1000);
  await new Promise((resolve,reject)=>{
   child.once('error',error=>{finished=true;clearInterval(timer);record.state='spawn-failed';record.error=error.message;writeRecord();reject(error);});
   child.once('exit',async(code,signal)=>{
    finished=true;clearInterval(timer);record.exitCode=code;record.signal=signal;
    try{
     // Wait for the application's own children to finish normally. Never kill.
     let remaining=true;
     for(let i=0;i<20;i++){if(!inspect().processes.length){remaining=false;break;}await delay(1000);}
     if(!healthy&&optional('updates/state.json')?.phase==='trial'&&!remaining){
      python('managed_runtime.py','recover');record.state='update-restored-after-early-exit';writeRecord();reject(Error('新主题未完成就绪检查，已经恢复上一版。请重新打开小爱。'));return;
     }
     if(!remaining&&plan.profileMode==='original'&&(healthy||launched))python('profile_guard.py','capture');
     if(!launched||!healthy&&!plan.themeDisabled){record.state='exited-before-startup-check';writeRecord();reject(Error('应用启动后提前退出；请打开更新与恢复。'));return;}
     record.endedAt=new Date().toISOString();record.themeReadyObserved=healthy;writeRecord();resolve();
    }catch(error){reject(error);}
   });
  });
 }finally{release();}
}
async function run(){
 try{await main();}catch(error){
  // Retry once after an actual early-start failure and complete normal exit.
  // Busy/profile-policy failures never trigger file changes or a restart loop.
  const record=optional('diagnostics/last-launch.json');
  if(record?.launcherToken===runToken&&!process.argv.includes('--check')&&['spawn-failed','exited-before-startup-check','update-restored-after-early-exit'].includes(record?.state)&&Date.now()-Date.parse(record.startedAt)<120000&&!inspect().processes.length){
   boundedLog(Buffer.from('[automatic recovery] '+error.message+'\n'));
   if(optional('updates/native-state.json')?.profileOpened)python('native_update.py','repair');
   await main();return;
  }
  throw error;
 }
}
run().catch(error=>{console.error(error.message);process.exitCode=1;});
