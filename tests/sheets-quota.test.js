// I3: one representative mixed batch must stay well inside the per-minute read quota.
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
function mk() {
  return createFakeSheet({
    Tickets: [S.TICKET_COLUMNS.slice(), row({ handle: 'clara', stage: '3-Replied', next_action: 'old' }), row({ handle: 'bea', stage: '0-New' })],
    Exclude: [['handle', 'reason', 'added_on']],
    Config: [['SETTING', 'VALUE', 'NOTES'], ['recompute_requested', false, 'x']],
    SystemLog: [S.NEW_TABS.SystemLog, ['2026-11-26 10:00:00', 'apply', 'ok', 'older 3 ops']],
    PriorityList: [S.NEW_TABS.PriorityList],
    DailyCounts: [S.NEW_TABS.DailyCounts],
    Sends: [S.NEW_TABS.Sends],
  }, { parseDates: true });
}
// The same 7-op batch as sheets-apply.test.js `sample`.
const sample = {
  batch_id: 'q1',
  ops: [
    { op: 'update', handle: '@Clara', fields: { stage: '4-Prequalifying' }, expect: { stage: '3-Replied' } },
    { op: 'note', handle: 'bea', text: '+353 hello' },
    { op: 'insert', ticket: { handle: 'New_One', stage: '0-New', source: 'comment' } },
    { op: 'exclude', handle: '@Zed', reason: 'manual' },
    { op: 'priority_list', rows: [{ rank: 1, handle: 'clara', cat: 'talks', why: 'w' }] },
    { op: 'daily_counts', date: '2026-11-27', welcome_dms: 3, killshots: 1, call_bookings: 0, source: 'api' },
    { op: 'sends', rows: [{ send_id: 's_fx1', sent_at: '2026-11-27 09:00:00', handle: 'bea', template_id: 't_w', kind: 'welcome', match: 'full', source: 'nightly' }] },
  ],
};
const READS = new Set(['get', 'batchGet', 'meta']);
const ranges = (c) => (c.range ? [c.range] : c.ranges || []);

test('read count for the representative 7-op batch (was 29 at 4b115b1)', async () => {
  const f = mk();
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'quota-')), 'b.json');
  fs.writeFileSync(p, JSON.stringify(sample));
  const err = [];
  const code = await run([p, '--apply'], { client: f.client, out: () => {}, err: (s) => err.push(s), now: () => new Date('2026-11-27T10:00:00Z') });
  assert.strictEqual(code, 0, err.join('\n'));
  const reads = f.calls.filter((c) => READS.has(c.op));
  const all = reads.flatMap(ranges);
  // 19 before Phase 4; the strict sends check reads the Sends tab once in the precheck (+1).
  assert.ok(reads.length <= 20, `expected at most 20 reads, made ${reads.length}`);
  assert.strictEqual(reads.filter((c) => c.op === 'meta').length, 1, 'one spreadsheet meta per run');
  assert.ok(all.filter((r) => r === 'Tickets!A:A').length <= 2, 'column A: pre-insert and post-insert only; verify reuses the index');
  assert.ok(!all.includes('SystemLog!A1:Z'), 'the SystemLog body is never read just for its header');
  assert.ok(all.filter((r) => r === 'Exclude!A1:Z').length <= 2, 'Exclude: one read to de-duplicate, one to verify');
});
