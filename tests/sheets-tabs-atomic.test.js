const { test } = require('node:test');
const assert = require('node:assert');
const tabs = require('../03_sheet/sheets/tabs');
const T = require('../03_sheet/sheets/tickets');
const S = require('../03_sheet/sheets/schema');
const { createFakeSheet } = require('./helpers/fake-sheet');

const mk = (extra = {}, opts) => createFakeSheet({
  Sends: [S.NEW_TABS.Sends],
  DailyCounts: [S.NEW_TABS.DailyCounts],
  PriorityList: [S.NEW_TABS.PriorityList],
  SystemLog: [S.NEW_TABS.SystemLog],
  ...extra,
}, opts);

test('a row added between the read and the write is not overwritten (appendCells resolves the row server-side)', async () => {
  const f = mk();
  let injected = false;
  f.hooks.afterRead = () => {
    if (!injected) { injected = true; f.rows('Sends').push(['other', '', 'zzz']); }
  };
  const r = await tabs.appendRows(f.client, 'Sends', [{ handle: 'a', send_id: 's1' }]);
  const rows = f.rows('Sends');
  assert.strictEqual(rows.length, 3);
  assert.deepStrictEqual(rows[1].slice(0, 3), ['other', '', 'zzz']);
  assert.deepStrictEqual(rows[2].slice(0, 3), ['s1', '', 'a']);
  assert.ok((await tabs.verifyRows(f.client, r.rows)).ok);
});

test('appending past the grid works (SystemLog outgrowing its default grid)', async () => {
  const f = mk({}, { gridRows: 2 });
  for (let i = 0; i < 3; i++) await tabs.log(f.client, 'job', 'ok', `run ${i}`, { now: new Date('2026-11-27T10:00:00Z') });
  assert.strictEqual(f.rows('SystemLog').length, 4);
  assert.strictEqual(f.rows('SystemLog')[3][3], 'run 2');
  // The fake rejects a values write past the grid, which is what the old code would have done.
  await assert.rejects(f.client.batchUpdateValues([{ range: 'SystemLog!A9', values: [['x']] }], 'RAW'), /beyond grid/);
});

test('replaceAll growing past the grid, in one batchUpdate, with updated_at as a date serial', async () => {
  const f = mk({ PriorityList: [S.NEW_TABS.PriorityList, [1, 'a', 'talks', 'w', 't'], [2, 'b', 'talks', 'w', 't']] }, { gridRows: 3, frozenRows: 1 });
  const objs = Array.from({ length: 5 }, (_, i) => ({ rank: i + 1, handle: `h${i}`, cat: 'talks', why: '=SUM(1)', updated_at: '2026-11-27 10:00:00' }));
  const r = await tabs.replaceAll(f.client, 'PriorityList', objs);
  assert.strictEqual(f.calls.filter((c) => c.op === 'batchUpdate').length, 1);
  const rows = f.rows('PriorityList');
  assert.strictEqual(rows.length, 6);
  assert.deepStrictEqual(rows.slice(1).map((x) => x[1]), ['h0', 'h1', 'h2', 'h3', 'h4']);
  assert.strictEqual(rows[1][3], '=SUM(1)', 'text stays literal');
  assert.strictEqual(rows[1][4], T.serial('2026-11-27 10:00:00'));
  assert.ok((await tabs.verifyRows(f.client, r.rows)).ok);
});

test('verifyRows finds rows by content and reports a row that changed', async () => {
  const f = mk();
  const r = await tabs.appendRows(f.client, 'Sends', [{ handle: 'a', sent_at: '2026-11-27 09:00:00' }, { handle: 'b' }]);
  assert.ok((await tabs.verifyRows(f.client, r.rows)).ok);
  f.setCell('Sends', 3, 3, 'changed');
  const v = await tabs.verifyRows(f.client, r.rows);
  assert.strictEqual(v.ok, false);
  assert.match(v.mismatches[0].expected, /handle=b/);
});

test('a structural append that throws is tagged structuralUnknown', async () => {
  const f = mk();
  f.hooks.beforeStructural = () => { throw new Error('HTTP 503'); };
  await assert.rejects(tabs.appendRows(f.client, 'Sends', [{ handle: 'a' }]), (e) => e.structuralUnknown === true);
});

test('upsert update is one atomic batchUpdate', async () => {
  const f = mk();
  const base = { date: '2026-11-27', source: 'api', welcome_dms: 1, killshots: 0, call_bookings: 0 };
  await tabs.upsert(f.client, 'DailyCounts', ['date', 'source'], base);
  const before = f.calls.length;
  const r = await tabs.upsert(f.client, 'DailyCounts', ['date', 'source'], { ...base, welcome_dms: 9, computed_at: '2026-11-27 11:00:00' });
  assert.strictEqual(r.action, 'update');
  assert.strictEqual(f.calls.slice(before).filter((c) => c.op === 'batchUpdate').length, 1);
  assert.strictEqual(f.calls.slice(before).filter((c) => c.op === 'batchUpdateValues').length, 0);
  assert.strictEqual(f.rows('DailyCounts').length, 2);
  assert.ok((await tabs.verifyRows(f.client, r.rows)).ok);
});

test('a tab whose header lacks an expected column is refused before any write', async () => {
  const f = mk({ PriorityList: [['rank', 'handle', 'cat', 'why']] });
  await assert.rejects(tabs.replaceAll(f.client, 'PriorityList', [{ rank: 1 }]), /missing updated_at/);
  assert.strictEqual(f.calls.filter((c) => c.op === 'batchUpdate').length, 0);
});

test('replaceAll repeatedly with a frozen header row: every run succeeds and the grid never shrinks', async () => {
  const hdr = S.NEW_TABS.PriorityList;
  // Grid exactly equals header + data: the case where deleting rows 2..n is refused by Sheets.
  const f = createFakeSheet({ PriorityList: [hdr, ...Array.from({ length: 30 }, (_, i) => [i + 1, `old${i}`, 'talks', 'w', 't'])] }, { gridRows: 31, frozenRows: 1 });
  for (let run = 0; run < 40; run++) {
    const objs = Array.from({ length: 30 }, (_, i) => ({ rank: i + 1, handle: `r${run}_${i}`, cat: 'talks', why: 'w', updated_at: '2026-11-27 10:00:00' }));
    const r = await tabs.replaceAll(f.client, 'PriorityList', objs);
    assert.strictEqual(f.rows('PriorityList').length, 31, `run ${run}`);
    assert.strictEqual(f.rows('PriorityList')[30][1], `r${run}_29`);
    assert.ok(f.tabs.PriorityList.gridRows >= 31, `grid shrank on run ${run}`);
    assert.ok((await tabs.verifyRows(f.client, r.rows)).ok);
  }
  assert.strictEqual(f.tabs.PriorityList.gridRows, 31);
  assert.strictEqual(f.calls.some((c) => c.op === 'batchUpdate' && c.requests.some((q) => q.deleteDimension)), false, 'never deletes rows');
});

test('replaceAll with a shorter list clears the surplus rows; an empty list just clears', async () => {
  const f = mk({ PriorityList: [S.NEW_TABS.PriorityList, [1, 'a', 'talks', 'w', 't'], [2, 'b', 'talks', 'w', 't'], [3, 'c', 'talks', 'w', 't']] }, { gridRows: 4, frozenRows: 1 });
  await tabs.replaceAll(f.client, 'PriorityList', [{ rank: 1, handle: 'z', cat: 'booked', why: 'w' }]);
  assert.strictEqual((await f.client.get('PriorityList!A1:E')).values.length, 2);
  await tabs.replaceAll(f.client, 'PriorityList', []);
  assert.strictEqual((await f.client.get('PriorityList!A1:E')).values.length, 1);
  assert.strictEqual(f.tabs.PriorityList.gridRows, 4);
});

test('the fake refuses to delete every non-frozen row (models the real Sheets rule)', async () => {
  const f = createFakeSheet({ PriorityList: [S.NEW_TABS.PriorityList, [1, 'a', 'talks', 'w', 't']] }, { gridRows: 2, frozenRows: 1 });
  await assert.rejects(f.client.batchUpdate([{ deleteDimension: { range: { sheetId: f.sheetId('PriorityList'), dimension: 'ROWS', startIndex: 1, endIndex: 2 } } }]), /non-frozen/);
});

test('structural failure tagging: network and 5xx are unknown; a 4xx is definitely not applied', async () => {
  for (const [err, unknown] of [[new Error('network down'), true], [Object.assign(new Error('HTTP 503'), { status: 503 }), true], [Object.assign(new Error('HTTP 400'), { status: 400 }), false]]) {
    const f = mk();
    f.hooks.beforeStructural = () => { throw err; };
    await assert.rejects(tabs.appendRows(f.client, 'Sends', [{ handle: 'a' }]), (e) => (e.structuralUnknown === true) === unknown);
  }
});
