const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const S = require('../03_sheet/sheets/schema');
const { validateBatch } = require('../03_sheet/sheets/batch-schema');
const { writeTranscript } = require('./helpers/transcripts');
const B = require('../02_match/calls/booked');

const out = (text, ts) => ({ sender: 'Coach', text, ts });
const inn = (text, ts) => ({ sender: 'lead', text, ts });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'booked-'));

function tickets(list) {
  const header = S.TICKET_COLUMNS.slice();
  const rows = list.map((t) => {
    const r = header.map(() => '');
    r[0] = t.handle;
    r[S.COL.stage - 1] = t.stage || '3-Replied';
    r[S.COL.call_booked_at - 1] = t.call_booked_at || '';
    return r;
  });
  const index = new Map();
  rows.forEach((r, i) => { const k = S.normHandle(r[0]); if (!index.has(k)) index.set(k, []); index.get(k).push(i + 2); });
  return { header, rows, index, provisioned: true };
}

const ASK = 'Send me your email and we can set up the zoom call';
const EMAIL = 'my email is test.lead@example.com';

test('rule a: email after a zoom ask is a booking at the inbound ts', () => {
  const r = B.detectBooking([out(ASK, '2026-11-20T10:00:00Z'), inn(EMAIL, '2026-11-20T11:00:00Z')]);
  assert.deepStrictEqual(r, { ts: '2026-11-20T11:00:00Z', rule: 'a' });
});

test('rule a: phone after "send me your number for the call"', () => {
  const r = B.detectBooking([out('Send me your number for the call', '2026-11-20T10:00:00Z'), inn('087 000 0000', '2026-11-20T10:05:00Z')]);
  assert.strictEqual(r.rule, 'a');
  const r2 = B.detectBooking([out('Send me your number for the call', '2026-11-20T10:00:00Z'), inn('+353 87 000 0000', '2026-11-20T10:05:00Z')]);
  assert.strictEqual(r2.rule, 'a');
});

test('email for the macro guide is not a booking', () => {
  const r = B.detectBooking([out('Send me your email and I will send the macro guide', '2026-11-20T10:00:00Z'), inn(EMAIL, '2026-11-20T11:00:00Z')]);
  assert.strictEqual(r, null);
});

test('email 4 days after the ask is not a booking', () => {
  const r = B.detectBooking([out(ASK, '2026-11-20T10:00:00Z'), inn(EMAIL, '2026-11-24T11:00:00Z')]);
  assert.strictEqual(r, null);
});

test('rule b: outbound "sent you the zoom link" is a booking', () => {
  const r = B.detectBooking([inn('hi', '2026-11-20T10:00:00Z'), out('Just sent you the zoom link', '2026-11-21T10:00:00Z')]);
  assert.deepStrictEqual(r, { ts: '2026-11-21T10:00:00Z', rule: 'b' });
});

test('earliest of a and b wins', () => {
  const m = [out(ASK, '2026-11-20T10:00:00Z'), inn(EMAIL, '2026-11-20T11:00:00Z'), out('I sent you the zoom link', '2026-11-21T10:00:00Z')];
  assert.strictEqual(B.detectBooking(m).rule, 'a');
  const m2 = [out('I sent you the zoom link', '2026-11-19T10:00:00Z'), out(ASK, '2026-11-20T10:00:00Z'), inn(EMAIL, '2026-11-20T11:00:00Z')];
  assert.strictEqual(B.detectBooking(m2).rule, 'b');
});

test('detectBooking result has only ts and rule', () => {
  const r = B.detectBooking([out(ASK, '2026-11-20T10:00:00Z'), inn(EMAIL, '2026-11-20T11:00:00Z')]);
  assert.deepStrictEqual(Object.keys(r), ['ts', 'rule']);
});

const MSGS = [out(ASK, '2026-11-20T10:00:00Z'), inn(EMAIL, '2026-11-20T11:00:00Z')];
const DAYS = new Set(['2026-11-20']);

test('planBookings never overwrites a filled call_booked_at', () => {
  const r = B.planBookings({ tickets: tickets([{ handle: 'a', call_booked_at: '2026-11-01 10:00:00' }]), messagesByHandle: { a: MSGS }, days: DAYS, mode: 'live' });
  assert.strictEqual(r.ops.length, 0);
  assert.strictEqual(r.stats.skippedFilled, 1);
});

test('planBookings never moves 7-Call Done or 8-Client', () => {
  for (const stage of ['7-Call Done', '8-Client']) {
    const r = B.planBookings({ tickets: tickets([{ handle: 'a', stage }]), messagesByHandle: { a: MSGS }, days: DAYS, mode: 'live' });
    const up = r.ops.find((o) => o.op === 'update');
    assert.ok(up.fields.call_booked_at);
    assert.strictEqual(up.fields.stage, undefined);
  }
});

test('planBookings moves 10-Lost to 6-Call Booked', () => {
  const r = B.planBookings({ tickets: tickets([{ handle: 'a', stage: '10-Lost' }]), messagesByHandle: { a: MSGS }, days: DAYS, mode: 'live' });
  const up = r.ops.find((o) => o.op === 'update');
  assert.strictEqual(up.fields.stage, '6-Call Booked');
  assert.strictEqual(up.fields.zoom_link_sent, true);
  assert.strictEqual(up.fields.call_booked_at, '2026-11-20 11:00:00');
  assert.deepStrictEqual(up.expect, { call_booked_at: '' });
  const note = r.ops.find((o) => o.op === 'note');
  assert.strictEqual(note.text, 'Call booked 2026-11-20 (contact details given in DMs)');
  assert.strictEqual(r.stats.staged, 1);
  assert.strictEqual(r.stats.byMonth['2026-11'], 1);
});

test('live mode ignores bookings outside days', () => {
  const r = B.planBookings({ tickets: tickets([{ handle: 'a' }]), messagesByHandle: { a: MSGS }, days: new Set(['2026-11-21']), mode: 'live' });
  assert.strictEqual(r.ops.length, 0);
});

test('backfill mode changes no stage and writes no note', () => {
  const r = B.planBookings({ tickets: tickets([{ handle: 'a', stage: '10-Lost' }]), messagesByHandle: { a: MSGS }, days: new Set(), mode: 'backfill' });
  assert.strictEqual(r.ops.length, 1);
  assert.deepStrictEqual(Object.keys(r.ops[0].fields).sort(), ['call_booked_at', 'zoom_link_sent']);
});

test('no op, stat or batch file contains the email or number', async () => {
  const root = tmp();
  const batchesDir = tmp();
  writeTranscript(root, 'a', [out('Send me your number for the call', '2026-11-20T10:00:00Z'), inn('087 000 0000 or test.lead@example.com', '2026-11-20T10:05:00Z')]);
  const res = await B.buildBookedBatch({ client: {}, root, days: ['2026-11-20'], mode: 'live', now: Date.parse('2026-11-21T09:00:00Z'), write: true, seenFile: path.join(tmp(), 's.json'), batchesDir, loadTickets: async () => tickets([{ handle: 'a' }]) });
  assert.ok(res.file);
  assert.ok(path.basename(res.file).endsWith('-call_booked.json'));
  const raw = fs.readFileSync(res.file, 'utf8') + JSON.stringify(res.stats);
  assert.ok(!raw.includes('example.com') && !raw.includes('000 0000'));
  const batch = JSON.parse(fs.readFileSync(res.file, 'utf8'));
  assert.deepStrictEqual(validateBatch(batch), []);
});

test('buildBookedBatch returns file null with no ops', async () => {
  const res = await B.buildBookedBatch({ client: {}, root: tmp(), days: ['2026-11-20'], mode: 'live', now: Date.now(), write: true, seenFile: path.join(tmp(), 's.json'), batchesDir: tmp(), loadTickets: async () => tickets([{ handle: 'a' }]) });
  assert.strictEqual(res.file, null);
});

test('rule b: guide, recipe and post links are not bookings', () => {
  for (const t of ['Here is the link to the guide', "I've sent you the link to the recipe", 'Sent the link to the post, have a look', "here's the link", 'link below']) {
    assert.strictEqual(B.detectBooking([inn('hi', '2026-11-20T10:00:00Z'), out(t, '2026-11-21T10:00:00Z')]), null, t);
  }
});

test('a guide ask is not a booking ask', () => {
  const r = B.detectBooking([out("send me your email and I'll send you the link to the guide", '2026-11-20T10:00:00Z'), inn(EMAIL, '2026-11-20T11:00:00Z')]);
  assert.strictEqual(r, null);
  const r2 = B.detectBooking([out('send me your email and the link', '2026-11-20T10:00:00Z'), inn(EMAIL, '2026-11-20T11:00:00Z')]);
  assert.strictEqual(r2, null);
});

const NOW = Date.parse('2026-11-29T12:00:00Z');
const seenPath = () => path.join(tmp(), 's.json');
const t6 = (...hs) => tickets(hs.map((h) => ({ handle: h, stage: '6-Call Booked' })));

test('planManualStage first run baselines, emits nothing and never writes', () => {
  const seenFile = seenPath();
  const r = B.planManualStage({ tickets: tickets([{ handle: 'a', stage: '6-Call Booked' }, { handle: 'b' }]), seenFile, now: 0 });
  assert.deepStrictEqual(r.ops, []);
  assert.strictEqual(r.baselined, 1);
  assert.deepStrictEqual(r.next, { a: { state: 'baseline' } });
  assert.ok(!fs.existsSync(seenFile));
});

test('planManualStage stamps a newly seen stage-6 ticket with first_seen_at, never a baseline one', () => {
  const seenFile = seenPath();
  B.writeSeen(seenFile, { a: { state: 'baseline' } });
  const r = B.planManualStage({ tickets: t6('a', 'c'), seenFile, now: NOW });
  assert.strictEqual(r.ops.length, 1);
  assert.strictEqual(r.ops[0].handle, 'c');
  assert.strictEqual(r.ops[0].fields.call_booked_at, '2026-11-29 12:00:00');
  assert.deepStrictEqual(r.ops[0].expect, { call_booked_at: '' });
  assert.deepStrictEqual(r.next.c, { state: 'seen', first_seen_at: '2026-11-29 12:00:00' });
});

test('planManualStage re-emits with the stored first_seen_at until call_booked_at is filled', () => {
  const seenFile = seenPath();
  B.writeSeen(seenFile, { c: { state: 'seen', first_seen_at: '2026-11-28 09:00:00' } });
  const r = B.planManualStage({ tickets: t6('c'), seenFile, now: NOW });
  assert.strictEqual(r.ops.length, 1);
  assert.strictEqual(r.ops[0].fields.call_booked_at, '2026-11-28 09:00:00');
  assert.strictEqual(r.changed, false);
  const filled = tickets([{ handle: 'c', stage: '6-Call Booked', call_booked_at: '2026-11-28 09:00:00' }]);
  assert.strictEqual(B.planManualStage({ tickets: filled, seenFile, now: NOW }).ops.length, 0);
});

test('planManualStage migrates the old array seen file to baseline', () => {
  const seenFile = seenPath();
  fs.writeFileSync(seenFile, JSON.stringify({ handles: ['a'] }));
  const r = B.planManualStage({ tickets: t6('a'), seenFile, now: NOW });
  assert.strictEqual(r.ops.length, 0);
});

test('a writeBatch failure leaves the seen file unchanged; success persists it', async () => {
  const seenFile = seenPath();
  B.writeSeen(seenFile, { a: { state: 'baseline' } });
  const before = fs.readFileSync(seenFile, 'utf8');
  const base = { client: {}, root: tmp(), days: [], mode: 'live', now: NOW, write: true, seenFile, loadTickets: async () => t6('a', 'c') };
  const blocker = path.join(tmp(), 'file');
  fs.writeFileSync(blocker, 'x'); // batchesDir under a regular file: mkdir fails
  await assert.rejects(B.buildBookedBatch({ ...base, batchesDir: path.join(blocker, 'sub') }));
  assert.strictEqual(fs.readFileSync(seenFile, 'utf8'), before);
  const ok = await B.buildBookedBatch({ ...base, batchesDir: tmp() });
  assert.ok(ok.file);
  assert.strictEqual(B.readSeen(seenFile).c.state, 'seen');
});

test('I4: a dry-run (persistSeen false) writes the batch file but never the seen file', async () => {
  const seenFile = seenPath();
  B.writeSeen(seenFile, { a: { state: 'baseline' } });
  const before = fs.readFileSync(seenFile, 'utf8');
  const base = { client: {}, root: tmp(), days: [], mode: 'live', now: NOW, write: true, seenFile, loadTickets: async () => t6('a', 'c'), batchesDir: tmp() };
  const dry = await B.buildBookedBatch({ ...base, persistSeen: false });
  assert.ok(dry.file, 'the batch file is still written for review');
  assert.strictEqual(fs.readFileSync(seenFile, 'utf8'), before);
  // a first run with no seen file must not create the baseline either
  const fresh = path.join(tmp(), 'none.json');
  await B.buildBookedBatch({ ...base, seenFile: fresh, persistSeen: false, batchesDir: tmp() });
  assert.ok(!fs.existsSync(fresh));
  await B.buildBookedBatch({ ...base, persistSeen: true, batchesDir: tmp() });
  assert.strictEqual(B.readSeen(seenFile).c.state, 'seen');
});

test('I4: the seen file is per sheet', () => {
  const t = B.seenFileFor('test');
  const l = B.seenFileFor('live');
  assert.notStrictEqual(t, l);
  assert.match(path.basename(t), /^stage6-seen\.test\.json$/);
  assert.match(path.basename(l), /^stage6-seen\.live\.json$/);
});
