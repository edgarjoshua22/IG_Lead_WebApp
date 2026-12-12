'use strict';
// Phase 9: the followers and likers lists the Chrome reader reads (data/reader/engage.json), and which of them to
// read next. Pure functions on a plain state object, plus load/save and a small service wrapper (createEngage).
//   followers: Coach's followers list, newest first. The first read sets a baseline; its first reply (the newest ~12)
//              counts as new (Edgar 2026-12-06), its scrolls do not. Later, users above the first already-known one are
//              new followers. Known followers are kept, never shrunk.
//   likers:    one recent post's "Liked by" list (one reply holds it all: no scrolling), up to 200 per post.
const fs = require('node:fs');
const { renameSync } = require('../../../_shared/lib/rename.js');
const path = require('node:path');
const core = require('./core.js');

const FOLLOWERS_TARGET = 'coach_';
const MIN = 60000;
const DAY = 24 * 60 * MIN;
// Edgar 2026-12-09: a rise in her follower count (Meta API, every 10 min) makes the list due at once (followerCount);
// this routine pass is the backstop for a follow and an unfollow that cancel out (was 30 min).
const FOLLOWERS_EVERY_MS = 30 * MIN; // Edgar 2026-12-10 (was 2 h); a rise in her follower count (Meta API) makes it due at once
const LIKERS_EVERY_MS = 30 * MIN; // Edgar 2026-12-06 (was 6 h); followers come first, likers fill the paced share
const MAX_ESCROLLS = 5;
const MAX_LIKERS = 200;
const POST_DAYS = 14;
const LIKER_POSTS = 5; // Edgar 2026-12-09: the routine likers pass reads the 5 newest posts of the last 14 days
const NEW_DAYS = 7;
const VISIT_LIVE_MS = 10 * MIN; // a followers reply counts as the reader's visit only this long after its action
const VISIT_STALE_MS = 30 * MIN; // an open visit older than this is dropped (backstop)
const JAM_AFTER_MS = 30000; // an action with no capture by the next plan (>= 30 s later) missed
const USERNAME = /^[a-z0-9._]{1,30}$/;
// a profile picture: a signed Instagram CDN link, nothing else
const PIC_RX = /^https:\/\/[a-z0-9.-]+\.(cdninstagram\.com|fbcdn\.net)\//;
const SHORTCODE = /^[A-Za-z0-9_-]{5,40}$/;

const emptyState = () => ({ followers: { known: {}, baselineAt: null, lastVisitAt: null }, posts: {}, visit: null, skip: { date: '', targets: [] }, jams: {} });
const today = (now) => core.dublinParts(now).date;
// posted_at is 'yyyy-MM-dd HH:mm' Dublin; read as UTC (at most an hour out, fine for a 14-day window).
const postTime = (p) => Date.parse(String((p && p.posted_at) || '').replace(' ', 'T') + ':00Z');

function rollDay(st, now) {
  const d = today(now);
  if (st.skip.date !== d) { st.skip = { date: d, targets: [] }; st.jams = {}; }
}

// The reader did a followers / likers / escroll action (the service's action event).
function acted(st, kind, target, now) {
  // Any inbox action takes the tab off the list: the visit is over (an escroll would find no dialog).
  if (!['followers', 'likers', 'escroll'].includes(kind)) { st.visit = null; return st; }
  if (kind === 'escroll') {
    if (st.visit) Object.assign(st.visit, { scrolls: st.visit.scrolls + 1, awaiting: true, last: 'escroll', at: now });
    return st;
  }
  // The page's capture usually reaches the service before the extension's action event: it is not a miss (2026-12-09).
  if (st.force && st.force.target === target) { // the asked list is open
    st.force = null;
    if (st.forceRun && st.forceRun.target === target) Object.assign(st.forceRun, { state: 'reading', at: now });
  }
  const c = st.lastCapture;
  const early = !!(c && c.list === kind && (kind === 'followers' || c.shortcode === target) && now - c.at < JAM_AFTER_MS);
  st.visit = { kind, target, scrolls: 0, hitKnown: false, freshLast: false, baseline: kind === 'followers' && !st.followers.baselineAt, awaiting: !early, last: kind, at: now };
  return st;
}

function mergePeople(st, { list, shortcode, users }, now) {
  const v = st.visit;
  st.lastCapture = { list, shortcode: list === 'likers' ? shortcode : undefined, at: now };
  const r = st.forceRun;
  if (r && r.state === 'reading' && (list === 'followers' ? r.target === FOLLOWERS_TARGET : r.target === shortcode)) Object.assign(r, { state: 'done', at: now, n: (users || []).length });
  if (list === 'followers') {
    const f = st.followers;
    // Only a reply inside the reader's own fresh followers visit can mark anyone new; any other (a hand scroll, a
    // late reply) just records known followers.
    const live = !!(v && v.kind === 'followers' && now - v.at < VISIT_LIVE_MS);
    const baseline = live ? v.baseline : true;
    let hitKnown = !!(live && v.hitKnown);
    // The baseline visit's own first reply (no scroll yet) holds her newest followers: those count as new.
    const firstOfBaseline = live && v.baseline && v.last === 'followers';
    let added = 0;
    for (const x of users) {
      if (x.pic && f.known[x.username]) f.known[x.username].pic = x.pic; // the newest signed link wins
      // A Follows-pane row knows when they followed: new = Follow Back (she does not follow them); listsFor keeps 7 days.
      if (Number.isFinite(x.followed_at)) {
        f.known[x.username] = { first_seen: x.followed_at, full_name: x.full_name || '', new: x.follows !== true, ...(x.pic || (f.known[x.username] || {}).pic ? { pic: x.pic || f.known[x.username].pic } : {}) };
        added += 1;
        continue;
      }
      // follows: true = she already follows them back (Notifications "Following"): never new (Edgar 2026-12-06)
      if (f.known[x.username]) { if (x.follows === true) f.known[x.username].new = false; if (!baseline) hitKnown = true; continue; }
      f.known[x.username] = { first_seen: now, full_name: x.full_name || '', new: x.follows !== true && (firstOfBaseline || (!baseline && !hitKnown)), ...(x.pic ? { pic: x.pic } : {}) };
      added += 1;
    }
    f.baselineAt = f.baselineAt || now;
    f.lastVisitAt = now;
    f.retryAt = null;
    // Past the first known follower there is nobody new to find: the visit ends there.
    if (live) Object.assign(v, { hitKnown, awaiting: false, freshLast: added > 0 && !hitKnown });
    return st;
  }
  const p = st.posts[shortcode] || (st.posts[shortcode] = { likers: {}, lastVisitAt: null, full: false, postedAt: null });
  for (const x of users) {
    const known = p.likers[x.username];
    if (known) { if (typeof x.follows === 'boolean') known.follows = x.follows; if (x.pic) known.pic = x.pic; continue; }
    if (Object.keys(p.likers).length >= MAX_LIKERS) break;
    p.likers[x.username] = { first_seen: now, full_name: x.full_name || '', follows: x.follows === true, ...(x.pic ? { pic: x.pic } : {}) };
  }
  p.full = Object.keys(p.likers).length >= MAX_LIKERS;
  p.lastVisitAt = now;
  if (v && v.kind === 'likers' && v.target === shortcode) st.visit = null;
  return st;
}

// Called before each plan: an action whose capture never came. An escroll that brought nothing ends the visit (the
// end of the list); a followers/likers open that brought nothing is retried once, then skipped for the Dublin day.
function checkJam(st, now) {
  const v = st.visit;
  if (!v || !v.awaiting || now - v.at < JAM_AFTER_MS) return null;
  st.visit = null;
  if (v.last === 'escroll') return null;
  rollDay(st, now);
  if (st.forceRun && st.forceRun.state === 'reading' && st.forceRun.target === v.target) Object.assign(st.forceRun, { state: 'failed', at: now });
  const key = `${v.kind}:${v.target}`;
  st.jams[key] = (st.jams[key] || 0) + 1;
  if (st.jams[key] < 2) return null;
  // Edgar 2026-12-10: the followers list is never given up for the day; a failed open waits FOLLOWERS_EVERY_MS (one warn a day).
  if (v.kind === 'followers') st.followers.retryAt = now + FOLLOWERS_EVERY_MS;
  else st.skip.targets.push(v.target);
  return st.jams[key] === 2 ? `engage jam ${v.kind}` : null;
}

function nextEngage(st, recentPosts, now) {
  rollDay(st, now);
  if (st.visit && now - st.visit.at > VISIT_STALE_MS) st.visit = null;
  const v = st.visit;
  const skipped = (t) => st.skip.targets.includes(t);
  const f = st.followers;
  if (st.force && now - st.force.at > FORCE_TTL_MS) {
    if (st.forceRun && st.forceRun.state === 'asked') Object.assign(st.forceRun, { state: 'lapsed', at: now });
    st.force = null;
  }
  if (st.force && !(v && v.awaiting)) return { action: st.force.target === FOLLOWERS_TARGET ? 'followers' : 'likers', target: st.force.target, forced: true };
  if (!skipped(FOLLOWERS_TARGET) && (!f.baselineAt || now - (f.lastVisitAt || 0) >= FOLLOWERS_EVERY_MS) && !(now < (f.retryAt || 0))) return { action: 'followers', target: FOLLOWERS_TARGET };
  const recent = (recentPosts || [])
    .map((p) => ({ sc: String((p && p.shortcode) || ''), t: postTime(p) }))
    .filter((p) => SHORTCODE.test(p.sc) && Number.isFinite(p.t) && now - p.t <= POST_DAYS * DAY)
    .sort((a, b) => b.t - a.t);
  for (const p of recent) if (st.posts[p.sc]) st.posts[p.sc].postedAt = p.t;
  for (const [sc, p] of Object.entries(st.posts)) if (now - (p.postedAt || p.lastVisitAt || now) > 2 * POST_DAYS * DAY) delete st.posts[sc];
  for (const p of recent.slice(0, LIKER_POSTS)) {
    const s = st.posts[p.sc];
    if (skipped(p.sc) || (s && (s.full || (s.lastVisitAt && now - s.lastVisitAt < LIKERS_EVERY_MS)))) continue;
    return { action: 'likers', target: p.sc };
  }
  return null;
}

// Sync button (2026-12-06): make the followers list and recent posts' likers due now, unless read under 10 min ago.
const FORCE_MIN_GAP_MS = 10 * MIN;
function forceFollowers(st, now) {
  const f = st.followers;
  if (!f.lastVisitAt || now - f.lastVisitAt >= FORCE_MIN_GAP_MS) f.lastVisitAt = 0;
  for (const p of Object.values(st.posts)) if (p.lastVisitAt && now - p.lastVisitAt >= FORCE_MIN_GAP_MS) p.lastVisitAt = 0;
  return st;
}

// Health "Read now" (Edgar 2026-12-11): the followers list or one post's likers goes first at the next plan, even if
// read minutes ago or skipped after a jam today. Done once the reader opens it; lapses after FORCE_TTL_MS.
const FORCE_TTL_MS = 30 * MIN;
// forceRun: how the asked read went, for the dashboard (asked -> reading -> done | failed | lapsed); req = the
// dashboard's request stamp.
function forceRead(st, target, now, req = now) {
  if (target !== FOLLOWERS_TARGET && !SHORTCODE.test(String(target || ''))) return st;
  st.skip.targets = st.skip.targets.filter((t) => t !== target);
  if (target === FOLLOWERS_TARGET) st.followers.retryAt = null;
  st.force = { target, at: now };
  st.forceRun = { target, req, state: 'asked', at: now };
  return st;
}

// Her follower count from the Meta API (Edgar 2026-12-09). A rise makes the followers list due now. A rise inside
// FORCE_MIN_GAP_MS of the last read keeps the old count, so the next check (10 min on) asks again. -> true when forced.
function followerCount(st, n, now) {
  if (!Number.isFinite(n) || n < 0) return false;
  const f = st.followers;
  const last = f.count;
  if (!Number.isFinite(last) || n <= last) { f.count = n; return false; }
  if (f.lastVisitAt && now - f.lastVisitAt < FORCE_MIN_GAP_MS) return false;
  f.lastVisitAt = 0;
  f.retryAt = null; // a new follower is worth a try even after a failed open
  f.count = n;
  return true;
}

// Each recent post's like count from the Meta API (Edgar 2026-12-09, every 10 min). A rise makes that post's likers
// due now; a rise inside FORCE_MIN_GAP_MS of its last read keeps the old count, so the next check asks again.
// posts: recent-posts rows {shortcode, likes}. -> the shortcodes made due.
function likeCounts(st, posts, now) {
  const due = [];
  for (const p of posts || []) {
    const sc = String((p && p.shortcode) || '');
    const n = Number(p && p.likes);
    if (!SHORTCODE.test(sc) || p.likes == null || !Number.isFinite(n) || n < 0) continue;
    const s = st.posts[sc] || (st.posts[sc] = { likers: {}, lastVisitAt: null, full: false, postedAt: null });
    if (!Number.isFinite(s.likes) || n <= s.likes) { s.likes = n; continue; }
    if (s.lastVisitAt && now - s.lastVisitAt < FORCE_MIN_GAP_MS) continue;
    s.lastVisitAt = 0;
    s.likes = n;
    due.push(sc);
  }
  return due;
}

// What the Prospects builder reads.
function listsFor(st, now) {
  const known = (st && st.followers && st.followers.known) || {};
  const newFollowers = Object.entries(known)
    .filter(([, x]) => x.new && now - x.first_seen <= NEW_DAYS * DAY)
    .map(([username, x]) => ({ username, full_name: x.full_name || '', first_seen: x.first_seen, ...(x.pic ? { pic: x.pic } : {}) }))
    .sort((a, b) => b.first_seen - a.first_seen);
  const likers = [];
  for (const [shortcode, p] of Object.entries((st && st.posts) || {})) {
    if (now - (p.postedAt || p.lastVisitAt || 0) > POST_DAYS * DAY) continue;
    for (const [username, x] of Object.entries(p.likers || {})) likers.push({ username, full_name: x.full_name || '', shortcode, first_seen: x.first_seen, follows: x.follows === true, ...(x.pic ? { pic: x.pic } : {}) });
  }
  return { newFollowers, followerSet: new Set(Object.keys(known)), likers };
}

// POST /people body -> a clean copy, or null (400).
function validPeople(b) {
  if (!b || typeof b !== 'object' || !['followers', 'likers'].includes(b.list) || !['nav', 'scroll'].includes(b.source)) return null;
  if (b.list === 'likers' && !SHORTCODE.test(String(b.shortcode || ''))) return null;
  if (!Array.isArray(b.users) || b.users.length > 100) return null;
  const users = [];
  for (const x of b.users) {
    if (!x || typeof x.username !== 'string' || !USERNAME.test(x.username)) return null;
    const o = { username: x.username, full_name: typeof x.full_name === 'string' ? x.full_name.slice(0, 60) : '' };
    if (typeof x.follows === 'boolean') o.follows = x.follows;
    if (Number.isFinite(x.followed_at)) o.followed_at = x.followed_at;
    if (typeof x.pic === 'string' && x.pic.length <= 1000 && PIC_RX.test(x.pic)) o.pic = x.pic;
    users.push(o);
  }
  return { list: b.list, shortcode: b.list === 'likers' ? b.shortcode : undefined, source: b.source, users };
}

function load(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    const e = emptyState();
    return { ...e, ...s, followers: { ...e.followers, ...(s.followers || {}) }, skip: s.skip || e.skip, jams: s.jams || {} };
  } catch (_) { return emptyState(); }
}
function save(file, st) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(st));
  renameSync(tmp, file);
}

// The service's handle: next(now) for /plan, acted() for action events, people() for POST /people.
function createEngage({ file, postsFile, warn = () => {} }) {
  const recent = () => { try { return JSON.parse(fs.readFileSync(postsFile, 'utf8')).posts || []; } catch (_) { return []; } };
  const withState = (fn) => { const st = load(file); const r = fn(st); save(file, st); return r; };
  return {
    next: (now) => withState((st) => { const w = checkJam(st, now); if (w) warn(w); return nextEngage(st, recent(), now); }),
    acted: (kind, target, now) => withState((st) => acted(st, kind, target, now)),
    people: (body, now) => withState((st) => mergePeople(st, body, now)),
    forceFollowers: (now) => withState((st) => forceFollowers(st, now)),
    forceRead: (target, now, req) => withState((st) => forceRead(st, target, now, req)),
    forceStatus: () => load(file).forceRun || null,
    forcePending: (now) => { const f = load(file).force; return !!(f && now - f.at <= FORCE_TTL_MS); },
    followerCount: (n, now) => withState((st) => followerCount(st, n, now)),
    likeCounts: (posts, now) => withState((st) => likeCounts(st, posts, now)),
  };
}

module.exports = { emptyState, acted, mergePeople, checkJam, nextEngage, forceFollowers, forceRead, followerCount, likeCounts, listsFor, validPeople, load, save, createEngage,
  FOLLOWERS_TARGET, MAX_ESCROLLS, MAX_LIKERS };
