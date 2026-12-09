const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('../03_sheet/sheets/apply');
const { validateBatch } = require('../03_sheet/sheets/batch-schema');
const S = require('../03_sheet/sheets/schema');
const { createFakeSheet } = require('./helpers/fake-sheet');
const { serialToStamp } = require('../03_sheet/sheets/time');

function mk() {
  return createFakeSheet({
    Tickets: [S.TICKET_COLUMNS.slice()],
    Config: [['SETTING', 'VALUE', 'NOTES'], ['recompute_requested', false, 'x']],
    SystemLog: [S.NEW_TABS.SystemLog],
    Weekly: [S.NEW_TABS.Weekly],
  });
}
async function go(fake, batch, extra = []) {
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'weekly-')), 'b.json');
  fs.writeFileSync(p, JSON.stringify(batch));
  const out = [];
  const err = [];
  const code = await run([p, ...extra], { client: fake.client, out: (s) => out.push(s), err: (s) => err.push(s), now: () => new Date('2026-12-04T06:00:00Z') });
  return { code, out, err };
}
const op = (o = {}) => ({ op: 'weekly', week_start: '2026-11-27', week_end: '2026-12-03', sections: { script: 'S1', on_screen: 'O1', figures: 'F1' }, ...o });
const errs = (o) => validateBatch({ batch_id: 'x', ops: [op(o)] }).join('\n');
const W = (c) => S.NEW_TABS.Weekly.indexOf(c);

test('weekly op: a valid op passes validation', () => {
  assert.strictEqual(errs(), '');
});

test('weekly op: week_start must be a Friday and week_end start + 6', () => {
  assert.match(errs({ week_start: '2026-11-28', week_end: '2026-12-04' }), /Friday/);
  assert.match(errs({ week_end: '2026-12-02' }), /week_end/);
});

test('weekly op: every section is a string under 45,000 chars', () => {
  assert.match(errs({ sections: { script: 'S', on_screen: 'O' } }), /figures/);
  assert.match(errs({ sections: { script: 1, on_screen: 'O', figures: 'F' } }), /script/);
  assert.match(errs({ sections: { script: 'x'.repeat(45001), on_screen: 'O', figures: 'F' } }), /45,000|45000/);
});

test('weekly op: apply writes three rows, one per section', async () => {
  const f = mk();
  const { code, err } = await go(f, { batch_id: 'batch-20261204-060000-weekly', ops: [op()] }, ['--apply']);
  assert.strictEqual(code, 0, err.join('\n'));
  const rows = f.rows('Weekly').slice(1);
  assert.strictEqual(rows.length, 3);
  assert.deepStrictEqual(rows.map((r) => r[W('section')]).sort(), ['figures', 'on_screen', 'script']);
  const script = rows.find((r) => r[W('section')] === 'script');
  const day = (v) => (typeof v === 'number' ? serialToStamp(v).slice(0, 10) : v); // the Sheet stores dates as serials
  assert.strictEqual(day(script[W('week_start')]), '2026-11-27');
  assert.strictEqual(day(script[W('week_end')]), '2026-12-03');
  assert.strictEqual(script[W('body_md')], 'S1');
});

test('weekly op: a second apply for the same week replaces the text', async () => {
  const f = mk();
  await go(f, { batch_id: 'batch-20261204-060000-weekly', ops: [op()] }, ['--apply']);
  const { code, err } = await go(f, { batch_id: 'batch-20261204-070000-weekly', ops: [op({ sections: { script: 'S2', on_screen: 'O2', figures: 'F2' } })] }, ['--apply']);
  assert.strictEqual(code, 0, err.join('\n'));
  const rows = f.rows('Weekly').slice(1);
  assert.strictEqual(rows.length, 3);
  assert.strictEqual(rows.find((r) => r[W('section')] === 'script')[W('body_md')], 'S2');
});

test('weekly op: the same batch_id cannot be applied twice', async () => {
  const f = mk();
  await go(f, { batch_id: 'batch-20261204-060000-weekly', ops: [op()] }, ['--apply']);
  const { code } = await go(f, { batch_id: 'batch-20261204-060000-weekly', ops: [op()] }, ['--apply']);
  assert.strictEqual(code, 2);
});

test('weekly op: the dry-run names the week and writes nothing', async () => {
  const f = mk();
  const { code, out } = await go(f, { batch_id: 'batch-20261204-060000-weekly', ops: [op()] });
  assert.strictEqual(code, 0);
  assert.match(out.join('\n'), /WEEKLY 2026-11-27/);
  assert.strictEqual(f.rows('Weekly').length, 1);
});
