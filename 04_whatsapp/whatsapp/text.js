'use strict';
// Exact WhatsApp message text. Pure: no I/O, no clock reads (callers pass `now`).
const crypto = require('node:crypto');
const core = require('../../01_capture/instagram/reader/core.js');

function outboundsText({ welcome_dms, killshots, call_bookings, partial }) {
  const base = `Thank you for today Coach! Here are the Outbounds for today. Welcome DMs: ${welcome_dms}, Killshots: ${killshots}, Call Bookings: ${call_bookings}`;
  return partial ? `${base} (partial — rest in tomorrow's brief)` : base;
}

const NOTICES = {
  approval: (f) => `${f.what} waiting for approval: ${f.link}`,
  briefReady: (f) => `Brief ready for approval: ${f.link}`,
  failed: (f) => `WhatsApp send failed (${f.outbox_id}, ${f.kind}): ${f.error}`,
  check: (f) => `Outbox ${f.outbox_id} may or may not have gone. Look at ${f.self ? 'your own chat' : "Coach's chat"}, then set it to approved to resend, or to sent to close it.`,
  loggedOut: (f) => `WhatsApp was logged out from ${f.t1} to ${f.t2}`,
  tripped: (f) => `Instagram reader breaker tripped (${f.detail}). Reading has stopped for today.`,
  gateStopped: (f) => `${f.job} stopped before writing: ${f.reasons}. Nothing was applied.`,
  applyFailed: (f) => `${f.job} may be partly written (${f.reasons}). Check SystemLog and the remainder file next to the batch before re-running anything. Do not approve a new row until you have checked the old one.`,
  readerDown: () => 'Reader service not running at end-shift, so counts are marked partial.',
  // stale: a re-run from the last good data really follows. Otherwise do not claim it.
  overran: (f) => (f.stale ? "This morning's brief build overran, so the brief uses the last good data." : "This morning's brief build overran and was stopped. No new run was started."),
  // time given: it was sent then. No time: it is sending or in check, so it may already have gone.
  retryRefused: (f) => (f.time ? `Retry refused: today's brief was already sent at ${f.time}.` : `Retry refused: today's brief may already have been sent (${f.status}). Look at Coach's chat first.`),
  buildFailed: (f) => `This morning's brief build failed (${f.reason}). ${f.retrying ? 'Retrying once from the last good data.' : 'No brief was built: tick retry_brief_requested in Config to try again.'}`,
  staleBrief: () => "Yesterday's brief was never sent, so it was cancelled.",
  endShiftFailed: (f) => `End-shift for ${f.day} failed (${f.reason}). Run it by hand.`,
  endShiftMissed: (f) => `End-shift for ${f.day} did not run (PC was off). Run it by hand with --date ${f.day}.`,
  shiftEndsBad: (f) => `Config shift_ends is unreadable (${f.error}), so end-shift will not run by itself.`,
  alertsStopped: () => 'The Sheet alerts have not checked for 30+ min, so an outage would go unnoticed. Apps Script editor → Triggers: is alertCheck there and not failing?',
  weekReady: (f) => `Week ${f.label} is counted. The script comes Friday 08:00 PHT (or type /weekly).`,
  weekNotCounted: (f) => `Thursday isn't counted yet, so /weekly would show it as not counted (week ${f.label}).`,
};

function notice(kind, fields) {
  const fn = Object.prototype.hasOwnProperty.call(NOTICES, kind) ? NOTICES[kind] : null;
  if (!fn) throw new Error(`unknown notice kind: ${kind}`);
  return fn(fields || {});
}

// '<kind>-<yyyy-MM-dd>-<HHmmss>' in Dublin time; notices append '-<4 hex>'.
function outboxId(kind, now) {
  const stamp = core.dublinParts(now);
  const hh = String(Math.floor(stamp.minutes / 60)).padStart(2, '0');
  const mm = String(stamp.minutes % 60).padStart(2, '0');
  const ss = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Dublin', second: '2-digit' }).format(new Date(now)).padStart(2, '0');
  const id = `${kind}-${stamp.date}-${hh}${mm}${ss}`;
  return kind === 'notice' ? `${id}-${crypto.randomBytes(2).toString('hex')}` : id;
}

// The link in approval notices: the dashboard Outbox once Config dashboard_url holds an https address (Phase 6,
// Edgar 2026-12-02), otherwise the Outbox tab of the Sheet.
function outboxLink(sheetId, gid, dashboardUrl) {
  const d = String(dashboardUrl == null ? '' : dashboardUrl).trim();
  if (/^https:\/\/[^\s/]+(\/\S*)?$/.test(d)) return `${d.replace(/\/+$/, '')}/admin/outbox`;
  return `https://docs.google.com/spreadsheets/d/${sheetId}/edit#gid=${gid}`;
}

module.exports = { outboundsText, notice, outboxId, outboxLink };
