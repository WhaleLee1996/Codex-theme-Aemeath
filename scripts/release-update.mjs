import fs from 'node:fs';
import path from 'node:path';
import {generateKeyPairSync,sign,createHash,createPublicKey} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {decodeRelease} from './update-protocol.mjs';
import {decodeControl,allowed} from './bootstrap.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const hash=value=>createHash('sha256').update(value).digest('hex');
const verified=JSON.parse(fs.readFileSync(path.join(root,'updates/release-verification.json'),'utf8'));
for(const [name,expected] of Object.entries(verified.productionFiles)){if(hash(fs.readFileSync(path.join(root,name)))!==expected)throw Error('发布前校验结果已过期，请重新运行 release-pipeline.mjs');}
const keyFile=path.join(root,'data/update-signing-private.pem');
const channelFile=path.join(root,'data/update-channel.json');
if(!fs.existsSync(keyFile)){
 if(fs.existsSync(channelFile))throw Error('已有受信任渠道，但找不到原签名密钥；拒绝自动更换发布身份');
 const pair=generateKeyPairSync('ed25519',{publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
 fs.writeFileSync(keyFile,pair.privateKey,{flag:'wx',mode:0o600});
 fs.writeFileSync(channelFile,JSON.stringify({schemaVersion:1,url:'https://raw.githubusercontent.com/WhaleLee1996/Codex-theme-Aemeath/theme-updates/channel.json',publicKey:pair.publicKey},null,2)+'\n',{flag:'wx'});
}
const channel=JSON.parse(fs.readFileSync(channelFile));
if(createPublicKey(fs.readFileSync(keyFile)).export({type:'spki',format:'pem'})!==channel.publicKey)throw Error('本地发布密钥与受信任渠道不一致');
const dir=path.join(root,'dist'),manifest=JSON.parse(fs.readFileSync(path.join(dir,'build-manifest.json')));
const names=[...manifest.files.map(f=>f.name),'build-manifest.json'];
const files=names.map(name=>{
 if(!/^[a-z][a-z0-9-]*\.(mjs|cjs|css|json)$/.test(name))throw Error('Invalid release filename');
 const bytes=fs.readFileSync(path.join(dir,name));return{name,bytes:bytes.length,sha256:hash(bytes),data:bytes.toString('base64')};
});
const release={schemaVersion:1,themeVersion:manifest.themeVersion,appVersion:manifest.appVersion,files};
const compressed=gzipSync(Buffer.from(JSON.stringify(release)),{level:9});
const envelope=Buffer.from(JSON.stringify({schemaVersion:1,payload:compressed.toString('base64'),signature:sign(null,compressed,fs.readFileSync(keyFile)).toString('base64')}));
decodeRelease(envelope,channel.publicKey);
const output=path.join(root,'updates/publish');fs.mkdirSync(output,{recursive:true});fs.writeFileSync(path.join(output,'channel.json'),envelope);
console.log(JSON.stringify({themeVersion:manifest.themeVersion,appVersion:manifest.appVersion,bytes:envelope.length,sha256:hash(envelope),personalFilesIncluded:false}));

const controlFiles=[];
for(const folder of ['scripts','src','adapters','dist'])for(const name of fs.readdirSync(path.join(root,folder))){
 const file=folder+'/'+name;if(!allowed(file))continue;const raw=fs.readFileSync(path.join(root,file));controlFiles.push({name:file,bytes:raw.length,sha256:hash(raw),data:raw.toString('base64')});
}
for(const file of ['package.json','package-lock.json']){const raw=fs.readFileSync(path.join(root,file));controlFiles.push({name:file,bytes:raw.length,sha256:hash(raw),data:raw.toString('base64')});}
const control={schemaVersion:1,kind:'aemeath-maintenance',version:manifest.themeVersion,files:controlFiles};
const packedControl=gzipSync(Buffer.from(JSON.stringify(control)),{level:9});
const signedControl=Buffer.from(JSON.stringify({schemaVersion:1,payload:packedControl.toString('base64'),signature:sign(null,packedControl,fs.readFileSync(keyFile)).toString('base64')}));
decodeControl(signedControl,channel.publicKey);fs.writeFileSync(path.join(output,'control-channel.json'),signedControl);
console.log(JSON.stringify({kind:'maintenance',version:manifest.themeVersion,bytes:signedControl.length,files:controlFiles.length,sha256:hash(signedControl),privateKeyIncluded:false,personalFilesIncluded:false}));
