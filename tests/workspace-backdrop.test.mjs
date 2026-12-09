import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {JSDOM} from 'jsdom';
import {NativeDom} from '../src/native.mjs';
import {workspaceBackdropClasses,sources} from './fixtures/shell-backdrop-26.1117.mjs';
const adapter=JSON.parse(fs.readFileSync(new URL('../adapters/26.1117.31558.json',import.meta.url)));
const backing=id=>`<div id="${id}" data-app-shell-surface-backing="true" aria-hidden="true" class="${workspaceBackdropClasses}" style="inset-inline-start:260px"></div>`;
const chat='<main data-app-shell-main-surface="default"><section data-app-shell-focus-area="main"><div data-codex-composer-root><div data-composer-surface-variant="default"><div role="textbox" contenteditable="true" id="editor">Private unsent draft</div><button id="send">Send</button></div></div></section></main>';
function setup(t){const dom=new JSDOM(`<!doctype html><html data-codex-window-type="electron"><body><div data-app-shell-frame data-app-shell-page-surface="true"><div id="workspace-a" data-app-shell-workspace>${backing('backing-a')}<aside id="sidebar" data-sidebar-navigation-root><button id="navigation">Native navigation</button></aside>${chat}</div><div id="workspace-b" data-app-shell-workspace>${backing('backing-b')}</div></div></body></html>`,{pretendToBeVisual:true});t.after(()=>dom.window.close());return {doc:dom.window.document,native:new NativeDom(dom.window.document,adapter.selectors)};}

test('outer native workspace backing is themed without hiding its frame or touching editor and navigation',t=>{
 const {doc,native}=setup(t),before=doc.documentElement.outerHTML,editor=doc.querySelector('#editor');let clicks=0;doc.querySelector('#navigation').onclick=()=>clicks++;doc.querySelector('#send').onclick=()=>clicks++;
 const n=native.attach();assert.equal(n.workspace,doc.querySelector('#workspace-a'));assert.deepEqual(n.workspaceBackdrops,[doc.querySelector('#backing-a')]);assert.equal(doc.querySelector('#backing-a').hasAttribute('data-aw-workspace-backdrop'),true);assert.equal(doc.querySelector('#backing-b').hasAttribute('data-aw-workspace-backdrop'),false);assert.equal(doc.querySelector('#backing-a').getAttribute('style'),'inset-inline-start:260px');assert.equal(doc.querySelector('#backing-a').hasAttribute('data-aw-native-backdrop'),false);assert.equal(doc.querySelector('#editor'),editor);doc.querySelector('#send').click();doc.querySelector('#navigation').click();assert.equal(clicks,2);native.dispose();assert.equal(doc.documentElement.outerHTML,before);
});

test('workspace painting is restricted to the direct aria-hidden decoration, and releases changed semantic roles',t=>{
 const {doc,native}=setup(t),workspace=doc.querySelector('#workspace-a');workspace.insertAdjacentHTML('beforeend',`<article id="content-card" data-app-shell-surface-backing="true">Visible card</article><div id="inner-dialog">${backing('nested-backing')}</div>`);native.attach();assert.equal(doc.querySelector('#content-card').hasAttribute('data-aw-workspace-backdrop'),false);assert.equal(doc.querySelector('#nested-backing').hasAttribute('data-aw-workspace-backdrop'),false);
 const old=doc.querySelector('#backing-a');old.removeAttribute('aria-hidden');native.attach();assert.equal(old.hasAttribute('data-aw-workspace-backdrop'),false);old.setAttribute('aria-hidden','true');native.attach();assert.equal(old.hasAttribute('data-aw-workspace-backdrop'),true);native.dispose();
});

test('retained chat reparenting and detached backing replacement release previous paint ownership',t=>{
 const {doc,native}=setup(t),a=doc.querySelector('#backing-a'),b=doc.querySelector('#backing-b'),editor=doc.querySelector('#editor');native.attach();doc.querySelector('#workspace-b').append(doc.querySelector('main'));native.attach();assert.equal(a.hasAttribute('data-aw-workspace-backdrop'),false);assert.equal(b.hasAttribute('data-aw-workspace-backdrop'),true);assert.equal(doc.querySelector('#editor'),editor);
 const replacement=doc.createElement('div');replacement.innerHTML=backing('replacement');const next=replacement.firstElementChild;b.replaceWith(next);native.attach();assert.equal(b.hasAttribute('data-aw-workspace-backdrop'),false);assert.equal(next.hasAttribute('data-aw-workspace-backdrop'),true);const diagnostics=native.diagnose();assert.equal(diagnostics.workspaceBackdrops,1);assert.equal(diagnostics.surfacePaint.workspaceBackdrops.length,1);assert.ok(!JSON.stringify(diagnostics.surfacePaint).includes('Private unsent draft'));native.dispose();assert.equal(next.hasAttribute('data-aw-workspace-backdrop'),false);
 for(const [file,hash] of Object.entries(sources))assert.equal(adapter.sourceFiles[file],hash);
});
