// CRM IG reader, page half (content script, world MAIN, document_start).
//
// Runs inside instagram.com before the page's own scripts. Three jobs:
//   1. Passive capture: wraps fetch and XHR and keeps the page's OWN /api/graphql
//      IGDThreadDetailQuery replies. It never issues a request.
//   2. The shared IGT limiter: every reader action takes navigator.locks 'igt2', re-reads
//      localStorage['igt2_state_<Dublin day>'], checks the DOM breaker, the ceiling
//      (localStorage['igt2_ceiling'], else 120), the reader's share (readerCap from the service, never
//      above ceiling - 80: Claude's reserve) and health(), then counts (calls, dom, last)
//      and persists BEFORE acting. Same key, lock, fields and stamp format as
//      01_capture/instagram/ig-throttle-snippet.js, so Claude's pasted IGT and the reader draw
//      from one budget and see each other's trips.
//   3. Actions, one at a time, as a person would: reload /direct/inbox/, one 3-5 tick scroll
//      step on the thread list, or an in-SPA open of /direct/t/<id>/. Nothing is typed or sent.
//
// It talks only to bridge.js through window.postMessage ({__crmReader: 1, dir}). It never sees
// the service token; that lives in the service worker.
(function () {
  'use strict';
  if (window.__crmReaderMain) return;
  window.__crmReaderMain = true;

  const TAG = '__crmReader';
  const LOCK = 'igt2';
  const STATE_PREFIX = 'igt2_state_';
  const CEILING_KEY = 'igt2_ceiling';
  const DEFAULT_CEILING = 120;
  const CLAUDE_LEASE_KEY = 'igt2_claude_until';
  // Claude's share of the ceiling (core.CLAUDE_RESERVE; a test keeps the two equal). The reader acts only
  // while the shared count is below min(the service's readerCap, igt2_ceiling - CLAUDE_RESERVE).
  const CLAUDE_RESERVE = 80;
  // Captures in the first 30 s after a page load are that reload's inbox top; later ones are tagged 'page'
  // (a realtime refetch or a hand-opened thread), so they never move the service's reload horizon.
  const RELOAD_CAPTURE_MS = 30000;
  const PAGE_AT = Date.now();
  const GAP_MIN = 5000, GAP_SPREAD = 4000; // IGT's own spacing between any two IG actions
  const OPEN_WAIT_MS = 4500;
  const UNLOAD_GRACE_MS = 15000;
  const OUTBOX = 'crm_reader_outbox';
  const QUEUE_MAX = 300;
  const ACTIONS = ['reload', 'scroll', 'open', 'followers', 'likers', 'escroll'];
  // Phase 9: Coach's followers list and a post's "Liked by" list. Replies read passively, like threads: the
  // followers REST reply the page itself fetches, and its own likers graphql reply. Only username, full_name and
  // (likers) whether they follow her ever leave the page.
  const OWNER = 'coach_';
  const USER_RX = /^[a-z0-9._]{1,30}$/;
  const SHORTCODE_RX = /^[A-Za-z0-9_-]{5,40}$/;
  const FOLLOWERS_URL_RX = /\/api\/v1\/friendships\/\d+\/followers\//;
  const LIKERS_RX = /PolarisPostLikedByListDialogQuery/;
  // 2026-12-09: the likers reply comes when the post's likes link opens its dialog in the page (path stays /p/<code>/);
  // a direct load of /p/<code>/liked_by/ draws the list with no reply to read.
  const LIKED_BY_PATH_RX = /^\/(?:p|reel)\/([A-Za-z0-9_-]{5,40})(?:\/liked_by)?\/?$/;
  const PEOPLE_CHUNK = 100;
  // health() rules, identical to the snippet (a test compares them).
  const REDIRECT_RX = /^\/challenge\/|^\/accounts\/login|^\/accounts\/suspended|^\/checkpoint/;
  const BANNER_RX = /Try again later|Something went wrong|We restrict certain activity|Please wait a few minutes|temporarily blocked|unusual activity/i;
  const GRAPHQL_RX = /\/api\/graphql/;
  // During a likers action any graphql endpoint is read (2026-12-11 "engage jam": the likers list sometimes gave no
  // capture); a reply without likers_connection is dropped by parsePeople. likersRun also notes the query names seen,
  // so a jam says what Instagram did instead.
  const ANY_GQL_RX = /\/(?:api\/)?graphql(?:\/query)?\b/;
  const QUERY_NAME_RX = /([A-Z][A-Za-z0-9]{3,80}(?:Query|Mutation))/;
  let likersRun = null;
  function noteLikersReq(u, named) {
    if (!likersRun || likersRun.seen.length >= 8) return;
    const m = QUERY_NAME_RX.exec(named || '');
    likersRun.seen.push(m ? m[1] : String(u).replace(/^https?:\/\/[^/]+/, '').split('?')[0].slice(0, 40));
  }
  const THREAD_RX = /IGDThreadDetailQuery/;
  const FBID_RX = /^\d{5,25}$/;
  const READ_KEY_RX = /read|seen|unread/i;
  const TEXTY_KEY_RX = /text|body|snippet|preview|title|name/i;
  const NUMERIC_STRING_RX = /^\d{1,20}$/; // e.g. a timestamp_ms; never a word (could be a name or a message)

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const dublinDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin' }).format(new Date(Date.now()));

  // ---------- pure pieces ----------

  // read_fields: primitive-valued keys that look like read state, on the thread object and the
  // newest message node only (one level, no recursion). "thread" itself contains "read", so it
  // is stripped before matching; name/title/text-like keys are skipped, and only booleans, finite
  // numbers and purely numeric strings are kept, so no name or message text can get in.
  function pickRead(obj, prefix, out) {
    if (!obj || typeof obj !== 'object') return;
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      if (!READ_KEY_RX.test(k.replace(/thread/gi, '')) || TEXTY_KEY_RX.test(k)) continue;
      const t = typeof v;
      if (t === 'boolean' || (t === 'number' && Number.isFinite(v)) || (t === 'string' && NUMERIC_STRING_RX.test(v))) {
        out[prefix + k] = v;
      }
    }
  }

  function edgesOf(th) {
    const e = th && th.slide_messages && th.slide_messages.edges;
    return Array.isArray(e) ? e.filter((x) => x && x.node && typeof x.node === 'object') : [];
  }

  function newestNode(th) {
    let best = null;
    for (const e of edgesOf(th)) if (!best || Number(e.node.timestamp_ms) > Number(best.timestamp_ms)) best = e.node;
    return best;
  }

  function extractReadFields(th) {
    const out = {};
    if (!th || typeof th !== 'object') return out;
    pickRead(th, 'thread.', out);
    pickRead(newestNode(th), 'msg.', out);
    return out;
  }

  function parseJson(text) {
    let t = String(text == null ? '' : text).replace(/^\s*for\s*\(;;\);/, '');
    try { return JSON.parse(t); } catch (e) { /* streamed replies: one JSON object per line */ }
    for (const line of t.split('\n')) {
      if (!/^\s*\{/.test(line)) continue;
      try {
        const j = JSON.parse(line);
        if (j && j.data && j.data.get_slide_thread_nullable) return j;
      } catch (e) { /* next line */ }
    }
    return null;
  }

  const str = (v) => (v == null || v === '' ? null : String(v));

  // A followers or likers reply -> {list, users: [{username, full_name[, follows]}]} or null.
  function parsePeople(text) {
    const t = String(text == null ? '' : text).replace(/^\s*for\s*\(;;\);/, '');
    let j = null;
    try { j = JSON.parse(t); } catch (e) {
      for (const line of t.split('\n')) {
        if (!/likers_connection/.test(line)) continue;
        try { j = JSON.parse(line); break; } catch (e2) { /* next line */ }
      }
    }
    if (!j || typeof j !== 'object') return null;
    const name = (v) => (typeof v === 'string' ? v : '');
    // the profile picture the page already shows (a signed CDN link; the service keeps only CDN hosts)
    const pic = (u) => (typeof u.profile_pic_url === 'string' ? { pic: u.profile_pic_url } : {});
    if (Array.isArray(j.users)) {
      return { list: 'followers', users: j.users.filter((u) => u && typeof u.username === 'string').map((u) => ({ username: u.username, full_name: name(u.full_name), ...pic(u) })) };
    }
    const lc = j.data && j.data.fetch__XDTMediaDict && j.data.fetch__XDTMediaDict.likers_connection;
    if (lc && Array.isArray(lc.edges)) {
      const users = [];
      for (const e of lc.edges) {
        const n = e && e.node;
        if (!n || typeof n.username !== 'string') continue;
        users.push({ username: n.username, full_name: name(n.full_name), follows: !!(n.friendship_status && n.friendship_status.followed_by === true), ...pic(n) });
      }
      return { list: 'likers', users };
    }
    return null;
  }

  // IGDThreadDetailQuery reply text -> capture (no at/source yet) or null.
  function parseThreadPayload(text) {
    const j = parseJson(text);
    const slot = j && j.data && j.data.get_slide_thread_nullable;
    const th = slot && slot.as_ig_direct_thread;
    if (!th || typeof th !== 'object') return null;
    const me = th.viewer && th.viewer.interop_messaging_user_fbid;
    const msgs = edgesOf(th).map((e) => ({
      ts: +e.node.timestamp_ms,
      out: me != null && String(e.node.sender_fbid) === String(me),
      type: e.node.content_type,
      text: (e.node.content && e.node.content.text_body) || '',
    }));
    msgs.sort((a, b) => (b.ts || 0) - (a.ts || 0)); // newest first, stable for equal ts
    const fbid = str(th.thread_fbid) || str(th.id); // the /direct/t/<id>/ id; never thread_key
    return {
      username: (th.users && th.users[0] && th.users[0].username) || null,
      // Other participants (Coach not counted): 1 for a one-to-one thread. Ingest skips anything else.
      user_count: Array.isArray(th.users) ? th.users.length : 0,
      title: th.thread_title == null ? null : th.thread_title,
      thread_fbid: fbid,
      thread_key: str(th.thread_key),
      folder: th.system_folder == null ? null : th.system_folder,
      read_fields: extractReadFields(th),
      msgs,
      ids: [th.thread_key, th.thread_fbid, th.id, th.thread_id].filter(Boolean).map(String),
    };
  }

  function healthReason(pathname, text) {
    if (REDIRECT_RX.test(pathname)) return 'redirected to ' + pathname;
    const m = String(text || '').match(BANNER_RX);
    return m ? 'banner: ' + m[0] : null;
  }

  // Only system surfaces (alerts, dialogs, title), never message text: same as the snippet.
  function pageText() {
    return document.title + ' ' + [...document.querySelectorAll('[role="alert"], [role="alertdialog"], [role="dialog"]')]
      .map((e) => e.innerText || '').join(' ').slice(0, 5000);
  }

  // igt2_claude_until: ms timestamp written only by the snippet; read-only here. 0 if absent/junk.
  function claudeUntil() {
    let n = NaN;
    try { n = Number(localStorage.getItem(CLAUDE_LEASE_KEY)); } catch (e) { /* none */ }
    return Number.isFinite(n) ? n : 0;
  }

  function readCeiling() {
    let n = NaN;
    try { n = Number(localStorage.getItem(CEILING_KEY)); } catch (e) { /* default */ }
    return Number.isInteger(n) && n > 0 ? n : DEFAULT_CEILING;
  }

  // ---------- messaging to bridge.js ----------

  let bridgeReady = false;
  const outQ = [];
  function up(msg) {
    const m = Object.assign({ [TAG]: 1, dir: 'up' }, msg);
    if (!bridgeReady) { if (outQ.length < QUEUE_MAX) outQ.push(m); return; }
    window.postMessage(m, location.origin);
  }

  const visible = () => document.visibilityState === 'visible';

  // ---------- passive capture ----------

  let source = 'reload'; // what produced the captures that follow: a page load, a scroll, an open
  const cap = Array.isArray(window.__igtCap) ? window.__igtCap
    : (window.IGT && Array.isArray(window.IGT.cap) ? window.IGT.cap : []);
  window.__igtCap = cap;

  function keep(text) {
    try {
      const c = parseThreadPayload(text);
      if (!c) return;
      const at = Date.now();
      // Entry format the pasted IGT expects (ids[]), plus explicit thread_fbid/thread_key.
      cap.push({ at, username: c.username, title: c.title, ids: c.ids, thread_fbid: c.thread_fbid, thread_key: c.thread_key,
        folder: c.folder, msgs: c.msgs, read_fields: c.read_fields });
      if (!c.thread_fbid || !FBID_RX.test(c.thread_fbid)) return;
      const src = source === 'reload' && at - PAGE_AT > RELOAD_CAPTURE_MS ? 'page' : source;
      up({ kind: 'capture', capture: { at, source: src, page_at: PAGE_AT, username: c.username, user_count: c.user_count,
        title: c.title, thread_fbid: c.thread_fbid, thread_key: c.thread_key, folder: c.folder, read_fields: c.read_fields,
        msgs: c.msgs } });
    } catch (e) { /* never break the page */ }
  }

  // Followers only on her own profile, likers only on a post page (/p/<code>/ or its liked_by): never someone else's lists.
  function keepPeople(text) {
    try {
      const p = parsePeople(text);
      if (!p || !p.users.length) return;
      const path = location.pathname;
      let shortcode = null;
      if (p.list === 'followers' && path.indexOf('/' + OWNER + '/') !== 0) return;
      if (p.list === 'likers') { const m = LIKED_BY_PATH_RX.exec(path); if (!m) return; shortcode = m[1]; if (likersRun && likersRun.target === shortcode) likersRun.got = true; }
      const src = source === 'escroll' ? 'scroll' : 'nav';
      for (let i = 0; i < p.users.length; i += PEOPLE_CHUNK) {
        const people = { list: p.list, source: src, users: p.users.slice(i, i + PEOPLE_CHUNK) };
        if (shortcode) people.shortcode = shortcode;
        up({ kind: 'people', people });
      }
    } catch (e) { /* never break the page */ }
  }

  function bodyText(b) {
    if (typeof b === 'string') return b;
    try { if (typeof URLSearchParams !== 'undefined' && b instanceof URLSearchParams) return b.toString(); } catch (e) { /* ignore */ }
    try { if (typeof FormData !== 'undefined' && b instanceof FormData) return String(b.get('fb_api_req_friendly_name') || ''); } catch (e) { /* ignore */ }
    return '';
  }
  function headerName(h) {
    try {
      if (!h) return '';
      if (typeof h.get === 'function') return String(h.get('x-fb-friendly-name') || '');
      return String(h['x-fb-friendly-name'] || h['X-FB-Friendly-Name'] || '');
    } catch (e) { return ''; }
  }

  if (!window.__igtHooked) {
    window.__igtHooked = true;
    const of = window.fetch;
    if (typeof of === 'function') {
      window.fetch = function (i, o) {
        const p = of.apply(this, arguments);
        try {
          const u = typeof i === 'string' ? i : (i && i.url) || String(i);
          const named = bodyText(o && o.body) + ' ' + headerName(o && o.headers) + ' ' + headerName(i && i.headers);
          if (likersRun && ANY_GQL_RX.test(u)) noteLikersReq(u, named);
          if (GRAPHQL_RX.test(u) && THREAD_RX.test(named)) {
            p.then((r) => r.clone().text()).then(keep, () => {});
          } else if (FOLLOWERS_URL_RX.test(u) || (GRAPHQL_RX.test(u) && LIKERS_RX.test(named)) || (likersRun && ANY_GQL_RX.test(u))) {
            p.then((r) => r.clone().text()).then(keepPeople, () => {});
          }
        } catch (e) { /* ignore */ }
        return p;
      };
    }
    const X = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
    if (X) {
      const oo = X.open, os = X.send, oh = X.setRequestHeader;
      X.open = function (m, u) { this.__crmU = u; this.__crmN = ''; return oo.apply(this, arguments); };
      if (oh) {
        X.setRequestHeader = function (k, v) {
          try { if (/^x-fb-friendly-name$/i.test(k)) this.__crmN = String(v); } catch (e) { /* ignore */ }
          return oh.apply(this, arguments);
        };
      }
      X.send = function (b) {
        try {
          const u = String(this.__crmU || '');
          const named = bodyText(b) + ' ' + (this.__crmN || '');
          if (likersRun && ANY_GQL_RX.test(u)) noteLikersReq(u, named);
          const people = FOLLOWERS_URL_RX.test(u) || (GRAPHQL_RX.test(u) && LIKERS_RX.test(named)) || (!!likersRun && ANY_GQL_RX.test(u) && !THREAD_RX.test(named));
          if (people || (GRAPHQL_RX.test(u) && THREAD_RX.test(named))) {
            const x = this;
            const fn = people ? keepPeople : keep;
            x.addEventListener('load', () => {
              try {
                // responseText throws unless responseType is '' or 'text'.
                const rt = x.responseType || '';
                if (rt === 'json') fn(JSON.stringify(x.response));
                else if (rt === 'text' || rt === '') fn(x.responseText);
              } catch (e) { /* ignore */ }
            });
          }
        } catch (e) { /* ignore */ }
        return os.apply(this, arguments);
      };
    }
  }

  // ---------- the shared limiter ----------

  const fresh0 = () => ({ calls: 0, profile: 0, api: 0, dom: 0, apiTripped: null, domTripped: null, last: 0, emptyRun: 0 });
  // null = unreadable (corrupt JSON or storage blocked): refuse to act rather than reset the count.
  function loadState(key) {
    try {
      const raw = localStorage.getItem(key);
      if (raw == null) return fresh0();
      const x = JSON.parse(raw);
      return x && typeof x === 'object' ? Object.assign(fresh0(), x) : null;
    } catch (e) { return null; }
  }
  function persist(key, s) {
    try { localStorage.setItem(key, JSON.stringify(s)); return true; } catch (e) { return false; }
  }
  const stamp = (s, why) => why + ' (action ' + s.calls + ', ' + new Date(Date.now()).toISOString() + ')';
  function trip(key, s, why) { s.domTripped = stamp(s, why); persist(key, s); return s.domTripped; }

  // Breaker stamps in today's and yesterday's records (Dublin days), whoever wrote them: the service records a
  // trip the reader did not see itself (Claude's IGT, another tab). Read-only; an unreadable record is skipped.
  function tripStamps() {
    const out = [];
    const today = dublinDay();
    const p = today.split('-').map(Number);
    const yesterday = new Date(Date.UTC(p[0], p[1] - 1, p[2]) - 86400000).toISOString().slice(0, 10);
    for (const date of [yesterday, today]) {
      let x = null;
      try { const raw = localStorage.getItem(STATE_PREFIX + date); x = raw == null ? null : JSON.parse(raw); } catch (e) { x = null; }
      if (!x || typeof x !== 'object') continue;
      const dom = typeof x.domTripped === 'string' && x.domTripped ? x.domTripped.slice(0, 200) : null;
      const api = typeof x.apiTripped === 'string' && x.apiTripped ? x.apiTripped.slice(0, 200) : null;
      if (dom || api) out.push({ date, dom, api });
    }
    return out;
  }

  function scrollable(n) {
    try {
      return n && n.scrollHeight > n.clientHeight + 10 && /(auto|scroll)/.test(getComputedStyle(n).overflowY || '');
    } catch (e) { return false; }
  }
  // The inbox thread list: the labelled list (or its scrollable ancestor), else the scrollable
  // column on the left with the most thread rows.
  function findThreadList() {
    const lab = document.querySelector('[aria-label="Thread list"]') || document.querySelector('[aria-label*="thread list" i]');
    for (let n = lab, i = 0; n && i < 10; n = n.parentElement, i++) if (scrollable(n)) return n;
    let best = null, bestRows = 2;
    try {
      for (const n of document.querySelectorAll('div')) {
        if (!scrollable(n)) continue;
        const r = n.getBoundingClientRect();
        if (r.left > window.innerWidth * 0.5 || r.width > window.innerWidth * 0.6) continue;
        const rows = n.querySelectorAll('[role="listitem"], [role="button"], a[href*="/direct/t/"]').length;
        if (rows > bestRows) { best = n; bestRows = rows; }
      }
    } catch (e) { /* none */ }
    return best;
  }

  async function scrollStep(list) {
    const ticks = 3 + Math.floor(Math.random() * 3); // 3-5 wheel ticks, never a big jump
    for (let i = 0; i < ticks; i++) {
      list.scrollBy(0, 90 + Math.floor(Math.random() * 30));
      if (i < ticks - 1) await sleep(120 + Math.random() * 180);
    }
  }

  // Empty-pane check, as IGT.open does it.
  function paneOk() {
    const box = document.querySelector('div[role="textbox"]');
    const main = document.querySelector('main') || document.querySelector('div[role="main"]');
    return !!(box && main && (main.innerText || '').trim().length > 40);
  }

  // Likers (2026-12-09): open the post in the page, then its likes link, as a person does; the dialog's reply is read.
  // Likers (2026-12-12): a full load of the post, then its likes link once the fresh page is up. An in-page open
  // (pushState) let Instagram show a list it already had in memory with no request at all ("dialog open, seen: none"),
  // so nothing could be captured. The load and the click are one counted action, as a person opening the post.
  const LIKERS_CLICK = 'crm_likers_click';
  function doLikers(target) {
    try { sessionStorage.setItem(LIKERS_CLICK, JSON.stringify({ target, at: Date.now() })); } catch (e) {
      return { acted: false, kind: 'likers', reason: 'error', detail: 'session storage unavailable' };
    }
    return doReload('likers', '/p/' + target + '/');
  }
  // After that load: click the likes link (no new count). A miss is left to the service's jam check.
  async function likersAfterLoad() {
    let p = null;
    try { p = JSON.parse(sessionStorage.getItem(LIKERS_CLICK) || 'null'); sessionStorage.removeItem(LIKERS_CLICK); } catch (e) { p = null; }
    if (!p || !SHORTCODE_RX.test(String(p.target)) || !(Date.now() - p.at < 60000) || location.pathname !== '/p/' + p.target + '/') return;
    likersRun = { target: p.target, got: false, seen: [] };
    try {
      let link = null;
      for (let i = 0; i < 20 && !link; i++) { await sleep(500); link = document.querySelector('a[href="/p/' + p.target + '/liked_by/"]'); }
      if (!link) return;
      await sleep(700 + Math.floor(Math.random() * 1300));
      likersRun.seen = [];
      link.click();
      await sleep(OPEN_WAIT_MS + 3000);
    } finally { likersRun = null; }
  }

  async function doOpen(key, id) {
    history.pushState({}, '', '/direct/t/' + id + '/');
    dispatchEvent(new PopStateEvent('popstate'));
    await sleep(OPEN_WAIT_MS);
    // Re-read: IGT.ok()/empty() write without the lock. Absent -> fresh (loadState); unreadable -> write
    // nothing, so today's calls and any trip can never be overwritten.
    const s = loadState(key);
    if (!s) return { acted: true, kind: 'open', ok: false, error: 'igt2 state unreadable after open' };
    const why = healthReason(location.pathname, pageText());
    if (why) return { acted: true, kind: 'open', ok: false, trip: trip(key, s, why) };
    const ok = paneOk();
    if (ok) { s.emptyRun = 0; persist(key, s); return { acted: true, kind: 'open', ok: true }; }
    s.emptyRun++;
    persist(key, s);
    if (s.emptyRun >= 2) return { acted: true, kind: 'open', ok: false, trip: trip(key, s, '2 empty thread panes in a row, last ' + id) };
    return { acted: true, kind: 'open', ok: false };
  }

  // The followers list opens from a link on her profile (its href is "#"), so the followers action loads the
  // profile and the next page clicks that link: one counted action. Inside a dialog, escroll scrolls the list.
  function findDialogList() {
    const d = document.querySelector('[role="dialog"]');
    if (!d) return null;
    try { for (const n of d.querySelectorAll('div')) if (scrollable(n)) return n; } catch (e) { /* none */ }
    return null;
  }
  // Edgar 2026-12-06: new followers come from the Notifications side pane (the heart in the left bar), "Follows"
  // tab. Each "started following you" row has a button: "Follow Back" (she does not follow them) or "Following"
  // (she does); "Follow" buttons are suggestions. The row's age ("12h", "6d", "Nov 29") gives when they followed.
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const UNIT_MS = { s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000 };
  function followedAt(text, now) {
    const t = String(text).split('started following you')[1] || '';
    const r = /(?:^|\s)(\d{1,3})([smhdw])(?=\s|$)/.exec(t);
    if (r) return now - Number(r[1]) * UNIT_MS[r[2]];
    const d = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2})(?:, (\d{4}))?\b/.exec(t);
    if (!d) return null;
    const at = (y) => new Date(y, MONTHS.indexOf(d[1]), Number(d[2]), 12).getTime();
    const y = d[3] ? Number(d[3]) : new Date(now).getFullYear();
    return !d[3] && at(y) > now ? at(y - 1) : at(y);
  }
  function readFollowRows() {
    const users = [];
    const seen = new Set();
    const now = Date.now();
    for (const b of document.querySelectorAll('button')) {
      const label = String(b.innerText || '').trim();
      if (label !== 'Follow Back' && label !== 'Following') continue;
      let r = b.parentElement;
      for (let i = 0; r && i < 3 && !/started following you/.test(r.innerText || ''); i++) r = r.parentElement;
      // one row only: a container holding several rows would pin the wrong username
      if (!r || (String(r.innerText || '').match(/started following you/g) || []).length !== 1) continue;
      const a = r.querySelector('a[href^="/"]');
      const m = a && /^\/([a-z0-9._]{1,30})\/$/.exec(String(a.getAttribute('href') || ''));
      if (!m || seen.has(m[1])) continue;
      seen.add(m[1]);
      const u = { username: m[1], full_name: '', follows: label === 'Following' };
      const at = followedAt(r.innerText, now);
      if (Number.isFinite(at)) u.followed_at = at;
      const img = r.querySelector('img[src^="https://"]');
      if (img) u.pic = img.getAttribute('src');
      users.push(u);
    }
    return users;
  }
  const followsTab = () => {
    try { for (const t of document.querySelectorAll('[role="tab"]')) if (String(t.innerText || '').trim() === 'Follows') return t; } catch (e) { /* none */ }
    return null;
  };
  async function readFollowsPane() {
    let tab = followsTab();
    if (!tab) { // the pane is closed: the heart opens it (clicking it with the pane open would close it)
      let bell = null;
      try { for (const a of document.querySelectorAll('a')) if (a.querySelector('svg[aria-label="Notifications"]')) { bell = a; break; } } catch (e) { /* none */ }
      if (!bell) return { acted: true, kind: 'followers', ok: false, reason: 'no notifications button' };
      bell.click();
      for (let i = 0; i < 20 && !(tab = followsTab()); i++) await sleep(500);
      if (!tab) return { acted: true, kind: 'followers', ok: false, reason: 'no follows tab' };
    }
    tab.click();
    let users = [];
    for (let i = 0; i < 20 && !users.length; i++) { await sleep(500); users = readFollowRows(); }
    for (let i = 0; i < users.length; i += PEOPLE_CHUNK) up({ kind: 'people', people: { list: 'followers', source: 'nav', users: users.slice(i, i + PEOPLE_CHUNK) } });
    // No rows: say what the page looked like, so the daily jam can be traced (logged once an hour by the service worker).
    if (!users.length) {
      let buttons = 0;
      try { for (const b of document.querySelectorAll('button')) if (/^(Follow Back|Following)$/.test(String(b.innerText || '').trim())) buttons += 1; } catch (e) { /* none */ }
      return { acted: true, kind: 'followers', rows: 0, error: `follows pane empty (page ${document.visibilityState}, ${buttons} follow buttons, ${String(document.body && document.body.innerText || '').includes('started following you') ? 'rows text' : 'no rows text'})` };
    }
    return { acted: true, kind: 'followers', rows: users.length };
  }

  async function doReload(kind = 'reload', url = '/direct/inbox/') {
    const res = { acted: true, kind };
    let boxed = false;
    try { sessionStorage.setItem(OUTBOX, JSON.stringify(res)); boxed = true; } catch (e) { /* post directly */ }
    if (!boxed) up({ kind: 'result', result: res });
    location.assign(url);
    // Keep the lock until the page unloads. If it somehow does not, report from here.
    await sleep(UNLOAD_GRACE_MS);
    if (boxed) {
      let still = null;
      try { still = sessionStorage.getItem(OUTBOX); sessionStorage.removeItem(OUTBOX); } catch (e) { /* ignore */ }
      if (still) up({ kind: 'result', result: res });
    }
    return Object.assign({ viaOutbox: true }, res);
  }

  let acting = false;
  async function act(cmd) {
    const kind = cmd && cmd.action;
    const no = (reason, detail) => (detail === undefined ? { acted: false, kind, reason } : { acted: false, kind, reason, detail });
    if (!ACTIONS.includes(kind)) return no('error', 'unknown action');
    const id = String(cmd.threadId == null ? '' : cmd.threadId);
    if (kind === 'open' && !FBID_RX.test(id)) return no('error', 'bad thread id');
    const target = String(cmd.target == null ? '' : cmd.target);
    if (kind === 'followers' && !USER_RX.test(target)) return no('error', 'bad target');
    if (kind === 'likers' && !SHORTCODE_RX.test(target)) return no('error', 'bad target');
    if (acting) return no('busy');
    acting = true;
    try {
      return await navigator.locks.request(LOCK, async () => {
        const key = STATE_PREFIX + dublinDay();
        const s = loadState(key);
        if (!s) return no('error', 'igt2 state unreadable');
        if (s.domTripped) return no('tripped', s.domTripped);
        // Claude's pasted IGT renews this lease on every action: stand aside while it is live.
        const lease = claudeUntil();
        if (lease > Date.now()) return no('yield', lease);
        const ceiling = readCeiling();
        if (s.calls >= ceiling) return no('budget', s.calls + '/' + ceiling);
        // The reader's share: fail closed without a valid readerCap from the service, and never past
        // ceiling - CLAUDE_RESERVE, so Claude's IGT always has its reserve under the ceiling it reads.
        const given = cmd.readerCap;
        if (!Number.isInteger(given) || given < 0) return no('error', 'no reader cap');
        const cap = Math.min(given, ceiling - CLAUDE_RESERVE);
        if (s.calls >= cap) return no('budget', s.calls + '/' + Math.max(0, cap) + ' (reader share)');
        const why = healthReason(location.pathname, pageText());
        if (why) return no('trip', trip(key, s, why));
        const wait = s.last + GAP_MIN + Math.random() * GAP_SPREAD - Date.now();
        if (wait > 0) await sleep(wait);
            const list = kind === 'scroll' ? findThreadList() : null;
        if (kind === 'scroll' && !list) return no('error', 'thread list not found');
        const dlist = kind === 'escroll' ? findDialogList() : null;
        if (kind === 'escroll' && !dlist) return no('error', 'list not found');
        // Count first: a reload navigates away.
        s.calls++; s.dom++; s.last = Date.now();
        if (!persist(key, s)) return no('error', 'igt2 state not writable');
        source = kind;
        if (kind === 'reload') return doReload();
        if (kind === 'scroll') { await scrollStep(list); return { acted: true, kind }; }
        if (kind === 'escroll') { await scrollStep(dlist); return { acted: true, kind }; }
        if (kind === 'followers') return await readFollowsPane();
        if (kind === 'likers') return doLikers(target);
        return doOpen(key, id);
      });
    } catch (e) {
      return no('error', 'action failed: ' + String((e && e.message) || e).slice(0, 120));
    } finally {
      acting = false;
    }
  }

  function onReady() {
    bridgeReady = true;
    let boxed = null;
    try { boxed = sessionStorage.getItem(OUTBOX); if (boxed) sessionStorage.removeItem(OUTBOX); } catch (e) { boxed = null; }
    if (boxed) { try { up({ kind: 'result', result: JSON.parse(boxed) }); } catch (e) { /* ignore */ } }
    while (outQ.length) window.postMessage(outQ.shift(), location.origin);
    likersAfterLoad().catch(() => {});
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    const d = e.data;
    if (!d || d[TAG] !== 1 || d.dir !== 'down') return;
    if (d.kind === 'ready') return onReady();
    if (d.kind === 'status') {
      // today's shared igt2 count (Claude's actions included), so the service paces on what is really spent;
      // null when the record is unreadable (the service then paces on the reader's own count)
      const day = dublinDay();
      const s = loadState(STATE_PREFIX + day);
      return up({ kind: 'reply', reqId: d.reqId, reply: { visible: visible(), path: location.pathname, trips: tripStamps(),
        day, calls: s && Number.isInteger(s.calls) ? s.calls : null } });
    }
    if (d.kind === 'ceiling') {
      if (Number.isInteger(d.value) && d.value > 0) { try { localStorage.setItem(CEILING_KEY, String(d.value)); } catch (e) { /* ignore */ } }
      return up({ kind: 'reply', reqId: d.reqId, reply: { ok: true } });
    }
    if (d.kind === 'act') {
      up({ kind: 'reply', reqId: d.reqId, reply: { accepted: true } });
      act({ action: d.action, threadId: d.threadId, readerCap: d.readerCap, target: d.target }).then((res) => {
        if (res && !res.viaOutbox) up({ kind: 'result', result: res });
      });
    }
  });

  up({ kind: 'vis', visible: visible() });
  document.addEventListener('visibilitychange', () => up({ kind: 'vis', visible: visible() }));

  if (window.__readerTest && typeof window.__readerTest === 'object') {
    Object.assign(window.__readerTest, {
      parseThreadPayload, parsePeople, extractReadFields, healthReason, readCeiling, act, tripStamps, REDIRECT_RX, BANNER_RX, CLAUDE_RESERVE,
    });
  }
})();
