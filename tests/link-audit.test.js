const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('../_tools/cli/link-audit');
const { validateBatch } = require('../03_sheet/sheets/batch-schema');
const S = require('../03_sheet/sheets/schema');
const { createFakeSheet } = require('./helpers/fake-sheet');

const url = (id) => `https://www.instagram.com/direct/t/${id}/`;
const NOW = new Date('2026-11-28T10:05:09Z'); // Dublin 10:05:09 (GMT)
const SECRET = 'SECRET-MESSAGE-TEXT';
// ids = [thread_key, thread_fbid, id (== fbid), thread_id]
const cap = (username, fbid) => ({ at: 1, folder: 'inbox', ids: ['9' + fbid, fbid, fbid, '8' + fbid], msgs: [{ ts: 1, out: false, text: SECRET }], title: 'T', username });

function mkRoot({ convos = [], captures = [], metas = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'link-audit-'));
  fs.mkdirSync(path.join(root, 'data', 'convos', '2026-11'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'convos', '2026-11', 'ig_cap_1.json'), JSON.stringify({ cap: convos }));
  fs.writeFileSync(path.join(root, 'data', 'convos', '2026-11', 'ig_cap_2.json'), JSON.stringify([]));
  if (captures.length) {
    fs.mkdirSync(path.join(root, 'data', 'captures', '2026-11-27', 'done'), { recursive: true });
    captures.forEach((c, i) => fs.writeFileSync(path.join(root, 'data', 'captures', '2026-11-27', 'done', `${i}-x.json`), JSON.stringify(c)));
  }
  for (const [h, tu] of Object.entries(metas)) {
    fs.mkdirSync(path.join(root, 'data', 'transcripts', h), { recursive: true });
    fs.writeFileSync(path.join(root, 'data', 'transcripts', h, 'meta.json'), JSON.stringify({ handle: h, thread_url: tu }));
  }
  return root;
}
function row(fields) {
  const r = new Array(45).fill('');
  for (const [k, v] of Object.entries(fields)) r[S.COL[k] - 1] = v;
  return r;
}
const sheetOf = (rows) => createFakeSheet({ Tickets: [S.TICKET_COLUMNS.slice(), ...rows] });
const go = async (argv, opts) => {
  const o = [];
  const e = [];
  const code = await run(argv, { now: () => NOW, out: (s) => o.push(String(s)), err: (s) => e.push(String(s)), ...opts });
  return { code, out: o.join('\n'), err: e.join('\n') };
};
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const batchFiles = (root) => { try { return fs.readdirSync(path.join(root, '_archive', 'batches')); } catch (e) { return []; } };
const reportOf = (root) => fs.readFileSync(path.join(root, '05_reports', 'output', 'Link Audit', '2026-11-28.md'), 'utf8');

// alice: proven (stored). bob: stored alice's id (wrong, no own proof). carol: stored, no evidence.
// dave: no stored link, convo capture proves one. gina: no stored link, new-shape capture proves one.
// erin: stored the thread_key (ids[0]); that is not a URL id, so unproven. zed: capture but no ticket.
function fixture() {
  const root = mkRoot({
    convos: [
      cap('Alice', '1000000000000001'), cap('alice', '1000000000000001'),
      cap('dave', '1000000000000004'), cap('erin', '1000000000000005'), cap('zed', '1000000000000009'),
      { dnc: false, folder: 'x', h: 'summary', stage: '3-Replied', tail: SECRET, title: 'T' },
      { at: 1, folder: 'inbox', ids: ['1', '2'], msgs: [], title: 'T', username: 'frank' },
    ],
    captures: [{ username: 'gina', thread_fbid: '1000000000000007', msgs: [{ ts: 1, out: true, text: SECRET }] }],
    metas: { alice: url('1000000000000001'), bob: url('1000000000000001'), carol: url('1000000000000003'), erin: url('91000000000000005') },
  });
  const rows = [
    row({ handle: 'alice', thread_url: url('1000000000000001') }),
    row({ handle: 'bob', thread_url: url('1000000000000001') }),
    row({ handle: 'carol', thread_url: url('1000000000000003') }),
    row({ handle: 'dave' }),
    row({ handle: 'erin', thread_url: url('91000000000000005') }),
    row({ handle: 'gina' }),
  ];
  return { root, rows };
}

test('proven pair -> update; id under two handles: proven one keeps it, the other is cleared and listed', async () => {
  const { root, rows } = fixture();
  const r = await go(['--sheet', 'test'], { root, client: sheetOf(rows).client });
  assert.strictEqual(r.code, 0, r.err);
  const [bf] = batchFiles(root);
  assert.match(bf, /^batch-20261128-100509-link-audit\.json$/);
  const batch = readJson(path.join(root, '_archive', 'batches', bf));
  assert.deepStrictEqual(validateBatch(batch), []);
  assert.strictEqual(batch.batch_id, bf.replace(/\.json$/, ''));
  const by = Object.fromEntries(batch.ops.map((o) => [o.handle, o]));
  assert.strictEqual(by.alice.op, 'update');
  assert.deepStrictEqual(by.alice.fields, { link_verified_at: '2026-11-28 10:05' });
  assert.deepStrictEqual(by.alice.expect, { thread_url: url('1000000000000001') });
  assert.deepStrictEqual(by.bob.fields, { thread_url: null, link_verified_at: null });
  assert.deepStrictEqual(by.bob.expect, { thread_url: url('1000000000000001') });
  assert.deepStrictEqual(by.dave.fields, { thread_url: url('1000000000000004'), link_verified_at: '2026-11-28 10:05' });
  assert.deepStrictEqual(by.dave.expect, { thread_url: '' });
  assert.deepStrictEqual(by.gina.fields, { thread_url: url('1000000000000007'), link_verified_at: '2026-11-28 10:05' });
  assert.ok(!by.carol && !by.zed && !by.frank, 'no ops for unproven, no-ticket or unusable');
  assert.ok(!by.erin, 'thread_key (ids[0]) is not a URL id, so erin is unproven, not wrong');
  assert.match(reportOf(root), /bob/);
});

test('a link with no evidence becomes a verify queue item, and nothing else is queued', async () => {
  const { root, rows } = fixture();
  await go(['--sheet', 'test'], { root, client: sheetOf(rows).client });
  const st = readJson(path.join(root, 'data', 'reader', 'state.json'));
  const v = st.verify.map((x) => `${x.handle}:${x.threadId}`).sort();
  assert.deepStrictEqual(v, ['carol:1000000000000003', 'erin:91000000000000005']);
  await go(['--sheet', 'test'], { root, client: sheetOf(rows).client }); // a rerun does not duplicate
  assert.strictEqual(readJson(path.join(root, 'data', 'reader', 'state.json')).verify.length, 2);
});

test('an id seen for two usernames is contested: nothing proven, listed in the report', async () => {
  const root = mkRoot({ convos: [cap('p', '1000000000000011'), cap('q', '1000000000000011')], metas: { p: url('1000000000000011') } });
  const r = await go([], { root });
  assert.strictEqual(r.code, 0, r.err);
  assert.match(reportOf(root), /contested ids: 1/i);
  assert.deepStrictEqual(readJson(path.join(root, 'data', 'reader', 'state.json')).verify, [{ threadId: '1000000000000011', handle: 'p' }]);
});

test('report holds counts, never message text, and counts unusable entries', async () => {
  const { root, rows } = fixture();
  const r = await go(['--sheet', 'test'], { root, client: sheetOf(rows).client });
  const rep = reportOf(root);
  for (const s of [rep, r.out, r.err]) assert.ok(!s.includes(SECRET));
  assert.match(rep, /proven-ok: 1/);
  assert.match(rep, /proven-new: 2/);
  assert.match(rep, /wrong: 1/);
  assert.match(rep, /unproven: 2/);
  assert.match(rep, /no-ticket: 1/);
  assert.match(rep, /unusable capture entries: 1/i);
  assert.match(rep, /Sheet read: yes/);
  assert.match(rep, /update ops: 4/i);
});

test('without --sheet the Sheet is never read, no batch is written, verify queue and report still are', async () => {
  const { root } = fixture();
  const client = new Proxy({}, { get() { throw new Error('Sheet must not be read'); } });
  const r = await go([], { root, client });
  assert.strictEqual(r.code, 0, r.err);
  assert.deepStrictEqual(batchFiles(root), []);
  assert.match(reportOf(root), /Sheet read: no/);
  const st = readJson(path.join(root, 'data', 'reader', 'state.json'));
  assert.deepStrictEqual(st.verify.map((x) => x.handle).sort(), ['carol', 'erin']);
});

test('bad arguments exit 2 and write nothing', async () => {
  const root = mkRoot();
  for (const argv of [['--sheet'], ['--sheet', 'prod'], ['--bogus'], ['extra']]) {
    const r = await go(argv, { root });
    assert.strictEqual(r.code, 2, argv.join(' '));
  }
  assert.ok(!fs.existsSync(path.join(root, '05_reports', 'output')));
});

test('the Sheet is only read, never written', async () => {
  const { root, rows } = fixture();
  const sheet = sheetOf(rows);
  await go(['--sheet', 'test'], { root, client: sheet.client });
  assert.ok(sheet.calls.length > 0);
  assert.deepStrictEqual(sheet.calls.filter((c) => !['get', 'batchGet', 'meta'].includes(c.op)), []);
});

test('a wrong link only in meta (ticket blank) writes no clear; ticket-held wrong link with own proof is a set', async () => {
  const root = mkRoot({
    convos: [cap('alice', '1000000000000001'), cap('hal', '1000000000000021'), cap('ivy', '1000000000000022'), cap('kim', '1000000000000023')],
    metas: { bob: url('1000000000000001'), hal: url('1000000000000001'), kim: url('1000000000000023') },
  });
  const rows = [row({ handle: 'alice', thread_url: url('1000000000000001') }), row({ handle: 'bob' }), row({ handle: 'hal', thread_url: url('1000000000000001') }), row({ handle: 'kim' })];
  await go(['--sheet', 'test'], { root, client: sheetOf(rows).client });
  const batch = readJson(path.join(root, '_archive', 'batches', batchFiles(root)[0]));
  const by = Object.fromEntries(batch.ops.map((o) => [o.handle, o]));
  assert.ok(!by.bob, 'blank ticket, meta-only wrong link: no op');
  assert.deepStrictEqual(by.hal.fields, { thread_url: url('1000000000000021'), link_verified_at: '2026-11-28 10:05' });
  assert.deepStrictEqual(by.kim.fields, { thread_url: url('1000000000000023'), link_verified_at: '2026-11-28 10:05' }, 'meta link proven, ticket blank: thread_url set');
  assert.match(reportOf(root), /clear link: 0/);
});

test('clearing a link also clears link_verified_at; other state.json fields survive', async () => {
  const { root, rows } = fixture();
  fs.mkdirSync(path.join(root, 'data', 'reader'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'reader', 'state.json'), JSON.stringify({ used: 7, tripped: true, history: [{ date: 'x', trips: 1 }], verify: [{ threadId: '1', handle: 'old' }] }));
  await go(['--sheet', 'test'], { root, client: sheetOf(rows).client });
  const batch = readJson(path.join(root, '_archive', 'batches', batchFiles(root)[0]));
  assert.deepStrictEqual(batch.ops.find((o) => o.handle === 'bob').fields, { thread_url: null, link_verified_at: null });
  assert.deepStrictEqual(validateBatch(batch), []);
  const st = readJson(path.join(root, 'data', 'reader', 'state.json'));
  assert.strictEqual(st.used, 7);
  assert.strictEqual(st.tripped, true);
  assert.deepStrictEqual(st.history, [{ date: 'x', trips: 1 }]);
  assert.strictEqual(st.verify.length, 3);
  assert.match(reportOf(root), /verify queue items added: 2/i);
});
