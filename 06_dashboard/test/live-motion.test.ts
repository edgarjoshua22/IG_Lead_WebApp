// Live feel on the PC (spec 2026-12-10 §8): which rows came and went between two loads, and the eased count.
import { test } from 'node:test';
import assert from 'node:assert';
import { listDiff, countFrames } from '../src/web/live.ts';

const k = (x: { h: string }) => x.h;
const a = { h: 'a' }, b = { h: 'b' }, c = { h: 'c' };

test('listDiff: who came and who left, by key', () => {
  const d = listDiff([a, b], [b, c], k);
  assert.deepStrictEqual([...d.added], ['c']);
  assert.deepStrictEqual(d.removed, [a]);
});

test('listDiff: the same list (new objects, same keys) changes nothing', () => {
  const d = listDiff([a, b], [{ h: 'a' }, { h: 'b' }], k);
  assert.strictEqual(d.added.size, 0);
  assert.deepStrictEqual(d.removed, []);
});

test('listDiff: from empty, everyone is new', () => {
  assert.deepStrictEqual([...listDiff([], [a], k).added], ['a']);
});

test('countFrames: starts at the old value, ends exactly at the new one, eases out', () => {
  const f = countFrames(3, 8, 600);
  assert.strictEqual(f(0), 3);
  assert.strictEqual(f(600), 8);
  assert.strictEqual(f(9999), 8);
  const mid = f(300);
  assert.ok(mid > 5.5 && mid < 8, `ease-out: past half way at half time, got ${mid}`);
  assert.strictEqual(countFrames(8, 3, 600)(600), 3);
});
