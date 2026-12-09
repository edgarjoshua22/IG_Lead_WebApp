// Edgar 2026-12-06: before anyone shows on New followers / Post Engagers, the Meta API confirms what (if anything)
// was already sent to them. Invented ids, names and text only.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const P = require('../01_capture/instagram/api/pace');
const { MetaStop } = require('../01_capture/instagram/api/graph');
const D = require('../01_capture/instagram/api/dm-check');

const IG = '17841400000000001';
const NOW = Date.UTC(2026, 11, 6, 13, 0);
const iso = (ms) => new Date(ms).toISOString().replace('.000Z', '+0000');
const conv = (n, user) => ({ id: 'c' + n, updated_time: iso(NOW - n * 60000), participants: { data: [{ id: IG, username: 'coach' }, { id: '90' + n, username: user }] } });
const msg = (n, text, out) => ({ id: 'm' + n, created_time: iso(NOW - n * 60000), from: { id: out ? IG : '9' }, message: text });

function fakeGraph({ convs = [], msgs = {}, stopAt = null } = {}) {
  let st = { ...P.emptyState(), day: '2026-12-06', igId: IG };
  const calls = [];
  return {
    calls,
    igId: async () => IG,
    state: () => JSON.parse(JSON.stringify(st)),
    update: (fn) => { st = fn(JSON.parse(JSON.stringify(st))); },
    get: async (p, params) => {
      calls.push({ p, params });
      if (stopAt != null && calls.length >= stopAt) throw new MetaStop('ceiling');
      const list = p === `/${IG}/conversations` ? convs : msgs[/^\/(.+)\/messages$/.exec(p)[1]] || [];
      const size = Number(params.limit);
      const start = params.after ? Number(params.after) : 0;
      const more = start + size < list.length;
      return { data: list.slice(start, start + size), paging: more ? { cursors: { after: String(start + size) }, next: 'x' } : {} };
    },
  };
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dmcheck-'));

test('the conversation listing runs in slow steps (maxCalls per run) and resumes from its cursor', async () => {
  const convs = Array.from({ length: 250 }, (_, i) => conv(i, `fake_u${i}`));
  const g = fakeGraph({ convs });
  const dir = tmp();
  const stateFile = path.join(dir, 'dm-check.json');
  await D.checkOnce({ graph: g, stateFile, candidates: [], capturesDir: dir, clock: () => NOW, maxCalls: 2 });
  let st = D.load(stateFile);
  assert.strictEqual(st.complete, false);
  assert.strictEqual(Object.keys(st.convs).length, 200);
  assert.ok(g.calls.every((c) => c.params.limit === 100));
  await D.checkOnce({ graph: g, stateFile, candidates: [], capturesDir: dir, clock: () => NOW, maxCalls: 2 });
  st = D.load(stateFile);
  assert.strictEqual(st.complete, true);
  assert.strictEqual(st.convs.fake_u249, 'c249');
  assert.strictEqual(g.calls.length, 3);
});

test('candidates: nobody is checked before the listing is complete; no conversation = checked for free; a conversation is read once into a capture', async () => {
  const g = fakeGraph({ convs: [conv(1, 'fake_dmed'), conv(2, 'fake_other')], msgs: { c1: [msg(5, 'Welcome text', true), msg(9, 'hi', false)] } });
  const dir = tmp();
  const stateFile = path.join(dir, 'dm-check.json');
  fs.writeFileSync(stateFile, JSON.stringify({ complete: false, after: null, convs: {}, checked: {} }));
  // first run: listing completes (1 call) and then candidates are checked in the same run
  await D.checkOnce({ graph: g, stateFile, candidates: ['FAKE_DMED', 'fake_new', 'fake_dmed'], capturesDir: dir, clock: () => NOW, maxCalls: 5 });
  const st = D.load(stateFile);
  assert.deepStrictEqual(Object.keys(st.checked).sort(), ['fake_dmed', 'fake_new']);
  assert.strictEqual(g.calls.filter((c) => /messages/.test(c.p)).length, 1, 'one read for the person with a conversation');
  const caps = fs.readdirSync(path.join(dir, '2026-12-06'));
  assert.strictEqual(caps.length, 1);
  const cap = JSON.parse(fs.readFileSync(path.join(dir, '2026-12-06', caps[0]), 'utf8'));
  assert.strictEqual(cap.username, 'fake_dmed');
  assert.strictEqual(cap.msgs.length, 2);
  await D.checkOnce({ graph: g, stateFile, candidates: ['fake_dmed', 'fake_new'], capturesDir: dir, clock: () => NOW + 60000, maxCalls: 5 });
  assert.strictEqual(g.calls.length, 2, 'already checked: no more calls');
});

test('a Meta stop keeps what was done and returns the reason', async () => {
  const g = fakeGraph({ convs: [conv(1, 'fake_a')], msgs: { c1: [msg(1, 'x', true)] }, stopAt: 2 });
  const dir = tmp();
  const stateFile = path.join(dir, 'dm-check.json');
  const r = await D.checkOnce({ graph: g, stateFile, candidates: ['fake_a', 'fake_b'], capturesDir: dir, clock: () => NOW, maxCalls: 5 });
  assert.strictEqual(r.stopped, 'ceiling');
  const st = D.load(stateFile);
  assert.strictEqual(st.complete, true);
  assert.ok(!st.checked.fake_a, 'the failed read is not marked checked');
});

test('remember(): conversations the DM poll sees are added (new chats after the listing started)', () => {
  const dir = tmp();
  const stateFile = path.join(dir, 'dm-check.json');
  D.remember(stateFile, [['fake_late', 'c77']]);
  assert.strictEqual(D.load(stateFile).convs.fake_late, 'c77');
});

test('newest first (Edgar 2026-12-06): while the listing runs, people who followed/liked after the oldest chat listed so far are checked first; older ones wait', async () => {
  // conversations updated 1..250 minutes ago, newest first, 100 per page
  const convs = Array.from({ length: 250 }, (_, i) => conv(i + 1, `fake_u${i + 1}`));
  const g = fakeGraph({ convs, msgs: { c5: [msg(5, 'Welcome text', true)] } });
  const dir = tmp();
  const stateFile = path.join(dir, 'dm-check.json');
  const candidates = [
    { username: 'fake_old', at: NOW - 300 * 60000 },   // before anything listed: waits for the full listing
    { username: 'fake_fresh', at: NOW - 10 * 60000 },  // no chat -> checked free
    { username: 'fake_u5', at: NOW - 30 * 60000 },     // has a chat -> read
  ];
  await D.checkOnce({ graph: g, stateFile, candidates, capturesDir: dir, clock: () => NOW, maxCalls: 1 });
  let st = D.load(stateFile);
  assert.ok(st.reached <= NOW - 100 * 60000 && st.reached >= NOW - 101 * 60000, 'oldest chat listed so far');
  assert.deepStrictEqual(Object.keys(st.checked), ['fake_fresh'], 'run 1: no chat = checked free; no call left to read fake_u5');
  await D.checkOnce({ graph: g, stateFile, candidates, capturesDir: dir, clock: () => NOW, maxCalls: 2 });
  st = D.load(stateFile);
  assert.deepStrictEqual(Object.keys(st.checked).sort(), ['fake_fresh', 'fake_u5'], 'checked before listing more');
  assert.strictEqual(g.calls[1].p, '/c5/messages', 'the read came before the next page');
  assert.strictEqual(st.complete, false);
  assert.ok(!st.checked.fake_old);
});

test('the listing stops once it reaches January 2024 (Edgar 2026-12-06: an old Killshot still counts)', async () => {
  const convs = [conv(1, 'fake_new'), { ...conv(2, 'fake_2023'), updated_time: '2023-12-30T10:00:00+0000' }, conv(3, 'fake_never')];
  const g = fakeGraph({ convs });
  const dir = tmp();
  const stateFile = path.join(dir, 'dm-check.json');
  await D.checkOnce({ graph: g, stateFile, candidates: [], capturesDir: dir, clock: () => NOW, maxCalls: 10 });
  const st = D.load(stateFile);
  assert.strictEqual(st.complete, true);
  assert.strictEqual(D.DEPTH_UNTIL, Date.UTC(2024, 0, 1));
});

test('someone cleared as "no chat" is re-checked when the listing later finds an older chat with them', async () => {
  const convs = [conv(1, 'fake_a'), { ...conv(2, 'fake_b'), updated_time: '2025-03-01T10:00:00+0000' }];
  const g = fakeGraph({ convs, msgs: { c2: [msg(9, 'old Killshot', true)] } });
  const dir = tmp();
  const stateFile = path.join(dir, 'dm-check.json');
  fs.writeFileSync(stateFile, JSON.stringify({ complete: false, after: null, reached: null, convs: {}, checked: { fake_b: NOW - 60000 } }));
  await D.checkOnce({ graph: g, stateFile, candidates: [{ username: 'fake_b', at: NOW - 3600000 }], capturesDir: dir, clock: () => NOW, maxCalls: 10 });
  assert.ok(g.calls.some((c) => c.p === '/c2/messages'), 'the old chat is read');
  assert.ok(D.load(stateFile).checked.fake_b);
});

test('out of calls: people with no chat (no call needed) are still checked past someone whose chat must wait', async () => {
  const g = fakeGraph({ convs: [conv(1, 'fake_chat')], msgs: { c1: [msg(1, 'x', true)] } });
  const dir = tmp();
  const stateFile = path.join(dir, 'dm-check.json');
  await D.checkOnce({ graph: g, stateFile, candidates: [{ username: 'fake_chat', at: NOW }, { username: 'fake_nochat', at: NOW - 1 }], capturesDir: dir, clock: () => NOW, maxCalls: 1 });
  const st = D.load(stateFile);
  assert.deepStrictEqual(Object.keys(st.checked), ['fake_nochat']);
});
