// Dashboard check 2026-12-04: no Sheets read is shared between requests, and the 06:30
// brief's early nightly DailyCounts row never hides the day's real count.
import { test } from 'node:test';
import assert from 'node:assert';
import { createData, metrics, today } from '../src/worker/data.ts';
import { fakeSheets, baseTabs, NOW } from './fake.ts';

// Live bug 2026-12-04: a read started by one request was shared with later ones. Cloudflare never settles a promise
// in a request other than the one that made it, so once the first request ended early, every later request got a 503.
test('a read that never finishes (its request ended) does not block later requests; finished data is still cached', async () => {
  const f = fakeSheets(baseTabs());
  const real = f.batchGet.bind(f);
  let hang = true;
  (f as any).batchGet = (r: string[]) => (hang ? (hang = false, new Promise(() => {})) : real(r));
  const data = createData(f, () => NOW);
  void data.snapshot(); // the first request's read: never settles
  const s = await Promise.race([data.snapshot(), new Promise((_, rej) => setTimeout(() => rej(new Error('blocked by the first read')), 200))]);
  assert.ok(s);
  const gets = () => f.calls.filter((c) => c.op === 'get').length;
  const n = gets();
  await data.snapshot();
  assert.strictEqual(gets(), n, 'a finished snapshot is reused within the cache time');
  hang = true;
  void data.leads();
  f.tabs.LeadState ||= [['handle', 'last_sender', 'last_msg_at', 'last_in_at', 'last_out_at', 'display_name']];
  assert.ok(await Promise.race([data.leads(), new Promise((_, rej) => setTimeout(() => rej(new Error('leads blocked')), 200))]));
});

test('a write (clear) during a load: the load in flight is not cached, the next request reads again', async () => {
  const f = fakeSheets(baseTabs());
  const data = createData(f, () => NOW);
  const p = data.snapshot();
  data.clear();
  await p;
  const before = f.calls.length;
  await data.snapshot();
  assert.ok(f.calls.length > before);
});

test('metrics: a nightly row computed on or before its own date (06:30 brief) does not hide the end_shift count', () => {
  const row = (date: string, w: number, source: string, computed: string) => ({ date, welcome_dms: w, killshots: 0, call_bookings: 0, source, computed_at: computed, partial: 'no' });
  // NOW is Wed 2026-12-02 12:00 Dublin: yesterday 12-01, week 11-30..12-02.
  const daily = [
    row('2026-11-30', 4, 'nightly', '2026-12-01 06:30:10'),
    row('2026-12-01', 0, 'nightly', '2026-12-01 06:30:40'), // early snapshot: skipped
    row('2026-12-01', 9, 'end_shift', '2026-12-01 21:00:50'),
    row('2026-12-02', 0, 'nightly', '2026-12-02 06:30:40'), // today's early snapshot: not counted yet
  ];
  const m = metrics({ daily } as never, NOW)!;
  assert.deepStrictEqual([m.yesterday.found, m.yesterday.welcome_dms], [true, 9]);
  assert.deepStrictEqual([m.week.welcome_dms, m.week.days], [13, 2]);
  // A later nightly (computed the next morning) still wins over end_shift.
  const m2 = metrics({ daily: [...daily, row('2026-12-01', 11, 'nightly', '2026-12-02 06:30:20')] } as never, NOW)!;
  assert.strictEqual(m2.yesterday.welcome_dms, 11);
});

test('a TodayList when the Sheet turned into a date (serial number) comes out as yyyy-mm-dd', async () => {
  const t = baseTabs();
  const h = t.TodayList[0] as string[];
  const r = h.map(() => '') as unknown[];
  r[h.indexOf('section')] = 'outcomes'; r[h.indexOf('handle')] = 'need_a'; r[h.indexOf('when')] = 46337; r[h.indexOf('time')] = '11:30';
  t.TodayList.push(r);
  const s = await createData(fakeSheets(t), () => NOW).snapshot();
  const it = today(s, NOW).outcomes.find((i) => i.handle === 'need_a');
  assert.strictEqual(it?.when, '2026-11-11');
});

test('metrics for the charts: last 30 days (no row = null, never 0), last 6 months of calls, last week to the same weekday', () => {
  const row = (date: string, w: number, k: number, c: number) => ({ date, welcome_dms: w, killshots: k, call_bookings: c, source: 'end_shift', computed_at: `${date} 21:00:00`, partial: 'no' });
  // NOW is Wed 2026-12-02: 30 days = 11-03..12-02; this week Mon 11-30..Wed 12-02; last week Mon 11-23..Wed 11-25.
  const daily = [
    row('2026-06-10', 1, 0, 9), // June: outside the 6 months
    row('2026-10-05', 0, 0, 2), row('2026-10-20', 0, 0, 1),
    row('2026-11-02', 5, 5, 5), // outside the 30 days, inside November
    row('2026-11-03', 2, 1, 0),
    row('2026-11-23', 3, 1, 1), row('2026-11-25', 4, 2, 0), row('2026-11-26', 50, 50, 50), // Thu: past last week's span
    row('2026-12-01', 6, 2, 1),
  ];
  const m = metrics({ daily } as never, NOW)!;
  assert.strictEqual(m.days.length, 30);
  assert.deepStrictEqual(m.days[0], { date: '2026-11-03', welcome_dms: 2, killshots: 1, call_bookings: 0 });
  assert.deepStrictEqual(m.days[1], { date: '2026-11-04', welcome_dms: null, killshots: null, call_bookings: null });
  assert.strictEqual(m.days[29].date, '2026-12-02');
  assert.deepStrictEqual(m.months.map((x) => [x.month, x.call_bookings]), [['2026-07', null], ['2026-08', null], ['2026-09', null], ['2026-10', 3], ['2026-11', 56], ['2026-12', 1]]);
  assert.deepStrictEqual(m.lastWeek, { from: '2026-11-23', to: '2026-11-25', welcome_dms: 7, killshots: 3, call_bookings: 1, partial: false, days: 2 });
});
