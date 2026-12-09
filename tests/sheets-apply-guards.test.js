// I1 (rename, exclude_fix), I7 (priority_list guards), I9 (replay guard, remainder file).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run, priorApply } = require('../03_sheet/sheets/apply');
const S = require('../03_sheet/sheets/schema');
const { validateBatch } = require('../03_sheet/sheets/batch-schema');
const { createFakeSheet } = require('./helpers/fake-sheet');

function row(fields) {
  const r = new Array(45).fill('');
  for (const [k, v] of Object.entries(fields)) r[S.COL[k] - 1] = v;
  return r;
}
function mk(over = {}) {
  return createFakeSheet({
    Tickets: [S.TICKET_COLUMNS.slice(), row({ handle: 'clara', stage: '3-Replied' }), row({ handle: 'bea_slug', stage: '2-Opened', notes: 'n' }), row({ handle: 'dee', stage: '0-New' })],
    Exclude: [['handle', 'reason', 'added_on'], ['bea_slug', 'manual', '2026-11-01'], ['old_ex', 'she_follows', '2026-11-02']],
    Config: [['SETTING', 'VALUE', 'NOTES'], ['recompute_requested', false, 'x']],
    SystemLog: [S.NEW_TABS.SystemLog],
    PriorityList: [S.NEW_TABS.PriorityList, [1, 'clara', 'talks', 'w1', ''], [2, 'bea_slug', 'booked', 'w2', '']],
    DailyCounts: [S.NEW_TABS.DailyCounts],
    Sends: [S.NEW_TABS.Sends],
    ...over,
  });
}
function file(batch, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guards-'))) {
  const p = path.join(dir, 'batch-20261128-233000.json');
  fs.writeFileSync(p, JSON.stringify(batch));
  return p;
}
async function go(fake, batchOrPath, extra = []) {
  const p = typeof batchOrPath === 'string' ? batchOrPath : file(batchOrPath);
  const out = []; const err = [];
  const code = await run([p, ...extra], { client: fake.client, out: (s) => out.push(s), err: (s) => err.push(s), now: () => new Date('2026-11-28T10:00:00Z') });
  return { code, out, err, text: [...out, ...err].join('\n'), path: p };
}
const anyWrite = (f) => f.calls.some((c) => c.op === 'batchUpdateValues' || c.op === 'batchUpdate');
const col = (f, tab, i) => f.rows(tab).slice(1).map((r) => r[i]);

// ---------------- I7 ----------------
test('I7 batch-schema: priority_list refuses empty rows, duplicate handles and duplicate ranks', () => {
  const pl = (rows) => validateBatch({ batch_id: 'x', ops: [{ op: 'priority_list', rows }] });
  assert.match(pl([]).join(), /at least one row/);
  assert.match(pl([{ rank: 1, handle: '@Clara', cat: 'talks', why: '' }, { rank: 2, handle: 'clara ', cat: 'talks', why: '' }]).join(), /duplicate handle "clara"/);
  assert.match(pl([{ rank: 1, handle: 'a', cat: 'talks', why: '' }, { rank: 1, handle: 'b', cat: 'talks', why: '' }]).join(), /duplicate rank 1/);
  assert.deepStrictEqual(pl([{ rank: 1, handle: 'a', cat: 'talks', why: '' }, { rank: 2, handle: 'b', cat: 'booked', why: '' }]), []);
});

test('I7 plan: priority_list handles not in Tickets exit 2 (dry-run and apply) and are listed; nothing written', async () => {
  for (const extra of [[], ['--apply']]) {
    const f = mk();
    const r = await go(f, { batch_id: 'p1', ops: [{ op: 'priority_list', rows: [
      { rank: 1, handle: 'clara', cat: 'talks', why: '' }, { rank: 2, handle: 'ghost', cat: 'talks', why: '' }, { rank: 3, handle: 'nobody', cat: 'booked', why: '' }] }] }, extra);
    assert.strictEqual(r.code, 2, r.text);
    assert.match(r.text, /not in Tickets: ghost, nobody/);
    assert.ok(!anyWrite(f));
  }
});

test('I7 plan: handles inserted or renamed-to in the same batch count as present; a renamed-from handle does not', async () => {
  const f = mk();
  const ok = await go(f, { batch_id: 'p2', ops: [
    { op: 'insert', ticket: { handle: 'newbie', stage: '0-New' } },
    { op: 'rename', from: 'bea_slug', to: 'bea.real' },
    { op: 'priority_list', rows: [{ rank: 1, handle: 'newbie', cat: 'talks', why: '' }, { rank: 2, handle: 'bea.real', cat: 'booked', why: '' }] },
  ] });
  assert.strictEqual(ok.code, 0, ok.text);
  const f2 = mk();
  const bad = await go(f2, { batch_id: 'p3', ops: [
    { op: 'rename', from: 'bea_slug', to: 'bea.real' },
    { op: 'priority_list', rows: [{ rank: 1, handle: 'bea_slug', cat: 'booked', why: '' }] },
  ] });
  assert.strictEqual(bad.code, 2);
  assert.match(bad.text, /not in Tickets: bea_slug/);
});

// ---------------- I1 rename ----------------
test('I1 batch-schema: rename and exclude_fix shapes', () => {
  const v = (op) => validateBatch({ batch_id: 'x', ops: [op] });
  assert.deepStrictEqual(v({ op: 'rename', from: 'a', to: 'b' }), []);
  assert.deepStrictEqual(v({ op: 'rename', from: 'a', to: 'b', expect: { stage: '3-Replied' } }), []);
  assert.ok(v({ op: 'rename', from: 'a' }).length);
  assert.ok(v({ op: 'rename', from: '@A', to: 'a' }).length, 'from and to normalise to the same handle');
  assert.ok(v({ op: 'rename', from: 'a', to: 'b', expect: 'x' }).length);
  assert.ok(v({ op: 'rename', from: 'a', to: 'b', expect: { dnc: 'TRUE' } }).length);
  assert.deepStrictEqual(v({ op: 'exclude_fix', from: 'a', to: 'b' }), []);
  assert.ok(v({ op: 'exclude_fix', to: 'b' }).length);
});

test('I1 rename: dry-run line, then Tickets column A, PriorityList and Exclude renamed; verified; exit 0', async () => {
  const f = mk();
  const b = { batch_id: 'r1', ops: [{ op: 'rename', from: '@Bea_Slug', to: 'Bea.Real', expect: { stage: '2-Opened' } }] };
  const dry = await go(f, b);
  assert.strictEqual(dry.code, 0, dry.text);
  assert.ok(dry.out.includes('RENAME bea_slug -> bea.real'), dry.out.join('\n'));
  assert.ok(dry.out.some((l) => /PriorityList/.test(l)) && dry.out.some((l) => /Exclude/.test(l)));
  assert.ok(!anyWrite(f));
  const r = await go(f, b, ['--apply']);
  assert.strictEqual(r.code, 0, r.text);
  assert.ok(col(f, 'Tickets', 0).includes('bea.real') && !col(f, 'Tickets', 0).includes('bea_slug'));
  assert.strictEqual(f.rows('Tickets')[2][S.COL.notes - 1], 'n', 'other cells of the row untouched');
  assert.deepStrictEqual(col(f, 'PriorityList', 1), ['clara', 'bea.real']);
  assert.deepStrictEqual(col(f, 'Exclude', 0), ['bea.real', 'old_ex']);
});

test('I1 rename refused (exit 2, nothing written): to already in Tickets; from unknown; other ops on from/to; chains', async () => {
  const cases = [
    [{ op: 'rename', from: 'bea_slug', to: '@Clara' }, /already exists/],
    [{ op: 'rename', from: 'ghost', to: 'x' }, /Unknown handle "ghost"/],
  ];
  for (const [op, re] of cases) {
    const f = mk();
    const r = await go(f, { batch_id: 'r2', ops: [op] }, ['--apply']);
    assert.strictEqual(r.code, 2, r.text); assert.match(r.text, re); assert.ok(!anyWrite(f));
  }
  const multi = [
    [{ op: 'rename', from: 'bea_slug', to: 'bea.real' }, { op: 'note', handle: 'bea.real', text: 'x' }],
    [{ op: 'rename', from: 'bea_slug', to: 'bea.real' }, { op: 'update', handle: 'bea_slug', fields: { stage: '3-Replied' } }],
    [{ op: 'rename', from: 'bea_slug', to: 'bea.real' }, { op: 'rename', from: 'bea.real', to: 'bea.again' }],
    [{ op: 'rename', from: 'bea_slug', to: 'x1' }, { op: 'rename', from: 'dee', to: 'x1' }],
    [{ op: 'rename', from: 'bea_slug', to: 'x2' }, { op: 'insert', ticket: { handle: 'x2' } }],
    [{ op: 'rename', from: 'bea_slug', to: 'x3' }, { op: 'exclude', handle: 'x3', reason: 'manual' }],
  ];
  for (const ops of multi) {
    const f = mk();
    const r = await go(f, { batch_id: 'r3', ops }, ['--apply']);
    assert.strictEqual(r.code, 2, `${JSON.stringify(ops)}\n${r.text}`);
    assert.ok(!anyWrite(f));
  }
});

test('I1 rename: an expect that no longer holds is a Conflict (exit 3) and nothing is written', async () => {
  const f = mk();
  const r = await go(f, { batch_id: 'r4', ops: [{ op: 'rename', from: 'bea_slug', to: 'bea.real', expect: { stage: '9-Nurture' } }] }, ['--apply']);
  assert.strictEqual(r.code, 3, r.text);
  assert.match(r.text, /Conflict/);
  assert.ok(col(f, 'Tickets', 0).includes('bea_slug'));
});

test('I1 rename: a to that appears by hand between plan and write is refused at commit', async () => {
  const f = mk();
  let done = false;
  // Coach adds bea.real by hand after the plan read, before the commit's fresh column-A read.
  f.hooks.afterRead = (kind, range) => { if (!done && range === 'Tickets!A1:AS') { done = true; f.insertTop('Tickets', row({ handle: 'bea.real' })); } };
  const r = await go(f, { batch_id: 'r5', ops: [{ op: 'rename', from: 'bea_slug', to: 'bea.real' }, { op: 'priority_list', rows: [{ rank: 1, handle: 'clara', cat: 'talks', why: '' }] }] }, ['--apply']);
  assert.strictEqual(r.code, 3, r.text);
  assert.strictEqual(col(f, 'Tickets', 0).filter((h) => h === 'bea.real').length, 1);
  assert.ok(col(f, 'Tickets', 0).includes('bea_slug'));
});

test('I1 rename: Tickets renamed but the Exclude part fails -> reported partial, not landed', async () => {
  const f = mk();
  f.hooks.beforeValuesWrite = (data) => { if (data[0].range.startsWith('Exclude!')) throw new Error('quota'); };
  const r = await go(f, { batch_id: 'r6', ops: [{ op: 'rename', from: 'bea_slug', to: 'bea.real' }] }, ['--apply']);
  assert.strictEqual(r.code, 3, r.text);
  assert.match(r.text, /Partial or unknown outcome \(1\):\n {2}op 0 rename bea_slug -> bea\.real: .*Tickets renamed.*Exclude/);
});

test('I1 rename: a priority_list op in the same batch owns the list (the rename leaves PriorityList to it)', async () => {
  const f = mk();
  const r = await go(f, { batch_id: 'r7', ops: [
    { op: 'priority_list', rows: [{ rank: 1, handle: 'bea.real', cat: 'booked', why: 'new' }] },
    { op: 'rename', from: 'bea_slug', to: 'bea.real' },
  ] }, ['--apply']);
  assert.strictEqual(r.code, 0, r.text);
  assert.deepStrictEqual(col(f, 'PriorityList', 1), ['bea.real']);
});

// ---------------- I1 exclude_fix ----------------
test('I1 exclude_fix: replaces the Exclude handle; refused when from is absent or to is present', async () => {
  const f = mk();
  const dry = await go(f, { batch_id: 'x1', ops: [{ op: 'exclude_fix', from: '@Old_Ex', to: 'new.ex' }] });
  assert.ok(dry.out.includes('EXCLUDE_FIX old_ex -> new.ex'), dry.out.join('\n'));
  const r = await go(f, { batch_id: 'x1', ops: [{ op: 'exclude_fix', from: '@Old_Ex', to: 'new.ex' }] }, ['--apply']);
  assert.strictEqual(r.code, 0, r.text);
  assert.deepStrictEqual(col(f, 'Exclude', 0), ['bea_slug', 'new.ex']);
  assert.strictEqual(f.rows('Exclude')[2][1], 'she_follows', 'reason kept');
  for (const [op, re] of [[{ op: 'exclude_fix', from: 'nope', to: 'z' }, /not in Exclude/], [{ op: 'exclude_fix', from: 'new.ex', to: 'bea_slug' }, /already in Exclude/]]) {
    const g = mk({ Exclude: [['handle', 'reason', 'added_on'], ['bea_slug', 'manual', ''], ['new.ex', 'manual', '']] });
    const x = await go(g, { batch_id: 'x2', ops: [op] }, ['--apply']);
    assert.strictEqual(x.code, 2, x.text); assert.match(x.text, re); assert.ok(!anyWrite(g));
  }
});

// ---------------- I9 ----------------
test('I9: a batch_id with a SystemLog apply ok row is refused (exit 2) unless --force; b1 does not match b10', async () => {
  const f = mk();
  const b = { batch_id: 'b1', ops: [{ op: 'note', handle: 'clara', text: 'once' }] };
  const p = file(b);
  assert.strictEqual((await go(f, p, ['--apply'])).code, 0);
  const again = await go(f, p, ['--apply']);
  assert.strictEqual(again.code, 2);
  assert.match(again.text, /already applied/);
  assert.strictEqual(f.rows('Tickets')[1][S.COL.notes - 1], 'once', 'note not prepended twice');
  const dry = await go(f, p);
  assert.strictEqual(dry.code, 0);
  assert.match(dry.text, /WARNING .*already applied/);
  const forced = await go(f, p, ['--apply', '--force']);
  assert.strictEqual(forced.code, 0, forced.text);
  assert.strictEqual(f.rows('Tickets')[1][S.COL.notes - 1], 'once | once');
  const g = mk({ SystemLog: [S.NEW_TABS.SystemLog, ['2026-11-27 10:00:00', 'apply', 'ok', 'b10 1 ops'], ['2026-11-27 10:00:00', 'apply', 'error', 'b1: boom | landed none']] });
  assert.strictEqual((await go(g, { batch_id: 'b1', ops: [{ op: 'note', handle: 'clara', text: 'x' }] }, ['--apply'])).code, 0);
});

test('I9: exit 3 writes <batch>.remainder.json with only the not-landed ops (same batch_id); partial/unknown are listed, not included', async () => {
  const f = mk();
  f.hooks.beforeStructural = (reqs) => { if (reqs[0].appendCells && reqs[0].appendCells.sheetId === f.sheetId('Sends')) throw new Error('HTTP 503'); };
  const b = { batch_id: 'rem1', ops: [
    { op: 'note', handle: 'clara', text: 'n1' },
    { op: 'sends', rows: [{ send_id: 's_fx1', sent_at: '2026-11-27 09:00:00', handle: 'clara', template_id: 't_w', kind: 'welcome', match: 'full', source: 'nightly' }] },
    { op: 'daily_counts', date: '2026-11-28', welcome_dms: 1, killshots: 0, call_bookings: 0, source: 'api' },
    { op: 'exclude', handle: 'zed', reason: 'manual' },
  ] };
  const r = await go(f, b, ['--apply']);
  assert.strictEqual(r.code, 3);
  const rem = r.path.replace(/\.json$/, '.remainder.json');
  assert.ok(fs.existsSync(rem), 'remainder written next to the batch');
  const j = JSON.parse(fs.readFileSync(rem, 'utf8'));
  assert.strictEqual(j.batch_id, 'rem1');
  assert.deepStrictEqual(j.ops.map((o) => o.op), ['daily_counts', 'exclude']);
  assert.deepStrictEqual(validateBatch(j), []);
  assert.match(r.text, /remainder\.json/);
  assert.match(r.text, /op 1 sends/);
  assert.strictEqual(JSON.parse(fs.readFileSync(r.path, 'utf8')).ops.length, 4, 'the batch file itself is never edited');
});

test('I9: exit 3 with nothing left to retry writes no remainder', async () => {
  const f = mk();
  f.hooks.beforeStructural = (reqs) => { if (reqs[0].appendCells && reqs[0].appendCells.sheetId === f.sheetId('Sends')) throw new Error('HTTP 503'); };
  const r = await go(f, { batch_id: 'rem2', ops: [{ op: 'note', handle: 'clara', text: 'n1' }, { op: 'sends', rows: [{ send_id: 's_fx2', sent_at: '2026-11-27 09:00:00', handle: 'clara', template_id: 't_w', kind: 'welcome', match: 'full', source: 'nightly' }] }] }, ['--apply']);
  assert.strictEqual(r.code, 3);
  assert.ok(!fs.existsSync(r.path.replace(/\.json$/, '.remainder.json')));
});

test('I1 rename: when an earlier tab op fails, the rename is reported partial (Tickets renamed, tabs not), never landed', async () => {
  const f = mk();
  f.hooks.beforeStructural = (reqs) => { if (reqs[0].appendCells && reqs[0].appendCells.sheetId === f.sheetId('Sends')) throw Object.assign(new Error('HTTP 400 bad'), { status: 400 }); };
  const r = await go(f, { batch_id: 'r8', ops: [{ op: 'sends', rows: [{ send_id: 's_fx3', sent_at: '2026-11-27 09:00:00', handle: 'clara', template_id: 't_w', kind: 'welcome', match: 'full', source: 'nightly' }] }, { op: 'rename', from: 'bea_slug', to: 'bea.real' }] }, ['--apply']);
  assert.strictEqual(r.code, 3);
  assert.match(r.text, /Partial or unknown outcome \(1\):\n {2}op 1 rename bea_slug -> bea\.real: Tickets renamed; PriorityList\/Exclude not renamed/);
  assert.match(r.text, /Not landed \(1\):\n {2}op 0 sends/);
});

// ---------------- replay guard reads only the SystemLog tail ----------------
function logSheet(dataRows, gridRows, hits) {
  const rows = [S.NEW_TABS.SystemLog];
  for (let i = 0; i < dataRows; i++) rows.push(['2026-11-27 10:00:00', 'reader', 'heartbeat', 'status=active']);
  for (const [r, id] of hits) rows[r - 1] = ['2026-11-27 10:00:00', 'apply', 'ok', id + ' 1 ops'];
  return createFakeSheet({ SystemLog: rows }, { gridRows });
}
// Every log row is stamped 2026-11-27 10:00:00, so a batch created after that (batch-20261127-1100xx) needs only the window.
test('priorApply: reads only the last 2000 rows (a hit inside the window is found, one far above it is not read)', async () => {
  const f = logSheet(2999, 3000, [[2400, 'batch-20261127-110000'], [5, 'batch-20261127-110001']]);
  const hit = await priorApply(f.client, 'batch-20261127-110000');
  assert.deepStrictEqual([hit.row, hit.detail], [2400, 'batch-20261127-110000 1 ops']);
  assert.strictEqual(await priorApply(f.client, 'batch-20261127-110001'), null, 'rows above the window are not read');
  const gets = f.calls.filter((c) => c.op === 'get').map((c) => c.range);
  assert.ok(gets.every((r) => r === 'SystemLog!A1001:D3000'), gets.join());
});
test('priorApply: a blank trailing window falls back to the full read (never fails open)', async () => {
  const f = logSheet(100, 3000, [[5, 'early']]);
  const hit = await priorApply(f.client, 'early');
  assert.strictEqual(hit.row, 5);
  assert.deepStrictEqual(f.calls.filter((c) => c.op === 'get').map((c) => c.range), ['SystemLog!A1001:D3000', 'SystemLog!A2:D']);
});
test('priorApply: a small sheet reads from row 2', async () => {
  const f = logSheet(8, 10, [[4, 'small']]);
  assert.strictEqual((await priorApply(f.client, 'small')).row, 4);
  assert.deepStrictEqual(f.calls.filter((c) => c.op === 'get').map((c) => c.range), ['SystemLog!A2:D']);
});
test('priorApply: data ends inside the window (partial trailing blanks) falls back and finds an older apply row', async () => {
  const f = logSheet(1499, 3000, [[500, 'older']]);
  const hit = await priorApply(f.client, 'older');
  assert.strictEqual(hit.row, 500);
  assert.deepStrictEqual(f.calls.filter((c) => c.op === 'get').map((c) => c.range), ['SystemLog!A1001:D3000', 'SystemLog!A2:D']);
});
test('priorApply: a window whose first row has data needs no fallback', async () => {
  const f = logSheet(2999, 3000, [[2999, 'batch-20261127-120000']]);
  assert.strictEqual((await priorApply(f.client, 'batch-20261127-120000')).row, 2999);
  assert.deepStrictEqual(f.calls.filter((c) => c.op === 'get').map((c) => c.range), ['SystemLog!A1001:D3000']);
});

// I9 reach: a full window still starts at some time; a batch created at or before it may have an apply row above it.
function datedLogSheet(dataRows, gridRows, firstTs, hits) {
  const rows = [S.NEW_TABS.SystemLog];
  for (let i = 0; i < dataRows; i++) rows.push([i < dataRows - 2000 ? '2026-11-01 09:00:00' : firstTs, 'reader', 'heartbeat', 'status=active']);
  for (const [r, id, ts] of hits) rows[r - 1] = [ts || '2026-11-01 09:00:00', 'apply', 'ok', id + ' 1 ops'];
  return createFakeSheet({ SystemLog: rows }, { gridRows });
}
test('priorApply I9: a batch created before the full window starts gets the full read (and finds the old apply row)', async () => {
  const f = datedLogSheet(2999, 3000, '2026-11-27 10:00:00', [[5, 'batch-20261101-080000']]);
  const hit = await priorApply(f.client, 'batch-20261101-080000');
  assert.strictEqual(hit.row, 5);
  assert.deepStrictEqual(f.calls.filter((c) => c.op === 'get').map((c) => c.range), ['SystemLog!A1001:D3000', 'SystemLog!A2:D']);
});
test('priorApply I9: same day, earlier time than the window start is also a full read; a later time is not', async () => {
  const f = datedLogSheet(2999, 3000, '2026-11-27 10:00:00', [[5, 'batch-20261127-093000']]);
  assert.strictEqual((await priorApply(f.client, 'batch-20261127-093000')).row, 5);
  const g = datedLogSheet(2999, 3000, '2026-11-27 10:00:00', []);
  assert.strictEqual(await priorApply(g.client, 'batch-20261127-100001'), null);
  assert.deepStrictEqual(g.calls.filter((c) => c.op === 'get').map((c) => c.range), ['SystemLog!A1001:D3000']);
  const e = datedLogSheet(2999, 3000, '2026-11-27 10:00:00', []);
  await priorApply(e.client, 'batch-20261127-100000'); // equal to the first row: an apply could share that second above it
  assert.deepStrictEqual(e.calls.filter((c) => c.op === 'get').map((c) => c.range), ['SystemLog!A1001:D3000', 'SystemLog!A2:D']);
});
test('priorApply I9: a batch_id without a batch-YYYYMMDD stamp, or an unreadable first ts, gets the full read', async () => {
  const { batchStamp } = require('../03_sheet/sheets/apply');
  assert.strictEqual(batchStamp('batch-20261127-224141-link-audit'), '20261127224141');
  assert.strictEqual(batchStamp('batch-20261127'), null, 'date-only: no full stamp');
  assert.strictEqual(batchStamp('batch-20261127-a'), null);
  assert.strictEqual(batchStamp('batch-20261127-1200'), null);
  assert.strictEqual(batchStamp('batch-20261127-1200001'), null, 'seven digits is not HHMMSS');
  assert.strictEqual(batchStamp('r8'), null);
  const f = datedLogSheet(2999, 3000, '2026-11-27 10:00:00', [[5, 'odd-id']]);
  assert.strictEqual((await priorApply(f.client, 'odd-id')).row, 5);
  const g = datedLogSheet(2999, 3000, 'not a date', [[5, 'batch-20261201-080000']]);
  assert.strictEqual((await priorApply(g.client, 'batch-20261201-080000')).row, 5);
});
test('priorApply I9: a date-only batch_id gets the full read (re-review repro: an earlier same-day apply above the window)', async () => {
  for (const id of ['batch-20261127', 'batch-20261127-a']) {
    const rows = [S.NEW_TABS.SystemLog];
    for (let i = 0; i < 2999; i++) rows.push([i < 999 ? '2026-11-27 08:00:00' : '2026-11-27 10:00:00', 'reader', 'heartbeat', 'status=active']);
    rows[4] = ['2026-11-27 09:00:00', 'apply', 'ok', id + ' 1 ops'];
    const f = createFakeSheet({ SystemLog: rows }, { gridRows: 3000 });
    const hit = await priorApply(f.client, id);
    assert.strictEqual(hit && hit.row, 5, id);
    assert.deepStrictEqual(f.calls.filter((c) => c.op === 'get').map((c) => c.range), ['SystemLog!A1001:D3000', 'SystemLog!A2:D']);
  }
});
