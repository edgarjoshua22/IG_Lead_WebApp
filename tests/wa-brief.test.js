'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createFakeSheet } = require('./helpers/fake-sheet');
const S = require('../03_sheet/sheets/schema');
const B = require('../04_whatsapp/whatsapp/brief.js');

const OB = S.NEW_TABS.Outbox;
const orow = (o) => OB.map((h) => (o[h] === undefined ? '' : o[h]));
const ms = (iso) => Date.parse(iso);
const NOW = ms('2026-11-29T06:31:00Z'); // Sunday; Dublin = UTC in November

function ticket(o) {
  const r = S.TICKET_COLUMNS.map(() => '');
  for (const [k, v] of Object.entries(o)) r[S.COL[k] - 1] = v;
  return r;
}
// aa_one: newest message inbound, sheet says 'us' (flips to 'them'); bb_two: newest is Coach, sheet blank (-> 'us');
// cc_three: newest is Coach and the sheet already says 'us' (no op); dd_four: no transcript; ee_five: excluded (dnc).
const TICKETS = [
  { handle: 'aa_one', last_sender: 'us' }, { handle: 'bb_two' }, { handle: 'cc_three', last_sender: 'us' },
  { handle: 'dd_four' }, { handle: 'ee_five', dnc: true },
];
const MSGS = {
  aa_one: [{ sender: 'Coach', ts: '2026-11-25T10:00:00.000Z', display_name: 'Ann One' }, { sender: 'Ann One', ts: '2026-11-26T10:00:00.000Z', display_name: 'Ann One' }],
  bb_two: [{ sender: 'Bea', ts: '2026-11-20T10:00:00.000Z', display_name: 'Bea Two' }, { sender: 'Coach', ts: '2026-11-24T10:00:00.000Z', display_name: 'Bea Two' }],
  cc_three: [{ sender: 'Coach', ts: '2026-11-28T10:00:00.000Z', display_name: 'Cy Three' }],
  ee_five: [{ sender: 'Eve', ts: '2026-11-26T10:00:00.000Z', display_name: 'Eve Five' }],
};

function env({ outbox = [], config = [], codes = {}, ingest, sysLog = [], tickets = TICKETS, following = '', actions = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'br-'));
  const root = path.join(dir, 'tr');
  for (const [h, list] of Object.entries(MSGS)) {
    fs.mkdirSync(path.join(root, h), { recursive: true });
    fs.writeFileSync(path.join(root, h, 'messages.jsonl'), list.map((m) => JSON.stringify({ handle: h, text: 'x', post: '', ...m })).join('\n') + '\n');
  }
  const followingPath = path.join(dir, 'following.txt');
  fs.writeFileSync(followingPath, following);
  const f = createFakeSheet({
    Outbox: [OB.slice(), ...outbox.map(orow)],
    Config: [['SETTING', 'VALUE', 'NOTES'], ['brief_last_good_at', '2026-11-28 06:40:00'], ...config],
    Sends: [S.NEW_TABS.Sends.slice()],
    SystemLog: [S.NEW_TABS.SystemLog.slice(), ...sysLog],
    Exclude: [['handle', 'reason', 'added_on']],
    Tickets: [S.TICKET_COLUMNS.slice(), ...tickets.map(ticket)],
    Actions: [S.NEW_TABS.Actions.slice(), ...actions],
  });
  const log = { spawns: [], seq: [], bookedDays: [], matchDays: [], out: [], err: [], ingest: 0 };
  const approvedPath = path.join(dir, 'gate-approved.json');
  fs.writeFileSync(approvedPath, JSON.stringify({ match: true, outbox: true, call_booked: true }));
  let n = 0;
  const mk = (name) => { const p = path.join(dir, `${name}.json`); fs.writeFileSync(p, JSON.stringify({ batch_id: name, ops: [] })); return p; };
  const deps = {
    client: f.client, sheetId: 'SHEETID', now: NOW,
    out: (s) => log.out.push(s), err: (s) => log.err.push(s),
    batchesDir: path.join(dir, 'batches'), matchingDir: dir, root, seenFile: path.join(dir, 'seen.json'), approvedPath, followingPath,
    spawn: (cmd, args) => {
      const file = path.basename(args[1], '.json');
      const apply = args.includes('--apply');
      const key = file + (apply ? ':apply' : '');
      log.spawns.push({ file, apply });
      log.seq.push(key);
      const c = typeof codes === 'function' ? codes(key) : codes[key];
      return { status: c === undefined ? 0 : c, stdout: '', stderr: '' };
    },
    ingest: ingest || (async () => { log.ingest++; return {}; }),
    buildBooked: async ({ days, mode }) => { log.bookedDays.push(...days); log.bookedMode = mode; return { file: mk('booked'), stats: { n: 1 }, ops: [] }; },
    matchDays: async (d, days, source, suffix, opts) => {
      log.matchDays.push({ days, source, suffix, opts });
      log.seq.push(`MATCH-PLANNED:${days[0]}`);
      n++;
      return { file: mk(`match-${n}`), counts: [], rows: [] };
    },
    readerState: () => ({ date: '2026-11-29', lossMs: 0, tripped: false, flags: { gap: [] } }),
    pauseInfo: () => ({ paused: false }),
    health: async () => true,
  };
  const notices = () => f.rows('Outbox').slice(1).filter((r) => r[OB.indexOf('kind')] === 'notice').map((r) => r[OB.indexOf('body')]);
  const batches = (suffix) => (fs.existsSync(deps.batchesDir)
    ? fs.readdirSync(deps.batchesDir).filter((x) => x.endsWith(`-${suffix}.json`)).map((x) => JSON.parse(fs.readFileSync(path.join(deps.batchesDir, x), 'utf8')))
    : []);
  const cfg = (k) => { const r = f.rows('Config').find((x) => x[0] === k); return r ? r[1] : undefined; };
  return { f, deps, log, notices, batches, cfg, dir };
}

test('brief.js order: bookings, counts, last_sender, outbox', async () => {
  const e = env({ sysLog: [['2026-11-29 00:05:00', 'reader', 'ok', 'day 2026-11-28: used=100 partial=no']] });
  assert.equal(await B.run(['--apply'], e.deps), 0);
  assert.equal(e.log.ingest, 1);
  assert.deepEqual(e.log.bookedDays, ['2026-11-28', '2026-11-29']);
  assert.equal(e.log.bookedMode, 'live');
  assert.deepEqual(e.log.seq.slice(0, 8), ['booked', 'booked:apply', 'MATCH-PLANNED:2026-11-28', 'match-1', 'match-1:apply', 'MATCH-PLANNED:2026-11-29', 'match-2', 'match-2:apply']);
  assert.match(e.log.seq[8], /-last_sender$/);
  assert.match(e.log.seq[9], /-last_sender:apply$/);
  assert.match(e.log.seq[10], /-outbox$/);
  assert.match(e.log.seq[11], /-outbox:apply$/);
  assert.equal(e.log.seq.length, 12);
  assert.deepEqual(e.log.matchDays.map((m) => [m.days, m.source, m.opts.partial]), [[['2026-11-28'], 'nightly', 'no'], [['2026-11-29'], 'nightly', 'no']]);
  assert.equal(e.cfg('brief_last_good_at'), '2026-11-29 06:31:00');
});

test('yesterday without a reader record is partial yes; reader down does not change a logged yesterday', async () => {
  const e = env();
  e.deps.health = async () => false;
  await B.run(['--apply'], e.deps);
  assert.equal(e.log.matchDays[0].opts.partial, 'yes');
  assert.equal(e.log.matchDays[1].opts.partial, 'yes'); // today: reader-down
  const ok = env({ sysLog: [['2026-11-29 00:05:00', 'reader', 'ok', 'day 2026-11-28: used=100 partial=no']] });
  ok.deps.health = async () => false;
  await B.run(['--apply'], ok.deps);
  assert.equal(ok.log.matchDays[0].opts.partial, 'no');
});

test('last_sender update batch: only changed tickets, keyed by handle, with expect', async () => {
  const e = env();
  await B.run(['--apply'], e.deps);
  const [b] = e.batches('last_sender');
  assert.deepEqual(b.ops, [
    { op: 'update', handle: 'aa_one', fields: { last_sender: 'them' }, expect: { last_sender: 'us' } },
    { op: 'update', handle: 'bb_two', fields: { last_sender: 'us' }, expect: { last_sender: '' } },
    { op: 'update', handle: 'ee_five', fields: { last_sender: 'them' }, expect: { last_sender: '' } },
  ]);
});

test('the brief row is a pending coach brief with the built text, and a briefReady notice follows', async () => {
  const e = env();
  assert.equal(await B.run(['--apply'], e.deps), 0);
  const [b] = e.batches('outbox');
  assert.equal(b.ops.length, 1);
  const row = b.ops[0].row;
  assert.match(row.outbox_id, /^brief-2026-11-29-\d{6}$/);
  assert.equal(row.kind, 'brief');
  assert.equal(row.recipient, 'coach');
  assert.equal(row.status, 'pending');
  assert.ok(row.body.startsWith("Good morning Coach! Here's your brief for Sunday."));
  assert.ok(row.body.includes('Ann (@aa_one) - 3 days ago'));
  assert.ok(row.body.includes('Bea (@bb_two) - 5 days ago'));
  assert.ok(!row.body.includes('ee_five'), 'excluded lead is never shown');
  assert.ok(!row.body.startsWith('Heads up'));
  assert.equal(e.notices().length, 1);
  assert.match(e.notices()[0], /^Brief ready for approval: https:\/\/docs\.google\.com\/spreadsheets\/d\/SHEETID\/edit#gid=\d+$/);
});

test('auto_approve_brief creates approved/auto and no approval notice', async () => {
  const e = env({ config: [['auto_approve_brief', true]] });
  await B.run(['--apply'], e.deps);
  const row = e.batches('outbox')[0].ops[0].row;
  assert.equal(row.status, 'approved');
  assert.equal(row.approved_by, 'auto');
  assert.deepEqual(e.notices(), []);
});

test('failed ingest still writes a brief with the stale first line', async () => {
  for (const ingest of [async () => ({ error: 'login expired' }), async () => { throw new Error('boom'); }]) {
    const e = env({ ingest });
    assert.equal(await B.run(['--apply'], e.deps), 0);
    const row = e.batches('outbox')[0].ops[0].row;
    assert.ok(row.body.startsWith("Heads up: this morning's update didn't finish, so this is based on 2026-11-28 06:40."));
    assert.equal(e.cfg('brief_last_good_at'), '2026-11-28 06:40:00');
    assert.ok(e.log.seq.includes('booked:apply'), 'the run carried on');
  }
});

test('a land stop in steps 2-4 sends its notice, marks the data stale and still queues the brief', async () => {
  const e = env({ codes: { booked: 3 } });
  assert.equal(await B.run(['--apply'], e.deps), 0);
  const ns = e.notices();
  assert.equal(ns.length, 2);
  assert.match(ns[0], /^call_booked stopped before writing: .*Nothing was applied\.$/);
  assert.match(ns[1], /^Brief ready for approval/);
  assert.ok(e.batches('outbox')[0].ops[0].row.body.startsWith('Heads up'));
  assert.equal(e.cfg('brief_last_good_at'), '2026-11-28 06:40:00');
  assert.ok(e.log.seq.includes('match-2:apply'));
  const f = env({ codes: { 'match-1:apply': 3 } });
  assert.equal(await B.run(['--apply'], f.deps), 0);
  assert.match(f.notices()[0], /^match may be partly written/);
});

test('a stopped outbox land is a real failure: exit 3', async () => {
  const e = env({ codes: (k) => (/-outbox:apply$/.test(k) ? 3 : undefined) });
  assert.equal(await B.run(['--apply'], e.deps), 3);
  assert.match(e.notices()[0], /^outbox may be partly written/);
  const d = env({ codes: (k) => (/-outbox$/.test(k) ? 3 : undefined) });
  assert.equal(await B.run(['--apply'], d.deps), 3);
  assert.match(d.notices()[0], /^outbox stopped before writing/);
});

test('--stale skips ingest, bookings, matches and last_sender, and builds from the sheet as it is', async () => {
  const e = env();
  assert.equal(await B.run(['--apply', '--stale'], e.deps), 0);
  assert.equal(e.log.ingest, 0);
  assert.deepEqual(e.log.bookedDays, []);
  assert.deepEqual(e.log.matchDays, []);
  assert.equal(e.log.seq.length, 2);
  assert.match(e.log.seq[0], /-outbox$/);
  assert.ok(e.batches('outbox')[0].ops[0].row.body.startsWith("Heads up: this morning's update didn't finish, so this is based on 2026-11-28 06:40."));
  assert.equal(e.cfg('brief_last_good_at'), '2026-11-28 06:40:00');
});

test('a brief already sent, sending or in check today gets no second row; a pending one is replaced', async () => {
  for (const status of ['sent', 'sending', 'check']) {
    const e = env({ outbox: [{ outbox_id: 'brief-2026-11-29-063000', created_at: '2026-11-29 06:30:00', kind: 'brief', recipient: 'coach', body: 'old', status }] });
    assert.equal(await B.run(['--apply'], e.deps), 0);
    assert.equal(e.batches('outbox').length, 0, status);
    assert.deepEqual(e.notices(), []);
  }
  const p = env({ outbox: [
    { outbox_id: 'brief-2026-11-29-063000', created_at: '2026-11-29 06:30:00', kind: 'brief', recipient: 'coach', body: 'old', status: 'pending' },
    { outbox_id: 'brief-2026-11-28-063000', created_at: '2026-11-28 06:30:00', kind: 'brief', recipient: 'coach', body: 'older', status: 'pending' },
  ] });
  await B.run(['--apply'], p.deps);
  const ops = p.batches('outbox')[0].ops;
  assert.deepEqual(ops[0], { op: 'outbox_cancel', outbox_id: 'brief-2026-11-29-063000', expect_status: 'pending' });
  assert.equal(ops.length, 2);
});

test('without --apply nothing is written to the Sheet and the brief and notices are printed', async () => {
  const e = env();
  assert.equal(await B.run([], e.deps), 0);
  assert.equal(e.log.ingest, 0);
  assert.ok(e.log.spawns.every((s) => !s.apply));
  assert.deepEqual(e.notices(), []);
  assert.equal(e.cfg('brief_last_good_at'), '2026-11-28 06:40:00');
  assert.ok(e.log.out.some((l) => l.includes("Good morning Coach! Here's your brief")));
  assert.ok(e.log.out.some((l) => l.startsWith('notice (not written): Brief ready for approval')));
});

test('an unreadable following list refuses to build rather than show an empty brief', async () => {
  const e = env();
  fs.rmSync(e.deps.followingPath);
  await assert.rejects(B.run(['--apply'], e.deps), /following/);
  assert.equal(e.batches('outbox').length, 0);
});

test('parseArgs', () => {
  assert.deepEqual(B.parseArgs([]), { sheet: 'test', apply: false, stale: false });
  assert.deepEqual(B.parseArgs(['--sheet', 'live', '--apply', '--stale']), { sheet: 'live', apply: true, stale: true });
  assert.throws(() => B.parseArgs(['--sheet', 'prod']));
  assert.throws(() => B.parseArgs(['--bogus']));
  assert.throws(() => B.parseArgs(['--sheet']));
});

test('a failing approval notice after the row landed still exits 0', async () => {
  const e = env();
  let broken = false;
  const spawn = e.deps.spawn;
  e.deps.spawn = (c, a) => { const r = spawn(c, a); if (/-outbox\.json$/.test(a[1]) && a.includes('--apply')) broken = true; return r; };
  const real = e.deps.client;
  e.deps.client = new Proxy(real, { get: (t, k) => (broken && typeof t[k] === 'function' ? () => { throw new Error('sheet down'); } : t[k]) });
  assert.equal(await B.run(['--apply'], e.deps), 0);
  assert.ok(e.log.err.some((l) => /approval notice failed/.test(l)));
  assert.equal(e.batches('outbox').length, 1);
});

test('brief.lock: held lock gives exit 4 and runs nothing; stale locks are taken over', async () => {
  const e = env();
  const lockDir = path.join(e.dir, 'lock');
  e.deps.lockDir = lockDir;
  const rel = B.acquireLock(lockDir, { now: NOW });
  assert.equal(typeof rel, 'function');
  assert.equal(B.acquireLock(lockDir, { now: NOW + 1000 }), null);
  assert.equal(await B.run(['--apply'], e.deps), B.EXIT_LOCKED);
  assert.equal(e.log.ingest, 0);
  assert.equal(e.log.spawns.length, 0);
  assert.ok(e.log.err.some((l) => /another brief build is running/.test(l)));
  // a dry-run does not need the lock
  assert.equal(await B.run([], e.deps), 0);
  // older than 45 min: stale
  const rel2 = B.acquireLock(lockDir, { now: NOW + 46 * 60000 });
  assert.equal(typeof rel2, 'function');
  rel2();
  // dead pid: stale
  B.acquireLock(lockDir, { now: NOW, pid: 424242 });
  assert.equal(typeof B.acquireLock(lockDir, { now: NOW + 1000, isAlive: () => false }), 'function');
  // the lock is released after a run
  assert.ok(fs.existsSync(path.join(lockDir, 'brief.test.lock')));
  fs.rmSync(path.join(lockDir, 'brief.test.lock'), { force: true });
  const g = env();
  g.deps.lockDir = lockDir;
  assert.equal(await B.run(['--apply'], g.deps), 0);
  assert.equal(fs.existsSync(path.join(lockDir, 'brief.test.lock')), false);
});

test('brief locks are per sheet: a held test lock does not block live, and an old un-suffixed lock is ignored', () => {
  const lockDir = path.join(env().dir, 'lock2');
  const relTest = B.acquireLock(lockDir, { now: NOW, sheet: 'test' });
  assert.equal(typeof relTest, 'function');
  assert.equal(B.lockHeld(lockDir, { now: NOW, sheet: 'live' }), false);
  const relLive = B.acquireLock(lockDir, { now: NOW, sheet: 'live' });
  assert.equal(typeof relLive, 'function');
  assert.equal(B.lockHeld(lockDir, { now: NOW, sheet: 'live' }), true);
  relLive();
  fs.writeFileSync(path.join(lockDir, 'brief.lock'), JSON.stringify({ pid: process.pid, started: NOW }));
  assert.equal(B.lockHeld(lockDir, { now: NOW, sheet: 'live' }), false, 'old file ignored');
  assert.equal(typeof B.acquireLock(lockDir, { now: NOW, sheet: 'live' }), 'function');
  assert.ok(fs.existsSync(path.join(lockDir, 'brief.lock')), 'old file not deleted');
});

test('--apply output carries no handle, name or message text, even when apply.js prints them; dry-run prints the text', async () => {
  const leaks = ['aa_one', 'bb_two', 'cc_three', 'ee_five', 'Ann', 'Bea', 'Cy', 'Eve'];
  const check = (e) => { const all = e.log.out.concat(e.log.err).join('\n'); for (const w of leaks) assert.ok(!all.includes(w), `leaked ${w}: ${all.slice(0, 400)}`); };
  for (const codes of [{}, { booked: 3 }, { 'match-1:apply': 3 }, (k) => (/-outbox:apply$/.test(k) ? 3 : undefined)]) {
    const e = env({ codes });
    const spawn = e.deps.spawn;
    e.deps.spawn = (c, a) => { const r = spawn(c, a); return { ...r, stdout: 'update aa_one Ann ok', stderr: r.status ? 'Conflict on bb_two: Bea said hi' : 'warning cc_three' }; };
    e.deps.ingest = async () => ({ error: 'no thread for ee_five' });
    await B.run(['--apply'], e.deps);
    check(e);
    assert.ok(e.log.out.some((l) => /^brief: \d+ lines, needs=\d+ followups=\d+ calls=\d+$/.test(l)), 'a one-line summary');
  }
  const e = env();
  await B.run(['--apply'], e.deps);
  assert.ok(e.log.out.some((l) => l === 'brief: 12 lines, needs=1 followups=1 calls=0'), e.log.out.join('|'));
  const d = env();
  await B.run([], d.deps);
  assert.ok(d.log.out.some((l) => l.includes('Ann (@aa_one)')), 'the dry-run shows the full text');
});

test('I4: a brief dry-run never persists the stage-6 baseline, --apply does', async () => {
  const seen = [];
  const stub = (a) => { seen.push({ persistSeen: a.persistSeen, sheet: a.sheet }); return { file: null, stats: {}, ops: [] }; };
  const e = env();
  e.deps.buildBooked = async (a) => stub(a);
  await B.run([], e.deps);
  const e2 = env();
  e2.deps.buildBooked = async (a) => stub(a);
  await B.run(['--apply'], e2.deps);
  assert.deepStrictEqual(seen, [{ persistSeen: false, sheet: 'test' }, { persistSeen: true, sheet: 'test' }]);
});

test('Phase 6b: a lead Coach marked Done after her newest message leaves the brief; no Actions error is logged', async () => {
  const before = env();
  assert.equal(await B.run([], before.deps), 0);
  assert.ok(before.log.out.some((l) => l.includes('Ann (@aa_one)')), 'Ann is a need without the tap');
  assert.ok(!before.log.err.some((l) => /Actions/.test(l)), before.log.err.join('|'));
  const e = env({ actions: [['2026-11-27 09:00:00', 'aa_one', 'done', '', '', 'Coach']] });
  assert.equal(await B.run([], e.deps), 0);
  assert.ok(!e.log.out.some((l) => l.includes('Ann (@aa_one)')), e.log.out.join(' | '));
});

test('brief.js: the dashboard Match Review batch lands before the counts; a failing one never marks the data stale', async () => {
  const sys = [['2026-11-29 00:05:00', 'reader', 'ok', 'day 2026-11-28: used=100 partial=no']];
  const e = env({ sysLog: sys });
  fs.writeFileSync(e.deps.approvedPath, JSON.stringify({ match: true, outbox: true, call_booked: true, review: true }));
  const p = path.join(path.dirname(e.deps.approvedPath), 'rv.json');
  fs.writeFileSync(p, JSON.stringify({ batch_id: 'rv', ops: [] }));
  e.deps.reviews = async () => ({ file: p, n: 1 });
  assert.equal(await B.run(['--apply'], e.deps), 0);
  assert.deepEqual(e.log.seq.slice(0, 5), ['booked', 'booked:apply', 'rv', 'rv:apply', 'MATCH-PLANNED:2026-11-28']);

  const f = env({ sysLog: sys });
  fs.writeFileSync(f.deps.approvedPath, JSON.stringify({ match: true, outbox: true, call_booked: true, review: true }));
  f.deps.reviews = async () => { throw new Error('boom @someone'); };
  assert.equal(await B.run(['--apply'], f.deps), 0);
  assert.ok(f.log.err.includes('review failed'), f.log.err.join('\n'));
  assert.ok(!f.log.err.join('\n').includes('someone'));
  assert.equal(f.cfg('brief_last_good_at'), '2026-11-29 06:31:00');
});
