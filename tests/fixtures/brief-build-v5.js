// Pure builder for the 07:00 WhatsApp brief (spec 8.2). No fs, no network, no clock: `now` is passed in.
const S = require('../../03_sheet/sheets/schema');
const { dublinDate, serialToStamp } = require('../../03_sheet/sheets/time');

const MAX = 10;
const MAX_AGE_DAYS = 30; // Needs you today / Follow-ups: newest message within 30 Dublin calendar days (Edgar 2026-12-02); calls are not limited
const WEEKDAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Dublin', weekday: 'long' });

function cellStamp(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return serialToStamp(v);
  const s = v == null ? '' : String(v).trim();
  return /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/.test(s) ? s : '';
}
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

function who(display, handle) {
  const n = (txt(display).split(/\s+/)[0] || '').replace(/[^\p{L}]/gu, '');
  return n ? `${n} (@${handle})` : `@${handle}`;
}

function section(title, withCount, items) {
  const lines = [withCount ? `*${title}* (${items.length})` : `*${title}*`];
  if (!items.length) lines.push('None today');
  else {
    items.slice(0, MAX).forEach((i) => lines.push(`• ${i.text}`));
    if (items.length > MAX) lines.push(`... +${items.length - MAX} more`);
  }
  return lines.join('\n');
}

function buildBrief({ tickets, lastMsgs, isExcluded, now, staleSince } = {}) {
  const today = dublinDate(now);
  const tomorrow = plus1(today);
  const todayN = dayNumber(today);
  const msgs = new Map();
  for (const [k, v] of Object.entries(lastMsgs || {})) msgs.set(S.normHandle(k), v);

  const needs = [];
  const follow = [];
  const calls = [];
  const zoom = [];
  const seen = new Set();

  for (const t of ticketObjects(tickets)) {
    const handle = S.normHandle(t.handle);
    if (!handle || seen.has(handle)) continue;
    seen.add(handle);
    if (isExcluded(handle).excluded) continue;
    if (/^\s*unclear\s*$/i.test(txt(t.gender))) continue;
    const m = msgs.get(handle);
    const name = who(m && m.display_name, handle);

    if (m && Number.isFinite(Number(m.ts))) {
      const days = todayN - dayNumber(dublinDate(new Date(Number(m.ts))));
      if (days > MAX_AGE_DAYS) {
        // too old for the two thread sections
      } else if (m.sender !== 'Coach') {
        needs.push({ ts: Number(m.ts), text: `${name} - waiting ${days <= 0 ? 'since today' : plural(days)}` });
      } else {
        const due = cellStamp(t.next_action_due).slice(0, 10);
        if (due ? due <= today : days >= 3) {
          follow.push({ ts: Number(m.ts), text: `${name} - ${days <= 0 ? 'since your last message today' : `${plural(days)} since your last message`}` });
        }
      }
    }

    const cd = cellStamp(t.call_datetime);
    const cday = cd.slice(0, 10);
    if (cd && (cday === today || cday === tomorrow)) {
      const when = cday === today ? 'Today' : 'Tomorrow';
      calls.push({ key: cd, text: `${when}${cd.slice(11, 16) ? ' ' + cd.slice(11, 16) : ''} - ${name}` });
    }
    const agreed = /^\s*5-Call Agreed\s*$/i.test(txt(t.stage)) || cellStamp(t.call_agreed_at) !== '';
    if (agreed && !txt(t.call_booked_at) && !truthy(t.zoom_link_sent)) {
      zoom.push({ key: cellStamp(t.call_agreed_at) || '9999', text: `Zoom link owed - ${name}` });
    }
  }
  const byTs = (a, b) => a.ts - b.ts;
  const byKey = (a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  needs.sort(byTs);
  follow.sort(byTs);
  calls.sort(byKey);
  zoom.sort(byKey);

  const out = [];
  if (staleSince) out.push(`Heads up: this morning's update didn't finish, so this is based on ${staleSince}.`, '');
  out.push(`Good morning Coach! Here's your brief for ${WEEKDAY.format(now)}.`, '');
  out.push(section('Needs you today', true, needs), '');
  out.push(section('Follow-ups', true, follow), '');
  out.push(section('Calls', false, calls.concat(zoom)));
  return out.join('\n');
}

module.exports = { buildBrief };
