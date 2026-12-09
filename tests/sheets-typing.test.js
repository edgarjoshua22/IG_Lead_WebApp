// I2: insert and update must type one JSON value identically (real booleans, numbers, date serials).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const T = require('../03_sheet/sheets/tickets');
const S = require('../03_sheet/sheets/schema');
const { validateBatch } = require('../03_sheet/sheets/batch-schema');
const { run } = require('../03_sheet/sheets/apply');
const { createFakeSheet } = require('./helpers/fake-sheet');

function row(fields) {
  const r = new Array(45).fill('');
  for (const [k, v] of Object.entries(fields)) r[S.COL[k] - 1] = v;
  return r;
}
function mk(rows = [row({ handle: 'clara', stage: '3-Replied' })]) {
  return createFakeSheet({
    Tickets: [S.TICKET_COLUMNS.slice(), ...rows],
    Exclude: [['handle', 'reason', 'added_on']],
    Config: [['SETTING', 'VALUE', 'NOTES'], ['recompute_requested', false, 'x']],
    SystemLog: [S.NEW_TABS.SystemLog],
    PriorityList: [S.NEW_TABS.PriorityList],
  }, { parseDates: true, parseUserEntered: true });
}
async function go(fake, batch, extra = ['--apply']) {
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'typing-')), 'b.json');
  fs.writeFileSync(p, JSON.stringify(batch));
  const out = []; const err = [];
  const code = await run([p, ...extra], { client: fake.client, out: (s) => out.push(s), err: (s) => err.push(s), now: () => new Date('2026-11-27T10:00:00Z') });
  return { code, out, err };
}
const u = (v) => (v && typeof v === 'object' ? v.u : v); // unformatted value of a fake cell
const cellOf = (fake, handle, field) => u(fake.rows('Tickets').find((r) => r[0] === handle)[S.COL[field] - 1]);

test('column classes: every writable Tickets column is in exactly one class', () => {
  assert.deepStrictEqual([...S.BOOL_COLS].sort(), ['dnc', 'she_follows_now', 'zoom_link_sent']);
  assert.deepStrictEqual([...S.NUM_COLS], ['warmth_1_5']);
  assert.deepStrictEqual([...S.DATE_COLS].sort(), ['call_agreed_at', 'call_booked_at', 'call_datetime', 'first_seen', 'link_verified_at', 'next_action_due']);
  for (const c of [...S.BOOL_COLS, ...S.NUM_COLS, ...S.DATE_COLS]) assert.ok(S.COL[c], `${c} is a Tickets column`);
  for (const name of Object.keys(S.COL)) {
    if (name === 'handle' || S.READ_ONLY.has(name)) continue;
    const classes = [S.TEXT_COLS.has(name), !!S.ALLOWED[name], S.BOOL_COLS.has(name), S.NUM_COLS.has(name), S.DATE_COLS.has(name)].filter(Boolean);
    assert.strictEqual(classes.length, 1, `${name} must be in exactly one class`);
  }
});

test('batch-schema: BOOL needs a JSON boolean, NUM a JSON number, DATE yyyy-MM-dd[ HH:mm[:ss]] (update, insert, expect)', () => {
  const bad = [
    { dnc: 'TRUE' }, { dnc: 1 }, { zoom_link_sent: 'false' }, { dnc: '' },
    { warmth_1_5: '3' }, { warmth_1_5: 9 }, { warmth_1_5: true },
    { next_action_due: 'tomorrow' }, { next_action_due: '12/01/2026' }, { next_action_due: '2026-12-01T09:00' },
    { next_action_due: '2026-13-01' }, { call_booked_at: '2026-12-01 25:00' }, { first_seen: 46357 }, { next_action_due: '' },
  ];
  for (const fields of bad) {
    const e1 = validateBatch({ batch_id: 'x', ops: [{ op: 'update', handle: 'a', fields }] });
    assert.ok(e1.length, `update ${JSON.stringify(fields)} must be refused`);
    const e2 = validateBatch({ batch_id: 'x', ops: [{ op: 'insert', ticket: { handle: 'n', ...fields } }] });
    assert.ok(e2.length, `insert ${JSON.stringify(fields)} must be refused`);
  }
  const good = [
    { dnc: true }, { zoom_link_sent: false }, { warmth_1_5: 3 }, { next_action_due: '2026-12-01' },
    { next_action_due: '2026-12-01 09:00' }, { call_booked_at: '2026-12-01 09:00:00' }, { next_action_due: null },
  ];
  for (const fields of good) {
    assert.deepStrictEqual(validateBatch({ batch_id: 'x', ops: [{ op: 'update', handle: 'a', fields }] }), [], JSON.stringify(fields));
    assert.deepStrictEqual(validateBatch({ batch_id: 'x', ops: [{ op: 'insert', ticket: { handle: 'n', ...fields } }] }), [], JSON.stringify(fields));
  }
  assert.ok(validateBatch({ batch_id: 'x', ops: [{ op: 'update', handle: 'a', fields: { dnc: true }, expect: { dnc: 'no' } }] }).length);
  assert.deepStrictEqual(validateBatch({ batch_id: 'x', ops: [{ op: 'update', handle: 'a', fields: { dnc: true }, expect: { dnc: false } }] }), []);
});

test('library: insert and update give identical cell types; HH:mm is normalised to :00', async () => {
  const f = mk();
  const st = await T.loadTickets(f.client);
  const ins = T.planInsert(st, [{ handle: 'n', dnc: true, warmth_1_5: 3, next_action_due: '2026-12-01 09:00' }]);
  const cells = ins[1].updateCells.rows[0].values;
  assert.deepStrictEqual(cells[S.COL.dnc - 1].userEnteredValue, { boolValue: true });
  assert.deepStrictEqual(cells[S.COL.warmth_1_5 - 1].userEnteredValue, { numberValue: 3 });
  assert.strictEqual(cells[S.COL.next_action_due - 1].userEnteredValue.numberValue, T.serial('2026-12-01 09:00:00'));
  const up = T.planUpdate(st, 'clara', { dnc: true, warmth_1_5: 3, next_action_due: '2026-12-01 09:00' });
  const by = Object.fromEntries(up.map((w) => [w.column, w]));
  assert.strictEqual(by.dnc.value, true); assert.strictEqual(by.dnc.input, 'RAW');
  assert.strictEqual(by.warmth_1_5.value, 3); assert.strictEqual(by.warmth_1_5.input, 'RAW');
  assert.strictEqual(by.next_action_due.value, '2026-12-01 09:00:00'); assert.strictEqual(by.next_action_due.kind, 'date');
  assert.throws(() => T.planInsert(st, [{ handle: 'm', dnc: 'TRUE' }]), T.InvalidValue);
  assert.throws(() => T.planUpdate(st, 'clara', { dnc: 'TRUE' }), T.InvalidValue);
  assert.throws(() => T.planUpdate(st, 'clara', { warmth_1_5: '3' }), T.InvalidValue);
  assert.throws(() => T.planUpdate(st, 'clara', { next_action_due: 'soon' }), T.InvalidValue);
  assert.throws(() => T.planUpdate(st, 'clara', { next_action: new Date() }), T.InvalidValue);
});

test('apply: dnc:true on insert lands as a real boolean, and insert/update cells have the same types; both verify', async () => {
  const f = mk();
  const fields = { dnc: true, zoom_link_sent: false, warmth_1_5: 4, next_action_due: '2026-12-01 09:00', first_seen: '2026-11-27' };
  const r1 = await go(f, { batch_id: 't1', ops: [{ op: 'insert', ticket: { handle: 'newbie', stage: '0-New', ...fields } }] });
  assert.strictEqual(r1.code, 0, r1.err.join('\n'));
  const r2 = await go(f, { batch_id: 't2', ops: [{ op: 'update', handle: 'clara', fields }] });
  assert.strictEqual(r2.code, 0, r2.err.join('\n'));
  assert.strictEqual(cellOf(f, 'newbie', 'dnc'), true, 'excludeSet_/recomputeAll test === true');
  for (const k of Object.keys(fields)) {
    assert.strictEqual(typeof cellOf(f, 'newbie', k), typeof cellOf(f, 'clara', k), `${k}: insert and update typed alike`);
    assert.strictEqual(cellOf(f, 'newbie', k), cellOf(f, 'clara', k), `${k}: same value`);
  }
  assert.strictEqual(cellOf(f, 'clara', 'next_action_due'), T.serial('2026-12-01 09:00:00'));
});

test('apply: string "TRUE" for dnc exits 2 before anything is written', async () => {
  const f = mk();
  const { code, err } = await go(f, { batch_id: 't3', ops: [{ op: 'insert', ticket: { handle: 'x', dnc: 'TRUE' } }] });
  assert.strictEqual(code, 2);
  assert.match(err.join('\n'), /dnc/);
  assert.ok(!f.calls.some((c) => c.op === 'batchUpdate' || c.op === 'batchUpdateValues'));
});

test('expect: HH:mm date expect is normalised, and false matches a blank checkbox', async () => {
  const f = mk([row({ handle: 'clara', stage: '3-Replied' })]);
  const a = await go(f, { batch_id: 'e1', ops: [{ op: 'update', handle: 'clara', fields: { next_action_due: '2026-12-01 09:00', dnc: true }, expect: { dnc: false } }] });
  assert.strictEqual(a.code, 0, a.err.join('\n'));
  const b = await go(f, { batch_id: 'e2', ops: [{ op: 'update', handle: 'clara', fields: { next_action_due: '2026-12-02' }, expect: { next_action_due: '2026-12-01 09:00' } }] });
  assert.strictEqual(b.code, 0, b.err.join('\n'));
});
