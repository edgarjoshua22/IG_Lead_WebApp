'use strict';
// The partial-day rule for WhatsApp: "(partial - rest in tomorrow's brief)" when the reader could not cover the day.
const http = require('node:http');
const core = require('../../01_capture/instagram/reader/core.js');
const { serialToStamp } = require('../../03_sheet/sheets/time.js');

function todayPartial({ state, pauseInfo, healthOk }) {
  const st = state || {};
  const reasons = [];
  if (core.isPartial(st)) reasons.push('isPartial');
  if (st.tripped) reasons.push('tripped');
  if (pauseInfo && pauseInfo.paused) reasons.push('paused');
  if (st.flags && Array.isArray(st.flags.gap) && st.flags.gap.length > 0) reasons.push('gaps');
  if (!healthOk) reasons.push('reader-down');
  return { partial: reasons.length > 0, reasons };
}

// GET /health on the local reader service. Resolves false on any error, non-200 or timeout.
function readerHealth({ port = 47321, timeoutMs = 3000 } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    let req = null;
    const timer = setTimeout(() => { finish(false); if (req) req.destroy(); }, timeoutMs);
    try {
      req = http.get({ host: '127.0.0.1', port, path: '/health', agent: false }, (res) => {
        res.resume();
        // 401/403 is the live reader refusing a request without its token or the extension's Origin: it is running.
        // The token is never sent from here: an authorised call counts as extension contact and would hide a stall.
        finish(res.statusCode === 200 || res.statusCode === 401 || res.statusCode === 403);
      });
      req.on('error', () => finish(false));
    } catch (_) { finish(false); }
  });
}

// SystemLog ts as a sortable 'yyyy-MM-dd HH:mm:ss' stamp. readTab (UNFORMATTED) gives a date serial number
// (Dublin wall clock); a string 'yyyy-MM-dd HH:mm[:ss]' is also accepted. Unreadable -> ''.
function stampOf(ts) {
  if (typeof ts === 'number' && Number.isFinite(ts)) return serialToStamp(ts);
  const m = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(String(ts == null ? '' : ts).trim());
  return m ? `${m[1]} ${m[2] || '00'}:${m[3] || '00'}:${m[4] || '00'}` : '';
}

// Newest `job=reader status=ok` row whose detail starts "day <date>:" -> its partial= value, else ''.
// Newest = greatest (ts, row index); unreadable ts sorts oldest.
function pastDayPartial(rows, date) {
  const prefix = `day ${date}:`;
  let best = null; let bestStamp = ''; let bestIdx = -1;
  (rows || []).forEach((r, i) => {
    if (!r || r.job !== 'reader' || r.status !== 'ok') return;
    const d = String(r.detail || '');
    if (!d.startsWith(prefix)) return;
    const st = stampOf(r.ts);
    if (st > bestStamp || (st === bestStamp && i > bestIdx)) { bestStamp = st; bestIdx = i; best = d; }
  });
  if (!best) return '';
  const m = /partial=(yes|no)\b/.exec(best);
  return m ? m[1] : '';
}

module.exports = { todayPartial, readerHealth, pastDayPartial, stampOf };
