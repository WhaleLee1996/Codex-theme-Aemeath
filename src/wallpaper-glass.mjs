// Large glass surfaces render only the wallpaper. Never sample live text,
// selection or hover backgrounds through a backdrop-filter on these panels.
// The player owns its two Blob URLs; these layers share them without reading,
// decoding to canvas, or caching the wallpaper library (animated images stay live).
export function createWallpaperGlass({win,doc}) {
  const panels=new Map(), styles=new WeakMap(); let images=[],settings={};
  // Compare our intended values, not the browser's rounded CSS serialization.
  const write=(node,key,value)=>{let last=styles.get(node);if(!last)styles.set(node,last=new Map());if(last.get(key)!==value){node.style[key]=value;last.set(key,value);}};
  function create(node,kind) {
    const host=doc.createElement('div');host.dataset.awWallpaperGlass=kind;host.setAttribute('aria-hidden','true');
    host.style.cssText='position:absolute;inset:0;z-index:-1;pointer-events:none;overflow:hidden;border-radius:inherit;contain:layout paint style';
    const layers=[0,1].map(i=>{const e=doc.createElement('div');e.style.cssText='position:absolute;opacity:0;transition:opacity .7s;pointer-events:none;background-repeat:repeat;transform:translateZ(0)';e.style.opacity=images[i]?.opacity || '0';e.style.backgroundImage=images[i]?.url ? `url("${images[i].url}")` : 'none';host.append(e);return e;});
    const tint=doc.createElement('div');tint.style.cssText='position:absolute;inset:0;pointer-events:none';host.append(tint);
    const position=win.getComputedStyle(node).position;
    const relative=!position || position==='static';
    if(relative)node.setAttribute('data-aw-glass-relative','');
    node.setAttribute('data-aw-wallpaper-panel','');node.prepend(host);
    return {node,kind,host,layers,tint,relative};
  }
  function remove(panel) {
    panel.host.remove();panel.node.removeAttribute('data-aw-wallpaper-panel');
    if(panel.relative)panel.node.removeAttribute('data-aw-glass-relative');
  }
  function paint(panel) {
    const {host,layers,tint,kind}=panel;
    const radius=kind==='sidebar' ? settings.sidebarBlur : settings.cardBlur;
    const visible=images.some(image=>image.url && image.size?.width>0 && image.size?.height>0);
    if(host.hidden===visible)host.hidden=!visible;if(!visible){for(const layer of layers){write(layer,'backgroundImage','none');write(layer,'opacity','0');}return;}
    // Overscan the image, not the panel. Continue the wallpaper tiling beyond
    // viewport edges so the filter cannot reveal an unblurred transparent rim.
    const pad=Math.ceil(radius*3),rect=host.getBoundingClientRect();
    const vw=win.innerWidth,vh=win.innerHeight;
    layers.forEach((layer,i)=>{
      const image=images[i],url=image?.url;
      write(layer,'backgroundImage',url ? `url("${url}")` : 'none');
      write(layer,'transitionDuration',image?.duration || '0ms');
      write(layer,'opacity',image?.opacity || '0');
      write(layer,'inset',-pad+'px');write(layer,'filter',radius ? `blur(${radius}px)` : 'none');
      if(!url || !image.size?.width || !image.size?.height)return;
      const scale=Math.max(vw/image.size.width,vh/image.size.height),w=image.size.width*scale,h=image.size.height*scale;
      write(layer,'backgroundSize',`${w}px ${h}px`);
      write(layer,'backgroundPosition',`${(vw-w)/2-rect.left+pad}px ${(vh-h)/2-rect.top+pad}px`);
    });
    const color=kind==='sidebar' ? 'var(--aw-sidebar-bg)' : 'rgba(var(--aw-surface),var(--aw-opacity))';
    // Fixed tint is above both fading images, just as on the global wallpaper.
    write(tint,'background',`linear-gradient(${color},${color}),linear-gradient(rgba(22,15,35,${settings.dim/100}),rgba(22,15,35,${settings.dim/100}))`);
  }
  function dispose() {for(const panel of panels.values())remove(panel);panels.clear();}
  return {
    sync(nodes,config) {
      settings=config;
      const wanted=new Map();
      if(config.enabled) {
        if(config.cardBlur>0)for(const node of doc.querySelectorAll('[data-aw-page="conversation"]'))wanted.set(node,'card');
        // Peek and pinned sidebars deliberately use the same paint path/tokens.
        for(const node of [...(nodes.sidebar??[]),...(nodes.peeks??[]).map(p=>p.content)])wanted.set(node,'sidebar');
      }
      for(const [node,panel] of panels)if(!wanted.has(node)||!panel.host.isConnected){remove(panel);panels.delete(node);}
      for(const [node,kind] of wanted)if(!panels.has(node))panels.set(node,create(node,kind));
      for(const panel of panels.values())paint(panel);
    },
    images(next) {images=next;for(const panel of panels.values())paint(panel);},
    needsRepair() {return [...panels.values()].some(p=>p.node.isConnected && !p.host.isConnected);},
    owns(record) {
      if(record.target.closest?.('[data-aw-wallpaper-glass]'))return true;
      return record.type==='childList' && [...record.addedNodes,...record.removedNodes].length>0 && [...record.addedNodes,...record.removedNodes].every(node=>node.nodeType===1 && node.hasAttribute('data-aw-wallpaper-glass'));
    },
    diagnose() {return {mode:'wallpaper-only',panels:[...panels.values()].map(p=>({kind:p.kind,visible:!p.host.hidden,filters:p.layers.map(l=>l.style.filter)})),additionalImageURLs:0,livePanelBackdrops:0};},
    dispose
  };
}
