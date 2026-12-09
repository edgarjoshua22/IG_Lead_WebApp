'use strict';
// Match Review from the dashboard (6b step 2b). The admin's confirm / reject taps are Actions rows
//   action match_confirm | match_reject, reason = the send_id, by = the admin's name.
// Pure helpers shared by the PC publisher (lead-state.js -> MatchReview tab) and the review batch
// (match.js dashboardReviews, run by the 06:30 brief and /end-shift before their match step).
const DECISION = { match_confirm: 'confirm', match_reject: 'reject' };
const TEXT_CHARS = 600;
const NO_TEXT = '(no message text on the PC)';
const txt = (v) => (v === undefined || v === null ? '' : String(v).trim());

// A Sends row waiting for a decision: partial and not reviewed (a confirm keeps match partial and sets reviewed_by).
const waiting = (r) => txt(r.match) === 'partial' && txt(r.reviewed_by) === '';

// Actions tab ({header, rows}) -> Map send_id -> {decision, by, stamp, handle}: the newest match tap per send_id
// (a later row wins a tie). stampOf(cell) -> 'yyyy-mm-dd hh:mm[:ss]' or ''. Rows without a readable time, a send_id
// or a name are ignored.
function latestDecisions(tab, stampOf) {
  const header = ((tab && tab.header) || []).map(txt);
  const ix = (n) => header.indexOf(n);
  const out = new Map();
  for (const r of (tab && tab.rows) || []) {
    const decision = DECISION[txt((r || [])[ix('action')]).toLowerCase()];
    const id = txt((r || [])[ix('reason')]);
    const by = txt((r || [])[ix('by')]);
    const stamp = stampOf((r || [])[ix('ts')]);
    if (!decision || !id || !by || !stamp) continue;
    const prev = out.get(id);
    if (!prev || stamp >= prev.stamp) out.set(id, { decision, by, stamp, handle: txt((r || [])[ix('handle')]) });
  }
  return out;
}

// Sends ids on exactly one row (apply.js refuses a review of an id on two rows).
function singleIds(sends) {
  const n = new Map();
  for (const r of sends) n.set(txt(r.send_id), (n.get(txt(r.send_id)) || 0) + 1);
  return (id) => n.get(id) === 1;
}

// -> [{send_id, decision, by, day}]: the taps that can still land, newest per send_id, only on a row still waiting.
// A tap on a row already settled (by the CLI, or an earlier tap that landed) is dropped, so it can never make
// apply.js refuse the batch.
function planDecisions({ sends, decisions }) {
  const one = singleIds(sends);
  const out = [];
  for (const r of sends) {
    const id = txt(r.send_id);
    const d = decisions.get(id);
    if (!d || !id || !one(id) || !waiting(r)) continue;
    const day = txt(r.sent_at).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    out.push({ send_id: id, decision: d.decision, by: d.by, day });
  }
  return out;
}

// The MatchReview tab: every Sends row still waiting, oldest first, with the matched messages from the PC's
// data/matching/review.json (capped; a placeholder when this PC has no detail) and the newest dashboard tap, if any.
function matchReviewRows({ sends, store = {}, decisions = new Map() }) {
  const one = singleIds(sends);
  return sends
    .filter((r) => waiting(r) && txt(r.send_id) && one(txt(r.send_id)))
    .sort((a, b) => (txt(a.sent_at) < txt(b.sent_at) ? -1 : txt(a.sent_at) > txt(b.sent_at) ? 1 : 0))
    .map((r) => {
      const it = store[r.send_id];
      const full = it ? txt(it.text) : '';
      const text = !full ? NO_TEXT : full.length > TEXT_CHARS ? full.slice(0, TEXT_CHARS - 1) + '…' : full;
      const d = decisions.get(r.send_id);
      return {
        send_id: r.send_id, sent_at: txt(r.sent_at), handle: txt(r.handle), template_id: txt(r.template_id), kind: txt(r.kind), text,
        decision: d ? d.decision : '', decided_by: d ? d.by : '', decided_at: d ? d.stamp : '',
      };
    });
}

module.exports = { DECISION, TEXT_CHARS, NO_TEXT, waiting, latestDecisions, planDecisions, matchReviewRows };
