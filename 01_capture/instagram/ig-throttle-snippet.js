// In-page rate limiter for instagram.com (v2, 2026-10-15). Paste this into the IG tab with
// javascript_tool BEFORE any IG traffic, and route every call through it. Re-paste after every
// full page load (navigate() wipes window state; state itself persists in localStorage per
// Dublin day, so the counts carry over).
//
// History: on 2026-10-06 the hot-list crawl made ~1,000 REST calls in one session, some at 6
// concurrent. From 10-07 every /api/v1/direct_v2/ endpoint returned 404 HTML and users/<pk>/info/
// returned 429. On 2026-10-15 a network capture of the official web inbox showed it makes ZERO
// direct_v2 calls: it uses POST /api/graphql (IGDThreadDetailQuery etc.) and a websocket. So
// direct_v2 is not a "flagged source" we can swap out - Instagram's web client no longer uses
// it. Replaying it (or spoofing another app-id / user-agent to reach it) is what makes traffic
// look scripted on Coach's real business account. It is now hard-blocked below.
//
// The new source: open threads the way a person would (IGT.open, paced, in-SPA) and let the
// page fetch them itself. A passive hook records the page's own /api/graphql
// IGDThreadDetailQuery reply (IGT.cap, and IGT.open(...).thread): real username, exact
// timestamps, inbound/outbound, text. Zero extra requests. Verified 2026-10-15 on
// lead_example2 (20 messages). It returns the newest 20 only, and a thread already in the page
// cache may not refetch, so the DOM reader stays the fallback. The inbox LIST cannot be crawled
// any more: its pagination was stuck at ~17 minutes back on 10-15 in the official UI too. Reach
// older threads by stored thread_url, not by scrolling.
//
// Shared with the reader extension (Phase 3, 2026-11-28): 01_capture/instagram/reader-extension
// runs in the same Chrome profile and does its own paced actions (inbox reload, one list scroll
// step, in-SPA thread open). It takes the SAME 'igt2' lock and counts into the SAME
// igt2_state_<Dublin day> record, so this snippet and the reader draw from one daily budget and
// see each other's breaker trips. The daily ceiling is localStorage['igt2_ceiling'] (written by
// the extension from the reader service's ramp: 200/300/400), read live before every action; if
// it is absent or not a positive integer it is 120 (the service writes 280/380/480 since Phase 9). When the extension is installed its hook is
// already in place (window.__igtHooked) and its captures sit in window.__igtCap, so this
// snippet skips its own hook and IGT.cap / IGT.open(...).thread read the extension's captures.
//
// Rules enforced:
//   - One call at a time (serial lock). Never concurrent.
//   - 5-9s randomised gap between actions, 90s pause every 20.
//   - Per Dublin day: igt2_ceiling actions total (120 if unset), 15 of them profile-page lookups.
//   - Blocked outright: /api/v1/direct_v2/*, /users/<pk>/info/, web_profile_info, any graphql
//     replay. IGT.get only allows the small allow-list in ALLOW.
//   - Separate breakers. API: first 429 / 4xx / 5xx / non-JSON trips it. DOM: a redirect to
//     /challenge/ or /accounts/login, a "Try again later" / "Something went wrong" banner, or two
//     empty thread panes in a row trips it. Either breaker stays tripped for the rest of the
//     Dublin day, across reloads. Never reset it. Stop all IG traffic and tell the user.
//   - A tripped DOM breaker also blocks the API (the account is in trouble). A tripped API breaker
//     does not block the DOM (the 10-08 design gap).
//   - Fail closed: if the day's record is present but unreadable, it is never overwritten and every
//     action is refused until it reads again.
//   - The paste and every counted action set igt2_claude_until (now + 10 min): the reader extension
//     stands aside while it is live.
//
// Usage:
//   await IGT.open('<thread id from /direct/t/<id>/>')  // paced SPA open; returns {ok, header}
//   await IGT.pace('scroll')  ; <one 3-5 tick scroll>   // every inbox-list scroll step counts
//   await IGT.profile('username')                        // paced profile-page og:title check
//   await IGT.get('/api/v1/media/<id>/comments/')        // allow-listed REST only
//   IGT.cap                                              // passively captured thread payloads
//   IGT.stats()
(() => {
  // The Dublin day (and so the state key) is recomputed on every reload(), so a session that runs
  // past Dublin midnight counts into, and trips, the new day's record, as the reader extension does.
  const dayNow = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin' }).format(new Date(Date.now()));
  let day = dayNow();
  let KEY = 'igt2_state_' + day;
  // Daily ceiling shared with the reader extension, read live (the extension updates it).
  const DEFAULT_BUDGET = 120;
  const BUDGET = () => { let n = NaN; try { n = Number(localStorage.getItem('igt2_ceiling')); } catch (e) {} return Number.isInteger(n) && n > 0 ? n : DEFAULT_BUDGET; };
  const PROFILE_BUDGET = 15, PAUSE_EVERY = 20, PAUSE_MS = 90000;
  const GAP_MIN = 5000, GAP_SPREAD = 4000;
  const BLOCK = [/\/direct_v2\//, /\/users\/\d+\/info\//, /web_profile_info/, /\/api\/graphql/, /\/graphql\/query/];
  const ALLOW = [/^\/api\/v1\/media\/\d+(_\d+)?\/(comments|likers)\//, /^\/api\/v1\/media\/\d+(_\d+)?\/comments\/\d+\/child_comments\//];
  // {x} a readable record, {absent} none yet, {bad} present but unreadable (corrupt JSON, storage blocked).
  const read = () => {
    let raw;
    try { raw = localStorage.getItem(KEY); } catch (e) { return { bad: true }; }
    if (raw == null) return { absent: true };
    try { const x = JSON.parse(raw); return x && typeof x === 'object' ? { x } : { bad: true }; } catch (e) { return { bad: true }; }
  };
  const fresh0 = () => ({ calls: 0, profile: 0, api: 0, dom: 0, apiTripped: null, domTripped: null, last: 0, emptyRun: 0 });
  // Fail closed, like the reader extension: an unreadable record of the day is never overwritten (that would reset
  // the shared count and could erase a trip), and every action is refused while it stays unreadable.
  let bad = false;
  const r0 = read();
  bad = !!r0.bad;
  const s = Object.assign(fresh0(), r0.x || {});
  const persist = () => { if (bad) return; try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) {} };
  // Re-read shared state from localStorage so other tabs' counts, gaps and trips are honoured. On a new
  // Dublin day, switch to that day's record (fresh if absent); yesterday's counts and trips stay behind.
  const reload = () => {
    const d = dayNow();
    if (d !== day) {
      day = d; KEY = 'igt2_state_' + d;
      const r = read();
      for (const k of Object.keys(s)) delete s[k];
      Object.assign(s, fresh0(), r.x || {});
      bad = !!r.bad;
      if (r.absent) persist();
      return;
    }
    const r = read();
    if (r.x) { Object.assign(s, r.x); bad = false; } else if (r.bad) bad = true;
  };
  persist();
  // Pasting means Claude is about to drive this tab: take the 10-min lease now, so the reader extension stands
  // aside before the first counted action (each counted action renews it).
  try { localStorage.setItem('igt2_claude_until', String(Date.now() + 600000)); } catch (e) {}
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const stamp = why => why + ' (action ' + s.calls + ', ' + new Date().toISOString() + ')';
  const tripApi = why => { s.apiTripped = stamp(why); persist(); throw new Error('IGT API breaker tripped: ' + s.apiTripped); };
  const tripDom = why => { s.domTripped = stamp(why); persist(); throw new Error('IGT DOM breaker tripped: ' + s.domTripped); };

  // Serial lock across ALL tabs on instagram.com (navigator.locks is origin-wide), so two tabs or
  // two agents can never run IG actions at the same time or overwrite each other's counts. State is
  // reloaded inside the lock before every action.
  const serial = fn => navigator.locks.request('igt2', async () => { reload(); return fn(); });

  const guard = (kind, isProfile) => {
    if (bad) throw new Error('IGT state ' + KEY + ' is unreadable; refusing to act (fail closed). Do not delete it; tell the user.');
    if (s.domTripped) throw new Error('IGT DOM breaker tripped: ' + s.domTripped);
    if (kind === 'api' && s.apiTripped) throw new Error('IGT API breaker tripped: ' + s.apiTripped);
    const budget = BUDGET();
    if (s.calls >= budget) throw new Error('IGT daily budget spent (' + budget + '). Stop and resume tomorrow.');
    if (isProfile && s.profile >= PROFILE_BUDGET) throw new Error('IGT profile budget spent (' + PROFILE_BUDGET + ')');
  };
  async function gap() {
    const wait = s.last + GAP_MIN + Math.random() * GAP_SPREAD - Date.now();
    if (wait > 0) await sleep(wait);
    if (s.calls && s.calls % PAUSE_EVERY === 0) await sleep(PAUSE_MS);
  }
  // Every counted action (inside the lock) also renews a 10-min lease that makes the reader
  // extension stand aside while Claude drives this tab. Only this snippet writes it.
  const count = (kind, isProfile) => { s.calls++; s[kind]++; if (isProfile) s.profile++; s.last = Date.now(); persist(); try { localStorage.setItem('igt2_claude_until', String(Date.now() + 600000)); } catch (e) {} };

  // Page-health check: anything that looks like Instagram pushing back trips the DOM breaker.
  function health() {
    const p = location.pathname;
    if (/^\/challenge\/|^\/accounts\/login|^\/accounts\/suspended|^\/checkpoint/.test(p)) tripDom('redirected to ' + p);
    // Only system surfaces (alerts, dialogs, title), never message text or aria-live regions: a
    // lead can type "something went wrong" in a DM.
    const txt = document.title + ' ' + [...document.querySelectorAll('[role="alert"], [role="alertdialog"], [role="dialog"]')]
      .map(e => e.innerText || '').join(' ').slice(0, 5000);
    const m = txt.match(/Try again later|Something went wrong|We restrict certain activity|Please wait a few minutes|temporarily blocked|unusual activity/i);
    if (m) tripDom('banner: ' + m[0]);
  }

  // Passive capture of the page's own graphql thread payloads. Installed once per page load, by
  // the reader extension (window.__igtHooked + window.__igtCap) or, without it, here.
  const cap = Array.isArray(window.__igtCap) ? window.__igtCap : (window.IGT && window.IGT.cap ? window.IGT.cap : []);
  if (!window.__igtHooked) {
    window.__igtHooked = true;
    window.__igtCap = cap;
    const keep = t => {
      try {
        const th = JSON.parse(t).data.get_slide_thread_nullable.as_ig_direct_thread;
        if (!th) return;
        const me = th.viewer && th.viewer.interop_messaging_user_fbid;
        cap.push({
          at: Date.now(), username: th.users && th.users[0] && th.users[0].username, title: th.thread_title,
          ids: [th.thread_key, th.thread_fbid, th.id, th.thread_id].filter(Boolean).map(String), folder: th.system_folder,
          // The /direct/t/<id>/ id is thread_fbid (falls back to id); thread_key is a different number.
          thread_fbid: String(th.thread_fbid || th.id || ''), thread_key: th.thread_key == null ? null : String(th.thread_key),
          msgs: ((th.slide_messages && th.slide_messages.edges) || []).map(e => ({
            ts: +e.node.timestamp_ms, out: e.node.sender_fbid === me, type: e.node.content_type,
            text: (e.node.content && e.node.content.text_body) || '' }))
        });
      } catch (e) {}
    };
    const isThread = b => typeof b === 'string' && /IGDThreadDetailQuery/.test(b);
    const of = window.fetch;
    window.fetch = async function (i, o) {
      const r = await of.apply(this, arguments);
      try { const u = typeof i === 'string' ? i : i.url; if (/\/api\/graphql/.test(u) && isThread(o && o.body)) r.clone().text().then(keep); } catch (e) {}
      return r;
    };
    const oo = XMLHttpRequest.prototype.open, os = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (m, u) { this.__u = u; return oo.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function (b) {
      try { if (/\/api\/graphql/.test(this.__u || '') && isThread(b)) this.addEventListener('load', () => keep(this.responseText)); } catch (e) {}
      return os.apply(this, arguments);
    };
  }

  const csrf = (document.cookie.match(/csrftoken=([^;]+)/) || [])[1] || '';
  const H = { 'x-ig-app-id': '936619743392459', 'x-csrftoken': csrf };

  window.IGT = {
    get day() { return day; }, cap,
    // Re-reads shared state first, so actions by the reader extension or another tab show up.
    stats: () => (reload(), { day, ...s, budget: BUDGET(), budgetLeft: BUDGET() - s.calls, profileLeft: PROFILE_BUDGET - s.profile, captured: cap.length }),

    // Allow-listed REST only. direct_v2, profile info and graphql replay are refused.
    get: url => serial(async () => {
      const path = url.replace(/^https:\/\/www\.instagram\.com/, '');
      if (BLOCK.some(rx => rx.test(path))) throw new Error('IGT refused: ' + path.split('?')[0] + ' is blocked (see snippet header). Use IGT.open / IGT.profile.');
      if (!ALLOW.some(rx => rx.test(path))) throw new Error('IGT refused: ' + path.split('?')[0] + ' is not on the allow-list.');
      guard('api', false); health(); await gap();
      count('api', false);
      const r = await fetch(path, { headers: H, credentials: 'include' });
      const t = await r.text();
      if (r.status === 429 || r.status >= 400 || t[0] !== '{') tripApi(r.status + ' ' + (t[0] === '{' ? 'json' : 'html') + ' ' + path.split('?')[0]);
      return JSON.parse(t);
    }),

    // Profile check through the public profile page (og:title), the same page a person loads.
    profile: username => serial(async () => {
      guard('dom', true); health(); await gap();
      count('dom', true);
      const r = await fetch('/' + encodeURIComponent(username) + '/', { credentials: 'include' });
      if (r.status === 429 || r.status >= 500) tripDom('profile page ' + r.status + ' ' + username);
      const t = await r.text();
      if (/\/accounts\/login|\/challenge\//.test(r.url)) tripDom('profile page redirected to ' + r.url);
      const og = (t.match(/<meta property="og:title" content="([^"]*)"/) || [])[1] || null;
      const pk = (t.match(/"profile_id":"(\d+)"/) || [])[1] || null;
      // Bio start + follower counts, from the same page (no extra request). Used for fit checks.
      const desc = (t.match(/<meta property="og:description" content="([^"]*)"/) || [])[1] || null;
      return { username, status: r.status, og, pk, desc, exists: !!(og || pk) };
    }),

    // Paced open of one thread, in-SPA (keeps window state and this limiter alive).
    open: threadId => serial(async () => {
      guard('dom', false); health(); await gap();
      count('dom', false);
      const before = cap.length;
      history.pushState({}, '', '/direct/t/' + threadId + '/');
      dispatchEvent(new PopStateEvent('popstate'));
      await sleep(4500);
      health();
      const box = document.querySelector('div[role="textbox"]');
      const main = document.querySelector('main') || document.querySelector('div[role="main"]');
      const okPane = !!(box && main && main.innerText.trim().length > 40);
      if (okPane) { s.emptyRun = 0; persist(); }
      else { s.emptyRun++; persist(); if (s.emptyRun >= 2) tripDom('2 empty thread panes in a row, last ' + threadId); }
      // The page's own IGDThreadDetailQuery for THIS thread, if it fired (newest 20 messages,
      // newest first, exact UTC ms, out=true for Coach). Matched strictly on id: the URL id is the
      // thread_fbid (verified on lead_example2), but realtime pushes for other threads land in the
      // same window, so never take "the biggest capture". null = not refetched (cache): DOM reader.
      const id = String(threadId);
      // Tolerant of entries without ids[] (another capture shape) or junk: one bad entry must not
      // throw after the action was already counted.
      const idsOf = c => (Array.isArray(c.ids) ? c.ids : [c.thread_fbid, c.thread_key]).filter(x => x != null).map(String);
      const mine = cap.slice(before).filter(c => c && typeof c === 'object' && idsOf(c).includes(id));
      return { ok: okPane, path: location.pathname, thread: mine[mine.length - 1] || null };
    }),

    // Any other DOM action that makes Instagram load data: one inbox-list scroll step (3-5 ticks),
    // a tab switch, a row click. Call it BEFORE the action.
    pace: label => serial(async () => { guard('dom', false); health(); await gap(); count('dom', false); return label || 'paced'; }),

    // Manual reporting for readers that open threads themselves.
    ok() { reload(); s.emptyRun = 0; persist(); },
    empty(label) { reload(); s.emptyRun++; persist(); if (s.emptyRun >= 2) tripDom('2 empty thread panes in a row, last ' + label); }
  };
  return 'IGT v2 ready ' + JSON.stringify(window.IGT.stats());
})();
