const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHookBridge } = require('../01_capture/instagram/api/hook');
const { MetaRefused } = require('../01_capture/instagram/api/graph');

function setup({ events = [], participants = {}, refuse = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-'));
  const t = { gets: [], posts: [], metaCalls: [], fired: [], events, participants, now: 1_000_000, hubSeq: undefined, stateFile: path.join(dir, 'hook.json') };
  const fetch = async (url, init) => {
    assert.strictEqual(init.headers['x-hook-token'], 'tok');
    if (init.method === 'POST') { t.posts.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ ok: true }) }; }
    const after = Number(new URL(url).searchParams.get('after'));
    t.gets.push(after);
    return { ok: true, json: async () => ({ seq: t.hubSeq, events: t.events.filter((e) => e.seq > after) }) };
  };
  const graph = {
    igId: async () => '999',
    get: async (p, params, opts) => {
      t.metaCalls.push({ p, params, opts });
      if (refuse) throw new MetaRefused('meta refused: user_id');
      const u = t.participants[params.user_id];
      return { data: u ? [{ id: 'c1', participants: { data: [{ id: '999', username: 'her' }, { id: params.user_id, username: u }] } }] : [] };
    },
  };
  const bridge = createHookBridge({ url: 'https://x.dev', token: 'tok', graph, stateFile: t.stateFile, fetch, onEvents: (e) => t.fired.push(e.length), clock: () => t.now });
  return { t, bridge };
}

test('a message she sent: one paced, refusable Meta lookup, the username posted back, the poll asked to run', async () => {
  const { t, bridge } = setup({ events: [{ seq: 1, igsid: '555', echo: true, mid: 'm1' }], participants: { 555: 'Jane.Doe' } });
  const r = await bridge.step();
  assert.deepStrictEqual(r, { events: 1, resolved: 1 });
  assert.strictEqual(t.metaCalls.length, 1);
  assert.strictEqual(t.metaCalls[0].p, '/999/conversations');
  assert.strictEqual(t.metaCalls[0].params.user_id, '555');
  assert.strictEqual(t.metaCalls[0].opts.refusable, true, 'an unsupported lookup must never trip the breaker');
  assert.deepStrictEqual(t.posts, [{ igsid: '555', username: 'jane.doe' }]);
  assert.deepStrictEqual(t.fired, [1]);
  await bridge.step();
  assert.deepStrictEqual(t.gets, [0, 1], 'the cursor moved past the event');
});

test('the same person again: no second Meta call; a reply from a lead is not looked up but still asks for a poll', async () => {
  const { t, bridge } = setup({ events: [{ seq: 1, igsid: '555', echo: true }], participants: { 555: 'jane' } });
  await bridge.step();
  t.events.push({ seq: 2, igsid: '555', echo: true }, { seq: 3, igsid: '777', echo: false });
  await bridge.step();
  assert.strictEqual(t.metaCalls.length, 1);
  assert.strictEqual(t.posts.length, 2, 'posted again so the second event shows too');
  assert.deepStrictEqual(t.fired, [1, 2]);
});

test('events we resolved come back renumbered with a username: ignored', async () => {
  const { t, bridge } = setup({ events: [{ seq: 4, igsid: '555', echo: true, username: 'jane' }] });
  const r = await bridge.step();
  assert.deepStrictEqual(r, { events: 0, resolved: 0 });
  assert.deepStrictEqual(t.fired, []);
  assert.strictEqual(t.metaCalls.length, 0);
});

test('a brand-new chat Meta does not list yet: tried again 10 s later (3 tries), then named', async () => {
  const { t, bridge } = setup({ events: [{ seq: 1, igsid: '555', echo: true }] });
  await bridge.step();
  assert.deepStrictEqual([t.metaCalls.length, t.posts.length], [1, 0]);
  t.now += 3000; await bridge.step();
  assert.strictEqual(t.metaCalls.length, 1, 'not before 10 s');
  t.participants['555'] = 'jane';
  t.now += 7000; await bridge.step();
  assert.deepStrictEqual([t.metaCalls.length, t.posts], [2, [{ igsid: '555', username: 'jane' }]]);
});

test('still unlisted after 3 tries: given up, never asked again', async () => {
  const { t, bridge } = setup({ events: [{ seq: 1, igsid: '555', echo: true }] });
  for (let i = 0; i < 6; i++) { await bridge.step(); t.now += 10000; }
  assert.strictEqual(t.metaCalls.length, 3);
  assert.deepStrictEqual(t.posts, []);
});

test('the hub number went backwards (a new hub): the cursor starts over', async () => {
  const { t, bridge } = setup({ events: [{ seq: 5, igsid: '777', echo: false }] });
  await bridge.step();
  t.hubSeq = 2; t.events = [{ seq: 1, igsid: '888', echo: false }];
  assert.strictEqual((await bridge.step()).reset, true);
  t.hubSeq = undefined; await bridge.step();
  assert.deepStrictEqual(t.gets, [0, 5, 0]);
  assert.deepStrictEqual(t.fired, [1, 1]);
});

test('Meta refuses the lookup: remembered as unknown, never asked again, nothing posted', async () => {
  const { t, bridge } = setup({ events: [{ seq: 1, igsid: '555', echo: true }], refuse: true });
  await bridge.step();
  t.events.push({ seq: 2, igsid: '555', echo: true });
  await bridge.step();
  assert.strictEqual(t.metaCalls.length, 1);
  assert.deepStrictEqual(t.posts, []);
});

test('the Worker is down: the error surfaces and the cursor stays for the next step', async () => {
  const { t, bridge } = setup({ events: [{ seq: 1, igsid: '555', echo: true }], participants: { 555: 'jane' } });
  const b2 = createHookBridge({ url: 'https://x.dev', token: 'tok', graph: { igId: async () => '9', get: async () => ({}) }, stateFile: t.stateFile,
    fetch: async () => ({ ok: false, status: 503 }) });
  await assert.rejects(b2.step(), /hook \/hook\/pc 503/);
  await bridge.step();
  assert.deepStrictEqual(t.gets, [0]);
});
