import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {JSDOM} from 'jsdom';
import {NativeDom} from '../src/native.mjs';
import {motionFixture} from './motion-fixture.mjs';
const compatibility=JSON.parse(fs.readFileSync(new URL('../adapters/26.1117.31558.json',import.meta.url)));
const composer=(name,editable='true')=>`<div class="footer-A8ZvKV" id="${name}-footer"><div data-thread-scroll-footer><div data-codex-composer-root id="${name}-composer"><div data-composer-surface-variant="default" id="${name}-surface"><div data-composer-body><div class="ProseMirror" role="textbox" contenteditable="${editable}" id="${name}-input">Unsent ${name} draft</div></div><button id="${name}-send">Send</button></div></div></div></div>`;
const fixture=(editable='true')=>`<html><body><main data-app-shell-main-surface="default"><section data-app-shell-focus-area="main">${composer('main',editable)}</section><aside data-app-shell-focus-area="right-panel" id="side">${composer('side',editable)}</aside></main></body></html>`;
const themed=doc=>({page:doc.querySelector('main').dataset.awPage, surfaces:[...doc.querySelectorAll('[data-aw-composer]')].map(n=>n.id), footers:[...doc.querySelectorAll('[data-aw-composer-footer]')].map(n=>n.id)});
const expected={page:'conversation',surfaces:['main-surface','side-surface'],footers:['main-footer','side-footer']};
function scene(t,html=fixture()) {
 const dom=new JSDOM(html,{pretendToBeVisual:true}),doc=dom.window.document,native=new NativeDom(doc,compatibility.selectors);
 t.after(()=>{native.dispose();dom.window.close();});return {dom,doc,native};
}

test('sending keeps both composer surfaces, footer paint and conversation tint while editors are read-only',t=>{
 const {dom,doc,native}=scene(t),original=doc.body.innerHTML;
 const input=doc.querySelector('#main-input'),range=doc.createRange();range.setStart(input.firstChild,2);range.setEnd(input.firstChild,8);dom.window.getSelection().addRange(range);
 const selected=dom.window.getSelection().toString();let sends=0;const send=doc.querySelector('#main-send');send.onclick=()=>sends++;
 for(const editable of ['true','false','false','true']) {
  for(const name of ['main','side'])doc.querySelector(`#${name}-input`).setAttribute('contenteditable',editable);
  send.disabled=editable==='false';native.attach();
  assert.deepEqual(themed(doc),expected);
  assert.equal(input.getAttribute('contenteditable'),editable);assert.equal(send.disabled,editable==='false');
  send.click();assert.equal(dom.window.getSelection().toString(),selected);
 }
 assert.equal(sends,2);assert.equal(input.textContent,'Unsent main draft');
 native.dispose();assert.equal(doc.body.innerHTML,original);
});

test('initial and replacement read-only editors keep home and side-chat recognition; hidden or removed surfaces still detach',t=>{
 const html=fixture('false').replace('<section data-app-shell-focus-area="main">','<section data-app-shell-focus-area="main"><div data-feature="game-source">Welcome</div>').replace('id="main-composer"','id="main-composer" data-composer-placement="home"');
 const {doc,native}=scene(t,html);assert.equal(native.attach().isHome,true);native.enhanceHome(true);
 assert.equal(doc.querySelector('main').hasAttribute('data-aw-home'),true);
 assert.equal(doc.querySelector('#side').dataset.awPage,'conversation');
 const input=doc.querySelector('#main-input'),replacement=input.cloneNode(true);replacement.className='';input.replaceWith(replacement);
 assert.equal(native.attach().input,replacement);assert.equal(native.nodes.isHome,true);
 doc.querySelector('#side').hidden=true;native.attach();assert.equal(doc.querySelector('#side-footer').hasAttribute('data-aw-composer-footer'),false);
 doc.querySelector('#main-composer').remove();native.attach();native.enhanceHome(false);
 assert.equal(doc.querySelector('[data-aw-composer]'),null);assert.equal(doc.querySelector('[data-aw-home]'),null);
});

test('read-only recognition stays inside native composers and does not promote arbitrary quoted content',t=>{
 const {doc,native}=scene(t);
 doc.querySelector('#main-input').outerHTML='<blockquote contenteditable="false">Quoted text, not an editor</blockquote>';
 doc.querySelector('#side-input').outerHTML='<textarea disabled readonly>Disabled native draft</textarea>';
 doc.body.insertAdjacentHTML('beforeend','<div contenteditable="false" role="textbox" id="outside">Unrelated document</div>');
 const nodes=native.attach();assert.equal(nodes.composers.length,1);assert.equal(nodes.composers[0].sidePanel.id,'side');
 assert.equal(doc.querySelector('#main-surface').hasAttribute('data-aw-composer'),false);
 assert.equal(doc.querySelector('#outside').hasAttribute('data-aw-composer'),false);
 assert.equal(doc.querySelector('textarea').disabled,true);assert.equal(doc.querySelector('textarea').readOnly,true);
});

for(const theme of ['plum','rose'])test(`${theme}: full runtime retains effects on every simulated send frame and restores when disabled`,async t=>{
 const scene=await motionFixture({theme,glowMode:'manual'},{html:fixture(),compatibility});t.after(()=>scene.close());
 const {doc,win,root,step}=scene;
 for(const [i,surface] of [...doc.querySelectorAll('[data-composer-surface-variant]')].entries()) {
  const left=80+i*500;surface.getBoundingClientRect=()=>({x:left,y:500,left,top:500,right:left+440,bottom:620,width:440,height:120});
 }
 doc.querySelector('#main-input').dispatchEvent(new win.Event('input',{bubbles:true}));await step();await step();
 const effectState=()=>[...root.querySelectorAll('.aw-live-glow,.aw-live-star')].map(n=>({hidden:n.hidden,left:n.style.left,top:n.style.top}));
 const baseline=effectState();assert.ok(baseline.length>=6);assert.ok(baseline.every(n=>!n.hidden));
 const mutations=[],observer=new win.MutationObserver(records=>mutations.push(...records));
 observer.observe(doc.body,{subtree:true,attributes:true,attributeOldValue:true,attributeFilter:['data-aw-composer','data-aw-composer-footer','data-aw-page']});
 t.after(()=>observer.disconnect());
 for(const editable of ['false','true','false','true']) {
  for(const name of ['main','side']) {
   doc.querySelector(`#${name}-input`).setAttribute('contenteditable',editable);
   doc.querySelector(`#${name}-composer`).classList.toggle('native-submitting',editable==='false');
  }
  for(let frame=0;frame<3;frame++){await step();assert.deepEqual(themed(doc),expected);assert.deepEqual(effectState(),baseline);}
 }
 assert.equal(mutations.length,0,'Sending must not remove and re-add theme markers');
 const enabled=root.querySelector('[data-setting="enabled"]');enabled.checked=false;enabled.dispatchEvent(new win.Event('input',{bubbles:true}));await step();
 assert.equal(doc.querySelector('[data-aw-composer]'),null);assert.equal(doc.querySelector('[data-aw-composer-footer]'),null);
 assert.equal(doc.querySelector('#main-input').textContent,'Unsent main draft');
});
