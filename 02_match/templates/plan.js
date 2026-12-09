'use strict';
// Person-level day planner: one Sends row per lead per template. Pure; no I/O.
const crypto = require('node:crypto');
const { matchSequence } = require('./matcher.js');
const { dublinStamp } = require('../../03_sheet/sheets/time.js');

function sendId(handle, templateId, startTs) {
  const h = crypto.createHash('sha1').update(`${handle}|${templateId}|${String(startTs)}`).digest('hex');
  return 's_' + h.slice(0, 16);
}

const normHandle = (h) => String(h == null ? '' : h).trim().toLowerCase().replace(/^@/, '');
const keyOf = (handle, templateId) => `${normHandle(handle)}\u0000${templateId}`;

function isCounted(row) {
  return row.match === 'full' || (row.match === 'partial' && (row.reviewed_by || '') !== '');
}

function planSends({ sequences, templates, existingSends, source, countBlocked = false }) {
  const seen = new Set();
  // Earliest readable sent_at per existing (non-rejected) key, for the I4 diagnostic only; the dedupe rule is unchanged.
  const existingAt = new Map();
  for (const r of existingSends || []) {
    if (r.match === 'rejected') continue;
    const k = keyOf(r.handle, String(r.template_id || '').trim());
    seen.add(k);
    const at = String(r.sent_at || '');
    if (at && (!existingAt.has(k) || at < existingAt.get(k))) existingAt.set(k, at);
  }
  // Keys whose existing row is LATER than a sequence skipped for it (a backfill landing after a nightly run).
  const skippedEarlier = new Set();
  const rows = [];
  const review = [];
  const ordered = (sequences || []).slice().sort((a, b) => a.startTs - b.startTs);
  for (const seq of ordered) {
    if (seq.blocked) {
      review.push({ send_id: null, handle: seq.handle, day: seq.day, template_id: '', alternatives: [], perMsg: [], reason: 'blocked' });
      if (!countBlocked) continue;
    }
    for (const m of matchSequence(seq, templates || [])) {
      const k = keyOf(seq.handle, m.template_id);
      if (seen.has(k)) {
        if (existingAt.has(k) && existingAt.get(k) > dublinStamp(new Date(seq.startTs))) skippedEarlier.add(k);
        continue;
      }
      seen.add(k);
      const id = sendId(seq.handle, m.template_id, seq.startTs);
      rows.push({
        send_id: id,
        sent_at: dublinStamp(new Date(seq.startTs)),
        handle: seq.handle,
        template_id: m.template_id,
        kind: m.kind,
        post_id: m.post_id || '',
        match: m.match,
        reviewed_by: '',
        worker: '',
        source,
      });
      if (m.match !== 'full') {
        review.push({ send_id: id, handle: seq.handle, day: seq.day, template_id: m.template_id, alternatives: m.alternatives || [], perMsg: m.perMsg || [], reason: m.reason });
      }
    }
  }
  return { rows, review, skippedEarlier: skippedEarlier.size };
}

function countDay({ day, sends, callBookings }) {
  const ids = new Set();
  let welcome = 0;
  let kill = 0;
  for (const r of sends || []) {
    if (ids.has(r.send_id)) continue;
    ids.add(r.send_id);
    if (!isCounted(r) || String(r.sent_at || '').slice(0, 10) !== day) continue;
    if (r.kind === 'welcome') welcome++;
    else if (r.kind === 'killshot') kill++;
  }
  return { date: day, welcome_dms: welcome, killshots: kill, call_bookings: (callBookings && callBookings.get(day)) || 0 };
}

module.exports = { sendId, isCounted, planSends, countDay };
