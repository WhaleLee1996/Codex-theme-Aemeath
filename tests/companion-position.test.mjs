import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {normalizeConfig,serializeConfig,changeTheme} from '../src/core.mjs';
import {reference} from '../dist/reference.mjs';
import {motionFixture} from './motion-fixture.mjs';
const compatibility=JSON.parse(fs.readFileSync(new URL('../adapters/26.1111.71704.json',import.meta.url)));
const composer=name=>`<div data-thread-find-composer="true"><div data-codex-composer-root data-composer-placement="thread"><div data-composer-surface-variant="default"><div data-composer-body><div class="ProseMirror" contenteditable="true" role="textbox" id="${name}-input">${name} unsent draft</div></div><button>Send</button></div></div></div>`;
const fixture=`<html><body><aside data-slate-sidebar-content>Sidebar</aside><main data-app-shell-main-surface="default"><section data-app-shell-focus-area="main" id="primary">${composer('main')}</section><aside data-app-shell-focus-area="right-panel" id="side" hidden>${composer('side')}</aside></main></body></html>`;
const box=(left,top,right,bottom)=>({x:left,y:top,left,top,right,bottom,width:right-left,height:bottom-top});
async function settle(scene){await scene.step();await scene.step();await scene.step();}
function geometry(scene,left=320,split=false) {
  Object.defineProperty(scene.win,'innerWidth',{configurable:true,value:1600});
  Object.defineProperty(scene.win,'innerHeight',{configurable:true,value:1000});
  scene.doc.querySelector('main').getBoundingClientRect=()=>box(left,48,1600,992);
  scene.doc.querySelector('#primary').getBoundingClientRect=()=>box(left,48,split?960:1600,992);
  scene.doc.querySelector('#side').hidden=!split;
  scene.win.dispatchEvent(new scene.win.Event('resize'));
}
function setting(scene,key,value) {
  const e=scene.root.querySelector(`[data-setting="${key}"]`);
  if(e.type==='checkbox')e.checked=value;else e.value=String(value);
  e.dispatchEvent(new scene.win.Event('input',{bubbles:true}));
}

test('entry position defaults right and survives theme changes and settings round trips independently of glass',()=>{
  for(const value of [undefined,null,'sidebar','LEFT',{},42]) assert.equal(normalizeConfig({companionPosition:value},reference,[]).companionPosition,'right');
  const c=normalizeConfig({schemaVersion:7,theme:'plum',companionSize:96,companionPosition:'left',themeAdjustments:{plum:{opacity:21},rose:{opacity:83}}},reference,[]);
  changeTheme(c,'rose',reference.themes);assert.equal(c.opacity,83);assert.equal(c.companionPosition,'left');
  const restarted=normalizeConfig(serializeConfig(c),reference,[]);assert.equal(restarted.companionPosition,'left');assert.equal(restarted.companionSize,96);
  changeTheme(restarted,'plum',reference.themes);assert.equal(restarted.opacity,21);
  assert.equal(Object.hasOwn(restarted.themeAdjustments.rose,'companionPosition'),false);
});

test('left entry follows the primary content edge across sidebar and split layouts even with the theme disabled',async t=>{
  const scene=await motionFixture({companionPosition:'left',companionSize:96},{html:fixture,compatibility});t.after(()=>scene.close());
  const {doc,root,win,api}=scene,entry=doc.querySelector('#aw-companion-entry'),settings=root.querySelector('.aw-settings'),draft=doc.querySelector('#main-input');
  for(const [left,split] of [[320,false],[64,false],[64,true],[320,true]]) {
    geometry(scene,left,split);await settle(scene);
    assert.equal(entry.style.left,(left+16)+'px');assert.equal(entry.style.right,'auto');assert.equal(entry.style.bottom,'42px');
    assert.equal(settings.style.left,entry.style.left);assert.equal(settings.style.right,'auto');
    assert.equal(root.style.getPropertyValue('--aw-companion-width'),'96px');assert.equal(entry.parentElement,doc.body);
    assert.ok(scene.observedSizes.has(doc.querySelector('#primary')));
    doc.querySelector('#side-input').focus();win.dispatchEvent(new win.Event('resize'));await settle(scene);
    assert.equal(entry.style.left,(left+16)+'px','side-chat focus must not move the primary anchor');
  }
  setting(scene,'enabled',false);await settle(scene);geometry(scene,64,true);await settle(scene);
  assert.equal(entry.style.left,'80px');assert.equal(entry.dataset.tip,'启用小爱主题');
  assert.equal(doc.querySelectorAll('[data-aw-composer]').length,0,'off mode only reads geometry');
  entry.click();await settle(scene);assert.equal(entry.dataset.tip,'主题设置');assert.equal(entry.style.left,'80px');
  assert.equal(doc.querySelector('#main-input'),draft);assert.equal(draft.textContent,'main unsent draft');
  assert.equal(api.diagnose().companion.position,'left');
});

test('general position buttons switch immediately, persist the choice and keep size and click ownership stable',async t=>{
  const scene=await motionFixture({companionSize:144},{html:fixture,compatibility});t.after(()=>scene.close());geometry(scene);await settle(scene);
  const {doc,root,win}=scene,entry=doc.querySelector('#aw-companion-entry'),settings=root.querySelector('.aw-settings');let saved;
  win.aemeathWish.saveSettings=async value=>{saved=value;return {};};
  const button=side=>root.querySelector(`[data-companion-position="${side}"]`);
  assert.equal(entry.style.right,'16px');assert.equal(entry.style.left,'auto');assert.equal(entry.style.bottom,'34px');
  entry.click();root.querySelector('[data-tab="theme"]').click();button('left').click();await settle(scene);
  assert.equal(settings.hidden,false);assert.equal(button('left').getAttribute('aria-pressed'),'true');assert.equal(button('right').getAttribute('aria-pressed'),'false');
  assert.equal(entry.style.left,'336px');assert.equal(settings.style.left,'336px');
  setting(scene,'companionSize',216);await settle(scene);assert.equal(entry.style.left,'336px');assert.equal(root.style.getPropertyValue('--aw-companion-width'),'216px');
  root.querySelector('[data-theme="rose"]').click();await settle(scene);assert.equal(entry.style.left,'336px');
  await new Promise(resolve=>setTimeout(resolve,360));assert.equal(saved.companionPosition,'left');assert.equal(saved.companionSize,216);
  button('right').click();await settle(scene);assert.equal(entry.style.right,'16px');assert.equal(entry.style.left,'auto');assert.equal(settings.style.left,'auto');assert.equal(settings.style.right,'16px');
  assert.equal(entry.childElementCount,0);assert.match(entry.style.backgroundImage,/url/);assert.equal(entry.style.transform,'');
  entry.click();assert.equal(settings.hidden,true);entry.click();assert.equal(settings.hidden,false);
});

test('an unrecognized chat surface falls back to the working right corner and recovers the saved left anchor',async t=>{
  const scene=await motionFixture({companionPosition:'left'},{html:fixture,compatibility});t.after(()=>scene.close());geometry(scene,320);await settle(scene);
  const main=scene.doc.querySelector('main'),entry=scene.doc.querySelector('#aw-companion-entry');main.hidden=true;await settle(scene);
  assert.equal(entry.style.left,'auto');assert.equal(entry.style.right,'16px');
  main.hidden=false;await settle(scene);assert.equal(entry.style.left,'336px');
  scene.api.dispose();assert.equal(scene.doc.querySelector('#aw-companion-entry'),null);
});
