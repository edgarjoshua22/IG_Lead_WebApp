// The opening logo splash: when it may leave (design 2026-12-03-dashboard-logo-loading-design.md).
import { test } from 'node:test';
import assert from 'node:assert';
import { splashShouldExit, SPLASH_MIN_MS, SPLASH_MAX_MS, SPLASH_ENTER_MS } from '../src/web/splash.ts';

const ready = { now: 1500, shownAt: 0, inAt: 100, mounted: true, loaders: 0 };

test('the timings are the approved ones', () => {
  assert.deepEqual([SPLASH_MIN_MS, SPLASH_MAX_MS, SPLASH_ENTER_MS], [800, 8000, 420]);
});

test('leaves once the app is mounted, nothing is loading, the logo has entered and 800 ms have passed', () => {
  assert.equal(splashShouldExit(ready), true);
});

test('waits until React has mounted', () => {
  assert.equal(splashShouldExit({ ...ready, mounted: false }), false);
});

test('waits while a page is still loading', () => {
  assert.equal(splashShouldExit({ ...ready, loaders: 1 }), false);
});

test('stays at least 800 ms so it never flashes', () => {
  assert.equal(splashShouldExit({ ...ready, now: 799 }), false);
  assert.equal(splashShouldExit({ ...ready, now: 800 }), true);
});

test('lets the enter animation finish first', () => {
  assert.equal(splashShouldExit({ ...ready, now: 900, inAt: 600 }), false);
  assert.equal(splashShouldExit({ ...ready, now: 1020, inAt: 600 }), true);
});

test('waits while the logo has not appeared yet', () => {
  assert.equal(splashShouldExit({ ...ready, inAt: null }), false);
});

test('leaves after 8 s whatever happens', () => {
  assert.equal(splashShouldExit({ now: 8000, shownAt: 0, inAt: null, mounted: false, loaders: 3 }), true);
  assert.equal(splashShouldExit({ now: 7999, shownAt: 0, inAt: null, mounted: false, loaders: 3 }), false);
});
