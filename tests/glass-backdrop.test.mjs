import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {JSDOM} from 'jsdom';
import {NativeDom} from '../src/native.mjs';
const adapter=JSON.parse(fs.readFileSync(new URL('../adapters/26.1117.31558.json',import.meta.url)));
const html=`<html><body><main data-app-shell-main-surface="default" class="relative isolate [clip-path:border-box] rounded-ss-xl-base" style="border-radius:16px"><div data-app-shell-focus-area="main"><article id="message" style="clip-path:inset(2px)">Unmodified message</article><div data-codex-composer-root><div data-composer-surface-variant="default" id="surface"><div data-composer-body><div id="editor" role="textbox" contenteditable="true">Unsent draft</div></div><button id="send">Send</button></div></div></div></main><aside class="[clip-path:border-box]" id="unrelated">Unrelated clipped region</aside></body></html>`;
const setup=t=>{const dom=new JSDOM(html,{pretendToBeVisual:true});t.after(()=>dom.window.close());return {win:dom.window,doc:dom.window.document,native:new NativeDom(dom.window.document,adapter.selectors)};};

test('replace only the identified native main border clip; retain editor, selection, handlers and native corner geometry',t=>{
 const {win,doc,native}=setup(t),before=doc.documentElement.outerHTML,editor=doc.querySelector('#editor'),main=doc.querySelector('main');
 const selection=win.getSelection(),range=doc.createRange();range.selectNodeContents(editor);selection.addRange(range);let calls=0;doc.querySelector('#send').onclick=()=>calls++;
 native.attach();assert.equal(main.hasAttribute('data-aw-main-border-clip'),true);assert.equal(doc.querySelector('#unrelated').hasAttribute('data-aw-main-border-clip'),false);assert.equal(doc.querySelector('#message').style.clipPath,'inset(2px)');assert.equal(main.style.borderRadius,'16px');assert.ok(main.classList.contains('rounded-ss-xl-base'));
 assert.equal(doc.querySelector('#editor'),editor);assert.equal(selection.toString(),'Unsent draft');doc.querySelector('#send').click();assert.equal(calls,1);native.dispose();assert.equal(doc.documentElement.outerHTML,before);
});

test('clip adaptation tracks native class changes and active route replacement without retaining stale ownership',t=>{
 const {doc,native}=setup(t),main=doc.querySelector('main');native.attach();main.classList.remove('[clip-path:border-box]');native.attach();assert.equal(main.hasAttribute('data-aw-main-border-clip'),false);
 main.classList.add('[clip-path:border-box]');native.attach();assert.equal(main.hasAttribute('data-aw-main-border-clip'),true);
 const next=main.cloneNode(true);for(const node of [next,...next.querySelectorAll('*')])for(const attr of [...node.attributes])if(attr.name.startsWith('data-aw-'))node.removeAttribute(attr.name);main.replaceWith(next);native.attach();assert.equal(main.hasAttribute('data-aw-main-border-clip'),false);assert.equal(next.hasAttribute('data-aw-main-border-clip'),true);native.dispose();assert.equal(next.hasAttribute('data-aw-main-border-clip'),false);
});

test('composer diagnostics report backdrop boundaries and paint without collecting draft or message contents',t=>{
 const {doc,native}=setup(t);doc.querySelector('#surface').parentElement.style.clipPath='inset(0)';native.attach();const data=native.diagnose().surfacePaint;
 assert.equal(data.composers.length,1);assert.equal(data.composers[0].ancestors[0].clipPath,'inset(0)');assert.ok(data.composers[0].surfaceRect);assert.ok(data.composers[0].editorRect);assert.ok(!JSON.stringify(data).includes('Unsent draft'));assert.ok(!JSON.stringify(data).includes('Unmodified message'));native.dispose();
});
