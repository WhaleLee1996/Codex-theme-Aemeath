// Windows can restore focus before Chromium has settled the visible layout.
// Bound the recovery work to a short resume burst, never a permanent poll.
export function createWindowRecovery(win, {enabled, recover, layout}) {
  let disposed = false, frame = null, generation = 0;
  const timers = new Set();
  function cancel() {
    generation++;
    if (frame !== null) win.cancelAnimationFrame(frame);
    frame = null;
    for (const timer of timers) win.clearTimeout(timer);
    timers.clear();
  }
  function request(reason) {
    cancel();
    if (disposed || win.document.hidden || !enabled()) return;
    const current = generation;
    const run = pass => {
      if (disposed || current !== generation || win.document.hidden || !enabled()) return;
      recover(reason, pass);
      // The pinned native transcript listens for resize to reconcile its
      // viewport too. Notify once, after the first two visible frames.
      if (pass === 0) win.dispatchEvent(new win.Event('resize'));
      layout();
    };
    frame = win.requestAnimationFrame(() => {
      frame = win.requestAnimationFrame(() => {
        frame = null; run(0);
        if (disposed || current !== generation || win.document.hidden || !enabled()) return;
        for (const [index, delay] of [120, 360].entries()) {
          const timer = win.setTimeout(() => {timers.delete(timer);run(index+1);}, delay);
          timers.add(timer);
        }
      });
    });
  }
  return {request, cancel, dispose() {disposed = true;cancel();}};
}
