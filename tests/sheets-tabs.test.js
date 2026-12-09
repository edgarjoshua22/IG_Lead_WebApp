const { test } = require('node:test');
const assert = require('node:assert');
const tabs = require('../03_sheet/sheets/tabs');
const { validateBatch } = require('../03_sheet/sheets/batch-schema');
const S = require('../03_sheet/sheets/schema');
const T = require('../03_sheet/sheets/tickets');
const { createFakeSheet } = require('./helpers/fake-sheet');

const mk = (extra = {}, opts) => createFakeSheet({
  Sends: [S.NEW_TABS.Sends],
  DailyCounts: [S.NEW_TABS.DailyCounts],
  PriorityList: [S.NEW_TABS.PriorityList],
  SystemLog: [S.NEW_TABS.SystemLog],
  Exclude: [['handle', 'reason', 'added_on']],
  Config: [['SETTING', 'VALUE', 'NOTES'], ['recompute_requested', false, 'x'], ['alerts_enabled', false, 'y']],
  ...extra,
}, opts);

test('appendRows maps by header name and refuses unknown keys', async () => {
  const f = mk();
  await tabs.appendRows(f.client, 'Sends', [{ handle: 'a', send_id: 's1' }]);
  assert.deepStrictEqual(f.rows('Sends')[1].slice(0, 3), ['s1', '', 'a']);
  await assert.rejects(tabs.appendRows(f.client, 'Sends', [{ handle: 'a', bogus: 1 }]), /unknown column.*bogus/);
  assert.strictEqual(f.rows('Sends').length, 2);
});

test('upsert twice with the same date+source leaves one row with updated values', async () => {
  const f = mk({}, { parseDates: true });
  const base = { date: '2026-11-27', source: 'api', welcome_dms: 1, killshots: 0, call_bookings: 0, computed_at: '2026-11-27 10:00:00' };
  const a = await tabs.upsert(f.client, 'DailyCounts', ['date', 'source'], base);
  assert.strictEqual(a.action, 'insert');
  const b = await tabs.upsert(f.client, 'DailyCounts', ['date', 'source'], { ...base, welcome_dms: 7 });
  assert.strictEqual(b.action, 'update');
  assert.strictEqual(f.rows('DailyCounts').length, 2);
  assert.strictEqual(f.rows('DailyCounts')[1][1], 7);
  await tabs.upsert(f.client, 'DailyCounts', ['date', 'source'], { ...base, source: 'manual' });
  assert.strictEqual(f.rows('DailyCounts').length, 3);
});

test('replaceAll leaves exactly the new rows', async () => {
  const f = mk({ PriorityList: [S.NEW_TABS.PriorityList, [1, 'a', 'talks', 'w', 't'], [2, 'b', 'booked', 'w', 't'], [3, 'c', 'talks', 'w', 't']] });
  await tabs.replaceAll(f.client, 'PriorityList', [{ rank: 1, handle: 'z', cat: 'booked', why: '=1+1' }]);
  const vals = (await f.client.get('PriorityList!A1:E')).values;
  assert.strictEqual(vals.length, 2);
  assert.deepStrictEqual(vals[1], [1, 'z', 'booked', '=1+1']);
  assert.strictEqual(f.calls.filter((c) => c.op === 'batchUpdate').length, 1);
});

test('addExclusion is idempotent across @X / x and validates the reason', async () => {
  const f = mk();
  const now = new Date('2026-11-27T10:00:00Z');
  const a = await tabs.addExclusion(f.client, '@Clara_X', 'manual', { now });
  assert.strictEqual(a.skipped, false);
  const b = await tabs.addExclusion(f.client, 'clara_x', 'manual', { now });
  assert.strictEqual(b.skipped, true);
  assert.strictEqual(f.rows('Exclude').length, 2);
  assert.deepStrictEqual(f.rows('Exclude')[1].slice(0, 2), ['clara_x', 'manual']);
  assert.strictEqual(f.rows('Exclude')[1][2], T.serial('2026-11-27'), 'added_on is a Dublin date serial');
  await assert.rejects(tabs.addExclusion(f.client, 'q', 'because'), /not allowed/);
});

test('log appends a SystemLog row with a Dublin stamp', async () => {
  const f = mk();
  await tabs.log(f.client, 'apply', 'ok', 'b1 2 ops', { now: new Date('2026-10-24T23:30:00Z') });
  assert.deepStrictEqual(f.rows('SystemLog')[1], [T.serial('2026-10-25 00:30:00'), 'apply', 'ok', 'b1 2 ops']);
  await assert.rejects(tabs.log(f.client, 'j', 'weird', 'd'), /status/);
});

test('setConfig updates by key; a missing key throws', async () => {
  const f = mk();
  await tabs.setConfig(f.client, 'recompute_requested', true);
  assert.strictEqual(f.rows('Config')[1][1], true);
  assert.strictEqual(f.rows('Config')[2][1], false);
  await assert.rejects(tabs.setConfig(f.client, 'nope', true), /not found/);
});

test('validateBatch flags unknown op, missing handle and bad cat', () => {
  const errs = validateBatch({
    batch_id: 'b',
    ops: [
      { op: 'frobnicate' },
      { op: 'note', text: 'hi' },
      { op: 'priority_list', rows: [{ rank: 1, handle: 'a', cat: 'hot', why: 'w' }] },
    ],
  });
  assert.ok(errs.some((e) => /ops\[0\].*unknown op/.test(e)));
  assert.ok(errs.some((e) => /ops\[1\].*missing handle/.test(e)));
  assert.ok(errs.some((e) => /ops\[2\].*cat "hot"/.test(e)));
  assert.deepStrictEqual(validateBatch({ batch_id: 'b', ops: [{ op: 'note', handle: 'a', text: 't' }] }), []);
  assert.ok(validateBatch({ ops: [] }).length >= 2);
});
