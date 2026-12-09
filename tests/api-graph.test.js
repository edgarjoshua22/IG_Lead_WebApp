const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createGraph, MetaStop, scrub } = require('../01_capture/instagram/api/graph');

// Synthetic token and ids only. Nothing touches the network.
const TOKEN = 'EAAfaketokenvalue123';
const NOW = Date.UTC(2026, 11, 4, 12, 0); // Dublin 12:00

function setup({ responses = [], clockStart = NOW } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graph-'));
  const tokenFile = path.join(dir, 'token.txt');
  fs.writeFileSync(tokenFile, TOKEN + '\n');
  let now = clockStart;
  const sleeps = [];
  const calls = [];
  let active = 0;
  let overlap = false;
  const queue = [...responses];
  const fetch = async (url) => {
    calls.push(String(url));
    active += 1; if (active > 1) overlap = true;
    await new Promise((r) => setImmediate(r));
    active -= 1;
    const r = queue.length ? queue.shift() : { status: 200, body: { data: [] } };
    if (r.throws) throw r.throws;
    const headers = r.headers || {};
    return { status: r.status, headers: { get: (n) => headers[n.toLowerCase()] ?? null }, text: async () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)) };
  };
  const logs = [];
  const g = createGraph({
    tokenFile, stateFile: path.join(dir, 'api-state.json'), usageFile: path.join(dir, 'api-usage.jsonl'), fetch,
    sleep: async (ms) => { sleeps.push(ms); now += ms; }, clock: () => now, rand: () => 0.5,
    log: async (status, detail) => { logs.push([status, detail]); },
  });
  return { g, dir, sleeps, calls, logs, get overlap() { return overlap; }, advance: (ms) => { now += ms; } };
}

test('calls never overlap, even when started together', async () => {
  const t = setup();
  await Promise.all([t.g.get('/1/conversations', {}, { bucket: 'msg', gap: 'open' }), t.g.get('/1/conversations', {}, { bucket: 'msg', gap: 'open' })]);
  assert.strictEqual(t.calls.length, 2);
  assert.strictEqual(t.overlap, false);
});

test('a network error never leaks the token, and is retried once after 60 s', async () => {
  const err = () => new Error(`connect failed https://graph.facebook.com/v27.0/1?access_token=${TOKEN}&a=1`);
  const t = setup({ responses: [{ throws: err() }, { throws: err() }] });
  await assert.rejects(t.g.get('/1/conversations', {}, { bucket: 'msg', gap: 'open' }), (e) => {
    assert.ok(!String(e.message).includes(TOKEN));
    assert.ok(String(e.message).includes('access_token=<hidden>'));
    return true;
  });
  assert.ok(t.sleeps.includes(60000));
  assert.strictEqual(t.calls.length, 2);
  for (const f of fs.readdirSync(t.dir)) if (f !== 'token.txt') assert.ok(!fs.readFileSync(path.join(t.dir, f), 'utf8').includes('EAA'), f);
  for (const l of t.logs) assert.ok(!String(l[1]).includes(TOKEN));
});

test('429 trips for the day: no more fetches', async () => {
  const t = setup({ responses: [{ status: 429, body: { error: { code: 4, message: 'too many' } } }] });
  await assert.rejects(t.g.get('/1/conversations', {}, { bucket: 'msg', gap: 'open' }), (e) => e instanceof MetaStop && e.reason === 'tripped');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(t.dir, 'api-state.json'), 'utf8')).tripped, true);
  await assert.rejects(t.g.get('/1/conversations', {}, { bucket: 'msg', gap: 'open' }), (e) => e.reason === 'tripped');
  assert.strictEqual(t.calls.length, 1);
  assert.ok(t.logs.some(([s, d]) => s === 'error' && /meta trip/.test(d)));
});

test('usage at 95 % on a 200 is not a stop for the day: the call succeeds and the next one waits (Edgar 2026-12-07)', async () => {
  const t = setup({ responses: [{ status: 200, body: { data: [] }, headers: { 'x-app-usage': '{"call_count":95,"total_cputime":1,"total_time":1}' } }] });
  await t.g.get('/1/conversations', {}, { bucket: 'msg', gap: 'open' });
  await assert.rejects(t.g.get('/1/conversations', {}, { bucket: 'msg', gap: 'open' }), (e) => e.reason === 'ceiling');
});

test('token error: no fetch for an hour, then one try', async () => {
  const t = setup({ responses: [{ status: 400, body: { error: { code: 190, message: 'Error validating access token' } } }] });
  await assert.rejects(t.g.get('/1/conversations', {}, { bucket: 'msg', gap: 'open' }), (e) => e.reason === 'token');
  t.advance(30 * 60000);
  await assert.rejects(t.g.get('/1/conversations', {}, { bucket: 'msg', gap: 'open' }), (e) => e.reason === 'token');
  assert.strictEqual(t.calls.length, 1);
  t.advance(31 * 60000);
  await t.g.get('/1/conversations', {}, { bucket: 'msg', gap: 'open' });
  assert.strictEqual(t.calls.length, 2);
  assert.strictEqual(t.g.state().tokenFailAt, null);
});

test('pages() follows cursors, never the next URL', async () => {
  const NEXT = `https://graph.facebook.com/v27.0/1/conversations?access_token=${TOKEN}&after=CUR1`;
  const t = setup({ responses: [
    { status: 200, body: { data: [{ id: 'a' }], paging: { cursors: { after: 'CUR1' }, next: NEXT } } },
    { status: 200, body: { data: [{ id: 'b' }], paging: { cursors: { after: 'CUR2' } } } },
  ] });
  const got = [];
  for await (const page of t.g.pages('/1/conversations', { limit: 25 }, { bucket: 'msg' })) got.push(...page);
  assert.deepStrictEqual(got.map((x) => x.id), ['a', 'b']);
  assert.ok(t.calls[1].includes('after=CUR1'));
  assert.notStrictEqual(t.calls[1], NEXT);
  assert.strictEqual(t.sleeps[0], 500); // calls 0.5 s apart (Meta: 2 a second)
});

test('pages() stops at maxPages', async () => {
  const pg = (c) => ({ status: 200, body: { data: [{ id: c }], paging: { cursors: { after: c }, next: 'x' } } });
  const t = setup({ responses: [pg('1'), pg('2'), pg('3')] });
  let n = 0;
  for await (const _ of t.g.pages('/1/x', {}, { bucket: 'msg', maxPages: 2 })) n += 1; // eslint-disable-line no-unused-vars
  assert.strictEqual(n, 2);
  assert.strictEqual(t.calls.length, 2);
});

test('usage file: one line per call with only the agreed keys', async () => {
  const t = setup({ responses: [{ status: 200, body: { data: [] }, headers: { 'x-app-usage': '{"call_count":3,"total_cputime":1,"total_time":2}' } }] });
  await t.g.get('/17841400000000000/conversations', { fields: 'id' }, { bucket: 'msg', gap: 'open' });
  const lines = fs.readFileSync(path.join(t.dir, 'api-usage.jsonl'), 'utf8').trim().split('\n');
  assert.strictEqual(lines.length, 1);
  const l = JSON.parse(lines[0]);
  assert.deepStrictEqual(Object.keys(l), ['at', 'kind', 'status', 'call', 'cpu', 'time', 'regainMin']);
  assert.strictEqual(l.kind, 'conversations');
  assert.strictEqual(l.call, 3);
  assert.strictEqual(t.g.state().peaks.call, 3);
  assert.strictEqual(t.g.state().calls.msg, 1);
});

test('the token goes in the query and is read fresh each call', async () => {
  const t = setup();
  await t.g.get('/1/conversations', { fields: 'id' }, { bucket: 'msg', gap: 'open' });
  assert.ok(t.calls[0].startsWith('https://graph.facebook.com/v27.0/1/conversations?'));
  assert.ok(t.calls[0].includes('access_token=' + TOKEN));
  fs.writeFileSync(path.join(t.dir, 'token.txt'), 'EAAnewtoken\n');
  await t.g.get('/1/conversations', {}, { bucket: 'msg', gap: 'open' });
  assert.ok(t.calls[1].includes('access_token=EAAnewtoken'));
});

test('igId reads assigned_instagram_accounts once and caches it', async () => {
  const t = setup({ responses: [{ status: 200, body: { data: [{ id: '17841400000000001', username: 'someone' }] } }] });
  assert.strictEqual(await t.g.igId(), '17841400000000001');
  assert.strictEqual(await t.g.igId(), '17841400000000001');
  assert.strictEqual(t.calls.length, 1);
  assert.ok(t.calls[0].includes('/me/assigned_instagram_accounts'));
});

test('scrub', () => {
  assert.strictEqual(scrub('x?access_token=EAAabc&y=1'), 'x?access_token=<hidden>&y=1');
  assert.strictEqual(scrub('a EAAabcdefghijklmnop b'), 'a <hidden> b');
});

test('refusable: a 400 code 100 (metric not supported) throws MetaRefused and does not trip', async () => {
  const { MetaRefused } = require('../01_capture/instagram/api/graph');
  const t = setup({ responses: [{ status: 400, body: { error: { code: 100, message: 'metric saved not supported' } } }, { status: 200, body: { data: [] } }] });
  await assert.rejects(t.g.get('/9/insights', { metric: 'saved' }, { bucket: 'post', refusable: true }), (e) => e instanceof MetaRefused);
  assert.strictEqual(t.g.state().tripped, false);
  await t.g.get('/9/insights', {}, { bucket: 'post' });
  assert.strictEqual(t.calls.length, 2);
  const t2 = setup({ responses: [{ status: 400, body: { error: { code: 100 } } }] });
  await assert.rejects(t2.g.get('/9/insights', {}, { bucket: 'post' }), (e) => e instanceof MetaStop);
  assert.strictEqual(t2.g.state().tripped, true, 'without refusable a 400 still trips');
});

test('rate limit (Edgar 2026-12-07): no hourly cap - 150 calls in an hour all go out, 2 s apart, no long pauses', async () => {
  const t = setup();
  for (let i = 0; i < 150; i++) await t.g.get('/1/conversations', {}, { bucket: 'msg' });
  assert.ok(t.sleeps.every((ms) => ms <= 500), 'no human pauses');
  assert.strictEqual(t.calls.length, 150);
});
