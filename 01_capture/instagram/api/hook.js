'use strict';
// Meta webhook bridge, PC side (Edgar 2026-12-09). The dashboard Worker receives Meta's message webhooks and keeps the
// events (app-scoped id, message id, echo flag, time; never text) in a Durable Object. Every few seconds this reads the
// new ones; for each message Coach sent it resolves the person's app-scoped id to a username with one paced Meta call
// (the same graph queue and breaker as every other call) and posts the name back, so the dashboard takes that person
// off New followers / Post Engagers at once. Any new event also asks the DM poll to run now (onEvents).
const fs = require('node:fs');
const { renameSync } = require('../../../_shared/lib/rename.js');
const path = require('node:path');
const { MetaRefused } = require('./graph.js');

// A first message opens a new chat, which Meta may list a few seconds after the webhook: an empty lookup is tried again.
const RETRIES = 3;
const RETRY_MS = 10 * 1000;

const load = (file) => {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { after: Number(s.after) || 0, names: s.names || {}, retry: s.retry || {} };
  } catch (_) { return { after: 0, names: {}, retry: {} }; }
};
const save = (file, s) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(s));
  renameSync(file + '.tmp', file);
};

// The username of an app-scoped id from her conversation with that person: '' when Meta lists none yet, null when Meta
// refuses the lookup (never asked again; a refusal never trips the breaker).
async function usernameOf({ graph, igId, igsid }) {
  let body;
  try {
    body = await graph.get(`/${igId}/conversations`, { platform: 'instagram', user_id: igsid, fields: 'participants' },
      { bucket: 'msg', gap: 'open', kind: 'conversations', refusable: true });
  } catch (e) {
    if (e instanceof MetaRefused) return null;
    throw e;
  }
  for (const c of (body && body.data) || []) {
    for (const p of (c.participants && c.participants.data) || []) {
      if (String(p.id) === String(igsid) && p.username) return String(p.username).trim().toLowerCase();
    }
  }
  return '';
}

function createHookBridge({ url, token, graph, stateFile, fetch = globalThis.fetch, onEvents = () => {}, clock = Date.now }) {
  const call = async (p, init = {}) => {
    const res = await fetch(url + p, { ...init, signal: AbortSignal.timeout(20000), headers: { 'x-hook-token': token, 'content-type': 'application/json' } });
    if (!res.ok) throw new Error(`hook ${p.split('?')[0]} ${res.status}`);
    return res.json();
  };
  let busy = false;
  async function step() {
    if (busy) return { skipped: true };
    busy = true;
    try {
      const s = load(stateFile);
      const body = await call(`/hook/pc?after=${s.after}`);
      // The hub was reset (a new object): start over from its first event.
      if (body && Number.isFinite(body.seq) && body.seq < s.after) { s.after = 0; save(stateFile, s); return { events: 0, resolved: 0, reset: true }; }
      const events = (body && body.events) || [];
      // Events the Worker re-numbered because we resolved them come back with a username: nothing to do for those.
      const fresh = events.filter((e) => !e.username);
      const now = clock();
      for (const e of fresh) if (e.echo && s.names[e.igsid] === undefined && !s.retry[e.igsid]) s.retry[e.igsid] = { n: 0, at: now };
      const want = [...new Set(fresh.filter((e) => e.echo && s.names[e.igsid]).map((e) => String(e.igsid)))];
      let igId = null;
      for (const [igsid, r] of Object.entries(s.retry)) {
        if (r.at > now) continue;
        igId = igId || await graph.igId();
        const name = await usernameOf({ graph, igId, igsid });
        if (name === '' && r.n + 1 < RETRIES) s.retry[igsid] = { n: r.n + 1, at: now + RETRY_MS };
        else { delete s.retry[igsid]; s.names[igsid] = name || ''; if (name) want.push(igsid); }
        save(stateFile, s); // a Meta call is never repeated past its tries, even if a post below fails
      }
      let resolved = 0;
      for (const igsid of new Set(want)) {
        await call('/hook/pc/resolve', { method: 'POST', body: JSON.stringify({ igsid, username: s.names[igsid] }) });
        resolved++;
      }
      if (events.length) s.after = Math.max(s.after, ...events.map((e) => Number(e.seq) || 0));
      save(stateFile, s);
      if (fresh.length) onEvents(fresh);
      return { events: fresh.length, resolved };
    } finally {
      busy = false;
    }
  }
  return { step };
}

module.exports = { createHookBridge, usernameOf };
