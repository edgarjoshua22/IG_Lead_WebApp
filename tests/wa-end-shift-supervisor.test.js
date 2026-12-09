'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEndShiftSupervisor } = require('../04_whatsapp/whatsapp/end-shift-supervisor.js');

const SCHED = 'sun 21:00, mon 21:00, tue 20:00, wed 20:00, thu 20:00';
const THU_RUN = Date.parse('2026-12-03T21:00:00Z');
const cfg = (o = {}) => ({ auto_end_shift: true, shift_ends: SCHED, end_shift_delay_minutes: 60, ...o });

// A child the test finishes by hand: finish(code, error).
function fakeSpawn() {
  const calls = [];
  const spawnChild = (args) => {
    let resolve;
    const done = new Promise((r) => { resolve = r; });
    const c = { args, pid: 1000 + calls.length, killed: false, finish: (code, error) => resolve({ code, error }) };
    calls.push(c);
    return { done, pid: c.pid, kill: () => { c.killed = true; resolve({ code: 1, error: 'killed' }); } };
  };
  return { calls, spawnChild };
}

function make(o = {}) {
  const sp = fakeSpawn();
  const notices = [];
  const logs = [];
  const sup = createEndShiftSupervisor({
    spawnChild: sp.spawnChild, sheet: 'live',
    notify: async (kind, fields) => { notices.push({ kind, fields }); },
    sysLog: async (status, detail) => { logs.push({ status, detail }); },
    say: () => {}, isAlive: o.isAlive || (() => false),
    initial: o.initial || { doneDays: ['2026-12-02'], autoOnSince: Date.parse('2026-12-01T00:00:00Z') },
    clearRefresh: o.clearRefresh,
  });
  return { sup, sp, notices, logs };
}
const flush = () => new Promise((r) => setImmediate(r));
const tick = (sup, now, o = {}) => sup.tick({ config: cfg(o.config), rows: o.rows || [], now, briefRunning: !!o.briefRunning });

test('switch off: nothing runs and autoOnSince is cleared', async () => {
  const { sup, sp } = make();
  await tick(sup, THU_RUN, { config: { auto_end_shift: false } });
  assert.equal(sp.calls.length, 0);
  assert.equal(sup.state().autoOnSince, null);
});

test('first tick with the switch on stamps autoOnSince', async () => {
  const { sup } = make({ initial: { doneDays: [] } });
  await tick(sup, Date.parse('2026-12-03T10:00:00Z'));
  assert.equal(sup.state().autoOnSince, Date.parse('2026-12-03T10:00:00Z'));
});

test('at the run time one child starts with --date of the shift day', async () => {
  const { sup, sp } = make();
  await tick(sup, THU_RUN);
  assert.equal(sp.calls.length, 1);
  assert.deepEqual(sp.calls[0].args.slice(1), ['--sheet', 'live', '--apply', '--date', '2026-12-03']);
  assert.match(sp.calls[0].args[0], /end-shift\.js$/);
  await tick(sup, THU_RUN + 60000);
  assert.equal(sp.calls.length, 1, 'no second child while one runs');
});

test('waits while the brief child runs', async () => {
  const { sup, sp } = make();
  await tick(sup, THU_RUN, { briefRunning: true });
  assert.equal(sp.calls.length, 0);
});

test('exit 0 marks the day done with no notice', async () => {
  const { sup, sp, notices } = make();
  await tick(sup, THU_RUN);
  sp.calls[0].finish(0);
  await flush();
  await tick(sup, THU_RUN + 60000);
  assert.ok(sup.state().doneDays.includes('2026-12-03'));
  assert.equal(notices.length, 0);
  await tick(sup, THU_RUN + 120000);
  assert.equal(sp.calls.length, 1);
});

test('exit 3 (gate stop) is done with no extra notice', async () => {
  const { sup, sp, notices } = make();
  await tick(sup, THU_RUN);
  sp.calls[0].finish(3, 'stopped');
  await flush();
  await tick(sup, THU_RUN + 60000);
  assert.ok(sup.state().doneDays.includes('2026-12-03'));
  assert.equal(notices.length, 0);
});

test('another failure sends endShiftFailed and an error log row', async () => {
  const { sup, sp, notices, logs } = make();
  await tick(sup, THU_RUN);
  sp.calls[0].finish(1, 'boom');
  await flush();
  await tick(sup, THU_RUN + 60000);
  assert.deepEqual(notices.map((n) => n.kind), ['endShiftFailed']);
  assert.equal(notices[0].fields.day, '2026-12-03');
  assert.match(notices[0].fields.reason, /code 1/);
  assert.equal(logs[0].status, 'error');
  assert.ok(sup.state().doneDays.includes('2026-12-03'));
});

test('a child running 30 minutes is killed and reported', async () => {
  const { sup, sp, notices } = make();
  await tick(sup, THU_RUN);
  await tick(sup, THU_RUN + 30 * 60000);
  assert.equal(sp.calls[0].killed, true);
  await flush();
  await tick(sup, THU_RUN + 31 * 60000);
  assert.deepEqual(notices.map((n) => n.kind), ['endShiftFailed']);
  assert.match(notices[0].fields.reason, /30 minutes/);
});

test('an existing non-cancelled outbounds row for the day means no run', async () => {
  const { sup, sp } = make();
  await tick(sup, THU_RUN, { rows: [{ outbox_id: 'outbounds-2026-12-03-203000', kind: 'outbounds', status: 'pending' }] });
  assert.equal(sp.calls.length, 0);
});

test('a cancelled outbounds row does not block the run', async () => {
  const { sup, sp } = make();
  await tick(sup, THU_RUN, { rows: [{ outbox_id: 'outbounds-2026-12-03-203000', kind: 'outbounds', status: 'cancelled' }] });
  assert.equal(sp.calls.length, 1);
});

test('bad shift_ends: one notice per Dublin day, never throws', async () => {
  const { sup, sp, notices } = make();
  await tick(sup, THU_RUN, { config: { shift_ends: 'Thu 8pm' } });
  await tick(sup, THU_RUN + 60000, { config: { shift_ends: 'Thu 8pm' } });
  assert.equal(sp.calls.length, 0);
  assert.deepEqual(notices.map((n) => n.kind), ['shiftEndsBad']);
  await tick(sup, Date.parse('2026-12-04T09:00:00Z'), { config: { shift_ends: '' } });
  assert.equal(notices.length, 2);
});

test('after a restart a live child is waited for, not doubled', async () => {
  const { sup, sp } = make({ isAlive: () => true, initial: { doneDays: ['2026-12-02'], autoOnSince: 0, running: { day: '2026-12-03', pid: 77, startedAt: THU_RUN } } });
  await tick(sup, THU_RUN + 5 * 60000);
  assert.equal(sp.calls.length, 0);
});

test('after a restart a dead child is re-run once, then reported', async () => {
  const init = { doneDays: ['2026-12-02'], autoOnSince: 0, running: { day: '2026-12-03', pid: 77, startedAt: THU_RUN } };
  const { sup, sp } = make({ initial: init });
  await tick(sup, THU_RUN + 5 * 60000);
  assert.equal(sp.calls.length, 1);
  assert.ok(sup.state().rerunDays.includes('2026-12-03'));
  // the re-run dies with the service too
  const st = sup.state();
  const again = make({ initial: st });
  await tick(again.sup, THU_RUN + 10 * 60000);
  assert.equal(again.sp.calls.length, 0);
  assert.deepEqual(again.notices.map((n) => n.kind), ['endShiftFailed']);
  assert.ok(again.sup.state().doneDays.includes('2026-12-03'));
});

test('a dead child whose outbounds row exists counts as done', async () => {
  const init = { doneDays: ['2026-12-02'], autoOnSince: 0, running: { day: '2026-12-03', pid: 77, startedAt: THU_RUN } };
  const { sup, sp, notices } = make({ initial: init });
  await tick(sup, THU_RUN + 5 * 60000, { rows: [{ outbox_id: 'outbounds-2026-12-03-210500', kind: 'outbounds', status: 'pending' }] });
  assert.equal(sp.calls.length, 0);
  assert.equal(notices.length, 0);
});

test('missed day: one endShiftMissed notice', async () => {
  const { sup, sp, notices } = make();
  const fri4 = Date.parse('2026-12-04T04:00:00Z');
  await tick(sup, fri4);
  await tick(sup, fri4 + 60000);
  assert.equal(sp.calls.length, 0);
  assert.deepEqual(notices.map((n) => n.kind), ['endShiftMissed']);
  assert.equal(notices[0].fields.day, '2026-12-03');
});

test('state keeps only the last 14 done days', async () => {
  const days = Array.from({ length: 20 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`);
  const { sup } = make({ initial: { doneDays: days, autoOnSince: 0 } });
  await tick(sup, Date.parse('2026-12-05T12:00:00Z'));
  assert.equal(sup.state().doneDays.length, 14);
});

// ---- Task 4: the weekly ready notice ----
function makeReady(dc, o = {}) {
  const notices = [];
  let reads = 0;
  const sup = createEndShiftSupervisor({
    spawnChild: fakeSpawn().spawnChild, sheet: 'live',
    notify: async (kind, fields) => { notices.push({ kind, fields }); },
    sysLog: async () => {}, say: () => {},
    loadDailyCounts: async () => { reads++; if (o.fail) throw new Error('read failed'); return dc(); },
    initial: { doneDays: ['2026-12-02', '2026-12-03'], autoOnSince: Date.parse('2026-12-03T00:00:00Z') },
  });
  return { sup, notices, reads: () => reads };
}
const thuRow = (source) => [{ date: '2026-12-03', source, welcome_dms: 1, killshots: 0, call_bookings: 0, partial: 'no' }];
const tickR = (sup, now, config = {}) => sup.tick({ config: cfg(config), rows: [], now, briefRunning: false });

test('ready: a Thursday end_shift row after the run time sends weekReady once', async () => {
  const r = makeReady(() => thuRow('end_shift'));
  await tickR(r.sup, Date.parse('2026-12-04T05:10:00Z'));
  await tickR(r.sup, Date.parse('2026-12-04T05:20:00Z'));
  assert.deepEqual(r.notices.map((n) => n.kind), ['weekReady']);
  assert.equal(r.notices[0].fields.label, 'Fri 27 Nov – Thu 3 Dec');
  assert.equal(r.sup.state().readyWeek, '2026-12-03');
});

test('ready: a nightly row counts too', async () => {
  const r = makeReady(() => thuRow('nightly'));
  await tickR(r.sup, Date.parse('2026-12-04T07:00:00Z'));
  assert.deepEqual(r.notices.map((n) => n.kind), ['weekReady']);
});

test('ready: nothing before Thursday\'s run time, and no read', async () => {
  const r = makeReady(() => thuRow('end_shift'));
  await tickR(r.sup, Date.parse('2026-12-03T20:30:00Z'));
  assert.equal(r.notices.length, 0);
  assert.equal(r.reads(), 0);
});

test('ready: no row by 07:00 Dublin Friday sends weekNotCounted once', async () => {
  const r = makeReady(() => []);
  await tickR(r.sup, Date.parse('2026-12-04T06:55:00Z'));
  assert.equal(r.notices.length, 0);
  await tickR(r.sup, Date.parse('2026-12-04T07:00:00Z'));
  await tickR(r.sup, Date.parse('2026-12-04T08:00:00Z'));
  assert.deepEqual(r.notices.map((n) => n.kind), ['weekNotCounted']);
});

test('ready: DailyCounts is read at most every 5 minutes', async () => {
  const r = makeReady(() => []);
  await tickR(r.sup, Date.parse('2026-12-03T21:01:00Z'));
  await tickR(r.sup, Date.parse('2026-12-03T21:02:00Z'));
  await tickR(r.sup, Date.parse('2026-12-03T21:06:00Z'));
  assert.equal(r.reads(), 2);
});

test('ready: other weekdays never read or notify', async () => {
  const r = makeReady(() => thuRow('end_shift'));
  await tickR(r.sup, Date.parse('2026-12-02T22:00:00Z'));
  await tickR(r.sup, Date.parse('2026-12-05T09:00:00Z'));
  assert.equal(r.reads(), 0);
  assert.equal(r.notices.length, 0);
});

test('ready: works with auto_end_shift off', async () => {
  const r = makeReady(() => thuRow('end_shift'));
  await tickR(r.sup, Date.parse('2026-12-04T05:10:00Z'), { auto_end_shift: false });
  assert.deepEqual(r.notices.map((n) => n.kind), ['weekReady']);
});

test('ready: a failed read is not fatal and retries later', async () => {
  const r = makeReady(() => [], { fail: true });
  await tickR(r.sup, Date.parse('2026-12-04T05:10:00Z'));
  assert.equal(r.notices.length, 0);
});

// ---- final review fixes: restart recovery ----
test('final: a dead child found after the late cutoff is not re-run; one failed notice instead', async () => {
  const init = { doneDays: ['2026-12-02'], autoOnSince: 0, running: { day: '2026-12-03', pid: 77, startedAt: THU_RUN + 5 * 60000 } };
  const { sup, sp, notices } = make({ initial: init });
  await tick(sup, Date.parse('2026-12-05T10:00:00Z')); // Saturday
  assert.equal(sp.calls.length, 0);
  assert.deepEqual(notices.map((n) => n.kind), ['endShiftFailed']);
  assert.ok(sup.state().doneDays.includes('2026-12-03'));
});

test('final: a "live" pid older than the run limit is treated as gone (pid reused after a reboot)', async () => {
  const init = { doneDays: ['2026-12-02'], autoOnSince: 0, running: { day: '2026-12-03', pid: 77, startedAt: THU_RUN } };
  const { sup, sp, notices } = make({ isAlive: () => true, initial: init });
  await tick(sup, Date.parse('2026-12-05T10:00:00Z'));
  assert.equal(sp.calls.length, 0);
  assert.equal(sup.state().running, null);
  assert.deepEqual(notices.map((n) => n.kind), ['endShiftFailed']);
});

test('final: a re-run waits for the brief child instead of being used up', async () => {
  const init = { doneDays: ['2026-12-02'], autoOnSince: 0, running: { day: '2026-12-03', pid: 77, startedAt: THU_RUN } };
  const { sup, sp } = make({ initial: init });
  await tick(sup, THU_RUN + 5 * 60000, { briefRunning: true });
  assert.equal(sp.calls.length, 0);
  assert.equal(sup.state().rerunDays.includes('2026-12-03'), false);
  await tick(sup, THU_RUN + 6 * 60000);
  assert.equal(sp.calls.length, 1);
});

test('final: starting a child saves state at once', async () => {
  const saves = [];
  const sp = fakeSpawn();
  const sup = createEndShiftSupervisor({
    spawnChild: sp.spawnChild, sheet: 'live', notify: async () => {}, sysLog: async () => {}, say: () => {},
    initial: { doneDays: ['2026-12-02'], autoOnSince: 0 }, onChange: () => saves.push(sup.state()),
  });
  await sup.tick({ config: cfg(), rows: [], now: THU_RUN, briefRunning: false });
  assert.ok(saves.some((s) => s.running && s.running.day === '2026-12-03'));
});

test('ready: Thursday\'s own-morning nightly snapshot does not count', async () => {
  const r = makeReady(() => [{ date: '2026-12-03', source: 'nightly', computed_date: '2026-12-03', welcome_dms: 0, killshots: 0, call_bookings: 0, partial: 'no' }]);
  await tickR(r.sup, Date.parse('2026-12-03T21:10:00Z'));
  await tickR(r.sup, Date.parse('2026-12-04T05:10:00Z'));
  assert.equal(r.notices.length, 0);
  await tickR(r.sup, Date.parse('2026-12-04T07:00:00Z'));
  assert.deepEqual(r.notices.map((n) => n.kind), ['weekNotCounted']);
});

test('ready: the snapshot plus an end_shift row sends weekReady', async () => {
  const r = makeReady(() => [
    { date: '2026-12-03', source: 'nightly', computed_date: '2026-12-03', welcome_dms: 0, killshots: 0, call_bookings: 0, partial: 'no' },
    { date: '2026-12-03', source: 'end_shift', computed_date: '2026-12-03', welcome_dms: 5, killshots: 0, call_bookings: 0, partial: 'no' },
  ]);
  await tickR(r.sup, Date.parse('2026-12-03T21:10:00Z'));
  assert.deepEqual(r.notices.map((n) => n.kind), ['weekReady']);
});

// Edgar 2026-12-09: the dashboard's "Refresh end-of-shift report" sets Config refresh_outbounds_requested.
test('refresh: switch off too, the flag is cleared first, then end-shift runs for the shift day (before 04:00 = the day before)', async () => {
  const cleared = [];
  const { sup, sp, notices } = make({ clearRefresh: async () => { cleared.push(1); return true; } });
  const lateNight = Date.parse('2026-12-04T01:30:00Z'); // Fri 01:30 Dublin: Thursday's shift
  await tick(sup, lateNight, { config: { auto_end_shift: false, refresh_outbounds_requested: true } });
  assert.equal(cleared.length, 1);
  assert.equal(sp.calls.length, 1);
  assert.deepEqual(sp.calls[0].args.slice(1), ['--sheet', 'live', '--apply', '--date', '2026-12-03']);
  sp.calls[0].finish(0); await flush();
  await tick(sup, lateNight + 60000, { config: { auto_end_shift: false } });
  assert.deepEqual(notices, [], 'a clean run is silent (end-shift.js sends the approval notice)');
  assert.equal(sp.calls.length, 1);
});

test('refresh: a failed flag clear runs nothing (never loops); it waits while the brief builds', async () => {
  const bad = make({ clearRefresh: async () => false });
  await tick(bad.sup, THU_RUN - 3600000, { config: { refresh_outbounds_requested: true } });
  assert.equal(bad.sp.calls.length, 0);
  let n = 0;
  const ok = make({ clearRefresh: async () => { n++; return true; } });
  await tick(ok.sup, THU_RUN - 3600000, { config: { refresh_outbounds_requested: true }, briefRunning: true });
  assert.deepEqual([n, ok.sp.calls.length], [0, 0]);
  await tick(ok.sup, THU_RUN - 3540000, { config: { refresh_outbounds_requested: true } });
  assert.deepEqual([n, ok.sp.calls.length], [1, 1]);
});
