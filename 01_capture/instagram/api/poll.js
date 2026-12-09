'use strict';
// One API poll (Phase 8): list the conversations that changed since the last poll, open at most STEPS[step].perPoll of
// them (newest first, the rest wait in state.pending), read each one's new messages and write one capture file per
// conversation in the reader's format. Every call goes through graph.js (human pace, ceilings, breaker).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const P = require('./pace');
const { MetaStop } = require('./graph');
const { toCapture } = require('./to-capture');
const { dublinParts } = require('../reader/core.js');

const MSG_FIELDS = 'id,created_time,from,to,message,attachments,story,shares,is_unsupported';
const FIRST_LOOKBACK_MS = 24 * 3600000;
const SLACK_MS = 1000; // stored transcript times are second-precision

// Start of the Dublin day that holds nowMs, as UTC ms.
function dublinMidnight(nowMs) {
  const { minutes } = dublinParts(nowMs);
  return Math.floor(nowMs / 60000) * 60000 - minutes * 60000;
}

const otherHandle = (c, igId) => {
  const o = ((c.participants && c.participants.data) || []).find((p) => p && String(p.id) !== String(igId) && p.username);
  return o ? String(o.username).toLowerCase() : null;
};

// One capture file per conversation read, in the reader's format; null when it holds no usable message.
function writeCapture({ capturesDir, igId, conv, messages, now }) {
  const cap = toCapture({ igId, conversation: { id: conv.id, participants: conv.participants }, messages });
  if (!cap || !cap.msgs.length) return null;
  const dir = path.join(capturesDir, dublinParts(now).date);
  fs.mkdirSync(dir, { recursive: true });
  const name = `${now}-api-${crypto.createHash('sha1').update(String(conv.id)).digest('hex').slice(0, 12)}.json`;
  fs.writeFileSync(path.join(dir, name), JSON.stringify(cap));
  return cap;
}

// opts: {graph, capturesDir, readNewestTs(handle) -> UTC ms (0 = nothing stored), clock, maxOpen (lower cap, live check only)}
async function pollOnce({ graph, capturesDir, readNewestTs, clock = Date.now, maxOpen = Infinity }) {
  const res = { conversations: 0, written: 0, deferred: 0, historyPages: 0, stopped: null, handles: [] };
  let igId;
  try { igId = await graph.igId(); } catch (e) { if (e instanceof MetaStop) { res.stopped = e.reason; return res; } throw e; }
  const st0 = graph.state();
  const perPoll = Math.min(P.stepOf(st0.step).perPoll, maxOpen);
  const highWater = Number.isFinite(st0.highWater) ? st0.highWater : clock() - FIRST_LOOKBACK_MS;

  // 1. Changed conversations, newest first, until one is at or before the high-water mark.
  const changed = new Map((st0.pending || []).map((p) => [p.id, p]));
  let newest = highWater;
  try {
    let after = null;
    for (let page = 0; ; page++) {
      const body = await graph.get(`/${igId}/conversations`, { platform: 'instagram', fields: 'id,updated_time,participants', limit: 50, ...(after ? { after } : {}) },
        { bucket: 'msg', gap: page === 0 ? 'open' : 'page', kind: 'conversations' });
      const data = (body && body.data) || [];
      let reached = false;
      for (const c of data) {
        const u = Date.parse(c.updated_time);
        if (!Number.isFinite(u) || u <= highWater) { reached = true; break; }
        newest = Math.max(newest, u);
        changed.set(c.id, { id: c.id, updated: u, participants: c.participants });
      }
      after = body && body.paging && body.paging.next && body.paging.cursors && body.paging.cursors.after;
      if (reached || !after || !data.length) break;
    }
  } catch (e) {
    if (!(e instanceof MetaStop)) throw e;
    res.stopped = e.reason;
  }
  const queue = [...changed.values()].sort((a, b) => b.updated - a.updated);
  res.seen = queue.map((c) => [otherHandle(c, igId), c.id]).filter(([h]) => h);
  graph.update((s) => ({ ...s, highWater: Math.max(Number.isFinite(s.highWater) ? s.highWater : 0, newest), pending: queue }));
  if (res.stopped) { res.deferred = queue.length; return res; }

  // 2. Open up to perPoll of them, newest first.
  const today0 = dublinMidnight(clock());
  const done = new Set();
  for (const c of queue.slice(0, perPoll)) {
    const handle = otherHandle(c, igId);
    const stored = handle ? Number(readNewestTs(handle)) || 0 : 0;
    const messages = [];
    let stop = null;
    try {
      let after = null;
      let history = 0;
      for (let page = 0; ; page++) {
        const isHistory = page > 0 && messages.length && Date.parse(messages[messages.length - 1].created_time) < today0;
        if (isHistory && (history >= P.HISTORY_PER_THREAD || !P.canCall(graph.state(), 'history'))) break;
        const body = await graph.get(`/${c.id}/messages`, { fields: MSG_FIELDS, limit: 25, ...(after ? { after } : {}) },
          { bucket: isHistory ? 'history' : 'msg', gap: page === 0 ? 'open' : 'page', kind: 'messages' });
        if (isHistory) { history += 1; res.historyPages += 1; }
        const data = (body && body.data) || [];
        messages.push(...data);
        const oldest = data.length ? Date.parse(data[data.length - 1].created_time) : -Infinity;
        after = body && body.paging && body.paging.next && body.paging.cursors && body.paging.cursors.after;
        if (!after || !data.length || oldest <= stored + SLACK_MS) break;
      }
    } catch (e) {
      if (!(e instanceof MetaStop)) throw e;
      stop = e.reason;
    }
    if (messages.length) {
      const cap = writeCapture({ capturesDir, igId, conv: c, messages, now: clock() });
      if (cap) {
        res.written += 1;
        res.handles.push(cap.username);
      }
      done.add(c.id);
      res.conversations += 1;
    }
    if (stop) { res.stopped = stop; break; }
    if (!messages.length) { done.add(c.id); res.conversations += 1; }
  }
  const left = queue.filter((c) => !done.has(c.id));
  graph.update((s) => ({ ...s, pending: left }));
  res.deferred = left.length;
  return res;
}

module.exports = { pollOnce, dublinMidnight, MSG_FIELDS, writeCapture, otherHandle };
