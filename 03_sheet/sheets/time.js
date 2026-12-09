// Dublin-local formatting via Intl. The machine clock is Asia/Manila, so never use local getters.
const fmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Dublin',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

function intlParts(date) {
  const o = {};
  for (const p of fmt.formatToParts(date)) o[p.type] = p.value;
  return o;
}

// Fast path (Phase 6: Intl formatting is ~10 us a call, too slow for the dashboard Worker's CPU budget). Dublin keeps
// the EU rule since 1996: UTC+1 from 01:00 UTC on the last Sunday of March to 01:00 UTC on the last Sunday of October,
// UTC+0 otherwise. Used for 1997-2099 only; anything else goes through Intl. tests/sheets-time.test.js checks it
// against Intl every hour (and at each change) over 2000-2040.
const lastSundayUtc = (y, month) => { const d = new Date(Date.UTC(y, month + 1, 0, 1)); return d.getTime() - d.getUTCDay() * 86400000; };
const dstCache = new Map();
function dublinOffsetMs(ms) {
  const y = new Date(ms).getUTCFullYear();
  let b = dstCache.get(y);
  if (!b) { b = [lastSundayUtc(y, 2), lastSundayUtc(y, 9)]; dstCache.set(y, b); }
  return ms >= b[0] && ms < b[1] ? 3600000 : 0;
}
const z2 = (v) => String(v).padStart(2, '0');
function parts(date) {
  const ms = date.getTime();
  const y = Number.isFinite(ms) ? new Date(ms).getUTCFullYear() : NaN;
  if (!(y >= 1997 && y <= 2099)) return intlParts(date);
  const w = new Date(ms + dublinOffsetMs(ms));
  return { year: String(w.getUTCFullYear()), month: z2(w.getUTCMonth() + 1), day: z2(w.getUTCDate()), hour: z2(w.getUTCHours()), minute: z2(w.getUTCMinutes()), second: z2(w.getUTCSeconds()) };
}

function dublinStamp(date) {
  const p = parts(date);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

function dublinDate(date) {
  const p = parts(date);
  return `${p.year}-${p.month}-${p.day}`;
}

// Exact inverse of tickets.serial: Sheets serials here are Dublin wall-clock (days since 1899-12-30 plus a day
// fraction), so there is no timezone step. Rounds to the nearest second. UTC getters on a pure-arithmetic Date only.
const SERIAL_EPOCH_MS = Date.UTC(1899, 11, 30);
function serialToStamp(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new TypeError('serialToStamp needs a finite number');
  const d = new Date(SERIAL_EPOCH_MS + Math.round(n * 86400) * 1000);
  const z = (v) => String(v).padStart(2, '0');
  return `${d.getUTCFullYear()}-${z(d.getUTCMonth() + 1)}-${z(d.getUTCDate())} ${z(d.getUTCHours())}:${z(d.getUTCMinutes())}:${z(d.getUTCSeconds())}`;
}

module.exports = { dublinStamp, dublinDate, serialToStamp };
