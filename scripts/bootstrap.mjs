// Independent, signed control-plane updater. Imports Node built-ins only so a
// half-written manager can be restored before loading any application scripts.
import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import {gunzipSync} from 'node:zlib';
import {spawn,execFileSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
const read=(p,d=null)=>{try{return JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));}catch(e){if(e.code==='ENOENT')return d;throw e;}};
const json=(p,v)=>{fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p+'.writing',JSON.stringify(v,null,2)+'\n');fs.renameSync(p+'.writing',p);};
const version=v=>typeof v==='string'&&/^\d+\.\d+\.\d+$/.test(v);
export function newer(a,b){if(!version(a)||!version(b))throw Error('Invalid controller version');const x=a.split('.').map(Number),y=b.split('.').map(Number);for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]>y[i];return false;}
export function allowed(name){return /^(?:scripts\/[a-z][a-z0-9_-]*\.(?:mjs|py|ps1)|src\/[a-z][a-z0-9-]*\.(?:mjs|cjs|json|html|css)|dist\/[a-z][a-z0-9-]*\.(?:mjs|cjs|css|json)|adapters\/\d+\.\d+\.\d+\.json|package(?:-lock)?\.json)$/.test(name);}
export function checked(base,name){
 if(typeof name!=='string'||name.includes('\\')||name.split('/').some(x=>['..','.',''].includes(x)))throw Error('Unsafe maintenance path');
 const target=path.resolve(base,name),rel=path.relative(base,target);if(rel.startsWith('..')||path.isAbsolute(rel))throw Error('Maintenance path outside project');
 let cursor=base;for(const part of name.split('/')){cursor=path.join(cursor,part);if(fs.existsSync(cursor)&&fs.lstatSync(cursor).isSymbolicLink())throw Error('Maintenance path contains a link');}return target;
}
export function decodeControl(raw,key){
 if(raw.length>4_000_000)throw Error('Control download too large');const e=JSON.parse(raw),b=Buffer.from(e.payload??'','base64');
 if(e.schemaVersion!==1||!crypto.verify(null,b,key,Buffer.from(e.signature??'','base64')))throw Error('Control signature mismatch');
 const v=JSON.parse(gunzipSync(b,{maxOutputLength:12_000_000}));
 if(v.kind!=='aemeath-maintenance'||v.schemaVersion!==1||!version(v.version)||!Array.isArray(v.files)||v.files.length>200)throw Error('Invalid control release');
 const names=new Set();let total=0;
 for(const f of v.files){if(!allowed(f.name)||names.has(f.name))throw Error('Invalid control path');names.add(f.name);f.contents=Buffer.from(f.data,'base64');total+=f.contents.length;if(total>12_000_000||f.bytes!==f.contents.length||digest(f.contents)!==f.sha256)throw Error('Control payload mismatch');}
 for(const name of ['scripts/bootstrap.mjs','scripts/launch.mjs','scripts/auto-care.mjs','scripts/native_update.py','scripts/managed_runtime.py','dist/build-manifest.json','package.json'])if(!names.has(name))throw Error('Incomplete maintenance release');
 if(JSON.parse(v.files.find(f=>f.name==='package.json').contents).version!==v.version||JSON.parse(v.files.find(f=>f.name==='dist/build-manifest.json').contents).themeVersion!==v.version)throw Error('Controller/build versions differ');
 return v;
}
function usage(base){let bytes=0;for(const top of fs.readdirSync(base,{withFileTypes:true})){if(['backgrounds_dark','backgrounds_light'].includes(top.name)&&top.isDirectory())continue;const stack=[path.join(base,top.name)];while(stack.length){const p=stack.pop();let s;try{s=fs.lstatSync(p);}catch(e){if(e.code==='ENOENT')continue;throw e;}if(s.isSymbolicLink()){bytes+=s.size;continue;}if(s.isDirectory())for(const name of fs.readdirSync(p))stack.push(path.join(p,name));else bytes+=s.size;}}return bytes;}
function reserve(base,bytes){if(usage(base)+bytes>4_000_000_000)throw Error('控制更新将超过 4 GB，保留当前版本');const d=fs.statfsSync(base);if(d.bavail*d.bsize<bytes+64_000_000)throw Error('磁盘空间不足');}
const journal=base=>path.join(base,'updates/controller-state.json');
function operationIdle(base){
 const owner=read(path.join(base,'updates/operation-owner.json'),{});if(owner.pid){try{process.kill(owner.pid,0);throw Error('另一个安装操作仍在运行');}catch(e){if(e.code!=='ESRCH')throw e;}}
}
export function recoverControl(base){
 operationIdle(base);
 const j=read(journal(base));if(!j||j.phase!=='applying')return false;
 const folder=checked(base,j.folder),plan=read(path.join(folder,'plan.json'));
 if(digest(fs.readFileSync(path.join(folder,'plan.json')))!==j.planSha256)throw Error('Control rollback plan changed');
 for(const f of plan.files){if(!allowed(f.name))throw Error('Unsafe rollback path');if(f.before!==null&&digest(fs.readFileSync(path.join(folder,'old',f.name)))!==f.before)throw Error('Control rollback changed');}
 for(const f of plan.files){const dest=checked(base,f.name);if(f.before===null){fs.rmSync(dest,{force:true});continue;}fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(path.join(folder,'old',f.name),dest+'.writing');fs.renameSync(dest+'.writing',dest);}
 json(journal(base),{...j,phase:'rolled-back'});return true;
}
export function installControl(base,release,{fault=()=>{}}={}){
 recoverControl(base);const size=release.files.reduce((n,f)=>n+f.bytes,0);reserve(base,size*3+5_000_000);
 const name='updates/controller/'+crypto.randomUUID(),folder=checked(base,name);fs.mkdirSync(folder,{recursive:true});
 const plan={files:[]};for(const f of release.files){const target=checked(base,f.name),before=fs.existsSync(target)?digest(fs.readFileSync(target)):null;plan.files.push({name:f.name,before,after:f.sha256});if(before!==null){const old=path.join(folder,'old',f.name);fs.mkdirSync(path.dirname(old),{recursive:true});fs.copyFileSync(target,old);}const next=path.join(folder,'new',f.name);fs.mkdirSync(path.dirname(next),{recursive:true});fs.writeFileSync(next,f.contents);}
 json(path.join(folder,'plan.json'),plan);json(journal(base),{phase:'applying',folder:name,planSha256:digest(fs.readFileSync(path.join(folder,'plan.json'))),version:release.version});
 try{for(const [i,f]of release.files.entries()){const dest=checked(base,f.name);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(path.join(folder,'new',f.name),dest+'.writing');if(digest(fs.readFileSync(dest+'.writing'))!==f.sha256)throw Error('Control install mismatch');fs.renameSync(dest+'.writing',dest);fault(i);}
 json(journal(base),{...read(journal(base)),phase:'stable'});
 }catch(e){recoverControl(base);throw e;}
 // Keep one tiny manager rollback, remove only named generated transactions.
 const parent=checked(base,'updates/controller');for(const n of fs.readdirSync(parent)){if(n===path.basename(folder)||!/^[-a-f0-9]{36}$/.test(n))continue;const f=checked(base,'updates/controller/'+n);if(read(path.join(f,'plan.json'))?.files){removeCheckedTree(base,f);}}
 removeCheckedTree(base,path.join(folder,'new'));return {updated:true,version:release.version};
}
function removeCheckedTree(base,folder){const stack=[folder];while(stack.length){const p=stack.pop();checked(base,path.relative(base,p).replaceAll('\\','/'));if(fs.lstatSync(p).isDirectory())for(const n of fs.readdirSync(p))stack.push(path.join(p,n));}fs.rmSync(folder,{recursive:true});}
export async function refreshControl(base,{force=false,install=true}={}){
 const channel=read(path.join(base,'data/update-channel.json')),old=read(path.join(base,'updates/controller-network.json'),{});
 if(!channel)return {status:'no-channel'};if(!force&&Date.now()-old.checkedAt<6*3600_000)return {status:'cached'};
 const url=new URL('control-channel.json',channel.url);if(url.protocol!=='https:'||url.username||url.password)throw Error('Untrusted control URL');
 const ps=path.join(process.env.SystemRoot??'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
 try{const raw=Buffer.from(execFileSync(ps,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(base,'scripts/download-update.ps1'),'-Url',url.href],{encoding:'utf8',windowsHide:true,timeout:25000,maxBuffer:6_000_000}).trim(),'base64');
 const release=decodeControl(raw,channel.publicKey),current=read(path.join(base,'package.json')).version;
 if(!newer(release.version,current))return {status:'up-to-date',version:release.version};
 return install?installControl(base,release):{status:'available',version:release.version};
 }finally{json(path.join(base,'updates/controller-network.json'),{checkedAt:Date.now()});}
}
async function main(){
 const args=process.argv.slice(2);if(args[0]==='--check-control'){console.log(JSON.stringify(await refreshControl(root,{force:true,install:false})));return;}
 if(!args.includes('--check')){
  // This lock covers the bootstrap as well as script replacement. A live owner
  // cannot be stolen; a crashed process leaves a recoverable transaction.
  const lock=path.join(root,'profiles/bootstrap.lock'),claim=lock+'.'+crypto.randomUUID();fs.mkdirSync(path.dirname(lock),{recursive:true});fs.writeFileSync(claim,String(process.pid));
  try{if(fs.existsSync(lock)){const pid=Number(fs.readFileSync(lock,'utf8'));let alive=true;try{process.kill(pid,0);}catch(e){if(e.code==='ESRCH')alive=false;}if(!Number.isSafeInteger(pid)||pid<=0||alive)throw Error('另一个日常入口正在准备');fs.unlinkSync(lock);}fs.linkSync(claim,lock);json(path.join(root,'profiles/bootstrap-owner.json'),{pid:process.pid});
   recoverControl(root);
   const ps=path.join(process.env.SystemRoot??'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
   const probe=JSON.parse(execFileSync(ps,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(root,'scripts/inspect-launch.ps1')],{encoding:'utf8',windowsHide:true,timeout:30000}));
   if(!probe.processes.length){
    const token=crypto.randomUUID();process.env.AEMEATH_PROGRESS_TOKEN=token;
    json(path.join(root,'updates/startup-progress.json'),{token,ownerPid:process.pid,state:'working',message:'正在检查小爱和在线更新…'});
    const progress=spawn(ps,['-NoProfile','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-File',path.join(root,'scripts/startup-progress.ps1'),'-OwnerPid',String(process.pid),'-Token',token],{cwd:root,windowsHide:true,stdio:'ignore',detached:true});progress.on('error',()=>{});progress.unref();
   }
   if(!probe.processes.length)try{await refreshControl(root);}catch(e){json(path.join(root,'updates/controller-status.json'),{status:'deferred',message:e.message.slice(0,500),at:Date.now()});}
  }finally{if(fs.existsSync(lock)&&fs.readFileSync(lock,'utf8')===String(process.pid)){json(path.join(root,'profiles/bootstrap-owner.json'),{pid:0});fs.unlinkSync(lock);}fs.unlinkSync(claim);}
 }
 await new Promise((resolve,reject)=>{const c=spawn(process.execPath,[path.join(root,'scripts/launch.mjs'),...args],{cwd:root,windowsHide:true,stdio:'inherit'});c.once('error',reject);c.once('exit',code=>{const p=path.join(root,'updates/startup-progress.json'),s=read(p);if(process.env.AEMEATH_PROGRESS_TOKEN&&s?.token===process.env.AEMEATH_PROGRESS_TOKEN)json(p,{...s,state:'finished'});process.exitCode=code??1;resolve();});});
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{const p=path.join(root,'updates/startup-progress.json'),s=read(p);if(process.env.AEMEATH_PROGRESS_TOKEN&&s?.token===process.env.AEMEATH_PROGRESS_TOKEN)json(p,{...s,state:'failed'});console.error(e.message);process.exitCode=1;});
