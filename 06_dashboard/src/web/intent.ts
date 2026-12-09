// Load-on-touch (app speed 2026-12-04): `fire` runs once a finger has rested on a row for `delayMs` without moving
// more than `slopPx`. Scrolling moves sooner (and the browser cancels the pointer when it takes over), so scrolling past
// rows never fires; a quick tap lifts first and its click loads the card as before.
type Pt = { clientX: number; clientY: number };

export function pressIntent(fire: () => void, delayMs = 50, slopPx = 8) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let start: Pt | null = null;
  const stop = () => { if (timer !== null) clearTimeout(timer); timer = null; start = null; };
  return {
    onPointerDown(e: Pt) {
      stop();
      start = { clientX: e.clientX, clientY: e.clientY };
      timer = setTimeout(() => { timer = null; start = null; fire(); }, delayMs);
    },
    onPointerMove(e: Pt) {
      if (start && Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) > slopPx) stop();
    },
    onPointerUp: stop,
    onPointerCancel: stop,
  };
}
