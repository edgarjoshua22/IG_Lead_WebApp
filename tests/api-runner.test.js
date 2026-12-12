const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const P = require('../01_capture/instagram/api/pace');
const { createApiRunner } = require('../01_capture/instagram/api/runner');

// Dublin is GMT in December: UTC == Dublin wall clock.
const D = (day, h, m = 0) => Date.UTC(2026, 11, day, h, m);
const MIN = 60000;

function setup({ start = D(4, 9), state } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-'));
  const stateFile = path.join(dir, 'api-state.json');
  if (state) P.saveState(stateFile, state);
  const t = { now: start, polls: [], compares: [], posts: [], logs: [], notices: [], pollResult: { stopped: null }, resolvePoll: null };
  const runner = createApiRunner({
    stateFile, clock: () => t.now, rand: () => 0,
    capturesDirFor: (mode) => `dir-${mode}`,
    poll: (o) => { t.polls.push({ ...o, at: t.now }); return new Promise((r) => { t.resolvePoll = () => r(t.pollResult); }); },
    compare: async (date) => { t.compares.push(date); },
    posts: async () => { t.posts.push(t.now); return { stopped: null }; },
    log: async (status, detail) => { t.logs.push([status, detail]); },
    notice: async (text) => { t.notices.push(text); },
  });
  const tick = async (mode = 'trial', o = {}) => runner.tick({ mode, paused: false, ...o });
  return { t, runner, tick, stateFile };
}
const flush = () => new Promise((r) => setImmediate(r));

test('off never polls, never posts', async () => {
  const s = setup();
  await s.tick('off');
  s.t.now = D(4, 7, 0); await s.tick('off');
  assert.deepStrictEqual(s.t.polls, []);
  assert.deepStrictEqual(s.t.posts, []);
});

test('trial polls inside the window into the trial folder, not outside, not when paused', async () => {
  const s = setup({ start: D(4, 7, 30) }); // 07:30 is outside the window
  await s.tick();
  assert.strictEqual(s.t.polls.length, 0);
  s.t.now = D(4, 9); await s.tick('trial', { paused: true });
  assert.strictEqual(s.t.polls.length, 0);
  await s.tick();
  assert.strictEqual(s.t.polls.length, 1);
  assert.strictEqual(s.t.polls[0].capturesDir, 'dir-trial');
});

test('one poll at a time; the next starts 1 min after the last one ended (Edgar 2026-12-07)', async () => {
  const s = setup();
  await s.tick();
  s.t.now += 3 * MIN; await s.tick();
  assert.strictEqual(s.t.polls.length, 1, 'a running poll blocks a new one');
  s.t.resolvePoll(); await flush(); await flush();
  const ended = s.t.now;
  s.t.now = ended + MIN / 2; await s.tick();
  assert.strictEqual(s.t.polls.length, 1);
  s.t.now = ended + MIN; await s.tick();
  assert.strictEqual(s.t.polls.length, 2);
});

test('live polls into the live folder', async () => {
  const s = setup();
  await s.tick('live');
  assert.strictEqual(s.t.polls[0].capturesDir, 'dir-live');
});

test('trial: compare once a day, after 23:30', async () => {
  const s = setup({ start: D(4, 23, 29) });
  await s.tick(); assert.deepStrictEqual(s.t.compares, []);
  s.t.now = D(4, 23, 31); await s.tick(); await s.tick();
  assert.deepStrictEqual(s.t.compares, ['2026-12-04']);
  s.t.now = D(5, 23, 40); await s.tick('live');
  assert.deepStrictEqual(s.t.compares, ['2026-12-04'], 'live mode does not compare');
});

test('posts once a day after 06:00, in any mode but off', async () => {
  const s = setup({ start: D(4, 5, 59) });
  await s.tick('trial'); assert.strictEqual(s.t.posts.length, 0);
  s.t.now = D(4, 6, 1); await s.tick('trial'); await flush(); await s.tick('trial');
  assert.strictEqual(s.t.posts.length, 1);
  s.t.now = D(5, 6, 5); await s.tick('off');
  assert.strictEqual(s.t.posts.length, 1);
});

test('a new Dublin day writes one usage summary row for the day before', async () => {
  const st = { ...P.emptyState(), day: '2026-12-03', calls: { msg: 120, post: 30, history: 4 }, peaks: { call: 22, cpu: 5, time: 9 } };
  const s = setup({ start: D(4, 0, 5), state: st });
  await s.tick(); await s.tick();
  const rows = s.t.logs.filter(([, d]) => d.startsWith('usage '));
  assert.deepStrictEqual(rows, [['ok', 'usage 2026-12-03: calls 150, peak call 22%, cpu 5%, time 9%, step 1, trips 0']]);
});

test('a stop for limits or token sends one notice a day per reason', async () => {
  const s = setup();
  s.t.pollResult = { stopped: 'tripped' };
  await s.tick(); s.t.resolvePoll(); await flush(); await flush();
  s.t.now += 30 * MIN; await s.tick(); s.t.resolvePoll(); await flush(); await flush();
  assert.deepStrictEqual(s.t.notices, ['Meta API stopped for today (limit warning). Nothing to do.']);
  s.t.pollResult = { stopped: 'token' };
  s.t.now += 30 * MIN; await s.tick(); s.t.resolvePoll(); await flush(); await flush();
  assert.deepStrictEqual(s.t.notices.slice(1), ['Meta access failed: the token needs replacing.']);
});

test('a poll that throws is logged and does not block the next one', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-'));
  let now = D(4, 9); const logs = []; let n = 0;
  const r = createApiRunner({ stateFile: path.join(dir, 's.json'), clock: () => now, rand: () => 0, capturesDirFor: () => 'x',
    poll: async () => { n += 1; throw new Error('boom access_token=EAAsecret123456789'); }, compare: async () => {}, posts: async () => ({}),
    log: async (s2, d) => { logs.push([s2, d]); }, notice: async () => {} });
  await r.tick({ mode: 'trial', paused: false }); await flush(); await flush();
  assert.ok(logs.some(([s2, d]) => s2 === 'warn' && /api poll failed/.test(d) && !/EAAsecret/.test(d)));
  now += 8 * MIN; await r.tick({ mode: 'trial', paused: false }); await flush();
  assert.strictEqual(n, 2);
});

test('engage runs on the first window tick, then not again for 30 min (Edgar 2026-12-06), never while paused or outside the window', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-e-'));
  const t = { now: D(4, 7, 30), engages: [] };
  const runner = createApiRunner({
    stateFile: path.join(dir, 's.json'), clock: () => t.now, rand: () => 0, capturesDirFor: () => 'x',
    poll: () => new Promise(() => {}), compare: async () => {}, posts: async () => ({ stopped: null }),
    engage: async () => { t.engages.push(t.now); return { stopped: null }; },
    log: async () => {}, notice: async () => {},
  });
  await runner.tick({ mode: 'live', paused: false });
  assert.strictEqual(t.engages.length, 0, 'outside the window');
  t.now = D(4, 9); await runner.tick({ mode: 'live', paused: true });
  assert.strictEqual(t.engages.length, 0, 'paused');
  await runner.tick({ mode: 'live', paused: false }); await flush();
  assert.strictEqual(t.engages.length, 1);
  t.now = D(4, 9, 9); await runner.tick({ mode: 'live', paused: false }); await flush();
  assert.strictEqual(t.engages.length, 1);
  t.now = D(4, 9, 10); await runner.tick({ mode: 'live', paused: false }); await flush();
  assert.strictEqual(t.engages.length, 2);
});

test('the follower count (Edgar 2026-12-10) runs every 2 min in the window, never while paused', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-f-'));
  const t = { now: D(4, 9), counts: 0 };
  const runner = createApiRunner({
    stateFile: path.join(dir, 's.json'), clock: () => t.now, rand: () => 0, capturesDirFor: () => 'x',
    poll: () => new Promise(() => {}), compare: async () => {}, posts: async () => ({ stopped: null }),
    followers: async () => { t.counts += 1; return null; },
    log: async () => {}, notice: async () => {},
  });
  await runner.tick({ mode: 'live', paused: true }); await flush();
  assert.strictEqual(t.counts, 0, 'paused');
  await runner.tick({ mode: 'live', paused: false }); await flush();
  t.now += MIN; await runner.tick({ mode: 'live', paused: false }); await flush();
  assert.strictEqual(t.counts, 1, 'not again within 2 min');
  t.now += MIN; await runner.tick({ mode: 'live', paused: false }); await flush();
  assert.strictEqual(t.counts, 2);
});

test('kick (Sync): the next tick polls and reads commenters now instead of waiting for their timers', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-k-'));
  const t = { now: D(4, 9), polls: 0, engages: 0, postsRuns: 0 };
  const runner = createApiRunner({
    stateFile: path.join(dir, 's.json'), clock: () => t.now, rand: () => 0, capturesDirFor: () => 'x',
    poll: async () => { t.polls += 1; return { stopped: null }; }, compare: async () => {}, posts: async () => { t.postsRuns += 1; return { stopped: null }; },
    engage: async () => { t.engages += 1; return { stopped: null }; }, log: async () => {}, notice: async () => {},
  });
  await runner.tick({ mode: 'live', paused: false }); await flush();
  assert.deepStrictEqual([t.polls, t.engages], [1, 1]);
  t.now = D(4, 9) + 20000; await runner.tick({ mode: 'live', paused: false }); await flush();
  assert.deepStrictEqual([t.polls, t.engages], [1, 1], 'timers not due yet');
  runner.kick();
  await runner.tick({ mode: 'live', paused: false }); await flush();
  assert.deepStrictEqual([t.polls, t.engages], [2, 2]);
  assert.strictEqual(t.postsRuns, 2, 'post numbers refreshed again on a Sync (the first ran after 06:00)');
});

test('pollNow (Meta webhook, 2026-12-09): DMs only, a request during a poll queues one more, at most one per 5 s', async () => {
  const s = setup();
  await s.tick('live'); assert.strictEqual(s.t.polls.length, 1);
  const posts = s.t.posts.length;
  s.runner.pollNow(); s.runner.pollNow(); // two events while the poll runs
  s.t.now += 5000; await s.tick('live');
  assert.strictEqual(s.t.polls.length, 1, 'still one at a time');
  s.t.resolvePoll(); await flush(); await flush();
  s.t.now += 1000; await s.tick('live');
  assert.strictEqual(s.t.polls.length, 1, 'the queued poll waits 5 s after the last one');
  assert.strictEqual(s.runner.pollDue(), false);
  s.t.now += 4000; assert.strictEqual(s.runner.pollDue(), true, 'due: the bridge loop ticks now');
  await s.tick('live');
  assert.strictEqual(s.t.polls.length, 2, 'the queued request polls 5 s later, not a minute later');
  s.t.resolvePoll(); await flush(); await flush();
  s.t.now += 1000; await s.tick('live');
  assert.strictEqual(s.t.polls.length, 2, 'only one queued poll for many events');
  s.runner.pollNow(); await s.tick('live');
  assert.strictEqual(s.t.polls.length, 2, 'idle, but 1 s after the last poll: waits');
  s.t.now += 4000; await s.tick('live');
  assert.strictEqual(s.t.polls.length, 3, 'idle: polls once 5 s have passed');
  assert.strictEqual(s.t.posts.length, posts, 'post numbers are not refreshed by a webhook');
});

test('postsNow (new post, Edgar 2026-12-10): the next tick refreshes post numbers only, not DMs or commenters', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-pn-'));
  const t = { now: D(4, 15), polls: 0, engages: 0, postsRuns: 0 };
  const runner = createApiRunner({
    stateFile: path.join(dir, 's.json'), clock: () => t.now, rand: () => 0, capturesDirFor: () => 'x',
    poll: async () => { t.polls += 1; return { stopped: null }; }, compare: async () => {}, posts: async () => { t.postsRuns += 1; return { stopped: null }; },
    engage: async () => { t.engages += 1; return { stopped: null }; }, log: async () => {}, notice: async () => {},
  });
  await runner.tick({ mode: 'live', paused: false }); await flush();
  assert.deepStrictEqual([t.polls, t.engages, t.postsRuns], [1, 1, 1], 'the day\'s run');
  t.now += 20000; runner.postsNow();
  await runner.tick({ mode: 'live', paused: false }); await flush();
  assert.deepStrictEqual([t.polls, t.engages, t.postsRuns], [1, 1, 2]);
});
