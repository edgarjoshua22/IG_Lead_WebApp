'use strict';
// The pure Outbox decision core: what to send, when, and never twice. No I/O, no clock reads, no mutation.
const core = require('../../01_capture/instagram/reader/core.js');
const { stampOf } = require('./partial.js');

const CAPS = { coach: 6, self: 30 }; // sends per Dublin day, by recipient
const BRIEF_OPEN_MINUTES = 7 * 60;
const NOTICE_DEDUPE_MS = 60 * 60 * 1000;

// 'yyyy-MM-dd HH:mm:ss' Dublin stamp of a Sheet cell (serial or string), '' if unreadable. Stamps sort as text.
const stamp = (v) => stampOf(v);
const dateOf = (v) => stamp(v).slice(0, 10);

// capHit lists the capped recipient's approved rows (outbox_ids). The service fails Coach's with error=cap (spec 4.5) and
// holds self rows (spec 9); it logs once per day via SystemLog.
function plan({ rows, now, counters, inFlight, startup }) {
  const list = Array.isArray(rows) ? rows : [];
  const flying = new Set(inFlight ? Array.from(inFlight) : []);
  const { date: today, minutes } = core.dublinParts(now);

  let cnt = counters;
  if (!cnt) {
    cnt = { coach: 0, self: 0 };
    for (const r of list) {
      if (r && r.status === 'sent' && dateOf(r.sent_at) === today && r.recipient in cnt) cnt[r.recipient] += 1;
    }
  }
  const briefSentToday = list.some((r) => r && r.kind === 'brief' && (r.status === 'sent' || r.status === 'sending' || r.status === 'check') && (dateOf(r.sent_at) === today || dateOf(r.created_at) === today));

  const actions = [];
  const candidates = [];
  for (const r of list) {
    if (!r) continue;
    if (r.status === 'sending') {
      if (startup) actions.push({ type: 'markCheck', outbox_id: r.outbox_id });
      continue;
    }
    if (r.status === 'pending' && r.kind === 'brief' && dateOf(r.created_at) < today) {
      actions.push({ type: 'cancelStaleBrief', outbox_id: r.outbox_id });
      continue;
    }
    if (r.status !== 'approved') continue;
    if (r.kind === 'brief' && dateOf(r.created_at) < today) {
      actions.push({ type: 'cancelStaleBrief', outbox_id: r.outbox_id });
      continue;
    }
    if (String(r.approved_by == null ? '' : r.approved_by).trim() === '') actions.push({ type: 'fillApproval', outbox_id: r.outbox_id });
    if (flying.has(r.outbox_id)) continue;
    if (r.kind === 'brief' && (briefSentToday || minutes < BRIEF_OPEN_MINUTES)) continue;
    candidates.push(r);
  }

  const capped = new Map(); // recipient -> ids of the approved rows it holds
  const free = [];
  for (const r of candidates) {
    const cap = CAPS[r.recipient];
    if (cap !== undefined && (Number(cnt[r.recipient]) || 0) >= cap) capped.set(r.recipient, (capped.get(r.recipient) || []).concat(r.outbox_id));
    else free.push(r);
  }
  for (const [recipient, ids] of capped) actions.push({ type: 'capHit', recipient, outbox_ids: ids });

  let best = null;
  let bestStamp = '';
  for (const r of free) {
    const s = stamp(r.created_at);
    if (best === null || s < bestStamp) { best = r; bestStamp = s; }
  }
  if (best) actions.push({ type: 'send', outbox_id: best.outbox_id });
  return actions;
}

// False when the same text was sent less than 60 min ago. recentNotices: [{body|text, sent_at}].
function shouldNotice(text, recentNotices, now) {
  const { date, minutes } = core.dublinParts(now);
  const nowStamp = `${date} ${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  const toMs = (s) => Date.parse(`${s.replace(' ', 'T')}Z`);
  const nowWall = toMs(nowStamp + ':00');
  for (const n of recentNotices || []) {
    if (!n || (n.body !== undefined ? n.body : n.text) !== text) continue;
    const s = stamp(n.sent_at);
    if (!s) continue;
    if (nowWall - toMs(s) < NOTICE_DEDUPE_MS) return false;
  }
  return true;
}

module.exports = { plan, shouldNotice, CAPS };
