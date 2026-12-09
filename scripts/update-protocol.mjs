import {createHash, verify} from 'node:crypto';
import {gunzipSync} from 'node:zlib';

export const MAX_DOWNLOAD = 4_000_000;
export const MAX_PAYLOAD = 12_000_000;
export const digest = value => createHash('sha256').update(value).digest('hex');
const version = value => typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value);
export const compareVersions = (left,right) => {
  if (!version(left)||!version(right)) throw Error('更新版本格式不正确');
  const a=left.split('.').map(Number),b=right.split('.').map(Number);
  for(let i=0;i<3;i++)if(a[i]!==b[i])return a[i]>b[i]?1:-1;
  return 0;
};

export function decodeRelease(raw, publicKey) {
  if(raw.length>MAX_DOWNLOAD)throw Error('更新包超过下载限制');
  const envelope=JSON.parse(raw.toString('utf8'));
  if(envelope.schemaVersion!==1||typeof envelope.payload!=='string'||typeof envelope.signature!=='string')throw Error('更新包格式不正确');
  const compressed=Buffer.from(envelope.payload,'base64'), signature=Buffer.from(envelope.signature,'base64');
  if(!verify(null,compressed,publicKey,signature))throw Error('更新包签名不匹配，已停止');
  const release=JSON.parse(gunzipSync(compressed,{maxOutputLength:MAX_PAYLOAD}).toString('utf8'));
  if(release.schemaVersion!==1||!version(release.themeVersion)||!version(release.appVersion)||!Array.isArray(release.files)||release.files.length>80)throw Error('更新清单不正确');
  const required=new Set(['build-manifest.json','runtime.mjs','host-main.cjs','preload-extension.cjs','reference.mjs','compatibility.mjs']);
  const names=new Set(); let bytes=0;
  for(const file of release.files){
    if(!file||typeof file.name!=='string'||!(/^[a-z][a-z0-9-]*\.(?:mjs|cjs|css)$/.test(file.name)||file.name==='build-manifest.json')||names.has(file.name))throw Error('更新包包含非法或重复路径');
    if(typeof file.data!=='string'||!Number.isSafeInteger(file.bytes)||file.bytes<0)throw Error('更新文件格式错误');
    names.add(file.name);required.delete(file.name);
    const contents=Buffer.from(file.data,'base64');bytes+=contents.length;
    if(bytes>MAX_PAYLOAD||contents.length!==file.bytes||digest(contents)!==file.sha256)throw Error('更新文件校验失败');
    file.contents=contents;
  }
  if(required.size)throw Error('更新包缺少必要文件');
  const manifest=JSON.parse(release.files.find(f=>f.name==='build-manifest.json').contents);
  if(manifest.themeVersion!==release.themeVersion||manifest.appVersion!==release.appVersion)throw Error('更新版本与构建清单不一致');
  if(!Array.isArray(manifest.files)||new Set(manifest.files.map(f=>f.name)).size!==manifest.files.length||manifest.files.some(f=>f.name==='build-manifest.json')||manifest.files.length!==release.files.length-1)throw Error('构建清单的文件数量不一致');
  for(const item of manifest.files){
    const file=release.files.find(f=>f.name===item.name);
    if(!file||item.bytes!==file.bytes||item.sha256!==file.sha256)throw Error('构建清单与更新内容不一致');
  }
  return release;
}

export async function fetchRelease(url, {fetcher=fetch,timeoutMs=15000}={}) {
  const initial=new URL(url);
  if(initial.protocol!=='https:'||initial.username||initial.password)throw Error('更新地址必须是 HTTPS');
  const response=await fetcher(url,{redirect:'error',signal:AbortSignal.timeout(timeoutMs),headers:{Accept:'application/json'}});
  if(!response.ok)throw Error(response.status===404?'更新渠道暂未发布此版本；当前版本可继续使用':`更新服务器返回 ${response.status}`);
  const length=Number(response.headers.get('content-length'));
  if(length>MAX_DOWNLOAD)throw Error('更新下载过大');
  const chunks=[];let total=0;
  try{
    for await(const chunk of response.body){
      total+=chunk.length;if(total>MAX_DOWNLOAD)throw Error('更新下载过大');chunks.push(chunk);
    }
  }catch(error){try{await response.body.cancel();}catch{}throw error;}
  return Buffer.concat(chunks,total);
}
