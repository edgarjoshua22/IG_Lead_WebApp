'use strict';
// Publishes what only the PC knows to the Sheet, for the dashboard (Phase 6 design §4):
//   LeadState  who wrote last and when, per ticket, from the transcript store; the last 3 messages (200 chars each)
//              only for leads that could be on the Today lists (not excluded, not gender unclear, newest message
//              within 30 Dublin days);
//   Following  Coach's following list (data/exclusions/following_handles.txt), which the exclusion filter needs;
//   TodayList  the brief's three lists, computed here with the same code (today-lists.js), so the dashboard Worker
//              reads one small tab instead of all Tickets (its free plan allows ~10 ms CPU a request).
//   MatchReview the partial matches still waiting for a decision (6b step 2b; see templates/review-actions.js).
// The tabs are caches rebuilt whole with tabs.replaceAll (one all-or-nothing batchUpdate), and only when their
// content changed (hashes kept in a local state file). Config lead_state_synced_at is stamped on every good run.
// Never empties Following: an unreadable or empty list leaves the tab as it is (the dashboard then fails closed on
// a missing tab, never on a silently emptied one).
const fs = require('node:fs');
const { renameSync } = require('../../_shared/lib/rename.js');
const path = require('node:path');
const crypto = require('node:crypto');
const S = require('./schema');
const tabs = require('./tabs');
const exclusions = require('./exclusions');
const { dublinStamp, dublinDate } = require('./time');
const { MAX_AGE_DAYS, todayLists, latestActions } = require('../../04_whatsapp/whatsapp/today-lists');
const { postStats } = require('../../02_match/templates/post-stats');
const review = require('../../02_match/templates/review-actions');
const { cellStamp } = require('../../02_match/templates/sheet-io');
const paths = require('../../_shared/lib/paths');
const { buildProspects } = require('../../02_match/prospects/build');
const { dublinToUtc } = require('../../04_whatsapp/whatsapp/shift');

const EXCERPT_MSGS = 3;
const EXCERPT_CHARS = 200;
const txt = (v) => (v == null ? '' : String(v).trim());
const hash = (x) => crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');

function dayNumber(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
}

// Pure. tickets: {header, rows}. readMessages(handle) -> [{sender, text, ts, display_name}].
// isExcluded(handle) -> {excluded}. -> LeadState objects, one per ticket handle with at least one dated message.
// lastMsgs (optional, filled in): {handle: {sender, ts, display_name}}, the input today-lists.js takes.
function buildLeadState({ tickets, readMessages, isExcluded, now, lastMsgs = {} }) {
  const hi = tickets.header.indexOf('handle');
  const gi = tickets.header.indexOf('gender');
  const todayN = dayNumber(dublinDate(new Date(now)));
  const out = [];
  const seen = new Set();
  for (const r of tickets.rows) {
    const handle = S.normHandle(r[hi]);
    if (!handle || seen.has(handle)) continue;
    seen.add(handle);
    const msgs = (readMessages(handle) || [])
      .map((m) => ({ ...m, t: Date.parse(m.ts) }))
      .filter((m) => Number.isFinite(m.t))
      .sort((a, b) => a.t - b.t);
    if (!msgs.length) continue;
    const last = msgs[msgs.length - 1];
    let lastIn = null;
    let lastOut = null;
    let name = '';
    for (const m of msgs) {
      if (m.sender === 'Coach') lastOut = m; else lastIn = m;
      name = txt(m.display_name) || name;
    }
    lastMsgs[handle] = { sender: last.sender, ts: last.t, display_name: name };
    const fresh = todayN - dayNumber(dublinDate(new Date(last.t))) <= MAX_AGE_DAYS;
    const shown = fresh && !isExcluded(handle).excluded && !/^\s*unclear\s*$/i.test(txt(gi >= 0 ? r[gi] : ''));
    const excerpt = shown
      ? msgs.slice(-EXCERPT_MSGS).reverse().map((m) => ({ from: m.sender === 'Coach' ? 'us' : 'them', at: dublinStamp(new Date(m.t)), text: txt(m.text).slice(0, EXCERPT_CHARS) }))
      : [];
    out.push({
      handle,
      last_sender: last.sender === 'Coach' ? 'us' : 'them',
      last_msg_at: dublinStamp(new Date(last.t)),
      last_in_at: lastIn ? dublinStamp(new Date(lastIn.t)) : '',
      last_out_at: lastOut ? dublinStamp(new Date(lastOut.t)) : '',
      display_name: name,
      excerpt_json: excerpt.length ? JSON.stringify(excerpt) : '',
    });
  }
  return out;
}

// Pure. The Today lists exactly as the brief computes them (today-lists.js), one row per item in order, with the
// lead's display name and message excerpt so the dashboard needs no other read for Today or the lead page header.
// Phase 6b: `actions` (latestActions of the Actions tab) hides leads Coach marked Done / No, as in the brief, and a
// fourth section `outcomes` carries the calls whose time has passed with no outcome ("What happened?").
function buildTodayList({ tickets, lastMsgs, isExcluded, now, leadRows, actions }) {
  const lists = todayLists({ tickets, lastMsgs, isExcluded, now: new Date(now), actions });
  const byHandle = new Map((leadRows || []).map((r) => [r.handle, r]));
  const row = (section, i) => {
    const l = byHandle.get(i.handle) || {};
    return { section, handle: i.handle, first: i.first || '', days: Number.isFinite(i.days) ? i.days : '', when: i.when || '', time: i.time || '', text: i.text, display_name: l.display_name || '', excerpt_json: l.excerpt_json || '' };
  };
  return [...lists.needs.map((i) => row('needs', i)), ...lists.followUps.map((i) => row('followUps', i)), ...lists.calls.map((i) => row('calls', i)), ...lists.outcomes.map((i) => row('outcomes', i))];
}

function readFollowingFile(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return { handles: raw.split('\n').map((l) => S.normHandle(l)).filter((l) => l && !l.startsWith('#')), mtime: fs.statSync(file).mtimeMs };
  } catch (_) { return null; }
}

// The Actions tab as latestActions(...). A failed read hides nobody (showing a lead she already handled is the safe
// side) and is logged; the rest of the sync goes on.
async function readActions(client, loadActions, log = () => {}, onRows = () => {}) {
  try {
    const tab = loadActions ? await loadActions() : await tabs.readTab(client, 'Actions');
    onRows(Array.isArray(tab && tab.rows) ? tab.rows.length : 0, tab);
    return latestActions(tab);
  } catch (e) {
    log(`lead-state: Actions not read (${String((e && e.message) || e).slice(0, 120)}); Done / No taps are not applied this run`);
    return undefined;
  }
}

function readState(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return {}; } }
function writeState(file, st) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(st));
  renameSync(file + '.tmp', file);
}

// deps: {client, readMessages(handle), followingPath, stateFile, loadTickets(), now, log(line)}.
// -> {leadRows, leadWritten, followingWritten, followingSkipped}
async function syncLeadState({ client, readMessages: readRaw, followingPath, stateFile, loadTickets, loadActions, loadPostInputs, engagementPath, reviewPath, recentPostsPath = paths.RECENT_POSTS, engagePath = paths.ENGAGE_STATE, now = Date.now(), log = () => {} }) {
  const st = readState(stateFile);
  // Each transcript is read once per sync (LeadState and PostStats both need it).
  const memo = new Map();
  const cached = (h) => { if (!memo.has(h)) memo.set(h, readRaw(h)); return memo.get(h); };
  const readMessages = cached;
  const tickets = await loadTickets();
  let actionRows = null;
  let actionsTab = null;
  const actions = await readActions(client, loadActions, log, (n, tab) => { actionRows = n; actionsTab = tab; });
  const ex = await tabs.readTab(client, 'Exclude');
  const following = readFollowingFile(followingPath);
  const col = (r, name) => r[tickets.header.indexOf(name)];
  const tk = tickets.rows.map((r) => ({ handle: col(r, 'handle'), stage: col(r, 'stage'), dnc: col(r, 'dnc'), she_follows_now: col(r, 'she_follows_now'), gender: col(r, 'gender') }));
  // An unreadable or empty following list (Coach follows people: empty means a broken file) makes isExcluded exclude
  // everyone, so no excerpt is published until it reads again.
  const usable = following && following.handles.length ? following.handles : null;
  const { isExcluded } = exclusions.build({ tickets: tk, excludeRows: ex.rows, followingHandles: usable });

  let followingWritten = false;
  let followingSkipped = '';
  if (!following) followingSkipped = 'unreadable';
  else if (!following.handles.length) followingSkipped = 'empty';
  else {
    const list = Array.from(new Set(following.handles)).sort();
    const h = hash(list);
    if (h !== st.followingHash) {
      const at = dublinStamp(new Date(following.mtime));
      await tabs.replaceAll(client, 'Following', list.map((handle) => ({ handle, refreshed_at: at })));
      st.followingHash = h;
      followingWritten = true;
    }
  }
  if (followingSkipped) log(`lead-state: Following not written (${followingSkipped} list); the tab keeps its last good copy`);

  const lastMsgs = {};
  const rows = buildLeadState({ tickets, readMessages, isExcluded, now, lastMsgs });
  const h = hash(rows);
  let leadWritten = false;
  if (h !== st.leadHash) {
    await tabs.replaceAll(client, 'LeadState', rows);
    st.leadHash = h;
    leadWritten = true;
  }
  // TodayList only from a usable following list: otherwise the last good copy stays, the sync time is not stamped,
  // and the dashboard shows its "may be out of date" banner after 30 min.
  let todayWritten = false;
  let todayRows = 0;
  if (usable) {
    const today = buildTodayList({ tickets, lastMsgs, isExcluded, now, leadRows: rows, actions });
    todayRows = today.length;
    const th = hash(today);
    if (th !== st.todayHash) {
      await tabs.replaceAll(client, 'TodayList', today);
      st.todayHash = th;
      todayWritten = true;
    }
  }
  // PostStats: per-template outbounds, replies, response rate, calls booked and the scanned engagement (Templates
  // page). Not person lists, so it does not depend on the following list. A failure is logged and never stops the sync.
  let postStatsRows = 0;
  let postStatsWritten = false;
  let io = null;
  let ioErr = null;
  try { io = loadPostInputs ? await loadPostInputs() : await defaultPostInputs(client); } catch (e) { ioErr = e; }
  // MatchReview (6b step 2b): the partial matches still waiting for Edgar's decision, with the matched messages from
  // data/matching/review.json and the newest dashboard tap. Written empty too, so decided items leave the page. A
  // failure (no tab yet, Sends unread) is logged and never stops the sync; the log line carries no message text.
  let matchRows = 0;
  let matchWritten = false;
  try {
    if (!io) throw new Error('Sends not read');
    const rows = review.matchReviewRows({ sends: io.sends, store: readReviewStore(reviewPath), decisions: actionsTab ? review.latestDecisions(actionsTab, cellStamp) : new Map() });
    matchRows = rows.length;
    const mh = hash(rows);
    if (mh !== st.matchReviewHash) {
      await tabs.replaceAll(client, 'MatchReview', rows);
      st.matchReviewHash = mh;
      matchWritten = true;
    }
  } catch (e) {
    log(`lead-state: MatchReview not written (${String((e && e.message) || e).slice(0, 120)})`);
  }
  // Prospects (Phase 9): New followers and Post Engagers. Like TodayList, only from a usable following list, and only
  // with Sends read (no Sends = cannot tell who already had a Killshot). A failure is logged and never stops the sync.
  let prospectRows = 0;
  let prospectsWritten = false;
  let postLeads = null;
  try {
    if (usable && io) {
      let posts = [];
      try { posts = JSON.parse(fs.readFileSync(recentPostsPath, 'utf8')).posts || []; } catch (e) { if (e.code !== 'ENOENT') log('lead-state: recent posts unreadable; Prospects without commenters or likers'); posts = []; }
      const lastOutAt = (h) => {
        let t = null;
        for (const m of cached(h) || []) { if (m && m.sender === 'Coach') { const x = Date.parse(m.ts); if (Number.isFinite(x) && (t == null || x > t)) t = x; } }
        return t;
      };
      const lists = readEngageLists(engagePath, now, log);
      // Dashboard swipes "Welcome already sent" (Actions 'welcomed'), from the full Actions tab read at the start.
      const welcomed = new Map();
      for (const [h, a] of actionsTab ? latestActions(actionsTab, ['welcomed']) : []) {
        const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2})/.exec(a.stamp);
        if (m) welcomed.set(h, dublinToUtc(m[1], +m[2] * 60 + +m[3]));
      }
      const pr = buildProspects({ posts, ...lists, sends: io.sends, welcomed, lastOutAt, isExcluded, now });
      // Leads generated per post: everyone ever listed as a Post Engager for it, kept in the state file.
      // shortcut: the ledger is never pruned (a few hundred handles a month); trim old posts if the state file grows.
      postLeads = pr.byPost || {};
      st.postLeads = st.postLeads || {};
      for (const [sc, hs] of Object.entries(postLeads)) st.postLeads[sc] = [...new Set([...(st.postLeads[sc] || []), ...hs])];
      prospectRows = pr.filter((x) => x.section !== 'sent').length; // 'sent' rows feed the card, not the lists
      const prh = hash(pr);
      if (prh !== st.prospectsHash) {
        try { await tabs.replaceAll(client, 'Prospects', pr); } catch (e) {
          // Until provision adds the later shortcode / posts / pic columns, write the rows without the missing ones.
          const cols = e.columns;
          if (!(cols && cols.every((c) => ['shortcode', 'posts', 'pic'].includes(c)))) throw e;
          await tabs.replaceAll(client, 'Prospects', pr.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !cols.includes(k)))));
        }
        st.prospectsHash = prh;
        prospectsWritten = true;
      }
    }
  } catch (e) {
    log(`lead-state: Prospects not written (${String((e && e.message) || e).slice(0, 120)})`);
  }
  // PostStats (written after Prospects, Edgar 2026-12-11: its engaged / qualified are now each post's Leads generated
  // and Available leads, from this sync's Post Engagers).
  try {
    if (!io) throw ioErr || new Error('Sends not read');
    const engagement = postLeads ? leadsEngagement(io.templates, io.posts || [], st.postLeads || {}, postLeads) : readEngagement(engagementPath);
    const ps = postStats({ templates: io.templates, sends: io.sends, tickets, readMessages: cached, engagement, posts: io.posts || [] });
    postStatsRows = ps.length;
    const ph = hash(ps);
    if (ph !== st.postStatsHash) {
      await tabs.replaceAll(client, 'PostStats', ps);
      st.postStatsHash = ph;
      postStatsWritten = true;
    }
  } catch (e) {
    log(`lead-state: PostStats not written (${String((e && e.message) || e).slice(0, 120)})`);
  }
  writeState(stateFile, st);
  if (usable) {
    // How many Actions rows this TodayList already reflects: the dashboard reads only the rows after it (minus an
    // overlap) to hide a lead Coach taps before the next sync. Stamped before the sync time, so a Worker that sees the
    // new sync time also sees the matching row count. A missing key (not provisioned yet) only costs that speed-up.
    if (actionRows !== null) {
      try { await tabs.setConfig(client, 'actions_seen_rows', actionRows); } catch (e) { log(`lead-state: actions_seen_rows not set (${String((e && e.message) || e).slice(0, 120)})`); }
    }
    await tabs.setConfig(client, 'lead_state_synced_at', dublinStamp(new Date(now)));
  }
  return { leadRows: rows.length, leadWritten, followingWritten, followingSkipped, todayRows, todayWritten, postStatsRows, postStatsWritten, matchRows, matchWritten, prospectRows, prospectsWritten };
}

// Followers and likers the Chrome reader collected (data/reader/engage.json, Task 7 of Phase 9). Absent = none yet.
function readEngageLists(file, now, log) {
  const empty = { newFollowers: [], followerSet: new Set(), likers: [] };
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (_) { return empty; }
  try { return require('../../01_capture/instagram/reader/engage.js').listsFor(JSON.parse(raw), now); } catch (e) { log('lead-state: engage state unreadable; Prospects without followers or likers'); return empty; }
}

async function defaultPostInputs(client) {
  const io = require('../../02_match/templates/sheet-io.js');
  // Posts (Phase 8 numbers) is optional: an unreadable tab only leaves the numbers blank.
  let posts = [];
  try { const { header, rows } = await tabs.readTab(client, 'Posts'); posts = rows.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]]))); } catch (_) { posts = []; }
  return { templates: await io.loadTemplates(client), sends: await io.loadSends(client), posts };
}

// data/matching/review.json (match.js keeps it: send_id -> {text, perMsg, ...}); {} when absent or unreadable.
function readReviewStore(file) {
  try { return JSON.parse(fs.readFileSync(file || path.join(paths.MATCHING, 'review.json'), 'utf8')) || {}; } catch (_) { return {}; }
}

// The post-engagement scan's per-template numbers ({template_id: {engaged, qualified, scanned_at}}); {} when absent.
// Edgar 2026-12-11: per Killshot, its post's Leads generated (engaged: everyone ever listed as a Post Engager for the
// post) and Available leads (qualified: listed now; a Killshot sent or a swipe takes them off). Keyed by template_id,
// the shape readEngagement gives postStats.
function leadsEngagement(templates, posts, ledger, now) {
  const sc = new Map();
  for (const p of posts || []) if (p && p.post_id) sc.set(String(p.post_id).trim(), String(p.shortcode || '').trim());
  const out = {};
  for (const t of templates || []) {
    const k = String(t.post_id || '').trim();
    const code = sc.get(k) || k;
    if (!code || String(t.kind).toLowerCase() === 'welcome') continue;
    out[t.template_id] = { engaged: (ledger[code] || []).length, qualified: (now[code] || []).length, scanned_at: '' }; // no stamp: the tab is rewritten only when a number moves
  }
  return out;
}

function readEngagement(file) {
  try { return JSON.parse(fs.readFileSync(file || path.join(paths.POST_ENGAGEMENT, 'post-stats.json'), 'utf8')) || {}; } catch (_) { return {}; }
}

module.exports = { leadsEngagement, buildLeadState, buildTodayList, syncLeadState, readActions, EXCERPT_MSGS, EXCERPT_CHARS };
