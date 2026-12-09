'use strict';
// The weekly report's week (Phase 7, spec §6.1): Friday 00:00 -> Thursday 23:59 Dublin, all 7 days.
// week_end is the Thursday; Edgar's shift days are Sun-Thu. Pure: no fs, no network, no clock.
const core = require('../../01_capture/instagram/reader/core.js');
const { serialToStamp } = require('../../03_sheet/sheets/time.js');
const { looseStamp } = require('../../03_sheet/sheets/cell-date.js');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const COUNTS = ['welcome_dms', 'killshots', 'call_bookings'];
const SOURCE_ORDER = ['nightly', 'end_shift', 'backfill'];

function addDays(ymd, n) {
  const d = new Date(Date.parse(ymd + 'T00:00:00Z'));
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const dow = (ymd) => new Date(Date.parse(ymd + 'T12:00:00Z')).getUTCDay();

function weekOf(weekEnd) {
  if (!DATE_RE.test(String(weekEnd)) || Number.isNaN(Date.parse(weekEnd)) || dow(weekEnd) !== 4) {
    throw new Error(`week end must be a Thursday (yyyy-MM-dd), got "${weekEnd}"`);
  }
  const start = addDays(weekEnd, -6);
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  return { start, end: weekEnd, days, shiftDays: days.slice(2) };
}

// The newest Thursday whose Dublin day has ended.
function lastFinishedWeekEnd(now) {
  const today = core.dublinParts(now).date;
  const back = (dow(today) - 4 + 7) % 7 || 7;
  return addDays(today, -back);
}

const previousWeekEnd = (weekEnd) => addDays(weekEnd, -7);

function fmt(ymd) {
  const d = new Date(Date.parse(ymd + 'T12:00:00Z'));
  return `${WD[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
}
const weekLabel = (weekEnd) => `${fmt(addDays(weekEnd, -6))} – ${fmt(weekEnd)}`;

const int = (v) => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const s = String(v == null ? '' : v).trim();
  return /^\d+$/.test(s) ? Number(s) : 0;
};
const dateCell = (v) => (typeof v === 'number' && Number.isFinite(v) ? serialToStamp(v).slice(0, 10) : String(v == null ? '' : v).trim().slice(0, 10));

// A DailyCounts readTab result -> [{date, source, partial, computed_date, welcome_dms, killshots, call_bookings}].
// computed_date: the Dublin day computed_at falls on ('' when unreadable).
function dailyCountsFromTab({ header, rows }) {
  const at = (r, k) => r[header.indexOf(k)];
  return rows.map((r) => ({
    date: dateCell(at(r, 'date')), source: String(at(r, 'source') == null ? '' : at(r, 'source')).trim(),
    partial: String(at(r, 'partial') == null ? '' : at(r, 'partial')).trim(),
    computed_date: looseStamp(at(r, 'computed_at')).slice(0, 10),
    welcome_dms: int(at(r, 'welcome_dms')), killshots: int(at(r, 'killshots')), call_bookings: int(at(r, 'call_bookings')),
  })).filter((x) => DATE_RE.test(x.date));
}

// The 06:30 brief also counts the day it runs on, before that day has happened. That nightly row (computed on or
// before its own date) is a morning snapshot, not the day's count; the next morning's brief replaces it. A row with
// no readable computed_at is trusted (older rows).
const isFinalCount = (r) => r.source !== 'nightly' || !r.computed_date || r.computed_date > r.date;

// One entry per day: nightly, else end_shift, else backfill, else not counted (source '', counts null).
// Morning snapshots are skipped.
function pickDayCounts(rows, days) {
  return days.map((date) => {
    const mine = rows.filter((r) => r.date === date && isFinalCount(r));
    for (const src of SOURCE_ORDER) {
      const r = mine.find((x) => x.source === src);
      if (r) return { date, source: src, partial: String(r.partial).trim().toLowerCase() === 'yes', ...Object.fromEntries(COUNTS.map((k) => [k, int(r[k])])) };
    }
    return { date, source: '', partial: false, ...Object.fromEntries(COUNTS.map((k) => [k, null])) };
  });
}

module.exports = { weekOf, lastFinishedWeekEnd, previousWeekEnd, weekLabel, pickDayCounts, dailyCountsFromTab, isFinalCount, addDays, COUNTS };
