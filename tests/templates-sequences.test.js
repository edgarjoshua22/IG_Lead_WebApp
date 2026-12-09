'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Q = require('../02_match/templates/sequences.js');
const { writeTranscript } = require('./helpers/transcripts.js');

const S = 'Coach';
const BLOCK = "This account can't receive your message because they don't allow new message requests from everyone";
const out = (ts, text = 'hello there', post = '') => ({ handle: 'ann_x', display_name: 'Ann', sender: S, text, ts, post });
const inb = (ts, text = 'hi back', sender = 'Ann') => ({ handle: 'ann_x', display_name: 'Ann', sender, text, ts, post: '' });
const build = (msgs) => Q.buildSequences('ann_x', msgs);

test('gap: exactly 10:00 joins, 10:01 splits', () => {
  assert.strictEqual(build([out('2026-11-20T10:00:00Z', 'a'), out('2026-11-20T10:10:00Z', 'b')]).length, 1);
  assert.strictEqual(build([out('2026-11-20T10:00:00Z', 'a'), out('2026-11-20T10:11:00Z', 'b')]).length, 2);
});

test('inbound splits, lowercase coach counts as inbound', () => {
  assert.strictEqual(build([out('2026-11-20T10:00:00Z', 'a'), inb('2026-11-20T10:01:00Z'), out('2026-11-20T10:02:00Z', 'b')]).length, 2);
  const r = build([out('2026-11-20T10:00:00Z', 'a'), inb('2026-11-20T10:01:00Z', 'x', 'coach'), out('2026-11-20T10:02:00Z', 'b')]);
  assert.strictEqual(r.length, 2);
});

test('inbound emoji still closes a sequence', () => {
  const r = build([out('2026-11-20T10:00:00Z', 'a'), inb('2026-11-20T10:01:00Z', '\u{1F60A}'), out('2026-11-20T10:02:00Z', 'b')]);
  assert.strictEqual(r.length, 2);
});

test('noise: placeholder and emoji-only outbound neither join nor split', () => {
  const r = build([
    out('2026-11-20T10:00:00Z', 'a'),
    out('2026-11-20T10:02:00Z', '[liked a message]'),
    out('2026-11-20T10:04:00Z', '❤️'),
    out('2026-11-20T10:06:00Z', 'b'),
  ]);
  assert.strictEqual(r.length, 1);
  assert.strictEqual(r[0].msgs.length, 2);
  // noise does not extend the window: last member 10:00, next member 10:11 splits even with noise at 10:09
  const r2 = build([out('2026-11-20T10:00:00Z', 'a'), out('2026-11-20T10:09:00Z', '[liked a message]'), out('2026-11-20T10:11:00Z', 'b')]);
  assert.strictEqual(r2.length, 2);
});

test('blocked notice marks sequence blocked and is not a member', () => {
  const r = build([out('2026-11-20T10:00:00Z', 'a'), out('2026-11-20T10:01:00Z', BLOCK)]);
  assert.strictEqual(r.length, 1);
  assert.strictEqual(r[0].blocked, true);
  assert.strictEqual(r[0].msgs.length, 1);
  assert.strictEqual(build([out('2026-11-20T10:00:00Z', 'a'), out('2026-11-20T10:10:00Z', BLOCK)])[0].blocked, true);
  assert.strictEqual(build([out('2026-11-20T10:00:00Z', 'a'), out('2026-11-20T10:10:01Z', BLOCK)])[0].blocked, false);
});

test('blocked notice with no open sequence is ignored', () => {
  assert.strictEqual(build([out('2026-11-20T10:00:00Z', BLOCK)]).length, 0);
  const r = build([out('2026-11-20T10:00:00Z', 'a'), inb('2026-11-20T10:01:00Z'), out('2026-11-20T10:02:00Z', BLOCK)]);
  assert.strictEqual(r.length, 1);
  assert.strictEqual(r[0].blocked, false);
});

test('label is first member post; fields shaped', () => {
  const r = build([out('2026-11-20T10:00:00Z', 'a', 'Soup post'), out('2026-11-20T10:01:00Z', 'b', 'Other')]);
  assert.strictEqual(r[0].label, 'Soup post');
  assert.strictEqual(r[0].handle, 'ann_x');
  assert.strictEqual(r[0].display_name, 'Ann');
  assert.strictEqual(r[0].startTs, Date.parse('2026-11-20T10:00:00Z'));
  assert.strictEqual(r[0].endTs, Date.parse('2026-11-20T10:01:00Z'));
  assert.deepStrictEqual(r[0].msgs[0], { text: 'a', ts: Date.parse('2026-11-20T10:00:00Z'), post: 'Soup post' });
});

test('day is Dublin day of the start; midnight crossing stays one sequence', () => {
  const r = build([out('2026-11-27T23:58:00Z', 'a'), out('2026-11-28T00:03:00Z', 'b')]);
  assert.strictEqual(r.length, 1);
  assert.strictEqual(r[0].day, '2026-11-27');
});

test('DST days', () => {
  const day = (ts) => build([out(ts)])[0].day;
  assert.strictEqual(day('2026-03-28T23:30:00Z'), '2026-03-28');
  assert.strictEqual(day('2026-03-29T00:30:00Z'), '2026-03-29');
  assert.strictEqual(day('2026-10-24T23:30:00Z'), '2026-10-25');
});

test('order and duplicates', () => {
  const same = build([out('2026-11-20T10:00:00Z', 'first'), out('2026-11-20T10:00:00Z', 'second')]);
  assert.deepStrictEqual(same[0].msgs.map((m) => m.text), ['first', 'second']);
  const dup = build([out('2026-11-20T10:00:00Z', 'same'), out('2026-11-20T10:00:00Z', 'same')]);
  assert.strictEqual(dup[0].msgs.length, 1);
  const ooo = build([out('2026-11-20T10:05:00Z', 'late'), out('2026-11-20T10:00:00Z', 'early')]);
  assert.deepStrictEqual(ooo[0].msgs.map((m) => m.text), ['early', 'late']);
});

test('isPlaceholder / isBlockedNotice', () => {
  assert.ok(Q.isPlaceholder('[liked a message]'));
  assert.ok(Q.isPlaceholder('  [liked a message]  '));
  assert.ok(!Q.isPlaceholder('[Free Guide Inside]'));
  assert.ok(!Q.isPlaceholder('[Link]'));
  assert.ok(!Q.isPlaceholder('[PHOTO 1]'));
  assert.ok(!Q.isPlaceholder('hello [x] there'));
  assert.ok(Q.isBlockedNotice('This account can’t receive your message'));
  assert.ok(!Q.isBlockedNotice("I can't wait to start"));
  assert.ok(Q.isBlockedNotice(BLOCK));
  assert.ok(!Q.isBlockedNotice('hello there'));
});

test('loadSequences: reads folders, filters by day, keeps midnight-crossing, tolerates empty folder', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'seq-'));
  try {
    writeTranscript(root, 'ann_x', [
      out('2026-11-27T10:00:00Z', 'old'),
      inb('2026-11-27T10:30:00Z'),
      out('2026-11-28T23:58:00Z', 'new1', 'P1'),
      out('2026-11-29T00:03:00Z', 'new2'),
    ], { display_name: 'Ann Example' });
    writeTranscript(root, '@Bea_y', [out('2026-11-28T09:00:00Z', 'hi')], { display_name: 'Bea' });
    fs.mkdirSync(path.join(root, 'empty_one'));
    const r = Q.loadSequences({ root, days: new Set(['2026-11-28']) });
    assert.strictEqual(r.length, 2);
    const ann = r.find((s) => s.handle === 'ann_x');
    assert.strictEqual(ann.msgs.length, 2);
    assert.strictEqual(ann.display_name, 'Ann Example');
    assert.strictEqual(ann.label, 'P1');
    assert.ok(r.find((s) => s.handle === 'bea_y'));
    assert.strictEqual(Q.loadSequences({ root, days: new Set(['2026-11-27']) }).length, 1);
    assert.deepStrictEqual(Q.loadSequences({ root: path.join(root, 'nope'), days: new Set(['2026-11-28']) }), []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
