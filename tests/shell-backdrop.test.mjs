import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {JSDOM} from 'jsdom';
import {NativeDom} from '../src/native.mjs';
import {shellClasses,fadeClasses,sources} from './fixtures/shell-backdrop-26.1117.mjs';
const adapter=JSON.parse(fs.readFileSync(new URL('../adapters/26.1117.31558.json',import.meta.url)));
const composer=(id,editable=true)=>`<div data-thread-find-composer><div data-codex-composer-root><div data-composer-surface-variant="default"><div id="${id}" class="ProseMirror" role="textbox" contenteditable="${editable}">Unsent ${id}</div><button type="button">Send</button></div></div></div>`;
const fixture=()=>`<!doctype html><html data-codex-window-type="electron"><body><aside data-slate-sidebar-content>Sidebar</aside><main data-app-shell-main-surface="default"><header data-app-shell-header-layout="default"><button id="menu">Native menu</button></header><div id="shell" class="${shellClasses}"><div data-app-shell-main-content-layout="split"><section data-app-shell-focus-area="main"><div id="fade" aria-hidden="true" class="${fadeClasses}"></div><div data-thread-user-message-navigation-content>Native message <button id="message-action">Copy</button></div>${composer('primary')}</section><aside data-app-shell-focus-area="right-panel">${composer('side')}</aside></div></div></main><dialog><div id="dialog-fade" aria-hidden="true" class="${fadeClasses}"></div></dialog></body></html>`;
function setup(t,html=fixture(),selectors=adapter.selectors){const dom=new JSDOM(html,{pretendToBeVisual:true});t.after(()=>dom.window.close());const doc=dom.window.document,native=new NativeDom(doc,selectors);return {doc,native};}

test('full native shell stays interactive while only its opaque decoration and fade are marked',t=>{
 const {doc,native}=setup(t),before=doc.documentElement.outerHTML,editor=doc.querySelector('#primary'),side=doc.querySelector('#side');let clicks=0;doc.querySelector('#menu').onclick=()=>clicks++;doc.querySelector('#message-action').onclick=()=>clicks++;
 const nodes=native.attach();assert.equal(nodes.composers.length,2);assert.equal(doc.querySelectorAll('[data-aw-shell-backdrop]').length,1);assert.equal(doc.querySelector('#shell').hasAttribute('data-aw-native-backdrop'),false,'Never hide the wrapper containing the chat');assert.equal(doc.querySelector('#shell').className,shellClasses);assert.equal(doc.querySelector('#fade').hasAttribute('data-aw-native-backdrop'),true);assert.equal(doc.querySelector('#dialog-fade').hasAttribute('data-aw-native-backdrop'),false);assert.equal(editor,doc.querySelector('#primary'));assert.equal(side,doc.querySelector('#side'));assert.equal(editor.textContent,'Unsent primary');assert.equal(editor.getAttribute('contenteditable'),'true');doc.querySelector('#menu').click();doc.querySelector('#message-action').click();assert.equal(clicks,2);
 native.dispose();assert.equal(doc.documentElement.outerHTML,before);
});

test('only the direct native shell is bound; inner cards and unrelated gradients keep their paint',t=>{
 const {doc,native}=setup(t),primary=doc.querySelector('[data-app-shell-focus-area="main"]');
 primary.insertAdjacentHTML('beforeend',`<div id="inner-card" class="${shellClasses}">Inner card</div><div id="other-gradient" aria-hidden="true" class="pointer-events-none text-surface bg-[image:var(--other-fade)]"></div><div id="interactive-gradient" class="${fadeClasses}"><button>Control</button></div>`);
 const inactive=doc.createElement('main');inactive.hidden=true;inactive.dataset.appShellMainSurface='default';inactive.innerHTML=`<div id="inactive-shell" class="${shellClasses}"></div>`;doc.body.append(inactive);
 native.attach();for(const id of ['inner-card','other-gradient','interactive-gradient','inactive-shell'])assert.equal(doc.querySelector('#'+id).hasAttribute(id.includes('shell')||id==='inner-card'?'data-aw-shell-backdrop':'data-aw-native-backdrop'),false,id);native.dispose();
});

test('native decoration class changes release stale markers before rebinding',t=>{
 const {doc,native}=setup(t),shell=doc.querySelector('#shell'),fade=doc.querySelector('#fade');native.attach();
 shell.classList.remove('electron:before:bg-surface');fade.className='pointer-events-none text-surface';native.attach();assert.equal(shell.hasAttribute('data-aw-shell-backdrop'),false);assert.equal(fade.hasAttribute('data-aw-native-backdrop'),false);assert.ok(doc.querySelector('#primary').closest('[data-aw-composer]'));
 shell.className=shellClasses;fade.className=fadeClasses;native.attach();assert.equal(shell.hasAttribute('data-aw-shell-backdrop'),true);assert.equal(fade.hasAttribute('data-aw-native-backdrop'),true);native.dispose();
});

test('replacing the shell restores detached nodes and themes the new route without clearing drafts',t=>{
 const {doc,native}=setup(t),old=doc.querySelector('#shell'),replacement=old.cloneNode(true);native.attach();old.replaceWith(replacement);native.attach();assert.equal(old.querySelector('[data-aw-composer]'),null);assert.equal(old.hasAttribute('data-aw-shell-backdrop'),false);assert.equal(replacement.hasAttribute('data-aw-shell-backdrop'),true);assert.equal(doc.querySelector('#primary').textContent,'Unsent primary');native.dispose();assert.equal(replacement.querySelector('[data-aw-composer]'),null);
});

test('the native shell remains themed through readonly send transitions and home-side-chat layout',t=>{
 const {doc,native}=setup(t),editor=doc.querySelector('#primary'),shell=doc.querySelector('#shell');native.attach();editor.setAttribute('contenteditable','false');native.attach();assert.equal(shell.hasAttribute('data-aw-shell-backdrop'),true);assert.ok(editor.closest('[data-aw-composer]'));assert.equal(editor.getAttribute('contenteditable'),'false');
 const pane=doc.querySelector('[data-app-shell-focus-area="main"]');pane.insertAdjacentHTML('afterbegin','<h1 data-feature="game-source">Welcome</h1>');editor.closest('[data-thread-find-composer]').setAttribute('data-composer-placement','home');native.attach();assert.equal(doc.querySelector('main').dataset.awPage,'home');assert.equal(doc.querySelector('[data-app-shell-focus-area="right-panel"]').dataset.awPage,'conversation');assert.equal(shell.hasAttribute('data-aw-shell-backdrop'),true);native.dispose();
});

test('ambiguous active main surfaces fail closed and release previous decoration ownership',t=>{
 const {doc,native}=setup(t);native.attach();const other=doc.querySelector('main').cloneNode(true);for(const node of [other,...other.querySelectorAll('*')])for(const name of node.getAttributeNames())if(name.startsWith('data-aw-'))node.removeAttribute(name);doc.body.append(other);assert.equal(native.attach().main,null);assert.equal(doc.querySelector('[data-aw-shell-backdrop]'),null);assert.equal(doc.querySelector('[data-aw-native-backdrop]'),null);native.dispose();
});

test('new pseudo-element handling is gated by the matching version adapter',t=>{
 const {doc,native}=setup(t,fixture(),{});native.attach();assert.equal(doc.querySelector('[data-aw-shell-backdrop]'),null);assert.equal(doc.querySelector('#fade').hasAttribute('data-aw-native-backdrop'),false);native.dispose();
 for(const [file,digest] of Object.entries(sources))assert.equal(adapter.sourceFiles[file],digest,'Native fixture must track the guarded source: '+file);
});
