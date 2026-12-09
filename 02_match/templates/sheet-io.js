'use strict';
// Read-only sheet reads for the template tooling. Writes nothing to the sheet or disk.
const tabs = require('../../03_sheet/sheets/tabs.js');
const { serialToStamp } = require('../../03_sheet/sheets/time.js');

// Booleans read as Sheets shows them (TRUE/FALSE), the same as the apply side's T.str, so the Sends fingerprint agrees.
const txt = (v) => (v === undefined || v === null ? '' : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : String(v));
const UNFORMATTED = { valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER' };

function pick(header, row) {
  const o = {};
  header.forEach((h, i) => { o[h] = row[i]; });
  return o;
}

async function loadTemplates(client) {
  const { header, rows } = await tabs.readTab(client, 'Templates');
  const out = [];
  for (const row of rows) {
    const o = pick(header, row);
    const template_id = txt(o.template_id).trim();
    if (!template_id) continue;
    const msgs = [o.msg_1, o.msg_2, o.msg_3].map(txt).filter((m) => m.trim() !== '');
    if (!msgs.length) continue;
    const a = o.active;
    out.push({
      template_id,
      kind: txt(o.kind).trim(),
      post_id: txt(o.post_id).trim(),
      msgs,
      active: a === true || (typeof a === 'string' && a.trim().toUpperCase() === 'TRUE'),
    });
  }
  return out;
}

// A sheet date cell as a stamp: serial numbers via serialToStamp, text kept when it already reads as a stamp/date.
function cellStamp(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return serialToStamp(v);
  const s = txt(v).trim();
  return /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/.test(s) ? s : '';
}

// A non-blank date cell that cellStamp cannot read (it then reads as '' and the row or booking is not counted).
const unreadable = (v, st) => !st && txt(v).trim() !== '';

// The returned array carries .unreadable: the count of non-blank sent_at cells that could not be read.
async function loadSends(client) {
  const { header, rows } = await tabs.readTab(client, 'Sends');
  const out = [];
  out.unreadable = 0;
  for (const row of rows) {
    const o = pick(header, row);
    const send_id = txt(o.send_id).trim();
    if (!send_id) continue;
    const sent_at = cellStamp(o.sent_at);
    if (unreadable(o.sent_at, sent_at)) out.unreadable++;
    out.push({
      send_id,
      sent_at,
      handle: txt(o.handle).trim(),
      template_id: txt(o.template_id).trim(),
      kind: txt(o.kind).trim(),
      post_id: txt(o.post_id).trim(),
      match: txt(o.match).trim(),
      reviewed_by: txt(o.reviewed_by).trim(),
      worker: txt(o.worker).trim(),
      source: txt(o.source).trim(),
    });
  }
  return out;
}

// Tickets call_booked_at, read unformatted so dates arrive as Dublin wall-clock serials. The returned Map carries
// .unreadable: the count of non-blank call_booked_at cells that could not be read.
async function callBookingsByDate(client) {
  const g = await client.batchGet([`Tickets!A1:AS`], UNFORMATTED);
  const all = (g.valueRanges[0] && g.valueRanges[0].values) || [];
  const idx = (all[0] || []).map(txt).indexOf('call_booked_at');
  if (idx < 0) throw new Error('Tickets header has no call_booked_at column');
  const m = new Map();
  m.unreadable = 0;
  for (const row of all.slice(1)) {
    const st = cellStamp(row[idx]);
    if (unreadable(row[idx], st)) m.unreadable++;
    if (!st) continue;
    const d = st.slice(0, 10);
    m.set(d, (m.get(d) || 0) + 1);
  }
  return m;
}

module.exports = { loadTemplates, loadSends, callBookingsByDate, cellStamp };
