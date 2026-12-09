'use strict';
// Runs end-shift.js by itself after each shift (Phase 7, spec §5.1). Called from the WhatsApp service's tick.
//   - Config auto_end_shift off: nothing runs (and autoOnSince is cleared, so turning it on later never reports
//     old evenings as missed).
//   - once per shift day: a day is skipped when it is done (state) or has an Outbox outbounds-<day>-* row that is
//     not cancelled (a hand run, an earlier run). end-shift.js on its own would cancel and replace a pending row.
//   - one child at a time, never beside the brief child; 30-minute guard.
//   - after a restart: a child still alive is waited for; a dead one is re-run once (unless its row exists), then
//     reported.
// Exit 0 is silent (end-shift.js sends the approval notice), exit 3 is silent (it sent its gate-stopped notice).
const path = require('node:path');
const core = require('../../01_capture/instagram/reader/core.js');
const { parseShiftEnds, endShiftDecision, runTimeOf, dublinToUtc, addDays, withinLateWindow } = require('./shift.js');
const { weekLabel, isFinalCount } = require('../../05_reports/reports/week.js');

const END_SHIFT_JS = path.join(__dirname, 'end-shift.js');
const MAX_RUN_MS = 30 * 60000;
const ORPHAN_GONE_MS = MAX_RUN_MS + 5 * 60000; // a 'live' pid older than this is another process (pid reuse after a reboot)
const KEEP_DAYS = 14;
const EXIT_GATE_STOP = 3;
const READY_READ_GAP_MS = 5 * 60000;
const READY_FALLBACK_MIN = 7 * 60;   // Fri 07:00 Dublin: "not counted yet"
const READY_WINDOW_END_MIN = 12 * 60; // Fri 12:00 Dublin: stop looking
const DEFAULT_THU_RUN_MIN = 21 * 60;

const keep = (arr) => arr.slice(-KEEP_DAYS);

// notify(kind, fields) -> Promise; sysLog(status, detail, now) -> Promise; isAlive(pid) -> bool.
// initial: a previous state() (or undefined). loadDailyCounts() -> Promise<[{date, source, ...}]> (week.js dailyCountsFromTab);
// without it the weekly ready notice is off.
// onChange() is called right after a child starts, so the service saves `running` before anything else can happen.
// clearRefresh() -> Promise<boolean>: sets Config refresh_outbounds_requested back to FALSE (the dashboard's "Refresh
// end-of-shift report", Edgar 2026-12-09); without it a refresh request is ignored.
function createEndShiftSupervisor({ spawnChild, sheet, notify, sysLog, say = () => {}, isAlive = () => false, initial, loadDailyCounts, onChange = () => {}, clearRefresh } = {}) {
  const init = initial || {};
  let doneDays = Array.isArray(init.doneDays) ? keep(init.doneDays.map(String)) : [];
  let rerunDays = Array.isArray(init.rerunDays) ? init.rerunDays.map(String) : [];
  let missedNoticed = Array.isArray(init.missedNoticed) ? init.missedNoticed.map(String) : [];
  let autoOnSince = Number.isFinite(init.autoOnSince) ? init.autoOnSince : null;
  let badNoticeDate = String(init.badNoticeDate || '');
  let orphan = init.running && Number(init.running.pid) > 0 ? { day: String(init.running.day), pid: Number(init.running.pid), startedAt: Number(init.running.startedAt) || 0 } : null;
  let child = null; // {day, pid, startedAt, result, killed, kill}
  let readyWeek = String(init.readyWeek || '');
  let lastReadyRead = 0;

  const markDone = (day) => { if (!doneDays.includes(day)) doneDays = keep(doneDays.concat(day)); };
  const outboundsDays = (rows) => new Set(rows
    .filter((r) => r && r.status !== 'cancelled')
    .map((r) => /^outbounds-(\d{4}-\d{2}-\d{2})-/.exec(String(r.outbox_id || '')))
    .filter(Boolean).map((m) => m[1]));

  async function fail(day, reason, now) {
    markDone(day);
    await notify('endShiftFailed', { day, reason });
    await sysLog('error', `end-shift ${day} failed: ${reason}`, now);
  }

  function start(day, now) {
    const c = { day, startedAt: now, result: null, killed: '', kill: () => {} };
    let h;
    try { h = spawnChild([END_SHIFT_JS, '--sheet', sheet, '--apply', '--date', day]); } catch (e) { h = Promise.reject(e); }
    const done = h && typeof h.then === 'function' ? h : (h && h.done) || Promise.resolve({ code: 1, error: 'no result' });
    if (h && Number.isFinite(h.pid)) c.pid = h.pid;
    if (h && typeof h.kill === 'function') c.kill = () => { try { h.kill(); } catch (e) { say('end-shift kill failed: ' + (e && e.message)); } };
    Promise.resolve(done).then((r) => { c.result = r && typeof r === 'object' ? r : { code: 1, error: 'no result' }; },
      (e) => { c.result = { code: 1, error: String((e && e.message) || e) }; });
    child = c;
    say(`end-shift started for ${day}`);
    try { onChange(); } catch (e) { say('end-shift state save failed: ' + (e && e.message)); }
  }

  // The weekly ready notice (spec §6.5): from Thursday's run time until Fri 12:00 Dublin, once per week. Works with the
  // switch off too: the trigger is Thursday's DailyCounts row (nightly or end_shift), however it got there.
  async function readyCheck(config, now) {
    if (!loadDailyCounts) return;
    const { date: today } = core.dublinParts(now);
    const wd = new Date(Date.parse(today + 'T12:00:00Z')).getUTCDay();
    const thu = wd === 4 ? today : wd === 5 ? addDays(today, -1) : '';
    if (!thu || readyWeek === thu) return;
    const fri = addDays(thu, 1);
    const parsed = parseShiftEnds(config && config.shift_ends);
    const delay = config && Number.isInteger(config.end_shift_delay_minutes) ? config.end_shift_delay_minutes : 60;
    const runAt = (parsed.ok && runTimeOf(thu, parsed.ends, delay)) || dublinToUtc(thu, DEFAULT_THU_RUN_MIN);
    if (now < runAt || now >= dublinToUtc(fri, READY_WINDOW_END_MIN)) return;
    if (now - lastReadyRead < READY_READ_GAP_MS) return;
    lastReadyRead = now;
    let dc;
    try { dc = await loadDailyCounts(); } catch (e) { say('ready check: DailyCounts read failed: ' + (e && e.message)); return; }
    const counted = dc.some((r) => r.date === thu && (r.source === 'nightly' || r.source === 'end_shift') && isFinalCount(r));
    if (counted) { readyWeek = thu; await notify('weekReady', { label: weekLabel(thu) }); }
    else if (now >= dublinToUtc(fri, READY_FALLBACK_MIN)) { readyWeek = thu; await notify('weekNotCounted', { label: weekLabel(thu) }); }
  }

  async function tick({ config, rows = [], now, briefRunning = false }) {
    try { await readyCheck(config, now); } catch (e) { say('ready check failed: ' + (e && e.message)); }
    const auto = !!config && config.auto_end_shift === true;
    const refresh = !!config && config.refresh_outbounds_requested === true && !!clearRefresh;
    if (!auto) autoOnSince = null;
    else if (autoOnSince == null) autoOnSince = now;
    if (!auto && !refresh && !child) return;
    const today = core.dublinParts(now).date;
    const haveRow = outboundsDays(rows);

    // 1. a child that finished, or ran too long
    if (child) {
      if (child.result) {
        const { day, result, killed } = child;
        child = null;
        if (killed) await fail(day, 'it ran for more than 30 minutes and was stopped', now);
        else if (result.code === 0 || result.code === EXIT_GATE_STOP) markDone(day);
        else await fail(day, `exited with code ${result.code == null ? 'unknown' : result.code}${result.error ? ': ' + String(result.error).slice(0, 120) : ''}`, now);
      } else {
        if (!child.killed && now - child.startedAt >= MAX_RUN_MS) { child.killed = 'timeout'; child.kill(); }
        return;
      }
    }

    // 1b. a refresh from the dashboard (Edgar works past the shift end): re-run end-shift for the current shift day, which
    // replaces an unsent Outbounds row with the latest counts (end-shift.js never touches a sent / sending / check row).
    // The flag is cleared first: if that write fails nothing runs, so a refresh can never loop. Waits for the brief child.
    // shortcut: a refresh waits while a pre-restart orphan is unresolved, which only auto mode clears; rare (restart mid-run).
    if (refresh && !orphan && !briefRunning) {
      if (await clearRefresh()) {
        const day = require('./end-shift.js').shiftDay(now);
        say(`end-shift refresh requested for ${day}`);
        start(day, now);
      }
      return;
    }
    if (!auto) return;

    // 2. a child from before a restart
    // A child from before a restart. Still alive and young: wait. Otherwise it is gone: done if its row landed, one
    // re-run while the day may still run (late-start rule), else reported. Never re-run a stale day.
    if (orphan) {
      const { day, pid, startedAt } = orphan;
      if (now - startedAt < ORPHAN_GONE_MS && isAlive(pid)) return;
      if (haveRow.has(day)) { orphan = null; markDone(day); }
      else if (!rerunDays.includes(day) && withinLateWindow(day, now)) {
        if (briefRunning) return;
        orphan = null;
        rerunDays = keep(rerunDays.concat(day));
        start(day, now);
        return;
      } else { orphan = null; await fail(day, 'the service restarted during the run', now); }
    }

    // 3. the schedule
    const parsed = parseShiftEnds(config.shift_ends);
    if (!parsed.ok) {
      if (badNoticeDate !== today) { badNoticeDate = today; await notify('shiftEndsBad', { error: parsed.error }); }
      return;
    }
    if (briefRunning) return;
    const d = endShiftDecision({ now, ends: parsed.ends, delayMinutes: config.end_shift_delay_minutes, doneDays: new Set(doneDays), outboundsDays: haveRow, autoOnSince });
    for (const day of haveRow) if (!doneDays.includes(day) && day >= core.dublinParts(now - 86400000).date) markDone(day);
    if (d.action === 'run') start(d.day, now);
    else if (d.action === 'missed' && !missedNoticed.includes(d.day)) {
      missedNoticed = keep(missedNoticed.concat(d.day));
      markDone(d.day);
      await notify('endShiftMissed', { day: d.day });
    }
  }

  function state() {
    return {
      doneDays, rerunDays, missedNoticed, autoOnSince, badNoticeDate, readyWeek,
      running: child ? { day: child.day, pid: child.pid, startedAt: child.startedAt } : orphan,
    };
  }

  return { tick, state, running: () => !!child || !!orphan };
}

module.exports = { createEndShiftSupervisor, END_SHIFT_JS, MAX_RUN_MS };
