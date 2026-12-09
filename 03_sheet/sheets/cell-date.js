'use strict';
// One tolerant reader for Sheet date cells. Pure (no fs, no network): the dashboard Worker bundles it via today-lists.
// loadTickets reads formatted values, so dates arrive as display text: 'M/D/YYYY' (US locale), 'yyyy-MM-dd H:mm:ss'
// (one-digit hour), or hand-typed 'yyyy-MM-dd HH:mm (Wed)'. Unformatted reads give serials (Dublin wall clock).
// -> 'yyyy-MM-dd HH:mm:ss', 'yyyy-MM-dd' when the cell holds no time, '' when it is not a date.
const { serialToStamp } = require('./time');

const z2 = (n) => String(n).padStart(2, '0');

function looseStamp(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return serialToStamp(v);
  const s = v == null ? '' : String(v).trim();
  let y; let mo; let d; let rest;
  let m = /^(\d{4})-(\d{2})-(\d{2})(.*)$/.exec(s);
  if (m) [, y, mo, d, rest] = m;
  else {
    m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(.*)$/.exec(s);
    if (!m) return '';
    [, mo, d, y, rest] = m;
  }
  const date = `${y}-${z2(mo)}-${z2(d)}`;
  const chk = new Date(date + 'T00:00:00Z');
  if (Number.isNaN(chk.getTime()) || chk.toISOString().slice(0, 10) !== date) return '';
  const t = /^[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(rest || '');
  if (!t || Number(t[1]) > 23 || Number(t[2]) > 59) return date;
  return `${date} ${z2(t[1])}:${t[2]}:${t[3] || '00'}`;
}

module.exports = { looseStamp };
