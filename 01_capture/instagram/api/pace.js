'use strict';
// Phase 8 pacing rules for every Meta Graph call (spec 2026-12-04-phase8-meta-api-design.md 5.0 / 5.0a). Pure apart from
// loadState/saveState. Machine pace with a plain rate limit (Edgar 2026-12-05: the API is a machine, no need to look
// human): one call at a time, 0.5 s apart (Meta's Conversations API allows 2 a second per account, Edgar 2026-12-09),
// no hourly cap; a pause when Meta's meter is nearly
// full and a breaker for the rest of the Dublin day on a real refusal. One step only: the ramp never moves.
const fs = require('node:fs');
const { renameSync } = require('../../../_shared/lib/rename.js');
const path = require('node:path');
const { dublinParts } = require('../reader/core.js');

const MIN = 60000;
const STEPS = [null,
  { openGap: [500, 500], pageGap: [500, 500], pollEvery: [MIN, MIN], perPoll: Infinity, msgCalls: Infinity, postCalls: Infinity },
];
const MAX_STEP = 1;
const HOUR = 60 * MIN;
const PAUSE_EVERY = Infinity;
const PAUSE_MS = [2 * MIN, 4 * MIN];
const HISTORY_PER_THREAD = 3;
const HISTORY_PER_DAY = Infinity;
const TRIP_PCT = 75;
// Edgar 2026-12-07: Meta's own rules only. Meta throttles at 100 % of its usage meter (x-app-usage /
// x-business-use-case-usage); at SOFT_PCT or more the next call waits SOFT_GAP_MS and measures again. A real refusal
// (429, other 4xx, non-JSON) still stops the API for the Dublin day.
const SOFT_PCT = 90;
const SOFT_GAP_MS = 10 * MIN;
const RAMP_PEAK_PCT = 40;
const BUSY_DAY_CALLS = 50;
const BUSY_DAYS_NEEDED = 5;
const TOKEN_CODES = new Set([190, 10, 200]);

const stepOf = (step) => STEPS[Math.min(MAX_STEP, Math.max(1, Number(step) || 1))];
const between = ([lo, hi], rand) => Math.floor(lo + (hi - lo) * rand());
const gapMs = (kind, step, rand = Math.random) => between(kind === 'page' ? stepOf(step).pageGap : stepOf(step).openGap, rand);
const nextPollMs = (step, rand = Math.random) => between(stepOf(step).pollEvery, rand);
const pauseMs = (rand = Math.random) => between(PAUSE_MS, rand);

function parseJson(s) { try { return s ? JSON.parse(s) : null; } catch (_) { return undefined; } }

// Highest usage percentage Meta reports across x-app-usage and every x-business-use-case-usage entry; null if absent/bad.
function parseUsage(headers) {
  const app = parseJson(headers.get('x-app-usage'));
  const biz = parseJson(headers.get('x-business-use-case-usage'));
  if (app === undefined || biz === undefined || (app == null && biz == null)) return null;
  const out = { call: 0, cpu: 0, time: 0, regainMin: 0 };
  const take = (o) => {
    if (!o || typeof o !== 'object') return;
    out.call = Math.max(out.call, Number(o.call_count) || 0);
    out.cpu = Math.max(out.cpu, Number(o.total_cputime) || 0);
    out.time = Math.max(out.time, Number(o.total_time) || 0);
    out.regainMin = Math.max(out.regainMin, Number(o.estimated_time_to_regain_access) || 0);
  };
  take(app);
  if (biz && typeof biz === 'object') for (const list of Object.values(biz)) for (const o of [].concat(list)) take(o);
  return out;
}

// 'token' for an expired/insufficient token, 'trip' for anything that looks like a limit or a refusal, else null.
function shouldTrip({ status, json, code, usage }) {
  if (TOKEN_CODES.has(Number(code))) return 'token';
  if (status === 429) return 'trip';
  if (status >= 400 && status < 500) return 'trip';
  if (!json) return 'trip';
  return null;
}

const emptyCalls = () => ({ msg: 0, post: 0, history: 0 });
const emptyPeaks = () => ({ call: 0, cpu: 0, time: 0 });
function emptyState() {
  return { step: 1, day: '', calls: emptyCalls(), sinceSaved: 0, tripped: false, tokenFailAt: null, igId: null, highWater: null, peaks: emptyPeaks(), history: [] };
}

// A new Dublin date closes the old day into history (last 60 kept) and clears counters, peaks and the trip.
function rollDay(state, nowMs) {
  const date = dublinParts(nowMs).date;
  if (state.day === date) return state;
  const s = { ...state, history: [...(state.history || [])] };
  if (s.day) s.history.push({ date: s.day, calls: { ...s.calls }, peaks: { ...s.peaks }, trips: s.tripped ? 1 : 0 });
  if (s.history.length > 60) s.history = s.history.slice(-60);
  return { ...s, day: date, calls: emptyCalls(), peaks: emptyPeaks(), tripped: false };
}

// Calls made in the hour before nowMs (state.recent: call times, kept by graph.js).
const inLastHour = (state, nowMs) => (state.recent || []).filter((t) => nowMs - t < HOUR).length;
function canCall(state, bucket, nowMs = Date.now()) {
  if (state.tripped) return false;
  const lu = state.lastUsage;
  if (lu && lu.pct >= SOFT_PCT && nowMs - lu.at < SOFT_GAP_MS) return false;
  const st = stepOf(state.step);
  if (bucket === 'history') return state.calls.history < HISTORY_PER_DAY && state.calls.msg < st.msgCalls;
  if (bucket === 'post') return state.calls.post < st.postCalls;
  return state.calls.msg < st.msgCalls;
}

const addDays = (date, n) => new Date(Date.parse(date + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
// Decided on a Monday (Dublin) for the Mon-Sun week before it. Any trip: down one. A clean, busy, low-peak week: up one.
function rampDecision(history, step, nowMs) {
  const cur = Math.min(MAX_STEP, Math.max(1, Number(step) || 1));
  const today = dublinParts(nowMs).date;
  const lastMon = addDays(today, -7);
  const dates = Array.from({ length: 7 }, (_, i) => addDays(lastMon, i));
  const days = dates.map((d) => (history || []).find((h) => h.date === d));
  if (days.some((d) => d && d.trips > 0)) return Math.max(1, cur - 1);
  if (days.some((d) => !d)) return cur;
  const peakOk = days.every((d) => Math.max(d.peaks.call, d.peaks.cpu, d.peaks.time) < RAMP_PEAK_PCT);
  const busy = days.filter((d) => d.calls.msg + d.calls.post >= BUSY_DAY_CALLS).length >= BUSY_DAYS_NEEDED;
  return peakOk && busy ? Math.min(MAX_STEP, cur + 1) : cur;
}

function dublinStamp(ms) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(ms)).reduce((a, x) => (a[x.type] = x.value, a), {});
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

function usageLine({ nowMs, kind, status, usage }) {
  const u = usage || {};
  return JSON.stringify({ at: dublinStamp(nowMs), kind, status, call: u.call ?? null, cpu: u.cpu ?? null, time: u.time ?? null, regainMin: u.regainMin ?? null });
}

// Missing file -> a fresh state. Any other failure throws: starting from defaults would un-trip a tripped day.
function loadState(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return emptyState(); throw e; }
  return { ...emptyState(), ...JSON.parse(raw) };
}
function saveState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state));
  renameSync(tmp, file);
}

// One line for the reader heartbeat / Health page: meta=<off|token|stopped|slow|ok> calls=<today> hour=<n>/<cap>
// usage=<last % if read within the hour, else 0> peak=<today's peak %>.
function apiSummary(state, nowMs, mode) {
  const lu = state.lastUsage;
  const usage = lu && nowMs - lu.at < HOUR ? lu.pct : 0;
  const word = mode === 'off' || !mode ? 'off'
    : state.tokenFailAt != null && nowMs - state.tokenFailAt < HOUR ? 'token'
    : state.tripped ? 'stopped'
    : lu && lu.pct >= SOFT_PCT && nowMs - lu.at < SOFT_GAP_MS ? 'slow' : 'ok';
  const p = state.peaks || emptyPeaks();
  const c = state.calls || emptyCalls();
  return `meta=${word} calls=${(c.msg || 0) + (c.post || 0)} hour=${inLastHour(state, nowMs)} usage=${usage} peak=${Math.max(p.call, p.cpu, p.time)}`;
}

module.exports = { inLastHour, SOFT_PCT, SOFT_GAP_MS, apiSummary,
  STEPS, MAX_STEP, PAUSE_EVERY, PAUSE_MS, HISTORY_PER_THREAD, HISTORY_PER_DAY, TRIP_PCT, RAMP_PEAK_PCT, BUSY_DAY_CALLS,
  gapMs, nextPollMs, pauseMs, parseUsage, shouldTrip, emptyState, rollDay, canCall, rampDecision, usageLine, dublinStamp,
  loadState, saveState, stepOf,
};
