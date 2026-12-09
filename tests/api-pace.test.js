const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const P = require('../01_capture/instagram/api/pace');

const hdr = (o) => ({ get: (n) => (o[n.toLowerCase()] === undefined ? null : o[n.toLowerCase()]) });

test('parseUsage takes the max over app and business usage', () => {
  const u = P.parseUsage(hdr({
    'x-app-usage': '{"call_count":12,"total_cputime":3,"total_time":5}',
    'x-business-use-case-usage': '{"17841400150577922":[{"type":"instagram","call_count":30,"total_cputime":2,"total_time":4,"estimated_time_to_regain_access":0}]}',
  }));
  assert.deepStrictEqual(u, { call: 30, cpu: 3, time: 5, regainMin: 0 });
  assert.strictEqual(P.parseUsage(hdr({ 'x-app-usage': 'not json' })), null);
  assert.strictEqual(P.parseUsage(hdr({})), null);
});

test('shouldTrip', () => {
  assert.strictEqual(P.shouldTrip({ status: 429, json: true }), 'trip');
  assert.strictEqual(P.shouldTrip({ status: 400, json: true, code: 100 }), 'trip');
  assert.strictEqual(P.shouldTrip({ status: 400, json: true, code: 190 }), 'token');
  assert.strictEqual(P.shouldTrip({ status: 403, json: true, code: 10 }), 'token');
  assert.strictEqual(P.shouldTrip({ status: 400, json: true, code: 200 }), 'token');
  assert.strictEqual(P.shouldTrip({ status: 200, json: true, usage: { call: 99, cpu: 0, time: 0 } }), null, 'a high meter is a pause (canCall), not a stop');
  assert.strictEqual(P.shouldTrip({ status: 200, json: false }), 'trip');
  assert.strictEqual(P.shouldTrip({ status: 500, json: true }), null); // 5xx: a network-type failure, not a limit
});

test('rollDay follows Dublin midnight, not the machine clock (DST end)', () => {
  const s = P.emptyState();
  s.day = '2026-10-24'; s.tripped = true; s.calls.msg = 120; s.peaks.call = 33;
  // 2026-10-24 23:30 UTC = 00:30 IST on 25 Oct
  const r = P.rollDay(s, Date.UTC(2026, 9, 24, 23, 30));
  assert.strictEqual(r.day, '2026-10-25');
  assert.strictEqual(r.tripped, false);
  assert.strictEqual(r.calls.msg, 0);
  assert.deepStrictEqual(r.history[r.history.length - 1], { date: '2026-10-24', calls: { msg: 120, post: 0, history: 0 }, peaks: { call: 33, cpu: 0, time: 0 }, trips: 1 });
  // same day: unchanged
  const same = P.rollDay(r, Date.UTC(2026, 9, 25, 22, 0)); // 22:00 GMT 25 Oct
  assert.strictEqual(same.day, '2026-10-25');
  assert.strictEqual(same.history.length, 1);
});

test('rollDay at DST start: 23:30 UTC 28 Mar is still 28 Mar in Dublin', () => {
  const s = P.emptyState(); s.day = '2026-03-28';
  assert.strictEqual(P.rollDay(s, Date.UTC(2026, 2, 28, 23, 30)).day, '2026-03-28');
  assert.strictEqual(P.rollDay(s, Date.UTC(2026, 2, 29, 0, 30)).day, '2026-03-29');
});

const week = (o = {}) => ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'].map((date, i) => ({
  date, calls: { msg: i < (o.busy == null ? 7 : o.busy) ? 60 : 10, post: 0, history: 0 },
  peaks: { call: o.peak != null && i === 3 ? o.peak : 39, cpu: 5, time: 5 }, trips: o.trip && i === 2 ? 1 : 0,
}));
const MON = Date.UTC(2026, 11, 7, 9, 0); // Monday 7 Dec, Dublin 09:00

test('rampDecision: a trip steps down, not below 1', () => {
  assert.strictEqual(P.rampDecision(week({ trip: true }), 2, MON), 1);
  assert.strictEqual(P.rampDecision(week({ trip: true }), 1, MON), 1);
});
test('rampDecision: missing days in the week holds', () => {
  assert.strictEqual(P.rampDecision(week().slice(1), 1, MON), 1);
});

test('usageLine has only the agreed keys', () => {
  const l = JSON.parse(P.usageLine({ nowMs: Date.UTC(2026, 11, 4, 10, 0), kind: 'messages', status: 200, usage: { call: 3, cpu: 1, time: 2, regainMin: 0 } }));
  assert.deepStrictEqual(Object.keys(l), ['at', 'kind', 'status', 'call', 'cpu', 'time', 'regainMin']);
  assert.strictEqual(l.at, '2026-12-04 10:00:00');
});

test('saveState / loadState keep a tripped day across a restart', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pace-')), 'api-state.json');
  assert.deepStrictEqual(P.loadState(f), P.emptyState());
  const s = P.emptyState(); s.day = '2026-12-04'; s.tripped = true; s.step = 2;
  P.saveState(f, s);
  assert.strictEqual(P.loadState(f).tripped, true);
  assert.strictEqual(P.loadState(f).step, 2);
  fs.writeFileSync(f, '{broken');
  assert.throws(() => P.loadState(f));
});

test('rate limit (Edgar 2026-12-07): Meta own rules only - one call at a time 2 s apart (Meta allows 2 a second), polls every minute, no hourly or daily caps', () => {
  const P2 = require('../01_capture/instagram/api/pace');
  assert.strictEqual(P2.gapMs('open', 1, () => 0.9), 500);
  assert.strictEqual(P2.gapMs('page', 1, () => 0.1), 500);
  assert.strictEqual(P2.nextPollMs(1, () => 0.5), 60000);
  assert.strictEqual(P2.stepOf(1).perPoll, Infinity);
  const now = Date.UTC(2026, 11, 5, 12);
  const s = { ...P2.emptyState(), day: '2026-12-05', calls: { msg: 5000, post: 500, history: 400 } };
  assert.strictEqual(P2.canCall({ ...s, recent: Array.from({ length: 500 }, (_, i) => now - i * 1000) }, 'post', now), true, 'no hourly cap');
  assert.strictEqual(P2.rampDecision([], 1, now), 1);
});

test('canCall: a tripped day blocks every bucket', () => {
  const P2 = require('../01_capture/instagram/api/pace');
  const s = { ...P2.emptyState(), tripped: true };
  for (const b of ['msg', 'post', 'history']) assert.strictEqual(P2.canCall(s, b, Date.now()), false);
});

test('canCall: when Meta own meter reads 90 % or more, the next call waits 10 min (Meta throttles at 100 %)', () => {
  const P2 = require('../01_capture/instagram/api/pace');
  const now = Date.UTC(2026, 11, 5, 6, 40);
  const s = { ...P2.emptyState(), day: '2026-12-05' };
  assert.strictEqual(P2.SOFT_PCT, 90);
  assert.strictEqual(P2.SOFT_GAP_MS, 10 * 60000);
  assert.strictEqual(P2.canCall({ ...s, lastUsage: { pct: 92, at: now - 60000 } }, 'msg', now), false, 'nearly full a minute ago: wait');
  assert.strictEqual(P2.canCall({ ...s, lastUsage: { pct: 92, at: now - 10 * 60000 } }, 'post', now), true, '10 min later: measure again');
  assert.strictEqual(P2.canCall({ ...s, lastUsage: { pct: 89, at: now - 1000 } }, 'msg', now), true, 'under 90 %: no pause');
});

test('apiSummary: one line for the heartbeat - state, calls today, last hour, usage now, peak today', () => {
  const P2 = require('../01_capture/instagram/api/pace');
  const now = Date.UTC(2026, 11, 6, 12);
  const s = { ...P2.emptyState(), day: '2026-12-06', calls: { msg: 10, post: 4, history: 0 }, peaks: { call: 5, cpu: 2, time: 41 },
    recent: [now - 1000, now - 2000, now - 7200000], lastUsage: { pct: 30, at: now - 60000 } };
  assert.strictEqual(P2.apiSummary(s, now, 'live'), 'meta=ok calls=14 hour=2 usage=30 peak=41');
  assert.match(P2.apiSummary({ ...s, lastUsage: { pct: 95, at: now - 60000 } }, now, 'live'), /^meta=slow /);
  assert.match(P2.apiSummary({ ...s, tripped: true }, now, 'live'), /^meta=stopped /);
  assert.match(P2.apiSummary({ ...s, tokenFailAt: now - 60000 }, now, 'live'), /^meta=token /);
  assert.match(P2.apiSummary(s, now, 'off'), /^meta=off /);
  assert.match(P2.apiSummary({ ...s, lastUsage: { pct: 55, at: now - 2 * 3600000 } }, now, 'live'), / usage=0 /, 'an hour-old reading has decayed');
});
