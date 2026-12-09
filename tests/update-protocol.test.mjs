import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {decodeRelease,fetchRelease,compareVersions,digest,MAX_DOWNLOAD,MAX_PAYLOAD} from '../scripts/update-protocol.mjs';
const keys=generateKeyPairSync('ed25519');
function payload(change=()=>{}){
 const files=['runtime.mjs','host-main.cjs','preload-extension.cjs','reference.mjs','compatibility.mjs'].map(name=>{const b=Buffer.from('valid '+name);return{name,bytes:b.length,sha256:digest(b),data:b.toString('base64')};});
 const manifest=Buffer.from(JSON.stringify({themeVersion:'0.2.0',appVersion:'26.1123.101703',files:files.map(({name,bytes,sha256})=>({name,bytes,sha256}))}));
 files.push({name:'build-manifest.json',bytes:manifest.length,sha256:digest(manifest),data:manifest.toString('base64')});
 const value={schemaVersion:1,themeVersion:'0.2.0',appVersion:'26.1123.101703',files};change(value);return value;
}
function envelope(value,key=keys.privateKey){const b=gzipSync(Buffer.from(JSON.stringify(value)));return Buffer.from(JSON.stringify({schemaVersion:1,payload:b.toString('base64'),signature:sign(null,b,key).toString('base64')}));}
test('signed release verifies every file and its build manifest',()=>{const r=decodeRelease(envelope(payload()),keys.publicKey);assert.equal(r.themeVersion,'0.2.0');assert.equal(r.files.length,6);});
test('unsigned edits, wrong signing keys, path escape, duplicate files and missing entry are rejected',()=>{
 const wrong=generateKeyPairSync('ed25519');assert.throws(()=>decodeRelease(envelope(payload(),wrong.privateKey),keys.publicKey),/签名/);
 for(const mutate of [v=>v.files[0].data=Buffer.from('tamper').toString('base64'),v=>v.files[0].name='../runtime.mjs',v=>v.files[0].name='C:/runtime.mjs',v=>v.files.push(v.files[0]),v=>v.files.splice(0,1)])assert.throws(()=>decodeRelease(envelope(payload(mutate)),keys.publicKey));
});
test('compressed expansion and download sizes are bounded before installing anything',()=>{
 assert.throws(()=>decodeRelease(Buffer.alloc(MAX_DOWNLOAD+1),keys.publicKey),/限制/);
 assert.throws(()=>decodeRelease(envelope(payload(v=>{v.padding='x'.repeat(MAX_PAYLOAD+1);})),keys.publicKey));
});
test('offline, missing release and oversized stream produce recoverable errors',async()=>{
 await assert.rejects(()=>fetchRelease('http://example.test'),/HTTPS/);
 await assert.rejects(()=>fetchRelease('https://example.test',{fetcher:async()=>{throw Error('offline');}}),/offline/);
 await assert.rejects(()=>fetchRelease('https://example.test',{fetcher:async()=>new Response('',{status:404})}),/可继续使用/);
 await assert.rejects(()=>fetchRelease('https://example.test',{fetcher:async()=>new Response(Buffer.alloc(MAX_DOWNLOAD+1))}),/过大/);
});
test('download redirects are disabled and semantic version comparison does not downgrade',async()=>{
 let options;const bytes=await fetchRelease('https://example.test',{fetcher:async(_url,o)=>{options=o;return new Response('signed content');}});
 assert.equal(options.redirect,'error');assert.equal(bytes.toString(),'signed content');
 assert.equal(compareVersions('0.2.0','0.1.39'),1);assert.equal(compareVersions('0.2.0','0.2.0'),0);assert.equal(compareVersions('0.1.9','0.1.39'),-1);
});
