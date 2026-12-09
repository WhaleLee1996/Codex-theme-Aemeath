import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {JSDOM} from 'jsdom';
import {createWindowRecovery} from '../src/window-recovery.mjs';
import {NativeDom} from '../src/native.mjs';
import {motionFixture} from './motion-fixture.mjs';
const compatibility=JSON.parse(fs.readFileSync(new URL('../adapters/26.1111.71704.json',import.meta.url)));
const composer=name=>`<div data-codex-composer-root data-composer-placement="thread"><div data-composer-surface-variant="default"><div data-composer-body><textarea id="${name}-draft">unsent ${name} draft</textarea></div></div></div>`;
const fixture=`<html><body><main data-app-shell-main-surface="default"><section data-app-shell-focus-area="main" style="overflow-x:hidden" id="outer"><div id="transcript" style="overflow:auto"><div data-thread-user-message-navigation-content><pre id="code" style="overflow:auto">Intentionally wide code</pre><div id="table" style="overflow:auto"><table><tr><td>Wide table</td></tr></table></div></div></div><div id="auto-layout" style="overflow-x:auto">${composer('main')}</div></section><aside data-app-shell-focus-area="right-panel" style="overflow-x:hidden" id="side">${composer('side')}</aside></main></body></html>`;
function clocks() {
  let id=0,time=0;const frames=new Map(),timers=new Map(),events=[];
  const win={document:{hidden:false},Event:class{constructor(type){this.type=type;}},dispatchEvent:event=>events.push(event.type),requestAnimationFrame:fn=>{frames.set(++id,fn);return id;},cancelAnimationFrame:id=>frames.delete(id),setTimeout:(fn,delay)=>{timers.set(++id,{at:time+delay,fn});return id;},clearTimeout:id=>timers.delete(id)};
  return {win,frames,timers,events,frame(){const pending=[...frames.values()];frames.clear();for(const fn of pending)fn(time);},advance(ms){time+=ms;for(const [id,t] of [...timers])if(t.at<=time){timers.delete(id);t.fn();}}};
}

test('window resume coalesces focus and visibility, waits for layout, and stops after a bounded burst',()=>{
  const clock=clocks(),passes=[];let layouts=0;
  const recovery=createWindowRecovery(clock.win,{enabled:()=>true,recover:(reason,pass)=>passes.push([reason,pass]),layout:()=>layouts++});
  recovery.request('visible');recovery.request('focus');clock.frame();assert.deepEqual(passes,[]);clock.frame();
  assert.deepEqual(passes,[['focus',0]]);assert.deepEqual(clock.events,['resize']);clock.advance(120);clock.advance(240);clock.advance(10000);
  assert.deepEqual(passes,[['focus',0],['focus',1],['focus',2]]);assert.equal(layouts,3);assert.equal(clock.frames.size,0);assert.equal(clock.timers.size,0);assert.deepEqual(clock.events,['resize']);
  recovery.dispose();recovery.request('focus');assert.equal(clock.frames.size,0);
});

test('hiding, disabling or disposing during recovery cancels stale work instead of applying hidden sizes',()=>{
  const clock=clocks();let enabled=true,count=0;const recovery=createWindowRecovery(clock.win,{enabled:()=>enabled,recover:()=>count++,layout:()=>{}});
  recovery.request('focus');clock.frame();clock.win.document.hidden=true;recovery.cancel();clock.frame();clock.advance(1000);assert.equal(count,0);
  clock.win.document.hidden=false;recovery.request('visible');clock.frame();clock.frame();assert.equal(count,1);
  enabled=false;clock.advance(1000);assert.equal(count,1);assert.equal(clock.timers.size,0);
  enabled=true;recovery.request('focus');clock.frame();clock.frame();assert.equal(count,2);recovery.dispose();clock.advance(1000);assert.equal(count,2);assert.equal(clock.frames.size,0);assert.equal(clock.timers.size,0);
});

function setup(t) {
  const dom=new JSDOM(fixture,{pretendToBeVisual:true}),doc=dom.window.document,native=new NativeDom(doc,compatibility.selectors);t.after(()=>{native.dispose();dom.window.close();});
  doc.querySelector('main').getBoundingClientRect=()=>({left:64,top:48,width:1200,height:750,right:1264,bottom:798});
  for(const id of ['outer','side','auto-layout','transcript','code','table']){const e=doc.getElementById(id);Object.defineProperty(e,'clientWidth',{value:700});Object.defineProperty(e,'scrollWidth',{value:1027});e.scrollLeft=id==='outer'?327:id==='side'?112:35;e.scrollTop=480;}
  native.attach();return {dom,doc,native};
}

test('recovery corrects hidden chat-shell horizontal drift while preserving reading position, code/table scroll and drafts',t=>{
  const {doc,native}=setup(t),draft=doc.querySelector('#main-draft');draft.focus();draft.setSelectionRange(2,5);
  const original=doc.body.innerHTML;
  native.recoverWindowLayout('focus',0);
  assert.equal(doc.querySelector('#outer').scrollLeft,0);assert.equal(doc.querySelector('#side').scrollLeft,0);
  for(const id of ['auto-layout','transcript','code','table'])assert.equal(doc.getElementById(id).scrollLeft,35,id);
  for(const id of ['outer','side','auto-layout','transcript','code','table'])assert.equal(doc.getElementById(id).scrollTop,480,id);
  assert.equal(doc.body.innerHTML,original);assert.equal(doc.activeElement,draft);assert.equal(draft.value,'unsent main draft');assert.equal(draft.selectionStart,2);assert.equal(draft.selectionEnd,5);
  const sample=native.diagnose().windowRecoveries[0];assert.equal(sample.corrected.length,2);assert.ok(sample.corrected.every(x=>x.verticalPreserved));assert.equal(sample.before.containers.find(x=>x.classes==='').scrollLeft>=0,true);
  const report=JSON.stringify(native.windowLayout());assert.doesNotMatch(report,/Intentionally wide code|unsent main draft|Wide table/);
});

test('recovery skips hidden or zero-width native surfaces and bounds its diagnostic history',t=>{
  const {dom,doc,native}=setup(t);Object.defineProperty(doc,'hidden',{configurable:true,get:()=>true});native.recoverWindowLayout('focus',0);assert.equal(doc.querySelector('#outer').scrollLeft,327);
  Object.defineProperty(doc,'hidden',{configurable:true,get:()=>false});const main=doc.querySelector('main'),rect=main.getBoundingClientRect;main.getBoundingClientRect=()=>({width:0});native.recoverWindowLayout('focus',1);assert.equal(doc.querySelector('#outer').scrollLeft,327);
  main.getBoundingClientRect=rect;for(let i=0;i<12;i++)native.recoverWindowLayout('focus',i%3);assert.equal(doc.querySelector('#outer').scrollLeft,0);assert.equal(native.recoverySamples.length,6);
});

test('runtime focus and visibility recovery realign effects after late geometry and stop when the theme turns off',async t=>{
  const scene=await motionFixture({glowMode:'manual',companionPosition:'left'},{html:fixture,compatibility});t.after(()=>scene.close());
  const {win,doc,root,api,step}=scene,main=doc.querySelector('main'),outer=doc.querySelector('#outer'),surface=outer.querySelector('[data-composer-surface-variant]');
  main.getBoundingClientRect=()=>({left:64,top:48,width:960,height:700,right:1024,bottom:748});outer.getBoundingClientRect=()=>main.getBoundingClientRect();
  Object.defineProperty(outer,'clientWidth',{value:960});outer.scrollLeft=327;
  surface.getBoundingClientRect=()=>({left:180-outer.scrollLeft,top:600,width:700,height:140,right:880-outer.scrollLeft,bottom:740});
  win.dispatchEvent(new win.Event('focus'));for(let i=0;i<5;i++)await step();assert.equal(outer.scrollLeft,0);assert.equal(root.querySelector('.aw-live-glow').style.left,'180px');assert.equal(doc.querySelector('#aw-companion-entry').style.left,'80px');
  outer.scrollLeft=99;await new Promise(r=>setTimeout(r,145));for(let i=0;i<3;i++)await step();assert.equal(outer.scrollLeft,0);
  const enabled=root.querySelector('[data-setting="enabled"]');enabled.checked=false;enabled.dispatchEvent(new win.Event('input',{bubbles:true}));await step();outer.scrollLeft=45;win.dispatchEvent(new win.Event('focus'));for(let i=0;i<3;i++)await step();await new Promise(r=>setTimeout(r,370));assert.equal(outer.scrollLeft,45);
  assert.equal(doc.querySelector('#main-draft').value,'unsent main draft');assert.ok(api.diagnose().native.windowRecoveries.length>0);
});
