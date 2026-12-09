'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createFakeSheet } = require('./helpers/fake-sheet');
const S = require('../03_sheet/sheets/schema');
const ES = require('../04_whatsapp/whatsapp/end-shift.js');

const OB = S.NEW_TABS.Outbox;
const orow = (o) => OB.map((h) => (o[h] === undefined ? '' : o[h]));
const DEFAULT_COUNTS = { date: 'x', welcome_dms: 4, killshots: 2, call_bookings: 1 };
const ms = (iso) => Date.parse(iso);

function env({ outbox = [], config = [], codes = {}, counts = DEFAULT_COUNTS, readerUp = true, state, sysLog = [], bookedToday = 0, bookedOps = 0 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'es-'));
  const f = createFakeSheet({
    Outbox: [OB.slice(), ...outbox.map(orow)],
    Config: [['SETTING', 'VALUE', 'NOTES'], ...config],
    Sends: [S.NEW_TABS.Sends.slice()],
    SystemLog: [S.NEW_TABS.SystemLog.slice(), ...sysLog],
    Tickets: [S.TICKET_COLUMNS.slice(), ...Array.from({ length: bookedToday }, (_, i) => {
      const r = S.TICKET_COLUMNS.map(() => '');
      r[0] = `h${i}`;
      r[S.COL.call_booked_at - 1] = '2026-11-27 12:00';
      return r;
    })],
  });
  const log = { spawns: [], seq: [], bookedDays: [], matchDays: [], out: [], err: [], ingest: 0 };
  const stderrs = {};
  const approvedPath = path.join(dir, 'gate-approved.json');
  fs.writeFileSync(approvedPath, JSON.stringify({ match: true, outbox: true, call_booked: true }));
  const mk = (name, ops = []) => { const p = path.join(dir, name + '.json'); fs.writeFileSync(p, JSON.stringify({ batch_id: name, ops })); return p; };
  const bookOps = Array.from({ length: bookedOps }, () => ({ op: 'update', handle: 'h', fields: { call_booked_at: '2026-11-27 13:00' } }));
  const deps = {
    client: f.client, sheetId: 'SHEETID', now: ms('2026-11-27T22:00:00Z'),
    out: (s) => log.out.push(s), err: (s) => log.err.push(s),
    batchesDir: path.join(dir, 'batches'), matchingDir: dir, root: dir, seenFile: path.join(dir, 'seen.json'), approvedPath,
    spawn: (cmd, args) => {
      const file = path.basename(args[1], '.json');
      const apply = args.includes('--apply');
      log.spawns.push({ file, apply });
      log.seq.push(`${file}${apply ? ':apply' : ''}`);
      const c = codes[file + (apply ? ':apply' : '')];
      return { status: c === undefined ? 0 : c, stdout: '', stderr: stderrs[file + (apply ? ':apply' : '')] || '' };
    },
    ingest: async () => { log.ingest++; return {}; },
    buildBooked: async ({ days }) => { log.bookedDays.push(...days); return { file: mk('booked', bookOps), stats: { n: 1 }, ops: [] }; },
    matchDays: async (d, days, source, suffix, opts) => { log.matchDays.push({ days, source, suffix, opts });
      log.seq.push('MATCH-PLANNED'); return { file: mk('match'), counts: [{ ...counts, date: days[0] }], rows: [] }; },
    readerState: () => state || { date: '2026-11-27', lossMs: 0, tripped: false, flags: { gap: [] } },
    pauseInfo: () => ({ paused: false }),
    health: async () => readerUp,
  };
  const notices = () => f.rows('Outbox').slice(1).filter((r) => r[OB.indexOf('kind')] === 'notice').map((r) => r[OB.indexOf('body')]);
  const outboxFiles = () => (fs.existsSync(deps.batchesDir)
    ? fs.readdirSync(deps.batchesDir).filter((n) => n.endsWith('-outbox.json')).map((n) => JSON.parse(fs.readFileSync(path.join(deps.batchesDir, n), 'utf8')))
    : []);
  return { f, deps, log, stderrs, notices, outboxFiles, dir };
}

test('end-shift at 00:40 Dublin counts the previous date', async () => {
  const e = env();
  e.deps.now = ms('2026-11-28T00:40:00Z');
  assert.equal(await ES.run(['--apply'], e.deps), 0);
  assert.deepEqual(e.log.bookedDays, ['2026-11-27']);
  assert.deepEqual(e.log.matchDays[0].days, ['2026-11-27']);
});

test('end-shift at 22:00 counts today', async () => {
  const e = env();
  await ES.run(['--apply'], e.deps);
  assert.deepEqual(e.log.matchDays[0].days, ['2026-11-27']);
  assert.equal(e.log.matchDays[0].source, 'end_shift');
  assert.equal(e.log.matchDays[0].suffix, 'end_shift');
});

test('shiftDay uses Dublin time, rolling back before 04:00 (summer too)', () => {
  assert.equal(ES.shiftDay(ms('2026-07-10T02:59:00Z')), '2026-07-09');
  assert.equal(ES.shiftDay(ms('2026-07-10T03:00:00Z')), '2026-07-10');
});

test('bookings land before counts are planned', async () => {
  const e = env();
  await ES.run(['--apply'], e.deps);
  assert.equal(e.log.ingest, 1);
  assert.deepEqual(e.log.seq.slice(0, 5), ['booked', 'booked:apply', 'MATCH-PLANNED', 'match', 'match:apply']);
  assert.equal(e.log.seq.length, 7);
  assert.match(e.log.seq[5], /-outbox$/);
});

test('second run cancels the unsent outbounds row and adds a new one', async () => {
  const e = env({ outbox: [{ outbox_id: 'outbounds-2026-11-27-190000', kind: 'outbounds', recipient: 'coach', body: 'old', status: 'pending' }] });
  await ES.run(['--apply'], e.deps);
  const [b] = e.outboxFiles();
  assert.deepEqual(b.ops[0], { op: 'outbox_cancel', outbox_id: 'outbounds-2026-11-27-190000', expect_status: 'pending' });
  assert.equal(b.ops[1].op, 'outbox');
  assert.match(b.ops[1].row.outbox_id, /^outbounds-2026-11-27-\d{6}$/);
  assert.equal(b.ops[1].row.recipient, 'coach');
  assert.equal(b.ops[1].row.status, 'pending');
  assert.equal(b.ops[1].row.body, 'Thank you for today Coach! Here are the Outbounds for today. Welcome DMs: 4, Killshots: 2, Call Bookings: 1');
  assert.equal(b.ops.length, 2);
});

test('already sent day adds no row', async () => {
  const e = env({ outbox: [{ outbox_id: 'outbounds-2026-11-27-190000', kind: 'outbounds', recipient: 'coach', body: 'old', status: 'sent' }] });
  assert.equal(await ES.run(['--apply'], e.deps), 0);
  assert.equal(e.outboxFiles().length, 0);
  assert.ok(e.log.out.some((l) => l.includes('already sent')));
  assert.deepEqual(e.notices(), []);
});

test('reader down gives partial text and a readerDown notice', async () => {
  const e = env({ readerUp: false });
  await ES.run(['--apply'], e.deps);
  assert.equal(e.log.matchDays[0].opts.partial, 'yes');
  assert.ok(e.outboxFiles()[0].ops[0].row.body.endsWith('(partial — rest in tomorrow\'s brief)'));
  assert.ok(e.notices().some((t) => t.startsWith('Reader service not running')));
});

test('auto_approve_outbounds creates an approved/auto row and no approval notice', async () => {
  const e = env({ config: [['auto_approve_outbounds', true]] });
  await ES.run(['--apply'], e.deps);
  const row = e.outboxFiles()[0].ops[0].row;
  assert.equal(row.status, 'approved');
  assert.equal(row.approved_by, 'auto');
  assert.deepEqual(e.notices(), []);
});

test('a pending row queues the approval notice with the Outbox link', async () => {
  const e = env();
  await ES.run(['--apply'], e.deps);
  const n = e.notices();
  assert.equal(n.length, 1);
  assert.match(n[0], /^Outbounds waiting for approval: https:\/\/docs\.google\.com\/spreadsheets\/d\/SHEETID\/edit#gid=\d+$/);
});

test('a stopped land sends a gateStopped notice, exits 3 and runs nothing later', async () => {
  const e = env({ codes: { booked: 3 } });
  assert.equal(await ES.run(['--apply'], e.deps), 3);
  assert.equal(e.log.matchDays.length, 0);
  assert.deepEqual(e.log.spawns.map((s) => s.file), ['booked']);
  assert.equal(e.notices().length, 1);
  assert.match(e.notices()[0], /^call_booked stopped before writing: .*Nothing was applied\.$/);
});

test('without --apply nothing is written to the Sheet and no apply runs', async () => {
  const e = env({ readerUp: false });
  assert.equal(await ES.run([], e.deps), 0);
  assert.equal(e.log.ingest, 0);
  assert.ok(e.log.spawns.every((s) => !s.apply));
  assert.deepEqual(e.notices(), []);
  assert.ok(e.log.out.some((l) => l.startsWith('message: Thank you for today Coach!')));
});

test('--date overrides the shift day; bad arguments are refused', async () => {
  const e = env();
  await ES.run(['--apply', '--date', '2026-11-20'], e.deps);
  assert.deepEqual(e.log.matchDays[0].days, ['2026-11-20']);
  assert.throws(() => ES.parseArgs(['--date', '20-11-2026']));
  assert.throws(() => ES.parseArgs(['--sheet', 'prod']));
  assert.throws(() => ES.parseArgs(['--bogus']));
});

test('00:40 run reads the shift day flag from SystemLog, not the new day state', async () => {
  const mkRun = async (sysLog) => {
    const e = env({ sysLog, state: { date: '2026-11-28', lossMs: 0, tripped: false, flags: { gap: [] } } });
    e.deps.now = ms('2026-11-28T00:40:00Z');
    await ES.run(['--apply'], e.deps);
    return e;
  };
  const yes = await mkRun([['2026-11-27 23:59:00', 'reader', 'ok', 'day 2026-11-27: used=100 partial=yes']]);
  assert.equal(yes.log.matchDays[0].opts.partial, 'yes');
  assert.ok(yes.outboxFiles()[0].ops[0].row.body.endsWith('(partial \u2014 rest in tomorrow\'s brief)'));
  const no = await mkRun([['2026-11-27 23:59:00', 'reader', 'ok', 'day 2026-11-27: used=100 partial=no']]);
  assert.equal(no.log.matchDays[0].opts.partial, 'no');
  assert.ok(!no.outboxFiles()[0].ops[0].row.body.includes('partial'));
  const none = await mkRun([]);
  assert.equal(none.log.matchDays[0].opts.partial, 'yes');
});

test('a clean run passes partial no so it overwrites an earlier yes', async () => {
  const e = env();
  await ES.run(['--apply'], e.deps);
  assert.equal(e.log.matchDays[0].opts.partial, 'no');
});

test('a check row is left alone: no new row, no cancel, exit 0', async () => {
  const e = env({ config: [['auto_approve_outbounds', true]], outbox: [{ outbox_id: 'outbounds-2026-11-27-190000', kind: 'outbounds', recipient: 'coach', body: 'old', status: 'check' }] });
  assert.equal(await ES.run(['--apply'], e.deps), 0);
  assert.equal(e.outboxFiles().length, 0);
  assert.ok(e.log.out.some((l) => l.includes('check') && l.includes('no new row')));
});

test('apply.js diagnostics are forwarded and the first stderr line reaches the notice', async () => {
  const e = env({ codes: { booked: 2 } });
  e.stderrs.booked = 'Batch is invalid:\n  op 0: bad field\n';
  assert.equal(await ES.run(['--apply'], e.deps), 3);
  assert.ok(e.log.err.some((l) => l.includes('op 0: bad field')));
  assert.match(e.notices()[0], /^call_booked stopped before writing: apply\.js dry-run exited 2: Batch is invalid:/);
});

test('an --apply failure sends the applyFailed notice, not gateStopped', async () => {
  const e = env({ codes: { 'match:apply': 3 } });
  e.stderrs['match:apply'] = 'Conflict on h\n';
  assert.equal(await ES.run(['--apply'], e.deps), 3);
  assert.equal(e.notices().length, 1);
  assert.match(e.notices()[0], /^match may be partly written \(apply\.js --apply exited 3: Conflict on h\)\. Check SystemLog/);
  assert.ok(!e.notices()[0].includes('Nothing was applied'));
  assert.equal(e.outboxFiles().length, 0);
});

test('call bookings already in the Sheet for the day count toward the 15 limit', async () => {
  const e = env({ bookedToday: 10, bookedOps: 6 });
  assert.equal(await ES.run(['--apply'], e.deps), 3);
  assert.match(e.notices()[0], /more than 15 call bookings/);
  assert.deepEqual(e.log.spawns.map((x) => x.apply), [false]);
  const ok = env({ bookedToday: 9, bookedOps: 6 });
  assert.equal(await ES.run(['--apply'], ok.deps), 0);
});

test('a dry-run reports an unapproved kind as would-stop', async () => {
  const e = env();
  fs.writeFileSync(e.deps.approvedPath, JSON.stringify({ match: true, outbox: true, call_booked: false }));
  assert.equal(await ES.run([], e.deps), 0);
  assert.ok(e.log.out.some((l) => l === 'call_booked: would stop on --apply: call_booked is not approved yet'));
});

test('I4: a dry-run never persists the stage-6 baseline, --apply does, and the sheet is passed on', async () => {
  const seen = [];
  const stub = (a) => { seen.push({ persistSeen: a.persistSeen, sheet: a.sheet }); return { file: null, stats: {}, ops: [] }; };
  const e = env();
  e.deps.buildBooked = async (a) => stub(a);
  await ES.run([], e.deps).catch(() => {});
  const e2 = env();
  e2.deps.buildBooked = async (a) => stub(a);
  await ES.run(['--apply', '--sheet', 'live'], e2.deps).catch(() => {});
  assert.deepStrictEqual(seen, [{ persistSeen: false, sheet: 'test' }, { persistSeen: true, sheet: 'live' }]);
});

test('end-shift lands the dashboard Match Review batch before the match step once review is approved', async () => {
  const e = env();
  fs.writeFileSync(e.deps.approvedPath, JSON.stringify({ match: true, outbox: true, call_booked: true, review: true }));
  const p = path.join(e.dir, 'review.json');
  fs.writeFileSync(p, JSON.stringify({ batch_id: 'review', ops: [] }));
  e.deps.reviews = async () => ({ file: p, n: 1 });
  assert.equal(await ES.run(['--apply'], e.deps), 0);
  const i = e.log.seq.indexOf('review:apply');
  assert.ok(i >= 0 && i < e.log.seq.indexOf('MATCH-PLANNED'), e.log.seq.join(' '));
});

test('end-shift: a failing Match Review step is reported and the match step still runs; unapproved builds nothing', async () => {
  const e = env();
  fs.writeFileSync(e.deps.approvedPath, JSON.stringify({ match: true, outbox: true, call_booked: true, review: true }));
  e.deps.reviews = async () => { throw new Error('Actions unreadable'); };
  assert.equal(await ES.run(['--apply'], e.deps), 0);
  assert.ok(e.log.err.some((l) => /^review failed: Actions unreadable/.test(l)));
  assert.equal(e.log.matchDays.length, 1);

  const u = env();
  let built = 0;
  u.deps.reviews = async () => { built++; return { file: null, n: 0 }; };
  assert.equal(await ES.run(['--apply'], u.deps), 0);
  assert.equal(built, 0);
  assert.ok(u.log.out.some((l) => /until review is approved/.test(l)));
});
