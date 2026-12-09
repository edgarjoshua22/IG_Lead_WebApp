'use strict';
// Turns the reader's capture files (data/captures/<date>/*.json) into the per-handle transcript store, with no
// Claude in the loop, flags message gaps for the work queue, and keeps each ticket's thread_url verified against the
// username the thread really belongs to (one tickets.commit per run). Logs and results never carry message text.
// Only one-to-one threads (capture user_count 1) are ingested; a group thread is skipped whole. A run holds
// data/reader/ingest.lock (shared with transcript-tool save); a second runner waits briefly, then skips.
// Usage: node 01_capture/instagram/ingest.js [--sheet test|live] [--offline]
const paths = require('../../_shared/lib/paths');
const { createStore } = require('./reader/store');
const { threadIdOf } = require('./reader/queue');
const { normalizeCapture, plan } = require('./capture-to-payload');
const transcripts = require('../../_tools/cli/transcript-tool');
const tickets = require('../../03_sheet/sheets/tickets');
const tabs = require('../../03_sheet/sheets/tabs');
const { normHandle, COL } = require('../../03_sheet/sheets/schema');
const { dublinStamp } = require('../../03_sheet/sheets/time');
const exclusions = require('../../03_sheet/sheets/exclusions');
const fs = require('node:fs');
const { CAP } = require('./capture-to-payload');

const URL_IDX = COL.thread_url - 1;
const VERIFIED_IDX = COL.link_verified_at - 1;
const FBID = /^\d{5,25}$/;
const linkUrl = (id) => `https://www.instagram.com/direct/t/${id}/`;
const cellStr = (v) => (v == null ? '' : String(v));
const codeOf = (e) => String((e && (e.code || e.name)) || 'error').slice(0, 40);
const iso = (ms) => new Date(ms).toISOString();
const LOCK_WAIT_MS = 2000;

// opts: {client|null, now (ms or Date), clock, store, transcriptsRoot, followingPath, lockWaitMs}. client null = offline:
// transcripts only. Never throws: a failure is logged to SystemLog (error, job reader, detail "ingest: ...") and
// returned as result.error. A run that finds the ingest lock held returns {locked: true} and does nothing.
async function run(opts = {}) {
  const store = opts.store || createStore();
  const client = opts.client || null;
  const root = opts.transcriptsRoot || paths.TRANSCRIPTS;
  const nowMs = opts.now instanceof Date ? opts.now.getTime() : Number.isFinite(opts.now) ? opts.now : (opts.clock || Date.now)();
  const today = dublinStamp(new Date(nowMs)).slice(0, 10);
  const res = { saved: 0, newUsernames: [], gaps: [], links: { set: 0, cleared: 0 }, captures: 0, skipped: 0, skipped_group: 0, verified: [] };
  let errorDetail = null;
  const fail = (detail) => { if (!errorDetail) errorDetail = detail; };
  const safeLog = async (job, status, detail) => {
    if (!client) return;
    try { await tabs.log(client, job, status, String(detail).slice(0, 200), { now: new Date(nowMs) }); } catch (e) {
      console.error('reader: SystemLog write failed: ' + String((e && e.message) || '').slice(0, 120));
    }
  };

  let release = null;
  try { release = await store.acquireIngestLock({ waitMs: opts.lockWaitMs == null ? LOCK_WAIT_MS : opts.lockWaitMs }); } catch (e) {
    res.error = `ingest: lock ${codeOf(e)}`;
    await safeLog('reader', 'error', res.error);
    return res;
  }
  if (!release) { res.locked = true; return res; } // another ingest or a transcript-tool save is writing: next run

  let ticketIndex = null; // the Tickets index, once the link step has read it
  const verifyHits = []; // [{threadId, username}] of ingested one-to-one captures
  try {
    try {
      const cands = []; // [{handle, threadId}] oldest capture first
      for (const item of store.listCaptures()) {
        try {
          res.captures += 1;
          let c;
          try { c = store.readCapture(item.file); } catch (_) {
            res.skipped += 1;
            store.markFailed(item.file);
            fail('ingest: capture unreadable');
            continue;
          }
          // A group thread (or a capture without user_count) proves nothing about one handle: no transcript, no link.
          if (!c || c.user_count !== 1) { res.skipped_group += 1; store.markDone(item.file); continue; }
          const handle = normHandle(c && c.username);
          const nc = handle ? normalizeCapture({ ...c, handle }) : null;
          if (!nc) { res.skipped += 1; store.markDone(item.file); continue; } // unreadable or no username: never guess

          const stored = transcripts.readMessages(handle, { root });
          const p = plan(nc, stored, { nowMs });
          // plan() already dropped what is stored (exact capture ms vs the second-precision store): no second filter.
          if (p.payload) res.saved += transcripts.save(handle, p.payload, { root, dedupe: false }).added;

          // A gap: a full capture (>= the cap) in which every message is new, for a handle that already has a transcript.
          // Counting new messages (which carry the +1000 ms dedupe slack against second-precision stored ts) keeps an
          // overlap at the stored newest from looking like a hole. The flag only means "read this thread sooner": the
          // next capture of the handle that is not itself a gap consumes it. The hole is kept in gaps.json.
          if (stored.length && p.capped && p.out.length >= CAP) {
            const g = { handle, from: iso(p.maxTs), to: iso(p.oldestTs) };
            res.gaps.push(g);
            store.setGap(handle);
            const rec = store.readList('gaps.json');
            rec.push({ ...g, at: iso(nowMs) });
            store.writeList('gaps.json', rec);
            await safeLog('reader', 'warn', `gap ${handle} ${nc.msgs.length}`);
          } else if (store.hasGap(handle)) {
            store.clearGap(handle);
          }
          store.markDone(item.file); // only after the transcript is safe
          if (FBID.test(String(c.thread_fbid))) {
            cands.push({ handle, threadId: String(c.thread_fbid) });
            verifyHits.push({ threadId: String(c.thread_fbid), username: handle });
          }
        } catch (e) {
          fail(`ingest: ${codeOf(e)}`); // the file stays for the next run
        }
      }

      if (client && cands.length) await linkStep(cands);
    } catch (e) {
      fail(`ingest: ${codeOf(e)}`);
    }
    try { consumeVerify(); } catch (e) { fail(`ingest: verify ${codeOf(e)}`); }
  } finally {
    release();
  }
  if (errorDetail) { res.error = errorDetail; await safeLog('reader', 'error', errorDetail); }
  return res;

  // I7: a verify item (link-audit) is done once its thread is ingested. proven = the capture's username is the item's
  // handle; mismatch = another ticket's username; no-ticket = a username with no ticket. Without the Tickets index
  // (offline, or the read failed) only proven items are consumed; the rest wait rather than being guessed.
  // A thread two usernames claimed in one run is ambiguous and is left alone.
  function consumeVerify() {
    const claims = new Map();
    for (const v of verifyHits) { if (!claims.has(v.threadId)) claims.set(v.threadId, new Set()); claims.get(v.threadId).add(v.username); }
    const log = [];
    for (const [threadId, users] of claims) {
      if (users.size !== 1) continue;
      const username = [...users][0];
      const pending = (store.readState().verify || []).filter((v) => v && String(v.threadId) === threadId);
      if (!pending.length) continue;
      const outcomeOf = (v) => (normHandle(v.handle) === username ? 'proven'
        : ticketIndex ? (ticketIndex.has(username) ? 'mismatch' : 'no-ticket') : null);
      if (pending.some((v) => outcomeOf(v) === null)) continue;
      for (const v of store.removeVerify(threadId)) {
        const o = { threadId, handle: normHandle(v.handle), seen_username: username, outcome: outcomeOf(v), at: iso(nowMs) };
        log.push(o);
        res.verified.push({ threadId, outcome: o.outcome });
      }
    }
    if (log.length) store.writeList('verify-log.json', store.readList('verify-log.json').concat(log));
  }

  async function linkStep(list) {
    // Newest capture wins per handle. Two usernames claiming one thread id is ambiguous: neither is linked.
    const byHandle = new Map();
    for (const c of list) byHandle.set(c.handle, c.threadId);
    const claim = new Map(); // threadId -> Set(handle)
    for (const c of list) { if (!claim.has(c.threadId)) claim.set(c.threadId, new Set()); claim.get(c.threadId).add(c.handle); }
    const collided = new Set();
    for (const [tid, hs] of claim) {
      if (hs.size > 1) { collided.add(tid); await safeLog('link', 'warn', `collision ${tid}`); }
    }
    const pairs = [...byHandle].filter(([, tid]) => !collided.has(tid));
    const mine = new Set(pairs.map(([h]) => h)); // a handle with its own capture this run is never cleared

    const st = await tickets.loadTickets(client);
    ticketIndex = st.index;
    const holders = new Map(); // threadId -> [{handle, url}] across every ticket row
    const dup = new Set(); // handles on more than one Tickets row: their links are never touched
    for (const [h, rows] of st.index) {
      if (rows.length > 1) dup.add(h);
      for (const rn of rows) {
        const url = cellStr(st.rows[rn - 2][URL_IDX]);
        const id = threadIdOf(url);
        if (id) { if (!holders.has(id)) holders.set(id, []); holders.get(id).push({ handle: h, url }); }
      }
    }
    const review = [];
    // I6: one warn and one Link Review entry per duplicated handle per Dublin day; transcripts are already saved.
    const dupSeen = new Set();
    const noteDuplicate = async (handle) => {
      if (dupSeen.has(handle)) return;
      dupSeen.add(handle);
      if (!store.onceOnDate('duplicate-ticket', handle, today)) return;
      await safeLog('link', 'warn', `duplicate ticket ${handle}: link step skipped`);
      review.push({ handle, old_thread_url: null, seen_username: null, at: iso(nowMs), reason: 'duplicate-ticket' });
    };
    // Usernames with no ticket (collided ones included), minus anything the Exclude tab or following list covers.
    const unknown = [...byHandle].filter(([h]) => !st.index.has(h));
    if (unknown.length) {
      const g = await client.get('Exclude!A2:B');
      let following = [];
      try { following = fs.readFileSync(opts.followingPath || paths.FOLLOWING, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')); } catch (_) { /* only trims a listing */ }
      const ex = exclusions.build({ tickets: [], excludeRows: (g.values || []).filter((r) => r && r.length), followingHandles: following });
      const listed = unknown.filter(([h]) => !ex.isExcluded(h).excluded);
      for (const [h] of listed) res.newUsernames.push(h);
      rememberNewUsernames(listed, holders);
    }
    const stamp = dublinStamp(new Date(nowMs)).slice(0, 16);
    const groups = [];
    // Clears of tickets holding threadId whose username is someone else (seen). thread_url and link_verified_at go together.
    const clearHolders = async (g, seen) => {
      for (const o of holders.get(g.threadId) || []) {
        if (o.handle === seen || mine.has(o.handle)) continue; // its own capture is the stronger evidence
        if (dup.has(o.handle)) { await noteDuplicate(o.handle); continue; }
        g.plan.push(...tickets.planUpdate(st, o.handle, { thread_url: null, link_verified_at: null }, { expect: { thread_url: o.url } }));
        g.cleared.push(o);
      }
    };
    for (const [handle, threadId] of pairs) {
      const rows = st.index.get(handle);
      try {
        const g = { handle, threadId, plan: [], set: 0, cleared: [] };
        if (!rows) {
          // I2: a username with no ticket, in a thread some ticket holds: that ticket's link is wrong (spec 12b.8).
          await clearHolders(g, handle);
          if (g.plan.length) groups.push(g);
          continue;
        }
        if (dup.has(handle)) { await noteDuplicate(handle); continue; }
        const row = st.rows[rows[0] - 2];
        const curUrl = cellStr(row[URL_IDX]);
        await clearHolders(g, handle);
        if (threadIdOf(curUrl) !== threadId) {
          g.plan.push(...tickets.planUpdate(st, handle, { thread_url: linkUrl(threadId), link_verified_at: stamp }, { expect: { thread_url: curUrl } }));
          g.set = 1;
        } else if (!cellStr(row[VERIFIED_IDX]).trim()) {
          g.plan.push(...tickets.planUpdate(st, handle, { link_verified_at: stamp }, { expect: { link_verified_at: '' } }));
          g.set = 1;
        }
        if (g.plan.length) groups.push(g);
      } catch (e) {
        fail(`ingest: link write ${codeOf(e)}`);
      }
    }

    // One commit for the run. A Conflict names the handle whose cell changed under us and nothing was written:
    // drop that handle's groups and try again with the rest.
    let active = groups;
    let landed = null;
    for (let attempt = 0; attempt < 3 && active.length; attempt++) {
      try {
        landed = await tickets.commit(client, active.flatMap((g) => g.plan));
        break;
      } catch (e) {
        fail(`ingest: link write ${codeOf(e)}`);
        const bad = e && !e.written && !e.unknownWrites ? e.handle : null;
        const next = bad ? active.filter((g) => g.handle !== bad && !g.cleared.some((o) => o.handle === bad)) : [];
        if (!next.length || next.length === active.length) { active = []; break; }
        active = next;
      }
    }
    if (landed) {
      try {
        const v = await tickets.verify(client, landed.written, { index: landed.index });
        if (!v.ok) fail('ingest: link write VerifyMismatch');
      } catch (e) {
        fail(`ingest: link write ${codeOf(e)}`);
      }
      for (const g of active) {
        res.links.set += g.set;
        res.links.cleared += g.cleared.length;
      }
      const cleared = active.flatMap((g) => g.cleared.map((o) => ({ ...o, seen: g.handle, id: g.threadId })));
      for (const o of cleared) {
        review.push({ handle: o.handle, old_thread_url: o.url, seen_username: o.seen, at: iso(nowMs), reason: 'username-mismatch' });
        await safeLog('link', 'warn', `cleared ${o.handle} ${o.id}, thread belongs to ${o.seen}`);
      }
    }
    if (review.length) store.writeList('link-review.json', store.readList('link-review.json').concat(review));
  }

  // held_by: the ticket handles holding that thread id when the username was first seen (null when none).
  function rememberNewUsernames(pairs, holders) {
    if (!pairs.length) return;
    const list = store.readList('new-usernames.json');
    let added = false;
    for (const [username, threadId] of pairs) {
      if (list.some((x) => x.username === username)) continue;
      const held = (holders.get(threadId) || []).map((o) => o.handle);
      list.push({ username, thread_fbid: threadId, first_seen: iso(nowMs), held_by: held.length ? held : null });
      added = true;
    }
    if (added) store.writeList('new-usernames.json', list);
  }
}

async function main(argv) {
  const arg = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  let client = null;
  if (!argv.includes('--offline')) {
    const which = arg('--sheet') || 'test';
    const { resolveSheetId } = require('../../03_sheet/sheets/probe');
    const { createClient } = require('../../03_sheet/sheets/client');
    const auth = require('../../03_sheet/sheets/auth');
    client = createClient({ sheetId: resolveSheetId(which), tokenProvider: (o) => auth.getToken({ keyPath: paths.SA_KEY, ...o }) });
  }
  const r = await run({ client, now: Date.now() });
  if (r.locked) { console.log('ingest: another ingest (or a transcript-tool save) holds data/reader/ingest.lock; skipped, nothing read'); return; }
  console.log(`ingest: captures=${r.captures} saved=${r.saved} skipped=${r.skipped} skipped_group=${r.skipped_group} gaps=${r.gaps.length} links set=${r.links.set} cleared=${r.links.cleared} new usernames=${r.newUsernames.length} verified=${r.verified.length}${r.error ? ' ERROR ' + r.error : ''}`);
  if (r.error) process.exitCode = 1;
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((e) => { console.error(String((e && e.message) || e).slice(0, 200)); process.exit(1); });
}

module.exports = { run };
