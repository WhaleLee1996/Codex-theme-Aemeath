import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {JSDOM} from 'jsdom';
import {NativeDom} from '../src/native.mjs';
import {motionFixture} from './motion-fixture.mjs';
const compatibility=JSON.parse(fs.readFileSync(new URL('../adapters/26.1117.31558.json',import.meta.url)));
const editor=`<div data-codex-composer-root id="composer"><div data-composer-surface-variant="default" id="surface"><div id="input-state"><div role="textbox" contenteditable="true" id="editor">Unsent draft</div></div><button id="send">Send</button></div></div>`;
const html=`<body><main data-app-shell-main-surface><section data-app-shell-focus-area="main"><article data-thread-user-message-navigation-content><p id="message">A real selected text range</p></article>${editor}</section></main><div data-radix-popper-content-wrapper id="tooltip"><div role="tooltip"><button>Ask in side chat</button></div></div></body>`;
const flush=()=>new Promise(resolve=>setImmediate(resolve));

test('visible input transitions preserve paint without enabling native inert or hidden input controls',async t=>{
 const scene=await motionFixture({glowMode:'manual'},{html,compatibility});t.after(()=>scene.close());const {doc,win,step}=scene;
 const main=doc.querySelector('main'),surface=doc.querySelector('#surface'),input=doc.querySelector('#editor'),state=doc.querySelector('#input-state');
 const before=input.textContent;let calls=0;doc.querySelector('#send').onclick=()=>calls++;
 for(const attrs of [true,false,true,false]) {
  state.toggleAttribute('inert',attrs);state.setAttribute('aria-hidden',String(attrs));input.contentEditable=attrs?'false':'true';
  await flush(); // Mutation checkpoint, before the next animation frame.
  assert.equal(main.dataset.awPage,'conversation');assert.ok(surface.hasAttribute('data-aw-composer'));
  assert.equal(state.hasAttribute('inert'),attrs);assert.equal(state.getAttribute('aria-hidden'),String(attrs));
  await step();assert.equal(main.dataset.awPage,'conversation');
 }
 assert.equal(input.textContent,before);doc.querySelector('#send').click();assert.equal(calls,1);
});

test('replacing an editor does not remove stable page/composer/sidebar ownership, and a new surface is bound before paint',async t=>{
 const scene=await motionFixture({glowMode:'manual'},{html,compatibility});t.after(()=>scene.close());const {doc,win,step}=scene;
 const records=[],observer=new win.MutationObserver(batch=>records.push(...batch));observer.observe(doc.body,{attributes:true,subtree:true,attributeOldValue:true,attributeFilter:['data-aw-page','data-aw-composer']});t.after(()=>observer.disconnect());
 doc.querySelector('#editor').replaceWith(doc.querySelector('#editor').cloneNode(true));await flush();await step();
 assert.equal(records.length,0,'existing layer markers stay mounted');
 const old=doc.querySelector('#surface'),replacement=old.cloneNode(true);replacement.removeAttribute('data-aw-composer');old.replaceWith(replacement);await flush();
 assert.ok(replacement.hasAttribute('data-aw-composer'));assert.equal(old.hasAttribute('data-aw-composer'),false);assert.equal(doc.querySelector('main').dataset.awPage,'conversation');
 assert.equal(doc.querySelector('#editor').textContent,'Unsent draft');
});

test('current native hover class works without the retired root flag, through inert exit and click-pinning',t=>{
 const dom=new JSDOM(html,{pretendToBeVisual:true});t.after(()=>dom.window.close());const doc=dom.window.document,native=new NativeDom(doc,compatibility.selectors);
 doc.body.insertAdjacentHTML('afterbegin',`<aside id="peek"><div id="peek-content" data-slate-sidebar-content data-sidebar-collapsed inert style="opacity:.5" class="bg-(--app-shell-sidebar-popover-background)"><div data-sidebar-navigation-root><button>Hover item</button></div></div></aside>`);
 const content=doc.querySelector('#peek-content'),original=doc.body.innerHTML;
 native.attach();assert.equal(native.nodes.peeks.length,1);assert.ok(content.hasAttribute('data-aw-peek-content'));assert.ok(content.hasAttribute('inert'));
 content.className='';content.removeAttribute('inert');content.removeAttribute('data-sidebar-collapsed');native.attach();assert.equal(native.nodes.peeks.length,0);assert.ok(content.hasAttribute('data-aw-sidebar'));assert.equal(content.hasAttribute('data-aw-peek-content'),false);
 content.className='bg-(--app-shell-sidebar-popover-background)';native.attach();content.style.display='none';native.attach();assert.equal(native.nodes.peeks.length,0);assert.equal(content.hasAttribute('data-aw-sidebar'),false);
 native.dispose();assert.equal(doc.querySelector('[data-aw-peek-content]'),null);
});

test('legacy and current peek markers on one sidebar do not stack paint or clipping',t=>{
 const dom=new JSDOM(html,{pretendToBeVisual:true});t.after(()=>dom.window.close());const doc=dom.window.document,native=new NativeDom(doc,compatibility.selectors);
 doc.body.insertAdjacentHTML('afterbegin','<aside data-slate-sidebar-peeking="true"><div data-slate-sidebar-content class="bg-(--app-shell-sidebar-popover-background)">Peek</div></aside>');native.attach();assert.equal(native.nodes.peeks.length,1);assert.equal(doc.querySelectorAll('[data-aw-sidebar]').length,1);native.dispose();
});

test('moving a selection tooltip or hovering a sidebar row does not scan the conversation or change the selection',async t=>{
 const scene=await motionFixture({glowMode:'manual'},{html,compatibility});t.after(()=>scene.close());const {doc,win,step,api}=scene;
 const range=doc.createRange();range.selectNodeContents(doc.querySelector('#message'));win.getSelection().addRange(range);const selected=win.getSelection().toString();
 const base=api.diagnose().interaction.bindingPasses;let reads=0;const original=win.getComputedStyle.bind(win);win.getComputedStyle=(...args)=>{reads++;return original(...args)};
 for(let i=0;i<30;i++) {doc.querySelector('#tooltip').style.transform=`translate(${i}px,20px)`;doc.querySelector('#tooltip button').classList.toggle('hovered',i%2===0);await step();}
 assert.equal(reads,0);assert.equal(api.diagnose().interaction.bindingPasses,base);assert.equal(win.getSelection().toString(),selected);
});

test('native scroll and size events update decoration geometry without a binding scan',async t=>{
 const scene=await motionFixture({glowMode:'manual'},{html,compatibility});t.after(()=>scene.close());const {doc,win,root,step,api}=scene;
 const surface=doc.querySelector('#surface');let top=400;surface.getBoundingClientRect=()=>({left:100,top,right:700,bottom:top+130,width:600,height:130});
 win.dispatchEvent(new win.Event('resize'));await step();const base=api.diagnose().interaction.bindingPasses;
 top=350;doc.querySelector('main').dispatchEvent(new win.Event('scroll'));await step();
 assert.equal(root.querySelector('.aw-live-glow').style.top,'350px');assert.equal(api.diagnose().interaction.bindingPasses,base);
});

test('structural changes still bind new content, release removed routes and restore all ownership when disabled',async t=>{
 const scene=await motionFixture({glowMode:'manual'},{html,compatibility});t.after(()=>scene.close());const {doc,win,root,step}=scene;
 const main=doc.querySelector('main');main.insertAdjacentHTML('afterbegin','<div data-user-message-bubble id="new">New message</div><div data-code-block id="code">Code</div>');await flush();
 assert.ok(doc.querySelector('#new').hasAttribute('data-aw-user-message'));assert.ok(doc.querySelector('#code').hasAttribute('data-aw-code'));
 const off=root.querySelector('[data-setting="enabled"]');off.checked=false;off.dispatchEvent(new win.Event('input',{bubbles:true}));await step();assert.equal(doc.querySelector('[data-aw-main]'),null);assert.equal(doc.querySelector('[data-aw-code]'),null);
 off.checked=true;off.dispatchEvent(new win.Event('input',{bubbles:true}));await step();assert.ok(main.hasAttribute('data-aw-main'));
 main.innerHTML='<section class="shell-yWQKe6"><div class="content-ymUHGU">Plugin search</div></section>';await flush();await step();assert.equal(main.dataset.awPage,'other');assert.equal(doc.querySelector('[data-aw-composer]'),null);assert.ok(doc.querySelector('[data-aw-page-header]'));
});


test('late transcript and native workspace decoration are rebound without waiting for unrelated input',async t=>{
 const wrapped=html.replace('<main data-app-shell-main-surface>','<div data-app-shell-workspace id="workspace"><main data-app-shell-main-surface>').replace('</main>','</main></div>');
 const scene=await motionFixture({glowMode:'manual'},{html:wrapped,compatibility});t.after(()=>scene.close());const {doc}=scene;
 const workspace=doc.querySelector('#workspace');workspace.insertAdjacentHTML('afterbegin','<div data-app-shell-surface-backing="true" aria-hidden="true" id="backing"></div>');await flush();assert.ok(doc.querySelector('#backing').hasAttribute('data-aw-workspace-backdrop'));
 doc.querySelector('#backing').removeAttribute('aria-hidden');await flush();assert.equal(doc.querySelector('#backing').hasAttribute('data-aw-workspace-backdrop'),false);
 doc.querySelector('[data-app-shell-focus-area="main"]').insertAdjacentHTML('afterbegin','<section id="late-path"><article data-thread-user-message-navigation-content>Arrived transcript</article></section>');await flush();assert.ok(doc.querySelector('#late-path').hasAttribute('data-aw-clear'));
});

test('an inactive retained transcript does not turn a non-chat route into a conversation',t=>{
 const dom=new JSDOM('<main data-app-shell-main-surface><article hidden data-thread-user-message-navigation-content>Old transcript</article><section>Plugins</section></main>',{pretendToBeVisual:true});t.after(()=>dom.window.close());const native=new NativeDom(dom.window.document,compatibility.selectors);native.attach();assert.equal(dom.window.document.querySelector('main').dataset.awPage,'other');native.dispose();
});
