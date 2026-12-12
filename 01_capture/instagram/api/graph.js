'use strict';
// The only module that calls Meta (Phase 8). Read-only GETs on graph.facebook.com with the Instagram sign-in token
// (Unified login, system user). Every call goes through one queue at human pace (pace.js), is recorded in the usage
// log, and can trip the breaker for the rest of the Dublin day. Never prints, logs or stores the token or a
// paging.next URL (those carry the token): paging rebuilds the request from paging.cursors.after.
const fs = require('node:fs');
const path = require('node:path');
const P = require('./pace');

const BASE = 'https://graph.facebook.com/v27.0';
const HOUR = 3600000;
const NET_RETRY_MS = 60000;

class MetaStop extends Error {
  constructor(reason, detail) { super(`meta stopped: ${reason}${detail ? ` (${detail})` : ''}`); this.reason = reason; }
}

// A metric Meta does not support for this media type (400, code 100) on a call marked refusable: not a trip.
class MetaRefused extends Error {}

const scrub = (s) => String(s == null ? '' : s)
  .replace(/access_token=[^&\s"']*/g, 'access_token=<hidden>')
  .replace(/\bEAA[A-Za-z0-9]{8,}/g, '<hidden>');

// '/123/conversations' -> 'conversations'; '/me/...' -> 'me'; '/123' -> 'node'.
function kindOf(p) {
  const seg = String(p).split('?')[0].split('/').filter(Boolean);
  if (seg[0] === 'me') return 'me';
  return seg[1] || 'node';
}

function createGraph({ tokenFile, stateFile, usageFile, fetch = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), clock = Date.now, rand = Math.random, log = async () => {} }) {
  let chain = Promise.resolve();
  let first = true;
  let sincePause = 0;

  const load = () => P.rollDay(P.loadState(stateFile), clock());
  const save = (s) => P.saveState(stateFile, s);
  const token = () => fs.readFileSync(tokenFile, 'utf8').trim();
  const record = (kind, status, usage) => {
    fs.mkdirSync(path.dirname(usageFile), { recursive: true });
    fs.appendFileSync(usageFile, P.usageLine({ nowMs: clock(), kind, status, usage }) + '\n');
  };

  async function once(p, params, { bucket, gap, kind, refusable }) {
    let s = load();
    if (s.tokenFailAt != null && clock() - s.tokenFailAt < HOUR) throw new MetaStop('token');
    if (s.tripped) throw new MetaStop('tripped');
    if (!P.canCall(s, bucket, clock())) throw new MetaStop('ceiling');
    if (!first) {
      if (sincePause >= P.PAUSE_EVERY) { await sleep(P.pauseMs(rand)); sincePause = 0; }
      await sleep(P.gapMs(gap === 'page' ? 'page' : 'open', s.step, rand));
    }
    first = false;
    const q = new URLSearchParams({ ...params, access_token: token() });
    const url = `${BASE}${p}?${q}`;
    let res;
    // A hung connection counts as a network error after 60 s (2026-12-12); the body read shares the same deadline.
    try { res = await fetch(url, { signal: AbortSignal.timeout(60000) }); } catch (e1) {
      await sleep(NET_RETRY_MS);
      try { res = await fetch(url, { signal: AbortSignal.timeout(60000) }); } catch (e2) { throw new Error('meta network: ' + scrub(e2 && e2.message).slice(0, 200)); }
    }
    sincePause += 1;
    const text = await res.text();
    let body; let json = true;
    try { body = JSON.parse(text); } catch (_) { json = false; }
    const usage = P.parseUsage(res.headers);
    s = load();
    s.calls[bucket] = (s.calls[bucket] || 0) + 1;
    s.recent = [...(s.recent || []).filter((t) => clock() - t < 3600000), clock()];
    if (bucket === 'history') s.calls.msg += 1; // history pages are message calls too
    if (usage) for (const k of ['call', 'cpu', 'time']) s.peaks[k] = Math.max(s.peaks[k], usage[k]);
    if (usage) s.lastUsage = { pct: Math.max(usage.call, usage.cpu, usage.time), at: clock() };
    record(kind || kindOf(p), res.status, usage);
    const code = body && body.error && body.error.code;
    if (refusable && res.status === 400 && Number(code) === 100) { save(s); throw new MetaRefused(scrub(`meta refused: ${(body.error.message || '').slice(0, 120)}`)); }
    const verdict = P.shouldTrip({ status: res.status, json, code, usage });
    if (verdict === 'token') {
      s.tokenFailAt = clock(); save(s);
      await log('error', scrub(`meta token: ${res.status} code ${code}`));
      throw new MetaStop('token');
    }
    if (verdict === 'trip') {
      s.tripped = true; save(s);
      await log('error', scrub(`meta trip: ${res.status} ${code == null ? '' : 'code ' + code}${usage ? ` usage ${Math.max(usage.call, usage.cpu, usage.time)}%` : ''}`).trim());
      throw new MetaStop('tripped');
    }
    if (res.status >= 500) { save(s); throw new Error(`meta server error ${res.status}`); }
    if (s.tokenFailAt != null) { s.tokenFailAt = null; save(s); await log('ok', 'meta token ok again'); } else save(s);
    return body;
  }

  // One call at a time, process-wide: each call waits for the previous one (success or failure).
  function get(p, params = {}, opts = {}) {
    const run = chain.then(() => once(p, params, { bucket: opts.bucket || 'msg', gap: opts.gap || 'open', kind: opts.kind, refusable: !!opts.refusable }));
    chain = run.catch(() => {});
    return run;
  }

  async function* pages(p, params = {}, { bucket = 'msg', maxPages = Infinity, kind, firstGap = 'open' } = {}) {
    let after = null;
    for (let n = 0; n < maxPages; n++) {
      const body = await get(p, after ? { ...params, after } : params, { bucket, gap: n === 0 ? firstGap : 'page', kind });
      yield (body && body.data) || [];
      const next = body && body.paging && body.paging.next;
      after = body && body.paging && body.paging.cursors && body.paging.cursors.after;
      if (!next || !after) return;
    }
  }

  async function igId() {
    const s = load();
    if (s.igId) return s.igId;
    const body = await get('/me/assigned_instagram_accounts', { fields: 'id,username' }, { bucket: 'msg', gap: 'open', kind: 'me' });
    const id = body && body.data && body.data[0] && String(body.data[0].id);
    if (!id || !/^\d+$/.test(id)) throw new Error('meta: no Instagram account assigned to this token');
    const s2 = load(); s2.igId = id; save(s2);
    return id;
  }

  return { get, pages, igId, state: () => JSON.parse(JSON.stringify(load())), update: (fn) => save(fn(load())) };
}

module.exports = { createGraph, MetaStop, MetaRefused, scrub, BASE };
