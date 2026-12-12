'use strict';
// Edgar 2026-12-06: the Meta API reads what was already sent to people on New followers / Post Engagers; they are
// listed at once and drop off when a message from her shows up (02_match/prospects/build.js). The API cannot look a person up by username, so this lists all her DM conversations once (slowly,
// maxCalls per run, resuming from the cursor) and keeps the list current from the DM poll (remember). A candidate
// with no conversation is checked for free; one with a conversation has it read once into a capture, so ingest
// stores the whole chat and the Prospects builder sees every message she sent. State: {complete, after, convs
// {username: conversation id}, checked {username: ms}}.
const fs = require('node:fs');
const { renameSync } = require('../../../_shared/lib/rename.js');
const path = require('node:path');
const { MetaStop } = require('./graph');
const { MSG_FIELDS, writeCapture, otherHandle } = require('./poll');

const PAGES_PER_CHAT = 4; // 100 messages: the Welcome DM / Killshot are early in a chat
const DEPTH_UNTIL = Date.UTC(2024, 0, 1); // Edgar 2026-12-06: list her inbox back to January 2024 (an old Killshot counts)
const norm = (h) => String(h == null ? '' : h).trim().toLowerCase().replace(/^@/, '');
const empty = () => ({ complete: false, after: null, reached: null, convs: {}, checked: {} });

function load(file) {
  try { return { ...empty(), ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch (_) { return empty(); }
}
function save(file, st) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(st));
  renameSync(tmp, file);
}

// pairs: [[username, conversation id]] from the DM poll.
function remember(file, pairs) {
  if (!pairs || !pairs.length) return;
  const st = load(file);
  for (const [h, id] of pairs) if (norm(h)) st.convs[norm(h)] = String(id);
  save(file, st);
}

// candidates: usernames, or {username, at} with when they followed / liked / commented (ms). Edgar 2026-12-06: newest
// first, and while the listing runs a person counts as soon as every chat active since their `at` is listed (the
// list is newest-updated first): a Welcome DM or Killshot after they followed would be in that part.
async function checkOnce({ graph, stateFile, candidates, capturesDir, clock = Date.now, maxCalls = 10 }) {
  const st = load(stateFile);
  let calls = 0;
  const cands = (candidates || []).map((c) => (typeof c === 'string' ? { h: norm(c), at: -Infinity } : { h: norm(c && c.username), at: Number(c && c.at) }))
    .filter((c) => c.h).sort((x, y) => (y.at || -Infinity) - (x.at || -Infinity));
  const ready = (c) => st.complete || (Number.isFinite(c.at) && Number.isFinite(st.reached) && c.at >= st.reached);
  let igId;
  async function checkReady() {
    for (const c of cands) {
      if (st.checked[c.h] || !ready(c)) continue;
      const id = st.convs[c.h];
      if (id) {
        if (calls >= maxCalls) continue; // its chat waits for the next run; free checks go on
        const messages = [];
        let after = null;
        for (let page = 0; page < PAGES_PER_CHAT && calls < maxCalls + PAGES_PER_CHAT; page++) {
          const body = await graph.get(`/${id}/messages`, { fields: MSG_FIELDS, limit: 25, ...(after ? { after } : {}) },
            { bucket: 'history', gap: page === 0 ? 'open' : 'page', kind: 'messages' });
          calls += 1;
          messages.push(...((body && body.data) || []));
          after = body && body.paging && body.paging.next && body.paging.cursors && body.paging.cursors.after;
          if (!after) break;
        }
        writeCapture({ capturesDir, igId, conv: { id, participants: { data: [{ id: igId }, { id: 'x', username: c.h }] } }, messages, now: clock() });
      }
      st.checked[c.h] = clock();
      save(stateFile, st);
    }
  }
  try {
    igId = await graph.igId();
    await checkReady();
    if (Number.isFinite(st.reached) && st.reached <= DEPTH_UNTIL) st.complete = true;
    while (!st.complete && calls < maxCalls) {
      const body = await graph.get(`/${igId}/conversations`, { platform: 'instagram', fields: 'id,updated_time,participants', limit: 100, ...(st.after ? { after: st.after } : {}) },
        { bucket: 'msg', gap: 'page', kind: 'conversations' });
      calls += 1;
      const data = (body && body.data) || [];
      for (const c of data) {
        const h = otherHandle(c, igId);
        if (h && !st.convs[h]) {
          st.convs[h] = String(c.id);
          delete st.checked[h]; // cleared earlier as "no chat": this older chat must be read
        }
        const u = Date.parse(c.updated_time);
        if (Number.isFinite(u)) st.reached = Number.isFinite(st.reached) ? Math.min(st.reached, u) : u;
      }
      const after = body && body.paging && body.paging.next && body.paging.cursors && body.paging.cursors.after;
      if (after && data.length && !(st.reached <= DEPTH_UNTIL)) st.after = after; else { st.complete = true; st.after = null; }
      save(stateFile, st);
    }
    await checkReady();
    return { stopped: null, calls };
  } catch (e) {
    if (!(e instanceof MetaStop)) throw e;
    return { stopped: e.reason, calls };
  }
}

module.exports = { checkOnce, remember, load, PAGES_PER_CHAT, DEPTH_UNTIL };
