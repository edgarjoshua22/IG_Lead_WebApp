'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { similarity } = require('../02_match/templates/similarity.js');
const M = require('../02_match/templates/matcher.js');

const W = { template_id: 'W1', kind: 'welcome', post_id: null, active: true,
  msgs: ['Hey NAME, welcome to the kitchen club, so glad you joined!', 'Tell me what you love cooking most at the weekend?'] };
const KA = { template_id: 'KA', kind: 'killshot', post_id: 'P1', active: true,
  msgs: ['Hi NAME, that lentil soup recipe is on the way to you now', 'Would you like the full seven day meal plan as well?'] };
const KB = { template_id: 'KB', kind: 'killshot', post_id: 'P2', active: false,
  msgs: ['Hi NAME, the pumpkin bread recipe is heading to you today', 'Would you like the full seven day meal plan as well?'] };
const C = { template_id: 'C', kind: 'killshot', post_id: 'P3', active: true, msgs: ['Quick question about your garden plans this spring?'] };
const D = { template_id: 'D', kind: 'killshot', post_id: 'P4', active: true, msgs: ['Quick question about your garden plans this spring?'] };

function seq(msgs) {
  return { handle: 'h', display_name: 'Maeve', startTs: msgs[0][1], endTs: msgs[msgs.length - 1][1], day: '2026-11-01',
    msgs: msgs.map(([text, ts]) => ({ text, ts, post: null })), blocked: false, label: null };
}
const T0 = 1700000000000;

test('constants', () => { assert.strictEqual(M.FULL, 0.9); assert.strictEqual(M.PARTIAL, 0.7); });

test('welcome with a name is full', () => {
  const r = M.matchSequence(seq([['Hey Maeve, welcome to the kitchen club, so glad you joined!', T0], [W.msgs[1], T0 + 5000]]), [W, KA]);
  assert.strictEqual(r.length, 1);
  assert.strictEqual(r[0].template_id, 'W1');
  assert.strictEqual(r[0].match, 'full');
  assert.strictEqual(r[0].reason, 'full');
  assert.strictEqual(r[0].kind, 'welcome');
  assert.deepStrictEqual(r[0].alternatives, []);
});

test('trailing extra outbound is still full', () => {
  const r = M.matchSequence(seq([['Hey Maeve, welcome to the kitchen club, so glad you joined!', T0], [W.msgs[1], T0 + 5000], ['See you soon', T0 + 9000]]), [W]);
  assert.strictEqual(r[0].match, 'full');
});

test('order: reversed 5s apart is partial, same ts is full', () => {
  const m1 = 'Hey Maeve, welcome to the kitchen club, so glad you joined!';
  const rev = M.matchSequence(seq([[W.msgs[1], T0], [m1, T0 + 5000]]), [W]);
  assert.strictEqual(rev[0].match, 'partial');
  const same = M.matchSequence(seq([[W.msgs[1], T0], [m1, T0]]), [W]);
  assert.strictEqual(same[0].match, 'full');
  const same2 = M.matchSequence(seq([[m1, T0], [W.msgs[1], T0]]), [W]);
  assert.strictEqual(same2[0].match, 'full');
});

test('only msg_1 present is partial with perMsg[1] === 0', () => {
  const s = seq([['Hey Maeve, welcome to the kitchen club, so glad you joined!', T0]]);
  const c = M.classify(s, W);
  assert.strictEqual(c.match, 'partial');
  assert.strictEqual(c.perMsg[1], 0);
  assert.deepStrictEqual(c.used, [0]);
  assert.ok(c.score > 0 && c.score < 0.6);
});

test('middle score is partial', () => {
  const edited = 'Hey Maeve, welcome to the kitchen club, so glad you are here';
  const sc = similarity(W.msgs[0], edited);
  assert.ok(sc >= 0.7 && sc < 0.9, 'fixture score ' + sc);
  const c = M.classify(seq([[edited, T0], [W.msgs[1], T0 + 1000]]), W);
  assert.strictEqual(c.match, 'partial');
  assert.ok(c.perMsg[0] >= 0.7 && c.perMsg[0] < 0.9);
});

test('unrelated text gives []', () => {
  assert.deepStrictEqual(M.matchSequence(seq([['Totally different words about football tonight', T0]]), [W, KA, KB]), []);
});

test('shared msg_2: full A only, B partial not returned', () => {
  const r = M.matchSequence(seq([['Hi Maeve, that lentil soup recipe is on the way to you now', T0], [KA.msgs[1], T0 + 3000]]), [KA, KB]);
  assert.strictEqual(r.length, 1);
  assert.strictEqual(r[0].template_id, 'KA');
  assert.strictEqual(r[0].match, 'full');
  assert.strictEqual(r[0].post_id, 'P1');
});

test('identical-text templates are ambiguous', () => {
  const r = M.matchSequence(seq([[C.msgs[0], T0]]), [D, C]);
  assert.strictEqual(r.length, 1);
  assert.strictEqual(r[0].match, 'partial');
  assert.strictEqual(r[0].reason, 'ambiguous');
  assert.strictEqual(r[0].template_id, 'C');
  assert.deepStrictEqual(r[0].alternatives, ['D']);
});

test('welcome and killshot in one burst give two fulls', () => {
  const r = M.matchSequence(seq([
    ['Hey Maeve, welcome to the kitchen club, so glad you joined!', T0], [W.msgs[1], T0 + 1000],
    ['Hi Maeve, that lentil soup recipe is on the way to you now', T0 + 2000], [KA.msgs[1], T0 + 3000]]), [KA, W, KB]);
  assert.deepStrictEqual(r.map(x => x.template_id).sort(), ['KA', 'W1']);
  r.forEach(x => { assert.strictEqual(x.match, 'full'); assert.strictEqual(x.reason, 'full'); assert.deepStrictEqual(x.alternatives, []); });
});

test('inactive template still matches', () => {
  const r = M.matchSequence(seq([['Hi Maeve, the pumpkin bread recipe is heading to you today', T0], [KB.msgs[1], T0 + 1000]]), [KB]);
  assert.strictEqual(r[0].match, 'full');
  assert.strictEqual(r[0].template_id, 'KB');
});

test('more than 8 members does not throw', () => {
  const m = []; for (let i = 0; i < 12; i++) m.push(['filler number ' + i, T0 + i]);
  assert.deepStrictEqual(M.matchSequence(seq(m), [W]), []);
});
