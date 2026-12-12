'use strict';
// Local reader service (127.0.0.1 only). Tells the Chrome extension what to do next, stores captures,
// tracks the daily budget / ramp / pause, and heartbeats to the Sheet's SystemLog tab.
// Usage: node 01_capture/instagram/reader/service.js [--sheet test|live] [--origin chrome-extension://<id>]
// The origin defaults to the fixed id of 01_capture/instagram/reader-extension (ext-id.js).
//
// SystemLog rows (job=reader) and the words alertCheck (03_sheet/apps-script/08_Triggers.js) keys on; the formatters below
// are the only place they are built, and tests/reader-alerts.test.js feeds them to alertDecision_:
//   heartbeat  status=<active|idle-hours|paused|tripped|hidden|stalled|yield> used=.. ceiling=.. cap=.. engage=.. captures=.. ingest=<ok|err>
//   error      trip: ... | stall: ... | ext: ...   (ingest.js writes ingest: ...)
//   ok         day <date>: used .., trips .., captures .., partial=<yes|no>
const http = require('node:http');
const fs = require('node:fs');
const crypto = require('node:crypto');
const core = require('./core.js');
const queue = require('./queue.js');
const { createStore } = require('./store.js');
const exclusions = require('../../../03_sheet/sheets/exclusions.js');
const tabs = require('../../../03_sheet/sheets/tabs.js');
const { normHandle } = require('../../../03_sheet/sheets/schema.js');
const { resolveSheetId } = require('../../../03_sheet/sheets/probe.js');
const paths = require('../../../_shared/lib/paths.js');

const MIN = 60000;
const HOUR = 60 * MIN;
const MAX_BODY = 2 * 1024 * 1024;
const HEARTBEAT_MS = 15 * MIN;
const STALL_MS = 15 * MIN;
// A gap between ticks longer than this means the service was not running (crash, PC asleep or off): the window
// time in the gap is lost reading time. Ticks come every minute.
const DOWN_GAP_MS = 5 * MIN;
const REFRESH_MS = 30 * MIN;
const REFRESH_RETRY_MS = 5 * MIN;
const REFRESH_WARN_MS = 60 * MIN;
const INGEST_MS = 10 * MIN;
const FAST_INGEST_MS = 15 * 1000;
const SCAN_MAX_MS = 10 * MIN;
const LINK_RELOAD_GAP_MS = 15 * MIN; // thread-link reloads at most this often // a Sync waits for the API poll at most this long
const YIELD_WARN_MS = 60 * MIN;
const PAUSE_WARN_MS = 2 * HOUR;
const HISTORY_KEEP = 120;
// Self-recovery (Edgar 2026-12-11): the extension reports an Instagram page that stopped answering (orphaned after an
// extension reload, frozen); the service grants one tab reload at most this often, and this many a Dublin day.
const RECOVER_GAP_MS = 15 * MIN;
const RECOVER_PER_DAY = 8;
// Chrome not running at all during a stall: start it on the inbox (one tab), at most this often (2026-12-11).
const LAUNCH_GAP_MS = 60 * MIN;
const DEFAULT_HOLD_HOURS = 3;
const EVENT_TYPES = ['action', 'trip', 'trips', 'budget', 'hidden', 'visible', 'error', 'yield'];
const DATE_RX = /^\d{4}-\d{2}-\d{2}$/;

const RANGES = [
  'Tickets!A2:A', 'Tickets!V2:V', 'Tickets!AB2:AB', 'Tickets!AI2:AI', 'Tickets!AJ2:AJ', 'Tickets!AO2:AO',
  'Tickets!AP2:AP', 'Tickets!AS2:AS', 'Exclude!A2:B', 'Config!A:B', 'Tickets!A1:AS1',
];
const HEADER_AT = { handle: 0, stage: 21, next_action_due: 27, dnc: 34, she_follows_now: 35, gender: 40, thread_url: 41, link_verified_at: 44 };
// Phase 2 convention: dates as serials, booleans as real booleans.
const UNFORMATTED = { valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER' };
const TICKET_FIELDS = ['handle', 'stage', 'next_action_due', 'dnc', 'she_follows_now', 'gender', 'thread_url', 'link_verified_at'];

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const trunc = (v, n) => String(v == null ? '' : v).slice(0, n);
const codeOf = (e) => String((e && (e.code || e.name)) || 'error').slice(0, 40);
const yesterdayOf = (date) => {
  const p = date.split('-').map(Number);
  return new Date(Date.UTC(p[0], p[1] - 1, p[2]) - 86400000).toISOString().slice(0, 10);
};

// ---- SystemLog detail formatters (the alert seam) ----
// Phase 9: the followers/likers actions; they count against the engage share, and leave the tab off the inbox.
const ENGAGE_KINDS = ['followers', 'likers', 'escroll'];
const HEARTBEAT_STATUSES = ['active', 'idle-hours', 'paused', 'tripped', 'hidden', 'stalled', 'yield'];
const ERROR_KINDS = ['trip', 'stall', 'ingest', 'ext'];
function heartbeatDetail({ status, used, ceiling, readerCap, engageUsed = 0, captures, ingestOk }) {
  if (!HEARTBEAT_STATUSES.includes(status)) throw new Error('heartbeatDetail: unknown status ' + status);
  return `status=${status} used=${used} ceiling=${ceiling} cap=${readerCap} engage=${engageUsed} captures=${captures} ingest=${ingestOk === false ? 'err' : 'ok'}`;
}
function errorDetail(kind, text) {
  if (!ERROR_KINDS.includes(kind)) throw new Error('errorDetail: unknown kind ' + kind);
  return `${kind}: ${text}`;
}
function dailyDetail({ date, used, trips, captures, partial }) {
  return `day ${date}: used ${used}, trips ${trips}, captures ${captures}, partial=${partial ? 'yes' : 'no'}`;
}

function readFollowing(file) {
  const list = fs.readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  if (!list.length) throw new Error('following list is empty');
  return list;
}

// opts: {port, token, extensionOrigin, client, clock, store, root, followingPath, ingest, rand}
async function startService(opts) {
  const { port = 47321, token, extensionOrigin, client, clock = Date.now, ingest = async () => {}, rand } = opts;
  // publish({client, now}): after each ingest, the dashboard caches (LeadState / Following, 03_sheet/sheets/lead-state.js).
  // Its failures never touch ingestOk; they are printed at most once an hour.
  const publish = opts.publish || null;
  // apiRunner.tick({mode, paused}): the Phase 8 Meta API scheduler (01_capture/instagram/api/runner.js). Its failures never
  // touch the Chrome reader.
  const apiRunner = opts.apiRunner || null;
  // Phase 9: engage = engage.js createEngage(): next(now) -> {action: 'followers'|'likers'|'escroll', target} or null
  // for /plan, acted() on action events, people() for POST /people. Absent = no followers/likers reading.
  const engage = opts.engage || null;
  // apiSummary(now, mode) -> 'meta=.. calls=..' (api/pace.js apiSummary) appended to each heartbeat for the Health page.
  const apiSummary = typeof opts.apiSummary === 'function' ? opts.apiSummary : null;
  const engageNext = engage ? engage.next : typeof opts.engageNext === 'function' ? opts.engageNext : null;
  let publishErrAt = null;
  if (!token) throw new Error('startService: token is required');
  if (!extensionOrigin) throw new Error('startService: extensionOrigin is required');
  const store = opts.store || createStore({ root: opts.root });
  const followingPath = opts.followingPath || paths.FOLLOWING;
  const tokenHash = sha(token);

  // In-memory only: timers, cache. Everything durable goes through store.
  let lastContact = clock();
  let activeSince = null;
  let stallLogged = false;
  let lastHeartbeatAt = null;
  let lastIngestAt = null;
  let ingestDueAt = null; // set by ingestSoon
  let ingestOk = true; // the last ingest run's result (runTick runs ingest before the heartbeat)
  let lastRefreshAt = null;
  let lastRefreshOk = false;
  let lastRefreshWarnAt = null;
  let cache = null; // {tickets, exclusions, holdHours, apiMode}
  let lastScanCheckAt = null; let scan = null; let scanHandled = 0; // Sync button
  // Dashboard Health switch (Edgar 2026-12-11), Config reader_mode: on = read outside the active window too, off = paused,
  // anything else = auto (the window). Budget, caps and breakers bind in every mode. Read with the Sync check, once a minute.
  let readerMode = 'auto';
  let readHandled = 0; // the newest Config reader_read taken
  let lastLaunchAt = null;
  let ticking = null;

  // Resolves true when the row was written. ts: the row's timestamp (default: the clock now).
  async function safeLog(status, detail, ts) {
    try {
      await tabs.log(client, 'reader', status, trunc(detail, 200), { now: new Date(ts == null ? clock() : ts) });
      return true;
    } catch (e) {
      console.error('reader: SystemLog write failed: ' + trunc(e && e.message, 120));
      return false;
    }
  }

  function mutate(fn) {
    const st = store.readState();
    const r = fn(st);
    store.writeState(st);
    return r;
  }

  function historyRow(st, date) {
    let row = st.history.find((h) => h.date === date);
    if (!row) {
      row = { date, trips: 0 };
      st.history.push(row);
      st.history.sort((a, b) => (a.date < b.date ? -1 : 1));
    }
    return row;
  }

  // Bring state to the current Dublin date. One history row per date; a new day is untripped, used = 0.
  function rollover(st, now) {
    const today = core.dublinParts(now).date;
    if (st.date !== today) {
      if (st.date) {
        const row = historyRow(st, st.date);
        row.used = st.used;
        st.pendingDaily = { date: st.date, used: st.used, trips: row.trips, captures: st.capturesToday, partial: core.isPartial(st) };
      }
      st.date = today;
      st.used = 0;
      st.engageUsed = 0;
      st.capturesToday = 0;
      st.scrollsThisCycle = 0;
      st.lowestCaptureFresh = false;
      st.lossMs = 0;
      st.capAt = null;
      st.sharedCalls = 0;
      const cutoff = now - 48 * 3600000;
      for (const k of Object.keys(st.lastCapture)) if (!(st.lastCapture[k].at >= cutoff)) delete st.lastCapture[k];
    }
    const row = historyRow(st, today);
    if (st.history.length > HISTORY_KEEP) st.history = st.history.slice(-HISTORY_KEEP);
    st.tripped = row.trips > 0;
    return today;
  }

  // A DOM breaker stamp for `date` (today or yesterday): counted once per stamp on that date's history row.
  // Returns the error detail to log, or null when this stamp is already recorded.
  function recordDomTrip(st, date, today, stamp) {
    const key = trunc(stamp || 'unknown', 200);
    const row = historyRow(st, date);
    row.stamps = Array.isArray(row.stamps) ? row.stamps : [];
    if (row.stamps.includes(key)) return null;
    row.stamps.push(key);
    row.trips = (row.trips || 0) + 1;
    if (date === today) st.tripped = true;
    return date === today
      ? errorDetail('trip', `breaker tripped, reading stopped for ${today}: ${trunc(key, 120)}`)
      : errorDetail('trip', `breaker tripped on ${date} (seen ${today}): ${trunc(key, 120)}`);
  }
  function recordApiTrip(st, date, stamp) {
    const key = trunc(stamp || 'unknown', 200);
    const row = historyRow(st, date);
    row.apiStamps = Array.isArray(row.apiStamps) ? row.apiStamps : [];
    if (row.apiStamps.includes(key)) return null;
    row.apiStamps.push(key);
    return `api breaker tripped on ${date} (IGT.get only; reading continues): ${trunc(key, 120)}`;
  }

  // I1: a thread with no capture of its own may open only once today's newest reload shows that the inbox top
  // (recency-sorted) reaches back past the hold: everything below its oldest captured newest-message is older still.
  function horizonClear(st, now, today) {
    const h = st.reloadHorizon;
    const hold = cache ? cache.holdHours : NaN;
    if (!h || h.date !== today || !Number.isFinite(h.oldestTs) || !Number.isFinite(hold)) return false;
    return now - h.oldestTs >= hold * 3600000;
  }

  function buildQueue(st, now, today) {
    if (!cache) return [];
    const q = queue.build({
      tickets: cache.tickets, exclusions: cache.exclusions, links: st.verify, flags: st.flags,
      todayDate: today, lastCapture: st.lastCapture, nowMs: now,
    });
    const clear = horizonClear(st, now, today);
    return q.filter((it) => {
      const lc = st.lastCapture[it.threadId];
      if (!lc) return clear; // never captured: below the reload horizon or held
      const had = lc.hasNewest !== undefined ? lc.hasNewest : lc.newestTs != null;
      if (!had) return true; // the capture had no messages
      // Raw ts/out go through core.holdsUnread, which holds an inbound newest message of unknown age.
      return !core.holdsUnread({ msgs: [{ ts: lc.newestTs, out: !!lc.newestOut }] }, now, cache.holdHours);
    });
  }

  // shared: {calls, day} from GET /plan?calls=&day= (the extension reads today's shared igt2 count, Claude's
  // actions included). Only today's well-formed count is kept, and within a day it never goes down.
  function plan(shared) {
    const now = clock();
    return mutate((st) => {
      const today = rollover(st, now);
      if (shared && shared.day === today && /^\d{1,6}$/.test(String(shared.calls))) {
        st.sharedCalls = Math.max(Number(st.sharedCalls) || 0, Number(shared.calls));
      }
      const ceiling = core.ceilingFor(st.history, today);
      const readerCap = core.readerCapFor(ceiling);
      const inboxCap = core.inboxCapFor(ceiling);
      // Pace (and stop) on what is really spent today: the reader's own count or the shared one, whichever is higher.
      const spent = Math.max(st.used, Number(st.sharedCalls) || 0);
      const engageUsed = Number(st.engageUsed) || 0;
      // Phase 9: only the inbox share marks the day partial; followers/likers actions never do.
      if (ceiling > 0 && spent - engageUsed >= inboxCap && !Number.isFinite(st.capAt)) st.capAt = now;
      // A "Read now" request also runs outside the reader's hours (never when Off or paused).
      const asked = !!(engage && engage.forcePending && engage.forcePending(now));
      const action = core.nextAction({
        paused: store.isPaused(now) || readerMode === 'off', force: readerMode === 'on' || asked, tripped: st.tripped, visible: st.visible, used: spent, ceiling, readerCap,
        // Edgar 2026-12-06: with the Meta API live it owns the inbox; the Chrome reader only reads followers/likers.
        inboxCap: cache && cache.apiMode === 'live' ? 0 : inboxCap, inboxUsed: spent - engageUsed,
        linkWanted: st.linkWantedAt != null && !(now - (st.lastReloadAt == null ? -Infinity : st.lastReloadAt) < LINK_RELOAD_GAP_MS), engageUsed, lastWasEngage: st.lastWasEngage === true, onInbox: st.onInbox !== false, engage: engageNext ? engageNext(now) : null,
        lastReloadAt: st.lastReloadAt, scrollsThisCycle: st.scrollsThisCycle,
        lowestCaptureFresh: st.lowestCaptureFresh, queue: buildQueue(st, now, today), rand,
      }, now);
      // ctl.js reload-ext: the extension reloads itself from disk, once (the tab recovery then re-injects the page scripts).
      const reloadExt = store.takeReloadExt();
      return Object.assign({}, action, { ceiling, readerCap, inboxCap, used: st.used, sharedCalls: Number(st.sharedCalls) || 0, ...(readerMode === 'on' || asked ? { force: true } : {}), ...(reloadExt ? { reloadExt: true } : {}) });
    });
  }

  function capture(body) {
    const id = body && body.thread_fbid != null ? String(body.thread_fbid) : '';
    if (!/^\d{5,25}$/.test(id)) return false;
    const now = clock();
    const msgs = Array.isArray(body.msgs) ? body.msgs : [];
    const newest = msgs[0] && typeof msgs[0] === 'object' ? msgs[0] : null;
    const newestTs = newest && Number.isFinite(newest.ts) ? newest.ts : null;
    const rawTs = newest && (typeof newest.ts === 'number' || (typeof newest.ts === 'string' && newest.ts.length <= 40)) ? newest.ts : null;
    const source = body.source;
    store.writeCapture(Object.assign({}, body, { thread_fbid: id }), now);
    mutate((st) => {
      const today = rollover(st, now);
      const prev = st.lastCapture[id];
      // Only the inbox list (reload, scroll) says whether the list's lowest row is still new; an open does not.
      if (source === 'reload' || source === 'scroll') {
        st.lowestCaptureFresh = newestTs != null && (!prev || !Number.isFinite(prev.newestTs) || newestTs > prev.newestTs);
      }
      // The reload horizon: the newest reload page's captures (grouped by page_at), oldest newest-message among them.
      const pageAt = Number(body.page_at);
      if (source === 'reload' && Number.isFinite(pageAt)) {
        const h = st.reloadHorizon;
        if (!h || pageAt > h.pageAt) st.reloadHorizon = { pageAt, date: today, oldestTs: newestTs };
        else if (pageAt === h.pageAt && newestTs != null) h.oldestTs = Number.isFinite(h.oldestTs) ? Math.min(h.oldestTs, newestTs) : newestTs;
      }
      st.lastCapture[id] = { at: now, hasNewest: !!newest, newestTs: rawTs, newestOut: newest ? !!newest.out : null };
      st.capturesToday += 1;
    });
    return true;
  }

  // POST /recover: grant the extension one reload of a dead Instagram tab, or tell it to wait. Granted only when an
  // action would be: not paused / Off / tripped / yielding to Claude, inside the window (or On / Read now), budget left.
  // A reload is an Instagram page load, so it counts one action in `used`; one warn row each.
  async function recover() {
    const now = clock();
    const n = mutate((st) => {
      const today = rollover(st, now);
      const ceiling = core.ceilingFor(st.history, today);
      const spent = Math.max(st.used, Number(st.sharedCalls) || 0);
      const asked = !!(engage && engage.forcePending && engage.forcePending(now));
      const done = st.recoverDate === today ? Number(st.recovers) || 0 : 0;
      const ok = !store.isPaused(now) && readerMode !== 'off' && !st.tripped
        && !(Number.isFinite(st.yieldUntil) && st.yieldUntil > now)
        && (core.inActiveWindow(now) || readerMode === 'on' || asked)
        && spent < Math.min(ceiling, core.readerCapFor(ceiling))
        && !(Number.isFinite(st.lastRecoverAt) && now - st.lastRecoverAt < RECOVER_GAP_MS)
        && done < RECOVER_PER_DAY;
      if (!ok) return 0;
      st.recoverDate = today; st.recovers = done + 1; st.lastRecoverAt = now;
      st.used += 1;
      historyRow(st, today).used = st.used;
      return st.recovers;
    });
    if (n) await safeLog('warn', `recover: Instagram page not answering, tab reloaded (${n} today)`);
    return n ? { action: 'recover' } : { action: 'wait' };
  }

  async function event(body) {
    const type = body && body.type;
    if (!EVENT_TYPES.includes(type)) return false;
    const detail = (body && body.detail) || {};
    const now = clock();
    const logs = [];
    mutate((st) => {
      const today = rollover(st, now);
      if (type === 'action') {
        st.used += 1;
        historyRow(st, today).used = st.used;
        st.lastWasEngage = ENGAGE_KINDS.includes(detail.kind); // turns alternate (core.nextAction)
        if (ENGAGE_KINDS.includes(detail.kind)) {
          st.engageUsed = (Number(st.engageUsed) || 0) + 1;
          st.onInbox = false;
          if (engage) engage.acted(detail.kind, String(detail.target || '').slice(0, 40), now);
        } else if (engage && ['reload', 'scroll', 'open'].includes(detail.kind)) engage.acted(detail.kind, '', now);
        if (detail.kind === 'reload') { st.linkWantedAt = null; st.lastReloadAt = now; st.scrollsThisCycle = 0; st.lowestCaptureFresh = false; st.onInbox = true; }
        else if (detail.kind === 'scroll') { st.scrollsThisCycle += 1; st.lowestCaptureFresh = false; }
      } else if (type === 'trip') {
        // The reason is the igt2 domTripped stamp; the same stamp reported by a later poll is not a second trip.
        const d = recordDomTrip(st, today, today, detail.reason);
        st.tripped = true;
        if (d) logs.push(['error', d]);
      } else if (type === 'trips') {
        const yesterday = yesterdayOf(today);
        for (const x of (Array.isArray(detail.stamps) ? detail.stamps : []).slice(0, 4)) {
          if (!x || typeof x !== 'object' || !DATE_RX.test(String(x.date)) || (x.date !== today && x.date !== yesterday)) continue;
          if (typeof x.dom === 'string' && x.dom) { const d = recordDomTrip(st, x.date, today, x.dom); if (d) logs.push(['error', d]); }
          if (typeof x.api === 'string' && x.api) { const w = recordApiTrip(st, x.date, x.api); if (w) logs.push(['warn', w]); }
        }
      } else if (type === 'budget') {
        if (!Number.isFinite(st.capAt)) st.capAt = now;
      } else if (type === 'hidden') {
        st.visible = false; // recorded only: a minimized or covered tab still reads (Edgar 2026-12-06)
      } else if (type === 'visible') {
        st.visible = true;
      } else if (type === 'yield') {
        // Claude's pasted IGT holds the igt2_claude_until lease; the extension stood aside. Not an error,
        // and visible/used/tripped are untouched. Any request already counts as contact (no stall).
        if (Number.isFinite(detail.until)) st.yieldUntil = detail.until;
        if (!(st.lastYieldWarnAt != null && now - st.lastYieldWarnAt < YIELD_WARN_MS)) {
          st.lastYieldWarnAt = now;
          logs.push(['warn', 'yield-claude']);
        }
      } else if (type === 'error') {
        logs.push(['error', errorDetail('ext', trunc(detail.message || detail.reason || 'extension error', 190))]);
      }
    });
    for (const [status, d] of logs) await safeLog(status, d);
    return true;
  }

  async function refresh(now) {
    lastRefreshAt = now;
    try {
      const following = readFollowing(followingPath);
      const res = await client.batchGet(RANGES, UNFORMATTED);
      const vr = res && res.valueRanges;
      // A malformed response is unreadable, not empty data: fail closed.
      if (!Array.isArray(vr) || vr.length !== RANGES.length) throw new Error('malformed batchGet response');
      const header = ((vr[RANGES.length - 1] && vr[RANGES.length - 1].values) || [[]])[0] || [];
      for (const f of TICKET_FIELDS) {
        if (String(header[HEADER_AT[f]] == null ? '' : header[HEADER_AT[f]]).trim() !== f) throw new Error('Tickets header does not match at ' + f);
      }
      const col = (i) => (vr[i] && vr[i].values) || [];
      const cols = [0, 1, 2, 3, 4, 5, 6, 7].map(col);
      const n = Math.max(...cols.map((c) => c.length));
      const tickets = [];
      for (let i = 0; i < n; i++) {
        const t = {};
        TICKET_FIELDS.forEach((f, k) => { t[f] = cols[k][i] ? cols[k][i][0] : ''; });
        if (normHandle(t.handle)) tickets.push(t);
      }
      const excludeRows = col(8).filter((r) => r && r.length);
      let holdHours = DEFAULT_HOLD_HOURS;
      let apiMode = 'off';
      for (const r of col(9)) {
        if (String((r && r[0]) || '').trim() === 'reader_unread_hold_hours') {
          const v = String(r[1] == null ? '' : r[1]).trim();
          if (v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0) holdHours = Number(v);
        }
        if (String((r && r[0]) || '').trim() === 'api_reader') {
          const v = String(r[1] == null ? '' : r[1]).trim().toLowerCase();
          apiMode = v === 'trial' || v === 'live' ? v : 'off';
        }
      }
      cache = { tickets, exclusions: exclusions.build({ tickets, excludeRows, followingHandles: following }), holdHours, apiMode };
      lastRefreshOk = true;
    } catch (e) {
      cache = null; // fail-closed: empty queue until the next good refresh
      lastRefreshOk = false;
      console.error('reader: refresh failed: ' + trunc(e && e.message, 120));
      if (!(lastRefreshWarnAt != null && now - lastRefreshWarnAt < REFRESH_WARN_MS)) {
        lastRefreshWarnAt = now;
        await safeLog('warn', `refresh: ${codeOf(e)}`);
      }
    }
  }

  async function runTick() {
    const now = clock();
    let st = mutate((s) => {
      // Downtime: the window time since the last tick is lost. The part before today's Dublin midnight belongs to the
      // old day (added before rollover writes its totals), the rest to today. lastTickAt moves on, so the per-tick
      // accounting below does not count the same gap again.
      const prev = s.lastTickAt;
      const down = Number.isFinite(prev) && now - prev > DOWN_GAP_MS;
      const midnight = now - (core.dublinParts(now).minutes * MIN + (now % MIN));
      if (down && s.date && s.date !== core.dublinParts(now).date) s.lossMs = (Number(s.lossMs) || 0) + core.activeMsBetween(prev, midnight);
      rollover(s, now);
      if (down) { s.lossMs = (Number(s.lossMs) || 0) + core.activeMsBetween(Math.max(prev, midnight), now); s.lastTickAt = now; }
      return s;
    });
    if (st.pendingDaily) {
      if (await safeLog('ok', dailyDetail(st.pendingDaily))) st = mutate((s) => { s.pendingDaily = null; return s; });
    }
    const pause = store.pauseInfo(now);
    const paused = pause.paused || readerMode === 'off';
    const inWindow = core.inActiveWindow(now) || readerMode === 'on';
    const active = inWindow && !paused && !st.tripped;
    if (active && activeSince == null) activeSince = now;
    if (!active) activeSince = null;
    const quiet = now - Math.max(lastContact, activeSince == null ? now : activeSince);
    let stalled = false;
    if (active && quiet >= STALL_MS) {
      stalled = true;
      if (!stallLogged) {
        stallLogged = true;
        await safeLog('error', errorDetail('stall', `no extension contact for ${Math.floor(quiet / MIN)} min inside the active window`));
      }
      // opts.launchChrome() -> true when Chrome was not running and was started (false: it runs; the tab recovery's job).
      if (opts.launchChrome && !(lastLaunchAt != null && now - lastLaunchAt < LAUNCH_GAP_MS)) {
        lastLaunchAt = now;
        let started = false;
        try { started = await opts.launchChrome(); } catch (e) { console.error('reader: chrome launch failed: ' + trunc(e && e.message, 120)); }
        if (started) {
          mutate((s) => { s.used += 1; historyRow(s, s.date).used = s.used; }); // a page load, like a reload
          await safeLog('warn', 'recover: Chrome was not running; started it on the Instagram inbox');
        }
      }
    }
    // Partial-day accounting: window time since the last tick (from today's midnight at most) lost to a stall.
    // One warn per pause (keyed by its start) once it has lasted over 2 h inside the window.
    let warnPause = false;
    st = mutate((s) => {
      const prev = Number.isFinite(s.lastTickAt) ? s.lastTickAt : now;
      const midnight = now - (core.dublinParts(now).minutes * MIN + (now % MIN));
      if (stalled) s.lossMs = (Number(s.lossMs) || 0) + core.activeMsBetween(Math.max(prev, midnight), now);
      s.lastTickAt = now;
      if (paused && inWindow && Number.isFinite(pause.since) && now - pause.since > PAUSE_WARN_MS && s.pauseWarnedSince !== pause.since) {
        s.pauseWarnedSince = pause.since;
        warnPause = true;
      }
      return s;
    });
    if (warnPause) await safeLog('warn', `paused for over 2 h inside the active window (since ${new Date(pause.since).toISOString()})`);
    if (lastRefreshAt == null || now - lastRefreshAt >= (lastRefreshOk ? REFRESH_MS : REFRESH_RETRY_MS)) await refresh(now);
    // Sync button (2026-12-06): the dashboard writes Config scan_requested (epoch ms); a newer one than scan_done kicks
    // the Meta API poll and a followers read now; once the poll is over (10 min at most), ingest, publish and a
    // heartbeat run at once and scan_done is written. Config is read once a minute.
    if (lastScanCheckAt == null || now - lastScanCheckAt >= MIN) {
      lastScanCheckAt = now;
      try {
        const g = await client.get('Config!A:B');
        const cfg = {};
        for (const r of (g && g.values) || []) { const k = String((r && r[0]) || '').trim(); if (k && !(k in cfg)) cfg[k] = r[1]; }
        const m = String(cfg.reader_mode == null ? '' : cfg.reader_mode).trim().toLowerCase();
        readerMode = m === 'on' || m === 'off' ? m : 'auto';
        // Health "Read now" (Edgar 2026-12-11): Config reader_read = '<followers|shortcode>|<epoch ms>'; a new one goes first.
        const rr = /^(followers|[A-Za-z0-9_-]{5,40})\|(\d{10,15})$/.exec(String(cfg.reader_read == null ? '' : cfg.reader_read).trim());
        if (rr && Number(rr[2]) > readHandled && now - Number(rr[2]) < 30 * MIN && engage && engage.forceRead) {
          readHandled = Number(rr[2]);
          engage.forceRead(rr[1] === 'followers' ? require('./engage.js').FOLLOWERS_TARGET : rr[1], now, Number(rr[2]));
        }
        // How it went, back into the same cell (Edgar 2026-12-11): '<target>|<stamp>|<state>[|<people>]', only while the
        // cell still holds that request (a newer ask is never overwritten).
        const run = engage && engage.forceStatus ? engage.forceStatus() : null;
        const cell = String(cfg.reader_read == null ? '' : cfg.reader_read).trim();
        if (run && run.state !== 'asked' && cell.split('|')[1] === String(run.req)) {
          const out = `${cell.split('|')[0]}|${run.req}|${run.state}${run.state === 'done' ? `|${run.n || 0}` : ''}`;
          if (out !== cell) await tabs.setConfig(client, 'reader_read', out);
        }
        const req = Number(cfg.scan_requested) || 0;
        if (req > (Number(cfg.scan_done) || 0) && req !== scanHandled && !scan) {
          scan = { req, at: now };
          if (apiRunner && apiRunner.kick) apiRunner.kick();
          if (engage && engage.forceFollowers) engage.forceFollowers(now);
        }
      } catch (e) { console.error('reader: sync check failed: ' + trunc(e && e.message, 120)); }
    }
    let finishScan = false;
    if (scan && scan.at < now && !(apiRunner && apiRunner.isPolling && apiRunner.isPolling() && now - scan.at < SCAN_MAX_MS)) {
      lastIngestAt = null; lastHeartbeatAt = null; finishScan = true;
    }
    if (lastIngestAt == null || now - lastIngestAt >= INGEST_MS || (ingestDueAt != null && now >= ingestDueAt)) {
      lastIngestAt = now;
      ingestDueAt = null;
      try {
        const r = await ingest({ store, client, clock, now });
        if (!(r && r.locked)) ingestOk = !(r && r.error); // a locked skip did not run: keep the last real result
      } catch (e) {
        ingestOk = false;
        console.error('reader: ingest failed: ' + trunc(e && e.message, 120));
      }
      if (publish) {
        try { await publish({ client, now }); publishErrAt = null; } catch (e) {
          if (publishErrAt == null || now - publishErrAt >= 60 * MIN) { publishErrAt = now; console.error('reader: dashboard publish failed: ' + trunc(e && e.message, 120)); }
        }
      }
    }
    if (apiRunner) {
      // A failed refresh leaves cache null: the API reader is off until the next good read (fail closed).
      try { await apiRunner.tick({ mode: cache ? cache.apiMode : 'off', paused }); } catch (e) {
        console.error('reader: api runner failed: ' + trunc(e && e.message, 120));
      }
    }
    if (lastHeartbeatAt == null || now - lastHeartbeatAt >= HEARTBEAT_MS) {
      const yielding = Number.isFinite(st.yieldUntil) && st.yieldUntil > now;
      const status = stalled ? 'stalled' : paused ? 'paused' : st.tripped ? 'tripped' : !inWindow ? 'idle-hours' : yielding ? 'yield' : 'active';
      const ceiling = core.ceilingFor(st.history, st.date);
      let detail = heartbeatDetail({ status, used: st.used, ceiling, readerCap: core.readerCapFor(ceiling), engageUsed: Number(st.engageUsed) || 0, captures: st.capturesToday, ingestOk });
      if (apiSummary) { try { const a = apiSummary(now, cache ? cache.apiMode : 'off'); if (a) detail += ' ' + a; } catch (e) { /* the heartbeat still goes out */ } }
      // Stamped with the tick time, so consecutive heartbeats are exactly >= 15 min apart.
      if (await safeLog('heartbeat', detail, now)) lastHeartbeatAt = now;
    }
    if (finishScan) {
      scanHandled = scan.req;
      try { await tabs.setConfig(client, 'scan_done', scan.req); } catch (e) { console.error('reader: scan_done write failed: ' + trunc(e && e.message, 120)); }
      scan = null;
    }
  }
  // A tick asked for while one runs (a webhook, a capture) runs right after it instead of being dropped.
  let again = false;
  const tick = () => {
    if (ticking) { again = true; return ticking; }
    ticking = runTick().finally(() => { ticking = null; if (again) { again = false; tick(); } });
    return ticking;
  };

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      let over = false;
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) { over = true; chunks.length = 0; } else if (!over) chunks.push(c);
      });
      req.on('end', () => (over ? resolve({ over: true }) : resolve({ text: Buffer.concat(chunks).toString('utf8') })));
      req.on('error', reject);
      req.on('aborted', () => reject(new Error('request aborted')));
    });
  }

  const server = http.createServer(async (req, res) => {
    const send = (status, obj) => {
      const b = JSON.stringify(obj);
      res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(b) });
      res.end(b);
    };
    try {
      const given = req.headers['x-reader-token'];
      if (typeof given !== 'string' || !crypto.timingSafeEqual(sha(given), tokenHash)) { req.resume(); return send(401, { error: 'token' }); }
      if (req.headers.origin !== extensionOrigin) { req.resume(); return send(403, { error: 'origin' }); }
      const url = new URL(req.url, 'http://127.0.0.1');
      // A dead Instagram page is not contact: if the recovery fails, the stall still shows.
      if (req.method === 'POST' && url.pathname === '/recover') { req.resume(); return send(200, await recover()); }
      lastContact = clock();
      stallLogged = false;
      mutate((st) => { st.lastContactAt = lastContact; });
      if (req.method === 'GET' && url.pathname === '/plan') return send(200, plan({ calls: url.searchParams.get('calls'), day: url.searchParams.get('day') }));
      // wake: the extension, waiting out a long plan, should ask for a plan now (a Read now or a reload-ext is waiting).
      const wake = () => store.reloadExtAsked() || !!(engage && engage.forcePending && engage.forcePending(clock()));
      if (req.method === 'GET' && url.pathname === '/health') return send(200, { ok: true, wake: wake() });
      if (req.method === 'POST' && url.pathname === '/health') { req.resume(); return send(200, { ok: true, wake: wake() }); }
      // Chrome omits Origin on extension GETs, so the extension polls the plan with a POST (Origin is sent) and a JSON body.
      if (req.method === 'POST' && url.pathname === '/plan') {
        const b = await readBody(req);
        if (b.over) { res.on('finish', () => req.destroy()); res.setHeader('connection', 'close'); return send(413, { error: 'too large' }); }
        let body = {};
        if (b.text.trim()) { try { body = JSON.parse(b.text); } catch (_) { return send(400, { error: 'json' }); } }
        if (!body || typeof body !== 'object' || Array.isArray(body)) return send(400, { error: 'body' });
        const okType = (v) => typeof v === 'string' || typeof v === 'number';
        return send(200, plan({ calls: okType(body.calls) ? body.calls : null, day: typeof body.day === 'string' ? body.day : null }));
      }
      if (req.method === 'POST' && url.pathname === '/people') {
        const b = await readBody(req);
        if (b.over) { res.on('finish', () => req.destroy()); res.setHeader('connection', 'close'); return send(413, { error: 'too large' }); }
        let body;
        try { body = JSON.parse(b.text); } catch (_) { return send(400, { error: 'json' }); }
        const people = require('./engage.js').validPeople(body);
        if (!people || !engage) return send(400, { error: 'invalid' });
        engage.people(people, clock());
        return send(200, { ok: true });
      }
      if (req.method === 'POST' && (url.pathname === '/capture' || url.pathname === '/event')) {
        const b = await readBody(req);
        if (b.over) { res.on('finish', () => req.destroy()); res.setHeader('connection', 'close'); return send(413, { error: 'too large' }); }
        let body;
        try { body = JSON.parse(b.text); } catch (_) { return send(400, { error: 'json' }); }
        if (!body || typeof body !== 'object') return send(400, { error: 'body' });
        const ok = url.pathname === '/capture' ? capture(body) : await event(body);
        return ok ? send(200, { ok: true }) : send(400, { error: 'invalid' });
      }
      req.resume();
      return send(404, { error: 'not found' });
    } catch (e) {
      console.error('reader: request failed: ' + trunc(e && e.message, 120));
      if (!res.headersSent) send(500, { error: 'internal' });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const close = () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections && server.closeAllConnections(); });
  // The Meta API poll wrote new messages from these handles: a ticket among them with no thread_url asks the Chrome
  // reader for one inbox reload (2026-12-06); ingest then sets the verified link from the captured thread ids.
  function wantLinks(handles) {
    if (!cache) return;
    const want = new Set((handles || []).map(normHandle).filter(Boolean));
    if (!cache.tickets.some((t) => want.has(normHandle(t.handle)) && !String(t.thread_url || '').trim())) return;
    mutate((st) => { if (st.linkWantedAt == null) st.linkWantedAt = clock(); return st; });
  }

  // New captures from the Meta API (DM poll, DM check): ingest and publish soon (Edgar 2026-12-07), at most once per
  // FAST_INGEST_MS so a burst of Welcome DMs is one ingest + publish (the Sheets quota is shared with the dashboard).
  // With autoTick (the real service) a tick is scheduled for that moment instead of waiting for the minute tick.
  let soonTimer = null;
  const ingestSoon = () => {
    // Due at the later of now and FAST_INGEST_MS after the last ingest; repeated calls never move it earlier.
    const due = lastIngestAt == null ? clock() : Math.max(lastIngestAt + FAST_INGEST_MS, clock());
    ingestDueAt = ingestDueAt == null ? due : Math.min(ingestDueAt, due);
    if (opts.autoTick && !soonTimer) soonTimer = setTimeout(() => { soonTimer = null; tick(); }, Math.max(0, ingestDueAt - clock()));
  };

  return { server, close, tick, wantLinks, ingestSoon };
}

// Phase 8: the Meta API scheduler, or null when there is no token file (the mode is still read from Config each tick,
// so a missing token simply means the API reader cannot run). One graph instance: every Meta call shares its queue.
function buildApiRunner({ client, which, onNewMessages = () => {}, onCaptures = () => {}, onFollowers = () => {}, onLikes = () => {} }) {
  if (!fs.existsSync(paths.META_TOKEN)) { console.log('reader: no Meta token file; API reader off'); return null; }
  const { createGraph } = require('../api/graph.js');
  const { createApiRunner } = require('../api/runner.js');
  const { pollOnce } = require('../api/poll.js');
  const tabsLog = (status, detail) => tabs.log(client, 'meta', status, trunc(detail, 200)).catch((e) => console.error('reader: SystemLog write failed: ' + trunc(e && e.message, 120)));
  const notice = (text) => require('../../../04_whatsapp/whatsapp/sheet-io.js').appendNotice(client, { text }).catch((e) => console.error('reader: notice failed: ' + trunc(e && e.message, 120)));
  const graph = createGraph({ tokenFile: paths.META_TOKEN, stateFile: paths.API_STATE, usageFile: paths.API_USAGE, log: tabsLog });
  const newestTs = (h) => {
    const ts = require('../../../_tools/cli/transcript-tool.js').readMessages(h).map((x) => Date.parse(x.ts)).filter(Number.isFinite);
    return ts.length ? Math.max(...ts) : 0;
  };
  let lastNewPostRun = -Infinity;
  const runner = createApiRunner({
    stateFile: paths.API_STATE,
    capturesDirFor: (mode) => (mode === 'live' ? paths.CAPTURES : paths.CAPTURES_API),
    poll: async ({ capturesDir }) => {
      const r = await pollOnce({ graph, capturesDir, readNewestTs: newestTs });
      if (r && r.seen) require('../api/dm-check.js').remember(paths.DM_CHECK, r.seen);
      if (r && r.handles && r.handles.length) onNewMessages(r.handles);
      if (r && r.written) onCaptures();
      return r;
    },
    compare: (date) => require('../api/compare.js').runCompare(date, {
      chromeRoot: paths.CAPTURES, apiRoot: paths.CAPTURES_API, outDir: paths.API_COMPARE, client,
      appendNotice: require('../../../04_whatsapp/whatsapp/sheet-io.js').appendNotice, log: tabs.log,
    }),
    posts: () => require('../api/posts.js').runPosts({ graph, client, which, log: tabsLog }),
    // Edgar 2026-12-09/10: her follower count (one call, every 2 min); a rise makes the Chrome reader read the followers list next.
    followers: async () => {
      let me;
      try { me = await graph.get(`/${await graph.igId()}`, { fields: 'followers_count' }, { bucket: 'post', gap: 'open', kind: 'node' }); }
      catch (e) { if (e && e.reason) return { stopped: e.reason }; throw e; } // a stopped API: no call, no log line every 2 min
      onFollowers(Number(me && me.followers_count));
      return null;
    },
    engage: async () => {
      const E = require('../api/engage-posts.js');
      const r = await E.collectRecent({ graph });
      if (r.posts.length || !r.stopped) E.writeRecent(paths.RECENT_POSTS, r);
      // Edgar 2026-12-09: a post whose like count rose has its likers read next (the counts come with the posts call).
      if (r.posts.length) onLikes(r.posts);
      // Edgar 2026-12-10: a post made after the 06:00 run gets its card now (at most one extra run an hour).
      if (!r.stopped && require('../api/posts.js').newPostSeen(graph.state(), r.posts) && Date.now() - lastNewPostRun >= 3600000) {
        lastNewPostRun = Date.now(); runner.postsNow();
      }
      if (r.stopped) return r;
      // Edgar 2026-12-06: check with the Meta API who was already messaged before anyone reaches the lists (~20 calls an hour).
      const lists = require('./engage.js').listsFor(require('./engage.js').load(paths.ENGAGE_STATE), Date.now());
      const candidates = [...lists.newFollowers.map((f) => ({ username: f.username, at: f.first_seen })),
        ...lists.likers.map((l) => ({ username: l.username, at: l.first_seen })),
        ...r.posts.flatMap((p) => (p.commenters || []).map((c) => ({ username: c && c.username, at: c && c.ts })))];
      const D = require('../api/dm-check.js');
      // Edgar 2026-12-06: 30 calls a run (~60 an hour) until the first listing is done, then 10.
      const c = await D.checkOnce({ graph, stateFile: paths.DM_CHECK, candidates, capturesDir: paths.CAPTURES, maxCalls: D.load(paths.DM_CHECK).complete ? 20 : 60 });
      onCaptures();
      return c;
    },
    log: tabsLog,
    notice,
  });
  return { ...runner, graph };
}

// Meta webhook bridge (2026-12-09): live sheet only, and only with the hook token file. Every HOOK_STEP_MS it reads the
// Worker's new events, resolves her sends to usernames (dashboard drops them at once) and asks for a DM poll now.
const HOOK_STEP_MS = 3000;
function startHookBridge({ apiRunner, which, onEvents, onTick }) {
  if (!apiRunner || which !== 'live') return;
  let hookToken = '';
  try { hookToken = fs.readFileSync(paths.HOOK_TOKEN, 'utf8').trim(); } catch (_) { /* no token: bridge off */ }
  if (!hookToken) { console.log('reader: no hook token file; Meta webhook bridge off'); return; }
  const bridge = require('../api/hook.js').createHookBridge({ url: paths.DASHBOARD_URL, token: hookToken, graph: apiRunner.graph, stateFile: paths.HOOK_STATE, onEvents });
  // Around the clock (Edgar 2026-12-09: he sends DMs past the reader's active hours): ~29k Worker + Durable Object
  // requests a day, under the free plan's 100k each. Only the name lookups call Meta; the DM poll itself stays inside
  // the active window (runner). A due DM poll (a webhook's, 5 s after the last) gets its tick here, not at the minute.
  let errAt = null;
  setInterval(() => {
    bridge.step().then(() => { errAt = null; }).catch((e) => {
      if (errAt == null || Date.now() - errAt >= 60 * MIN) { errAt = Date.now(); console.error('reader: hook bridge failed: ' + trunc(e && e.message, 120)); }
    }).finally(() => { if (apiRunner.pollDue && apiRunner.pollDue()) onTick(); });
  }, HOOK_STEP_MS);
  console.log('reader: Meta webhook bridge on');
}

// Starts Chrome (profile Default, where the reader extension is installed) on the inbox, only if no chrome.exe runs:
// with Chrome open a second Instagram tab must never be made. The task runs in Edgar's logged-in session.
const CHROME_EXE = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
async function launchChrome() {
  const cp = require('node:child_process');
  const out = cp.execFileSync('tasklist', ['/FI', 'IMAGENAME eq chrome.exe', '/NH'], { encoding: 'utf8', windowsHide: true });
  if (/chrome\.exe/i.test(out)) return false;
  cp.spawn(CHROME_EXE, ['--profile-directory=Default', 'https://www.instagram.com/direct/inbox/'], { detached: true, stdio: 'ignore' }).unref();
  return true;
}

async function main(argv) {
  const arg = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const which = arg('--sheet') || 'test';
  const sheetId = resolveSheetId(which);
  let token;
  try { token = fs.readFileSync(paths.READER_TOKEN, 'utf8').trim(); } catch (_) { token = ''; }
  if (!token) throw new Error('reader token file is missing or empty; create it (path: paths.READER_TOKEN, env CRM_READER_TOKEN)');
  const extensionOrigin = arg('--origin') || process.env.CRM_READER_ORIGIN || require('./ext-id.js').EXTENSION_ORIGIN;
  const { createClient } = require('../../../03_sheet/sheets/client.js');
  const auth = require('../../../03_sheet/sheets/auth.js');
  const client = createClient({ sheetId, tokenProvider: (o) => auth.getToken({ keyPath: paths.SA_KEY, ...o }) });
  const publish = ({ now }) => require('../../../03_sheet/sheets/lead-state.js').syncLeadState({
    client, now, followingPath: paths.FOLLOWING, stateFile: require('node:path').join(paths.READER, `lead-state.${which}.json`),
    readMessages: (h) => require('../../../_tools/cli/transcript-tool.js').readMessages(h),
    loadTickets: () => require('../../../03_sheet/sheets/tickets.js').loadTickets(client),
    log: (l) => console.log(l),
  });
  let wantLinks = () => {}; // set once the service is up
  let ingestSoon = () => {};
  const apiRunner = buildApiRunner({ client, which, onNewMessages: (h) => wantLinks(h), onCaptures: () => ingestSoon(), onFollowers: (n) => engage.followerCount(n, Date.now()), onLikes: (posts) => engage.likeCounts(posts, Date.now()) });
  const engage = require('./engage.js').createEngage({ file: paths.ENGAGE_STATE, postsFile: paths.RECENT_POSTS,
    warn: (w) => tabs.log(client, 'reader', 'warn', w).catch((e) => console.error('reader: SystemLog write failed: ' + trunc(e && e.message, 120))) });
  const svc = await startService({ port: 47321, token, extensionOrigin, client, ingest: (o) => require('../ingest.js').run(o), publish, apiRunner, engage, autoTick: true, launchChrome,
    apiSummary: (now, mode) => { const P = require('../api/pace.js'); return P.apiSummary(P.rollDay(P.loadState(paths.API_STATE), now), now, mode); } });
  wantLinks = svc.wantLinks;
  ingestSoon = svc.ingestSoon;
  console.log(`reader service on 127.0.0.1:${svc.server.address().port} (sheet: ${which})`);
  const run = () => svc.tick().catch((e) => console.error('reader: tick failed: ' + trunc(e && e.message, 120)));
  run();
  setInterval(run, MIN);
  startHookBridge({ apiRunner, which, onEvents: () => { apiRunner.pollNow(); run(); }, onTick: run });
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
}

module.exports = { startService, heartbeatDetail, errorDetail, dailyDetail, HEARTBEAT_STATUSES, ERROR_KINDS };
