import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {spawnSync,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {decodeRelease,fetchRelease,compareVersions} from './update-protocol.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const execFileAsync=promisify(execFile);
async function download(url){
 if(process.platform!=='win32')return fetchRelease(url);
 const powershell=path.join(process.env.SystemRoot??'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
 try{
  const {stdout}=await execFileAsync(powershell,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(root,'scripts/download-update.ps1'),'-Url',url],{encoding:'utf8',windowsHide:true,timeout:25000,maxBuffer:6_000_000});
  return Buffer.from(stdout.trim(),'base64');
 }catch(error){throw Error(error.stderr?.trim()||'暂时无法连接更新服务器；当前小爱可以继续使用。');}
}
const read=name=>JSON.parse(fs.readFileSync(path.join(root,name),'utf8').replace(/^\uFEFF/,''));
const python=(args)=>{
 const result=spawnSync('python',['-B',...args],{cwd:root,encoding:'utf8',windowsHide:true,env:{...process.env,PYTHONIOENCODING:'utf-8'},timeout:300000,maxBuffer:2_000_000});
 if(result.error)throw result.error;
 let value;try{value=JSON.parse(result.stdout);}catch{throw Error(result.stderr||'更新工具没有返回结果');}
 if(result.status!==0)throw Error(value.error||result.stderr||'更新失败');return value;
};
export async function runUpdate(command='check'){
 if(!['check','download','status','cache'].includes(command))throw Error('未知更新操作');
 const report=python(['scripts/managed_runtime.py','status']);
 if(command==='status')return report;
 const channel=read('data/update-channel.json');
 const raw=await download(channel.url),release=decodeRelease(raw,channel.publicKey);
 if(compareVersions(release.themeVersion,report.themeVersion)<=0)return {status:'up-to-date',message:'当前小爱已是此渠道的最新版本。',...report};
 if(release.appVersion!==report.appVersion)return {status:'awaiting-adapter',message:'发现更新，但需要相应 Codex 运行适配。当前小爱继续保留。',themeVersion:release.themeVersion,appVersion:release.appVersion};
 if(command==='check')return {status:'available',message:`小爱 ${release.themeVersion} 可以更新。`,themeVersion:release.themeVersion};
 if(!['idle','stable','rolled-back'].includes(report.update.phase))throw Error('已有准备好的更新，请先安装或恢复');
 // Validate the complete signed release before creating any project files.
 const size=release.files.reduce((n,f)=>n+f.bytes,0);
 python(['scripts/managed_runtime.py','reserve','--bytes',String(size+1_000_000)]);
 const parent=path.join(root,'updates','downloads');
 for(const folder of [path.join(root,'updates'),parent]){
  if(fs.existsSync(folder)&&fs.lstatSync(folder).isSymbolicLink())throw Error('下载目录不能是链接');
  fs.mkdirSync(folder,{recursive:true});
 }
 const build=path.join(parent,randomUUID());fs.mkdirSync(build);
 try{
  for(const file of release.files)fs.writeFileSync(path.join(build,file.name),file.contents,{flag:'wx'});
  if(command==='cache'){
   const local=read('dist/build-manifest.json');
   if(compareVersions(release.themeVersion,local.themeVersion)>0){
    // Authenticated files only. The launcher uses them after this complete write.
    for(const file of release.files){const target=path.join(root,'dist',file.name);fs.writeFileSync(target+'.writing',file.contents);fs.renameSync(target+'.writing',target);}
   }
   return {status:'cached',themeVersion:release.themeVersion};
  }
  const result=python(['scripts/managed_runtime.py','prepare','--build',build]);
  return {status:'prepared',message:'更新已校验并准备好。保存草稿后重启即可应用。',...result};
 }finally{
  for(const file of release.files){const target=path.join(build,file.name);if(fs.existsSync(target))fs.unlinkSync(target);}
  fs.rmdirSync(build);
 }
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))runUpdate(process.argv[2]??'check').then(value=>console.log(JSON.stringify(value))).catch(error=>{console.log(JSON.stringify({error:error.message}));process.exitCode=1;});
