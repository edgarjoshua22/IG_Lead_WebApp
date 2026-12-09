const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { collectRecent, writeRecent } = require('../01_capture/instagram/api/engage-posts');
const { MetaStop } = require('../01_capture/instagram/api/graph');

// Invented ids, shortcodes, usernames and captions. Dublin is GMT in December.
const NOW = Date.UTC(2026, 11, 10, 12);
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString().replace('Z', '+0000');
const media = [
  { id: '201', shortcode: 'DxNew1', timestamp: iso(NOW - 1 * DAY), caption: 'Five protein swaps that changed everything\nmore' },
  { id: '202', shortcode: 'DxOld13', timestamp: iso(NOW - 13 * DAY), caption: '' },
  { id: '203', shortcode: 'DxTooOld', timestamp: iso(NOW - 15 * DAY), caption: 'old' },
];
const comments = {
  201: [{ id: 'c1', username: 'fake_commenter_1', timestamp: iso(NOW - 2 * 3600000) }, { id: 'c2', username: 'coach_', timestamp: iso(NOW - 3600000) }],
  202: [{ id: 'c3', username: 'Fake_Commenter_2', timestamp: iso(NOW - 12 * DAY) }],
};
function fakeGraph({ stopAt } = {}) {
  const calls = [];
  return {
    calls,
    igId: async () => '178',
    async *pages(p, params, opts) {
      calls.push([p, params, opts]);
      if (stopAt != null && calls.length >= stopAt) throw new MetaStop('ceiling');
      if (p === '/178/media') { yield media; return; }
      yield comments[p.split('/')[1]] || [];
    },
  };
}

test('collectRecent keeps posts of the last 14 days, newest first, one comments call per post', async () => {
  const g = fakeGraph();
  const r = await collectRecent({ graph: g, now: NOW });
  assert.deepStrictEqual(r.posts.map((p) => p.shortcode), ['DxNew1', 'DxOld13']);
  assert.strictEqual(r.posts[0].title, 'Five protein swaps that changed');
  assert.strictEqual(r.posts[1].title, 'DxOld13', 'blank caption -> shortcode');
  assert.strictEqual(r.posts[0].posted_at, '2026-12-09 12:00');
  const cc = g.calls.filter((c) => /\/comments$/.test(c[0]));
  assert.deepStrictEqual(cc.map((c) => c[0]), ['/201/comments', '/202/comments']);
  for (const c of g.calls) assert.strictEqual(c[2].bucket, 'post');
  assert.strictEqual(cc[0][1].fields, 'username,timestamp');
});

test('collectRecent drops Coach\'s own comments and never asks for text', async () => {
  const g = fakeGraph();
  const r = await collectRecent({ graph: g, now: NOW });
  assert.deepStrictEqual(r.posts[0].commenters, [{ username: 'fake_commenter_1', ts: NOW - 2 * 3600000 }]);
  assert.deepStrictEqual(r.posts[1].commenters.map((c) => c.username), ['fake_commenter_2']);
  assert.ok(g.calls.every((c) => !/text/.test(String((c[1] || {}).fields || ''))));
});

test('maxPosts limits the comments calls', async () => {
  const g = fakeGraph();
  const r = await collectRecent({ graph: g, now: NOW, maxPosts: 1 });
  assert.deepStrictEqual(r.posts.map((p) => p.shortcode), ['DxNew1']);
  assert.strictEqual(g.calls.filter((c) => /\/comments$/.test(c[0])).length, 1);
});

test('a MetaStop mid-way returns what was read with stopped set', async () => {
  const r = await collectRecent({ graph: fakeGraph({ stopAt: 3 }), now: NOW });
  assert.strictEqual(r.stopped, 'ceiling');
  assert.deepStrictEqual(r.posts.map((p) => p.shortcode), ['DxNew1']);
});

test('writeRecent writes posts and updated_at; no comment text in the file', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'recent-')), 'sub', 'recent-posts.json');
  const r = await collectRecent({ graph: fakeGraph(), now: NOW });
  writeRecent(file, r, NOW);
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(j.updated_at, NOW);
  assert.strictEqual(j.posts.length, 2);
  assert.ok(!/"text"/.test(fs.readFileSync(file, 'utf8')));
});
