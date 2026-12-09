'use strict';
// Automatic end-shift: when does a shift day's end-shift run (Phase 7, spec §5.1). Pure: no fs, no network, no clock.
//   Config shift_ends   'sun 21:00, mon 21:00, tue 20:00, wed 20:00, thu 20:00' (Dublin shift end per weekday)
//   run time            shift end + end_shift_delay_minutes, Dublin wall clock
//   late start          still runs until 04:00 Dublin the next day (end-shift.js uses the same cutoff)
//   missed              from 04:00 the next day, a shift day that never ran gets one "did not run" notice
const core = require('../../01_capture/instagram/reader/core.js');

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const LATE_CUTOFF_MIN = 4 * 60;

function parseShiftEnds(text) {
  const s = String(text == null ? '' : text).trim();
  if (!s) return { ok: false, error: 'blank' };
  const ends = new Map();
  for (const raw of s.split(',')) {
    const tok = raw.trim();
    const m = /^([a-z]{3})\s+(\d{1,2}):(\d{2})$/i.exec(tok);
    const d = m ? DAYS.indexOf(m[1].toLowerCase()) : -1;
    if (!m || d < 0 || Number(m[2]) > 23 || Number(m[3]) > 59) return { ok: false, error: `bad token "${tok}"` };
    if (ends.has(d)) return { ok: false, error: `${DAYS[d]} given twice` };
    ends.set(d, Number(m[2]) * 60 + Number(m[3]));
  }
  return { ok: true, ends };
}

function addDays(ymd, n) {
  const d = new Date(Date.parse(ymd + 'T00:00:00Z'));
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const weekdayOf = (ymd) => new Date(Date.parse(ymd + 'T12:00:00Z')).getUTCDay();

// Dublin wall clock (date + minutes past midnight, may exceed 1440) -> UTC ms. Dublin is UTC+0 or UTC+1.
function dublinToUtc(ymd, minutes) {
  const guess = Date.parse(ymd + 'T00:00:00Z') + minutes * 60000;
  for (const off of [0, 60]) {
    const t = guess - off * 60000;
    const p = core.dublinParts(t);
    const want = new Date(guess);
    if (p.date === want.toISOString().slice(0, 10) && p.minutes === want.getUTCHours() * 60 + want.getUTCMinutes()) return t;
  }
  return guess; // a wall time skipped by the spring change: use the UTC reading
}

function runTimeOf(day, ends, delayMinutes) {
  const end = ends.get(weekdayOf(day));
  if (end == null) return null;
  return dublinToUtc(day, end + delayMinutes);
}

function endShiftDecision({ now, ends, delayMinutes, doneDays, outboundsDays, autoOnSince }) {
  const { date: today, minutes } = core.dublinParts(now);
  const yesterday = addDays(today, -1);
  const settled = (d) => doneDays.has(d) || outboundsDays.has(d);
  // Today first: a shift that ends this evening. Then yesterday while before 04:00 (late start after midnight).
  for (const day of [today, yesterday]) {
    const runAt = runTimeOf(day, ends, delayMinutes);
    if (runAt == null || settled(day) || now < runAt) continue;
    const lateOk = day === today || minutes < LATE_CUTOFF_MIN;
    if (lateOk) return { action: 'run', day };
    if (autoOnSince != null && runAt >= autoOnSince) return { action: 'missed', day };
  }
  return { action: 'none' };
}

// May a shift day still run now? Its own Dublin day, or the next day before 04:00 (the late-start rule).
function withinLateWindow(day, now) {
  const { date: today, minutes } = core.dublinParts(now);
  return day === today || (day === addDays(today, -1) && minutes < LATE_CUTOFF_MIN);
}

module.exports = { parseShiftEnds, endShiftDecision, runTimeOf, addDays, dublinToUtc, withinLateWindow, DAYS };
