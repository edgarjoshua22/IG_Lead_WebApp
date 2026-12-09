// Load-on-touch (app speed 2026-12-04): a card starts loading only when a finger rests on a row for 50 ms without
// moving, so scrolling past rows never fires Sheets reads.
import { test } from 'node:test';
import assert from 'node:assert';
import { pressIntent } from '../src/web/intent.ts';

test('a resting finger fires once after the delay; a move, cancel or early lift does not', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let n = 0;
  const h = pressIntent(() => { n++; }, 50);
  h.onPointerDown({ clientX: 10, clientY: 10 });
  t.mock.timers.tick(49); assert.strictEqual(n, 0);
  t.mock.timers.tick(1); assert.strictEqual(n, 1);
  h.onPointerUp(); t.mock.timers.tick(100); assert.strictEqual(n, 1);

  h.onPointerDown({ clientX: 10, clientY: 10 });
  h.onPointerMove({ clientX: 10, clientY: 19 });        // 9 px: a scroll starting
  t.mock.timers.tick(100); assert.strictEqual(n, 1);

  h.onPointerDown({ clientX: 10, clientY: 10 });
  h.onPointerMove({ clientX: 12, clientY: 14 });        // a tremble under 8 px keeps the intent
  t.mock.timers.tick(50); assert.strictEqual(n, 2);

  h.onPointerDown({ clientX: 0, clientY: 0 });
  h.onPointerCancel();                                  // the browser took over to scroll
  t.mock.timers.tick(100); assert.strictEqual(n, 2);

  h.onPointerDown({ clientX: 0, clientY: 0 });
  h.onPointerUp();                                      // a quick tap: the click loads it anyway
  t.mock.timers.tick(100); assert.strictEqual(n, 2);
});
