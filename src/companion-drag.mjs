// All coordinates are CSS pixels in the document viewport, just like the
// untransformed top-layer entry. Stored fractions survive resizing and zoom.
function limits(win, width, height) {
  const x = Math.min(8, Math.max(0, win.innerWidth-width)/2);
  const y = Math.min(8, Math.max(0, win.innerHeight-height)/2);
  return {x,y,dx:Math.max(0,win.innerWidth-width-2*x),dy:Math.max(0,win.innerHeight-height-2*y)};
}
export function clampEntryPoint(point, win, width, height) {
  const b=limits(win,width,height);
  return {left:Math.max(b.x,Math.min(b.x+b.dx,point.left)),top:Math.max(b.y,Math.min(b.y+b.dy,point.top))};
}
export function entryPointToFraction(point, win, width, height) {
  const b=limits(win,width,height), p=clampEntryPoint(point,win,width,height);
  return {x:b.dx ? (p.left-b.x)/b.dx : 0,y:b.dy ? (p.top-b.y)/b.dy : 0};
}
export function entryFractionToPoint(point, win, width, height) {
  const b=limits(win,width,height);
  return {left:b.x+point.x*b.dx,top:b.y+point.y*b.dy};
}

export function createCompanionDrag(button, {preview, commit, restore}) {
  const doc=button.ownerDocument, win=doc.defaultView;
  let gesture=null, frame=null, suppressClick=false;
  function paint() {
    frame=null;
    if (gesture?.moved) preview(gesture.point);
  }
  function move(event) {
    if (!gesture || event.pointerId!==gesture.id) return;
    if (event.buttons===0) {cancel();return;}
    const dx=event.clientX-gesture.x, dy=event.clientY-gesture.y;
    if (!gesture.moved && Math.hypot(dx,dy)<6) return;
    gesture.moved=true;
    gesture.point={left:gesture.left+dx,top:gesture.top+dy};
    button.setAttribute('data-aw-dragging','');
    event.preventDefault();
    if (frame===null) frame=win.requestAnimationFrame(paint);
  }
  function detach() {
    win.removeEventListener('pointermove',move,true);
    win.removeEventListener('pointerup',up,true);
    win.removeEventListener('pointercancel',pointerCancel,true);
    win.removeEventListener('keydown',key,true);
    win.removeEventListener('blur',cancel);
    win.removeEventListener('resize',cancel);
    doc.removeEventListener('visibilitychange',visibility);
    button.removeEventListener('lostpointercapture',pointerCancel);
    if (frame!==null) win.cancelAnimationFrame(frame);
    frame=null;
  }
  function finish(save) {
    if (!gesture) return;
    const last=gesture; gesture=null; detach();
    button.removeAttribute('data-aw-dragging');
    suppressClick=last.moved;
    try {if(button.hasPointerCapture?.(last.id))button.releasePointerCapture(last.id);} catch {}
    if (last.moved) {if(save)commit(last.point);else restore();}
  }
  function up(event) {if(gesture && event.pointerId===gesture.id)finish(true);}
  function cancel() {finish(false);}
  function pointerCancel(event) {if(gesture && event.pointerId===gesture.id)cancel();}
  function visibility() {if(doc.hidden)cancel();}
  function key(event) {if(event.key==='Escape' && gesture){event.preventDefault();event.stopImmediatePropagation();cancel();}}
  function down(event) {
    if (gesture || event.button!==0 || event.isPrimary===false) return;
    suppressClick=false;
    const rect=button.getBoundingClientRect();
    if (!(rect.width>0 && rect.height>0)) return;
    gesture={id:event.pointerId,x:event.clientX,y:event.clientY,left:rect.left,top:rect.top,moved:false,point:null};
    try {button.setPointerCapture?.(event.pointerId);} catch {}
    win.addEventListener('pointermove',move,{capture:true,passive:false});
    win.addEventListener('pointerup',up,true);
    win.addEventListener('pointercancel',pointerCancel,true);
    win.addEventListener('keydown',key,true);
    win.addEventListener('blur',cancel);
    win.addEventListener('resize',cancel);
    doc.addEventListener('visibilitychange',visibility);
    button.addEventListener('lostpointercapture',pointerCancel);
  }
  function click(event) {
    // A real drag ends with a browser-generated click. Suppress only that
    // gesture; the next pointer-down and keyboard activation still work.
    if(suppressClick && event.detail>0){event.preventDefault();event.stopImmediatePropagation();suppressClick=false;}
  }
  function nativeDrag(event) {event.preventDefault();}
  button.addEventListener('pointerdown',down);
  button.addEventListener('click',click,true);
  button.addEventListener('dragstart',nativeDrag);
  return {
    get point(){return gesture?.moved ? gesture.point : null;},
    get active(){return !!gesture?.moved;},
    dispose(){cancel();button.removeEventListener('pointerdown',down);button.removeEventListener('click',click,true);button.removeEventListener('dragstart',nativeDrag);}
  };
}
