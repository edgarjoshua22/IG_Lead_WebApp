'use strict';
const test = require('node:test');
const assert = require('node:assert');
const C = require('../01_capture/instagram/reader/core.js');

const HOUR = 3600000;
const MIN = 60000;
const at = (iso) => Date.parse(iso);

test('exports: constants and globalThis.ReaderCore', () => {
  assert.strictEqual(C.RELOAD_EVERY_MS, 300000);
  assert.strictEqual(C.MAX_SCROLLS, 6);
  assert.deepStrictEqual(C.CEILING_STEPS, [280, 380, 480]);
  assert.strictEqual(globalThis.ReaderCore, C);
});

test('dublinParts: winter and summer offsets, weekday', () => {
  const w = C.dublinParts(at('2026-01-15T08:05:00Z'));
  assert.deepStrictEqual([w.date, w.minutes, w.weekday], ['2026-01-15', 485, 'Thu']);
  const s = C.dublinParts(at('2026-07-15T23:30:00Z')); // 00:30 next day in IST
  assert.deepStrictEqual([s.date, s.minutes], ['2026-07-16', 30]);
});

test('inActiveWindow: winter times', () => {
  const d = (hhmm) => at(`2026-01-15T${hhmm}:00Z`); // GMT == Dublin
  for (const t of ['06:30', '06:45', '08:00', '23:29']) assert.strictEqual(C.inActiveWindow(d(t)), true, t);
  for (const t of ['07:00', '07:15', '07:59', '23:30', '03:00']) assert.strictEqual(C.inActiveWindow(d(t)), false, t);
});

test('inActiveWindow: DST changeover days use the real UTC instant', () => {
  assert.strictEqual(C.inActiveWindow(at('2026-03-29T07:00:00Z')), true); // 08:00 IST
  assert.strictEqual(C.inActiveWindow(at('2026-03-29T06:30:00Z')), false); // 07:30 IST
  assert.strictEqual(C.inActiveWindow(at('2026-10-25T08:00:00Z')), true); // 08:00 GMT
  assert.strictEqual(C.inActiveWindow(at('2026-10-25T07:30:00Z')), false); // 07:30 GMT
});

test('gapMs bounds', () => {
  assert.strictEqual(C.gapMs(0), 30000);
  assert.ok(C.gapMs(0.9999999) < 60000);
  assert.strictEqual(C.gapMs(0.5), 45000);
});

// used: the reader's own actions that day; a trip-free day counts toward the streak only at >= 20.
const days = (n, end, trips = 0, used = 20) => {
  const out = [];
  const e = Date.parse(end + 'T12:00:00Z');
  for (let i = n; i >= 1; i--) out.push({ date: new Date(e - i * 86400000).toISOString().slice(0, 10), trips, used });
  return out;
};

test('ceilingFor: ramp per P8', () => {
  const today = '2026-02-20';
  assert.strictEqual(C.ceilingFor([], today), 280);
  assert.strictEqual(C.ceilingFor(days(6, today), today), 280);
  assert.strictEqual(C.ceilingFor(days(7, today), today), 380);
  assert.strictEqual(C.ceilingFor(days(14, today), today), 480);
  assert.strictEqual(C.ceilingFor(days(40, today), today), 480);
});

test('ceilingFor: trips step down (min 280) and reset the streak', () => {
  const today = '2026-02-20';
  const h = days(15, today); // 14 clean days (level 480), then a trip yesterday
  h[h.length - 1].trips = 1;
  assert.strictEqual(C.ceilingFor(h, today), 380);
  const h2 = days(8, today); // 7 clean days (level 380), then a trip
  h2[7].trips = 2;
  assert.strictEqual(C.ceilingFor(h2, today), 280);
  assert.strictEqual(C.ceilingFor([{ date: '2026-02-19', trips: 1 }], today), 280); // floor
});

test('ceilingFor: absent days do not break the streak; trip today is 0', () => {
  const today = '2026-03-20';
  const sparse = days(14, today).filter((_, i) => i % 2 === 0); // 7 entries, gaps between
  assert.strictEqual(C.ceilingFor(sparse, today), 380);
  assert.strictEqual(C.ceilingFor([{ date: today, trips: 1 }], today), 0);
  assert.strictEqual(C.ceilingFor(days(14, today).concat([{ date: today, trips: 1 }]), today), 0);
});

test('ceilingFor: a trip-free day with fewer than 20 reader actions neither counts nor breaks the streak', () => {
  const today = '2026-02-20';
  assert.strictEqual(C.MIN_STREAK_ACTIONS, 20);
  assert.strictEqual(C.ceilingFor(days(7, today, 0, 19), today), 280);
  assert.strictEqual(C.ceilingFor(days(7, today).map((h) => ({ date: h.date, trips: 0 })), today), 280); // used not recorded
  const mixed = days(10, today); // 10 days, 3 of them quiet
  for (const i of [1, 4, 6]) mixed[i].used = 3;
  assert.strictEqual(C.ceilingFor(mixed, today), 380); // 7 busy days
  const quietTrip = days(8, today);
  quietTrip[7] = { date: quietTrip[7].date, trips: 1, used: 0 }; // a trip always counts as a trip
  assert.strictEqual(C.ceilingFor(quietTrip, today), 280);
});

test('readerCapFor and CLAUDE_RESERVE: Reader 200 (120 inbox + 80 followers/likers) / Claude 80 at 280; any rise goes to the inbox', () => {
  assert.strictEqual(C.CLAUDE_RESERVE, 80);
  assert.strictEqual(C.ENGAGE_SHARE, 80);
  assert.deepStrictEqual([280, 380, 480].map(C.readerCapFor), [200, 300, 400]);
  assert.deepStrictEqual([280, 380, 480].map(C.inboxCapFor), [120, 220, 320]);
  assert.strictEqual(C.inboxCapFor(100), 0);
  assert.strictEqual(C.readerCapFor(0), 0);
  assert.strictEqual(C.readerCapFor(50), 0);
  assert.strictEqual(C.readerCapFor(undefined), 0);
});

test('remainingActiveMs / activeMsBetween: both windows, minute precision', () => {
  const d = (hhmm) => at(`2026-01-15T${hhmm}:00Z`);
  assert.strictEqual(C.remainingActiveMs(d('06:00')), (30 + 930) * MIN);
  assert.strictEqual(C.remainingActiveMs(d('06:40')), (20 + 930) * MIN);
  assert.strictEqual(C.remainingActiveMs(d('07:30')), 930 * MIN);
  assert.strictEqual(C.remainingActiveMs(d('12:00')), 690 * MIN);
  assert.strictEqual(C.remainingActiveMs(d('23:29')), 1 * MIN);
  assert.strictEqual(C.remainingActiveMs(d('23:45')), 0);
  assert.strictEqual(C.activeMsBetween(d('06:50'), d('08:10')), 20 * MIN);
  assert.strictEqual(C.activeMsBetween(d('23:00'), at('2026-01-16T08:05:00Z')), (30 + 30 + 5) * MIN);
  assert.strictEqual(C.activeMsBetween(d('12:00'), d('11:00')), 0);
});

// nextAction. readerCap 10000 keeps the stretch below the 30-60 s gap, so the gap rules read directly.
const NOW = at('2026-01-15T12:00:00Z'); // Thu 12:00 Dublin, inside window
const base = (o) => Object.assign({
  paused: false, tripped: false, visible: true, used: 0, ceiling: 200, readerCap: 10000,
  lastReloadAt: NOW - 1 * MIN, scrollsThisCycle: 0, lowestCaptureFresh: false, queue: [], rand: () => 0,
}, o);

test('nextAction: reader cap (ceiling - 80) stops the reader; with no readerCap it is derived from the ceiling', () => {
  const q = [{ threadId: 'a', kind: 'due', priority: 1 }];
  const s = (o) => { const x = base(Object.assign({ lastReloadAt: NOW - HOUR, queue: q }, o)); if (!('readerCap' in o)) delete x.readerCap; return x; };
  assert.notStrictEqual(C.nextAction(s({ used: 119 }), NOW).action, 'wait');
  const w = C.nextAction(s({ used: 120 }), NOW);
  assert.deepStrictEqual([w.action, w.waitMs], ['wait', 300000]);
  assert.notStrictEqual(C.nextAction(s({ used: 120, readerCap: 150 }), NOW).action, 'wait');
  assert.strictEqual(C.nextAction(s({ used: 200, readerCap: 500 }), NOW).action, 'wait'); // the full ceiling still binds
});

test('nextAction: the gap is stretched to spread the remaining reader budget over the window', () => {
  const s = (o) => base(Object.assign({ readerCap: 120, lastReloadAt: NOW - HOUR }, o));
  // 12:00 -> 690 active minutes left
  assert.strictEqual(C.nextAction(s({ used: 0 }), NOW).waitMs, Math.floor(690 * MIN / 120));
  assert.strictEqual(C.nextAction(s({ used: 60 }), NOW).waitMs, Math.floor(690 * MIN / 60));
  const q = [{ threadId: 'x', kind: 'due', priority: 1 }];
  assert.strictEqual(C.nextAction(s({ used: 0, lastReloadAt: NOW - MIN, queue: q }), NOW).waitMs, Math.floor(690 * MIN / 120)); // open
  assert.strictEqual(C.nextAction(s({ used: 0, lastReloadAt: NOW - MIN, lowestCaptureFresh: true }), NOW).waitMs, Math.floor(690 * MIN / 120)); // scroll
  // late in the day with budget to spare: the 30-60 s gap is the floor
  assert.strictEqual(C.nextAction(s({ used: 0 }), at('2026-01-15T23:20:00Z')).waitMs, 30000);
  assert.strictEqual(C.nextAction(s({ used: 119 }), at('2026-01-15T23:20:00Z')).waitMs, 10 * MIN);
});

test('turn sharing: the first turn of each window reloads; then a reload waits max(5 min, 3 x pacedGap)', () => {
  const s = (o) => base(Object.assign({ readerCap: 120, queue: [{ threadId: 'q', kind: 'due', priority: 1 }] }, o));
  // 08:00 window opens: last reload was in the 06:30 window -> reload first, whatever the queue
  assert.strictEqual(C.nextAction(s({ lastReloadAt: at('2026-01-15T06:55:00Z') }), at('2026-01-15T08:00:00Z')).action, 'reload');
  assert.strictEqual(C.nextAction(s({ lastReloadAt: at('2026-01-14T23:20:00Z') }), at('2026-01-15T06:31:00Z')).action, 'reload');
  assert.strictEqual(C.nextAction(s({ lastReloadAt: null }), NOW).action, 'reload');
  // 12:00, 0 used: pacedGap = 690 min / 120 = 5.75 min, so the reload spacing is 17.25 min
  const paced = Math.floor(690 * MIN / 120);
  assert.strictEqual(C.nextAction(s({ lastReloadAt: NOW - 3 * paced + 1000 }), NOW).action, 'open');
  assert.strictEqual(C.nextAction(s({ lastReloadAt: NOW - 3 * paced }), NOW).action, 'reload');
  // late in the day the 5-min floor governs
  const late = at('2026-01-15T23:00:00Z');
  assert.strictEqual(C.nextAction(s({ lastReloadAt: late - 4 * MIN }), late).action, 'open');
  assert.strictEqual(C.nextAction(s({ lastReloadAt: late - 5 * MIN }), late).action, 'reload');
});

test('turn sharing: with nothing to scroll or open, reload once 5 min have passed, else wait for it', () => {
  const s = (o) => base(Object.assign({ readerCap: 120, queue: [] }, o));
  assert.strictEqual(C.nextAction(s({ lastReloadAt: NOW - 5 * MIN }), NOW).action, 'reload');
  const w = C.nextAction(s({ lastReloadAt: NOW - 2 * MIN }), NOW);
  assert.deepStrictEqual([w.action, w.waitMs], ['wait', 3 * MIN]);
  assert.strictEqual(C.windowStartMs(NOW), at('2026-01-15T08:00:00Z'));
  assert.strictEqual(C.windowStartMs(at('2026-01-15T06:45:30Z')), at('2026-01-15T06:30:00Z'));
  assert.strictEqual(C.windowStartMs(at('2026-01-15T07:30:00Z')), null);
});

// The whole day with the real nextAction (the final review's scratchpad simulation, made a test): the reader never
// passes its cap, so Claude's 80 stay for the 23:30 scan, the share lasts into the evening, and (turn sharing) the
// queue gets real opens. Model: every reload leaves the lowest capture fresh (one scroll follows), opens never do.
function simulateDay(queueLen, date, ceiling = 280) {
  let t = Date.parse(date + 'T06:30:00Z'); // GMT in winter: the Dublin wall clock
  const end = Date.parse(date + 'T23:30:00Z');
  const readerCap = C.inboxCapFor(ceiling); // the inbox share (the service passes inboxCap; no followers/likers work here)
  const st = { paused: false, tripped: false, visible: true, used: 0, ceiling, inboxCap: readerCap, lastReloadAt: null, scrollsThisCycle: 0,
    lowestCaptureFresh: false, rand: () => 0.5,
    queue: Array.from({ length: queueLen }, (_, i) => ({ threadId: String(100000 + i), kind: 'verify' })) };
  const counts = { reload: 0, scroll: 0, open: 0 };
  const reloads = []; // [{at, pacedGap}]
  const firstInWindow = {}; // window start (ms) -> first action
  let usedAt11 = null;
  let lastActionAt = null;
  while (t < end) {
    if (usedAt11 === null && t >= Date.parse(date + 'T11:00:00Z')) usedAt11 = st.used;
    const pacedGap = Math.floor(C.remainingActiveMs(t) / Math.max(1, readerCap - st.used));
    const a = C.nextAction(st, t);
    if (a.action === 'wait') { t += Math.max(a.waitMs, 30000); continue; }
    const ws = C.windowStartMs(t);
    if (!(ws in firstInWindow)) firstInWindow[ws] = a.action;
    st.used++; counts[a.action]++; lastActionAt = t;
    if (a.action === 'reload') { reloads.push({ at: t, pacedGap }); st.lastReloadAt = t; st.scrollsThisCycle = 0; st.lowestCaptureFresh = true; }
    if (a.action === 'scroll') { st.scrollsThisCycle++; st.lowestCaptureFresh = false; }
    if (a.action === 'open') st.queue.shift();
    t += a.waitMs + 15000; // the gap plus the average 30 s alarm granularity
  }
  return { counts, used: st.used, usedAt11, lastActionAt, left: ceiling - st.used, readerCap, reloads, firstInWindow };
}

const DAY = '2026-11-30';
const W1 = Date.parse(DAY + 'T06:30:00Z');
const W2 = Date.parse(DAY + 'T08:00:00Z');
const sims = {};
for (const ceiling of [280, 380, 480]) {
  for (const [label, n] of [['empty queue', 0], ['341-item queue', 341]]) {
    test(`simulated day at ${ceiling}, ${label}: within the cap, reserve intact, reloads at both window starts`, (t) => {
      const r = simulateDay(n, DAY, ceiling);
      sims[ceiling + ':' + n] = r;
      t.diagnostic(`${ceiling} ${label}: ${JSON.stringify(r.counts)} used ${r.used}/${r.readerCap} (by 11:00 ${r.usedAt11}), last action ${new Date(r.lastActionAt).toISOString()}`);
      assert.ok(r.used <= r.readerCap, 'used ' + r.used);
      assert.ok(r.left >= C.CLAUDE_RESERVE, 'left for the 23:30 scan: ' + r.left);
      assert.ok(r.usedAt11 < r.readerCap / 2, 'by 11:00 only ' + r.usedAt11 + ' used');
      assert.ok(r.lastActionAt >= Date.parse(DAY + 'T22:30:00Z'), 'last action ' + new Date(r.lastActionAt).toISOString());
      assert.ok(r.used >= r.readerCap * 0.8, 'most of the share is used: ' + r.used);
      assert.deepStrictEqual([r.firstInWindow[W1], r.firstInWindow[W2]], ['reload', 'reload']);
      // reload spacing inside a window: never under 5 min; with a queue, at least 3 x pacedGap (or 5 min); never
      // longer than that spacing plus the two turns it can take to come round
      for (let i = 1; i < r.reloads.length; i++) {
        const cur = r.reloads[i];
        const prev = r.reloads[i - 1];
        if (C.windowStartMs(cur.at) !== C.windowStartMs(prev.at)) continue;
        const gapMs = cur.at - prev.at;
        assert.ok(gapMs >= C.RELOAD_EVERY_MS, 'reloads ' + gapMs + ' ms apart');
        const spacing = Math.max(C.RELOAD_EVERY_MS, 3 * prev.pacedGap);
        if (n) assert.ok(gapMs >= spacing, 'queue day: ' + gapMs + ' < ' + spacing);
        assert.ok(gapMs <= spacing + 2 * Math.max(60000, prev.pacedGap) + 60000, 'reloads ' + gapMs + ' ms apart, spacing ' + spacing);
      }
      if (n && ceiling === 280) {
        assert.ok(r.counts.open >= 30, 'opens ' + r.counts.open);
        assert.ok(r.counts.reload >= 25, 'reloads ' + r.counts.reload);
      }
      if (!n) assert.strictEqual(r.counts.open, 0);
    });
  }
}
test('simulated 341-item days: opens grow with the ceiling', () => {
  const opens = [280, 380, 480].map((c) => simulateDay(341, DAY, c).counts.open);
  assert.ok(opens[0] < opens[1] && opens[1] < opens[2], JSON.stringify(opens));
});

test('nextAction: a hidden (minimized or covered) tab still acts (Edgar 2026-12-06)', () => {
  const a = C.nextAction(base({ visible: false, lastReloadAt: NOW - HOUR, queue: [{ threadId: 'a', kind: 'due', priority: 1 }] }), NOW);
  assert.notStrictEqual(a.action, 'wait');
});

test('nextAction: each wait rule', () => {
  for (const o of [{ paused: true }, { tripped: true }, { used: 200 }, { used: 250 }]) {
    const a = C.nextAction(base(Object.assign({ lastReloadAt: NOW - HOUR, queue: [{ threadId: 'a', kind: 'due', priority: 1 }] }, o)), NOW);
    assert.strictEqual(a.action, 'wait', JSON.stringify(o));
    assert.ok(a.waitMs > 0);
  }
  const out = C.nextAction(base({ lastReloadAt: 0 }), at('2026-01-15T03:00:00Z'));
  assert.strictEqual(out.action, 'wait');
  assert.strictEqual(out.waitMs, HOUR); // next window is 3.5 h away, capped at 1 h
  const near = C.nextAction(base({ lastReloadAt: 0 }), at('2026-01-15T06:00:00Z'));
  assert.strictEqual(near.waitMs, 30 * MIN); // 06:30 opens
  const gap = C.nextAction(base({ lastReloadAt: 0 }), at('2026-01-15T07:10:00Z'));
  assert.strictEqual(gap.waitMs, 50 * MIN); // 08:00 opens
});

test('nextAction: paused beats a due reload', () => {
  assert.strictEqual(C.nextAction(base({ paused: true, lastReloadAt: 0 }), NOW).action, 'wait');
});

test('nextAction: reload when 5 min since last reload (or never)', () => {
  const a = C.nextAction(base({ lastReloadAt: NOW - 5 * MIN }), NOW);
  assert.strictEqual(a.action, 'reload');
  assert.strictEqual(a.waitMs, 30000);
  assert.strictEqual(C.nextAction(base({ lastReloadAt: null }), NOW).action, 'reload');
  assert.strictEqual(C.nextAction(base({ lastReloadAt: NOW - 4 * MIN - 59000 }), NOW).action, 'wait');
});

test('nextAction: reload outranks scroll and open', () => {
  const a = C.nextAction(base({ lastReloadAt: NOW - 6 * MIN, lowestCaptureFresh: true, queue: [{ threadId: 'x', kind: 'due', priority: 5 }] }), NOW);
  assert.strictEqual(a.action, 'reload');
});

test('nextAction: scroll while lowest capture fresh and < 6 scrolls', () => {
  const q = [{ threadId: 'x', kind: 'due', priority: 1 }];
  const a = C.nextAction(base({ lowestCaptureFresh: true, scrollsThisCycle: 5, queue: q }), NOW);
  assert.strictEqual(a.action, 'scroll');
  assert.strictEqual(a.waitMs, 30000);
  const b = C.nextAction(base({ lowestCaptureFresh: true, scrollsThisCycle: 6, queue: q }), NOW);
  assert.strictEqual(b.action, 'open');
  assert.strictEqual(b.threadId, 'x');
  const c = C.nextAction(base({ lowestCaptureFresh: false, scrollsThisCycle: 0 }), NOW);
  assert.notStrictEqual(c.action, 'scroll');
});

test('nextAction: open picks highest priority; ties keep queue order; kind is fallback', () => {
  const q = [
    { threadId: 'v', kind: 'verify', priority: 1 },
    { threadId: 'g', kind: 'gap', priority: 9 },
    { threadId: 'd', kind: 'due', priority: 5 },
    { threadId: 'g2', kind: 'gap', priority: 9 },
  ];
  const a = C.nextAction(base({ queue: q }), NOW);
  assert.strictEqual(a.action, 'open');
  assert.strictEqual(a.threadId, 'g');
  assert.strictEqual(a.waitMs, 30000);
  const noPrio = [{ threadId: 'v', kind: 'verify' }, { threadId: 'd', kind: 'due' }, { threadId: 's', kind: 'stale' }];
  assert.strictEqual(C.nextAction(base({ queue: noPrio }), NOW).threadId, 's');
  assert.ok(C.KIND_PRIORITY.gap > C.KIND_PRIORITY.due && C.KIND_PRIORITY.due > C.KIND_PRIORITY.verify);
  assert.ok(C.KIND_PRIORITY.stale > C.KIND_PRIORITY.due);
});

test('nextAction: pure; empty queue waits until next reload', () => {
  const s = base({ lastReloadAt: NOW - 2 * MIN });
  const copy = JSON.stringify(s);
  const a = C.nextAction(s, NOW);
  assert.strictEqual(JSON.stringify(s), copy);
  assert.strictEqual(a.action, 'wait');
  assert.strictEqual(a.waitMs, 3 * MIN);
});

test('nextAction: without state.rand uses Math.random (waitMs within 30-60 s)', () => {
  const s = base({ lastReloadAt: NOW - 6 * MIN });
  delete s.rand;
  const a = C.nextAction(s, NOW);
  assert.ok(a.waitMs >= 30000 && a.waitMs < 60000);
});

test('holdsUnread', () => {
  const now = at('2026-01-15T12:00:00Z');
  const cap = (ts, out) => ({ msgs: [{ ts, out, type: 'text', text: 'x' }, { ts: ts - HOUR, out: !out, type: 'text', text: 'y' }] });
  assert.strictEqual(C.holdsUnread(cap(now - 2 * HOUR, false), now, 3), true);
  assert.strictEqual(C.holdsUnread(cap(now - 4 * HOUR, false), now, 3), false);
  assert.strictEqual(C.holdsUnread(cap(now - 1 * HOUR, true), now, 3), false);
  assert.strictEqual(C.holdsUnread({ msgs: [] }, now, 3), false);
  assert.strictEqual(C.holdsUnread(null, now, 3), false);
  assert.strictEqual(C.holdsUnread(cap(now - 3 * HOUR, false), now, 3), false); // exactly at hold: released
});

test('holdsUnread fails closed on malformed inbound data', () => {
  const now = at('2026-01-15T12:00:00Z');
  const m = (o) => ({ msgs: [Object.assign({ out: false, type: 'text', text: 'x' }, o)] });
  assert.strictEqual(C.holdsUnread(m({}), now, 3), true); // ts missing
  assert.strictEqual(C.holdsUnread(m({ ts: 'abc' }), now, 3), true);
  assert.strictEqual(C.holdsUnread(m({ ts: now - 10 * HOUR }), now, undefined), true);
  assert.strictEqual(C.holdsUnread(m({ ts: now - 10 * HOUR }), now, NaN), true);
  assert.strictEqual(C.holdsUnread(m({ out: true, ts: 'abc' }), now, 3), false);
});

test('gapMs clamps rand to [30000, 60000)', () => {
  assert.ok(C.gapMs(1) < 60000 && C.gapMs(1) >= 30000);
  assert.strictEqual(C.gapMs(-1), 30000);
});

test('isPartial exported from core matches the service old cases', () => {
  assert.strictEqual(C.PARTIAL_LOSS_MS, 60 * MIN);
  assert.strictEqual(C.PARTIAL_CAP_BEFORE_MIN, 1200);
  assert.strictEqual(C.isPartial({ date: '2026-11-20', lossMs: 0 }), false);
  assert.strictEqual(C.isPartial({ date: '2026-11-20', lossMs: 60 * MIN }), false);
  assert.strictEqual(C.isPartial({ date: '2026-11-20', lossMs: 60 * MIN + 1 }), true);
  assert.strictEqual(C.isPartial({ date: '2026-11-20', lossMs: 0, capAt: at('2026-11-20T15:00:00Z') }), true);
  assert.strictEqual(C.isPartial({ date: '2026-11-20', lossMs: 0, capAt: at('2026-11-20T21:00:00Z') }), false);
  assert.strictEqual(C.isPartial({ date: '2026-11-20', lossMs: 0, capAt: at('2026-11-19T15:00:00Z') }), false);
});

// Phase 9: the reader's 200 at 280 = 120 inbox + 80 followers/likers; inbox work first.
const ENG = { action: 'followers', target: 'fake_owner' };
const p9 = (o) => base(Object.assign({ ceiling: 280, readerCap: 200, inboxCap: 120, used: 10, inboxUsed: 10, engageUsed: 0, onInbox: true, lastReloadAt: NOW - 2 * MIN, queue: [], engage: ENG }, o));

test('P9: with the inbox share spent, an engage action is still returned; with the engage share spent, only inbox work', () => {
  const a = C.nextAction(p9({ used: 125, inboxUsed: 120, engageUsed: 5 }), NOW);
  assert.deepStrictEqual([a.action, a.target], ['followers', 'fake_owner']);
  assert.ok(a.waitMs >= 30000);
  assert.strictEqual(C.nextAction(p9({ used: 90, inboxUsed: 10, engageUsed: 80 }), NOW).action, 'wait');
  assert.strictEqual(C.nextAction(p9({ used: 200, inboxUsed: 120, engageUsed: 80 }), NOW).action, 'wait');
});

test('turns alternate (2026-12-06): a due engage action beats inbox work unless the last action was one; escroll always continues', () => {
  const q = { queue: [{ threadId: '12345', kind: 'due', priority: 20 }] };
  assert.strictEqual(C.nextAction(p9(q), NOW).action, 'followers', 'a busy inbox used to starve followers all day');
  assert.strictEqual(C.nextAction(p9({ ...q, lastWasEngage: true }), NOW).action, 'open', 'then the inbox gets its turn');
  assert.strictEqual(C.nextAction(p9({ ...q, lastWasEngage: true, engage: { action: 'escroll', target: 'fake_owner' } }), NOW).action, 'escroll');
  assert.strictEqual(C.nextAction(p9({ ...q, engage: null }), NOW).action, 'open', 'nothing due on the lists: inbox');
});

test('P9: after an engage turn, inbox work comes first; after an engage action the next open becomes reload', () => {
  const q = [{ threadId: '12345', kind: 'due', priority: 20 }];
  assert.strictEqual(C.nextAction(p9({ queue: q, lastWasEngage: true }), NOW).action, 'open');
  assert.strictEqual(C.nextAction(p9({ queue: q, onInbox: false, lastWasEngage: true }), NOW).action, 'reload');
  assert.strictEqual(C.nextAction(p9({ lowestCaptureFresh: true, onInbox: false, lastWasEngage: true }), NOW).action, 'reload');
  assert.strictEqual(C.nextAction(p9({}), NOW).action, 'followers', 'nothing to do on the inbox: engage');
  assert.strictEqual(C.nextAction(p9({ engage: null }), NOW).action, 'wait');
});

test('P9: without inboxCap (old callers) nextAction never returns an engage action', () => {
  assert.strictEqual(C.nextAction(p9({ inboxCap: undefined }), NOW).action, 'wait');
});

test('linkWanted (2026-12-06): one inbox reload even with the inbox off (inboxCap 0); an escroll in progress finishes first', () => {
  assert.strictEqual(C.nextAction(p9({ inboxCap: 0, linkWanted: true }), NOW).action, 'reload');
  assert.strictEqual(C.nextAction(p9({ inboxCap: 0, linkWanted: true, engage: { action: 'escroll', target: 'fake_owner' } }), NOW).action, 'escroll');
  assert.strictEqual(C.nextAction(p9({ inboxCap: 0 }), NOW).action, 'followers');
  assert.strictEqual(C.nextAction(p9({ inboxCap: 0, linkWanted: true, paused: true }), NOW).action, 'wait');
});

test('nextAction: force (dashboard reader mode On, Edgar 2026-12-11) acts outside the window; pause, trips and caps still stop it', () => {
  const NIGHT = at('2026-01-15T02:00:00Z'); // 02:00 Dublin, outside the window
  const s = (o) => base(Object.assign({ lastReloadAt: NIGHT - HOUR, queue: [{ threadId: 'a', kind: 'due', priority: 1 }] }, o));
  assert.strictEqual(C.nextAction(s({}), NIGHT).action, 'wait');
  assert.notStrictEqual(C.nextAction(s({ force: true }), NIGHT).action, 'wait');
  assert.strictEqual(C.nextAction(s({ force: true, paused: true }), NIGHT).action, 'wait');
  assert.strictEqual(C.nextAction(s({ force: true, tripped: true }), NIGHT).action, 'wait');
  assert.strictEqual(C.nextAction(s({ force: true, used: 200 }), NIGHT).action, 'wait');
});
