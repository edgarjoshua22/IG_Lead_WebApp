import { test } from 'node:test';
import assert from 'node:assert';
import { trend, bars } from '../src/web/charts.ts';

test('trend: up / same / down against last week to the same day; no last-week days = no mark', () => {
  assert.strictEqual(trend(17, 12, 3), 'up');
  assert.strictEqual(trend(6, 6, 3), 'same');
  assert.strictEqual(trend(2, 5, 3), 'down');
  assert.strictEqual(trend(4, 0, 0), null);
});

test('bars: scale to the tallest value, a null day has no bar, a 0 day gets no height, widths fill the plot', () => {
  const b = bars([4, null, 0, 8], 320, 120, 4);
  assert.strictEqual(b.length, 4);
  assert.deepStrictEqual(b.map((x) => x.h), [56, 0, 0, 112]);
  assert.strictEqual(b[1].counted, false);
  assert.strictEqual(b[2].counted, true);
  assert.strictEqual(Math.round(b[3].x + b[3].w), 320);
  assert.deepStrictEqual(bars([null, null], 100, 120, 4).map((x) => x.h), [0, 0]); // nothing counted: no divide by zero
});
