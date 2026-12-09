const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('../03_sheet/sheets/apply');
const { validateBatch } = require('../03_sheet/sheets/batch-schema');
const S = require('../03_sheet/sheets/schema');
const tabs = require('../03_sheet/sheets/tabs');
const T = require('../03_sheet/sheets/tickets');
const { createFakeSheet } = require('./helpers/fake-sheet');

const NOW = new Date('2026-11-27T10:00:00Z'); // Dublin 10:00:00 (GMT)
function mk(extra = {}) {
  const init = {
    Tickets: [S.TICKET_COLUMNS.slice()],
    Exclude: [['handle', 'reason', 'added_on']],
    Config: [['SETTING', 'VALUE', 'NOTES'], ['recompute_requested', false, 'x']],
    SystemLog: [S.NEW_TABS.SystemLog],
    PriorityList: [S.NEW_TABS.PriorityList],
    DailyCounts: [S.NEW_TABS.DailyCounts],
    Sends: [S.NEW_TABS.Sends],
    Templates: [S.NEW_TABS.Templates],
    ...extra,
  };
  return createFakeSheet(init);
}
async function go(fake, batch, extra = []) {
  const out = [];
  const err = [];
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-')), 'b.json');
  fs.writeFileSync(p, JSON.stringify(batch));
  const code = await run([p, ...extra], { client: fake.client, out: (s) => out.push(s), err: (s) => err.push(s), now: () => NOW });
  return { code, out, err };
}
const writes = (f) => f.calls.filter((c) => c.op === 'batchUpdateValues' || c.op === 'batchUpdate');
const send = (o = {}) => ({ send_id: 's_0001', sent_at: '2026-11-27 09:00:00', handle: 'bea', template_id: 't_kill', kind: 'killshot', match: 'full', source: 'nightly', ...o });
const tpl = (o = {}) => ({ template_id: 't_kill', kind: 'killshot', msg_1: 'Hi NAME, loved your reel', msg_2: 'Fancy a chat?', active: true, created_by: 'edgar', ...o });
const batch = (...ops) => ({ batch_id: 'b-t', ops });
const errs = (...ops) => validateBatch(batch(...ops)).join('\n');

test('sends validation: required fields, enums, dates, duplicates', () => {
  assert.deepStrictEqual(validateBatch(batch({ op: 'sends', rows: [send()] })), []);
  const { send_id, ...noId } = send();
  assert.match(errs({ op: 'sends', rows: [noId] }), /send_id/);
  const { template_id, ...noTpl } = send();
  assert.match(errs({ op: 'sends', rows: [noTpl] }), /template_id/);
  const { source, ...noSrc } = send();
  assert.match(errs({ op: 'sends', rows: [noSrc] }), /source/);
  assert.match(errs({ op: 'sends', rows: [send({ kind: 'dm' })] }), /kind/);
  assert.match(errs({ op: 'sends', rows: [send({ match: 'maybe' })] }), /match/);
  assert.match(errs({ op: 'sends', rows: [send({ source: 'cron' })] }), /source/);
  assert.match(errs({ op: 'sends', rows: [send({ sent_at: 'yesterday' })] }), /sent_at/);
  assert.match(errs({ op: 'sends', rows: [send({ bogus: 1 })] }), /unknown Sends column/);
  assert.match(errs({ op: 'sends', rows: [send({ kind: 'welcome', post_id: 'p1' })] }), /post_id/);
  assert.match(errs({ op: 'sends', rows: [send(), send()] }), /duplicate send_id/);
  assert.match(errs({ op: 'sends', rows: [send()] }, { op: 'sends', rows: [send()] }), /duplicate send_id/);
  assert.deepStrictEqual(validateBatch(batch({ op: 'sends', rows: [send({ kind: 'welcome', post_id: '' })] })), []);
});

test('sends precheck: existing send_id exits 2 and writes nothing', async () => {
  const f = mk();
  f.rows('Sends').push(['s_0001', 44162.375, 'bea', 't_kill', 'killshot', '', 'full', '', '', 'nightly']);
  const { code, err } = await go(f, batch({ op: 'sends', rows: [send()] }), ['--apply']);
  assert.strictEqual(code, 2);
  assert.match(err.join('\n'), /Sends already has send_id s_0001/);
  assert.strictEqual(writes(f).length, 0);
});

test('sends apply: rows land with a normalised sent_at and verify', async () => {
  const f = mk();
  const { code, err } = await go(f, batch({ op: 'sends', rows: [send({ sent_at: '2026-11-27 09:00' })] }), ['--apply']);
  assert.strictEqual(code, 0, err.join('\n'));
  assert.strictEqual(f.rows('Sends')[1][0], 's_0001');
  assert.strictEqual(f.rows('Sends')[1][1], T.serial('2026-11-27 09:00:00'));
});

test('templates validation', () => {
  assert.deepStrictEqual(validateBatch(batch({ op: 'templates', rows: [tpl(), tpl({ template_id: 't_w', kind: 'welcome' })] })), []);
  assert.deepStrictEqual(validateBatch(batch({ op: 'templates', rows: [tpl({ msg_3: 'third' })] })), []);
  assert.match(errs({ op: 'templates', rows: [tpl({ msg_2: '' })] }), /msg_2/);
  const { msg_2, ...one } = tpl();
  assert.match(errs({ op: 'templates', rows: [one] }), /msg_2/);
  assert.match(errs({ op: 'templates', rows: [tpl({ kind: 'welcome', msg_3: 'x' })] }), /msg_3/);
  assert.match(errs({ op: 'templates', rows: [tpl({ kind: 'welcome', post_id: 'p1' })] }), /post_id/);
  assert.match(errs({ op: 'templates', rows: [tpl({ msg_1: 'NAME and NAME' })] }), /NAME/);
  for (const bad of ['{name}', '{NAME}', '[NAME]', '<NAME>', '[Name]']) {
    assert.match(errs({ op: 'templates', rows: [tpl({ msg_1: `Hi ${bad}` })] }), /use bare NAME/, bad);
  }
  assert.match(errs({ op: 'templates', rows: [tpl({ active: 'yes' })] }), /active/);
  assert.match(errs({ op: 'templates', rows: [tpl({ created_by: ' ' })] }), /created_by/);
  assert.match(errs({ op: 'templates', rows: [tpl({ created_at: '2026-11-27' })] }), /created_at/);
  assert.match(errs({ op: 'templates', rows: [tpl({ template_id: '' })] }), /template_id/);
  assert.match(errs({ op: 'templates', rows: [tpl(), tpl()] }), /duplicate template_id/);
});

test('templates apply: insert sets created_at; update keeps it', async () => {
  const f = mk();
  let r = await go(f, batch({ op: 'templates', rows: [tpl()] }), ['--apply']);
  assert.strictEqual(r.code, 0, r.err.join('\n'));
  const H = S.NEW_TABS.Templates;
  const row = () => f.rows('Templates')[1];
  assert.strictEqual(row()[H.indexOf('created_at')], T.serial('2026-11-27 10:00:00'));
  assert.strictEqual(row()[H.indexOf('active')], true);
  f.rows('Templates')[1][H.indexOf('created_at')] = 1; // prove it is not rewritten
  r = await go(f, { batch_id: 'b-t2', ops: [{ op: 'templates', rows: [tpl({ msg_1: 'New NAME text', msg_3: 'bonus', active: false })] }] }, ['--apply']);
  assert.strictEqual(r.code, 0, r.err.join('\n'));
  assert.strictEqual(f.rows('Templates').length, 2);
  assert.strictEqual(row()[H.indexOf('msg_1')], 'New NAME text');
  assert.strictEqual(row()[H.indexOf('msg_3')], 'bonus');
  assert.strictEqual(row()[H.indexOf('active')], false);
  assert.strictEqual(row()[H.indexOf('created_at')], 1);
});

const SH = S.NEW_TABS.Sends;
const sendsRow = (id, match) => {
  const r = new Array(SH.length).fill('');
  r[0] = id; r[1] = 46000.5; r[2] = 'bea'; r[3] = 't'; r[4] = 'killshot';
  r[SH.indexOf('match')] = match; r[SH.indexOf('source')] = 'nightly';
  return r;
};

test('dry-run lines', async () => {
  const f = mk();
  f.rows('Sends').push(sendsRow('s_0001', 'partial'));
  const r = await go(f, batch({ op: 'templates', rows: [tpl(), tpl({ template_id: 't2' })] }, { op: 'sends_review', send_id: 's_0001', decision: 'confirm', by: 'coach' }));
  assert.strictEqual(r.code, 0, r.err.join('\n'));
  assert.ok(r.out.includes('TEMPLATES 2'));
  assert.ok(r.out.includes('SENDS_REVIEW s_0001 confirm'));
  assert.strictEqual(writes(f).length, 0);
});

test('sends_review validation', () => {
  assert.match(errs({ op: 'sends_review', send_id: '', decision: 'confirm', by: 'x' }), /send_id/);
  assert.match(errs({ op: 'sends_review', send_id: 's', decision: 'maybe', by: 'x' }), /decision/);
  assert.match(errs({ op: 'sends_review', send_id: 's', decision: 'reject', by: '' }), /by/);
  assert.match(errs({ op: 'sends_review', send_id: 's', decision: 'reject', by: 'x' }, { op: 'sends_review', send_id: 's', decision: 'confirm', by: 'x' }), /duplicate/);
});

test('sends_review confirm and reject', async () => {
  const f = mk();
  f.rows('Sends').push(sendsRow('s_1', 'partial'), sendsRow('s_2', 'partial'));
  const r = await go(f, batch({ op: 'sends_review', send_id: 's_1', decision: 'confirm', by: 'coach' }, { op: 'sends_review', send_id: 's_2', decision: 'reject', by: 'coach' }), ['--apply']);
  assert.strictEqual(r.code, 0, r.err.join('\n'));
  const m = SH.indexOf('match');
  const rb = SH.indexOf('reviewed_by');
  assert.deepStrictEqual([f.rows('Sends')[1][m], f.rows('Sends')[1][rb]], ['partial', 'coach']);
  assert.deepStrictEqual([f.rows('Sends')[2][m], f.rows('Sends')[2][rb]], ['rejected', 'coach']);
});

test('sends_review precheck: unknown id or non-partial row exits 2, nothing written', async () => {
  const f = mk();
  f.rows('Sends').push(sendsRow('s_full', 'full'));
  for (const id of ['s_nope', 's_full']) {
    const r = await go(f, batch({ op: 'sends_review', send_id: id, decision: 'confirm', by: 'coach' }), ['--apply']);
    assert.strictEqual(r.code, 2, id);
  }
  assert.strictEqual(writes(f).length, 0);
});

test('precheck reads Sends once for sends and sends_review together', async () => {
  const f = mk();
  f.rows('Sends').push(sendsRow('s_1', 'partial'));
  await go(f, batch({ op: 'sends', rows: [send()] }, { op: 'sends_review', send_id: 's_1', decision: 'confirm', by: 'x' }));
  const reads = f.calls.filter((c) => c.op === 'batchGet' && c.ranges.some((x) => x === 'Sends!A1:Z'));
  assert.strictEqual(reads.length, 1);
});

test('upsert mustExist: no hit throws and writes nothing', async () => {
  const f = mk();
  await assert.rejects(() => tabs.upsert(f.client, 'Sends', ['send_id'], { send_id: 'zz', match: 'rejected' }, { mustExist: true }), tabs.TabError);
  assert.strictEqual(writes(f).length, 0);
});

test('padded send_id is refused by validation, so a replay cannot append twice', async () => {
  assert.match(errs({ op: 'sends', rows: [send({ send_id: ' s_1' })] }), /send_id has surrounding whitespace/);
  assert.match(errs({ op: 'templates', rows: [tpl({ template_id: 't ' })] }), /template_id has surrounding whitespace/);
  const f = mk();
  const first = await go(f, { batch_id: 'pad1', ops: [{ op: 'sends', rows: [send({ send_id: 's_1' })] }] }, ['--apply']);
  assert.strictEqual(first.code, 0, first.err.join('\n'));
  const second = await go(f, { batch_id: 'pad2', ops: [{ op: 'sends', rows: [send({ send_id: ' s_1' })] }] }, ['--apply']);
  assert.strictEqual(second.code, 2);
  const third = await go(f, { batch_id: 'pad3', ops: [{ op: 'sends', rows: [send({ send_id: 's_1' })] }] }, ['--apply']);
  assert.strictEqual(third.code, 2);
  assert.match(third.err.join('\n'), /Sends already has send_id s_1/);
  assert.strictEqual(f.rows('Sends').length, 2);
});

test('templates op failing on a later row is partial, names the landed row, not in the remainder', async () => {
  const f = mk();
  let appends = 0;
  f.hooks.beforeStructural = (reqs) => {
    if (reqs[0].appendCells && reqs[0].appendCells.sheetId === f.sheetId('Templates') && ++appends === 2) throw Object.assign(new Error('HTTP 400 bad'), { status: 400 });
  };
  const b = batch({ op: 'templates', rows: [tpl({ template_id: 't_a' }), tpl({ template_id: 't_b' })] });
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-')), 'b.json');
  fs.writeFileSync(p, JSON.stringify(b));
  const err = [];
  const code = await run([p, '--apply'], { client: f.client, out: () => {}, err: (s) => err.push(s), now: () => NOW });
  const text = err.join('\n');
  assert.strictEqual(code, 3);
  assert.match(text, /Partial or unknown outcome \(1\):\n {2}op 0 templates: rows landed: t_a; t_b not written/);
  assert.match(text, /Not landed \(0\)/);
  assert.ok(!fs.existsSync(p.replace(/\.json$/, '.remainder.json')), 'no remainder holds the partial op');
  assert.strictEqual(f.rows('Templates').length, 2);
  assert.strictEqual(f.rows('Config')[1][1], true, 'recompute_requested set');
});

test('templates read failing on a later row after a landed row is partial, not in the remainder', async () => {
  const f = mk();
  let armed = false;
  f.hooks.afterStructural = () => { armed = true; }; // row 1 landed
  const orig = f.client.batchGet;
  f.client.batchGet = async (ranges, ro) => {
    if (armed && ranges.some((r) => r.startsWith('Templates!'))) throw Object.assign(new Error('HTTP 429 slow down'), { status: 429 });
    return orig(ranges, ro);
  };
  const b = batch({ op: 'templates', rows: [tpl({ template_id: 't_a' }), tpl({ template_id: 't_b' })] });
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-')), 'b.json');
  fs.writeFileSync(p, JSON.stringify(b));
  const err = [];
  const code = await run([p, '--apply'], { client: f.client, out: () => {}, err: (s) => err.push(s), now: () => NOW });
  const text = err.join('\n');
  assert.strictEqual(code, 3);
  assert.match(text, /Partial or unknown outcome \(1\):\n {2}op 0 templates: rows landed: t_a; t_b not written/);
  assert.ok(!fs.existsSync(p.replace(/\.json$/, '.remainder.json')), 'no remainder holds the partial op');
  assert.strictEqual(f.rows('Templates').length, 2);
  assert.strictEqual(f.rows('Config')[1][1], true, 'recompute_requested set');
});

// ---- C1: one Sends row per (handle, template_id); I2: a stale match batch is refused ----
const { sendsFingerprint } = require('../03_sheet/sheets/batch-schema');
const sendsRowFor = (id, handle, tid, match) => {
  const r = sendsRow(id, match);
  r[SH.indexOf('handle')] = handle; r[SH.indexOf('template_id')] = tid;
  return r;
};

test('C1 sends precheck: a later-day re-send of the same (handle, template_id) is refused in dry-run and --apply', async () => {
  // P1: day A and day B batches planned before either applied; A lands, B must be refused.
  const f = mk();
  const a = await go(f, { batch_id: 'b-day-a', ops: [{ op: 'sends', rows: [send({ send_id: 's_a', handle: 'ann', sent_at: '2026-11-26 10:00:00' })] }] }, ['--apply']);
  assert.strictEqual(a.code, 0, a.err.join('\n'));
  const before = f.rows('Sends').length;
  const bBatch = { batch_id: 'b-day-b', ops: [{ op: 'sends', rows: [send({ send_id: 's_b', handle: '@Ann', sent_at: '2026-11-27 10:00:00' })] }] };
  for (const mode of [[], ['--apply']]) {
    const nw = writes(f).length;
    const r = await go(f, bBatch, mode);
    assert.strictEqual(r.code, 2, `mode ${mode}`);
    assert.match(r.err.join('\n'), /Sends already has ann \/ t_kill \(send_id s_a\)/);
    assert.strictEqual(writes(f).length, nw);
  }
  assert.strictEqual(f.rows('Sends').length, before);
});

test('C1 sends precheck: a batch repeating a (handle, template_id) is refused, also across sends ops', async () => {
  const f = mk();
  const one = await go(f, batch({ op: 'sends', rows: [send({ send_id: 's_1' }), send({ send_id: 's_2', handle: 'BEA' })] }));
  assert.strictEqual(one.code, 2);
  assert.match(one.err.join('\n'), /batch repeats bea \/ t_kill/);
  const two = await go(f, batch({ op: 'sends', rows: [send({ send_id: 's_1' })] }, { op: 'sends', rows: [send({ send_id: 's_2' })] }), ['--apply']);
  assert.strictEqual(two.code, 2);
  assert.match(two.err.join('\n'), /batch repeats bea \/ t_kill/);
  assert.strictEqual(writes(f).length, 0);
});

test('C1 sends precheck: an existing rejected row does not block a new row for the same pair', async () => {
  const f = mk();
  f.rows('Sends').push(sendsRowFor('s_old', 'bea', 't_kill', 'rejected'));
  const r = await go(f, batch({ op: 'sends', rows: [send({ send_id: 's_new' })] }), ['--apply']);
  assert.strictEqual(r.code, 0, r.err.join('\n'));
  assert.strictEqual(f.rows('Sends').length, 3);
});

test('I2 sendsFingerprint: send_id|match|reviewed_by lines, sorted, sha1, 16 hex, order-independent, review state counts', () => {
  const r = (send_id, match = 'full', reviewed_by = '') => ({ send_id, match, reviewed_by });
  const a = sendsFingerprint([r('s_b'), r('s_a', 'partial')]);
  assert.match(a, /^[0-9a-f]{16}$/);
  assert.strictEqual(a, sendsFingerprint([r('s_a', ' partial '), r('s_b')]));
  assert.strictEqual(a, sendsFingerprint([r('s_a', 'partial'), r(' '), r('s_b')]), 'blank send_id rows are skipped');
  assert.notStrictEqual(a, sendsFingerprint([r('s_a', 'partial')]));
  assert.notStrictEqual(a, sendsFingerprint([r('s_b'), r('s_a', 'partial', 'Edgar')]), 'a confirm changes it');
  assert.notStrictEqual(a, sendsFingerprint([r('s_b'), r('s_a', 'rejected', 'Edgar')]), 'a reject changes it');
});

test('I2 expect_sends validation: optional, shape-checked', () => {
  const ok = { batch_id: 'b', expect_sends: { rows: 0, hash: sendsFingerprint([]) }, ops: [{ op: 'daily_counts', date: '2026-11-27', welcome_dms: 0, killshots: 0, call_bookings: 0, source: 'nightly' }] };
  assert.deepStrictEqual(validateBatch(ok), []);
  for (const bad of [{ rows: -1, hash: 'aaaaaaaaaaaaaaaa' }, { rows: 1.5, hash: 'aaaaaaaaaaaaaaaa' }, { rows: 1, hash: 'xyz' }, { rows: 1 }, 'x', null]) {
    assert.match(validateBatch({ ...ok, expect_sends: bad }).join('\n'), /expect_sends/, JSON.stringify(bad));
  }
});

const countsOp = (o = {}) => ({ op: 'daily_counts', date: '2026-11-27', welcome_dms: 1, killshots: 0, call_bookings: 0, source: 'nightly', ...o });
// The rows these tests put in Sends are match 'full' with a blank reviewed_by (sendsRowFor).
const expectFor = (ids) => ({ rows: ids.length, hash: sendsFingerprint(ids.map((send_id) => ({ send_id, match: 'full', reviewed_by: '' }))) });

test('I2 expect_sends: a stale batch (Sends changed since planning) is refused in dry-run and --apply, nothing written', async () => {
  const f = mk();
  f.rows('Sends').push(sendsRowFor('s_1', 'ann', 't_wel', 'full'));
  const b = { batch_id: 'b-stale', expect_sends: expectFor(['s_1']), ops: [countsOp()] };
  f.rows('Sends').push(sendsRowFor('s_2', 'jo', 't_wel', 'full')); // a re-run batch landed first
  for (const mode of [[], ['--apply']]) {
    const r = await go(f, b, mode);
    assert.strictEqual(r.code, 2, `mode ${mode}`);
    assert.match(r.err.join('\n'), /Sends changed since this batch was planned \(expected 1 rows, found 2\); re-run match\.js to rebuild it/);
  }
  // same count, different ids
  const c = { batch_id: 'b-stale2', expect_sends: expectFor(['s_1', 's_9']), ops: [countsOp()] };
  const r2 = await go(f, c, ['--apply']);
  assert.strictEqual(r2.code, 2);
  assert.match(r2.err.join('\n'), /expected 2 rows, found 2/);
  assert.strictEqual(writes(f).length, 0);
});

test('I2 expect_sends: a fresh batch passes; a batch without the field is unaffected', async () => {
  const f = mk();
  f.rows('Sends').push(sendsRowFor('s_1', 'ann', 't_wel', 'full'), ['', '', '', '', '', '', '', '', '', '']);
  const fresh = await go(f, { batch_id: 'b-fresh', expect_sends: expectFor(['s_1']), ops: [countsOp()] }, ['--apply']);
  assert.strictEqual(fresh.code, 0, fresh.err.join('\n'));
  f.rows('Sends').push(sendsRowFor('s_2', 'jo', 't_wel', 'full'));
  const plain = await go(f, { batch_id: 'b-plain', ops: [countsOp({ welcome_dms: 2 })] }, ['--apply']);
  assert.strictEqual(plain.code, 0, plain.err.join('\n'));
});

test('I2 expect_sends: the remainder after an exit 3 keeps the field', async () => {
  const f = mk();
  f.hooks.beforeStructural = (reqs) => {
    if (JSON.stringify(reqs).includes(`"sheetId":${f.sheetId('DailyCounts')},`)) throw Object.assign(new Error('HTTP 400 bad'), { status: 400 });
  };
  f.hooks.beforeValuesWrite = (data) => { if (data.some((d) => /^'?DailyCounts/.test(d.range))) throw Object.assign(new Error('HTTP 400 bad'), { status: 400 }); };
  const exp = expectFor([]);
  const b = { batch_id: 'b-rem', expect_sends: exp, ops: [{ op: 'sends', rows: [send()] }, countsOp()] };
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-')), 'b.json');
  fs.writeFileSync(p, JSON.stringify(b));
  const code = await run([p, '--apply'], { client: f.client, out: () => {}, err: () => {}, now: () => NOW });
  assert.strictEqual(code, 3);
  const rem = JSON.parse(fs.readFileSync(p.replace(/\.json$/, '.remainder.json'), 'utf8'));
  assert.deepStrictEqual(rem.expect_sends, exp);
  assert.deepStrictEqual(rem.ops.map((o) => o.op), ['daily_counts']);
});
