'use strict';
// The alert seam (C1): SystemLog detail strings built by the reader service's own formatters, fed to the shipped
// alertDecision_ (03_sheet/apps-script/08_Triggers.js, extracted with the same grab helper as tests/logic-test.js).
const test = require('node:test');
const assert = require('node:assert');
const { grab, ALERT_FUNCTIONS } = require('./helpers/apps-script-grab.js');
const svc = require('../01_capture/instagram/reader/service.js');

grab('08_Triggers.js', ALERT_FUNCTIONS);

const MIN = 60000;
const D0 = Date.UTC(2026, 11, 1, 10, 0); // 2026-12-01 10:00 Dublin (GMT)
const dayOf = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin' }).format(new Date(ms));
// staleMs is a day here: heartbeat staleness is not what these tests look at (logic-test covers it).
const cfg = (nowMs) => ({ enabled: true, staleMs: 24 * 60 * MIN, today: dayOf(nowMs), dayOf });
const hb = (t, status, ingestOk = true) => ({ ts: t, job: 'reader', status: 'heartbeat',
  detail: svc.heartbeatDetail({ status, used: 3, ceiling: 200, readerCap: 120, captures: 4, ingestOk }) });
const err = (t, kind, text) => ({ ts: t, job: 'reader', status: 'error', detail: svc.errorDetail(kind, text || 'x') });
const daily = (t, date) => ({ ts: t, job: 'reader', status: 'ok', detail: svc.dailyDetail({ date, used: 9, trips: 1, captures: 2, partial: false }) });

// Runs alertDecision_ the way alertCheck does: every run re-reads the whole (growing) tail with the saved state.
function runs(steps) {
  let state = null;
  const rows = [];
  const out = [];
  for (const s of steps) {
    rows.push(...(s.add || []));
    const r = alertDecision_(rows, state, s.now, cfg(s.now));
    state = r.state;
    out.push({ subjects: r.send.map((m) => m.subject), bodies: r.send.map((m) => m.body).join('\n'), open: Object.keys(state.open).sort() });
  }
  return out;
}

test('formatters: every heartbeat status parses; error details carry their sub-kind; unknown words are refused', () => {
  for (const s of svc.HEARTBEAT_STATUSES) assert.strictEqual(heartbeatStatus_(hb(D0, s).detail), s);
  assert.deepStrictEqual(svc.HEARTBEAT_STATUSES.slice().sort(), ['active', 'hidden', 'idle-hours', 'paused', 'stalled', 'tripped', 'yield']);
  for (const k of svc.ERROR_KINDS) assert.strictEqual(readerErrorKind_(svc.errorDetail(k, 'boom')), k);
  assert.throws(() => svc.heartbeatDetail({ status: 'running' }), /unknown status/);
  assert.throws(() => svc.errorDetail('oops', 'x'), /unknown kind/);
  assert.match(hb(D0, 'active', false).detail, / ingest=err$/);
});

test('trip: opens err:reader:trip; an active heartbeat or a same-day ok row never closes it; the next day ok row does', () => {
  const r = runs([
    { now: D0 + MIN, add: [err(D0, 'trip', 'breaker tripped, reading stopped for 2026-12-01: banner')] },
    { now: D0 + 20 * MIN, add: [hb(D0 + 15 * MIN, 'active')] },
    { now: D0 + 40 * MIN, add: [daily(D0 + 30 * MIN, '2026-11-30')] }, // yesterday's daily row, written late today
    { now: D0 + 15 * 60 * MIN, add: [hb(D0 + 14 * 60 * MIN, 'tripped')] }, // 2026-12-02 00:00 is 14 h after D0
    { now: D0 + 14 * 60 * MIN + 2 * MIN, add: [daily(D0 + 14 * 60 * MIN + MIN, '2026-12-01')] },
  ]);
  assert.deepStrictEqual(r[0].open, ['err:reader:trip']);
  assert.match(r[0].bodies, /^reader: trip: breaker tripped/);
  for (const i of [1, 2, 3]) assert.deepStrictEqual([r[i].subjects.length, r[i].open], [0, ['err:reader:trip']], 'step ' + i);
  assert.deepStrictEqual(r[4].subjects, ['CRM engine: recovered']);
  assert.match(r[4].bodies, /err:reader:trip/);
  assert.deepStrictEqual(r[4].open, []);
});

test('a stall (or ingest, or ext) error no longer masks a later trip: each sub-kind is its own incident', () => {
  const r = runs([
    { now: D0 + MIN, add: [err(D0, 'stall', 'no extension contact for 16 min inside the active window')] },
    { now: D0 + 3 * MIN, add: [err(D0 + 2 * MIN, 'trip', 'breaker tripped')] },
    { now: D0 + 20 * MIN, add: [hb(D0 + 15 * MIN, 'active')] },
  ]);
  assert.deepStrictEqual(r[0].open, ['err:reader:stall']);
  assert.deepStrictEqual([r[1].subjects.length, r[1].open], [1, ['err:reader:stall', 'err:reader:trip']]);
  assert.match(r[1].bodies, /trip: breaker tripped/);
  assert.deepStrictEqual(r[2].open, ['err:reader:trip'], 'active closes the stall only');
  assert.match(r[2].bodies, /Recovered: err:reader:stall$/);
});

test('ingest closes on a heartbeat with ingest=ok; ext closes on status=active', () => {
  const r = runs([
    { now: D0 + MIN, add: [err(D0, 'ingest', 'capture unreadable'), err(D0, 'ext', 'no-ig-tab')] },
    { now: D0 + 20 * MIN, add: [hb(D0 + 15 * MIN, 'idle-hours', false)] },
    { now: D0 + 35 * MIN, add: [hb(D0 + 30 * MIN, 'active', false)] },
    { now: D0 + 50 * MIN, add: [hb(D0 + 45 * MIN, 'paused', true)] },
  ]);
  assert.deepStrictEqual(r[0].open, ['err:reader:ext', 'err:reader:ingest']);
  assert.deepStrictEqual(r[1].open, ['err:reader:ext', 'err:reader:ingest']);
  assert.deepStrictEqual(r[2].open, ['err:reader:ingest']);
  assert.deepStrictEqual(r[3].open, []);
});

test('hidden: two consecutive hidden heartbeats (15 min apart) open hidden:reader once; active closes it; no replay', () => {
  const r = runs([
    { now: D0 + MIN, add: [hb(D0, 'hidden')] },
    { now: D0 + 16 * MIN, add: [hb(D0 + 15 * MIN, 'hidden')] },
    { now: D0 + 31 * MIN, add: [hb(D0 + 30 * MIN, 'hidden')] },
    { now: D0 + 46 * MIN, add: [hb(D0 + 45 * MIN, 'active')] },
    { now: D0 + 50 * MIN, add: [] },
    { now: D0 + 70 * MIN, add: [hb(D0 + 60 * MIN, 'hidden'), hb(D0 + 61 * MIN, 'hidden')] }, // a restart: 1 min apart
  ]);
  assert.deepStrictEqual([r[0].subjects.length, r[0].open], [0, []], 'one hidden heartbeat is not an incident');
  assert.deepStrictEqual(r[1].open, ['hidden:reader']);
  assert.match(r[1].bodies, /hidden for 15\+ min/);
  assert.strictEqual(r[2].subjects.length, 0);
  assert.deepStrictEqual([r[3].subjects, r[3].open], [['CRM engine: recovered'], []]);
  assert.deepStrictEqual([r[4].subjects.length, r[4].open], [0, []], 'the re-read tail does not reopen it');
  assert.deepStrictEqual(r[5].open, [], 'two hidden heartbeats under 15 min apart do not open');
  // a hidden heartbeat between non-hidden ones never pairs across them
  const s = runs([{ now: D0 + 40 * MIN, add: [hb(D0, 'hidden'), hb(D0 + 15 * MIN, 'active'), hb(D0 + 30 * MIN, 'hidden')] }]);
  assert.deepStrictEqual(s[0].open, []);
});

test('the daily ok row carries partial=yes|no; an old-style reader error (no sub-kind) keeps err:reader', () => {
  assert.strictEqual(svc.dailyDetail({ date: '2026-12-01', used: 1, trips: 0, captures: 2, partial: true }), 'day 2026-12-01: used 1, trips 0, captures 2, partial=yes');
  const r = runs([
    { now: D0 + MIN, add: [{ ts: D0, job: 'reader', status: 'error', detail: 'breaker tripped (logged before the sub-kinds)' }] },
    { now: D0 + 20 * MIN, add: [hb(D0 + 15 * MIN, 'active')] },
  ]);
  assert.deepStrictEqual(r[0].open, ['err:reader']);
  assert.deepStrictEqual(r[1].open, []);
});

// WhatsApp service (job=wa): its own stale and error incidents, independent of the reader's.
const waHb = (t) => ({ ts: t, job: 'wa', status: 'heartbeat', detail: 'state=ready sent_today=0 self_today=0' });
const waCfg = (nowMs) => ({ enabled: true, today: dayOf(nowMs), dayOf }); // default 20 min staleMs

test('stale:wa opens after 20 min without a wa heartbeat', () => {
  const r = runs2([
    { now: D0 + MIN, add: [waHb(D0)] },
    { now: D0 + 19 * MIN, add: [] },
    { now: D0 + 21 * MIN, add: [] },
  ]);
  assert.deepStrictEqual([r[0].subjects.length, r[0].open], [0, []]);
  assert.deepStrictEqual(r[1].open, []);
  assert.deepStrictEqual(r[2].open, ['stale:wa']);
  assert.match(r[2].bodies, /^wa: no heartbeat for over 20 min/);
});

test('stale:wa closes on a new heartbeat', () => {
  const r = runs2([
    { now: D0 + MIN, add: [waHb(D0)] },
    { now: D0 + 25 * MIN, add: [] },
    { now: D0 + 31 * MIN, add: [waHb(D0 + 30 * MIN)] },
  ]);
  assert.deepStrictEqual(r[1].open, ['stale:wa']);
  assert.deepStrictEqual(r[2].open, []);
  assert.deepStrictEqual(r[2].subjects, ['CRM engine: recovered']);
  assert.match(r[2].bodies, /stale:wa/);
});

test('no stale:wa before the first wa heartbeat (reader heartbeats do not count)', () => {
  const r = runs2([{ now: D0 + 5 * 60 * MIN, add: [hb(D0, 'active')] }]);
  assert.ok(!r[0].open.includes('stale:wa'));
  assert.deepStrictEqual(r[0].open, ['stale:reader']);
});

test('a wa heartbeat does not hold off or close stale:reader, and vice versa', () => {
  const r = runs2([{ now: D0 + 30 * MIN, add: [hb(D0, 'active'), waHb(D0 + 29 * MIN)] }]);
  assert.deepStrictEqual(r[0].open, ['stale:reader']);
});

test('notice cap hit opens err:wa', () => {
  const r = runs2([
    { now: D0 + MIN, add: [{ ts: D0, job: 'wa', status: 'error', detail: 'notice cap hit' }] },
    { now: D0 + 20 * MIN, add: [{ ts: D0 + 15 * MIN, job: 'wa', status: 'ok', detail: 'recovered' }] },
  ]);
  assert.deepStrictEqual(r[0].open, ['err:wa']);
  assert.match(r[0].bodies, /^wa: notice cap hit/);
  assert.deepStrictEqual(r[1].open, []);
});

test('err:wa closes on a later ready heartbeat', () => {
  const r = runs2([
    { now: D0 + MIN, add: [{ ts: D0, job: 'wa', status: 'error', detail: 'WhatsApp logged out' }] },
    { now: D0 + 20 * MIN, add: [waHb(D0 + 15 * MIN)] },
  ]);
  assert.deepStrictEqual(r[0].open, ['err:wa']);
  assert.deepStrictEqual(r[1].open, []);
  assert.deepStrictEqual(r[1].subjects, ['CRM engine: recovered']);
});

test('err:wa stays open on a non-ready heartbeat', () => {
  const nr = (t, state) => ({ ts: t, job: 'wa', status: 'heartbeat', detail: `state=${state} sent_today=0 self_today=0` });
  const r = runs2([
    { now: D0 + MIN, add: [{ ts: D0, job: 'wa', status: 'error', detail: 'WhatsApp logged out' }] },
    { now: D0 + 20 * MIN, add: [nr(D0 + 15 * MIN, 'logged-out')] },
    { now: D0 + 35 * MIN, add: [nr(D0 + 30 * MIN, 'paused')] },
  ]);
  assert.deepStrictEqual([r[1].open, r[2].open], [['err:wa'], ['err:wa']]);
});

// Like runs(), but with the shipped 20 min staleMs.
function runs2(steps) {
  let state = null;
  const rows = [];
  return steps.map((s) => {
    rows.push(...(s.add || []));
    const r = alertDecision_(rows, state, s.now, waCfg(s.now));
    state = r.state;
    return { subjects: r.send.map((m) => m.subject), bodies: r.send.map((m) => m.body).join('\n'), open: Object.keys(state.open).sort() };
  });
}

test('stale:wa uses cfg.waStaleMs when given (10 min, 2026-12-12)', () => {
  const t0 = Date.UTC(2026, 11, 12, 12, 0);
  const rows = [{ ts: new Date(t0), job: 'wa', status: 'heartbeat', detail: 'state=ready' }];
  const c = (now) => ({ enabled: true, today: dayOf(now), dayOf, waStaleMs: 10 * MIN });
  const a = alertDecision_(rows, null, t0 + 9 * MIN, c(t0 + 9 * MIN));
  assert.ok(!a.state.open['stale:wa']);
  const b = alertDecision_(rows, a.state, t0 + 11 * MIN, c(t0 + 11 * MIN));
  assert.ok(b.state.open['stale:wa']);
  assert.match(b.send[0].body, /over 10 min/);
});

test('engage jam: one alert that stays open for the Dublin day; single likers failures alert nothing (2026-12-13)', () => {
  const t0 = Date.UTC(2026, 11, 12, 10, 0);
  const c = (now) => ({ enabled: true, today: dayOf(now), dayOf, staleMs: 24 * 60 * MIN });
  const one = [{ ts: t0, job: 'reader', status: 'error', detail: 'ext: reader action: no likers reply (dialog open, seen: none)' }];
  const a = alertDecision_(one, { lastErrorTs: t0 - 1, open: {} }, t0 + MIN, c(t0 + MIN));
  assert.deepStrictEqual([a.send.length, Object.keys(a.state.open)], [0, []]);
  const jam = one.concat([{ ts: t0 + 30 * MIN, job: 'reader', status: 'warn', detail: 'engage jam likers' },
    { ts: t0 + 40 * MIN, job: 'reader', status: 'heartbeat', detail: 'status=active' }]);
  const b = alertDecision_(jam, a.state, t0 + 41 * MIN, c(t0 + 41 * MIN));
  assert.deepStrictEqual(Object.keys(b.state.open), ['jam:reader:likers']);
  assert.match(b.send[0].body, /likers list could not be read/);
  const same = jam.concat([{ ts: t0 + 60 * MIN, job: 'reader', status: 'warn', detail: 'engage jam likers' }]);
  assert.strictEqual(alertDecision_(same, b.state, t0 + 61 * MIN, c(t0 + 61 * MIN)).send.length, 0, 'no repeat');
  const next = same.concat([{ ts: t0 + 20 * 60 * MIN, job: 'reader', status: 'ok', detail: 'daily' }]);
  const d = alertDecision_(next, b.state, t0 + 20 * 60 * MIN + 1, c(t0 + 20 * 60 * MIN + 1));
  assert.deepStrictEqual(Object.keys(d.state.open), [], 'closes on the next day\'s daily row');
});
