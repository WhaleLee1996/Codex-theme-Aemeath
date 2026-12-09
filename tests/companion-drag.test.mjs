import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {CONFIG_VERSION,normalizeConfig,serializeConfig,changeTheme} from '../src/core.mjs';
import {reference} from '../dist/reference.mjs';
import {motionFixture} from './motion-fixture.mjs';
const compatibility=JSON.parse(fs.readFileSync(new URL('../adapters/26.1117.31558.json',import.meta.url)));
const html='<body><main data-app-shell-main-surface="default"><section data-app-shell-focus-area="main"><div data-codex-composer-root data-composer-placement="thread"><div data-composer-surface-variant="default"><div class="ProseMirror" role="textbox" contenteditable="true">unsent draft</div></div></div></section></main></body>';
const box=(left,top,width,height)=>({x:left,y:top,left,top,width,height,right:left+width,bottom:top+height});
async function settle(s){for(let i=0;i<3;i++)await s.step();}
async function scene(t,config={}) {
  const s=await motionFixture({schemaVersion:CONFIG_VERSION,glowMode:'manual',companionSize:144,...config},{html,compatibility}); t.after(()=>s.close());
  const {win,doc,root}=s;
  Object.defineProperty(win,'innerWidth',{configurable:true,writable:true,value:1600});
  Object.defineProperty(win,'innerHeight',{configurable:true,writable:true,value:1000});
  for(const node of doc.querySelectorAll('main,section'))node.getBoundingClientRect=()=>box(320,48,1280,944);
  s.entry=doc.querySelector('#aw-companion-entry');s.panel=root.querySelector('.aw-settings');s.saves=[];
  s.entry.getBoundingClientRect=()=>{
    const width=parseFloat(doc.documentElement.style.getPropertyValue('--aw-companion-width')),height=width*107/90;
    const left=s.entry.style.left && s.entry.style.left!=='auto' ? parseFloat(s.entry.style.left) : win.innerWidth-width-16;
    return box(left,win.innerHeight-parseFloat(s.entry.style.bottom||34)-height,width,height);
  };
  win.aemeathWish.saveSettings=async value=>{s.saves.push(value);return {};};
  win.dispatchEvent(new win.Event('resize'));await settle(s);return s;
}
function pointer(s,type,x,y,extra={}) {
  const e=new s.win.MouseEvent(type,{clientX:x,clientY:y,bubbles:true,cancelable:true,button:0,buttons:type==='pointerup'?0:1,...extra});
  Object.defineProperties(e,{pointerId:{value:extra.pointerId??1},isPrimary:{value:extra.isPrimary??true}});
  (type==='pointerdown'?s.entry:s.win).dispatchEvent(e);return e;
}
function click(s,detail=1){s.entry.dispatchEvent(new s.win.MouseEvent('click',{bubbles:true,cancelable:true,detail}));}
function start(s){const b=s.entry.getBoundingClientRect();pointer(s,'pointerdown',b.left+25,b.top+30);return b;}
async function drop(s,left,top) {start(s);pointer(s,'pointermove',left+25,top+30);await settle(s);pointer(s,'pointerup',left+25,top+30);click(s);await settle(s);}
function setting(s,key,value){const e=s.root.querySelector(`[data-setting="${key}"]`);if(e.type==='checkbox')e.checked=value;else e.value=value;e.dispatchEvent(new s.win.Event('input',{bubbles:true}));}
const near=(a,b)=>assert.ok(Math.abs(a-b)<.01,`${a} != ${b}`);

test('optional free placement preserves old anchors, validates coordinates and round-trips across themes',()=>{
 for(const side of ['left','right'])assert.equal(normalizeConfig({companionPosition:side},reference,[]).companionPosition,side);
 for(const bad of [null,{},[],{x:'0.2',y:.3},{x:NaN,y:0},{x:0,y:Infinity}])assert.equal(normalizeConfig({companionPosition:'free',companionFreePosition:bad},reference,[]).companionPosition,'right');
 const c=normalizeConfig({companionPosition:'free',companionFreePosition:{x:-2,y:4},companionSize:96},reference,[]);
 assert.deepEqual(c.companionFreePosition,{x:0,y:1});changeTheme(c,'plum',reference.themes);
 const next=normalizeConfig(serializeConfig(c),reference,[]);assert.equal(next.companionPosition,'free');assert.equal(next.companionSize,96);assert.deepEqual(next.companionFreePosition,c.companionFreePosition);assert.equal('companionFreePosition' in next.themeAdjustments.plum,false);
});

test('a small pointer wobble remains a click; original tip text and keyboard activation remain intact',async t=>{
 const s=await scene(t);const original=s.entry.getBoundingClientRect();
 pointer(s,'pointerdown',original.left+30,original.top+40);pointer(s,'pointermove',original.left+33,original.top+42);pointer(s,'pointerup',original.left+33,original.top+42);click(s);await settle(s);
 assert.equal(s.panel.hidden,false);assert.equal(s.entry.dataset.position,'right');assert.equal(s.entry.dataset.tip,'主题设置');assert.equal(s.saves.length,0);
 s.entry.click();assert.equal(s.panel.hidden,true);s.entry.click();assert.equal(s.panel.hidden,false);
 assert.equal(s.entry.childElementCount,0);assert.equal(s.entry.style.transform,'');
});

test('drag paints locally, saves once on release and suppresses only the finishing click',async t=>{
 const s=await scene(t);let changes=[];
 const observer=new s.win.MutationObserver(batch=>changes.push(...batch));observer.observe(s.doc.documentElement,{attributes:true,attributeFilter:['style']});observer.observe(s.root,{attributes:true,attributeFilter:['style']});t.after(()=>observer.disconnect());
 start(s);
 for(const [x,y] of [[500,350],[550,360],[600,370]]){pointer(s,'pointermove',x+25,y+30);await settle(s);}
 assert.equal(s.saves.length,0);assert.equal(s.entry.dataset.position,'free');near(s.entry.getBoundingClientRect().left,600);near(s.entry.getBoundingClientRect().top,370);assert.equal(changes.length,0);
 pointer(s,'pointerup',625,400);click(s);await settle(s);
 assert.equal(s.panel.hidden,true);assert.equal(s.saves.length,1);assert.equal(s.saves[0].companionPosition,'free');assert.equal(s.saves[0].companionSize,144);
 assert.equal(s.doc.querySelector('.ProseMirror').textContent,'unsent draft');
 const b=s.entry.getBoundingClientRect();pointer(s,'pointerdown',b.left+20,b.top+25);pointer(s,'pointerup',b.left+20,b.top+25);click(s);assert.equal(s.panel.hidden,false);
});

test('the two original buttons restore their anchors after a drag without changing icon size or labels',async t=>{
 const s=await scene(t,{companionPosition:'left',companionSize:96});await drop(s,600,300);
 for(const button of s.root.querySelectorAll('[data-companion-position]'))assert.equal(button.getAttribute('aria-pressed'),'false');
 s.entry.click();s.root.querySelector('[data-companion-position="right"]').click();await settle(s);assert.equal(s.entry.style.left,'auto');assert.equal(s.entry.style.right,'16px');assert.equal(s.entry.style.bottom,'34px');assert.equal(s.panel.style.top,'auto');
 s.root.querySelector('[data-companion-position="left"]').click();await settle(s);assert.equal(s.entry.style.left,'336px');assert.equal(s.entry.style.bottom,'42px');assert.equal(s.entry.getBoundingClientRect().width,96);assert.equal(s.entry.dataset.tip,'主题设置');
});

test('free placement survives restart, theme and size changes, and stays reachable when the viewport shrinks',async t=>{
 const a=await scene(t);await drop(a,1200,550);const saved=a.saves.at(-1);
 const b=await scene(t,saved);near(b.entry.getBoundingClientRect().left,1200);near(b.entry.getBoundingClientRect().top,550);
 b.root.querySelector('[data-theme="rose"]').click();await settle(b);near(b.entry.getBoundingClientRect().left,1200);
 b.win.innerWidth=800;b.win.innerHeight=600;b.win.dispatchEvent(new b.win.Event('resize'));await settle(b);setting(b,'companionSize',216);await settle(b);
 const rect=b.entry.getBoundingClientRect();assert.ok(rect.left>=8 && rect.right<=792);assert.ok(rect.top>=8 && rect.bottom<=592);assert.equal(rect.width,216);
 assert.equal(b.entry.dataset.position,'free');assert.ok(parseFloat(b.panel.style.maxHeight)>100);assert.ok(parseFloat(b.panel.style.left)>=12);
});

test('disabled theme can be dragged without enabling it; a later click retains the original enable action',async t=>{
 const s=await scene(t,{enabled:false,companionPosition:'left'});assert.equal(s.entry.dataset.tip,'启用小爱主题');await drop(s,500,250);
 assert.equal(s.saves.at(-1).enabled,false);assert.equal(s.entry.dataset.tip,'启用小爱主题');assert.equal(s.doc.documentElement.hasAttribute('data-aw-enabled'),false);
 s.entry.click();await settle(s);assert.equal(s.entry.dataset.tip,'主题设置');assert.equal(s.doc.documentElement.hasAttribute('data-aw-enabled'),true);near(s.entry.getBoundingClientRect().left,500);
});

for(const reason of ['pointercancel','lostpointercapture','Escape','blur','resize'])test(`cancelled drag (${reason}) restores the saved anchor without writing settings`,async t=>{
 const s=await scene(t,{companionPosition:'left'});start(s);pointer(s,'pointermove',625,400);await settle(s);
 if(reason==='Escape')s.win.dispatchEvent(new s.win.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
 else if(reason==='pointercancel')pointer(s,reason,625,400);
 else if(reason==='lostpointercapture'){const e=new s.win.Event(reason);Object.defineProperty(e,'pointerId',{value:1});s.entry.dispatchEvent(e);}
 else s.win.dispatchEvent(new s.win.Event(reason));
 await settle(s);assert.equal(s.entry.dataset.position,'left');assert.equal(s.entry.style.left,'336px');assert.equal(s.entry.hasAttribute('data-aw-dragging'),false);assert.equal(s.saves.length,0);
 pointer(s,'pointerup',625,400);click(s);assert.equal(s.panel.hidden,true);
});

test('edge drops clamp the full clickable artwork and ignore unrelated pointers and context clicks',async t=>{
 const s=await scene(t);let b=s.entry.getBoundingClientRect();pointer(s,'pointerdown',b.left+25,b.top+30,{button:2,buttons:2});pointer(s,'pointermove',200,200);pointer(s,'pointerup',200,200);await settle(s);assert.equal(s.entry.dataset.position,'right');
 start(s);pointer(s,'pointermove',200,200,{pointerId:2});pointer(s,'pointerup',200,200,{pointerId:2});await settle(s);assert.equal(s.entry.dataset.position,'right');pointer(s,'pointermove',-400,-500);pointer(s,'pointerup',-400,-500);click(s);await settle(s);b=s.entry.getBoundingClientRect();near(b.left,8);near(b.top,8);
 await drop(s,5000,5000);b=s.entry.getBoundingClientRect();near(b.right,1592);near(b.bottom,992);assert.deepEqual(s.saves.at(-1).companionFreePosition,{x:1,y:1});
 s.api.dispose();const saves=s.saves.length;pointer(s,'pointermove',300,300);pointer(s,'pointerup',300,300);await settle(s);assert.equal(s.saves.length,saves);assert.equal(s.doc.querySelector('#aw-companion-entry'),null);
});
