const { test } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const S = require('../03_sheet/sheets/schema');
const core = require('../01_capture/instagram/reader/core');
const { createStore } = require('../01_capture/instagram/reader/store');
const { startService } = require('../01_capture/instagram/reader/service');
const ctl = require('../01_capture/instagram/reader/ctl');
const { createFakeSheet } = require('./helpers/fake-sheet');

// The service reports expected failures (fail-closed paths) on stderr; keep test output clean.
console.error = () => {};

const TOKEN = 'test-token-not-a-secret';
const ORIGIN = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
const T0 = Date.UTC(2026, 11, 1, 12, 0, 0); // Dublin 12:00 (GMT in December), inside the window
const MIN = 60000;

function ticketRow(o) {
  const r = new Array(45).fill('');
  r[0] = o.handle; r[21] = o.stage || '3-Replied'; r[27] = o.due ? (typeof o.due === 'string' ? { f: o.due.split('-').reverse().join('/'), u: (Date.UTC(...o.due.split('-').map((x, i) => (i === 1 ? x - 1 : +x))) - Date.UTC(1899, 11, 30)) / 86400000 } : o.due) : ''; r[34] = o.dnc || ''; r[35] = o.follows || '';
  r[40] = o.gender || ''; r[41] = o.url || ''; r[44] = o.verified === undefined ? '2026-11-20 10:00:00' : o.verified;
  return r;
}

async function harness({ tickets = [], exclude = [], following = ['someone_followed'], ingest, holdCfg, apiCfg, apiRunner, engage, apiSummary, scanCfg, dir: givenDir, clockT = T0, launchChrome } = {}) {
  const dir = givenDir || fs.mkdtempSync(path.join(os.tmpdir(), 'reader-svc-'));
  const followingPath = path.join(dir, 'following.txt');
  if (following) fs.writeFileSync(followingPath, following.join('\n') + '\n');
  const sheet = createFakeSheet({
    Tickets: [S.TICKET_COLUMNS.slice(), ...tickets.map(ticketRow)],
    Exclude: [['handle', 'reason', 'added_on'], ...exclude],
    Config: [['SETTING', 'VALUE', 'NOTES'], ...(holdCfg ? [['reader_unread_hold_hours', holdCfg, '']] : []), ...(apiCfg !== undefined ? [['api_reader', apiCfg, '']] : []), ...(scanCfg ? [['scan_requested', scanCfg[0], ''], ['scan_done', scanCfg[1], '']] : [])],
    SystemLog: [S.NEW_TABS.SystemLog],
  });
  const clock = { t: clockT };
  const store = createStore({ root: dir });
  const svc = await startService({
    port: 0, token: TOKEN, extensionOrigin: ORIGIN, client: sheet.client, clock: () => clock.t,
    store, followingPath, ingest, rand: () => 0.5, apiRunner, launchChrome, engage: engage ? engage(dir) : undefined, apiSummary,
  });
  const port = svc.server.address().port;
  const call = (method, p, { body, headers, raw } = {}) => new Promise((resolve, reject) => {
    const h = { 'x-reader-token': TOKEN, origin: ORIGIN, ...(headers || {}) };
    for (const k of Object.keys(h)) if (h[k] === null) delete h[k];
    const payload = raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined;
    if (payload !== undefined) h['content-type'] = 'application/json';
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: h }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => { let j = null; try { j = JSON.parse(d); } catch (_) { /* not json */ } resolve({ status: res.statusCode, json: j, text: d }); });
    });
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
  const log = () => sheet.rows('SystemLog').slice(1);
  const close = async ({ keep = false } = {}) => { await svc.close(); if (!keep) fs.rmSync(dir, { recursive: true, force: true }); };
  return { svc, call, sheet, clock, store, dir, log, close, port };
}

// I1: today's reload showed an inbox top reaching back 5 h, so a never-captured queue thread may open (hold 3 h).
// Posted twice, so the second (nothing newer) leaves lowestCaptureFresh false and the plan goes on to the queue.
async function reloadHorizon(h, ageMs = 5 * 60 * MIN, pageAt = h.clock.t - 1000) {
  const body = { thread_fbid: '9000001', source: 'reload', page_at: pageAt, msgs: [{ ts: h.clock.t - ageMs, out: true, type: 'text', text: 'x' }] };
  await h.call('POST', '/capture', { body });
  await h.call('POST', '/capture', { body });
}

test('binds only to 127.0.0.1', async () => {
  const h = await harness();
  try {
    assert.strictEqual(h.svc.server.address().address, '127.0.0.1');
  } finally { await h.close(); }
});

test('auth: no/wrong token 401, wrong or missing Origin 403, health ok with both', async () => {
  const h = await harness();
  try {
    assert.strictEqual((await h.call('GET', '/plan', { headers: { 'x-reader-token': null } })).status, 401);
    assert.strictEqual((await h.call('GET', '/plan', { headers: { 'x-reader-token': 'nope' } })).status, 401);
    assert.strictEqual((await h.call('GET', '/plan', { headers: { origin: 'chrome-extension://other' } })).status, 403);
    assert.strictEqual((await h.call('GET', '/plan', { headers: { origin: null } })).status, 403);
    assert.strictEqual((await h.call('GET', '/health')).status, 200);
    assert.strictEqual((await h.call('POST', '/capture', { headers: { 'x-reader-token': null }, body: {} })).status, 401);
    assert.strictEqual((await h.call('GET', '/nothing-here')).status, 404);
  } finally { await h.close(); }
});

test('startService refuses an empty token', async () => {
  await assert.rejects(startService({ port: 0, token: '', extensionOrigin: ORIGIN, client: {}, clock: () => T0 }), /token/);
});

test('/plan returns core.nextAction for the stored state and carries the ceiling', async () => {
  const h = await harness();
  try {
    let r = await h.call('GET', '/plan');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.action, 'reload'); // never reloaded
    assert.strictEqual(r.json.ceiling, 280);
    const st = h.store.readState();
    assert.strictEqual(st.date, '2026-12-01');
    assert.deepStrictEqual(st.history, [{ date: '2026-12-01', trips: 0 }]);
    // outside the active window (Dublin 03:00) -> wait
    h.clock.t = Date.UTC(2026, 11, 2, 3, 0, 0);
    r = await h.call('GET', '/plan');
    assert.strictEqual(r.json.action, 'wait');
    assert.deepStrictEqual(h.store.readState().history.map((x) => x.date), ['2026-12-01', '2026-12-02']);
  } finally { await h.close(); }
});

test('POST /capture writes data/captures/<Dublin date>/<ms>-<id>.json and echoes nothing', async () => {
  const h = await harness();
  try {
    const cap = { thread_fbid: '1234567890', username: 'synthetic_user', msgs: [{ ts: T0 - 1000, out: false, type: 'text', text: 'SYNTHETIC-TEXT' }] };
    const r = await h.call('POST', '/capture', { body: cap });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.json, { ok: true });
    assert.ok(!r.text.includes('SYNTHETIC'));
    const file = path.join(h.dir, 'data', 'captures', '2026-12-01', `${T0}-1234567890.json`);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), cap);
    const st = h.store.readState();
    assert.deepStrictEqual(st.lastCapture['1234567890'], { at: T0, hasNewest: true, newestTs: T0 - 1000, newestOut: false });
    assert.strictEqual(st.capturesToday, 1);
  } finally { await h.close(); }
});

test('POST /capture rejects a bad thread_fbid (400), bad JSON (400) and an oversized body (413)', async () => {
  const h = await harness();
  try {
    for (const id of ['../../x', '12', 'abc12345', '', undefined, '1'.repeat(26)]) {
      const r = await h.call('POST', '/capture', { body: { thread_fbid: id, msgs: [] } });
      assert.strictEqual(r.status, 400, String(id));
    }
    assert.strictEqual((await h.call('POST', '/capture', { raw: '{not json' })).status, 400);
    const big = JSON.stringify({ thread_fbid: '1234567890', msgs: [], pad: 'x'.repeat(3 * 1024 * 1024) });
    assert.strictEqual((await h.call('POST', '/capture', { raw: big })).status, 413);
    assert.ok(!fs.existsSync(path.join(h.dir, 'data', 'captures')));
  } finally { await h.close(); }
});

test('lowestCaptureFresh: set by a capture newer than what we stored, cleared by reload and scroll events', async () => {
  const h = await harness();
  try {
    const cap = (ts, source = 'reload') => ({ thread_fbid: '5550001', source, msgs: [{ ts, out: true, type: 'text', text: 'x' }] });
    await h.call('POST', '/capture', { body: cap(T0 - 5000) });
    assert.strictEqual(h.store.readState().lowestCaptureFresh, true); // unknown thread
    await h.call('POST', '/capture', { body: cap(T0 - 5000) });
    assert.strictEqual(h.store.readState().lowestCaptureFresh, false); // nothing newer
    await h.call('POST', '/capture', { body: cap(T0 - 100) });
    assert.strictEqual(h.store.readState().lowestCaptureFresh, true);
    // an open (or a later page capture) never sets or clears it: only the inbox list does
    await h.call('POST', '/capture', { body: cap(T0 - 50, 'open') });
    assert.strictEqual(h.store.readState().lowestCaptureFresh, true);
    await h.call('POST', '/capture', { body: cap(T0 - 100, 'scroll') });
    assert.strictEqual(h.store.readState().lowestCaptureFresh, false);
    await h.call('POST', '/capture', { body: cap(T0 - 10, 'open') });
    assert.strictEqual(h.store.readState().lowestCaptureFresh, false);
    await h.call('POST', '/capture', { body: cap(T0 - 5, 'scroll') });
    assert.strictEqual(h.store.readState().lowestCaptureFresh, true);
    await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'scroll' } } });
    const st = h.store.readState();
    assert.strictEqual(st.lowestCaptureFresh, false);
    assert.strictEqual(st.scrollsThisCycle, 1);
  } finally { await h.close(); }
});

test('POST /event action increments used; reload resets the cycle', async () => {
  const h = await harness();
  try {
    await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'open' } } });
    assert.strictEqual(h.store.readState().used, 1);
    await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'scroll' } } });
    await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'reload' } } });
    const st = h.store.readState();
    assert.strictEqual(st.used, 3);
    assert.strictEqual(st.lastReloadAt, T0);
    assert.strictEqual(st.scrollsThisCycle, 0);
    assert.strictEqual((await h.call('POST', '/event', { body: { type: 'bogus' } })).status, 400);
  } finally { await h.close(); }
});

test('trip: sets tripped, writes one SystemLog error row, updates ramp history, stops the day', async () => {
  const h = await harness();
  try {
    await h.call('GET', '/plan');
    const r = await h.call('POST', '/event', { body: { type: 'trip', detail: { reason: 'challenge redirect' } } });
    assert.strictEqual(r.status, 200);
    const st = h.store.readState();
    assert.strictEqual(st.tripped, true);
    assert.deepStrictEqual(st.history, [{ date: '2026-12-01', trips: 1, stamps: ['challenge redirect'] }]);
    const rows = h.log();
    assert.strictEqual(rows.length, 1);
    assert.deepStrictEqual([rows[0][1], rows[0][2]], ['reader', 'error']);
    assert.match(rows[0][3], /^trip: breaker tripped, reading stopped for 2026-12-01: challenge redirect/);
    const plan = await h.call('GET', '/plan');
    assert.strictEqual(plan.json.action, 'wait');
    assert.strictEqual(plan.json.ceiling, 0);
    // never reset within its Dublin day, even after a later event
    h.clock.t += 5 * 60 * MIN;
    await h.call('GET', '/plan');
    assert.strictEqual(h.store.readState().tripped, true);
    assert.strictEqual((await h.call('GET', '/plan')).json.action, 'wait');
  } finally { await h.close(); }
});

test('a trip yesterday drops the ceiling for the next day, and the new day starts untripped', async () => {
  const h = await harness();
  try {
    h.store.writeState({ ...h.store.readState(), date: '2026-11-30', tripped: true, used: 50, history: [{ date: '2026-11-30', trips: 1 }] });
    const plan = await h.call('GET', '/plan');
    const st = h.store.readState();
    assert.strictEqual(st.tripped, false);
    assert.strictEqual(st.used, 0);
    assert.strictEqual(plan.json.ceiling, 280); // never below 280
  } finally { await h.close(); }
});

test('hidden (minimized) writes no warn and does not stop the plan (Edgar 2026-12-06)', async () => {
  const h = await harness();
  try {
    await h.call('POST', '/event', { body: { type: 'hidden' } });
    await h.call('POST', '/event', { body: { type: 'hidden' } });
    assert.strictEqual(h.log().filter((r) => r[2] === 'warn').length, 0);
    assert.strictEqual((await h.call('GET', '/plan')).json.action, 'reload');
  } finally { await h.close(); }
});

test('yield: one warn row (yield-claude) per hour, never an error row; visible/used/tripped untouched', async () => {
  const h = await harness();
  try {
    const before = h.store.readState();
    const until = T0 + 10 * MIN;
    assert.strictEqual((await h.call('POST', '/event', { body: { type: 'yield', detail: { until } } })).status, 200);
    await h.call('POST', '/event', { body: { type: 'yield', detail: { until } } });
    h.clock.t += 30 * MIN;
    await h.call('POST', '/event', { body: { type: 'yield' } });
    const warns = () => h.log().filter((r) => r[2] === 'warn');
    assert.strictEqual(warns().length, 1);
    assert.strictEqual(warns()[0][3], 'yield-claude');
    h.clock.t += 31 * MIN;
    await h.call('POST', '/event', { body: { type: 'yield' } });
    assert.strictEqual(warns().length, 2);
    assert.strictEqual(h.log().filter((r) => r[2] === 'error').length, 0);
    const st = h.store.readState();
    assert.deepStrictEqual([st.visible, st.used, st.tripped], [before.visible, before.used, false]);
    // a hidden event writes no warn at all now (2026-12-06)
    await h.call('POST', '/event', { body: { type: 'hidden' } });
    assert.strictEqual(warns().length, 2);
  } finally { await h.close(); }
});

test('yield: counts as contact, so a yielding reader never stalls; heartbeat says yield', async () => {
  const h = await harness();
  try {
    const stalls = () => h.log().filter((r) => r[2] === 'error' && /stall/i.test(r[3])).length;
    const hbs = () => h.log().filter((r) => r[2] === 'heartbeat').map((r) => r[3]);
    await h.svc.tick();
    for (let i = 0; i < 8; i++) {
      h.clock.t += 5 * MIN;
      await h.call('POST', '/event', { body: { type: 'yield', detail: { until: h.clock.t + 10 * MIN } } });
      await h.svc.tick();
    }
    assert.strictEqual(stalls(), 0);
    assert.match(hbs()[hbs().length - 1], /^status=yield /);
    // the lease lapses: back to running
    h.clock.t += 11 * MIN; await h.call('GET', '/plan'); h.clock.t += 5 * MIN; await h.call('GET', '/plan'); await h.svc.tick();
    assert.match(hbs()[hbs().length - 1], /^status=active /);
  } finally { await h.close(); }
});

test('POST /event error writes a truncated SystemLog error row', async () => {
  const h = await harness();
  try {
    await h.call('POST', '/event', { body: { type: 'error', detail: { message: 'e'.repeat(500) } } });
    const rows = h.log();
    assert.strictEqual(rows[0][2], 'error');
    assert.ok(rows[0][3].length <= 220, String(rows[0][3].length));
  } finally { await h.close(); }
});

test('heartbeat: one row per 15 simulated minutes', async () => {
  const h = await harness();
  try {
    const hb = () => h.log().filter((r) => r[2] === 'heartbeat').length;
    await h.svc.tick();
    assert.strictEqual(hb(), 1);
    h.clock.t += 5 * MIN; await h.call('GET', '/plan'); await h.svc.tick();
    h.clock.t += 5 * MIN; await h.call('GET', '/plan'); await h.svc.tick();
    assert.strictEqual(hb(), 1);
    h.clock.t += 5 * MIN; await h.call('GET', '/plan'); await h.svc.tick();
    assert.strictEqual(hb(), 2);
    h.clock.t += 14 * MIN; await h.call('GET', '/plan'); await h.svc.tick();
    assert.strictEqual(hb(), 2);
    h.clock.t += 1 * MIN; await h.svc.tick();
    assert.strictEqual(hb(), 3);
  } finally { await h.close(); }
});

test('stall: no contact for 15 min inside the window writes one error row, re-armed after contact', async () => {
  const h = await harness();
  try {
    const stalls = () => h.log().filter((r) => r[2] === 'error' && /stall/i.test(r[3])).length;
    await h.svc.tick();
    h.clock.t += 14 * MIN; await h.svc.tick();
    assert.strictEqual(stalls(), 0);
    h.clock.t += 2 * MIN; await h.svc.tick();
    assert.strictEqual(stalls(), 1);
    for (let i = 0; i < 4; i++) { h.clock.t += MIN; await h.svc.tick(); }
    assert.strictEqual(stalls(), 1);
    await h.call('GET', '/plan'); // contact resumes
    h.clock.t += 16 * MIN; await h.svc.tick();
    assert.strictEqual(stalls(), 2);
  } finally { await h.close(); }
});

test('no stall outside the window, while paused, or while tripped', async () => {
  const h = await harness();
  try {
    h.store.setPaused(true);
    await h.svc.tick();
    h.clock.t += 30 * MIN; await h.svc.tick();
    assert.strictEqual(h.log().filter((r) => r[2] === 'error').length, 0);
    h.store.setPaused(false);
    h.clock.t = Date.UTC(2026, 11, 1, 3, 0, 0); await h.svc.tick(); // out of window
    h.clock.t += 30 * MIN; await h.svc.tick();
    assert.strictEqual(h.log().filter((r) => r[2] === 'error').length, 0);
  } finally { await h.close(); }
});

test('a Dublin date change writes one ok row with the previous day totals', async () => {
  const h = await harness();
  try {
    await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'open' } } });
    await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'open' } } });
    await h.call('POST', '/capture', { body: { thread_fbid: '99999', msgs: [] } });
    h.clock.t += 24 * 60 * MIN;
    await h.svc.tick();
    await h.svc.tick();
    const ok = h.log().filter((r) => r[2] === 'ok');
    assert.strictEqual(ok.length, 1);
    assert.match(ok[0][3], /2026-12-01/);
    assert.match(ok[0][3], /used 2/);
    assert.match(ok[0][3], /captures 1/);
    assert.strictEqual(h.store.readState().used, 0);
  } finally { await h.close(); }
});

test('sheet refresh: one batchGet, queue feeds /plan open; excluded and unverified leads never open', async () => {
  const url = (id) => `https://www.instagram.com/direct/t/${id}/`;
  const h = await harness({
    tickets: [
      { handle: 'due_ok', due: '2026-11-30', url: url('1000001') },
      { handle: 'due_unverified', due: '2026-11-30', url: url('1000002'), verified: '' },
      { handle: 'is_client', due: '2026-11-30', url: url('1000003'), stage: '8-Client' },
      { handle: 'is_following', due: '2026-11-30', url: url('1000004') },
      { handle: 'listed', due: '2026-11-30', url: url('1000005') },
      { handle: 'male_one', due: '2026-11-30', url: url('1000006'), gender: 'M' },
    ],
    exclude: [['listed', 'x']], following: ['is_following'],
  });
  try {
    await h.svc.tick();
    assert.strictEqual(h.sheet.calls.filter((c) => c.op === 'batchGet' && c.ranges[0] === 'Tickets!A2:A').length, 1);
    await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'reload' } } });
    await reloadHorizon(h);
    const seen = [];
    for (let i = 0; i < 3; i++) {
      const p = await h.call('GET', '/plan');
      if (p.json.action === 'open') seen.push(p.json.threadId);
      // the extension would capture the thread, so it leaves the queue (captured < 6 h)
      if (p.json.threadId) await h.call('POST', '/capture', { body: { thread_fbid: p.json.threadId, msgs: [] } });
      await h.svc.tick();
    }
    assert.deepStrictEqual(seen, ['1000001']);
    // no second batchGet inside 30 min; one after
    assert.strictEqual(h.sheet.calls.filter((c) => c.op === 'batchGet' && c.ranges[0] === 'Tickets!A2:A').length, 1);
    h.clock.t += 31 * MIN;
    await h.svc.tick();
    assert.strictEqual(h.sheet.calls.filter((c) => c.op === 'batchGet' && c.ranges[0] === 'Tickets!A2:A').length, 2);
  } finally { await h.close(); }
});

test('refresh reads UNFORMATTED: serial dates queue, boolean dnc / she_follows_now exclude', async () => {
  const url = (id) => `https://www.instagram.com/direct/t/${id}/`;
  const h = await harness({
    tickets: [
      { handle: 'due_ok', due: '2026-11-30', url: url('1000001') },
      { handle: 'future', due: '2026-12-02', url: url('1000002') },
      { handle: 'bool_dnc', due: '2026-11-30', url: url('1000003'), dnc: true },
      { handle: 'bool_follows', due: '2026-11-30', url: url('1000004'), follows: true },
      { handle: 'str_dnc', due: '2026-11-30', url: url('1000005'), dnc: 'TRUE' },
    ],
  });
  try {
    await h.svc.tick();
    const call = h.sheet.calls.find((c) => c.op === 'batchGet' && c.ranges[0] === 'Tickets!A2:A');
    assert.deepStrictEqual(call.ro, { valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER' });
    await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'reload' } } });
    await reloadHorizon(h);
    const seen = [];
    for (let i = 0; i < 4; i++) {
      const p = await h.call('GET', '/plan');
      if (p.json.action !== 'open') break;
      seen.push(p.json.threadId);
      await h.call('POST', '/capture', { body: { thread_fbid: p.json.threadId, msgs: [] } });
    }
    assert.deepStrictEqual(seen, ['1000001']);
  } finally { await h.close(); }
});

test('fail-closed: a missing following file empties the queue', async () => {
  const h = await harness({ tickets: [{ handle: 'due_ok', due: '2026-11-30', url: 'https://www.instagram.com/direct/t/1000001/' }], following: null });
  try {
    await h.svc.tick();
    await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'reload' } } });
    assert.strictEqual((await h.call('GET', '/plan')).json.action, 'wait');
  } finally { await h.close(); }
});

test('fail-closed: a failed Sheet refresh empties the queue and the service keeps running', async () => {
  const h = await harness({ tickets: [{ handle: 'due_ok', due: '2026-11-30', url: 'https://www.instagram.com/direct/t/1000001/' }] });
  try {
    const orig = h.sheet.client.batchGet;
    h.sheet.client.batchGet = async () => { throw new Error('boom'); };
    await h.svc.tick();
    await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'reload' } } });
    assert.strictEqual((await h.call('GET', '/plan')).json.action, 'wait');
    h.sheet.client.batchGet = orig;
    h.clock.t += 31 * MIN; // let a good refresh happen on the next due tick
    await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'reload' } } });
    await reloadHorizon(h);
    await h.svc.tick();
    assert.strictEqual((await h.call('GET', '/plan')).json.action, 'open');
  } finally { await h.close(); }
});

test('unread hold: a thread whose stored newest message is a recent inbound is dropped from the plan', async () => {
  const h = await harness({ tickets: [{ handle: 'due_ok', due: '2026-11-30', url: 'https://www.instagram.com/direct/t/1000001/' }] });
  try {
    const st = h.store.readState();
    // captured 7 h ago (past the 6 h re-queue guard) but its newest message, inbound, is only 1 h old
    st.lastCapture = { 1000001: { at: T0 - 7 * 60 * MIN, newestTs: T0 - 60 * MIN, newestOut: false } };
    h.store.writeState(st);
    await h.svc.tick();
    await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'reload' } } });
    assert.strictEqual((await h.call('GET', '/plan')).json.action, 'wait');
  } finally { await h.close(); }
});

test('Config reader_unread_hold_hours is honoured (blank means 3)', async () => {
  const mk = (cfg) => harness({ tickets: [{ handle: 'due_ok', due: '2026-11-30', url: 'https://www.instagram.com/direct/t/1000001/' }], holdCfg: cfg });
  for (const [cfg, expect] of [[1, 'open'], ['', 'wait']]) {
    const h = await mk(cfg);
    try {
      const st = h.store.readState();
      st.lastCapture = { 1000001: { at: T0 - 7 * 60 * MIN, newestTs: T0 - 2 * 60 * MIN, newestOut: false } }; // 2 h old inbound
      h.store.writeState(st);
      await h.svc.tick();
      await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'reload' } } });
      assert.strictEqual((await h.call('GET', '/plan')).json.action, expect, String(cfg));
    } finally { await h.close(); }
  }
});

test('ingest runs every 10 minutes and a throwing ingest does not crash the tick', async () => {
  let n = 0;
  const h = await harness({ ingest: async () => { n++; throw new Error('ingest down'); } });
  try {
    await h.svc.tick();
    assert.strictEqual(n, 1);
    h.clock.t += 5 * MIN; await h.svc.tick();
    assert.strictEqual(n, 1);
    h.clock.t += 5 * MIN; await h.svc.tick();
    assert.strictEqual(n, 2);
  } finally { await h.close(); }
});

test('a failing SystemLog write does not crash the service', async () => {
  const h = await harness();
  try {
    h.sheet.client.get = async () => { throw new Error('sheet down'); };
    h.sheet.client.batchUpdate = async () => { throw new Error('sheet down'); };
    h.sheet.client.batchUpdateValues = async () => { throw new Error('sheet down'); };
    const origErr = console.error;
    console.error = () => {};
    try {
      assert.strictEqual((await h.call('POST', '/event', { body: { type: 'trip', detail: { reason: 'x' } } })).status, 200);
      await h.svc.tick();
    } finally { console.error = origErr; }
    assert.strictEqual(h.store.readState().tripped, true);
  } finally { await h.close(); }
});

test('ctl pause creates the pause file and /plan waits; resume removes it', async () => {
  const h = await harness();
  try {
    const out = [];
    const run = (a) => ctl.run(a, { store: h.store, clock: () => h.clock.t, out: (s) => out.push(s) });
    run(['pause']);
    assert.ok(fs.existsSync(path.join(h.dir, 'data', 'reader', 'PAUSED')));
    assert.strictEqual((await h.call('GET', '/plan')).json.action, 'wait');
    run(['resume']);
    assert.ok(!fs.existsSync(path.join(h.dir, 'data', 'reader', 'PAUSED')));
    assert.strictEqual((await h.call('GET', '/plan')).json.action, 'reload');
  } finally { await h.close(); }
});

test('ctl status and ceiling print without lead text', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reader-ctl-'));
  try {
    const store = createStore({ root: dir });
    store.writeState({ ...store.readState(), date: '2026-12-01', used: 7, lastContactAt: T0 - MIN,
      history: [{ date: '2026-11-29', trips: 1 }, { date: '2026-11-30', trips: 0 }, { date: '2026-12-01', trips: 0 }],
      lastCapture: { 123456: { at: T0, newestTs: T0, newestOut: false } } });
    const out = [];
    const opts = { store, clock: () => T0, out: (s) => out.push(String(s)) };
    ctl.run(['status'], opts);
    const status = out.join('\n');
    assert.match(status, /paused: no/);
    assert.match(status, /tripped: no/);
    assert.match(status, /used: 7/);
    assert.match(status, /ceiling: 280/);
    assert.match(status, /last contact/i);
    out.length = 0;
    ctl.run(['ceiling'], opts);
    const c = out.join('\n');
    assert.match(c, /ceiling: 280/);
    assert.match(c, /2026-11-29/);
    assert.match(c, /trips/);
    assert.match(c, new RegExp(String(core.CEILING_STEPS[0])));
    assert.throws(() => ctl.run(['nope'], opts), /usage/i);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('unread hold fails closed: an inbound newest message with a non-finite ts is held', async () => {
  for (const ts of [undefined, '123']) {
    const h = await harness({ tickets: [{ handle: 'due_ok', due: '2026-11-30', url: 'https://www.instagram.com/direct/t/1000001/' }] });
    try {
      await h.call('POST', '/capture', { body: { thread_fbid: '1000001', msgs: [{ out: false, type: 'text', text: 'x', ...(ts === undefined ? {} : { ts }) }] } });
      const st = h.store.readState();
      st.lastCapture['1000001'].at = T0 - 7 * 60 * MIN; // past the 6 h re-queue guard
      h.store.writeState(st);
      await h.svc.tick();
      await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'reload' } } });
      assert.strictEqual((await h.call('GET', '/plan')).json.action, 'wait', String(ts));
    } finally { await h.close(); }
  }
});

test('a capture with no messages does not hold the thread', async () => {
  const h = await harness({ tickets: [{ handle: 'due_ok', due: '2026-11-30', url: 'https://www.instagram.com/direct/t/1000001/' }] });
  try {
    await h.call('POST', '/capture', { body: { thread_fbid: '1000001', msgs: [] } });
    const st = h.store.readState();
    st.lastCapture['1000001'].at = T0 - 7 * 60 * MIN;
    h.store.writeState(st);
    await h.svc.tick();
    await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'reload' } } });
    assert.strictEqual((await h.call('GET', '/plan')).json.action, 'open');
  } finally { await h.close(); }
});

test('a corrupt state.json makes /plan fail (500, no action) and is never overwritten', async () => {
  const h = await harness();
  try {
    await h.call('GET', '/plan');
    const file = path.join(h.dir, 'data', 'reader', 'state.json');
    fs.writeFileSync(file, '{"history": [ not json');
    const r = await h.call('GET', '/plan');
    assert.strictEqual(r.status, 500);
    assert.strictEqual(r.json.action, undefined);
    assert.strictEqual((await h.call('POST', '/event', { body: { type: 'trip' } })).status, 500);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), '{"history": [ not json');
    assert.throws(() => h.store.readState(), /unreadable/);
    assert.throws(() => ctl.run(['status'], { store: h.store, clock: () => T0, out: () => {} }), /state.json unreadable/);
  } finally { await h.close(); }
});

test('a restart on the same root keeps tripped, used and history', async () => {
  const h1 = await harness();
  await h1.call('POST', '/event', { body: { type: 'action', detail: { kind: 'open' } } });
  await h1.call('POST', '/event', { body: { type: 'trip', detail: { reason: 'x' } } });
  await h1.close({ keep: true });
  const h2 = await harness({ dir: h1.dir, clockT: T0 + 10 * MIN });
  try {
    const r = await h2.call('GET', '/plan');
    assert.strictEqual(r.json.action, 'wait');
    assert.strictEqual(r.json.ceiling, 0);
    const st = h2.store.readState();
    assert.strictEqual(st.tripped, true);
    assert.strictEqual(st.used, 1);
    assert.deepStrictEqual(st.history, [{ date: '2026-12-01', trips: 1, used: 1, stamps: ['x'] }]);
  } finally { await h2.close(); }
});

test('fail-closed: a malformed batchGet (short, missing, or header-shifted) empties the queue', async () => {
  const bad = [
    async () => ({}),
    async () => ({ valueRanges: [] }),
    async (r, o, orig) => { const x = await orig(r, o); x.valueRanges.pop(); return x; },
    async (r, o, orig) => { const x = await orig(r, o); x.valueRanges[x.valueRanges.length - 1] = { values: [['handle', 'stage']] }; return x; },
  ];
  for (const mutateRes of bad) {
    const h = await harness({ tickets: [{ handle: 'due_ok', due: '2026-11-30', url: 'https://www.instagram.com/direct/t/1000001/' }] });
    try {
      const orig = h.sheet.client.batchGet;
      h.sheet.client.batchGet = (r, o) => mutateRes(r, o, orig);
      await h.svc.tick();
      await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'reload' } } });
      assert.strictEqual((await h.call('GET', '/plan')).json.action, 'wait');
    } finally { await h.close(); }
  }
});

// ---------- final-review fixes ----------

test('C2: /plan carries readerCap (ceiling - 80) and inboxCap (- 80 more); the inbox waits at its share and the time is noted', async () => {
  const h = await harness();
  try {
    let r = await h.call('GET', '/plan');
    assert.deepStrictEqual([r.json.ceiling, r.json.readerCap, r.json.inboxCap], [280, 200, 120]);
    h.store.writeState({ ...h.store.readState(), used: 120 });
    r = await h.call('GET', '/plan');
    assert.deepStrictEqual([r.json.action, r.json.readerCap, r.json.used], ['wait', 200, 120]);
    assert.strictEqual(h.store.readState().capAt, T0);
    // the reader's own actions are kept on the day's history row (the ramp's >= 20 rule reads them)
    await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'open' } } });
    assert.strictEqual(h.store.readState().history.find((x) => x.date === '2026-12-01').used, 121);
  } finally { await h.close(); }
});

test("I1: a never-captured queue thread is held until today's reload horizon is older than the hold", async () => {
  const h = await harness({ tickets: [{ handle: 'due_ok', due: '2026-11-30', url: 'https://www.instagram.com/direct/t/1000001/' }] });
  try {
    await h.svc.tick();
    await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'reload' } } });
    const plan = async () => (await h.call('GET', '/plan')).json.action;
    assert.strictEqual(await plan(), 'wait', 'no reload horizon yet today: hold');
    await reloadHorizon(h, 2 * 60 * MIN, T0 - 2000); // the inbox top only reaches back 2 h
    assert.strictEqual(await plan(), 'wait', 'something below could still be a 2-3 h old inbound');
    // a later capture on the same page (a hand-opened thread, a realtime refetch) is tagged page: no effect
    await h.call('POST', '/capture', { body: { thread_fbid: '9000002', source: 'page', page_at: T0 - 2000, msgs: [{ ts: T0 - 9 * 60 * MIN, out: true }] } });
    assert.strictEqual(await plan(), 'wait');
    // an older page's late capture never moves the newest page's horizon
    const late = { thread_fbid: '9000003', source: 'reload', page_at: T0 - 90000, msgs: [{ ts: T0 - 9 * 60 * MIN, out: true }] };
    await h.call('POST', '/capture', { body: late });
    await h.call('POST', '/capture', { body: late });
    assert.strictEqual(await plan(), 'wait');
    // more of the same reload: its oldest newest-message is now 4 h old, past the 3 h hold
    const more = { thread_fbid: '9000004', source: 'reload', page_at: T0 - 2000, msgs: [{ ts: T0 - 4 * 60 * MIN, out: false }] };
    await h.call('POST', '/capture', { body: more });
    await h.call('POST', '/capture', { body: more });
    assert.deepStrictEqual(h.store.readState().reloadHorizon, { pageAt: T0 - 2000, date: '2026-12-01', oldestTs: T0 - 4 * 60 * MIN });
    const p = await h.call('GET', '/plan');
    assert.deepStrictEqual([p.json.action, p.json.threadId], ['open', '1000001']);
    // a horizon from yesterday does not count today
    h.clock.t += 24 * 60 * MIN;
    await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'reload' } } });
    assert.strictEqual(await plan(), 'wait');
  } finally { await h.close(); }
});

test('I4: trip stamps from the igt2 records are recorded once per stamp; yesterday counts on its own row', async () => {
  const h = await harness();
  try {
    const st0 = h.store.readState();
    h.store.writeState({ ...st0, date: '2026-12-01', history: [{ date: '2026-11-30', trips: 0, used: 30 }] });
    const yStamp = 'banner: Try again later (action 40, 2026-11-30T21:00:00.000Z)';
    const tStamp = '2 empty thread panes in a row, last 1 (action 3, 2026-12-01T11:00:00.000Z)';
    const apiStamp = '429 json /api/v1/media/1/comments/ (action 5, 2026-12-01T10:00:00.000Z)';
    const send = (stamps) => h.call('POST', '/event', { body: { type: 'trips', detail: { stamps } } });
    await send([{ date: '2026-11-30', dom: yStamp, api: null }]);
    await send([{ date: '2026-11-30', dom: yStamp, api: null }]);
    let st = h.store.readState();
    assert.deepStrictEqual(st.history.find((x) => x.date === '2026-11-30'), { date: '2026-11-30', trips: 1, used: 30, stamps: [yStamp] });
    assert.strictEqual(st.tripped, false, 'a trip yesterday does not stop today');
    const errs = () => h.log().filter((r) => r[2] === 'error').map((r) => r[3]);
    assert.strictEqual(errs().length, 1);
    assert.match(errs()[0], /^trip: breaker tripped on 2026-11-30 \(seen 2026-12-01\): banner: Try again later/);
    // an API-breaker stamp is a warn only, once
    await send([{ date: '2026-12-01', dom: null, api: apiStamp }]);
    await send([{ date: '2026-12-01', dom: null, api: apiStamp }]);
    const warns = h.log().filter((r) => r[2] === 'warn').map((r) => r[3]);
    assert.strictEqual(warns.length, 1);
    assert.match(warns[0], /^api breaker tripped on 2026-12-01/);
    assert.strictEqual(h.store.readState().tripped, false);
    // a DOM stamp of today that the reader never saw (Claude's IGT tripped it) stops the day; the reader's own
    // trip event with the same stamp, and later polls, add nothing
    await send([{ date: '2026-12-01', dom: tStamp, api: apiStamp }]);
    await h.call('POST', '/event', { body: { type: 'trip', detail: { reason: tStamp } } });
    await send([{ date: '2026-12-01', dom: tStamp, api: apiStamp }]);
    st = h.store.readState();
    assert.strictEqual(st.tripped, true);
    assert.strictEqual(st.history.find((x) => x.date === '2026-12-01').trips, 1);
    assert.strictEqual(errs().length, 2);
    assert.match(errs()[1], /^trip: breaker tripped, reading stopped for 2026-12-01: 2 empty thread panes/);
    const plan = await h.call('GET', '/plan');
    assert.deepStrictEqual([plan.json.action, plan.json.ceiling], ['wait', 0]);
    // older dates and junk are ignored
    await send([{ date: '2026-11-20', dom: 'old' }, { date: 'x', dom: 'y' }, null]);
    assert.strictEqual(errs().length, 2);
    assert.ok(!h.store.readState().history.some((x) => x.date === '2026-11-20'));
  } finally { await h.close(); }
});

test('C1: heartbeat status words and ingest=ok|err; every reader error detail starts with its sub-kind', async () => {
  let ingestRes = { error: 'ingest: capture unreadable' };
  const h = await harness({ ingest: async () => ingestRes });
  try {
    const hbs = () => h.log().filter((r) => r[2] === 'heartbeat').map((r) => r[3]);
    await h.call('GET', '/plan');
    await h.svc.tick();
    assert.match(hbs().at(-1), /^status=active used=0 ceiling=280 cap=200 engage=0 captures=0 ingest=err$/);
    ingestRes = { saved: 1 };
    const next = async (mins = 15) => { h.clock.t += mins * MIN; await h.call('GET', '/plan'); await h.svc.tick(); return hbs().at(-1); };
    assert.match(await next(), /^status=active .* ingest=ok$/);
    await h.call('POST', '/event', { body: { type: 'hidden' } });
    assert.match(await next(), /^status=active /, 'a minimized tab is still active');
    await h.call('POST', '/event', { body: { type: 'visible' } });
    h.store.setPaused(true, { nowMs: h.clock.t });
    assert.match(await next(), /^status=paused /);
    h.store.setPaused(false);
    assert.match(await next(), /^status=active /);
    h.clock.t = Date.UTC(2026, 11, 1, 23, 50);
    assert.match(await next(0), /^status=idle-hours /);
    // stalled: no contact for 15 min inside the window
    h.clock.t = Date.UTC(2026, 11, 2, 9, 0);
    await h.call('GET', '/plan');
    await h.svc.tick();
    h.clock.t += 16 * MIN; await h.svc.tick();
    assert.match(hbs().at(-1), /^status=stalled /);
    await h.call('POST', '/event', { body: { type: 'error', detail: { message: 'no-ig-tab' } } });
    await h.call('POST', '/event', { body: { type: 'trip', detail: { reason: 'x' } } });
    assert.match(await next(), /^status=tripped /);
    const errs = h.log().filter((r) => r[2] === 'error').map((r) => r[3]);
    assert.deepStrictEqual(errs.map((d) => d.split(':')[0]), ['stall', 'ext', 'trip']);
    assert.strictEqual(errs[1], 'ext: no-ig-tab');
  } finally { await h.close(); }
});

test('I5: the daily ok row says partial=yes after > 60 min stalled in the window, or the share spent before 20:00 (hidden no longer counts)', async () => {
  const day = async (setup) => {
    const h = await harness();
    try {
      await h.call('GET', '/plan');
      await h.svc.tick();
      await setup(h);
      // Walk to 00:05 the next day in normal ticks, visible again: a jump with no ticks would read as downtime.
      await h.call('POST', '/event', { body: { type: 'visible' } });
      const end = Date.UTC(2026, 11, 2, 0, 5);
      while (h.clock.t < end) { h.clock.t = Math.min(end, h.clock.t + 4 * MIN); await h.call('GET', '/plan'); await h.svc.tick(); }
      return h.log().filter((r) => r[2] === 'ok').map((r) => r[3]);
    } finally { await h.close(); }
  };
  const minutes = async (h, n) => { for (let i = 0; i < n; i++) { h.clock.t += MIN; await h.call('GET', '/plan'); await h.svc.tick(); } };
  const clean = await day(async (h) => { await minutes(h, 30); });
  assert.deepStrictEqual(clean, ['day 2026-12-01: used 0, trips 0, captures 0, partial=no']);
  const hidden = await day(async (h) => { await h.call('POST', '/event', { body: { type: 'hidden' } }); await minutes(h, 61); });
  assert.deepStrictEqual(hidden, ['day 2026-12-01: used 0, trips 0, captures 0, partial=no'], 'a minimized tab loses no time');
  const shortHide = await day(async (h) => { await h.call('POST', '/event', { body: { type: 'hidden' } }); await minutes(h, 50); });
  assert.match(shortHide[0], /partial=no$/);
  const capEarly = await day(async (h) => { await h.call('POST', '/event', { body: { type: 'budget' } }); });
  assert.match(capEarly[0], /partial=yes$/);
  const capLate = await day(async (h) => { while (h.clock.t < Date.UTC(2026, 11, 1, 21, 0)) { h.clock.t += 4 * MIN; await h.call('GET', '/plan'); await h.svc.tick(); } await h.call('POST', '/event', { body: { type: 'budget' } }); });
  assert.match(capLate[0], /partial=no$/);
});

test('minor: a failed refresh writes one refresh warn an hour; the heartbeat clock moves only on a written row', async () => {
  const h = await harness();
  try {
    const orig = h.sheet.client.batchGet;
    // only the refresh read fails (SystemLog appends read through batchGet too)
    h.sheet.client.batchGet = async (r, o) => { if (r[0] === 'Tickets!A2:A') throw Object.assign(new Error('boom'), { code: 'ECONNRESET' }); return orig(r, o); };
    await h.svc.tick();
    for (let i = 0; i < 3; i++) { h.clock.t += 6 * MIN; await h.call('GET', '/plan'); await h.svc.tick(); }
    const warns = () => h.log().filter((r) => r[2] === 'warn' && /^refresh: /.test(r[3])).map((r) => r[3]);
    assert.deepStrictEqual(warns(), ['refresh: ECONNRESET']);
    h.clock.t += 45 * MIN; await h.call('GET', '/plan'); await h.svc.tick();
    assert.strictEqual(warns().length, 2);
    h.sheet.client.batchGet = orig;
    // SystemLog down at heartbeat time: the next tick tries again instead of waiting 15 min
    const hbs = () => h.log().filter((r) => r[2] === 'heartbeat').length;
    const n = hbs();
    h.clock.t += 15 * MIN;
    const real = { ...h.sheet.client };
    for (const k of ['get', 'batchGet', 'batchUpdate', 'batchUpdateValues']) h.sheet.client[k] = async () => { throw new Error('down'); };
    await h.call('GET', '/plan'); await h.svc.tick();
    Object.assign(h.sheet.client, real);
    assert.strictEqual(hbs(), n);
    h.clock.t += MIN; await h.call('GET', '/plan'); await h.svc.tick();
    assert.strictEqual(hbs(), n + 1);
  } finally { await h.close(); }
});

test('minor: ctl pause <minutes> lifts itself; a pause over 2 h in the window writes one warn', async () => {
  const h = await harness();
  try {
    const out = [];
    const run = (a) => ctl.run(a, { store: h.store, clock: () => h.clock.t, out: (s) => out.push(s) });
    run(['pause', '30']);
    assert.match(out.at(-1), /reader paused for 30 min/);
    assert.strictEqual((await h.call('GET', '/plan')).json.action, 'wait');
    out.length = 0; run(['status']);
    assert.match(out.join('\n'), /paused: yes, until /);
    h.clock.t += 31 * MIN;
    assert.strictEqual((await h.call('GET', '/plan')).json.action, 'reload');
    assert.throws(() => run(['pause', 'abc']), /positive number/);
    // the old plain-text pause file still pauses, indefinitely (fail closed)
    fs.writeFileSync(path.join(h.dir, 'data', 'reader', 'PAUSED'), 'paused\n');
    assert.strictEqual(h.store.isPaused(h.clock.t + 99 * 60 * MIN), true);
    run(['resume']);
    run(['pause']);
    const pw = () => h.log().filter((r) => r[2] === 'warn' && /^paused for over 2 h/.test(r[3])).length;
    for (let i = 0; i < 5; i++) { h.clock.t += 30 * MIN; await h.call('GET', '/plan'); await h.svc.tick(); }
    assert.strictEqual(pw(), 1);
    for (let i = 0; i < 3; i++) { h.clock.t += 30 * MIN; await h.call('GET', '/plan'); await h.svc.tick(); }
    assert.strictEqual(pw(), 1);
  } finally { await h.close(); }
});

// ---------- scoped re-review ----------

test('re-review: a locked ingest skip leaves ingest=ok|err as the last real run left it', async () => {
  const results = [{ error: 'ingest: capture unreadable' }, { locked: true }, { saved: 0 }, { locked: true }];
  const h = await harness({ ingest: async () => results.shift() });
  try {
    const hbs = () => h.log().filter((r) => r[2] === 'heartbeat').map((r) => r[3]);
    await h.call('GET', '/plan');
    await h.svc.tick();
    assert.match(hbs().at(-1), / ingest=err$/);
    for (const want of [/ ingest=err$/, / ingest=ok$/, / ingest=ok$/]) {
      h.clock.t += 15 * MIN; await h.call('GET', '/plan'); await h.svc.tick();
      assert.match(hbs().at(-1), want);
    }
  } finally { await h.close(); }
});

test('re-review: /plan paces on max(used, the shared igt2 calls of today), so Claude\'s spend is planned for', async () => {
  const h = await harness();
  try {
    // the extension passes the shared count of today with every poll (GET /plan?calls=&day=)
    let r = await h.call('GET', '/plan?calls=115&day=2026-12-01');
    assert.strictEqual(h.store.readState().sharedCalls, 115);
    assert.deepStrictEqual([r.json.action, r.json.used], ['reload', 0]); // the reader itself has done nothing
    // the stretched gap counts 115 already spent: 690 min / (120 - 115)
    assert.strictEqual(r.json.waitMs, Math.floor(690 * MIN / 5));
    r = await h.call('GET', '/plan?calls=120&day=2026-12-01');
    assert.deepStrictEqual([r.json.action, r.json.waitMs], ['wait', 300000]);
    // another day's count, junk, or a lower count than the reader's own never lowers the pace basis
    await h.call('GET', '/plan?calls=5&day=2026-11-30');
    await h.call('GET', '/plan?calls=x&day=2026-12-01');
    await h.call('GET', '/plan?calls=7&day=2026-12-01');
    assert.strictEqual(h.store.readState().sharedCalls, 120);
    // a new Dublin day starts from 0
    h.clock.t += 24 * 60 * MIN;
    await h.call('GET', '/plan');
    assert.strictEqual(h.store.readState().sharedCalls, 0);
  } finally { await h.close(); }
});

test('POST /plan: JSON body {calls, day} carries the shared count; garbled or wrong-day ignored; auth enforced', async () => {
  const h = await harness();
  try {
    let r = await h.call('POST', '/plan', { body: { calls: 115, day: '2026-12-01' } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(h.store.readState().sharedCalls, 115);
    assert.strictEqual(r.json.waitMs, Math.floor(690 * MIN / 5));
    await h.call('POST', '/plan', { body: { calls: 'x', day: '2026-12-01' } });
    await h.call('POST', '/plan', { body: { calls: [3], day: '2026-12-01' } });
    await h.call('POST', '/plan', { body: { calls: 5, day: '2026-11-30' } });
    await h.call('POST', '/plan', { body: { calls: 7, day: '2026-12-01' } }); // max-only
    await h.call('POST', '/plan', { body: {} });
    assert.strictEqual(h.store.readState().sharedCalls, 115);
    r = await h.call('POST', '/plan', { body: { calls: 120, day: '2026-12-01' } });
    assert.deepStrictEqual([r.json.action, h.store.readState().sharedCalls], ['wait', 120]);
    assert.strictEqual((await h.call('POST', '/plan', { raw: '{bad' })).status, 400);
    assert.strictEqual((await h.call('POST', '/plan', { body: {}, headers: { origin: null } })).status, 403);
    assert.strictEqual((await h.call('POST', '/plan', { body: {}, headers: { 'x-reader-token': null } })).status, 401);
    assert.strictEqual((await h.call('POST', '/health', { body: {} })).status, 200);
    assert.strictEqual((await h.call('POST', '/health', { body: {}, headers: { origin: null } })).status, 403);
  } finally { await h.close(); }
});

// Downtime: time the service was not running (crashed, PC asleep or off) is lost reading time too.
async function restartAt(h, t) {
  await h.close({ keep: true });
  return harness({ dir: h.dir, clockT: t });
}

test('downtime: a restart after 3 h inside the window counts the gap as lost time', async () => {
  let h = await harness();
  try {
    await h.svc.tick();
    h = await restartAt(h, T0 + 180 * MIN);
    await h.svc.tick();
    assert.ok(h.store.readState().lossMs >= 179 * MIN, `lossMs ${h.store.readState().lossMs}`);
    assert.strictEqual(core.isPartial(h.store.readState()), true);
  } finally { await h.close(); }
});

test('downtime: normal one-minute ticks add no lost time', async () => {
  const h = await harness();
  try {
    await h.svc.tick();
    for (let i = 0; i < 5; i++) { h.clock.t += MIN; await h.call('GET', '/plan'); await h.svc.tick(); }
    assert.strictEqual(h.store.readState().lossMs || 0, 0);
  } finally { await h.close(); }
});

test('downtime across Dublin midnight: the old day ok row says partial=yes, today counts only its own window', async () => {
  let h = await harness({ clockT: Date.UTC(2026, 11, 1, 22, 0, 0) }); // 12-01 22:00 Dublin
  try {
    await h.svc.tick();
    h = await restartAt(h, Date.UTC(2026, 11, 2, 9, 0, 0)); // 12-02 09:00 Dublin
    await h.svc.tick();
    const ok = h.log().filter((r) => r[2] === 'ok' && /day 2026-12-01/.test(r[3]));
    assert.strictEqual(ok.length, 1);
    assert.match(ok[0][3], /partial=yes/); // 22:00-23:30 lost = 90 min
    const st = h.store.readState();
    assert.strictEqual(st.date, '2026-12-02');
    assert.strictEqual(st.lossMs, 90 * MIN); // 06:30-07:00 + 08:00-09:00
  } finally { await h.close(); }
});

test('downtime outside the window (23:40 to 06:00) adds nothing to either day', async () => {
  let h = await harness({ clockT: Date.UTC(2026, 11, 1, 23, 40, 0) });
  try {
    await h.svc.tick();
    h = await restartAt(h, Date.UTC(2026, 11, 2, 6, 0, 0));
    await h.svc.tick();
    const ok = h.log().filter((r) => r[2] === 'ok' && /day 2026-12-01/.test(r[3]));
    assert.strictEqual(ok.length, 1);
    assert.match(ok[0][3], /partial=no/);
    assert.strictEqual(h.store.readState().lossMs || 0, 0);
  } finally { await h.close(); }
});

test('publish runs after each ingest; its failure is printed at most once an hour and never marks ingest failed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reader-svc-'));
  const sheet = createFakeSheet({ Tickets: [S.TICKET_COLUMNS.slice()], Exclude: [['handle', 'reason', 'added_on']], Config: [['SETTING', 'VALUE', 'NOTES']], SystemLog: [S.NEW_TABS.SystemLog] });
  const clock = { t: T0 };
  let calls = 0; let fail = true;
  const errs = [];
  const origErr = console.error; console.error = (m) => errs.push(String(m));
  const svc = await startService({ port: 0, token: TOKEN, extensionOrigin: ORIGIN, client: sheet.client, clock: () => clock.t,
    store: createStore({ root: dir }), followingPath: path.join(dir, 'f.txt'), ingest: async () => ({}), rand: () => 0.5,
    publish: async () => { calls++; if (fail) throw new Error('No tab LeadState'); } });
  try {
    await svc.tick();
    for (let i = 0; i < 3; i++) { clock.t += 10 * MIN; await svc.tick(); }
    assert.strictEqual(calls, 4);
    assert.strictEqual(errs.filter((e) => /dashboard publish failed/.test(e)).length, 1);
    clock.t += 40 * MIN; await svc.tick();
    assert.strictEqual(errs.filter((e) => /dashboard publish failed/.test(e)).length, 2);
    const hb = sheet.rows('SystemLog').filter((r) => r[2] === 'heartbeat').pop();
    assert.ok(!/ingest=err/.test(hb ? hb[3] : ''), 'ingest still reads ok');
  } finally { console.error = origErr; await svc.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('P8: Config api_reader reaches the API runner each tick (missing or unknown = off; paused passed through)', async () => {
  for (const [cfg, expect] of [[undefined, 'off'], ['trial', 'trial'], [' LIVE ', 'live'], ['banana', 'off']]) {
    const seen = [];
    const h = await harness({ apiCfg: cfg, apiRunner: { tick: async (o) => { seen.push(o); } } });
    try {
      await h.svc.tick();
      assert.deepStrictEqual(seen.map((o) => o.mode), [expect], String(cfg));
      assert.strictEqual(seen[0].paused, false);
      h.store.setPaused(true);
      await h.svc.tick();
      assert.strictEqual(seen[1].paused, true);
    } finally { await h.close(); }
  }
});

test('P8: a throwing API runner never breaks the tick', async () => {
  const h = await harness({ apiCfg: 'trial', apiRunner: { tick: async () => { throw new Error('boom'); } } });
  try { await h.svc.tick(); await h.svc.tick(); } finally { await h.close(); }
});

test('P8: ctl status shows the API reader line (or "not started")', () => {
  const P = require('../01_capture/instagram/api/pace');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctl-api-'));
  const store = createStore({ root: dir });
  const apiStateFile = path.join(dir, 'api-state.json');
  const out = [];
  const opts = { store, clock: () => T0, out: (s) => out.push(String(s)), apiStateFile };
  ctl.run(['status'], opts);
  assert.match(out.join('\n'), /^api: not started$/m);
  const today = require('../01_capture/instagram/reader/core.js').dublinParts(T0).date;
  P.saveState(apiStateFile, { ...P.emptyState(), day: today, step: 2, calls: { msg: 12, post: 3, history: 1 },
    history: [{ date: '2026-11-25', calls: { msg: 50, post: 0, history: 0 }, peaks: { call: 22, cpu: 4, time: 9 }, trips: 0 }] });
  out.length = 0;
  ctl.run(['status'], opts);
  assert.match(out.join('\n'), /^api: today 15 calls, last hour 0, tripped no, last 7 days peak 22%$/m);
});

test('P9: 80 followers/likers actions before 20:00 do not set capAt (not partial); 120 inbox actions do', async () => {
  const h = await harness();
  try {
    for (let i = 0; i < 80; i++) await h.call('POST', '/event', { body: { type: 'action', detail: { kind: i % 2 ? 'likers' : 'followers' } } });
    let st = h.store.readState();
    assert.deepStrictEqual([st.used, st.engageUsed, st.onInbox], [80, 80, false]);
    await h.call('GET', '/plan');
    assert.ok(!Number.isFinite(h.store.readState().capAt), 'engage actions never mark the day partial');
    assert.strictEqual(core.isPartial(h.store.readState()), false);
    await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'reload' } } });
    assert.strictEqual(h.store.readState().onInbox, true);
    for (let i = 0; i < 119; i++) await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'open' } } });
    await h.call('GET', '/plan');
    st = h.store.readState();
    assert.strictEqual(st.used, 200);
    assert.strictEqual(st.capAt, T0, 'the inbox share (120) is spent');
  } finally { await h.close(); }
});

test('P9: POST /people with a bad username -> 400; good -> stored; no escroll after it (Notifications shows them all)', async () => {
  const E = require('../01_capture/instagram/reader/engage.js');
  let file;
  const h = await harness({ engage: (dir) => { file = path.join(dir, 'engage.json'); return E.createEngage({ file, postsFile: path.join(dir, 'recent.json') }); } });
  try {
    await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'reload' } } });
    assert.deepStrictEqual([(await h.call('GET', '/plan')).json.action, (await h.call('GET', '/plan')).json.target], ['followers', E.FOLLOWERS_TARGET]);
    await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'followers', target: E.FOLLOWERS_TARGET } } });
    assert.strictEqual((await h.call('POST', '/people', { body: { list: 'followers', source: 'nav', users: [{ username: 'Not Valid' }] } })).status, 400);
    assert.strictEqual((await h.call('POST', '/people', { body: { list: 'followers', source: 'nav', users: [{ username: 'fake_f1', full_name: 'Fake' }] } })).status, 200);
    assert.ok(E.load(file).followers.known.fake_f1);
    assert.notStrictEqual((await h.call('GET', '/plan')).json.action, 'escroll');
    await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'reload' } } });
    assert.strictEqual(E.load(file).visit, null, 'C1: an inbox reload ends the followers visit');
    assert.strictEqual((await h.call('POST', '/people', { body: { list: 'followers', source: 'nav', users: [] }, headers: { 'x-reader-token': 'wrong' } })).status, 401);
  } finally { await h.close(); }
});

test('heartbeat carries the Meta API summary for the Health page (2026-12-06); a failing summary never blocks it', async () => {
  let fail = false;
  const seen = [];
  const h = await harness({ apiSummary: (now, mode) => { seen.push(mode); if (fail) throw new Error('x'); return 'meta=ok calls=3 hour=3/100 usage=12 peak=20'; } });
  try {
    const hbs = () => h.log().filter((r) => r[2] === 'heartbeat').map((r) => r[3]);
    await h.call('GET', '/plan');
    await h.svc.tick();
    assert.match(hbs().at(-1), /^status=active .* ingest=ok meta=ok calls=3 hour=3\/100 usage=12 peak=20$/);
    assert.ok(typeof seen[0] === 'string');
    fail = true;
    h.clock.t += 15 * MIN; await h.call('GET', '/plan'); await h.svc.tick();
    assert.match(hbs().at(-1), /^status=active .* ingest=ok$/);
  } finally { await h.close(); }
});

test('Sync (2026-12-06): a newer scan_requested kicks the API and followers, then ingest, publish and a heartbeat run and scan_done is written', async () => {
  const kicks = [];
  let polling = false;
  const apiRunner = { tick: async () => {}, kick: () => { kicks.push('api'); polling = true; }, isPolling: () => polling };
  const forced = [];
  let ingests = 0;
  const h = await harness({ scanCfg: ['', ''], apiRunner, ingest: async () => { ingests += 1; return { saved: 0 }; },
    engage: () => ({ next: () => null, acted: () => {}, people: () => {}, forceFollowers: (now) => forced.push(now) }) });
  try {
    const cfg = () => Object.fromEntries(h.sheet.rows('Config').slice(1).map((r) => [r[0], r[1]]));
    await h.svc.tick();
    const base = ingests;
    const hbs = () => h.log().filter((r) => r[2] === 'heartbeat').length;
    const hb0 = hbs();
    h.sheet.rows('Config').find((r) => r[0] === 'scan_requested')[1] = 1796500000000;
    h.clock.t += MIN; await h.svc.tick();
    assert.deepStrictEqual(kicks, ['api']);
    assert.strictEqual(forced.length, 1);
    assert.strictEqual(cfg().scan_done, '', 'not done while the API poll runs');
    polling = false;
    h.clock.t += MIN; await h.svc.tick();
    assert.strictEqual(ingests, base + 1, 'ingest ran at once, not 10 min later');
    assert.strictEqual(hbs(), hb0 + 1, 'a heartbeat went out at once');
    assert.strictEqual(Number(cfg().scan_done), 1796500000000);
    h.clock.t += MIN; await h.svc.tick();
    assert.deepStrictEqual(kicks, ['api'], 'the same request is not run twice');
  } finally { await h.close(); }
});

test('Sync: a request already done, or no Config keys, does nothing', async () => {
  const kicks = [];
  const apiRunner = { tick: async () => {}, kick: () => kicks.push('api'), isPolling: () => false };
  const h = await harness({ scanCfg: [5, 5], apiRunner });
  try { await h.svc.tick(); h.clock.t += MIN; await h.svc.tick(); assert.deepStrictEqual(kicks, []); } finally { await h.close(); }
  const h2 = await harness({ apiRunner });
  try { await h2.svc.tick(); assert.deepStrictEqual(kicks, []); } finally { await h2.close(); }
});

test('turns alternate in the plan: a due followers read goes before inbox work, then the inbox gets the next turn', async () => {
  const h = await harness({ engage: () => ({ next: () => ({ action: 'followers', target: 'coach_' }), acted: () => {}, people: () => {} }) });
  try {
    // no reload yet today: the inbox has work (a reload is due)
    assert.strictEqual((await h.call('GET', '/plan')).json.action, 'followers');
    await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'followers', target: 'coach_' } } });
    assert.strictEqual((await h.call('GET', '/plan')).json.action, 'reload');
  } finally { await h.close(); }
});

test('with api_reader=live the Chrome reader leaves the inbox to the Meta API: only followers/likers, else wait (Edgar 2026-12-06)', async () => {
  const mk = (apiCfg, next) => harness({ apiCfg, engage: () => ({ next, acted: () => {}, people: () => {} }) });
  const h = await mk('live', () => null);
  try {
    await h.svc.tick();
    assert.strictEqual((await h.call('GET', '/plan')).json.action, 'wait', 'no reload, scroll or open');
  } finally { await h.close(); }
  const h2 = await mk('live', () => ({ action: 'followers', target: 'coach_' }));
  try {
    await h2.svc.tick();
    assert.strictEqual((await h2.call('GET', '/plan')).json.action, 'followers');
    await h2.call('POST', '/event', { body: { type: 'action', detail: { kind: 'followers', target: 'coach_' } } });
    assert.strictEqual((await h2.call('GET', '/plan')).json.action, 'followers', 'no inbox turn in between');
  } finally { await h2.close(); }
  const h3 = await mk('off', () => null);
  try { await h3.svc.tick(); assert.strictEqual((await h3.call('GET', '/plan')).json.action, 'reload', 'API off: the reader still reads the inbox'); } finally { await h3.close(); }
});

test('thread links on demand: new API messages from a lead with no thread_url ask for one inbox reload (15 min apart at most)', async () => {
  const h = await harness({ apiCfg: 'live', tickets: [{ handle: 'fake_nolink' }, { handle: 'fake_linked', url: 'https://www.instagram.com/direct/t/1234567890/' }] });
  try {
    await h.svc.tick();
    assert.strictEqual((await h.call('GET', '/plan')).json.action, 'wait', 'inbox off');
    h.svc.wantLinks(['fake_linked', 'someone_unknown']);
    assert.strictEqual((await h.call('GET', '/plan')).json.action, 'wait', 'everyone already has a link (or no ticket)');
    h.svc.wantLinks(['FAKE_NOLINK']);
    assert.strictEqual((await h.call('GET', '/plan')).json.action, 'reload');
    await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'reload' } } });
    assert.strictEqual((await h.call('GET', '/plan')).json.action, 'wait', 'one reload answers it');
    h.clock.t += 5 * MIN; h.svc.wantLinks(['fake_nolink']);
    assert.strictEqual((await h.call('GET', '/plan')).json.action, 'wait', 'under 15 min since the last reload');
    h.clock.t += 11 * MIN;
    assert.strictEqual((await h.call('GET', '/plan')).json.action, 'reload', 'the request waits for its turn');
  } finally { await h.close(); }
});

test('ingestSoon (Edgar 2026-12-07): new API captures are ingested and published on the next tick, not up to 10 min later', async () => {
  let n = 0;
  const h = await harness({ ingest: async () => { n++; return { saved: 1 }; } });
  try {
    await h.svc.tick();
    h.clock.t += MIN; await h.svc.tick();
    assert.strictEqual(n, 1);
    h.svc.ingestSoon();
    h.clock.t += MIN; await h.svc.tick();
    assert.strictEqual(n, 2);
  } finally { await h.close(); }
});

test('ingestSoon (Meta webhook, 2026-12-09): at most one ingest + publish per 15 s, however many captures arrive', async () => {
  let n = 0;
  const h = await harness({ ingest: async () => { n++; return { saved: 1 }; } });
  try {
    await h.svc.tick();
    assert.strictEqual(n, 1);
    h.clock.t += 5000; h.svc.ingestSoon(); h.svc.ingestSoon(); await h.svc.tick();
    assert.strictEqual(n, 1, '5 s after the last ingest: waits');
    h.clock.t += 10000; await h.svc.tick();
    assert.strictEqual(n, 2, '15 s after the last ingest: runs');
    h.clock.t += 1000; await h.svc.tick();
    assert.strictEqual(n, 2, 'one run for both captures');
  } finally { await h.close(); }
});

test('reader mode (Config reader_mode, Edgar 2026-12-11): on reads outside the window, off pauses, auto is the window', async () => {
  const NIGHT = Date.UTC(2026, 11, 2, 2, 0, 0); // 02:00 Dublin
  const h = await harness({ clockT: NIGHT });
  try {
    const mode = (m) => { const rows = h.sheet.rows('Config'); const r = rows.find((x) => x[0] === 'reader_mode'); if (r) r[1] = m; else rows.push(['reader_mode', m, '']); };
    const plan = async () => (await h.call('POST', '/plan', { body: {} })).json;
    await h.svc.tick();
    assert.strictEqual((await plan()).action, 'wait', 'auto: asleep at night');
    mode('on'); h.clock.t += MIN; await h.svc.tick();
    const p = await plan();
    assert.notStrictEqual(p.action, 'wait', 'on: reads at night');
    assert.strictEqual(p.force, true, 'the extension is told it may act outside the window');
    mode('off'); h.clock.t = T0 + 2 * 86400000; await h.svc.tick();
    assert.strictEqual((await plan()).action, 'wait', 'off: no reading inside the window');
    mode('nonsense'); h.clock.t += MIN; await h.svc.tick();
    assert.notStrictEqual((await plan()).action, 'wait', 'an unknown value is auto');
  } finally { await h.close(); }
});

test('Read now (Config reader_read, Edgar 2026-12-11): the asked list is the next plan, at night too; never when Off', async () => {
  const NIGHT = Date.UTC(2026, 11, 2, 2, 0, 0); // 02:00 Dublin
  const E = require('../01_capture/instagram/reader/engage.js');
  const h = await harness({ clockT: NIGHT, engage: (dir) => E.createEngage({ file: path.join(dir, 'engage.json'), postsFile: path.join(dir, 'recent.json') }) });
  try {
    const set = (k, v) => { const rows = h.sheet.rows('Config'); const r = rows.find((x) => x[0] === k); if (r) r[1] = v; else rows.push([k, v, '']); };
    const plan = async () => (await h.call('POST', '/plan', { body: {} })).json;
    await h.svc.tick();
    assert.strictEqual((await plan()).action, 'wait', 'auto: asleep at night');
    set('reader_read', `DxAsk0001|${h.clock.t}`); h.clock.t += MIN; await h.svc.tick();
    const p = await plan();
    assert.deepStrictEqual([p.action, p.target, p.force], ['likers', 'DxAsk0001', true]);
    const cell = () => h.sheet.rows('Config').find((x) => x[0] === 'reader_read')[1];
    const asked = cell();
    await h.call('POST', '/event', { body: { type: 'action', detail: { kind: 'likers', target: 'DxAsk0001' } } });
    h.clock.t += MIN; await h.svc.tick();
    assert.strictEqual(cell(), `${asked}|reading`, 'the dashboard sees it reading');
    await h.call('POST', '/people', { body: { list: 'likers', shortcode: 'DxAsk0001', source: 'nav', users: [{ username: 'fake_a', full_name: 'A' }, { username: 'fake_b', full_name: 'B' }] } });
    h.clock.t += MIN; await h.svc.tick();
    assert.strictEqual(cell(), `${asked}|done|2`);
    set('reader_mode', 'off'); set('reader_read', `followers|${h.clock.t}`); h.clock.t += MIN; await h.svc.tick();
    assert.strictEqual((await plan()).action, 'wait', 'off wins');
  } finally { await h.close(); }
});

// ---------- self-recovery (2026-12-11) ----------

test('/recover: grants a tab reload when an action would be allowed, counts it, one warn; not contact, so the stall still shows', async () => {
  const h = await harness();
  try {
    const warns = () => h.log().filter((r) => r[2] === 'warn' && /^recover:/.test(r[3]));
    await h.svc.tick();
    let r = await h.call('POST', '/recover', { body: {} });
    assert.strictEqual(r.json.action, 'recover');
    assert.strictEqual(h.store.readState().used, 1);
    assert.strictEqual(warns().length, 1);
    h.clock.t += 14 * MIN;
    r = await h.call('POST', '/recover', { body: {} });
    assert.strictEqual(r.json.action, 'wait'); // 15 min apart at most
    h.clock.t += 2 * MIN; await h.svc.tick();
    assert.strictEqual(h.log().filter((x) => x[2] === 'error' && /stall/.test(x[3])).length, 1);
    r = await h.call('POST', '/recover', { body: {} });
    assert.strictEqual(r.json.action, 'recover');
    assert.strictEqual(warns().length, 2);
  } finally { await h.close(); }
});

test('/recover: never while paused, tripped, yielding to Claude, outside the window, or over the daily cap', async () => {
  const h = await harness();
  try {
    const ask = async () => (await h.call('POST', '/recover', { body: {} })).json.action;
    h.store.setPaused(true);
    assert.strictEqual(await ask(), 'wait');
    h.store.setPaused(false);
    h.store.writeState(Object.assign(h.store.readState(), { yieldUntil: h.clock.t + 5 * MIN }));
    assert.strictEqual(await ask(), 'wait');
    h.store.writeState(Object.assign(h.store.readState(), { yieldUntil: null }));
    for (let i = 0; i < 8; i++) { assert.strictEqual(await ask(), 'recover'); h.clock.t += 15 * MIN; }
    assert.strictEqual(await ask(), 'wait'); // 8 a day
    h.clock.t = Date.UTC(2026, 11, 2, 3, 0, 0); // next day, Dublin 03:00
    assert.strictEqual(await ask(), 'wait');
    h.clock.t = Date.UTC(2026, 11, 2, 12, 0, 0);
    await h.call('POST', '/event', { body: { type: 'trip', detail: { reason: 'challenge' } } });
    assert.strictEqual(await ask(), 'wait');
  } finally { await h.close(); }
});

test('ctl reload-ext: the next /plan carries reloadExt once', async () => {
  const h = await harness();
  try {
    ctl.run(['reload-ext'], { store: h.store, clock: () => h.clock.t, out: () => {} });
    assert.strictEqual((await h.call('POST', '/plan', { body: {} })).json.reloadExt, true);
    assert.strictEqual((await h.call('POST', '/plan', { body: {} })).json.reloadExt, undefined);
  } finally { await h.close(); }
});

test('/health wake: true while a reload-ext is asked, false otherwise', async () => {
  const h = await harness();
  try {
    assert.strictEqual((await h.call('POST', '/health', { body: {} })).json.wake, false);
    h.store.askReloadExt();
    assert.strictEqual((await h.call('POST', '/health', { body: {} })).json.wake, true);
    await h.call('POST', '/plan', { body: {} }); // delivered
    assert.strictEqual((await h.call('GET', '/health')).json.wake, false);
  } finally { await h.close(); }
});

test('stall with Chrome not running: starts it once an hour at most, counts one action, one warn row', async () => {
  let calls = 0; let running = false;
  const h = await harness({ launchChrome: async () => { calls++; if (running) return false; running = true; return true; } });
  try {
    await h.svc.tick();
    h.clock.t += 14 * MIN; await h.svc.tick();
    assert.strictEqual(calls, 0); // no stall yet
    h.clock.t += 2 * MIN; await h.svc.tick();
    assert.strictEqual(calls, 1);
    assert.strictEqual(h.store.readState().used, 1);
    assert.strictEqual(h.log().filter((r) => r[2] === 'warn' && /Chrome was not running/.test(r[3])).length, 1);
    for (let i = 0; i < 30; i++) { h.clock.t += MIN; await h.svc.tick(); }
    assert.strictEqual(calls, 1); // an hour apart
    h.clock.t += 30 * MIN; await h.svc.tick();
    assert.strictEqual(calls, 2); // Chrome runs now: nothing started, nothing logged
    assert.strictEqual(h.store.readState().used, 1);
    assert.strictEqual(h.log().filter((r) => r[2] === 'warn' && /Chrome was not running/.test(r[3])).length, 1);
  } finally { await h.close(); }
});
