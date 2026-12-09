import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url),{createStorage,inside}=require('../src/host-storage.cjs');
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
function sandbox(t) {const base=path.join(root,'.test-tmp');fs.mkdirSync(base,{recursive:true});const dir=fs.mkdtempSync(path.join(base,'storage-'));t.after(()=>{assert.ok(inside(root,fs.realpathSync(dir)));fs.rmSync(dir,{recursive:true});});return dir;}
test('atomic settings save preserves the previous version and corrupt original',t=>{
  const dir=sandbox(t),store=createStorage(dir,[]);store.saveConfig({schemaVersion:8,glow:20});store.saveConfig({schemaVersion:8,glow:40});
  assert.equal(store.readConfig().config.glow,40);assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'data/settings.previous.json'))).glow,20);
  fs.writeFileSync(path.join(dir,'data/settings.json'),'bad json');assert.equal(store.readConfig().corrupt,true);store.saveConfig({schemaVersion:8,glow:0});
  const preserved=fs.readdirSync(path.join(dir,'data')).find(n=>n.startsWith('settings.corrupt-'));assert.equal(fs.readFileSync(path.join(dir,'data',preserved),'utf8'),'bad json');
});

test('v6 settings have a stable migration backup even after several v8 saves',t=>{
  const dir=sandbox(t),store=createStorage(dir),old={schemaVersion:6,opacity:10,theme:'plum',themeAdjustments:{rose:{opacity:85}}};
  store.writeAtomic(path.join(dir,'data/settings.json'),old);
  store.saveConfig({schemaVersion:8,opacity:0});store.saveConfig({schemaVersion:8,opacity:20});
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,'data/settings.v6.json'))),old);
});
test('settings and diagnostics cannot write outside the workspace',t=>{
  const dir=sandbox(t),store=createStorage(dir);
  assert.throws(()=>store.exportJson('../outside',{}));assert.throws(()=>store.writeAtomic(path.join(dir,'../escape.json'),{}));
});

test('host RPC rejects remote origins and child frames',t=>{
  const {install}=require('../src/host-main.cjs');const dir=sandbox(t),handlers=new Map();
  install({ipcMain:{handle:(name,fn)=>handlers.set(name,fn)},dialog:{},app:{getVersion:()=> 'test'}},{pathMode:'runtime-relative',workspaceRoot:'../..',runtimeRoot:'.',assets:[]},path.join(dir,'runtime/test/resources'));
  const fn=handlers.get('aemeath-wish:read-settings');const frame={url:'https://example.com'},event={senderFrame:frame,sender:{mainFrame:frame}};
  return assert.rejects(fn(event),/外部页面/).then(()=>{const main={url:'app://-/index.html'};return assert.rejects(fn({senderFrame:frame,sender:{mainFrame:main}}),/主应用/);});
});


test('v7 migration backup remains byte-exact through repeated v8 saves and old-settings imports',t=>{
  const dir=sandbox(t),store=createStorage(dir),file=path.join(dir,'data/settings.json');
  const old={schemaVersion:7,theme:'plum',opacity:44,cardBlur:5,themeAdjustments:{plum:{opacity:44,cardBlur:5},rose:{opacity:87,cardBlur:0}}};
  store.writeAtomic(file,old);const original=fs.readFileSync(file);
  store.saveConfig({schemaVersion:8,opacity:44,cardBlur:5,composerOpacity:44,composerBlur:5});
  store.saveConfig({schemaVersion:8,opacity:44,cardBlur:5,composerOpacity:0,composerBlur:19});
  assert.deepEqual(fs.readFileSync(path.join(dir,'data/settings.v7.json')),original);
  store.writeAtomic(file,{...old,opacity:10});store.saveConfig({schemaVersion:8,opacity:10,composerOpacity:70});
  assert.deepEqual(fs.readFileSync(path.join(dir,'data/settings.v7.json')),original);
  assert.throws(()=>store.saveConfig({schemaVersion:7,opacity:10}),/不支持/);
  assert.equal(store.readConfig().config.composerOpacity,70);
});


test('theme readiness is tied to this launch token and rejects external frames',async t=>{
 const {install}=require('../src/host-main.cjs'),dir=sandbox(t),handlers=new Map(),previous=process.env.AEMEATH_LAUNCH_TOKEN;
 t.after(()=>{if(previous===undefined)delete process.env.AEMEATH_LAUNCH_TOKEN;else process.env.AEMEATH_LAUNCH_TOKEN=previous;});
 install({ipcMain:{handle:(n,f)=>handlers.set(n,f)},dialog:{},app:{getVersion:()=> '26.1123.101703'}},{pathMode:'runtime-relative',workspaceRoot:'../..',runtimeRoot:'.',assets:[],themeVersion:'0.2.0'},path.join(dir,'runtime/test/resources'));
 const fn=handlers.get('aemeath-wish:runtime-ready'),frame={url:'app://-/index.html'},event={senderFrame:frame,sender:{mainFrame:frame}};
 delete process.env.AEMEATH_LAUNCH_TOKEN;assert.equal((await fn(event)).recorded,false);
 process.env.AEMEATH_LAUNCH_TOKEN='49bdbb1a-e349-4ae9-b8f4-1133455ef3c8';
 await fn(event);const ready=JSON.parse(fs.readFileSync(path.join(dir,'updates/health.json')));
 assert.equal(ready.token,process.env.AEMEATH_LAUNCH_TOKEN);assert.equal(ready.themeVersion,'0.2.0');assert.equal(ready.appVersion,'26.1123.101703');
 const outside={url:'https://example.com'};await assert.rejects(fn({senderFrame:outside,sender:{mainFrame:outside}}),/外部页面/);
 assert.equal(fs.existsSync(path.join(dir,'data/settings.json')),false);
});


test('restart update respects the current isolated profile and cancellation',async t=>{
 const {install}=require('../src/host-main.cjs'),dir=sandbox(t),handlers=new Map(),childProcess=require('node:child_process'),calls=[];
 const previous=process.env.CODEX_HOME;t.after(()=>{if(previous===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=previous;});
 process.env.CODEX_HOME=path.join(dir,'profiles','codex');
 t.mock.method(childProcess,'spawn',(...args)=>{calls.push(args);return{on(){},unref(){}};});
 let response=1,quits=0;
 install({ipcMain:{handle:(n,f)=>handlers.set(n,f)},dialog:{showMessageBox:async()=>({response})},app:{quit:()=>quits++}},{pathMode:'runtime-relative',workspaceRoot:'../..',runtimeRoot:'.',assets:[]},path.join(dir,'runtime/test/resources'));
 fs.mkdirSync(path.join(dir,'updates'),{recursive:true});fs.writeFileSync(path.join(dir,'updates/state.json'),JSON.stringify({phase:'prepared'}));
 const frame={url:'app://-/index.html'},event={senderFrame:frame,sender:{mainFrame:frame}},fn=handlers.get('aemeath-wish:restart-update');
 assert.equal((await fn(event)).restarting,false);assert.equal(quits,0);assert.equal(calls.length,0);
 response=0;assert.equal((await fn(event)).restarting,true);assert.equal(quits,1);
 const args=calls[0][1];assert.equal(args[args.indexOf('-LaunchMode')+1],'isolated');assert.ok(args.includes('-WaitForExit'));assert.equal(calls[0][2].windowsHide,true);
});


test('startup probe marks its health separately and never saves personal theme settings',async t=>{
 const {install}=require('../src/host-main.cjs'),dir=sandbox(t),handlers=new Map(),previousProbe=process.env.AEMEATH_STARTUP_PROBE,previousToken=process.env.AEMEATH_LAUNCH_TOKEN;
 process.env.AEMEATH_STARTUP_PROBE='1';process.env.AEMEATH_LAUNCH_TOKEN='49bdbb1a-e349-4ae9-b8f4-1133455ef3c8';
 t.after(()=>{if(previousProbe===undefined)delete process.env.AEMEATH_STARTUP_PROBE;else process.env.AEMEATH_STARTUP_PROBE=previousProbe;if(previousToken===undefined)delete process.env.AEMEATH_LAUNCH_TOKEN;else process.env.AEMEATH_LAUNCH_TOKEN=previousToken;});
 const timers=[];t.mock.method(globalThis,'setTimeout',fn=>{timers.push(fn);return {unref(){}};});let quits=0,windowHook;
 install({ipcMain:{handle:(n,f)=>handlers.set(n,f)},dialog:{},app:{getVersion:()=> '26.1201.41126',quit:()=>quits++,on:(_n,fn)=>windowHook=fn}},{pathMode:'runtime-relative',workspaceRoot:'../..',runtimeRoot:'.',assets:[],themeVersion:'0.3.0'},path.join(dir,'runtime/test/resources'));
 const frame={url:'app://-/index.html'},event={senderFrame:frame,sender:{mainFrame:frame}};
 await handlers.get('aemeath-wish:save-settings')(event,{schemaVersion:8,opacity:0});assert.equal(fs.existsSync(path.join(dir,'data/settings.json')),false);
 await handlers.get('aemeath-wish:runtime-ready')(event);assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'updates/health.json'))).probe,true);assert.equal(typeof windowHook,'function');timers.at(-1)();assert.equal(quits,1);
});
