import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {createWallpaperGlass} from '../src/wallpaper-glass.mjs';
function scene(t){
 const dom=new JSDOM('<main data-aw-page="conversation"><p>Selectable transcript</p><textarea>Draft</textarea></main><aside><button>Hover row</button></aside>',{pretendToBeVisual:true});t.after(()=>dom.window.close());
 const win=dom.window,doc=win.document,main=doc.querySelector('main'),sidebar=doc.querySelector('aside');win.innerWidth=1000;win.innerHeight=800;
 win.HTMLElement.prototype.getBoundingClientRect=()=>({left:200,top:50,width:500,height:600,right:700,bottom:650});
 const glass=createWallpaperGlass({win,doc}),config={enabled:true,cardBlur:4,sidebarBlur:2,dim:15},nodes={sidebar:[sidebar],peeks:[]};
 const images=[{url:'blob:one',size:{width:1600,height:900},opacity:'1',duration:'700ms'},{url:null,opacity:'0'}];glass.images(images);glass.sync(nodes,config);t.after(()=>glass.dispose());return {win,doc,main,sidebar,glass,config,nodes,images};
}
test('large panel glass matches viewport cover geometry while native text and draft stay owned by native DOM',t=>{
 const {doc,glass}=scene(t);assert.equal(doc.querySelectorAll('[data-aw-wallpaper-glass]').length,2);assert.equal(doc.querySelector('textarea').value,'Draft');
 const layer=doc.querySelector('[data-aw-wallpaper-glass="card"]').firstChild;
 assert.equal(layer.style.backgroundSize,'1422.2222222222222px 800px');assert.equal(layer.style.backgroundPosition,'-399.1111111111111px -38px');assert.equal(layer.style.filter,'blur(4px)');assert.equal(glass.diagnose().livePanelBackdrops,0);
});
test('hover and pinned sidebars use one paint path, unchanged geometry and selection do not mutate it',async t=>{
 const {win,doc,sidebar,glass,config,nodes}=scene(t);const before=sidebar.querySelector('[data-aw-wallpaper-glass]').outerHTML;
 glass.sync({sidebar:[],peeks:[{content:sidebar}]},config);assert.equal(sidebar.querySelector('[data-aw-wallpaper-glass]').outerHTML,before);
 const range=doc.createRange();range.selectNodeContents(doc.querySelector('p'));win.getSelection().addRange(range);const records=[];const observer=new win.MutationObserver(rs=>records.push(...rs));observer.observe(doc.body,{subtree:true,attributes:true,childList:true});
 glass.sync(nodes,config);await new Promise(setImmediate);observer.disconnect();assert.equal(records.length,0);assert.equal(win.getSelection().toString(),'Selectable transcript');
});
test('zero blur, removed routes and disable release owned layers and restore native positioning',t=>{
 const {doc,main,glass,config,nodes}=scene(t);glass.sync(nodes,{...config,cardBlur:0});assert.equal(main.querySelector('[data-aw-wallpaper-glass]'),null);assert.equal(main.hasAttribute('data-aw-glass-relative'),false);
 main.dataset.awPage='other';glass.sync(nodes,config);assert.equal(doc.querySelectorAll('[data-aw-wallpaper-glass]').length,1);
 glass.sync(nodes,{...config,enabled:false});assert.equal(doc.querySelectorAll('[data-aw-wallpaper-glass],[data-aw-wallpaper-panel],[data-aw-glass-relative]').length,0);
});
test('wallpaper replacement and resize update only bounded image layers; no source URL is retained after clear',t=>{
 const {win,doc,glass,config,nodes,images}=scene(t);const count=doc.querySelectorAll('[data-aw-wallpaper-glass]').length;
 win.innerWidth=1800;glass.sync(nodes,config);assert.notEqual(doc.querySelector('[data-aw-wallpaper-glass]').firstChild.style.backgroundSize,'1422.2222222222222px 800px');
 glass.images([{...images[0],url:'blob:two'}]);assert.equal(doc.querySelectorAll('[data-aw-wallpaper-glass]').length,count);glass.images([]);
 for(const host of doc.querySelectorAll('[data-aw-wallpaper-glass]')){assert.equal(host.hidden,true);for(const layer of [...host.children].slice(0,2))assert.equal(layer.style.backgroundImage,'none');}
});

test('a replaced native subtree repairs only its removed wallpaper layer',t=>{
 const {main,glass,config,nodes}=scene(t);const host=main.querySelector('[data-aw-wallpaper-glass]');host.remove();assert.equal(glass.needsRepair(),true);glass.sync(nodes,config);assert.equal(glass.needsRepair(),false);assert.ok(main.querySelector('[data-aw-wallpaper-glass]'));assert.equal(main.querySelector('textarea').value,'Draft');
});

test('zero sidebar blur retains the same wallpaper and tint without a filter',t=>{
 const {sidebar,glass,config,nodes}=scene(t);glass.sync(nodes,{...config,sidebarBlur:0});const host=sidebar.querySelector('[data-aw-wallpaper-glass]');assert.equal(host.firstChild.style.filter,'none');assert.ok(host.lastChild.style.background.includes('--aw-sidebar-bg'));assert.ok(host.firstChild.style.backgroundImage.includes('blob:one'));
});
