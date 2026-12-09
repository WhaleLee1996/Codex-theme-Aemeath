import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {JSDOM} from 'jsdom';
import {NativeDom} from '../src/native.mjs';
import {nativeReceiver} from './fixtures/native-message-receiver-26.1123.mjs';

function receiver(win) {
  const exports = {};
  const requireNative = id => id === 'Gav4' ? {IC:'chunk-marker'} : {};
  requireNative.d = (target, unused, getters) => {
    Object.assign(target,getters);
  };
  const factory = vm.runInNewContext('(' + nativeReceiver.toString().replace(/^w5lg/, 'function w5lg') + ')', {window:win});
  factory({},exports,requireNative);
  return exports.v;
}

test('native receiver fixture is tied to the guarded application entry',()=>{
  const adapter=JSON.parse(fs.readFileSync(new URL('../adapters/26.1123.101703.json',import.meta.url)));
  assert.equal(adapter.sourceFiles['webview/assets/348410.edd33fd3e8.js'],'fd20e67b041f0a6048f24297fbd256169274876e8c991df6b4c1bc1d6f637610');
});

test('native receiver rejects the old synthetic route event and keeps source and origin checks',()=>{
  const win={location:{origin:'https://app.example'}};
  const read=receiver(win),data={type:'navigate-to-route',path:'/local/test'};
  assert.equal(read({data,source:null,origin:''}),null,'old dispatchEvent path silently loses navigation');
  assert.equal(read({data,source:win,origin:'https://wrong.example'}),null);
  assert.equal(read({data,source:{},origin:win.location.origin}),null);
  assert.equal(read({data,source:win,origin:win.location.origin}),data);
  const opaque={location:{origin:'null'}};
  assert.equal(receiver(opaque)({data,source:opaque,origin:'null'}),data);
  assert.equal(receiver(opaque)({data,source:null,origin:'null'}),null);
});

for (const url of ['https://app.example/index.html','file:///offline/index.html']) {
  test('homepage routes use same-window postMessage at '+url,t=>{
    const dom=new JSDOM('<body></body>',{url});t.after(()=>dom.window.close());
    const win=dom.window,native=new NativeDom(win.document),messages=[];
    const read=receiver(win);
    win.postMessage=(data,targetOrigin)=>{
      assert.equal(targetOrigin,win.location.origin==='null'?'*':win.location.origin);
      messages.push(read({data,source:win,origin:win.location.origin}));
    };
    win.dispatchEvent=()=>{throw Error('Do not synthesize origin-less route events');};
    native.openThread({threadId:'local-chat',hostId:'local'});
    native.openThread({threadId:'remote-chat',hostId:'other-host'});
    native.openThread({threadId:'cloud-chat',hostId:'chatgpt',sourceKind:'chatgpt',projectId:'g-p-sample'});
    native.openThread({threadId:'cloud-standalone',hostId:'chatgpt',sourceKind:'chatgpt'});
    assert.deepEqual(messages.map(m=>m.path),['/local/local-chat','/local/remote-chat','/g/g-p-sample/c/cloud-chat','/c/cloud-standalone']);
    assert.equal(messages[0].threadSelection.hostId,'local');
    assert.equal(messages[1].threadSelection.hostId,'other-host');
    assert.equal(messages[2].threadSelection,undefined);
    assert.throws(()=>native.openThread({threadId:'invalid'}),/暂不支持/);
    assert.equal(messages.length,4);
  });
}
