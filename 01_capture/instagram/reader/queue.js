'use strict';
// Work queue builder. Pure: no I/O. Items: {threadId, handle, kind, priority}, highest priority first.
// gap (from ingest flags) > due (next_action_due reached) > verify (link-audit). 'stale' shares gap's
// priority in core.KIND_PRIORITY but nothing produces it yet.
const core = require('./core.js');
const { normHandle } = require('../../../03_sheet/sheets/schema');

const RECENT_MS = 6 * 3600000;
// A gap item (more than 20 new messages since the last read) is the one to read sooner: only a capture in the last
// hour keeps it out, not the 6 h that holds back due and verify items.
const RECENT_GAP_MS = 3600000;

const threadIdOf = (url) => { const m = /\/direct\/t\/(\d+)/.exec(String(url || '')); return m ? m[1] : null; };
const blank = (v) => v == null || String(v).trim() === '';

// Sheet serial number (UNFORMATTED read; days since 1899-12-30, Dublin calendar day) or a 'yyyy-MM-dd[ ...]'
// string -> 'yyyy-MM-dd'. Anything else is null, which keeps the lead out of the queue.
function isoDay(v) {
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || v < 1) return null;
    return new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000).toISOString().slice(0, 10);
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:\D|$)/.exec(String(v == null ? '' : v).trim());
  return m ? m[1] + '-' + m[2] + '-' + m[3] : null;
}

// tickets: [{handle, next_action_due, thread_url, link_verified_at}]
// links: [{threadId, handle}] to verify. flags: {gap:[handle]}. Optional lastCapture/nowMs drop threads captured <6h ago
// (< 1 h for gap items).
// gap and due items need a verified thread_url (thread_url and link_verified_at both non-blank).
function build({ tickets, exclusions, links, flags, todayDate, lastCapture, nowMs }) {
  const best = new Map(); // threadId -> item
  const dueOn = new Map();
  const add = (threadId, handle, kind) => {
    if (!threadId || !handle) return;
    if (exclusions.isExcluded(handle).excluded) return;
    if (lastCapture && nowMs != null) {
      const lc = lastCapture[threadId];
      if (lc && Number.isFinite(lc.at) && nowMs - lc.at < (kind === 'gap' ? RECENT_GAP_MS : RECENT_MS)) return;
    }
    const priority = core.KIND_PRIORITY[kind];
    const cur = best.get(threadId);
    if (!cur || priority > cur.priority) best.set(threadId, { threadId, handle, kind, priority });
  };
  const gap = new Set(((flags && flags.gap) || []).map(normHandle));
  for (const t of tickets || []) {
    const handle = normHandle(t.handle);
    const verified = !blank(t.thread_url) && !blank(t.link_verified_at);
    const tid = verified ? threadIdOf(t.thread_url) : null;
    if (!tid) continue;
    if (gap.has(handle)) add(tid, handle, 'gap');
    const due = isoDay(t.next_action_due);
    if (due && due <= todayDate) {
      add(tid, handle, 'due');
      if (!dueOn.has(tid) || due < dueOn.get(tid)) dueOn.set(tid, due);
    }
  }
  for (const l of links || []) add(String(l.threadId || ''), normHandle(l.handle), 'verify');
  return Array.from(best.values()).sort((a, b) =>
    b.priority - a.priority || String(dueOn.get(a.threadId) || '').localeCompare(String(dueOn.get(b.threadId) || '')));
}

module.exports = { build, threadIdOf, isoDay, RECENT_MS, RECENT_GAP_MS };
