'use strict';
// Call-booked detector. A lead giving contact details after the coach asked for them for a call (rule a), or the
// coach saying a link/invite/zoom was sent (rule b), is a booked call. Reads transcripts and a Tickets state; writes
// only a batch file and the stage-6 seen file (both only when write is true). Never touches the Sheet.
// Privacy: nothing returned or written here carries message text, a handle's contact details or a name.
const fs = require('node:fs');
const path = require('node:path');
const S = require('../../03_sheet/sheets/schema.js');
const { dublinStamp } = require('../../03_sheet/sheets/time.js');
const core = require('../../01_capture/instagram/reader/core.js');

const STAGE_BOOKED = '6-Call Booked';
const MOVABLE = new Set(['0-New', '1-Researched', '2-Opened', '3-Replied', '4-Prequalifying', '4s-Stalled', '5-Call Agreed', '9-Nurture', '10-Lost']);
const WINDOW_MS = 3 * 24 * 3600 * 1000;
const WINDOW_MSGS = 10;

const EMAIL_RE = /[a-z0-9._%+'-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/i;
const PHONE_CAND = /(?:\+|00)?\d[\d \t().\-]{6,}\d/g;
const ASK_CONTACT = /\b(?:e-?mail|email|number|phone|mobile|whats ?app|contact details)\b/i;
const ASK_CALL = /\b(?:call|zoom|chat)\b/i;
const ASK_NOT = /\b(?:guide|recipe|macro|pdf|ebook|plan|programme|meal)s?\b/i;
const CALL_CTX = /\b(?:zoom|invite|invitation|call|chat|meeting|session)\b/i;
const SENT_LINK = new RegExp([
  '\\b(?:sent|sending|shared|dropped|emailed|messaged|forwarded|popped)\\b[^.!?\\n]{0,60}\\b(?:link|invite|invitation|zoom)\\b',
  '\\b(?:link|invite|invitation|zoom)\\b[^.!?\\n]{0,40}\\b(?:sent|on its way|is below|is above|below|above)\\b',
  "\\bhere(?:'|\u2019)?s (?:the |your |a )?(?:zoom )?(?:link|invite)\\b",
  '\\bhere is (?:the |your |a )?(?:zoom )?(?:link|invite)\\b',
].join('|'), 'i');

function hasEmail(text) { return EMAIL_RE.test(text); }

function hasPhone(text) {
  const cands = String(text).match(PHONE_CAND) || [];
  for (const raw of cands) {
    const s = raw.trim();
    const digits = s.replace(/\D/g, '');
    if (digits.length < 9 || digits.length > 15) continue;
    if (/^\+/.test(s)) return true;                         // +353..., +<cc>...
    if (/^00\d/.test(s)) return true;                       // 00353...
    if (/^08\d/.test(digits) && digits.length === 10) return true; // Irish mobile 08x xxx xxxx
    if (/^08\d/.test(digits) && digits.length === 9) return true;
  }
  return false;
}

const isOut = (m) => m.sender === 'Coach';
const msOf = (m) => Date.parse(m.ts);

// Rule b: a link/invite/zoom was sent AND the same message has call context (a guide or recipe link is not a booking).
function isLinkSent(m) {
  const t = String(m.text || '');
  return isOut(m) && SENT_LINK.test(t) && CALL_CTX.test(t);
}

function isAsk(m) {
  const t = String(m.text || '');
  return isOut(m) && ASK_CONTACT.test(t) && ASK_CALL.test(t) && !ASK_NOT.test(t);
}

// -> {ts, rule:'a'|'b'} | null. The return value carries no message text.
function detectBooking(messages) {
  const msgs = (messages || []).filter((m) => m && Number.isFinite(msOf(m))).map((m, i) => ({ m, i }))
    .sort((x, y) => msOf(x.m) - msOf(y.m) || x.i - y.i).map((x) => x.m);
  let best = null;
  const take = (ts, rule) => { if (!best || Date.parse(ts) < Date.parse(best.ts)) best = { ts, rule }; };

  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (isOut(m)) {
      if (isLinkSent(m)) { take(m.ts, 'b'); break; }
      continue;
    }
    const t = String(m.text || '');
    if (!(hasEmail(t) || hasPhone(t))) continue;
    for (let j = i - 1; j >= 0 && i - j <= WINDOW_MSGS; j--) {
      if (msOf(m) - msOf(msgs[j]) > WINDOW_MS) break;
      if (isAsk(msgs[j])) { take(m.ts, 'a'); break; }
    }
    if (best && best.rule === 'a') break;
  }
  return best;
}

const str = (v) => (v == null ? '' : String(v)).trim();

// tickets: {header, rows, index} from tickets.loadTickets. days: Set|Array of Dublin dates (live only).
function planBookings({ tickets, messagesByHandle, days, mode }) {
  if (mode !== 'live' && mode !== 'backfill') throw new Error('mode must be live or backfill');
  const dset = new Set(days || []);
  const stats = { detected: 0, stamped: 0, staged: 0, skippedFilled: 0, byMonth: {} };
  const ops = [];
  for (const [handle, list] of Object.entries(messagesByHandle || {})) {
    const key = S.normHandle(handle);
    const rows = tickets.index.get(key);
    if (!rows || rows.length !== 1) continue; // unknown or duplicated handle: apply would refuse it
    const b = detectBooking(list);
    if (!b) continue;
    const date = core.dublinParts(Date.parse(b.ts)).date;
    if (mode === 'live' && !dset.has(date)) continue;
    stats.detected++;
    const row = tickets.rows[rows[0] - 2];
    if (str(row[S.COL.call_booked_at - 1]) !== '') { stats.skippedFilled++; continue; }
    const fields = { call_booked_at: dublinStamp(new Date(b.ts)), zoom_link_sent: true };
    const stage = str(row[S.COL.stage - 1]);
    const moves = mode === 'live' && MOVABLE.has(stage);
    if (moves) fields.stage = STAGE_BOOKED;
    ops.push({ op: 'update', handle: key, fields, expect: { call_booked_at: '' } });
    if (mode === 'live') ops.push({ op: 'note', handle: key, text: `Call booked ${date} (contact details given in DMs)` });
    stats.stamped++;
    if (moves) stats.staged++;
    const month = date.slice(0, 7);
    stats.byMonth[month] = (stats.byMonth[month] || 0) + 1;
  }
  return { ops, stats };
}

// Seen file: {handles: {<handle>: {state:'baseline'} | {state:'seen', first_seen_at:'<Dublin stamp>'}}}.
// The old array format ({handles:[...]}) is migrated to baseline entries.
function readSeen(seenFile) {
  let j;
  try { j = JSON.parse(fs.readFileSync(seenFile, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  const out = {};
  if (Array.isArray(j.handles)) { for (const h of j.handles) out[S.normHandle(h)] = { state: 'baseline' }; return out; }
  for (const [h, v] of Object.entries(j.handles || {})) {
    out[S.normHandle(h)] = v && v.state === 'seen' ? { state: 'seen', first_seen_at: String(v.first_seen_at || '') } : { state: 'baseline' };
  }
  return out;
}

function writeSeen(seenFile, map) {
  fs.mkdirSync(path.dirname(seenFile), { recursive: true });
  const sorted = {};
  for (const k of Object.keys(map).sort()) sorted[k] = map[k];
  const tmp = `${seenFile}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ handles: sorted }, null, 2) + '\n');
  fs.renameSync(tmp, seenFile);
}

// Stamps call_booked_at on a ticket Coach moved to 6-Call Booked by hand. Pure: it never writes the seen file; the
// caller persists `next` (writeSeen) only after the batch file is written. A 'seen' handle still at stage 6 with a
// blank call_booked_at is re-emitted every run with its first_seen_at (expect keeps that idempotent once it lands).
function planManualStage({ tickets, seenFile, now }) {
  const stage6 = [];
  tickets.rows.forEach((r) => {
    if (str(r[S.COL.stage - 1]) !== STAGE_BOOKED) return;
    const k = S.normHandle(r[0]);
    if (!k || (tickets.index.get(k) || []).length !== 1) return;
    stage6.push({ key: k, blank: str(r[S.COL.call_booked_at - 1]) === '' });
  });
  const seen = readSeen(seenFile);
  if (seen === null) {
    const next = {};
    for (const t of stage6) next[t.key] = { state: 'baseline' };
    return { ops: [], baselined: stage6.length, next, changed: true };
  }
  const stamp = dublinStamp(new Date(now));
  const ops = [];
  const next = { ...seen };
  let changed = false;
  for (const t of stage6) {
    let e = seen[t.key];
    if (!e) { e = { state: 'seen', first_seen_at: stamp }; next[t.key] = e; changed = true; }
    if (e.state === 'seen' && t.blank) ops.push({ op: 'update', handle: t.key, fields: { call_booked_at: e.first_seen_at || stamp }, expect: { call_booked_at: '' } });
  }
  return { ops, baselined: 0, next, changed };
}

// The seen file for a sheet: stage6-seen.<sheet>.json (an old un-suffixed file is never read).
function seenFileFor(sheet = 'test') {
  return path.join(require('../../_shared/lib/paths.js').CALLS, `stage6-seen.${sheet}.json`);
}

// Loads tickets and transcripts, plans, and (write) saves the batch file, then the seen file. -> {file, stats, ops}
// The seen file is per sheet (stage6-seen.<sheet>.json), so a test run never sets the live baseline. persistSeen (default
// = write) is false on a dry-run: the batch file may be written for review, but the baseline only moves with --apply.
async function buildBookedBatch({ client, root, days, mode, now, write = false, seenFile, batchesDir, loadTickets, sheet = 'test', persistSeen }) {
  const paths = require('../../_shared/lib/paths.js');
  const { readMessages } = require('../../_tools/cli/transcript-tool.js');
  const { writeBatch } = require('../templates/match.js');
  root = root || paths.TRANSCRIPTS;
  seenFile = seenFile || seenFileFor(sheet);
  if (persistSeen === undefined) persistSeen = write;
  batchesDir = batchesDir || paths.ARCHIVE_BATCHES;
  now = now == null ? Date.now() : now;
  const tickets = await (loadTickets || require('../../03_sheet/sheets/tickets.js').loadTickets)(client);

  const messagesByHandle = {};
  for (const r of tickets.rows) {
    const k = S.normHandle(r[0]);
    if (!k || str(r[S.COL.call_booked_at - 1]) !== '') continue;
    const msgs = readMessages(k, { root });
    if (msgs.length) messagesByHandle[k] = msgs;
  }
  const plan = planBookings({ tickets, messagesByHandle, days: new Set(days || []), mode });
  const ops = plan.ops.slice();
  const stats = { ...plan.stats };
  let manual = null;
  if (mode === 'live') {
    const stamped = new Set(plan.ops.filter((o) => o.op === 'update').map((o) => o.handle));
    manual = planManualStage({ tickets, seenFile, now });
    stats.manualStamped = 0;
    stats.baselined = manual.baselined;
    for (const o of manual.ops) if (!stamped.has(o.handle)) { ops.push(o); stats.manualStamped++; }
  }
  if (!write) return { file: null, stats, ops };
  let file = null;
  if (ops.length) file = writeBatch({ now, batchesDir }, mode === 'backfill' ? 'call_booked_backfill' : 'call_booked', ops);
  if (manual && manual.changed && persistSeen) writeSeen(seenFile, manual.next);
  return { file, stats, ops };
}

module.exports = { seenFileFor, detectBooking, planBookings, planManualStage, buildBookedBatch, hasEmail, hasPhone, isAsk, isLinkSent, SENT_LINK, readSeen, writeSeen };
