// CRM IG reader, service worker (MV3, classic worker).
//
// Holds the service token (chrome.storage.local, pasted once on the Options page) and is the only
// part that talks to the local reader service on 127.0.0.1:47321. A chrome.alarms tick every 30 s
// (the MV3 floor) polls POST /plan once the previous plan's waitMs is over, writes the ceiling into
// the IG page (localStorage igt2_ceiling, via bridge.js -> main.js) and hands the action to the IG
// tab. The page reports back as new runtime messages (result, capture, vis), which wake this
// worker if it was stopped, so nothing waits on a long-held response.
'use strict';
importScripts('core.js');

const BASE = 'http://127.0.0.1:47321';
const IG_MATCH = 'https://www.instagram.com/*';
const IG_PREFIX = 'https://www.instagram.com/';
const ALARM = 'crm-reader-tick';
const ACTIONS = ['reload', 'scroll', 'open', 'followers', 'likers', 'escroll'];
// Phase 9: followers / likers list targets (a username, a post shortcode).
const USER_RX = /^[a-z0-9._]{1,30}$/;
// a profile picture: a signed Instagram CDN link, nothing else
const PIC_RX = /^https:\/\/[a-z0-9.-]+\.(cdninstagram\.com|fbcdn\.net)\//;
const SHORTCODE_RX = /^[A-Za-z0-9_-]{5,40}$/;
const PENDING_STALE_MS = 5 * 60000; // an action with no result after this is given up on
const ERROR_EVERY_MS = 3600000; // the same error event at most once an hour
const SHORT_WAIT_MS = 25000;
const VIS_REPOST_MS = 10 * 60000; // a wait this short is finished with setTimeout, inside the SW lifetime
const DEFAULT_WAIT_MS = 30000;
const MAX_WAIT_MS = 3600000;
const FBID_RX = /^\d{5,25}$/;
// Self-recovery (Edgar 2026-12-11): an Instagram page that has not answered for DEAD_MS (its scripts orphaned by an
// extension reload, or the tab frozen) is reloaded, once the service grants it (POST /recover: budget, breakers,
// pause, window, at most every 15 min). Never on a login / challenge page: that is a breaker, not a dead page.
const DEAD_MS = 3 * 60000;
const TAB_REPLY_MS = 10000; // a frozen renderer can leave sendMessage hanging
const BLOCKED_RX = /^https:\/\/www\.instagram\.com\/(accounts|challenge|suspended|login)\b/;
// While waiting out a long plan, the SW pings the service this often: no false stall (15 min of silence), and a
// `wake` answer (a Read now or reload-ext waiting) ends the wait at once (2026-12-11).
const PING_MS = 60000;

const store = chrome.storage.local;
const getOne = async (k) => (await store.get(k))[k];

async function api(method, path, body) {
  const token = await getOne('readerToken');
  if (!token) return { ok: false, status: 0 };
  const headers = { 'x-reader-token': token };
  if (body !== undefined) headers['content-type'] = 'application/json';
  try {
    const r = await fetch(BASE + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store', credentials: 'omit',
    });
    let data = null;
    try { data = await r.json(); } catch (e) { data = null; }
    return { ok: r.ok, status: r.status, data };
  } catch (e) {
    return { ok: false, status: 0 };
  }
}
const postEvent = (type, detail) => api('POST', '/event', { type, detail: detail || {} });

async function errorOnce(key, message) {
  const now = Date.now();
  const last = (await getOne('lastErrors')) || {};
  if (last[key] != null && now - last[key] < ERROR_EVERY_MS) return;
  last[key] = now;
  await store.set({ lastErrors: last });
  await postEvent('error', { message: String(message).slice(0, 200) });
}

// Posted on change, and re-posted every VIS_REPOST_MS anyway: if a post landed on the service but
// its answer was lost, the two sides would otherwise disagree (and the reader idle) for good.
async function reportVis(visible) {
  const { lastVis, lastVisAt } = await store.get(['lastVis', 'lastVisAt']);
  if (lastVis === visible && lastVisAt != null && Date.now() - lastVisAt < VIS_REPOST_MS) return;
  const r = await postEvent(visible ? 'visible' : 'hidden');
  if (r.ok) await store.set({ lastVis: visible, lastVisAt: Date.now() });
}

function clampWait(ms) {
  const n = Number(ms);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, MAX_WAIT_MS) : DEFAULT_WAIT_MS;
}

async function findTab() {
  let tabs = [];
  try { tabs = (await chrome.tabs.query({ url: IG_MATCH })) || []; } catch (e) { tabs = []; }
  if (tabs.length) return tabs.find((t) => t.active) || tabs[0];
  // Fallback: the tab whose bridge said hello (tabs.query url matching needs host access).
  const id = await getOne('igTabId');
  if (id == null) return null;
  try { return await chrome.tabs.get(id); } catch (e) { return null; }
}

async function toTab(tabId, msg) {
  let timer = null;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), TAB_REPLY_MS); });
  try { return await Promise.race([chrome.tabs.sendMessage(tabId, msg), late]); } catch (e) { return null; } finally { clearTimeout(timer); }
}

async function pageDead(tab, deadSince, now) {
  if (tab.status && tab.status !== 'complete') return; // still loading
  if (!deadSince) return store.set({ deadSince: now });
  if (now - deadSince < DEAD_MS) return;
  if (typeof tab.url === 'string' && BLOCKED_RX.test(tab.url)) return errorOnce('ig-blocked', 'instagram page not answering on a login/challenge page; not reloaded');
  const res = await api('POST', '/recover', {});
  if (!res.ok || !res.data || res.data.action !== 'recover') return;
  await store.set({ deadSince: now });
  try { await chrome.tabs.reload(tab.id); } catch (e) { /* tab gone: the next tick finds no tab */ }
}

let shortTimer = null;
function scheduleShort(ms) {
  if (shortTimer) clearTimeout(shortTimer);
  shortTimer = setTimeout(() => { shortTimer = null; tick(); }, ms + 50);
}

async function runTick() {
  if (!(await getOne('readerToken'))) return;
  const now = Date.now();
  const { nextAt, pending, deadSince, lastPingAt } = await store.get(['nextAt', 'pending', 'deadSince', 'lastPingAt']);
  if (pending && now - pending.at < PENDING_STALE_MS) return;
  if (pending) await store.set({ pending: null });
  if (nextAt && now < nextAt) {
    if (nextAt - now <= SHORT_WAIT_MS) { scheduleShort(nextAt - now); return; }
    if (now - lastPingAt < PING_MS) return;
    const ping = await api('POST', '/health', {});
    if (ping.ok) await store.set({ lastPingAt: now });
    if (!(ping.ok && ping.data && ping.data.wake === true)) return;
    await store.set({ nextAt: null });
  }
  const tab = await findTab();
  // No IG tab is only a problem while the reader should be reading: inside the window, at most once an hour.
  if (!tab) return self.ReaderCore.inActiveWindow(now) ? errorOnce('no-ig-tab', 'no-ig-tab') : undefined;
  // A minimized tab must not be discarded by Memory Saver: the reader works with Chrome minimized (2026-12-06).
  if (tab.autoDiscardable !== false) { try { await chrome.tabs.update(tab.id, { autoDiscardable: false }); } catch (e) { /* older Chrome */ } }
  const status = await toTab(tab.id, { kind: 'status' });
  if (!status || typeof status.visible !== 'boolean') return pageDead(tab, deadSince, now);
  if (deadSince) await store.set({ deadSince: null });
  await reportVis(status.visible);
  // Breaker stamps in today's / yesterday's igt2 records, whoever tripped them. The service records each once.
  const trips = Array.isArray(status.trips) ? status.trips.filter((x) => x && typeof x === 'object').slice(0, 4) : [];
  if (trips.length) await postEvent('trips', { stamps: trips });
  // the shared count of today, so the service paces on Claude's spend as well as the reader's
  const shared = Number.isInteger(status.calls) && typeof status.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(status.day)
    ? { calls: status.calls, day: status.day } : {};
  // POST, not GET: Chrome omits the Origin header on the worker's GETs, and the service requires it
  const res = await api('POST', '/plan', shared);
  if (!res.ok || !res.data || typeof res.data !== 'object') return; // any non-2xx: wait, retry next alarm
  const plan = res.data;
  await store.set({ lastPingAt: Date.now() });
  if (plan.reloadExt === true) return chrome.runtime.reload(); // ctl.js reload-ext: reread this extension from disk
  if (Number.isInteger(plan.ceiling) && plan.ceiling > 0) await toTab(tab.id, { kind: 'ceiling', value: plan.ceiling });
  const waitMs = clampWait(plan.waitMs);
  // Belt and braces: never act outside the Dublin active window unless the service says the dashboard switch is On
  // (plan.force, Edgar 2026-12-11).
  if (ACTIONS.includes(plan.action) && (self.ReaderCore.inActiveWindow(Date.now()) || plan.force === true)) {
    if (plan.action === 'open' && !FBID_RX.test(String(plan.threadId))) return errorOnce('bad-plan', 'plan open without a valid threadId');
    const target = typeof plan.target === 'string' ? plan.target : '';
    if (plan.action === 'followers' && !USER_RX.test(target)) return errorOnce('bad-plan', 'plan followers without a valid target');
    if (plan.action === 'likers' && !SHORTCODE_RX.test(target)) return errorOnce('bad-plan', 'plan likers without a valid target');
    await store.set({ pending: { at: Date.now(), kind: plan.action, waitMs, target } });
    // readerCap (ceiling - Claude's reserve) is enforced again inside the page lock; missing -> the page refuses.
    const cmd = { kind: 'act', action: plan.action, readerCap: plan.readerCap };
    if (plan.action === 'open') cmd.threadId = String(plan.threadId);
    if (target) cmd.target = target;
    const ack = await toTab(tab.id, cmd);
    if (!ack || ack.accepted !== true) await store.set({ pending: null }); // not delivered: retry next alarm
    return;
  }
  const until = Date.now() + (ACTIONS.includes(plan.action) ? DEFAULT_WAIT_MS : waitMs);
  await store.set({ nextAt: until });
  if (until - Date.now() <= SHORT_WAIT_MS) scheduleShort(until - Date.now());
}

let ticking = null;
function tick() {
  if (!ticking) ticking = runTick().catch(() => {}).finally(() => { ticking = null; });
  return ticking;
}

async function onResult(r) {
  if (!r || typeof r !== 'object') return;
  const pending = await getOne('pending');
  const waitMs = pending && pending.waitMs != null ? clampWait(pending.waitMs) : DEFAULT_WAIT_MS;
  await store.set({ pending: null, nextAt: Date.now() + waitMs });
  const kind = ACTIONS.includes(r.kind) ? r.kind : null;
  if (r.acted === true && kind) await postEvent('action', pending && pending.target && pending.kind === kind ? { kind, target: pending.target } : { kind });
  if (typeof r.trip === 'string') await postEvent('trip', { reason: r.trip.slice(0, 200) });
  if (typeof r.error === 'string') await errorOnce('act:' + r.error.slice(0, 40), 'reader action: ' + r.error.slice(0, 150));
  if (r.acted !== true) {
    if (r.reason === 'hidden') { await store.set({ lastVis: null }); await reportVis(false); }
    else if (r.reason === 'trip' || r.reason === 'tripped') await postEvent('trip', { reason: String(r.detail || r.reason).slice(0, 200) });
    // Claude's IGT holds the igt2_claude_until lease. Not an error: the service logs one warn an hour
    // and its heartbeat says `yield` until the lease end passed here.
    else if (r.reason === 'yield') {
      await postEvent('yield', Number.isFinite(r.detail) ? { until: r.detail } : {});
      // No point polling before the lease can have lapsed.
      if (Number.isFinite(r.detail) && r.detail > Date.now() + waitMs) await store.set({ nextAt: Math.min(r.detail, Date.now() + MAX_WAIT_MS) });
    }
    else if (r.reason === 'error') await errorOnce('act:' + String(r.detail || '').slice(0, 40), 'reader action failed: ' + String(r.detail || '').slice(0, 150));
    // 'budget' (the reader's share of the shared igt2 counter is spent, Claude's actions included): no log row,
    // but the service notes the time (the day is partial if it comes before 20:00). 'busy': back off quietly.
    else if (r.reason === 'budget') await postEvent('budget', {});
  }
  if (waitMs <= SHORT_WAIT_MS) scheduleShort(waitMs);
}

// A people message from the page -> the clean body for POST /people, or null.
function validPeople(p) {
  if (!p || typeof p !== 'object' || !['followers', 'likers'].includes(p.list) || !['nav', 'scroll'].includes(p.source)) return null;
  if (p.list === 'likers' && !SHORTCODE_RX.test(String(p.shortcode || ''))) return null;
  if (!Array.isArray(p.users) || p.users.length > 100) return null;
  const users = [];
  for (const u of p.users) {
    if (!u || typeof u.username !== 'string' || !USER_RX.test(u.username)) return null;
    const o = { username: u.username, full_name: typeof u.full_name === 'string' ? u.full_name.slice(0, 60) : '' };
    if (typeof u.follows === 'boolean') o.follows = u.follows;
    if (Number.isFinite(u.followed_at)) o.followed_at = u.followed_at;
    if (typeof u.pic === 'string' && u.pic.length <= 1000 && PIC_RX.test(u.pic)) o.pic = u.pic;
    users.push(o);
  }
  const out = { list: p.list, source: p.source, users };
  if (p.list === 'likers') out.shortcode = p.shortcode;
  return out;
}

function validCapture(c) {
  return !!c && typeof c === 'object' && FBID_RX.test(String(c.thread_fbid)) && Array.isArray(c.msgs);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !sender || sender.id !== chrome.runtime.id) return false;
  const fromIg = !!sender.tab && typeof sender.url === 'string' && sender.url.startsWith(IG_PREFIX);
  // The options page opens in a tab, so it is told apart by its own extension URL.
  const fromExtPage = typeof sender.url === 'string' && sender.url.startsWith('chrome-extension://' + chrome.runtime.id + '/');
  if (msg.kind === 'health' && fromExtPage) {
    api('POST', '/health', {}).then((r) => sendResponse({ ok: r.ok, status: r.status }));
    return true;
  }
  if (!fromIg) return false;
  if (msg.kind === 'hello') store.set({ igTabId: sender.tab.id });
  else if (msg.kind === 'capture' && validCapture(msg.capture)) api('POST', '/capture', msg.capture);
  else if (msg.kind === 'people') { const p = validPeople(msg.people); if (p) api('POST', '/people', p); }
  else if (msg.kind === 'result') onResult(msg.result);
  else if (msg.kind === 'vis' && typeof msg.visible === 'boolean') reportVis(msg.visible);
  return false;
});

function ensureAlarm() {
  chrome.alarms.get(ALARM).then((a) => { if (!a) chrome.alarms.create(ALARM, { periodInMinutes: 0.5 }); });
}
chrome.runtime.onInstalled.addListener(ensureAlarm);
chrome.runtime.onStartup.addListener(ensureAlarm);
chrome.alarms.onAlarm.addListener((a) => { if (a && a.name === ALARM) tick(); });
ensureAlarm();

if (self.__readerTest && typeof self.__readerTest === 'object') Object.assign(self.__readerTest, { tick, onResult });
