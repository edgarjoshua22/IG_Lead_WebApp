'use strict';
// The pure list rules behind the 07:00 brief and the dashboard Today page (spec 8.2; Phase 6 design §5): one copy,
// so the two can never disagree. No fs, no network, no clock: `now` is passed in. Lists are unbounded, oldest
// first; each item carries the brief's own wording in `text`.
const S = require('../../03_sheet/sheets/schema');
const { dublinDate, dublinStamp } = require('../../03_sheet/sheets/time');
const { looseStamp } = require('../../03_sheet/sheets/cell-date');

const MAX_AGE_DAYS = 30; // Needs you today / Follow-ups: newest message within 30 Dublin calendar days (Edgar 2026-12-02); calls are not limited

// Tickets dates arrive as display text (loadTickets reads formatted values): one tolerant reader (sheets/cell-date.js).
const cellStamp = looseStamp;
const txt = (v) => (v == null ? '' : String(v).trim());
const truthy = (v) => v === true || /^true$/i.test(txt(v));

// Accepts loadTickets' {header, rows}, an array of row arrays (schema column order) or an array of objects.
function ticketObjects(tickets) {
  if (tickets && Array.isArray(tickets.rows)) {
    const h = (tickets.header || []).map(txt);
    return tickets.rows.map((r) => { const o = {}; h.forEach((n, i) => { if (n) o[n] = r[i]; }); return o; });
  }
  if (!Array.isArray(tickets)) return [];
  return tickets.map((r) => {
    if (!Array.isArray(r)) return r || {};
    const o = {};
    S.TICKET_COLUMNS.forEach((n, i) => { o[n] = r[i]; });
    return o;
  });
}

function dayNumber(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
}
const plus1 = (ymd) => new Date((dayNumber(ymd) + 1) * 86400000).toISOString().slice(0, 10);
const plural = (n) => `${n} ${n === 1 ? 'day' : 'days'}`;
// Days since the newest message either way (Edgar 2026-12-09): "today", "1 day ago", "4 days ago".
const ago = (n) => (n <= 0 ? 'today' : `${plural(n)} ago`);

// First word of the display name, letters only; '' when nothing is left (an emoji-only name).
function firstName(display) {
  return (txt(display).split(/\s+/)[0] || '').replace(/[^\p{L}]/gu, '');
}
const who = (first, handle) => (first ? `${first} (@${handle})` : `@${handle}`);

// Phase 6b: Coach's Done / No taps (Actions tab). Only these two hide a lead from Needs / Follow-ups.
const HIDING_ACTIONS = new Set(['done', 'no']);
// Call stages whose passed call still needs an outcome (same set as tools/outcome-capture.js).
const CALL_STAGES = /^\s*(5-Call Agreed|6-Call Booked|7-Call Done)\s*$/i;

// The Actions tab ({header, rows} from tabs.readTab, or [header, ...rows]) -> Map normHandle -> newest
// {stamp: 'yyyy-mm-dd hh:mm:ss' Dublin, action, reason} among the rows whose action is in `kinds` (default: Done /
// No, the only taps that hide a lead; a later note, stage change or outcome must not cancel a Done). Rows without a
// readable time or handle are ignored.
function latestActions(tab, kinds = HIDING_ACTIONS) {
  const want = kinds instanceof Set ? kinds : new Set(kinds);
  const isObj = tab && Array.isArray(tab.rows);
  const header = ((isObj ? tab.header : Array.isArray(tab) ? tab[0] : []) || []).map(txt);
  const rows = (isObj ? tab.rows : Array.isArray(tab) ? tab.slice(1) : []) || [];
  const ix = (n) => header.indexOf(n);
  const full = (s) => (s.length === 10 ? s + ' 00:00:00' : s.length === 16 ? s + ':00' : s);
  const out = new Map();
  for (const r of rows) {
    const stamp = full(cellStamp((r || [])[ix('ts')]));
    const handle = S.normHandle((r || [])[ix('handle')]);
    const action = txt((r || [])[ix('action')]).toLowerCase();
    if (!stamp || !handle || !want.has(action)) continue;
    const prev = out.get(handle);
    if (!prev || stamp >= prev.stamp) out.set(handle, { stamp, action, reason: txt((r || [])[ix('reason')]) });
  }
  return out;
}

// A Done / No tap hides the lead until something new happens: a message (either way) newer than the tap, or a
// next_action_due set to a later day than the tap that has now come (design 2026-12-02-phase6b-step1 §3).
function hiddenByAction(a, msgTs, due, today) {
  if (!a || !HIDING_ACTIONS.has(a.action)) return false;
  if (Number.isFinite(msgTs) && dublinStamp(new Date(msgTs)) > a.stamp) return false;
  if (due && due > a.stamp.slice(0, 10) && due <= today) return false;
  return true;
}

// tickets: see ticketObjects. lastMsgs: {handle: {sender, ts, display_name}} (newest message per lead).
// isExcluded(handle) -> {excluded}. actions: latestActions(...) or omitted (Done / No hide a lead, see hiddenByAction).
// -> {needs, followUps, calls, outcomes}:
//   needs / followUps: [{handle, first, days, ts, text}], oldest message first;
//   calls: [{handle, first, when: 'today'|'tomorrow'|'zoom', time, text}], calls by time, then Zoom-link-owed by agreed date;
//   outcomes: [{handle, first, when: 'yyyy-mm-dd', time, text}], calls whose time has passed with no outcome yet, oldest
//   first (the dashboard's "What happened?"; the brief does not show it).
function todayLists({ tickets, lastMsgs, isExcluded, now, actions } = {}) {
  const nowStamp = dublinStamp(now);
  const today = dublinDate(now);
  const tomorrow = plus1(today);
  const todayN = dayNumber(today);
  const msgs = new Map();
  for (const [k, v] of Object.entries(lastMsgs || {})) msgs.set(S.normHandle(k), v);

  const needs = [];
  const follow = [];
  const calls = [];
  const zoom = [];
  const outcomes = [];
  const seen = new Set();

  for (const t of ticketObjects(tickets)) {
    const handle = S.normHandle(t.handle);
    if (!handle || seen.has(handle)) continue;
    seen.add(handle);
    if (isExcluded(handle).excluded) continue;
    if (/^\s*unclear\s*$/i.test(txt(t.gender))) continue;
    const m = msgs.get(handle);
    const first = firstName(m && m.display_name);
    const name = who(first, handle);

    const due = cellStamp(t.next_action_due).slice(0, 10);
    if (m && Number.isFinite(Number(m.ts)) && !hiddenByAction(actions && actions.get(handle), Number(m.ts), due, today)) {
      const ts = Number(m.ts);
      const days = todayN - dayNumber(dublinDate(new Date(ts)));
      if (days > MAX_AGE_DAYS) {
        // too old for the two thread sections
      } else if (m.sender !== 'Coach') {
        needs.push({ handle, first, days: Math.max(0, days), ts, text: `${name} - ${ago(days)}` });
      } else {
        if (due ? due <= today : days >= 3) {
          follow.push({ handle, first, days: Math.max(0, days), ts, text: `${name} - ${ago(days)}` });
        }
      }
    }

    const cd = cellStamp(t.call_datetime);
    const cday = cd.slice(0, 10);
    if (cd && (cday === today || cday === tomorrow)) {
      const when = cday === today ? 'Today' : 'Tomorrow';
      const time = cd.slice(11, 16);
      calls.push({ handle, first, when: when.toLowerCase(), time, key: cd, text: `${when}${time ? ' ' + time : ''} - ${name}` });
    }
    const attended = txt(t.call_attended).toLowerCase();
    if (cd.length >= 16 && cd.slice(0, 16) <= nowStamp.slice(0, 16) && !txt(t.outcome) && attended !== 'no_show' && (CALL_STAGES.test(txt(t.stage)) || attended)) {
      const time = cd.slice(11, 16);
      outcomes.push({ handle, first, when: cday, time, key: cd, text: `${cday} ${time} - ${name}` });
    }
    const agreed = /^\s*5-Call Agreed\s*$/i.test(txt(t.stage)) || cellStamp(t.call_agreed_at) !== '';
    // An old call_agreed_at stays on the row after she moves on (live 2026-12-04: a not-now and a stalled lead listed).
    const movedOn = !!txt(t.outcome) || /^\s*(4s-Stalled|7-Call Done|8-Client|9-Nurture|10-Lost)\s*$/i.test(txt(t.stage));
    if (agreed && !movedOn && !txt(t.call_booked_at) && !truthy(t.zoom_link_sent)) {
      zoom.push({ handle, first, when: 'zoom', time: '', key: cellStamp(t.call_agreed_at) || '9999', text: `Zoom link owed - ${name}` });
    }
  }
  // Newest first (Edgar 2026-12-04) for the thread sections and outcomes; ties by handle. Calls stay soonest first.
  const byHandle = (a, b) => (a.handle < b.handle ? -1 : a.handle > b.handle ? 1 : 0);
  const newestTs = (a, b) => b.ts - a.ts || byHandle(a, b);
  const byKey = (a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  const newestKey = (a, b) => byKey(b, a) || byHandle(a, b);
  needs.sort(newestTs);
  follow.sort(newestTs);
  calls.sort(byKey);
  zoom.sort(byKey);
  outcomes.sort(newestKey);
  const strip = (x) => { const { key, ...rest } = x; return rest; };
  return { needs, followUps: follow, calls: calls.concat(zoom).map(strip), outcomes: outcomes.map(strip) };
}

module.exports = { todayLists, ticketObjects, firstName, latestActions, hiddenByAction, HIDING_ACTIONS, MAX_AGE_DAYS };
