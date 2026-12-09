// Theme-owned paint lives above the native app's isolated stacking context.
// Cut out transient native panels on each leaf, never on a glass ancestor
// (which would prevent its backdrop-filter from sampling the wallpaper).
export function visibleRects(box, covers) {
  let pieces = [{left:box.left,top:box.top,right:box.right,bottom:box.bottom}];
  for (const cover of covers) {
    pieces = pieces.flatMap(part => {
      const left=Math.max(part.left,cover.left),top=Math.max(part.top,cover.top);
      const right=Math.min(part.right,cover.right),bottom=Math.min(part.bottom,cover.bottom);
      if (left>=right || top>=bottom) return [part];
      return [
        {...part,bottom:top}, {...part,top:bottom},
        {left:part.left,top,right:left,bottom}, {left:right,top,right:part.right,bottom}
      ].filter(rect=>rect.left<rect.right && rect.top<rect.bottom);
    });
  }
  return pieces;
}
export function occlusionClip(box, covers, bleed=32) {
  if (!box || box.width<=0 || box.height<=0) return '';
  const paint={left:box.left-bleed,top:box.top-bleed,right:box.right+bleed,bottom:box.bottom+bleed};
  const hits=covers.filter(r=>r.left<paint.right && r.right>paint.left && r.top<paint.bottom && r.bottom>paint.top);
  if (!hits.length) return '';
  const number=value=>Math.round(value*1000)/1000;
  const path=visibleRects(paint,hits).map(r=>`M${number(r.left-box.left)} ${number(r.top-box.top)}H${number(r.right-box.left)}V${number(r.bottom-box.top)}H${number(r.left-box.left)}Z`).join(' ');
  // A zero-area path also suppresses pointer hits on fully covered controls.
  return `path("${path || 'M0 0H0V0Z'}")`;
}
