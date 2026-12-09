import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {motionFixture} from './motion-fixture.mjs';
import {fixture} from './fixtures.mjs';
import {nativeMaskFactory} from './fixtures/native-accessibility-mask-26.1123.mjs';
const compatibility=JSON.parse(fs.readFileSync(new URL('../adapters/26.1123.101703.json',import.meta.url)));
test('native menu mask and styling sources match the guarded adapter',()=>{
 assert.equal(compatibility.sourceFiles['webview/assets/async/992878.a005cf454b.js'],'d9d4686a5f042e38aa42329d6dd93929b7ea936943193cebe807ab033d2485cf');
 assert.ok(compatibility.sourceFiles['webview/assets/async/498272b40e71.css']);
});
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const html=peek=>`<body><div id="app"><aside data-slate-sidebar-content ${peek?'data-sidebar-collapsed class="bg-(--app-shell-sidebar-popover-background)"':''}><button id="row">A native chat</button></aside><div data-app-shell-workspace><div data-app-shell-surface-backing="true" aria-hidden="true"></div><main data-app-shell-main-surface><section data-app-shell-focus-area="main"><article data-thread-user-message-navigation-content><p id="message">Keep this selected text</p></article><div class="footer-A8ZvKV"><div data-thread-scroll-footer><div data-codex-composer-root><div data-composer-surface-variant="default"><div role="textbox" contenteditable="true">Unsent draft</div><button id="send">Send</button></div></div></div></div></section></main></div></div></body>`;
function masker(doc) {const exports={};nativeMaskFactory({},exports,{d(target,_getters,values){Object.assign(target,values);}});return {aria:node=>exports.Eq(node,doc.body),inert:node=>exports.KI(node,doc.body)};}
function addMenu(doc) {const menu=doc.createElement('div');menu.setAttribute('role','menu');menu.setAttribute('data-radix-menu-content','');menu.innerHTML='<button role="menuitem" id="rename">Rename</button><button role="menuitem" class="text-danger">Delete</button>';doc.body.append(menu);return menu;}
function painted(doc) {return {main:doc.querySelector('#app main')?.getAttribute('data-aw-page'),composer:!!doc.querySelector('#app [data-aw-composer]'),footer:!!doc.querySelector('#app [data-aw-composer-footer]'),sidebar:!!doc.querySelector('#app [data-aw-sidebar]'),backing:!!doc.querySelector('#app [data-aw-workspace-backdrop]')};}
for(const peek of [false,true]) for(const kind of ['aria','inert']) test(`native ${kind} menu keeps ${peek?'hover':'expanded'} sidebar, chat and composer paint through open/close`,async t=>{
 const scene=await motionFixture({glowMode:'manual'},{html:html(peek),compatibility});t.after(()=>scene.close());const {doc,win,root,step}=scene;
 const before=painted(doc);assert.deepEqual(before,{main:'conversation',composer:true,footer:true,sidebar:true,backing:true});
 const range=doc.createRange();range.selectNodeContents(doc.querySelector('#message'));win.getSelection().addRange(range);
 const selected=win.getSelection().toString(),draft=doc.querySelector('[contenteditable]').textContent;
 const records=[],observer=new win.MutationObserver(batch=>records.push(...batch));observer.observe(doc.querySelector('#app'),{attributes:true,subtree:true,attributeFilter:['data-aw-page','data-aw-composer','data-aw-composer-footer','data-aw-sidebar']});t.after(()=>observer.disconnect());
 const menu=addMenu(doc),masks=masker(doc),restore=masks[kind](menu);await flush();
 assert.deepEqual(painted(doc),before,'paint retained before next frame');assert.ok(menu.hasAttribute('data-aw-menu'));
 const attribute=kind==='aria'?'aria-hidden':'inert';assert.equal(doc.querySelector('#app').getAttribute(attribute),'true');
 assert.ok(root.hasAttribute('inert'));assert.ok(doc.querySelector('#aw-companion-entry').disabled);
 assert.equal(win.getSelection().toString(),selected,'theme paint updates preserve the selection before native focus moves');
 menu.querySelector('button').focus();await step();assert.equal(doc.activeElement,menu.querySelector('button'));assert.deepEqual(painted(doc),before);
 restore();menu.remove();await flush();await step();
 assert.deepEqual(painted(doc),before);assert.equal(root.hasAttribute('inert'),false);assert.equal(doc.querySelector('#aw-companion-entry').disabled,false);assert.equal(doc.querySelector('#app').hasAttribute(attribute),false);
 assert.equal(doc.querySelector('[contenteditable]').textContent,draft);assert.equal(records.length,0,'opening a menu never tears down stable theme layers');
});

test('preexisting hidden routes remain excluded even when native hideOthers marks them too',async t=>{
 const source=html(false).replace('</body>','<div id="retained" aria-hidden="true"><main data-app-shell-main-surface><article data-thread-user-message-navigation-content>Old route</article></main></div><div id="inert-route" inert><main data-app-shell-main-surface>Old inert route</main></div></body>');
 const scene=await motionFixture({glowMode:'manual'},{html:source,compatibility});t.after(()=>scene.close());const {doc,step}=scene,mask=masker(doc);
 for(const kind of ['aria','inert']) {const menu=addMenu(doc),restore=mask[kind](menu);await flush();await step();
  assert.equal(painted(doc).main,'conversation');assert.equal(doc.querySelector('#retained main').hasAttribute('data-aw-main'),false);assert.equal(doc.querySelector('#inert-route main').hasAttribute('data-aw-main'),false);
  restore();menu.remove();await flush();
 }
 assert.equal(doc.querySelector('#retained').getAttribute('aria-hidden'),'true');assert.ok(doc.querySelector('#inert-route').hasAttribute('inert'));
});

test('nested native masks retain paint until every overlay closes and bind replaced input beneath them',async t=>{
 const scene=await motionFixture({glowMode:'manual'},{html:html(true),compatibility});t.after(()=>scene.close());const {doc,root,step}=scene,mask=masker(doc),first=addMenu(doc),closeFirst=mask.aria(first);await flush();
 const second=addMenu(doc),closeSecond=mask.aria(second);await flush();
 const surface=doc.querySelector('[data-aw-composer]'),replacement=surface.cloneNode(true);replacement.removeAttribute('data-aw-composer');surface.replaceWith(replacement);await flush();
 assert.ok(replacement.hasAttribute('data-aw-composer'));assert.equal(surface.hasAttribute('data-aw-composer'),false);
 closeSecond();second.remove();await flush();assert.equal(doc.querySelector('#app').getAttribute('aria-hidden'),'true');assert.equal(painted(doc).main,'conversation');assert.ok(root.hasAttribute('inert'));
 closeFirst();first.remove();await flush();await step();assert.equal(root.hasAttribute('inert'),false);assert.equal(painted(doc).main,'conversation');
});

test('home remains laid out behind a native menu while theme-owned controls honor native input exclusion',async t=>{
 const scene=await motionFixture({glowMode:'manual'},{html:fixture,compatibility});t.after(()=>scene.close());const {doc,root,step,api}=scene;
 assert.equal(root.querySelector('.aw-main').hidden,false);const menu=addMenu(doc),restore=masker(doc).aria(menu);await flush();await step();
 assert.equal(root.querySelector('.aw-main').hidden,false);assert.ok(root.hasAttribute('inert'));assert.ok(doc.querySelector('[data-aw-original-hero]'));assert.ok(doc.querySelector('[data-aw-composer]'));
 const passes=api.diagnose().interaction.bindingPasses;
 for(let i=0;i<10;i++){menu.querySelector('button').toggleAttribute('data-highlighted',i%2===0);menu.querySelector('button').classList.toggle('hovered',i%2===0);await step();}
 assert.equal(api.diagnose().interaction.bindingPasses,passes,'menu hover does not rescan the page');
 restore();menu.remove();await flush();await step();assert.equal(root.hasAttribute('inert'),false);assert.equal(root.querySelector('.aw-main').hidden,false);
});

test('disabling the theme restores menu paint without removing native modal attributes',async t=>{
 const scene=await motionFixture({glowMode:'manual'},{html:html(false),compatibility});t.after(()=>scene.close());const {doc,root,win,step}=scene;
 const menu=addMenu(doc),restore=masker(doc).aria(menu);await flush();assert.ok(menu.hasAttribute('data-aw-menu'));
 const off=root.querySelector('[data-setting="enabled"]');off.checked=false;off.dispatchEvent(new win.Event('input',{bubbles:true}));await step();
 assert.equal(doc.querySelector('[data-aw-menu], [data-aw-composer], [data-aw-main]'),null);assert.equal(doc.querySelector('#app').getAttribute('aria-hidden'),'true');assert.ok(root.hasAttribute('inert'));
 restore();menu.remove();await flush();await step();assert.equal(root.hasAttribute('inert'),false);assert.equal(doc.querySelector('#aw-companion-entry').disabled,false);
});


test('welcome project picker stays anchored while its theme trigger is inert behind the native modal',async t=>{
 const scene=await motionFixture({glowMode:'manual'},{html:fixture,compatibility});t.after(()=>scene.close());const {doc,root,step}=scene,mask=masker(doc);
 const trigger=doc.querySelector('[data-feature="game-source"] button'),anchor=root.querySelector('.aw-project-chip');
 const rect=(left,top,width,height)=>({left,top,width,height,right:left+width,bottom:top+height});
 anchor.getBoundingClientRect=()=>rect(300,200,180,36);
 const frame=doc.createElement('div');frame.setAttribute('data-radix-popper-content-wrapper','');frame.innerHTML='<div role="menu" data-radix-menu-content id="picker"><button role="menuitem">Example</button></div>';frame.getBoundingClientRect=()=>rect(100,400,240,150);
 let restore;
 trigger.addEventListener('keydown',e=>{if(e.key==='ArrowDown'){e.preventDefault();trigger.setAttribute('aria-controls','picker');trigger.setAttribute('aria-expanded','true');doc.body.append(frame);restore=mask.aria(frame);}});
 anchor.click();await flush();await step();assert.ok(root.hasAttribute('inert'));assert.ok(frame.hasAttribute('data-aw-project-popup'),'inert disables input, not the visible anchor');assert.equal(anchor.getAttribute('aria-expanded'),'true');
 restore();trigger.setAttribute('aria-expanded','false');frame.remove();await flush();await step();assert.equal(root.hasAttribute('inert'),false);assert.equal(anchor.hasAttribute('aria-expanded'),false);
});
