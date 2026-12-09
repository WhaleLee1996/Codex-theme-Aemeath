import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {JSDOM} from 'jsdom';
import {NativeDom} from '../src/native.mjs';
import {visibleRects,occlusionClip} from '../src/occlusion.mjs';
import {motionFixture} from './motion-fixture.mjs';
const compatibility=JSON.parse(fs.readFileSync(new URL('../adapters/26.1111.71704.json',import.meta.url)));
const editor=id=>`<div data-codex-composer-root><div id="${id}" data-composer-surface-variant="default"><textarea>Unsent ${id}</textarea><button>Send</button></div></div>`;
export const hoverFixture=`<html><body><div id="native-app"><aside id="peek" data-slate-sidebar-peeking="false"><div><div data-slate-sidebar-content id="peek-content" data-sidebar-collapsed inert style="opacity:0"><div data-sidebar-navigation-root><button id="peek-action">Native hover action</button></div></div></div></aside><aside data-slate-sidebar-content id="pinned"><button>Native pinned action</button></aside><main data-app-shell-main-surface="default"><section data-app-shell-focus-area="main">${editor('main')}</section><aside data-app-shell-focus-area="right-panel">${editor('side')}</aside><div id="plugin-header" class="shell-yWQKe6" data-sticky><div class="content-ymUHGU"><h1>Plugins</h1><input type="search" value="unsent search"/><button id="add">Add</button></div></div><div id="space-header" class="shell-yWQKe6" data-sticky hidden><div class="content-ymUHGU">All</div></div><div id="lookalike" class="shell-yWQKe6">Other content</div></main></div><div id="outside" class="shell-yWQKe6"><div class="content-ymUHGU">Outside</div></div></body></html>`;
const box=(left,top,width,height)=>({x:left,y:top,left,top,right:left+width,bottom:top+height,width,height});
function showPeek(doc,open,{exiting=false}={}) {
  doc.querySelector('#peek').dataset.slateSidebarPeeking=String(open);
  const content=doc.querySelector('#peek-content');
  content.toggleAttribute('inert',!open || exiting);content.toggleAttribute('data-sidebar-collapsed',!open || exiting);content.style.opacity=open?'1':'0';
}

test('hover sidebars receive their own surface and leave native pinned and exiting states intact',t=>{
 const dom=new JSDOM(hoverFixture,{pretendToBeVisual:true});t.after(()=>dom.window.close());const doc=dom.window.document,native=new NativeDom(doc,compatibility.selectors);
 const expected=new JSDOM(hoverFixture);t.after(()=>expected.window.close());for(const state of [[true,false],[true,true],[false,false]])showPeek(expected.window.document,state[0],{exiting:state[1]});const original=expected.window.document.body.innerHTML;let clicked=0;doc.querySelector('#peek-action').onclick=()=>clicked++;
 native.attach();assert.equal(native.nodes.peeks.length,0);assert.ok(doc.querySelector('#pinned').hasAttribute('data-aw-sidebar'));assert.equal(doc.querySelector('#peek-content').hasAttribute('data-aw-sidebar'),false);
 showPeek(doc,true);native.attach();assert.equal(native.nodes.peeks.length,1);assert.ok(doc.querySelector('#peek-content').hasAttribute('data-aw-sidebar'));assert.ok(doc.querySelector('#peek').hasAttribute('data-aw-peek-root'));assert.ok(doc.querySelector('#pinned').hasAttribute('data-aw-sidebar'));
 assert.equal(doc.querySelector('#peek-content [data-sidebar-navigation-root]').hasAttribute('data-aw-sidebar'),false,'avoid stacked sidebar tints');
 doc.querySelector('#peek-action').click();assert.equal(clicked,1);
 showPeek(doc,true,{exiting:true});native.attach();assert.ok(doc.querySelector('#peek-content').inert || doc.querySelector('#peek-content').hasAttribute('inert'));assert.ok(doc.querySelector('#peek-content').hasAttribute('data-aw-peek-content'));
 showPeek(doc,false);native.attach();assert.equal(doc.querySelector('[data-aw-peek-content]'),null);assert.equal(doc.querySelector('[data-aw-peek-root]'),null);
 native.dispose();assert.equal(doc.body.innerHTML,original);
});

test('shared searchable headers follow visible routes without touching their native input or click handlers',t=>{
 const dom=new JSDOM(hoverFixture,{pretendToBeVisual:true});t.after(()=>dom.window.close());const doc=dom.window.document,native=new NativeDom(doc,compatibility.selectors);
 const input=doc.querySelector('input');let clicks=0;doc.querySelector('#add').onclick=()=>clicks++;
 native.attach();assert.deepEqual([...doc.querySelectorAll('[data-aw-page-header]')].map(e=>e.id),['plugin-header']);doc.querySelector('#add').click();assert.equal(clicks,1);assert.equal(doc.querySelector('input'),input);assert.equal(input.value,'unsent search');
 doc.querySelector('#plugin-header').hidden=true;doc.querySelector('#space-header').hidden=false;native.attach();assert.deepEqual([...doc.querySelectorAll('[data-aw-page-header]')].map(e=>e.id),['space-header']);
 native.dispose();assert.equal(doc.querySelector('[data-aw-page-header]'),null);assert.equal(input.value,'unsent search');
 const unpinned=new NativeDom(doc);unpinned.attach();assert.equal(doc.querySelector('[data-aw-page-header]'),null);unpinned.dispose();
});

test('overlapping opaque areas are subtracted as a union, never exposed again by even-odd holes',()=>{
 const bounds=box(0,0,100,100),covers=[box(0,0,40,100),box(20,70,60,30)];
 const pieces=visibleRects(bounds,covers);assert.equal(pieces.reduce((sum,r)=>sum+(r.right-r.left)*(r.bottom-r.top),0),4800);
 for(let x=0.5;x<100;x++)for(let y=0.5;y<100;y++){
  const contains=r=>x>=r.left&&x<r.right&&y>=r.top&&y<r.bottom;
  assert.equal(pieces.filter(contains).length,covers.some(contains)?0:1);
 }
 assert.equal(occlusionClip(bounds,[box(200,0,30,100)]),'');assert.equal(occlusionClip(bounds,[box(-50,-50,200,200)]),'path("M0 0H0V0Z")');
 assert.ok(occlusionClip(bounds,[box(105,0,30,100)]),'shadow-only intersection is clipped');
 assert.equal(occlusionClip(bounds,[box(105,0,30,100)],0),'','entry hit area has no shadow bleed');
});

test('opening and closing a peek clips only covered decoration and entry, with no global breathing writes',async t=>{
 const scene=await motionFixture({companionPosition:'left'},{html:hoverFixture,compatibility});t.after(()=>scene.close());const {doc,root,win,step,api}=scene;
 doc.querySelector('main').getBoundingClientRect=()=>box(64,48,1336,752);
 doc.querySelector('[data-app-shell-focus-area="main"]').getBoundingClientRect=()=>box(64,48,836,752);
 doc.querySelector('#main').getBoundingClientRect=()=>box(150,620,650,140);doc.querySelector('#side').getBoundingClientRect=()=>box(940,620,420,140);
 doc.querySelector('#peek-content').getBoundingClientRect=()=>box(68,52,340,744);
 const entry=doc.querySelector('#aw-companion-entry');entry.getBoundingClientRect=()=>box(80,590,144,171.2);
 for(const e of root.querySelectorAll('.aw-live-glow,.aw-live-halo,.aw-live-star'))e.getBoundingClientRect=()=>box(parseFloat(e.style.left)||0,parseFloat(e.style.top)||0,parseFloat(e.style.width)||24,parseFloat(e.style.height)||26);
 win.dispatchEvent(new win.Event('resize'));await step();await step();
 const glows=[...root.querySelectorAll('.aw-live-glow')];assert.equal(glows.length,2);assert.equal(glows[0].style.clipPath,'');
 showPeek(doc,true);for(let i=0;i<3;i++)await step();assert.ok(glows[0].style.clipPath);assert.equal(glows[1].style.clipPath,'');assert.ok(entry.style.clipPath);assert.equal(api.diagnose().companion.occluded,true);
 assert.ok(scene.observedSizes.has(doc.querySelector('#peek-content')));
 const writes=[];const observer=new win.MutationObserver(batch=>writes.push(...batch));observer.observe(doc.documentElement,{attributes:true,subtree:true,attributeFilter:['style']});
 for(let i=0;i<15;i++)await step();observer.disconnect();assert.equal(writes.length,0,'steady breathing never restyles native document or clipping geometry');
 showPeek(doc,false);for(let i=0;i<3;i++)await step();assert.equal(entry.style.clipPath,'');assert.equal(glows[0].style.clipPath,'');assert.equal(api.diagnose().companion.occluded,false);assert.equal(scene.observedSizes.has(doc.querySelector('#peek-content')),false);
 assert.equal(doc.querySelector('#main textarea').value,'Unsent main');
});

test('visible transient chrome still paints while retained main routes are ambiguous; hidden paint never occludes',t=>{
 const dom=new JSDOM(hoverFixture,{pretendToBeVisual:true});t.after(()=>dom.window.close());const doc=dom.window.document,native=new NativeDom(doc,compatibility.selectors);
 showPeek(doc,true,{exiting:true});doc.querySelector('#peek').setAttribute('aria-hidden','true');
 doc.querySelector('main').insertAdjacentHTML('afterend','<main data-app-shell-main-surface="default"></main>');
 doc.querySelector('#peek-content').getBoundingClientRect=()=>box(68,52,340,744);
 assert.equal(native.attach().main,null);assert.ok(doc.querySelector('#peek-content').hasAttribute('data-aw-sidebar'));assert.equal(native.peekBounds().length,1);
 assert.ok(doc.querySelector('#peek-content').hasAttribute('inert'),'never enable a closing native panel');
 doc.querySelector('#peek').style.display='none';native.attach();assert.equal(native.peekBounds().length,0);assert.equal(doc.querySelector('[data-aw-peek-content]'),null);native.dispose();
});

test('click-pinning the same sidebar restores normal ownership without moving or replacing its content',t=>{
 const dom=new JSDOM(hoverFixture,{pretendToBeVisual:true});t.after(()=>dom.window.close());const doc=dom.window.document,native=new NativeDom(doc,compatibility.selectors),content=doc.querySelector('#peek-content'),parent=content.parentElement;
 showPeek(doc,true);native.attach();assert.ok(content.hasAttribute('data-aw-peek-content'));
 doc.querySelector('#peek').removeAttribute('data-slate-sidebar-peeking');native.attach();
 assert.equal(native.nodes.peeks.length,0);assert.ok(native.nodes.sidebar.includes(content));assert.ok(content.hasAttribute('data-aw-sidebar'));assert.equal(content.hasAttribute('data-aw-peek-content'),false);assert.equal(content.parentElement,parent);assert.equal(content.hasAttribute('inert'),false);
 showPeek(doc,true);native.attach();assert.equal(native.nodes.peeks.length,1);assert.equal(native.nodes.sidebar.includes(content),false);native.dispose();
});
