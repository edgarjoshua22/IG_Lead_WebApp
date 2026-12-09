const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('../03_sheet/sheets/apply');
const S = require('../03_sheet/sheets/schema');
const { createFakeSheet } = require('./helpers/fake-sheet');

function row(fields) {
  const r = new Array(45).fill('');
  for (const [k, v] of Object.entries(fields)) r[S.COL[k] - 1] = v;
  return r;
}
function mk(opts, rows = [row({ handle: 'clara', stage: '3-Replied', next_action: 'old' }), row({ handle: 'bea', stage: '0-New' })], skip = []) {
  const init = {
    Tickets: [S.TICKET_COLUMNS.slice(), ...rows],
    Exclude: [['handle', 'reason', 'added_on']],
    Config: [['SETTING', 'VALUE', 'NOTES'], ['recompute_requested', false, 'x']],
    SystemLog: [S.NEW_TABS.SystemLog],
    PriorityList: [S.NEW_TABS.PriorityList],
    DailyCounts: [S.NEW_TABS.DailyCounts],
    Sends: [S.NEW_TABS.Sends],
    Outbox: [S.NEW_TABS.Outbox],
  };
  for (const s of skip) delete init[s];
  return createFakeSheet(init, opts);
}
function batchFile(batch) {
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'apply-')), 'b.json');
  fs.writeFileSync(p, JSON.stringify(batch));
  return p;
}
async function go(fake, batch, extra = []) {
  const out = [];
  const err = [];
  const p = batchFile(batch);
  const before = fs.readFileSync(p, 'utf8');
  const code = await run([p, ...extra], { client: fake.client, out: (s) => out.push(s), err: (s) => err.push(s), now: () => new Date('2026-11-27T10:00:00Z') });
  assert.strictEqual(fs.readFileSync(p, 'utf8'), before, 'batch file never edited');
  return { code, out, err };
}
const inserts = (f) => f.calls.filter((c) => c.op === 'batchUpdate' && c.requests[0].insertDimension).length;
const writes = (f) => f.calls.filter((c) => c.op === 'batchUpdateValues' || c.op === 'batchUpdate');
const sample = {
  batch_id: 'b1',
  ops: [
    { op: 'update', handle: '@Clara', fields: { stage: '4-Prequalifying' }, expect: { stage: '3-Replied' } },
    { op: 'note', handle: 'bea', text: '+353 hello' },
    { op: 'insert', ticket: { handle: 'New_One', stage: '0-New', source: 'comment' } },
    { op: 'exclude', handle: '@Zed', reason: 'manual' },
    { op: 'priority_list', rows: [{ rank: 1, handle: 'clara', cat: 'talks', why: 'w' }] },
    { op: 'daily_counts', date: '2026-11-27', welcome_dms: 3, killshots: 1, call_bookings: 0, source: 'api' },
    { op: 'sends', rows: [{ send_id: 's_a1', sent_at: '2026-11-27 09:00:00', handle: 'bea', template_id: 't_w', kind: 'welcome', match: 'full', source: 'nightly' }] },
  ],
};

test('dry-run: no writes, output lines match', async () => {
  const f = mk();
  const { code, out } = await go(f, sample);
  assert.strictEqual(code, 0);
  assert.strictEqual(writes(f).length, 0);
  assert.ok(out.includes('UPDATE clara stage: "3-Replied" → "4-Prequalifying"'));
  assert.ok(out.includes('NOTE bea +"+353 hello"'));
  assert.ok(out.includes('INSERT new_one'));
  assert.ok(out.includes('EXCLUDE zed manual'));
  assert.ok(out.includes('PRIORITY 1 rows'));
  assert.ok(out.includes('COUNTS 2026-11-27 api'));
  assert.ok(out.includes('SENDS 1'));
  assert.strictEqual(f.rows('Tickets').length, 3);
});

test('--sheet live without --apply writes nothing', async () => {
  const f = mk();
  const { code } = await go(f, sample, ['--sheet', 'live']);
  assert.strictEqual(code, 0);
  assert.strictEqual(writes(f).length, 0);
});

test('--apply: ops applied, verified, one ok SystemLog row, then recompute_requested=TRUE', async () => {
  const f = mk({ parseDates: true });
  const { code, err } = await go(f, sample, ['--apply']);
  assert.strictEqual(code, 0, err.join('\n'));
  const t = f.rows('Tickets');
  assert.strictEqual(t[1][0], 'new_one', 'insert lands at the top');
  assert.strictEqual(t[2][S.COL.stage - 1], '4-Prequalifying');
  assert.strictEqual(t[3][S.COL.notes - 1], '+353 hello');
  assert.deepStrictEqual(f.rows('Exclude')[1].slice(0, 2), ['zed', 'manual']);
  assert.strictEqual(f.rows('PriorityList')[1][1], 'clara');
  assert.strictEqual(f.rows('DailyCounts')[1][1], 3);
  assert.strictEqual(f.rows('Sends')[1][2], 'bea');
  const log = f.rows('SystemLog');
  assert.strictEqual(log.length, 2);
  assert.deepStrictEqual(log[1].slice(1), ['apply', 'ok', 'b1 7 ops']);
  assert.strictEqual(f.rows('Config')[1][1], true);
  const w = f.calls.filter((c) => c.op === 'batchUpdate' || c.op === 'batchUpdateValues');
  const last = w[w.length - 1];
  const prev = w[w.length - 2];
  assert.strictEqual(last.op, 'batchUpdateValues');
  assert.strictEqual(last.data[0].range.split('!')[0], 'Config');
  assert.strictEqual(prev.requests[0].appendCells.sheetId, f.sheetId('SystemLog'));
});

test('conflict: exit 3, SystemLog error row, no later op applied', async () => {
  const f = mk();
  const b = {
    batch_id: 'c1',
    ops: [
      { op: 'update', handle: 'clara', fields: { stage: '4-Prequalifying' }, expect: { stage: '0-New' } },
      { op: 'exclude', handle: 'zed', reason: 'manual' },
    ],
  };
  const { code, err } = await go(f, b, ['--apply']);
  assert.strictEqual(code, 3);
  assert.strictEqual(f.rows('Exclude').length, 1);
  assert.strictEqual(f.rows('Tickets')[1][S.COL.stage - 1], '3-Replied');
  const log = f.rows('SystemLog');
  assert.strictEqual(log[1][2], 'error');
  assert.match(log[1][3], /c1/);
  assert.match(err.join('\n'), /Not landed \(2\)/);
});

test('conflict that appears between planning and writing still exits 3 and writes nothing', async () => {
  const f = mk();
  let once = false;
  f.hooks.afterRead = () => { if (!once && f.calls.some((c) => c.op === 'get' && c.range === 'Tickets!A:A')) { once = true; f.setCell('Tickets', 2, S.COL.stage, '9-Nurture'); } };
  const b = { batch_id: 'c2', ops: [{ op: 'update', handle: 'clara', fields: { stage: '4-Prequalifying' }, expect: { stage: '3-Replied' } }] };
  const { code } = await go(f, b, ['--apply']);
  assert.strictEqual(code, 3);
  assert.strictEqual(f.rows('Tickets')[1][S.COL.stage - 1], '9-Nurture');
});

test('later-op failure: landed, unknown and not-landed ops are reported separately', async () => {
  const f = mk();
  const b = {
    batch_id: 'p1',
    ops: [
      { op: 'note', handle: 'bea', text: 'n1' },
      { op: 'exclude', handle: 'zed', reason: 'manual' },
      { op: 'sends', rows: [{ send_id: 's_p1', sent_at: '2026-11-27 09:00:00', handle: 'bea', template_id: 't_w', kind: 'welcome', match: 'full', source: 'nightly' }] },
      { op: 'daily_counts', date: '2026-11-27', welcome_dms: 1, killshots: 0, call_bookings: 0, source: 'api' },
    ],
  };
  f.hooks.beforeStructural = (reqs) => { if (reqs[0].appendCells && reqs[0].appendCells.sheetId === f.sheetId('Sends')) throw new Error('HTTP 503'); };
  const { code, err } = await go(f, b, ['--apply']);
  assert.strictEqual(code, 3);
  const text = err.join('\n');
  assert.match(text, /Landed \(2\):\n {2}op 0 note bea\n {2}op 1 exclude zed/);
  assert.match(text, /Partial or unknown outcome \(1\):\n {2}op 2 sends: .*outcome unknown/);
  assert.match(text, /Not landed \(1\):\n {2}op 3 daily_counts/);
  assert.strictEqual(f.rows('SystemLog')[1][2], 'error');
});

test('insert is not repeated on retry (503 after the insert applied)', async () => {
  const f = mk();
  let thrown = false;
  f.hooks.afterStructural = () => { if (!thrown) { thrown = true; throw new Error('Sheets API POST failed: HTTP 503'); } };
  const b = {
    batch_id: 'i1',
    ops: [
      { op: 'insert', ticket: { handle: 'fresh', stage: '0-New' } },
      { op: 'note', handle: 'bea', text: 'after insert' },
    ],
  };
  const { code, out } = await go(f, b, ['--apply']);
  assert.strictEqual(code, 0);
  assert.strictEqual(inserts(f), 1, 'structural step ran once');
  assert.strictEqual(f.rows('Tickets').filter((r) => r[0] === 'fresh').length, 1);
  assert.strictEqual(f.rows('Tickets').find((r) => r[0] === 'bea')[S.COL.notes - 1], 'after insert');
  assert.ok(out.some((l) => /not repeated/.test(l)));
});

test('insert retried once when the 503 left nothing applied', async () => {
  const f = mk();
  let thrown = false;
  f.hooks.beforeStructural = () => { if (!thrown) { thrown = true; throw new Error('HTTP 503'); } };
  const { code } = await go(f, { batch_id: 'i2', ops: [{ op: 'insert', ticket: { handle: 'fresh' } }] }, ['--apply']);
  assert.strictEqual(code, 0);
  assert.strictEqual(inserts(f), 2);
  assert.strictEqual(f.rows('Tickets').filter((r) => r[0] === 'fresh').length, 1);
});

test('partly landed insert: exit 3 naming handles, no re-insert', async () => {
  const f = mk();
  f.hooks.afterStructural = () => { f.rows('Tickets').splice(2, 1); throw new Error('HTTP 503'); };
  const b = { batch_id: 'i3', ops: [{ op: 'insert', ticket: { handle: 'one' } }, { op: 'insert', ticket: { handle: 'two' } }] };
  const { code, err } = await go(f, b, ['--apply']);
  assert.strictEqual(code, 3);
  assert.match(err.join('\n'), /partly landed: one exist, two do not/);
  assert.strictEqual(inserts(f), 1);
});

test('failure after the structural insert: never re-inserts, reports inserted handles, exit 3', async () => {
  const f = mk();
  f.hooks.beforeValuesWrite = (data) => { if (!data[0].range.startsWith('SystemLog') && !data[0].range.startsWith('Config')) throw new Error('quota'); };
  const b = { batch_id: 'i4', ops: [{ op: 'insert', ticket: { handle: 'fresh' } }, { op: 'note', handle: 'bea', text: 'x' }] };
  const { code, err } = await go(f, b, ['--apply']);
  assert.strictEqual(code, 3);
  assert.strictEqual(inserts(f), 1);
  assert.match(err.join('\n'), /Inserted handles: fresh/);
  assert.match(err.join('\n'), /Landed \(1\):\n {2}op 0 insert fresh/);
  assert.strictEqual(f.rows('SystemLog')[1][2], 'error');
});

test('not provisioned: exit 2 and nothing written', async () => {
  const f = mk(undefined, undefined, ['SystemLog', 'Sends']);
  const { code, err } = await go(f, sample, ['--apply']);
  assert.strictEqual(code, 2);
  assert.match(err.join('\n'), /provision\.js first/);
  assert.match(err.join('\n'), /tab SystemLog/);
  assert.match(err.join('\n'), /tab Sends/);
  assert.strictEqual(writes(f).length, 0);
});

test('missing Config key: exit 2', async () => {
  const f = mk();
  f.rows('Config').splice(1, 1);
  const { code, err } = await go(f, sample, ['--apply']);
  assert.strictEqual(code, 2);
  assert.match(err.join('\n'), /recompute_requested/);
  assert.strictEqual(writes(f).length, 0);
});

test('invalid batch: exit 2; unknown handle: exit 2; both write nothing', async () => {
  const f = mk();
  assert.strictEqual((await go(f, { batch_id: 'x', ops: [{ op: 'zap' }] }, ['--apply'])).code, 2);
  assert.strictEqual((await go(f, { batch_id: 'x', ops: [{ op: 'note', handle: 'ghost', text: 't' }] }, ['--apply'])).code, 2);
  assert.strictEqual(writes(f).length, 0);
});

// ---- Phase 5: outbox, outbox_cancel, daily_counts partial ----
const { validateBatch } = require('../03_sheet/sheets/batch-schema');
const ob = (o = {}) => ({ outbox_id: 'o_0001', kind: 'brief', recipient: 'coach', body: 'hello', status: 'pending', ...o });
const obRow = (o = {}) => ['o_0001', '2026-11-27 09:00:00', 'brief', 'coach', 'hello', 'pending', '', '', '', '', ...[]].slice(0, 10).map((v, i) => (o[S.NEW_TABS.Outbox[i]] !== undefined ? o[S.NEW_TABS.Outbox[i]] : v));
const OB = (c) => S.NEW_TABS.Outbox.indexOf(c);

test('outbox op appends a pending row and verifies it', async () => {
  const f = mk();
  const { code, out, err } = await go(f, { batch_id: 'ob1', ops: [{ op: 'outbox', row: ob() }] }, ['--apply']);
  assert.strictEqual(code, 0, err.join('\n'));
  assert.ok(out.includes('OUTBOX o_0001 brief pending'));
  const r = f.rows('Outbox')[1];
  assert.strictEqual(r[OB('outbox_id')], 'o_0001');
  assert.strictEqual(r[OB('status')], 'pending');
  assert.strictEqual(r[OB('created_at')], require('../03_sheet/sheets/tickets').serial('2026-11-27 10:00:00'));
  assert.strictEqual(r[OB('approved_by')], '');
});

test('outbox op refuses a duplicate outbox_id', async () => {
  const f = mk();
  f.rows('Outbox').push(obRow());
  const { code, err } = await go(f, { batch_id: 'ob2', ops: [{ op: 'outbox', row: ob() }] }, ['--apply']);
  assert.strictEqual(code, 2);
  assert.match(err.join('\n'), /o_0001/);
  assert.strictEqual(writes(f).length, 0);
  // also a repeat inside one batch
  const g = mk();
  assert.strictEqual((await go(g, { batch_id: 'ob2b', ops: [{ op: 'outbox', row: ob() }, { op: 'outbox', row: ob() }] }, ['--apply'])).code, 2);
  assert.strictEqual(writes(g).length, 0);
});

test('outbox op refuses status approved without approved_by auto', () => {
  const e = (row) => validateBatch({ batch_id: 'x', ops: [{ op: 'outbox', row }] }).join('\n');
  assert.match(e(ob({ status: 'approved' })), /approved_by/);
  assert.match(e(ob({ status: 'approved', approved_by: 'edgar' })), /approved_by/);
  assert.strictEqual(e(ob({ status: 'approved', approved_by: 'auto' })), '');
  assert.match(e(ob({ status: 'sent' })), /status/);
  assert.match(e(ob({ kind: 'spam' })), /kind/);
  assert.match(e(ob({ recipient: 'bob' })), /recipient/);
  assert.match(e(ob({ body: '' })), /body/);
});

test('outbox body "=1+1" is stored as text', async () => {
  const f = mk();
  const { code, err } = await go(f, { batch_id: 'ob3', ops: [{ op: 'outbox', row: ob({ body: '=1+1' }) }] }, ['--apply']);
  assert.strictEqual(code, 0, err.join('\n'));
  assert.strictEqual(f.rows('Outbox')[1][OB('body')], '=1+1');
  const raw = JSON.stringify(f.calls.filter((c) => c.op === 'batchUpdate'));
  assert.match(raw, /"stringValue":"=1\+1"/);
});

test('outbox_cancel flips pending to cancelled', async () => {
  const f = mk();
  f.rows('Outbox').push(obRow());
  const { code, out, err } = await go(f, { batch_id: 'oc1', ops: [{ op: 'outbox_cancel', outbox_id: 'o_0001', expect_status: 'pending' }] }, ['--apply']);
  assert.strictEqual(code, 0, err.join('\n'));
  assert.ok(out.includes('OUTBOX_CANCEL o_0001'));
  assert.strictEqual(f.rows('Outbox')[1][OB('status')], 'cancelled');
});

test('outbox_cancel on a sent row is a conflict', async () => {
  const f = mk();
  f.rows('Outbox').push(obRow({ status: 'sent' }));
  const { code } = await go(f, { batch_id: 'oc2', ops: [{ op: 'outbox_cancel', outbox_id: 'o_0001', expect_status: 'pending' }] }, ['--apply']);
  assert.strictEqual(code, 3);
  assert.strictEqual(f.rows('Outbox').length, 2, 'no Outbox row added');
  assert.strictEqual(f.rows('Outbox')[1][OB('status')], 'sent');
  assert.deepStrictEqual(f.rows('Outbox')[1], obRow({ status: 'sent' }), 'Outbox row untouched');
  const log = f.rows('SystemLog');
  assert.strictEqual(log.length, 2, 'only the SystemLog error row was written');
  assert.ok(log[1].includes('error'));
  assert.match(validateBatch({ batch_id: 'x', ops: [{ op: 'outbox_cancel', outbox_id: 'o', expect_status: 'sent' }] }).join(), /expect_status/);
});

test('daily_counts writes partial yes', async () => {
  const f = mk();
  const { code, err } = await go(f, { batch_id: 'dc1', ops: [{ op: 'daily_counts', date: '2026-11-27', welcome_dms: 1, killshots: 0, call_bookings: 0, source: 'api', partial: 'yes' }] }, ['--apply']);
  assert.strictEqual(code, 0, err.join('\n'));
  assert.strictEqual(f.rows('DailyCounts')[1][S.NEW_TABS.DailyCounts.indexOf('partial')], 'yes');
});

test('daily_counts without partial writes blank', async () => {
  const f = mk();
  const { code, err } = await go(f, { batch_id: 'dc2', ops: [{ op: 'daily_counts', date: '2026-11-27', welcome_dms: 1, killshots: 0, call_bookings: 0, source: 'api' }] }, ['--apply']);
  assert.strictEqual(code, 0, err.join('\n'));
  assert.strictEqual(f.rows('DailyCounts')[1][S.NEW_TABS.DailyCounts.indexOf('partial')] ?? '', '');
});

test('validateBatch rejects partial "maybe"', () => {
  const dc = (partial) => validateBatch({ batch_id: 'x', ops: [{ op: 'daily_counts', date: '2026-11-27', welcome_dms: 1, killshots: 0, call_bookings: 0, source: 'api', partial }] }).join();
  assert.match(dc('maybe'), /partial/);
  assert.strictEqual(dc('no'), '');
  assert.strictEqual(dc(''), '');
});

test('M5: daily_counts without partial leaves an existing partial value untouched', async () => {
  const f = mk();
  let r = await go(f, { batch_id: 'dc3', ops: [{ op: 'daily_counts', date: '2026-11-27', welcome_dms: 1, killshots: 0, call_bookings: 0, source: 'api', partial: 'yes' }] }, ['--apply']);
  assert.strictEqual(r.code, 0, r.err.join('\n'));
  r = await go(f, { batch_id: 'dc4', ops: [{ op: 'daily_counts', date: '2026-11-27', welcome_dms: 5, killshots: 2, call_bookings: 0, source: 'api' }] }, ['--apply']);
  assert.strictEqual(r.code, 0, r.err.join('\n'));
  const row = f.rows('DailyCounts')[1];
  assert.strictEqual(row[S.NEW_TABS.DailyCounts.indexOf('partial')], 'yes');
  assert.strictEqual(String(row[S.NEW_TABS.DailyCounts.indexOf('welcome_dms')]), '5');
});
