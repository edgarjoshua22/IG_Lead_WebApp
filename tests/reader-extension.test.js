'use strict';
// Chrome MV3 reader extension: pure pieces of main.js in node:vm with a fake page, the shared
// igt2 limiter against the pasted IGT snippet, bridge/sw messaging with a fake chrome API,
// the manifest shape, the copied core, the fixed extension id.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const EXT = path.join(ROOT, '01_capture', 'instagram', 'reader-extension');
const SNIPPET = path.join(ROOT, '01_capture', 'instagram', 'ig-throttle-snippet.js');
const CORE = path.join(ROOT, '01_capture', 'instagram', 'reader', 'core.js');
const read = (p) => fs.readFileSync(p, 'utf8');
const FIXTURE = read(path.join(__dirname, 'fixtures', 'igd-thread.json'));
const plain = (x) => JSON.parse(JSON.stringify(x)); // strip vm-realm prototypes
const flush = () => new Promise((r) => setImmediate(r));
const settle = async (n = 30) => { for (let i = 0; i < n; i++) await flush(); };
const TAG = '__crmReader';
const THREAD_BODY = 'av=1&fb_api_req_friendly_name=IGDThreadDetailQuery&variables=%7B%7D&doc_id=1';
const dayKey = () => 'igt2_state_' + new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin' }).format(new Date());

function makeStorage(init) {
  const m = new Map(Object.entries(init || {}));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    _map: m,
  };
}

// navigator.locks stand-in: requests for one name run strictly one after another.
function makeLocks() {
  const tails = new Map();
  const log = [];
  return {
    log,
    request(name, cb) {
      log.push(name);
      const prev = tails.get(name) || Promise.resolve();
      const run = prev.then(() => cb({ name }));
      tails.set(name, run.catch(() => {}));
      return run;
    },
  };
}

function el(opts) {
  return Object.assign({ innerText: '', scrollHeight: 0, clientHeight: 0, parentElement: null, __overflow: 'visible' }, opts);
}

// A fake instagram.com page. Timers run on the next tick so the 4.5 s / 5-9 s waits are instant.
function makePage(o = {}) {
  const posted = [];
  const winListeners = {};
  const docListeners = {};
  const assigned = [];
  const pushes = [];
  const scrolls = [];
  const xhrs = [];
  const q = Object.assign({}, o.q || {});
  const qa = o.qa || {}; // kept as given: a test may use live getters
  const local = o.local || makeStorage();
  const session = o.session || makeStorage();
  const locks = o.locks || makeLocks();
  const loc = { pathname: o.pathname || '/direct/inbox/', origin: 'https://www.instagram.com' };
  let unloaded = false; // after location.assign the page is gone: its timers never fire
  const doc = {
    title: 'Instagram', cookie: '', visibilityState: o.visible === false ? 'hidden' : 'visible',
    querySelector: (s) => (q[s] !== undefined ? q[s] : null),
    querySelectorAll: (s) => qa[s] || [],
    addEventListener: (t, fn) => { (docListeners[t] = docListeners[t] || []).push(fn); },
  };
  function FakeXHR() { this._l = {}; this._h = {}; }
  FakeXHR.prototype.open = function (m, u) { this._u = u; };
  FakeXHR.prototype.setRequestHeader = function (k, v) { this._h[k] = v; };
  FakeXHR.prototype.send = function (b) { this._b = b; xhrs.push(this); };
  FakeXHR.prototype.addEventListener = function (t, fn) { (this._l[t] = this._l[t] || []).push(fn); };
  const fetchLog = [];
  const ctx = {
    console,
    URLSearchParams,
    setTimeout: (fn) => { setImmediate(() => { if (!unloaded) fn(); }); return 0; },
    clearTimeout: () => {},
    localStorage: local, sessionStorage: session,
    navigator: { locks },
    document: doc,
    location: Object.assign(loc, { assign: (u) => { assigned.push(u); if (!o.noUnload) unloaded = true; } }),
    history: { pushState: (s, t, u) => { pushes.push(u); loc.pathname = u; if (o.onPush) o.onPush(u, ctx); } },
    PopStateEvent: function PopStateEvent(type) { this.type = type; },
    getComputedStyle: (e) => ({ overflowY: e.__overflow || 'visible' }),
    innerWidth: 1200,
    XMLHttpRequest: FakeXHR,
    fetch: async (i, init) => {
      fetchLog.push([i, init]);
      const body = (init && init.body) != null ? String(init.body) : '';
      const other = o.respond ? o.respond(String(i), body) : undefined;
      const text = other !== undefined ? other : /IGDThreadDetailQuery/.test(body) ? (o.payload || FIXTURE) : '{"data":{}}';
      return { status: 200, url: 'https://www.instagram.com' + i, clone: () => ({ text: async () => text }), text: async () => text };
    },
    postMessage: (msg) => { posted.push(plain(msg)); },
    addEventListener: (t, fn) => { (winListeners[t] = winListeners[t] || []).push(fn); },
    dispatchEvent: (ev) => { (winListeners[ev.type] || []).forEach((f) => f(ev)); },
  };
  if (o.testHook !== false) ctx.__readerTest = {};
  ctx.window = ctx;
  vm.createContext(ctx);
  const g = vm.runInContext('globalThis', ctx); // what `window` is inside the page
  const clock = { t: o.now };
  if (o.now != null) { ctx.__now = () => clock.t; vm.runInContext('Date.now = () => globalThis.__now()', ctx); }
  const page = {
    ctx, g, clock, winListeners, posted, assigned, pushes, scrolls, xhrs, fetchLog, local, session, locks, doc, q, qa, docListeners,
    run: (file) => vm.runInContext(read(file), ctx, { filename: path.basename(file) }),
    down: (msg) => (winListeners.message || []).forEach((f) => f({ source: g, origin: loc.origin, data: Object.assign({ [TAG]: 1, dir: 'down' }, msg) })),
    up: (kind) => posted.filter((m) => m[TAG] === 1 && m.dir === 'up' && (!kind || m.kind === kind)),
    state: () => JSON.parse(local.getItem(dayKey())),
    // act() defaults readerCap to a large share, so only the ceiling - CLAUDE_RESERVE bound applies unless a test sets it.
    T: () => (ctx.__readerTest && ctx.__readerTest.act
      ? Object.assign({}, ctx.__readerTest, { act: (cmd) => ctx.__readerTest.act(Object.assign({ readerCap: BIG_CAP }, cmd)) })
      : ctx.__readerTest),
  };
  return page;
}
const BIG_CAP = 100000;

function threadList(page) {
  const list = el({ scrollHeight: 6000, clientHeight: 800, __overflow: 'auto' });
  list.scrollBy = (x, y) => { page.scrolls.push({ y, calls: page.state().calls }); };
  page.q['[aria-label="Thread list"]'] = list;
  return list;
}

function okPane(page) {
  page.q['div[role="textbox"]'] = el({});
  page.q.main = el({ innerText: 'x'.repeat(80) });
}

const loadMain = (o) => { const p = makePage(o); p.run(path.join(EXT, 'main.js')); return p; };

// ---------- capture parsing ----------

test('parseThreadPayload: fixture yields thread_fbid, username, msgs with out, read_fields', () => {
  const p = loadMain();
  const c = plain(p.T().parseThreadPayload(FIXTURE));
  assert.strictEqual(c.thread_fbid, '110000000000001');
  assert.strictEqual(c.thread_key, '340282366841710301');
  assert.strictEqual(c.username, 'synthetic_lead_one');
  assert.strictEqual(c.title, 'Testa Persona');
  assert.strictEqual(c.folder, 'PRIMARY');
  assert.deepStrictEqual(c.msgs, [
    { ts: 1764316800000, out: false, type: 'TEXT', text: 'Synthetic inbound message three' },
    { ts: 1764313200000, out: true, type: 'TEXT', text: 'Synthetic outbound message two' },
    { ts: 1764309600000, out: false, type: 'MEDIA', text: '' },
  ]);
  assert.deepStrictEqual(c.read_fields, {
    'thread.unread_count': 1,
    'thread.is_thread_read': false,
    'thread.last_seen_timestamp_ms': '1764300000000',
    'msg.is_unread': true,
    'msg.seen_by_viewer': false,
  });
  assert.deepStrictEqual(c.ids, ['340282366841710301', '110000000000001', '110000000000001']);
});

test('parseThreadPayload: thread_fbid is read explicitly, whatever thread_key does', () => {
  const p = loadMain();
  const j = JSON.parse(FIXTURE);
  const th = j.data.get_slide_thread_nullable.as_ig_direct_thread;
  // thread_key absent
  delete th.thread_key;
  let c = plain(p.T().parseThreadPayload(JSON.stringify(j)));
  assert.strictEqual(c.thread_fbid, '110000000000001');
  assert.strictEqual(c.thread_key, null);
  // reordered, with id differing from thread_fbid: thread_fbid still wins
  const re = { thread_fbid: '220000000000002', id: '999990000000009', thread_key: '12345678901', ...th };
  re.thread_fbid = '220000000000002'; re.id = '999990000000009';
  j.data.get_slide_thread_nullable.as_ig_direct_thread = re;
  c = plain(p.T().parseThreadPayload(JSON.stringify(j)));
  assert.strictEqual(c.thread_fbid, '220000000000002');
  assert.strictEqual(c.thread_key, '12345678901');
  // thread_fbid absent: fall back to id
  delete re.thread_fbid;
  c = plain(p.T().parseThreadPayload(JSON.stringify(j)));
  assert.strictEqual(c.thread_fbid, '999990000000009');
});

test('parseThreadPayload: sorts newest first, handles for(;;) prefix, rejects junk', () => {
  const p = loadMain();
  const j = JSON.parse(FIXTURE);
  j.data.get_slide_thread_nullable.as_ig_direct_thread.slide_messages.edges.reverse();
  const c = plain(p.T().parseThreadPayload('for (;;);' + JSON.stringify(j)));
  assert.deepStrictEqual(c.msgs.map((m) => m.ts), [1764316800000, 1764313200000, 1764309600000]);
  // read_fields come from the newest message node even when edges arrive oldest-first
  assert.strictEqual(c.read_fields['msg.is_unread'], true);
  assert.strictEqual(p.T().parseThreadPayload('{"data":{"get_slide_thread_nullable":null}}'), null);
  assert.strictEqual(p.T().parseThreadPayload('{"data":{}}'), null);
  assert.strictEqual(p.T().parseThreadPayload('not json'), null);
  assert.strictEqual(p.T().parseThreadPayload(''), null);
});

test('extractReadFields: booleans, finite numbers and numeric strings only; never thread_* names, titles, words or text', () => {
  const p = loadMain();
  const rf = plain(p.T().extractReadFields({
    thread_title: 'Testa Persona', thread_key: '1', thread_fbid: '2', thread_subtype: 'X',
    unread_count: 2, has_seen: true, read_state: 'SEEN', mark_read_ms: 5, last_read_message_text: 'hi there',
    read_receipts: [{ seen: 1 }], seen_obj: { a: 1 }, readonly_note: 'contains spaces so dropped',
    long_read_token: 'x'.repeat(200), folder: 'PRIMARY', seen_watermark_ms: '1764300000000', read_null: null,
    seen_by: 'synthetic_lead_one', unread_nan: NaN, read_hex: '0x1f', read_too_long: '1'.repeat(21),
    slide_messages: { edges: [{ node: { is_seen: false, text_body: 'read me', content: { text_body: 'seen?' }, read_by: 'abc', seen_reply: 'ok', read_at: '1764316800000' } }] },
  }));
  assert.deepStrictEqual(rf, {
    'thread.unread_count': 2, 'thread.has_seen': true, 'thread.mark_read_ms': 5, 'thread.seen_watermark_ms': '1764300000000',
    'msg.is_seen': false, 'msg.read_at': '1764316800000',
  });
  assert.deepStrictEqual(plain(p.T().extractReadFields(null)), {});
});

test('fixture read_fields carry no names or message text', () => {
  const p = loadMain();
  const rf = JSON.stringify(p.T().parseThreadPayload(FIXTURE).read_fields);
  for (const bad of ['Testa', 'Synthetic', 'synthetic_lead_one', 'thread_title', 'thread_key', 'thread_fbid']) {
    assert.ok(!rf.includes(bad), bad);
  }
});

// ---------- passive hook ----------

test('hook: fetch IGDThreadDetailQuery -> __igtCap entry (IGT format) + capture posted after bridge ready', async () => {
  const p = loadMain();
  assert.strictEqual(p.ctx.__igtHooked, true);
  await p.ctx.fetch('/api/graphql', { method: 'POST', body: THREAD_BODY });
  await p.ctx.fetch('/api/graphql', { method: 'POST', body: 'fb_api_req_friendly_name=SomethingElseQuery' });
  await p.ctx.fetch('/api/v1/other/', {});
  await settle();
  const cap = p.ctx.__igtCap;
  assert.strictEqual(cap.length, 1);
  assert.ok(cap[0].ids.includes('110000000000001'));
  assert.strictEqual(cap[0].thread_fbid, '110000000000001');
  assert.strictEqual(cap[0].thread_key, '340282366841710301');
  assert.strictEqual(cap[0].username, 'synthetic_lead_one');
  assert.strictEqual(cap[0].msgs.length, 3);
  // nothing reaches the bridge before it says ready (bridge.js runs at document_idle)
  assert.strictEqual(p.up('capture').length, 0);
  p.down({ kind: 'ready' });
  const sent = p.up('capture');
  assert.strictEqual(sent.length, 1);
  const body = sent[0].capture;
  assert.deepStrictEqual(Object.keys(body).sort(), ['at', 'folder', 'msgs', 'page_at', 'read_fields', 'source', 'thread_fbid', 'thread_key', 'title', 'user_count', 'username']);
  assert.strictEqual(body.source, 'reload');
  assert.strictEqual(body.user_count, 1);
  assert.ok(Number.isFinite(body.page_at));
  assert.strictEqual(body.thread_fbid, '110000000000001');
  assert.ok(Number.isFinite(body.at));
  // the hook never issues requests of its own
  assert.strictEqual(p.fetchLog.length, 3);
});

test('hook: URLSearchParams body and XHR responses are captured too', async () => {
  const p = loadMain();
  await p.ctx.fetch('/api/graphql', { method: 'POST', body: new URLSearchParams(THREAD_BODY) });
  const x = new p.ctx.XMLHttpRequest();
  x.open('POST', '/api/graphql');
  x.send(THREAD_BODY);
  const x2 = new p.ctx.XMLHttpRequest();
  x2.open('POST', '/api/graphql');
  x2.send('fb_api_req_friendly_name=OtherQuery');
  p.xhrs.forEach((r) => { r.responseText = FIXTURE; (r._l.load || []).forEach((f) => f.call(r)); });
  await settle();
  assert.strictEqual(p.ctx.__igtCap.length, 2);
});

test('hook: XHR with responseType json is read from .response; blob/arraybuffer are skipped', async () => {
  const p = loadMain();
  const mk = (rt, response) => {
    const x = new p.ctx.XMLHttpRequest();
    x.open('POST', '/api/graphql');
    x.responseType = rt;
    x.send(THREAD_BODY);
    Object.defineProperty(x, 'responseText', { get() { if (rt && rt !== 'text') throw new Error('InvalidStateError'); return FIXTURE; } });
    x.response = response;
    (x._l.load || []).forEach((f) => f.call(x));
  };
  mk('json', JSON.parse(FIXTURE));
  mk('blob', {});
  await settle();
  assert.strictEqual(p.ctx.__igtCap.length, 1);
  assert.strictEqual(p.ctx.__igtCap[0].thread_fbid, '110000000000001');
});

test('hook: skipped when __igtHooked is already set; existing __igtCap reused', () => {
  const p = makePage();
  const prior = [];
  p.ctx.__igtHooked = true;
  p.ctx.__igtCap = prior;
  const f = p.ctx.fetch;
  p.run(path.join(EXT, 'main.js'));
  assert.strictEqual(p.ctx.fetch, f);
  assert.strictEqual(p.ctx.__igtCap, prior);
});

test('pure functions are only exposed when a test hook is present', () => {
  const p = loadMain({ testHook: false });
  assert.strictEqual(p.ctx.__readerTest, undefined);
  assert.strictEqual(p.ctx.__igtHooked, true);
});

// ---------- the shared igt2 limiter ----------

test('limiter: reader scroll counts in igt2_state_<day> before acting; IGT sees the same count', async () => {
  const p = loadMain();
  threadList(p);
  p.run(SNIPPET);
  p.local.removeItem('igt2_claude_until'); // the paste's lease lapsed: the reader may act
  const r = plain(await p.T().act({ action: 'scroll' }));
  assert.deepStrictEqual(r, { acted: true, kind: 'scroll' });
  assert.ok(p.scrolls.length >= 3 && p.scrolls.length <= 5, String(p.scrolls.length));
  assert.ok(p.scrolls.every((s) => s.calls === 1), 'count persisted before the first scroll tick');
  const s = p.state();
  assert.strictEqual(s.calls, 1);
  assert.strictEqual(s.dom, 1);
  assert.ok(s.last > 0);
  assert.strictEqual(p.ctx.IGT.stats().calls, 1);
  await p.ctx.IGT.pace('scroll');
  assert.strictEqual(p.state().calls, 2);
  // Claude's action left a 10-min lease: the reader yields until it lapses
  const y = plain(await p.T().act({ action: 'scroll' }));
  assert.strictEqual(y.reason, 'yield');
  assert.strictEqual(p.state().calls, 2);
  p.local.setItem('igt2_claude_until', String(Date.now() - 1));
  await p.T().act({ action: 'scroll' });
  assert.strictEqual(p.state().calls, 3);
  assert.strictEqual(p.ctx.IGT.stats().calls, 3);
  assert.ok(p.locks.log.every((n) => n === 'igt2'));
  assert.strictEqual(p.locks.log.length, 4);
});

test('yield: a future igt2_claude_until lease stops every reader action, uncounted; a past one does not', async () => {
  for (const action of ['scroll', 'reload', 'open']) {
    const p = loadMain();
    threadList(p);
    const until = Date.now() + 300000;
    p.local.setItem('igt2_claude_until', String(until));
    const r = plain(await p.T().act({ action, threadId: '110000000000001' }));
    assert.deepStrictEqual(r, { acted: false, kind: action, reason: 'yield', detail: until }, action);
    assert.strictEqual(p.local.getItem(dayKey()), null, action + ' not counted');
    assert.strictEqual(p.scrolls.length + p.assigned.length + p.pushes.length, 0, action + ' did nothing');
    assert.strictEqual(p.local.getItem('igt2_claude_until'), String(until), 'reader never writes the lease');
  }
  const p = loadMain();
  threadList(p);
  p.local.setItem('igt2_claude_until', String(Date.now() - 1000));
  const r = plain(await p.T().act({ action: 'scroll' }));
  assert.strictEqual(r.acted, true);
  assert.strictEqual(p.state().calls, 1);
  assert.ok(Number(p.local.getItem('igt2_claude_until')) < Date.now(), 'reader left the stale lease alone');
  p.local.setItem('igt2_claude_until', 'junk');
  assert.strictEqual(plain(await p.T().act({ action: 'scroll' })).acted, true);
});

test('snippet: every counted IGT action (pace/open/profile/get) renews the igt2_claude_until lease', async () => {
  const src = read(SNIPPET);
  const count = src.match(/const count = [^\n]+/)[0];
  assert.match(count, /igt2_claude_until/);
  assert.match(count, /600000/);
  for (const fn of ['get', 'profile', 'open', 'pace']) {
    assert.match(src, new RegExp(fn + ': [\\s\\S]*?serial\\([\\s\\S]*?count\\('), fn + ' counts inside serial');
  }
  const p = makePage();
  okPane(p);
  const tp = Date.now();
  p.run(SNIPPET);
  // final review: the paste itself takes the lease, so the reader stands aside before Claude's first action
  const atPaste = Number(p.local.getItem('igt2_claude_until'));
  assert.ok(atPaste >= tp + 600000 && atPaste <= Date.now() + 600000, 'pasting takes the lease: ' + atPaste);
  const t0 = Date.now();
  await p.ctx.IGT.pace('x');
  const a = Number(p.local.getItem('igt2_claude_until'));
  assert.ok(a >= t0 + 600000 && a <= Date.now() + 600000, String(a));
  await p.ctx.IGT.open('110000000000001');
  assert.ok(Number(p.local.getItem('igt2_claude_until')) >= a);
});

test('limiter: ceiling comes from igt2_ceiling (positive integer) else 120', async () => {
  const p = loadMain();
  threadList(p);
  p.local.setItem(dayKey(), JSON.stringify({ calls: 2, profile: 0, api: 0, dom: 2, apiTripped: null, domTripped: null, last: 0, emptyRun: 0 }));
  p.local.setItem('igt2_ceiling', '2');
  let r = plain(await p.T().act({ action: 'scroll' }));
  assert.strictEqual(r.acted, false);
  assert.strictEqual(r.reason, 'budget');
  assert.strictEqual(p.scrolls.length, 0);
  assert.strictEqual(p.state().calls, 2);
  for (const bad of ['0', '-5', 'abc', '2.5']) {
    p.local.setItem('igt2_ceiling', bad);
    assert.strictEqual(p.T().readCeiling(), 120, bad);
  }
  p.local.removeItem('igt2_ceiling');
  assert.strictEqual(p.T().readCeiling(), 120);
  p.local.setItem('igt2_ceiling', '300');
  assert.strictEqual(p.T().readCeiling(), 300);
  r = plain(await p.T().act({ action: 'scroll' }));
  assert.strictEqual(r.acted, true);
  assert.strictEqual(p.state().calls, 3);
});

test('limiter: a DOM trip written by IGT blocks the reader; reader reports it', async () => {
  const p = loadMain();
  threadList(p);
  p.local.setItem(dayKey(), JSON.stringify({ calls: 4, profile: 0, api: 0, dom: 4, apiTripped: null, domTripped: 'banner: Try again later (action 4, 2026-11-28T10:00:00.000Z)', last: 0, emptyRun: 0 }));
  const r = plain(await p.T().act({ action: 'scroll' }));
  assert.strictEqual(r.acted, false);
  assert.strictEqual(r.reason, 'tripped');
  assert.match(r.detail, /Try again later/);
  assert.strictEqual(p.scrolls.length, 0);
  assert.strictEqual(p.state().calls, 4);
});

test('limiter: an API-only trip does not block the reader (IGT rule)', async () => {
  const p = loadMain();
  threadList(p);
  p.local.setItem(dayKey(), JSON.stringify({ calls: 1, profile: 0, api: 1, dom: 0, apiTripped: '429 (action 1, x)', domTripped: null, last: 0, emptyRun: 0 }));
  const r = plain(await p.T().act({ action: 'scroll' }));
  assert.strictEqual(r.acted, true);
});

test('limiter: health() redirect trips the shared DOM breaker in IGT stamp format; IGT then refuses', async () => {
  const p = loadMain({ pathname: '/challenge/abc/' });
  threadList(p);
  p.run(SNIPPET);
  p.local.removeItem('igt2_claude_until'); // the paste's lease lapsed: the reader may act
  const r = plain(await p.T().act({ action: 'scroll' }));
  assert.strictEqual(r.acted, false);
  assert.strictEqual(r.reason, 'trip');
  assert.match(p.state().domTripped, /^redirected to \/challenge\/abc\/ \(action 0, \d{4}-\d\d-\d\dT[\d:.]+Z\)$/);
  assert.strictEqual(r.detail, p.state().domTripped);
  assert.strictEqual(p.scrolls.length, 0);
  await assert.rejects(p.ctx.IGT.pace('x'), /DOM breaker tripped/);
});

test('limiter: banner text in a dialog trips; message text outside dialogs does not', async () => {
  const p = loadMain();
  threadList(p);
  p.q.main = el({ innerText: 'lead wrote: something went wrong with my order' });
  let r = plain(await p.T().act({ action: 'scroll' }));
  assert.strictEqual(r.acted, true);
  p.qa['[role="alert"], [role="alertdialog"], [role="dialog"]'] = [el({ innerText: 'We restrict certain activity to protect our community' })];
  r = plain(await p.T().act({ action: 'scroll' }));
  assert.strictEqual(r.reason, 'trip');
  assert.match(p.state().domTripped, /^banner: We restrict certain activity \(action 1, /);
});

test('health regexes in main.js are identical to the snippet copies', () => {
  const p = loadMain();
  const src = read(SNIPPET);
  const banner = src.match(/const m = txt\.match\(\/(.+)\/i\);/);
  const redirect = src.match(/if \(\/(.+)\/\.test\(p\)\) tripDom\('redirected to '/);
  assert.ok(banner && redirect, 'snippet health() regexes found');
  assert.strictEqual(p.T().BANNER_RX.source, banner[1]);
  assert.strictEqual(p.T().BANNER_RX.flags, 'i');
  assert.strictEqual(p.T().REDIRECT_RX.source, redirect[1]);
});

test('hidden page (minimized Chrome): still acts and counts (Edgar 2026-12-06)', async () => {
  const p = loadMain({ visible: false });
  threadList(p);
  p.down({ kind: 'ready' });
  p.down({ kind: 'act', reqId: 1, action: 'scroll', readerCap: 200 });
  await settle();
  const reply = p.up('reply').find((m) => m.reqId === 1);
  assert.deepStrictEqual(reply.reply, { accepted: true });
  const res = p.up('result');
  assert.strictEqual(res.length, 1);
  assert.deepStrictEqual(res[0].result, { acted: true, kind: 'scroll' });
  assert.ok(p.scrolls.length > 0);
  assert.notStrictEqual(p.local.getItem(dayKey()), null);
  // the current visibility is reported on ready, and on every change
  assert.deepStrictEqual(p.up('vis').map((m) => m.visible), [false]);
  p.doc.visibilityState = 'visible';
  p.docListeners.visibilitychange.forEach((f) => f());
  assert.deepStrictEqual(p.up('vis').map((m) => m.visible), [false, true]);
});

test('status and ceiling commands; ceiling 0 or junk is never written', async () => {
  const p = loadMain();
  p.down({ kind: 'ready' });
  p.down({ kind: 'status', reqId: 5 });
  p.down({ kind: 'ceiling', reqId: 6, value: 200 });
  assert.deepStrictEqual(p.up('reply').find((m) => m.reqId === 5).reply,
    { visible: true, path: '/direct/inbox/', trips: [], day: dayKey().slice('igt2_state_'.length), calls: 0 });
  assert.strictEqual(p.local.getItem('igt2_ceiling'), '200');
  for (const v of [0, -1, 2.5, '300', null]) p.down({ kind: 'ceiling', reqId: 7, value: v });
  assert.strictEqual(p.local.getItem('igt2_ceiling'), '200');
  // messages without the tag, from another source, or travelling up are ignored
  const n = p.posted.length;
  const lst = [];
  p.ctx.addEventListener('message', (e) => lst.push(e));
  p.down({ kind: 'status', reqId: 8, [TAG]: 0 });
  assert.strictEqual(p.posted.length, n);
});

test('open: in-SPA pushState + popstate; two empty panes in a row trip the breaker', async () => {
  const p = loadMain();
  p.run(SNIPPET);
  p.local.removeItem('igt2_claude_until'); // the paste's lease lapsed: the reader may act
  let r = plain(await p.T().act({ action: 'open', threadId: '110000000000001' }));
  assert.deepStrictEqual(p.pushes, ['/direct/t/110000000000001/']);
  assert.deepStrictEqual(r, { acted: true, kind: 'open', ok: false });
  assert.strictEqual(p.state().emptyRun, 1);
  okPane(p);
  r = plain(await p.T().act({ action: 'open', threadId: '110000000000002' }));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(p.state().emptyRun, 0);
  delete p.q.main;
  await p.T().act({ action: 'open', threadId: '110000000000003' });
  r = plain(await p.T().act({ action: 'open', threadId: '110000000000004' }));
  assert.strictEqual(r.acted, true);
  assert.match(r.trip, /^2 empty thread panes in a row, last 110000000000004 \(action 4, /);
  assert.strictEqual(p.state().domTripped, r.trip);
  assert.strictEqual(p.state().calls, 4);
  r = plain(await p.T().act({ action: 'open', threadId: '110000000000005' }));
  assert.strictEqual(r.reason, 'tripped');
  assert.strictEqual(p.pushes.length, 4);
});

test('open: a record that turns unreadable during the 4.5 s wait is never overwritten', async () => {
  const p = loadMain({ onPush: (u, ctx) => { ctx.localStorage.setItem(dayKey(), '{corrupt'); } });
  p.run(SNIPPET);
  p.local.removeItem('igt2_claude_until'); // the paste's lease lapsed: the reader may act
  const r = plain(await p.T().act({ action: 'open', threadId: '110000000000001' }));
  assert.deepStrictEqual(r, { acted: true, kind: 'open', ok: false, error: 'igt2 state unreadable after open' });
  assert.strictEqual(p.local.getItem(dayKey()), '{corrupt', 'no fresh0 written over today');
  // and the next action refuses rather than starting from zero
  const n = plain(await p.T().act({ action: 'open', threadId: '110000000000002' }));
  assert.deepStrictEqual([n.acted, n.reason], [false, 'error']);
  assert.strictEqual(p.local.getItem(dayKey()), '{corrupt');
});

test('messages from another window or frame are ignored', () => {
  const p = loadMain();
  p.down({ kind: 'ready' });
  const n = p.posted.length;
  const lst = p.winListeners.message;
  for (const f of lst) f({ source: {}, data: { [TAG]: 1, dir: 'down', kind: 'status', reqId: 9 } });
  for (const f of lst) f({ source: {}, data: { [TAG]: 1, dir: 'down', kind: 'ceiling', reqId: 10, value: 999 } });
  assert.strictEqual(p.posted.length, n);
  assert.strictEqual(p.local.getItem('igt2_ceiling'), null);
});

test('snippet: crossing Dublin midnight after the paste moves counts and trips to the new day; the reader sees the trip', async () => {
  const before = Date.UTC(2026, 11, 1, 23, 50); // Dublin 23:50 (GMT) on 2026-12-01
  const p = loadMain({ now: before });
  p.run(SNIPPET);
  assert.strictEqual(p.ctx.IGT.day, '2026-12-01');
  await p.ctx.IGT.pace('late');
  const D = 'igt2_state_2026-12-01';
  const D1 = 'igt2_state_2026-12-02';
  assert.strictEqual(JSON.parse(p.local.getItem(D)).calls, 1);
  p.clock.t = Date.UTC(2026, 11, 2, 0, 20); // 00:20 on 2026-12-02
  await p.ctx.IGT.pace('after midnight');
  assert.strictEqual(JSON.parse(p.local.getItem(D)).calls, 1, 'yesterday untouched');
  assert.strictEqual(JSON.parse(p.local.getItem(D1)).calls, 1, 'count lands in the new day');
  assert.strictEqual(p.ctx.IGT.day, '2026-12-02');
  assert.strictEqual(p.ctx.IGT.stats().day, '2026-12-02');
  assert.strictEqual(p.ctx.IGT.stats().calls, 1);
  // two empty panes after midnight trip the breaker: written into the new day's record
  p.ctx.IGT.empty('a');
  assert.throws(() => p.ctx.IGT.empty('b'), /DOM breaker tripped/);
  assert.match(JSON.parse(p.local.getItem(D1)).domTripped, /^2 empty thread panes in a row/);
  assert.strictEqual(JSON.parse(p.local.getItem(D)).domTripped, null);
  // the reader at 06:30 that morning refuses
  p.clock.t = Date.UTC(2026, 11, 2, 6, 30);
  p.local.removeItem('igt2_claude_until');
  threadList(p);
  const r = plain(await p.T().act({ action: 'scroll' }));
  assert.deepStrictEqual([r.acted, r.reason], [false, 'tripped']);
  assert.strictEqual(p.scrolls.length, 0);
});

test('open: rejects a non-numeric thread id without counting', async () => {
  const p = loadMain();
  const r = plain(await p.T().act({ action: 'open', threadId: '../../accounts/edit' }));
  assert.strictEqual(r.acted, false);
  assert.strictEqual(r.reason, 'error');
  assert.strictEqual(p.pushes.length, 0);
  assert.strictEqual(p.local.getItem(dayKey()), null);
  const u = plain(await p.T().act({ action: 'send' }));
  assert.strictEqual(u.acted, false);
});

test('IGT.open finds the thread the extension captured (shared __igtCap)', async () => {
  const p = loadMain({ onPush: (u, ctx) => { ctx.fetch('/api/graphql', { method: 'POST', body: THREAD_BODY }); } });
  okPane(p);
  p.run(SNIPPET);
  assert.strictEqual(p.ctx.IGT.cap, p.ctx.__igtCap);
  const res = await p.ctx.IGT.open('110000000000001');
  assert.ok(res.thread, 'thread captured');
  assert.strictEqual(res.thread.username, 'synthetic_lead_one');
  assert.strictEqual(p.state().calls, 1);
});

test('IGT.open: a shared capture without ids[] (or a junk entry) never throws; matched on thread_fbid', async () => {
  const p = loadMain({ onPush: (u, ctx) => {
    ctx.__igtCap.push(null, { username: 'synthetic_other', thread_fbid: '110000000000009', msgs: [] });
    ctx.__igtCap.push({ username: 'synthetic_lead_two', thread_fbid: '110000000000001', msgs: [] });
  } });
  okPane(p);
  p.run(SNIPPET);
  const res = await p.ctx.IGT.open('110000000000001');
  assert.ok(res.thread, 'fbid-only capture matched');
  assert.strictEqual(res.thread.username, 'synthetic_lead_two');
});

test('reload: counted first, result kept in a sessionStorage outbox and replayed on the next page', async () => {
  const local = makeStorage();
  const session = makeStorage();
  const p = loadMain({ local, session, pathname: '/direct/t/1234567/' });
  p.down({ kind: 'ready' });
  p.T().act({ action: 'reload' }); // never settles: the page unloads while holding the lock
  await settle();
  assert.deepStrictEqual(p.assigned, ['/direct/inbox/']);
  assert.strictEqual(p.state().calls, 1);
  assert.ok(session.getItem('crm_reader_outbox'));
  assert.strictEqual(p.up('result').length, 0, 'nothing posted from the page that is unloading');
  // the page unloads here; the new page's main.js replays the result once the bridge is ready
  const p2 = loadMain({ local, session });
  assert.strictEqual(p2.up('result').length, 0);
  p2.down({ kind: 'ready' });
  const res = p2.up('result');
  assert.strictEqual(res.length, 1);
  assert.deepStrictEqual(res[0].result, { acted: true, kind: 'reload' });
  assert.strictEqual(session.getItem('crm_reader_outbox'), null);
});

test('reload: if the page does not unload, the result is posted once from the old page', async () => {
  const p = loadMain({ noUnload: true });
  p.down({ kind: 'ready' });
  p.down({ kind: 'act', reqId: 1, action: 'reload', readerCap: 120 });
  await settle();
  assert.deepStrictEqual(p.up('result').map((m) => m.result), [{ acted: true, kind: 'reload' }]);
  assert.strictEqual(p.session.getItem('crm_reader_outbox'), null);
});

test('main.js and bridge.js never touch the token or chrome.storage', () => {
  for (const f of ['main.js', 'bridge.js']) {
    const src = read(path.join(EXT, f));
    assert.ok(!/chrome\.storage|readerToken|x-reader-token|127\.0\.0\.1/.test(src), f);
  }
});

// ---------- bridge.js ----------

function makeBridge() {
  const p = makePage();
  const sent = [];
  const onMsg = [];
  p.ctx.chrome = {
    runtime: {
      id: 'ext',
      sendMessage: (m) => { sent.push(plain(m)); return Promise.resolve(); },
      onMessage: { addListener: (f) => onMsg.push(f) },
    },
  };
  // bridge's own window.postMessage is delivered back to window listeners, like a real page
  p.ctx.postMessage = (msg) => { p.posted.push(plain(msg)); (p.ctx.__winMsg || []).forEach((f) => f({ source: p.g, data: msg })); };
  const add = p.ctx.addEventListener;
  p.ctx.addEventListener = (t, fn) => { if (t === 'message') (p.ctx.__winMsg = p.ctx.__winMsg || []).push(fn); add(t, fn); };
  p.run(path.join(EXT, 'bridge.js'));
  const fromPage = (data, source = p.g) => (p.ctx.__winMsg || []).forEach((f) => f({ source, data }));
  return { p, sent, onMsg, fromPage };
}

test('bridge: says hello + ready, relays only tagged whitelisted page messages', () => {
  const { p, sent, fromPage } = makeBridge();
  assert.deepStrictEqual(sent[0], { kind: 'hello' });
  assert.ok(p.posted.some((m) => m.kind === 'ready' && m.dir === 'down'));
  fromPage({ [TAG]: 1, dir: 'up', kind: 'capture', capture: { thread_fbid: '123456' }, token: 'x' });
  fromPage({ [TAG]: 1, dir: 'up', kind: 'result', result: { acted: true, kind: 'scroll' } });
  fromPage({ [TAG]: 1, dir: 'up', kind: 'vis', visible: false });
  fromPage({ [TAG]: 1, dir: 'up', kind: 'fetch', url: 'http://127.0.0.1:47321/plan' });
  fromPage({ [TAG]: 1, dir: 'down', kind: 'capture', capture: {} });
  fromPage({ dir: 'up', kind: 'capture', capture: {} });
  fromPage({ [TAG]: 1, dir: 'up', kind: 'capture', capture: {} }, {});
  assert.deepStrictEqual(sent.slice(1), [
    { kind: 'capture', capture: { thread_fbid: '123456' } },
    { kind: 'result', result: { acted: true, kind: 'scroll' } },
    { kind: 'vis', visible: false },
  ]);
});

test('bridge: forwards sw commands down and answers with the page reply', async () => {
  const { p, onMsg, fromPage } = makeBridge();
  let reply;
  const keep = onMsg[0]({ kind: 'status' }, { id: 'ext' }, (r) => { reply = r; });
  assert.strictEqual(keep, true);
  const down = p.posted.filter((m) => m.dir === 'down' && m.kind === 'status');
  assert.strictEqual(down.length, 1);
  fromPage({ [TAG]: 1, dir: 'up', kind: 'reply', reqId: down[0].reqId, reply: { visible: true, path: '/' } });
  assert.deepStrictEqual(plain(reply), { visible: true, path: '/' });
  assert.notStrictEqual(onMsg[0]({ kind: 'status' }, { id: 'other-ext' }, () => {}), true);
  assert.notStrictEqual(onMsg[0]({ kind: 'evil' }, { id: 'ext' }, () => {}), true);
});

// ---------- sw.js ----------

const NOON = Date.UTC(2026, 11, 1, 12, 0, 0); // Dublin 12:00, inside the active window
const NIGHT = Date.UTC(2026, 11, 1, 3, 0, 0); // Dublin 03:00, outside it
const TOKEN = 'sw-test-token-not-a-secret';

function makeSw({ token = TOKEN, tabs = [{ id: 7, active: true }], plan = { action: 'scroll', waitMs: 40000, ceiling: 200, used: 3 }, planStatus = 200, tabReply, now = NOON, recoverReply = { action: 'wait' } } = {}) {
  const reloads = [];
  const extReloads = [];
  const store = token ? { readerToken: token } : {};
  const toTabs = [];
  const updates = [];
  const fetches = [];
  const timers = [];
  const L = { msg: [], alarm: [], installed: [], startup: [] };
  const alarms = {};
  const pick = (k) => {
    const keys = k == null ? Object.keys(store) : Array.isArray(k) ? k : [k];
    const o = {};
    for (const x of keys) if (store[x] !== undefined) o[x] = JSON.parse(JSON.stringify(store[x]));
    return o;
  };
  const chrome = {
    runtime: {
      id: 'ext',
      onMessage: { addListener: (f) => L.msg.push(f) },
      onInstalled: { addListener: (f) => L.installed.push(f) },
      onStartup: { addListener: (f) => L.startup.push(f) },
      reload: () => { extReloads.push(1); },
    },
    storage: { local: { get: async (k) => pick(k), set: async (o) => { Object.assign(store, JSON.parse(JSON.stringify(o))); } } },
    alarms: { get: async (n) => alarms[n], create: (n, o) => { alarms[n] = o; }, onAlarm: { addListener: (f) => L.alarm.push(f) } },
    tabs: {
      query: async () => tabs,
      get: async (id) => ({ id }),
      reload: async (id) => { reloads.push(id); },
      update: async (id, props) => { updates.push({ id, props: plain(props) }); return { id }; },
      sendMessage: async (id, msg) => {
        toTabs.push({ id, msg: plain(msg) });
        if (tabReply) return tabReply(msg);
        if (msg.kind === 'status') return { visible: true, path: '/direct/inbox/' };
        if (msg.kind === 'act') return { accepted: true };
        return { ok: true };
      },
    },
  };
  const ctx = {
    console, chrome,
    setTimeout: (fn, ms) => { timers.push(ms); return timers.length; },
    clearTimeout: () => {},
    fetch: async (url, init) => {
      fetches.push({ url, method: (init && init.method) || 'GET', headers: Object.assign({}, init && init.headers), body: init && init.body ? JSON.parse(init.body) : undefined });
      const isPlan = /\/plan$/.test(url);
      const status = isPlan ? planStatus : 200;
      return { ok: status >= 200 && status < 300, status, json: async () => (isPlan ? plan : /\/recover$/.test(url) ? recoverReply : { ok: true }) };
    },
  };
  ctx.self = ctx;
  ctx.importScripts = (...names) => names.forEach((n) => vm.runInContext(read(path.join(EXT, n)), ctx, { filename: n }));
  ctx.__readerTest = {};
  vm.createContext(ctx);
  const clock = { t: now };
  vm.runInContext('Date.now = () => globalThis.__now()', ctx);
  ctx.__now = () => clock.t;
  vm.runInContext(read(path.join(EXT, 'sw.js')), ctx, { filename: 'sw.js' });
  const message = (msg, sender) => new Promise((resolve) => {
    let done = false;
    const sr = (r) => { done = true; resolve(r); };
    let async = false;
    for (const f of L.msg) if (f(msg, sender || { id: 'ext', tab: { id: 7 }, url: 'https://www.instagram.com/direct/inbox/' }, sr) === true) async = true;
    if (!async && !done) setImmediate(() => resolve(undefined));
  });
  return { ctx, store, toTabs, updates, fetches, timers, alarms, L, clock, message, reloads, extReloads, tick: () => ctx.__readerTest.tick() };
}

test('sw: registers a 0.5 min alarm and imports the copied core', async () => {
  const s = makeSw();
  await settle();
  assert.deepStrictEqual(plain(s.alarms['crm-reader-tick']), { periodInMinutes: 0.5 });
  assert.strictEqual(typeof s.ctx.ReaderCore.nextAction, 'function');
  assert.strictEqual(s.L.alarm.length, 1);
});

test('sw: tick polls /plan with the token, writes the ceiling, dispatches the action; result -> action event', async () => {
  const s = makeSw();
  await s.tick();
  const plan = s.fetches.find((f) => /\/plan$/.test(f.url));
  assert.strictEqual(plan.url, 'http://127.0.0.1:47321/plan');
  assert.strictEqual(plan.method, 'POST'); // Chrome omits Origin on extension GETs
  assert.strictEqual(typeof plan.body, 'object');
  assert.strictEqual(plan.headers['x-reader-token'], TOKEN);
  const kinds = s.toTabs.map((t) => t.msg.kind);
  assert.deepStrictEqual(kinds, ['status', 'ceiling', 'act']);
  assert.strictEqual(s.toTabs[1].msg.value, 200);
  assert.deepStrictEqual(s.toTabs[2].msg, { kind: 'act', action: 'scroll' });
  // pending: a second tick must not dispatch again before the result arrives
  await s.tick();
  assert.strictEqual(s.toTabs.filter((t) => t.msg.kind === 'act').length, 1);
  await s.message({ kind: 'result', result: { acted: true, kind: 'scroll' } });
  await settle();
  const ev = s.fetches.filter((f) => /\/event$/.test(f.url));
  assert.deepStrictEqual(ev.map((e) => e.body), [{ type: 'visible', detail: {} }, { type: 'action', detail: { kind: 'scroll' } }]);
  assert.ok(ev.every((e) => e.method === 'POST' && e.headers['x-reader-token'] === TOKEN));
  assert.strictEqual(s.store.nextAt, NOON + 40000);
  // honours waitMs: no new plan poll until nextAt
  const polls = () => s.fetches.filter((f) => /\/plan$/.test(f.url)).length;
  s.clock.t = NOON + 20000;
  await s.tick();
  assert.strictEqual(polls(), 1);
  assert.ok(s.timers.includes(20000 + 50), 'short remaining wait handed to setTimeout');
  s.clock.t = NOON + 40001;
  await s.tick();
  assert.strictEqual(polls(), 2);
  // the token never travels to the tab
  assert.ok(!JSON.stringify(s.toTabs).includes(TOKEN));
  assert.ok(s.fetches.every((f) => f.url.startsWith('http://127.0.0.1:47321/')));
});

test('sw: trip and hidden results become events; a budget refusal is a quiet budget event (no error)', async () => {
  const s = makeSw();
  await s.message({ kind: 'result', result: { acted: true, kind: 'open', ok: false, trip: '2 empty thread panes in a row, last 1 (action 9, t)' } });
  await s.message({ kind: 'result', result: { acted: false, kind: 'scroll', reason: 'tripped', detail: 'banner: Try again later (action 3, t)' } });
  await s.message({ kind: 'result', result: { acted: false, kind: 'scroll', reason: 'hidden' } });
  await s.message({ kind: 'result', result: { acted: false, kind: 'scroll', reason: 'budget', detail: '200/200' } });
  await s.message({ kind: 'result', result: { acted: false, kind: 'scroll', reason: 'busy' } });
  await settle();
  const ev = s.fetches.filter((f) => /\/event$/.test(f.url)).map((e) => e.body);
  assert.deepStrictEqual(ev, [
    { type: 'action', detail: { kind: 'open' } },
    { type: 'trip', detail: { reason: '2 empty thread panes in a row, last 1 (action 9, t)' } },
    { type: 'trip', detail: { reason: 'banner: Try again later (action 3, t)' } },
    { type: 'hidden', detail: {} },
    { type: 'budget', detail: {} },
  ]);
});

test('sw: a yield result is posted as a yield event (with the lease end), never as an error', async () => {
  const s = makeSw();
  const L1 = NOON + 600000;
  await s.message({ kind: 'result', result: { acted: false, kind: 'scroll', reason: 'yield', detail: NOON + 300000 } });
  await settle();
  assert.strictEqual(s.store.nextAt, NOON + 300000, 'no polling before the lease can lapse');
  await s.message({ kind: 'result', result: { acted: false, kind: 'reload', reason: 'yield', detail: L1 } });
  s.clock.t = L1 + 1;
  await s.message({ kind: 'result', result: { acted: false, kind: 'scroll', reason: 'yield', detail: 'junk' } });
  await settle();
  const ev = s.fetches.filter((f) => /\/event$/.test(f.url)).map((e) => e.body);
  assert.deepStrictEqual(ev, [
    { type: 'yield', detail: { until: NOON + 300000 } },
    { type: 'yield', detail: { until: L1 } },
    { type: 'yield', detail: {} },
  ]);
  assert.strictEqual(s.store.nextAt, L1 + 1 + 30000, 'next alarm tick tries again');
  assert.ok(!s.toTabs.length);
});

test('sw: forwards valid captures only, from instagram tabs only', async () => {
  const s = makeSw();
  const cap = { at: 1, source: 'reload', username: 'u', title: 't', thread_fbid: '110000000000001', thread_key: 'k', folder: 'f', read_fields: {}, msgs: [] };
  await s.message({ kind: 'capture', capture: cap });
  await s.message({ kind: 'capture', capture: Object.assign({}, cap, { thread_fbid: 'abc' }) });
  await s.message({ kind: 'capture', capture: cap }, { id: 'ext', tab: { id: 9 }, url: 'https://evil.example/' });
  await s.message({ kind: 'capture', capture: cap }, { id: 'other', tab: { id: 9 }, url: 'https://www.instagram.com/' });
  await settle();
  const posts = s.fetches.filter((f) => /\/capture$/.test(f.url));
  assert.strictEqual(posts.length, 1);
  assert.deepStrictEqual(posts[0].body, cap);
});

test('sw: no IG tab -> one no-ig-tab error per hour; non-2xx plan -> wait; no token -> idle', async () => {
  const s = makeSw({ tabs: [] });
  await s.tick();
  s.clock.t += 30000;
  await s.tick();
  let errs = s.fetches.filter((f) => /\/event$/.test(f.url));
  assert.deepStrictEqual(errs.map((e) => e.body), [{ type: 'error', detail: { message: 'no-ig-tab' } }]);
  s.clock.t += 3600000;
  await s.tick();
  errs = s.fetches.filter((f) => /\/event$/.test(f.url));
  assert.strictEqual(errs.length, 2);

  const b = makeSw({ planStatus: 500 });
  await b.tick();
  assert.ok(!b.toTabs.some((t) => t.msg.kind === 'act'));
  assert.strictEqual(b.store.nextAt, undefined);

  const n = makeSw({ token: '' });
  await n.tick();
  assert.strictEqual(n.fetches.length, 0);
  assert.strictEqual(n.toTabs.length, 0);
});

test('sw: never acts outside the Dublin active window, whatever the plan says', async () => {
  const s = makeSw({ now: NIGHT, plan: { action: 'reload', waitMs: 30000, ceiling: 200, used: 0 } });
  await s.tick();
  assert.ok(!s.toTabs.some((t) => t.msg.kind === 'act'));
});

test('sw: a hidden tab is reported once, then visible again when it comes back', async () => {
  let visible = false;
  const s = makeSw({ plan: { action: 'wait', waitMs: 30000, ceiling: 200, used: 0 }, tabReply: (m) => (m.kind === 'status' ? { visible, path: '/' } : { ok: true }) });
  await s.tick();
  s.clock.t += 31000;
  await s.tick();
  visible = true;
  s.clock.t += 31000;
  await s.tick();
  let ev = s.fetches.filter((f) => /\/event$/.test(f.url)).map((e) => e.body.type);
  assert.deepStrictEqual(ev, ['hidden', 'visible']);
  // unchanged visibility is still re-posted every 10 min, so a lost answer cannot wedge the service
  s.clock.t += 11 * 60000;
  await s.tick();
  ev = s.fetches.filter((f) => /\/event$/.test(f.url)).map((e) => e.body.type);
  assert.deepStrictEqual(ev, ['hidden', 'visible', 'visible']);
});

test('sw: options health check answers the extension page only', async () => {
  const s = makeSw();
  const r = await s.message({ kind: 'health' }, { id: 'ext', url: 'chrome-extension://ext/options.html' });
  assert.deepStrictEqual(plain(r), { ok: true, status: 200 });
  const t = await s.message({ kind: 'health' }, { id: 'ext', tab: { id: 7 }, url: 'https://www.instagram.com/' });
  assert.strictEqual(t, undefined);
  const hf = s.fetches.find((f) => /\/health$/.test(f.url));
  assert.strictEqual(hf.method, 'POST');
});

// ---------- manifest, core copy, snippet, extension id ----------

test('manifest: MV3, main.js MAIN at document_start, bridge isolated at idle, minimal permissions', () => {
  const m = JSON.parse(read(path.join(EXT, 'manifest.json')));
  assert.strictEqual(m.manifest_version, 3);
  assert.deepStrictEqual(m.permissions, ['storage', 'alarms']);
  assert.deepStrictEqual(m.host_permissions, ['https://www.instagram.com/*', 'http://127.0.0.1:47321/*']);
  assert.strictEqual(m.optional_permissions, undefined);
  assert.strictEqual(m.background.service_worker, 'sw.js');
  assert.strictEqual(m.background.type, undefined, 'classic worker (importScripts core.js)');
  const main = m.content_scripts.find((c) => c.js.includes('main.js'));
  const bridge = m.content_scripts.find((c) => c.js.includes('bridge.js'));
  assert.deepStrictEqual([main.world, main.run_at], ['MAIN', 'document_start']);
  assert.deepStrictEqual(main.matches, ['https://www.instagram.com/*']);
  assert.ok(bridge.world === undefined || bridge.world === 'ISOLATED');
  assert.strictEqual(bridge.run_at, 'document_idle');
  assert.deepStrictEqual(bridge.matches, ['https://www.instagram.com/*']);
  assert.strictEqual(m.content_scripts.length, 2);
  assert.strictEqual(m.options_page, 'options.html');
  assert.strictEqual(m.externally_connectable, undefined);
  assert.strictEqual(m.web_accessible_resources, undefined);
  if (m.key !== undefined) assert.match(m.key, /^[A-Za-z0-9+/]+=*$/);
  for (const f of ['main.js', 'bridge.js', 'sw.js', 'options.html', 'options.js', 'core.js', 'README.md']) {
    assert.ok(fs.existsSync(path.join(EXT, f)), f);
  }
  assert.ok(!/<script>/.test(read(path.join(EXT, 'options.html'))), 'no inline script');
  assert.match(read(path.join(EXT, 'options.html')), /type="password"/);
});

test('core.js in the extension is byte-identical to reader/core.js; copy-core.js copies it', () => {
  assert.ok(fs.readFileSync(path.join(EXT, 'core.js')).equals(fs.readFileSync(CORE)));
  assert.match(read(path.join(EXT, 'copy-core.js')), /reader['"],?\s*['"]core\.js|\.\.\/reader\/core\.js/);
});

test('snippet: BUDGET from igt2_ceiling (live, positive integer, else 120)', () => {
  const src = read(SNIPPET);
  assert.match(src, /igt2_ceiling/);
  const run = (ceil) => {
    const p = makePage();
    if (ceil !== undefined) p.local.setItem('igt2_ceiling', ceil);
    p.run(SNIPPET);
    return p;
  };
  assert.strictEqual(run('200').ctx.IGT.stats().budgetLeft, 200);
  assert.strictEqual(run(undefined).ctx.IGT.stats().budgetLeft, 120);
  assert.strictEqual(run('0').ctx.IGT.stats().budgetLeft, 120);
  assert.strictEqual(run('junk').ctx.IGT.stats().budgetLeft, 120);
  const p = run('120');
  p.local.setItem('igt2_ceiling', '300');
  assert.strictEqual(p.ctx.IGT.stats().budgetLeft, 300, 'read live, not frozen at paste time');
});

test('snippet: budget guard uses the shared ceiling', async () => {
  const p = makePage();
  p.local.setItem('igt2_ceiling', '1');
  p.run(SNIPPET);
  await p.ctx.IGT.pace('a');
  await assert.rejects(p.ctx.IGT.pace('b'), /daily budget spent \(1\)/);
});

test('snippet: hook install guarded by __igtHooked; reuses __igtCap; own hook shares cap and adds ids fields', async () => {
  assert.match(read(SNIPPET), /if \(!window\.__igtHooked\)/);
  const a = makePage();
  const shared = [{ ids: ['1'] }];
  a.ctx.__igtHooked = true;
  a.ctx.__igtCap = shared;
  const f = a.ctx.fetch;
  a.run(SNIPPET);
  assert.strictEqual(a.ctx.fetch, f);
  assert.strictEqual(a.ctx.IGT.cap, shared);

  const b = makePage();
  b.run(SNIPPET);
  assert.strictEqual(b.ctx.__igtHooked, true);
  assert.strictEqual(b.ctx.__igtCap, b.ctx.IGT.cap);
  await b.ctx.fetch('/api/graphql', { method: 'POST', body: THREAD_BODY });
  await settle();
  const c = b.ctx.IGT.cap[0];
  assert.strictEqual(c.thread_fbid, '110000000000001');
  assert.strictEqual(c.thread_key, '340282366841710301');
  assert.ok(c.ids.includes('110000000000001'));
});

test('snippet: BLOCK list unchanged and ALLOW gains nothing', () => {
  const src = read(SNIPPET);
  assert.ok(src.includes("const BLOCK = [/\\/direct_v2\\//, /\\/users\\/\\d+\\/info\\//, /web_profile_info/, /\\/api\\/graphql/, /\\/graphql\\/query/];"));
  assert.ok(src.includes("const ALLOW = [/^\\/api\\/v1\\/media\\/\\d+(_\\d+)?\\/(comments|likers)\\//, /^\\/api\\/v1\\/media\\/\\d+(_\\d+)?\\/comments\\/\\d+\\/child_comments\\//];"));
});

test('ext-id: 32 chars a-p, stable, matches the manifest key; service CLI defaults to it', () => {
  const X = require('../01_capture/instagram/reader/ext-id.js');
  const m = JSON.parse(read(path.join(EXT, 'manifest.json')));
  const id = X.extensionIdFromKey(m.key);
  assert.match(id, /^[a-p]{32}$/);
  assert.strictEqual(X.extensionIdFromKey(m.key), id);
  assert.strictEqual(X.EXTENSION_ORIGIN, 'chrome-extension://' + id);
  // sha256('') = e3b0c44298fc1c149afbf4c8996fb924... -> e=o 3=d b=l 0=a ...
  assert.strictEqual(X.extensionIdFromKey(''), 'odlameecjipmbmbejkplpemijjgpljce');
  assert.match(read(path.join(ROOT, '01_capture', 'instagram', 'reader', 'service.js')), /EXTENSION_ORIGIN/);
});

// ---------- final-review fixes (C1, C2, I1, I4, I8) ----------

test('C2: the reader share: missing readerCap refuses, calls >= min(readerCap, ceiling - 80) is a budget refusal', async () => {
  const core = require(CORE);
  const p = loadMain();
  threadList(p);
  assert.strictEqual(p.T().CLAUDE_RESERVE, core.CLAUDE_RESERVE, 'main.js reserve equals core.CLAUDE_RESERVE');
  const raw = p.ctx.__readerTest.act; // no readerCap default
  for (const bad of [undefined, null, -1, 2.5, '120']) {
    const r = plain(await raw({ action: 'scroll', readerCap: bad }));
    assert.deepStrictEqual([r.acted, r.reason, r.detail], [false, 'error', 'no reader cap'], String(bad));
  }
  assert.strictEqual(p.local.getItem(dayKey()), null, 'nothing counted');
  const rec = (calls) => p.local.setItem(dayKey(), JSON.stringify({ calls, profile: 0, api: 0, dom: calls, apiTripped: null, domTripped: null, last: 0, emptyRun: 0 }));
  p.local.setItem('igt2_ceiling', '200');
  rec(120);
  let r = plain(await raw({ action: 'scroll', readerCap: 120 }));
  assert.deepStrictEqual([r.acted, r.reason], [false, 'budget']);
  r = plain(await raw({ action: 'scroll', readerCap: 500 })); // never past ceiling - 80, whatever the service says
  assert.deepStrictEqual([r.acted, r.reason], [false, 'budget']);
  rec(119);
  r = plain(await raw({ action: 'scroll', readerCap: 120 }));
  assert.strictEqual(r.acted, true);
  assert.strictEqual(p.state().calls, 120);
  // Claude's IGT still has its 80 under the same ceiling
  p.run(SNIPPET);
  assert.strictEqual(p.ctx.IGT.stats().budgetLeft, 80);
});

test('I4: status reports breaker stamps of today and yesterday (Dublin), whoever wrote them; junk is skipped', () => {
  const now = Date.UTC(2026, 11, 2, 9, 0); // 2026-12-02 09:00 Dublin
  const p = loadMain({ now });
  const st = (o) => JSON.stringify(Object.assign({ calls: 1, profile: 0, api: 0, dom: 1, apiTripped: null, domTripped: null, last: 0, emptyRun: 0 }, o));
  p.local.setItem('igt2_state_2026-12-01', st({ domTripped: 'banner: Try again later (action 9, 2026-12-01T22:00:00.000Z)' }));
  p.local.setItem('igt2_state_2026-12-02', st({ apiTripped: '429 json /api/v1/media/1/comments/ (action 2, x)' }));
  p.local.setItem('igt2_state_2026-11-30', st({ domTripped: 'old' }));
  assert.deepStrictEqual(plain(p.T().tripStamps()), [
    { date: '2026-12-01', dom: 'banner: Try again later (action 9, 2026-12-01T22:00:00.000Z)', api: null },
    { date: '2026-12-02', dom: null, api: '429 json /api/v1/media/1/comments/ (action 2, x)' },
  ]);
  p.local.setItem('igt2_state_2026-12-01', '{corrupt');
  assert.strictEqual(plain(p.T().tripStamps()).length, 1);
  p.down({ kind: 'ready' });
  p.down({ kind: 'status', reqId: 3 });
  assert.strictEqual(p.up('reply').find((m) => m.reqId === 3).reply.trips.length, 1);
  // spring-forward day: yesterday is the calendar day before, not now - 24 h
  const q = loadMain({ now: Date.UTC(2026, 2, 30, 0, 30) }); // 01:30 IST on 2026-03-30
  q.local.setItem('igt2_state_2026-03-29', st({ domTripped: 'x' }));
  assert.deepStrictEqual(plain(q.T().tripStamps()).map((x) => x.date), ['2026-03-29']);
});

test('I1/I8: captures carry user_count and page_at; reload captures after 30 s on the page are tagged page', async () => {
  const t0 = Date.UTC(2026, 11, 1, 12, 0);
  const p = loadMain({ now: t0 });
  p.down({ kind: 'ready' });
  await p.ctx.fetch('/api/graphql', { method: 'POST', body: THREAD_BODY });
  await settle();
  p.clock.t = t0 + 31000;
  await p.ctx.fetch('/api/graphql', { method: 'POST', body: THREAD_BODY });
  await settle();
  const caps = p.up('capture').map((m) => m.capture);
  assert.deepStrictEqual(caps.map((c) => [c.source, c.page_at, c.user_count]), [['reload', t0, 1], ['page', t0, 1]]);
  const group = JSON.parse(FIXTURE);
  group.data.get_slide_thread_nullable.as_ig_direct_thread.users.push({ username: 'synthetic_second' });
  assert.strictEqual(p.T().parseThreadPayload(JSON.stringify(group)).user_count, 2);
});

test('sw: act carries the plan readerCap; trip stamps are posted as a trips event; no-ig-tab only inside the window', async () => {
  const stamps = [{ date: '2026-12-01', dom: 'banner: x (action 1, t)', api: null }];
  const s = makeSw({
    plan: { action: 'scroll', waitMs: 40000, ceiling: 200, readerCap: 120, used: 3 },
    tabReply: (m) => (m.kind === 'status' ? { visible: true, path: '/direct/inbox/', trips: stamps } : m.kind === 'act' ? { accepted: true } : { ok: true }),
  });
  await s.tick();
  assert.deepStrictEqual(s.toTabs.find((t) => t.msg.kind === 'act').msg, { kind: 'act', action: 'scroll', readerCap: 120 });
  const ev = s.fetches.filter((f) => /\/event$/.test(f.url)).map((e) => e.body);
  assert.deepStrictEqual(ev.find((e) => e.type === 'trips'), { type: 'trips', detail: { stamps } });
  const night = makeSw({ tabs: [], now: NIGHT });
  await night.tick();
  assert.strictEqual(night.fetches.length, 0, 'no IG tab at night is not an error');
});

test('bridge: act relays readerCap', () => {
  const { p, onMsg } = makeBridge();
  onMsg[0]({ kind: 'act', action: 'open', threadId: '123456', readerCap: 120, token: 'x' }, { id: 'ext' }, () => {});
  const down = p.posted.filter((m) => m.dir === 'down' && m.kind === 'act');
  assert.deepStrictEqual([down[0].action, down[0].threadId, down[0].readerCap, down[0].token], ['open', '123456', 120, undefined]);
});

test('snippet: an unreadable record at paste time is never overwritten and every action is refused (fail closed)', async () => {
  const p = makePage();
  okPane(p);
  p.local.setItem(dayKey(), '{corrupt');
  p.run(SNIPPET);
  assert.strictEqual(p.local.getItem(dayKey()), '{corrupt', 'the paste wrote nothing over it');
  await assert.rejects(p.ctx.IGT.pace('x'), /unreadable; refusing to act/);
  await assert.rejects(p.ctx.IGT.open('110000000000001'), /unreadable/);
  p.ctx.IGT.ok(); // the manual reporters write nothing either
  assert.strictEqual(p.local.getItem(dayKey()), '{corrupt');
  // once the record reads again (someone repaired it), actions resume from its real count
  p.local.setItem(dayKey(), JSON.stringify({ calls: 7, profile: 0, api: 0, dom: 7, apiTripped: null, domTripped: null, last: 0, emptyRun: 0 }));
  await p.ctx.IGT.pace('y');
  assert.strictEqual(p.state().calls, 8);
});

test('snippet: switching to a new Dublin day whose record is unreadable keeps it and refuses', async () => {
  const p = makePage({ now: Date.UTC(2026, 11, 1, 23, 50) });
  okPane(p);
  p.run(SNIPPET);
  await p.ctx.IGT.pace('late');
  p.local.setItem('igt2_state_2026-12-02', 'not json');
  p.clock.t = Date.UTC(2026, 11, 2, 0, 20);
  await assert.rejects(p.ctx.IGT.pace('after midnight'), /igt2_state_2026-12-02 is unreadable/);
  assert.strictEqual(p.local.getItem('igt2_state_2026-12-02'), 'not json');
  assert.strictEqual(JSON.parse(p.local.getItem('igt2_state_2026-12-01')).calls, 1, 'yesterday untouched');
});

test('re-review: status reports the shared igt2 count of today; sw passes it to /plan (null when unreadable)', async () => {
  const p = loadMain({ now: Date.UTC(2026, 11, 1, 12, 0) });
  p.local.setItem('igt2_state_2026-12-01', JSON.stringify({ calls: 97, profile: 0, api: 0, dom: 97, apiTripped: null, domTripped: null, last: 0, emptyRun: 0 }));
  p.down({ kind: 'ready' });
  p.down({ kind: 'status', reqId: 4 });
  const rep = p.up('reply').find((m) => m.reqId === 4).reply;
  assert.deepStrictEqual([rep.day, rep.calls], ['2026-12-01', 97]);
  p.local.setItem('igt2_state_2026-12-01', '{corrupt');
  p.down({ kind: 'status', reqId: 5 });
  assert.strictEqual(p.up('reply').find((m) => m.reqId === 5).reply.calls, null);
  const s = makeSw({ tabReply: (m) => (m.kind === 'status' ? { visible: true, path: '/direct/inbox/', trips: [], day: '2026-12-01', calls: 97 } : m.kind === 'act' ? { accepted: true } : { ok: true }) });
  await s.tick();
  const sp = s.fetches.find((f) => /\/plan/.test(f.url));
  assert.deepStrictEqual([sp.method, sp.url, sp.body], ['POST', 'http://127.0.0.1:47321/plan', { calls: 97, day: '2026-12-01' }]);
  const n = makeSw({ tabReply: (m) => (m.kind === 'status' ? { visible: true, path: '/', trips: [], day: '2026-12-01', calls: null } : { ok: true }) });
  await n.tick();
  const np = n.fetches.find((f) => /\/plan/.test(f.url));
  assert.deepStrictEqual([np.method, np.url, np.body], ['POST', 'http://127.0.0.1:47321/plan', {}]);
});

// ---------- Phase 9: followers and likers lists ----------

const FOLLOWERS_REPLY = read(path.join(__dirname, 'fixtures', 'ig-followers-reply.json'));
const LIKERS_REPLY = read(path.join(__dirname, 'fixtures', 'ig-likers-reply.json'));
const LIKERS_BODY = 'av=1&fb_api_req_friendly_name=PolarisPostLikedByListDialogQuery&variables=%7B%7D&doc_id=2';
const OWNER_PATH = '/coach_/';
const respond = (u, body) => (/\/api\/v1\/friendships\/\d+\/followers\//.test(u) ? FOLLOWERS_REPLY : /PolarisPostLikedByListDialogQuery/.test(body) ? LIKERS_REPLY : undefined);

test('parsePeople reads the followers fixture and the likers fixture: usernames, names (and follows) and the picture link; junk -> null', () => {
  const p = loadMain();
  assert.deepStrictEqual(plain(p.T().parsePeople(FOLLOWERS_REPLY)), { list: 'followers', users: [
    { username: 'fake_user_01', full_name: 'Fake One', pic: 'https://example.invalid/a.jpg' }, { username: 'fake.user_02', full_name: 'Fake Two 🦋', pic: 'https://example.invalid/b.jpg' }] });
  assert.deepStrictEqual(plain(p.T().parsePeople(LIKERS_REPLY)), { list: 'likers', users: [
    { username: 'fake_liker_01', full_name: 'Liker One', follows: true, pic: 'https://example.invalid/c.jpg' }, { username: 'fake_liker_02', full_name: '', follows: false, pic: 'https://example.invalid/d.jpg' }] });
  for (const junk of ['not json', '{"data":{}}', '{"users":"x"}', FIXTURE]) assert.strictEqual(p.T().parsePeople(junk), null);
});

test('a followers reply on her profile is posted as kind people, not as a capture; on another profile it is dropped', async () => {
  const p = loadMain({ pathname: OWNER_PATH, respond });
  p.down({ kind: 'ready' });
  await p.ctx.fetch('/api/v1/friendships/123/followers/?count=12&search_surface=follow_list_page', { method: 'GET' });
  await settle();
  assert.deepStrictEqual(p.up('people').map((m) => m.people), [{ list: 'followers', source: 'nav', users: [
    { username: 'fake_user_01', full_name: 'Fake One', pic: 'https://example.invalid/a.jpg' }, { username: 'fake.user_02', full_name: 'Fake Two 🦋', pic: 'https://example.invalid/b.jpg' }] }]);
  assert.strictEqual(p.up('capture').length, 0);
  const q = loadMain({ pathname: '/someone_else/', respond });
  q.down({ kind: 'ready' });
  await q.ctx.fetch('/api/v1/friendships/456/followers/?count=12', { method: 'GET' });
  await settle();
  assert.strictEqual(q.up('people').length, 0);
});

test('a likers reply on /p/<code>/ (dialog) or /p/<code>/liked_by/ is posted with the shortcode; nowhere else', async () => {
  const d = loadMain({ pathname: '/p/DxFake001/', respond });
  d.down({ kind: 'ready' });
  await d.ctx.fetch('/api/graphql', { method: 'POST', body: LIKERS_BODY });
  await settle();
  assert.deepStrictEqual(d.up('people').map((x) => x.people.shortcode), ['DxFake001']);
  const p = loadMain({ pathname: '/p/DxFake001/liked_by/', respond });
  p.down({ kind: 'ready' });
  await p.ctx.fetch('/api/graphql', { method: 'POST', body: LIKERS_BODY });
  await settle();
  const m = p.up('people').map((x) => x.people);
  assert.deepStrictEqual(m.map((x) => [x.list, x.shortcode, x.source, x.users.length]), [['likers', 'DxFake001', 'nav', 2]]);
  const q = loadMain({ pathname: '/direct/inbox/', respond });
  q.down({ kind: 'ready' });
  await q.ctx.fetch('/api/graphql', { method: 'POST', body: LIKERS_BODY });
  await settle();
  assert.strictEqual(q.up('people').length, 0);
});

test('act followers with a bad target -> error, nothing counted', async () => {
  const p = loadMain();
  for (const target of ['Bad Name', '', undefined, '../x']) {
    const r = plain(await p.T().act({ action: 'followers', target }));
    assert.deepStrictEqual([r.acted, r.reason], [false, 'error'], String(target));
  }
  assert.strictEqual(p.local.getItem(dayKey()), null, 'nothing counted');
});

// Edgar 2026-12-06: the Notifications side pane (heart in the left bar) -> its "Follows" tab -> the rows.
function followsPane(rowsSpec) {
  const clicks = [];
  let open = false;
  const tab = el({ innerText: 'Follows', click: () => { clicks.push('follows'); } });
  const bell = { querySelector: (s) => (s === 'svg[aria-label="Notifications"]' ? {} : null), click: () => { clicks.push('bell'); open = true; } };
  const row = ([user, label, age, text]) => {
    const r = el({ innerText: user + '\n ' + (text || 'started following you from your reel.') + ' ' + age + '\n' + label,
      querySelector: (s) => (s === 'a[href^="/"]' ? { getAttribute: () => '/' + user + '/' } : null) });
    return el({ innerText: label, parentElement: el({ innerText: label, parentElement: r }) });
  };
  const suggestion = el({ innerText: 'Follow', parentElement: el({ innerText: 'Suggested for you ... started following you ... started following you' }) });
  const qa = {};
  Object.defineProperty(qa, 'a', { get: () => [{ querySelector: () => null }, bell] });
  Object.defineProperty(qa, '[role="tab"]', { get: () => (open ? [el({ innerText: 'All' }), tab] : []) });
  Object.defineProperty(qa, 'button', { get: () => (clicks.includes('follows') ? rowsSpec.map(row).concat([suggestion]) : []) });
  return { qa, clicks, openPane: () => { open = true; } };
}

test('act followers: one counted action opens the Notifications pane, clicks Follows, posts each row once with follows and followed_at; no navigation', async () => {
  const { qa, clicks } = followsPane([
    ['fake_new', 'Follow Back', '12h'], ['fake_mutual', 'Following', '6d', 'started following you.'],
    ['fake_new', 'Follow Back', '12h'], ['fake_old', 'Follow Back', 'Nov 29'], ['fake_x', 'Follow', '1h', 'liked your story.'],
  ]);
  const p = loadMain({ pathname: '/', qa });
  p.down({ kind: 'ready' });
  const before = Date.now();
  const r = plain(await p.T().act({ action: 'followers', target: 'coach_', readerCap: 200 }));
  assert.deepStrictEqual([r.acted, r.kind, r.rows], [true, 'followers', 3]);
  assert.deepStrictEqual(clicks, ['bell', 'follows']);
  assert.deepStrictEqual(p.assigned, [], 'no page load');
  assert.strictEqual(p.state().calls, 1);
  const users = p.up('people').flatMap((m) => m.people.users);
  assert.deepStrictEqual(users.map((u) => [u.username, u.follows]), [['fake_new', false], ['fake_mutual', true], ['fake_old', false]]);
  const h = (u) => (before - users.find((x) => x.username === u).followed_at) / 3600000;
  assert.ok(Math.abs(h('fake_new') - 12) < 0.1, 'from "12h"');
  assert.ok(Math.abs(h('fake_mutual') - 144) < 0.1, 'from "6d"');
  assert.ok(h('fake_old') > 0, 'from "Nov 29": in the past');
  assert.ok(p.up('people').every((m) => m.people.list === 'followers' && m.people.source === 'nav'));
});

test('act followers with the pane already on Follows does not click the heart again (it would close the pane)', async () => {
  const { qa, clicks, openPane } = followsPane([['fake_new', 'Follow Back', '2h']]);
  openPane();
  const p = loadMain({ pathname: '/', qa });
  p.down({ kind: 'ready' });
  await p.T().act({ action: 'followers', target: 'coach_', readerCap: 200 });
  assert.deepStrictEqual(clicks, ['follows']);
});

test('act likers loads the post fresh (one counted action, flag in session), then the new page clicks its likes link (2026-12-12)', async () => {
  const p = loadMain();
  assert.strictEqual(plain(await p.T().act({ action: 'likers', target: 'bad/../x' })).reason, 'error');
  p.down({ kind: 'ready' });
  p.T().act({ action: 'likers', target: 'DxFake001' }); // never settles: the page unloads, as with a reload
  await settle();
  assert.deepStrictEqual(p.assigned, ['/p/DxFake001/'], 'a full page load, not an in-page open');
  assert.deepStrictEqual(p.pushes, []);
  assert.deepStrictEqual(JSON.parse(p.session.getItem('crm_reader_outbox')), { acted: true, kind: 'likers' });
  assert.strictEqual(p.state().calls, 1);
  assert.strictEqual(JSON.parse(p.session.getItem('crm_likers_click')).target, 'DxFake001');

  // the fresh page: the flag makes it click the likes link once; a likers reply from any graphql endpoint is kept
  let clicked = 0;
  let ctxRef = null;
  const BODY = 'fb_api_req_friendly_name=PolarisLikersRenamedQuery';
  const n = loadMain({ pathname: '/p/DxFake001/', session: p.session,
    respond: (u, body) => (/\/graphql\/query/.test(u) && /Renamed/.test(body) ? LIKERS_REPLY : undefined),
    q: { 'a[href="/p/DxFake001/liked_by/"]': { click: () => { clicked++; ctxRef.fetch('https://www.instagram.com/graphql/query', { method: 'POST', body: BODY }); } } } });
  ctxRef = n.ctx;
  n.down({ kind: 'ready' });
  await settle(200);
  assert.strictEqual(clicked, 1);
  assert.strictEqual(n.session.getItem('crm_likers_click'), null, 'the flag is used once');
  const people = n.up('people').map((m) => m.people);
  assert.deepStrictEqual([people.length, people[0].list, people[0].shortcode], [1, 'likers', 'DxFake001']);
  assert.strictEqual(n.state(), null, 'the click is not a second count');

  // a page on another post clicks nothing
  let other = 0;
  const m = loadMain({ pathname: '/p/OtherPost1/', q: { 'a[href="/p/OtherPost1/liked_by/"]': { click: () => { other++; } } } });
  m.down({ kind: 'ready' });
  await settle(100);
  assert.strictEqual(other, 0);
});

test('escroll without a dialog list -> error, nothing counted; with one -> one counted scroll step', async () => {
  const p = loadMain({ pathname: OWNER_PATH });
  const r = plain(await p.T().act({ action: 'escroll' }));
  assert.deepStrictEqual([r.acted, r.reason, r.detail], [false, 'error', 'list not found']);
  assert.strictEqual(p.local.getItem(dayKey()), null);
  const list = el({ scrollHeight: 4000, clientHeight: 500, __overflow: 'auto' });
  list.scrollBy = (x, y) => p.scrolls.push(y);
  p.q['[role="dialog"]'] = { querySelectorAll: (sel) => (sel === 'div' ? [el({}), list] : []) };
  const ok = plain(await p.T().act({ action: 'escroll' }));
  assert.deepStrictEqual(ok, { acted: true, kind: 'escroll' });
  assert.ok(p.scrolls.length >= 3);
  assert.strictEqual(p.state().calls, 1);
});

test('sw: a followers plan passes its target; the result posts an action event with the target', async () => {
  const s = makeSw({ plan: { action: 'followers', target: 'coach_', waitMs: 40000, ceiling: 280, readerCap: 200, used: 3 } });
  await s.tick();
  const act = s.toTabs.find((t) => t.msg.kind === 'act').msg;
  assert.deepStrictEqual([act.action, act.target], ['followers', 'coach_']);
  await s.message({ kind: 'result', result: { acted: true, kind: 'followers' } });
  await settle();
  const ev = s.fetches.find((f) => /\/event$/.test(f.url) && f.body.type === 'action');
  assert.deepStrictEqual(plain(ev.body.detail), { kind: 'followers', target: 'coach_' });
});

test('sw: a people message with an invalid user is dropped; a valid one is posted to /people', async () => {
  const s = makeSw();
  await s.message({ kind: 'people', people: { list: 'followers', source: 'nav', users: [{ username: 'Bad Name', full_name: '' }] } });
  await settle();
  assert.strictEqual(s.fetches.filter((f) => /\/people$/.test(f.url)).length, 0);
  await s.message({ kind: 'people', people: { list: 'likers', shortcode: 'DxFake001', source: 'nav', users: [{ username: 'fake_a', full_name: 'A', follows: true }] } });
  await settle();
  const sent = s.fetches.filter((f) => /\/people$/.test(f.url));
  assert.deepStrictEqual(sent.map((f) => [f.method, f.body.list, f.body.users.length]), [['POST', 'likers', 1]]);
});

test('sw: the IG tab is made non-discardable, so Memory Saver cannot drop it while Chrome is minimized', async () => {
  const s = makeSw({ plan: { action: 'wait', waitMs: 30000, ceiling: 200, used: 0 } });
  await s.tick();
  assert.ok(s.updates.length >= 1);
  assert.deepStrictEqual(s.updates[0].props, { autoDiscardable: false });
});


// ---------- self-recovery (2026-12-11) ----------

const deadPage = (msg) => (msg.kind === 'status' ? null : { ok: true });
const paths = (s) => s.fetches.map((f) => f.url.replace('http://127.0.0.1:47321', ''));

test('sw: a page that stops answering for 3 min asks /recover; a grant reloads the same tab, a wait does not', async () => {
  const s = makeSw({ tabReply: deadPage, recoverReply: { action: 'recover' } });
  await s.tick();
  assert.strictEqual(s.store.deadSince, NOON);
  s.clock.t += 2 * 60000; await s.tick();
  assert.ok(!paths(s).includes('/recover'));
  assert.ok(!paths(s).includes('/plan')); // a dead page is never planned for
  s.clock.t += 61000; await s.tick();
  assert.deepStrictEqual(paths(s).filter((p) => p === '/recover'), ['/recover']);
  assert.deepStrictEqual(s.reloads, [7]);
  assert.strictEqual(s.store.deadSince, s.clock.t); // the next try waits another 3 min (the service: 15)

  const w = makeSw({ tabReply: deadPage });
  await w.tick(); w.clock.t += 4 * 60000; await w.tick();
  assert.ok(paths(w).includes('/recover'));
  assert.deepStrictEqual(w.reloads, []);
});

test('sw: never reloads a login/challenge page or a loading tab; an answering page clears the dead mark', async () => {
  const b = makeSw({ tabs: [{ id: 7, active: true, url: 'https://www.instagram.com/challenge/abc/' }], tabReply: deadPage, recoverReply: { action: 'recover' } });
  await b.tick(); b.clock.t += 4 * 60000; await b.tick();
  assert.ok(!paths(b).includes('/recover'));
  assert.deepStrictEqual(b.reloads, []);
  assert.ok(b.fetches.some((f) => /\/event$/.test(f.url) && /login\/challenge/.test(f.body.detail.message)));

  const l = makeSw({ tabs: [{ id: 7, active: true, status: 'loading' }], tabReply: deadPage });
  await l.tick();
  assert.strictEqual(l.store.deadSince, undefined);

  let dead = true;
  const a = makeSw({ tabReply: (msg) => (msg.kind === 'status' && dead ? null : msg.kind === 'status' ? { visible: true } : { accepted: true }) });
  await a.tick();
  assert.strictEqual(a.store.deadSince, NOON);
  dead = false; a.clock.t += 30000; await a.tick();
  assert.strictEqual(a.store.deadSince, null);
});

test('sw: plan reloadExt reloads the extension and acts on nothing', async () => {
  const s = makeSw({ plan: { action: 'scroll', waitMs: 40000, ceiling: 200, reloadExt: true } });
  await s.tick();
  assert.strictEqual(s.extReloads.length, 1);
  assert.ok(!s.toTabs.some((t) => t.msg.kind === 'act'));
});

test('sw: a long wait pings the service every minute; a wake answer ends the wait', async () => {
  const s = makeSw({ plan: { action: 'wait', waitMs: 3600000, ceiling: 200 } });
  await s.tick();
  const pings = () => paths(s).filter((p) => p === '/health').length;
  const plans = () => paths(s).filter((p) => p === '/plan').length;
  s.clock.t += 30000; await s.tick();
  assert.strictEqual(pings(), 0); // the plan poll was contact
  s.clock.t += 31000; await s.tick();
  assert.strictEqual(pings(), 1);
  assert.strictEqual(plans(), 1); // no wake: still waiting
  s.clock.t += 30000; await s.tick();
  assert.strictEqual(pings(), 1);

  const w = makeSw({ plan: { action: 'wait', waitMs: 3600000, ceiling: 200 } });
  await w.tick();
  w.ctx.fetch = ((orig) => async (url, init) => (/\/health$/.test(url)
    ? (w.fetches.push({ url, method: 'POST' }), { ok: true, status: 200, json: async () => ({ ok: true, wake: true }) })
    : orig(url, init)))(w.ctx.fetch);
  w.clock.t += 61000; await w.tick();
  assert.deepStrictEqual(paths(w).filter((p) => p !== '/event'), ['/plan', '/health', '/plan']);
});
