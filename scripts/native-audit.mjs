// Read the installed, signed distribution. No native module factories run.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
export function openAsar(filename){
 const fd=fs.openSync(filename,'r'),prefix=Buffer.alloc(16);fs.readSync(fd,prefix,0,16,0);
 const length=prefix.readUInt32LE(12);if(prefix.readUInt32LE(0)!==4||length>64*1024*1024)throw Error('Invalid ASAR header');
 const raw=Buffer.alloc(length);if(fs.readSync(fd,raw,0,length,16)!==length)throw Error('Truncated ASAR');
 const tree=JSON.parse(raw),offset=8+prefix.readUInt32LE(4);
 return {headerSha256:hash(raw),close:()=>fs.closeSync(fd),
  *names(node=tree,prefix=''){for(const[k,v]of Object.entries(node.files??{})){const name=prefix+k;if(v.files)yield*this.names(v,name+'/');else if(v.offset!==undefined&&!v.unpacked)yield name;}},
  read(name){let node=tree;for(const part of name.split('/')){if(!part||part==='..')throw Error('Invalid entry');node=node.files[part];}const value=Buffer.alloc(node.size);if(fs.readSync(fd,value,0,value.length,offset+Number(node.offset))!==value.length)throw Error('Truncated entry');return value;}
 };
}
export async function auditNative(app){
 const archives=Object.fromEntries(['resources/app.asar','resources/webview.asar'].map(n=>[n,openAsar(path.join(app,n))]));
 try{
 const main=archives['resources/app.asar'],web=archives['resources/webview.asar'];
 const pkg=JSON.parse(main.read('package.json')),sources={},factoryRecords={},factorySources={};
 const ids=['GaA7','Kwur','kK7d','Wbxh','Sd8U','CiLO','Q840','OM8g'];
 const markers=['readLocalProjects','readRemoteProjects','readSelection','readMemberships','localThreadCatalog','CODEX_ELECTRON_USER_DATA_PATH','data-codex-composer-root','data-thread-find-composer','data-slate-sidebar-content','data-app-shell-workspace','data-app-shell-surface-backing','footer-A8ZvKV','root-HUUPVC','background-uNUrfY','shell-yWQKe6','content-ymUHGU','CodeBlockPlaceholder-rW0eah','MermaidBlock-zsG6ii'];
 const observed=new Set(),loaders=[];let patchFile,patchText;
 for(const [archiveName,ar]of Object.entries(archives))for(const name of ar.names()){
  if(!name.endsWith('.js')&&!name.endsWith('.css')&&!['package.json','webview/index.html'].includes(name))continue;
  const bytes=ar.read(name),text=bytes.toString('utf8');
  for(const m of markers)if(text.includes(m))observed.add(m);
  const relevant=ids.some(id=>new RegExp('(?:[,{])'+id+':?\\(?function|(?:[,{])'+id+'\\(').test(text));
  if(name.endsWith('.css')||relevant||name.startsWith('.vite/')||name==='webview/index.html'||name==='package.json')sources[name]=hash(bytes);
  if(/^webview\/assets\/348410\.[a-f0-9]+\.js$/.test(name)&&text.includes(' as __webpack_require__')){loaders.push('./'+name.slice(8));sources[name]=hash(bytes);}
  if(!relevant||!text.includes('export const __rspack_esm_ids='))continue;
  // Rspack ESM chunks only register functions; the factory bodies are inspected,
  // never called. The caller only accepts the registered official installation.
  const mod=await import('data:text/javascript;base64,'+bytes.toString('base64'));
  for(const id of ids){const f=mod.__webpack_modules__?.[id];if(typeof f!=='function')continue;
   const source=f.toString();(factoryRecords[id]??=[]).push({file:name,sha256:hash(source)});factorySources[id]=source;
   if(id==='CiLO'){patchFile=name;patchText=source;}
  }
 }
 if(loaders.length!==1)throw Error('Native renderer entry is ambiguous');
 const missing=markers.filter(x=>!observed.has(x));if(missing.length)throw Error('Native UI contracts changed: '+missing.join(', '));
 for(const id of ids)if(!factoryRecords[id]?.length)throw Error('Missing native contract '+id);
 if(!factorySources.GaA7.includes('appServices:')||!factorySources.Kwur.includes('Request:')||!factorySources.kK7d.includes('safeGet'))throw Error('Native service exports changed');
 // Match the complete previously diagnosed bug, including the consumer and its
 // shared scope import. Unknown changes stop adaptation, never fuzzy-patch.
 const matches=[...patchText.matchAll(/let i="local"===t\.value\.kind\?t\.value\.clientThreadId:null;return t\.watch\(\(\{get:e\}\)=>\{if\(null==i\)return;let n=e\(([$\w]+),i\);0!==n\.length&&\(([$\w]+)\(t,e=>\{e\.selectedTextAttachments\.push\(\.\.\.n\)\}\),t\.set\(\1,i,\[\]\)\)\}\)/g)];
 const scope=/([\w$]+)=\w+\("Sd8U"\)/.exec(patchText)?.[1];
 if(matches.length!==1||!scope||!factorySources.Sd8U.includes('fC:'))throw Error('Side-chat compatibility contract changed; retain current runtime');
 const [before,queue,append]=matches[0];
 const after=`return t.watch(({get:e})=>{if("local"!==t.value.kind)return;let i=e(${scope}.fC),n=e(${queue},i);0!==n.length&&(${append}(t,e=>{e.selectedTextAttachments.push(...n)}),t.set(${queue},i,[]))})`;
 return {packageVersion:pkg.version,loader:loaders[0],sourceFiles:sources,contracts:Object.fromEntries(ids.map(id=>[id,[...new Set(factoryRecords[id].map(x=>x.sha256))].sort()])),contractFiles:factoryRecords,
  nativePatches:[{id:'side-chat-selection-identity',file:patchFile,before,after,reason:'Resolve the current composer identity inside the pending selection subscription.'}],
  archiveFiles:Object.keys(archives),archiveHeaderSha256:Object.fromEntries(Object.entries(archives).map(([n,a])=>[n,a.headerSha256])),runtimeBinaries:Object.fromEntries(['ChatGPT.exe','chrome.dll'].map(n=>[n,hash(fs.readFileSync(path.join(app,n)))]))};
 }finally{for(const a of Object.values(archives))a.close();}
}
const cli=process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url);
if(cli){auditNative(path.resolve(process.argv[2])).then(result=>{
 const output=process.argv[3];if(output){fs.writeFileSync(output,JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify({appVersion:result.packageVersion,sourceCount:Object.keys(result.sourceFiles).length,contracts:Object.keys(result.contracts),output}));}else console.log(JSON.stringify(result));
}).catch(error=>{console.error(error.message);process.exitCode=1;});}
