// The opening logo splash (design _meta/design/specs/2026-12-03-dashboard-logo-loading-design.md).
// index.html paints #splash before any JavaScript loads and records when it appeared (window.__splash.shownAt) and
// when the logo image finished loading (inAt, which starts the enter animation). This module decides when it may
// leave and plays the exit. Pure rule first (tested); the DOM part does nothing when #splash is absent.

export const SPLASH_MIN_MS = 800;    // never just a flash
export const SPLASH_MAX_MS = 8000;   // never holds the app back for long
export const SPLASH_ENTER_MS = 420;  // the enter animation finishes before the exit starts
const EXIT_MS = 360;                 // the exit animation (300 ms) plus a little, then the node is removed
const POLL_MS = 100;

export type SplashState = { now: number; shownAt: number; inAt: number | null; mounted: boolean; loaders: number };

export function splashShouldExit(s: SplashState): boolean {
  if (s.now - s.shownAt >= SPLASH_MAX_MS) return true;
  if (!s.mounted || s.loaders > 0 || s.inAt == null) return false;
  return s.now - s.shownAt >= SPLASH_MIN_MS && s.now - s.inAt >= SPLASH_ENTER_MS;
}

type Marks = { shownAt?: number; inAt?: number | null };
let mounted = false;
let loaders = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let gone = false;

function marks(): Marks {
  return ((globalThis as { __splash?: Marks }).__splash) || {};
}

function check() {
  timer = null;
  if (gone || typeof document === 'undefined') return;
  const el = document.getElementById('splash');
  if (!el) { gone = true; return; }
  const m = marks();
  const state = { now: performance.now(), shownAt: m.shownAt ?? 0, inAt: m.inAt ?? null, mounted, loaders };
  if (!splashShouldExit(state)) { timer = setTimeout(check, POLL_MS); return; }
  gone = true;
  el.classList.add('out');
  setTimeout(() => el.remove(), EXIT_MS);
}

function schedule() {
  if (!gone && timer == null && typeof document !== 'undefined') timer = setTimeout(check, POLL_MS);
}

export const splash = {
  /** React has rendered for the first time. */
  mounted() { mounted = true; schedule(); },
  /** A page loader appeared / went away (counted, so a hand-over between two loaders never ends the splash early). */
  loaderOn() { loaders++; schedule(); },
  loaderOff() { loaders = Math.max(0, loaders - 1); schedule(); },
};
