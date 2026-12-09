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
function mk(over = {}) {
  return createFakeSheet({
    Tickets: [S.TICKET_COLUMNS.slice(), row({ handle: 'clara', stage: '3-Replied' }), row({ handle: 'bea', stage: '0-New' })],
    Exclude: [['handle', 'reason', 'added_on']],
    Config: [['SETTING', 'VALUE', 'NOTES'], ['recompute_requested', false, 'x']],
    SystemLog: [S.NEW_TABS.SystemLog],
    PriorityList: [S.NEW_TABS.PriorityList],
    DailyCounts: [S.NEW_TABS.DailyCounts],
    Sends: [S.NEW_TABS.Sends],
    ...over,
  });
}
async function go(fake, batch, extra = []) {
  const out = [];
  const err = [];
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'apply-')), 'b.json');
  fs.writeFileSync(p, JSON.stringify(batch));
  const code = await run([p, ...extra], { client: fake.client, out: (s) => out.push(s), err: (s) => err.push(s), now: () => new Date('2026-11-27T10:00:00Z') });
  return { code, out, err, text: err.join('\n') };
}
const anyWrite = (f) => f.calls.some((c) => c.op === 'batchUpdateValues' || c.op === 'batchUpdate');
const isInsert = (reqs) => reqs[0].insertDimension;

test('multi-field update split across input groups: the landed field is named, the other is unknown', async () => {
  const f = mk();
  f.hooks.beforeValuesWrite = (data, input) => { if (input === 'USER_ENTERED' && data[0].range.startsWith('Tickets!')) throw new Error('boom'); };
  const b = { batch_id: 'm1', ops: [{ op: 'update', handle: 'clara', fields: { stage: '4-Prequalifying', next_action_due: '2026-12-01' } }] };
  const { code, text } = await go(f, b, ['--apply']);
  assert.strictEqual(code, 3);
  assert.match(text, /Partial or unknown outcome \(1\):\n {2}op 0 update clara: landed: stage; outcome unknown: next_action_due/);
  assert.match(text, /Landed \(0\)/);
  assert.match(text, /Not landed \(0\)/);
  assert.strictEqual(f.rows('Tickets')[1][S.COL.stage - 1], '4-Prequalifying');
  assert.strictEqual(f.rows('SystemLog')[1][2], 'error');
  assert.match(f.rows('SystemLog')[1][3], /partial-or-unknown 0/);
});

test('R17 none present, retry also fails after being sent: insert is unknown, not "not landed"', async () => {
  const f = mk();
  f.hooks.beforeStructural = (reqs) => { if (isInsert(reqs)) throw new Error('HTTP 503'); };
  const { code, text } = await go(f, { batch_id: 'r1', ops: [{ op: 'insert', ticket: { handle: 'fresh' } }] }, ['--apply']);
  assert.strictEqual(code, 3);
  assert.match(text, /Partial or unknown outcome \(1\):\n {2}op 0 insert fresh: .*also failed/);
  assert.match(text, /Not landed \(0\)/);
  assert.strictEqual(f.calls.filter((c) => c.op === 'batchUpdate' && isInsert(c.requests)).length, 2);
});

test('R17 re-check read fails: insert is unknown', async () => {
  const f = mk();
  f.hooks.beforeStructural = (reqs) => { if (isInsert(reqs)) throw new Error('HTTP 503'); };
  let n = 0;
  f.hooks.afterRead = (kind, range) => { if (kind === 'get' && range === 'Tickets!A:A' && ++n === 2) throw new Error('read failed'); };
  const { code, text } = await go(f, { batch_id: 'r2', ops: [{ op: 'insert', ticket: { handle: 'fresh' } }] }, ['--apply']);
  assert.strictEqual(code, 3);
  assert.match(text, /Partial or unknown outcome \(1\):\n {2}op 0 insert fresh/);
  assert.match(text, /re-check failed/);
});

test('verify mismatch: the op owning the cell is listed as failed verification, not Landed', async () => {
  const f = mk();
  let mutated = false;
  // Coach changes the cell right after our write lands, before verify reads it back.
  f.hooks.afterValuesWrite = (data) => {
    if (!mutated && data.some((d) => d.range === `Tickets!${String.fromCharCode(64 + S.COL.stage)}2`)) { mutated = true; f.setCell('Tickets', 2, S.COL.stage, '9-Nurture'); }
  };
  const b = { batch_id: 'v1', ops: [{ op: 'note', handle: 'bea', text: 'hello' }, { op: 'update', handle: 'clara', fields: { stage: '4-Prequalifying' } }] };
  const { code, text } = await go(f, b, ['--apply']);
  assert.strictEqual(code, 3);
  assert.match(text, /Landed \(1\):\n {2}op 0 note bea\n/);
  assert.match(text, /FAILED VERIFICATION \(1\):\n {2}op 1 update clara: clara\.stage expected "4-Prequalifying" got "9-Nurture"/);
});

test('tab verify mismatch flags the owning tab op', async () => {
  const f = mk();
  f.hooks.beforeValuesWrite = null;
  const orig = f.client.batchGet;
  let done = false;
  // After the Exclude row has been appended, change it before verification reads it back.
  f.client.batchGet = async (...a) => {
    if (!done && f.rows('Exclude').length === 2) { done = true; f.setCell('Exclude', 2, 2, 'she_follows'); }
    return orig(...a);
  };
  const { code, text } = await go(f, { batch_id: 'v2', ops: [{ op: 'exclude', handle: 'zed', reason: 'manual' }] }, ['--apply']);
  assert.strictEqual(code, 3);
  assert.match(text, /FAILED VERIFICATION \(1\):\n {2}op 0 exclude zed: Exclude: no row with/);
});

test('precheck: PriorityList without updated_at exits 2 before any write', async () => {
  const f = mk({ PriorityList: [['rank', 'handle', 'cat', 'why']] });
  const b = { batch_id: 'h1', ops: [{ op: 'note', handle: 'bea', text: 'n' }, { op: 'priority_list', rows: [{ rank: 1, handle: 'a', cat: 'talks', why: 'w' }] }] };
  const { code, text } = await go(f, b, ['--apply']);
  assert.strictEqual(code, 2);
  assert.match(text, /PriorityList header is missing updated_at/);
  assert.strictEqual(anyWrite(f), false);
});

test('precheck: Exclude without a handle column and Sends header drift exit 2', async () => {
  const f = mk({ Exclude: [['who', 'reason', 'added_on']], Sends: [['send_id', 'sent_at']] });
  const b = { batch_id: 'h2', ops: [{ op: 'exclude', handle: 'z', reason: 'manual' }, { op: 'sends', rows: [{ send_id: 's_fx1', sent_at: '2026-11-27 09:00:00', handle: 'a', template_id: 't_w', kind: 'welcome', match: 'full', source: 'nightly' }] }] };
  const { code, text } = await go(f, b, ['--apply']);
  assert.strictEqual(code, 2);
  assert.match(text, /Exclude header is missing handle/);
  assert.match(text, /Sends header is missing handle/);
  assert.strictEqual(anyWrite(f), false);
});

test('precheck: duplicate DailyCounts upsert keys exit 2 before the ticket commit', async () => {
  const f = mk({ DailyCounts: [S.NEW_TABS.DailyCounts, ['2026-11-27', 1, 0, 0, 'api', ''], ['2026-11-27', 2, 0, 0, 'api', '']] });
  const b = { batch_id: 'h3', ops: [{ op: 'note', handle: 'bea', text: 'n' }, { op: 'daily_counts', date: '2026-11-27', welcome_dms: 3, killshots: 0, call_bookings: 0, source: 'api' }] };
  const { code, text } = await go(f, b, ['--apply']);
  assert.strictEqual(code, 2);
  assert.match(text, /DailyCounts has duplicate rows 2 and 3/);
  assert.strictEqual(anyWrite(f), false);
  assert.strictEqual(f.rows('Tickets')[2][S.COL.notes - 1], '');
});

test('dry-run with header drift warns and writes nothing', async () => {
  const f = mk({ PriorityList: [['rank', 'handle']] });
  const { code, out } = await go(f, { batch_id: 'h4', ops: [{ op: 'priority_list', rows: [{ rank: 1, handle: 'clara', cat: 'talks', why: 'w' }] }] });
  assert.strictEqual(code, 0);
  assert.ok(out.some((l) => /WARNING.*PriorityList header is missing/.test(l)));
  assert.strictEqual(anyWrite(f), false);
});

test('a 4xx on a tab write is reported as not landed, not unknown', async () => {
  const f = mk();
  f.hooks.beforeStructural = (reqs) => { if (reqs[0].appendCells && reqs[0].appendCells.sheetId === f.sheetId('Sends')) throw Object.assign(new Error('Sheets API POST failed: HTTP 400 bad request'), { status: 400 }); };
  const b = { batch_id: 'f1', ops: [{ op: 'exclude', handle: 'zed', reason: 'manual' }, { op: 'sends', rows: [{ send_id: 's_fx2', sent_at: '2026-11-27 09:00:00', handle: 'bea', template_id: 't_w', kind: 'welcome', match: 'full', source: 'nightly' }] }] };
  const { code, text } = await go(f, b, ['--apply']);
  assert.strictEqual(code, 3);
  assert.match(text, /Landed \(1\):\n {2}op 0 exclude zed/);
  assert.match(text, /Not landed \(1\):\n {2}op 1 sends/);
  assert.doesNotMatch(text, /Partial or unknown/);
});

test('a 4xx on the insert call is not treated as unknown: no re-check, no retry', async () => {
  const f = mk();
  f.hooks.beforeStructural = (reqs) => { if (isInsert(reqs)) throw Object.assign(new Error('HTTP 400'), { status: 400 }); };
  const { code, text } = await go(f, { batch_id: 'f2', ops: [{ op: 'insert', ticket: { handle: 'fresh' } }] }, ['--apply']);
  assert.strictEqual(code, 3);
  assert.match(text, /Not landed \(1\):\n {2}op 0 insert fresh/);
  assert.strictEqual(f.calls.filter((c) => c.op === 'batchUpdate' && isInsert(c.requests)).length, 1);
});
