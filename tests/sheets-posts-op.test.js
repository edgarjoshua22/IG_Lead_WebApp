const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('../03_sheet/sheets/apply');
const { validateBatch } = require('../03_sheet/sheets/batch-schema');
const S = require('../03_sheet/sheets/schema');
const { createFakeSheet } = require('./helpers/fake-sheet');

// Invented post ids and captions only.
const C = (c) => S.NEW_TABS.Posts.indexOf(c);
function postRow(o) { const r = S.NEW_TABS.Posts.map(() => ''); for (const [k, v] of Object.entries(o)) r[C(k)] = v; return r; }
function mk(posts = []) {
  return createFakeSheet({
    Tickets: [S.TICKET_COLUMNS.slice()],
    Config: [['SETTING', 'VALUE', 'NOTES'], ['recompute_requested', false, 'x']],
    SystemLog: [S.NEW_TABS.SystemLog],
    Posts: [S.NEW_TABS.Posts, ...posts.map(postRow)],
  });
}
async function go(fake, batch, extra = []) {
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'posts-')), 'b.json');
  fs.writeFileSync(p, JSON.stringify(batch));
  const out = []; const err = [];
  const code = await run([p, ...extra], { client: fake.client, out: (s) => out.push(s), err: (s) => err.push(s), now: () => new Date('2026-12-04T06:00:00Z') });
  return { code, out, err };
}
const row = (o = {}) => ({ post_id: '1790000000000001', shortcode: 'DxFake001', permalink: 'https://www.instagram.com/p/DxFake001/', posted_at: '2026-12-01 19:12',
  media_type: 'VIDEO', caption: 'A caption', reach: 3304, views: 4400, likes: 81, comments: 2, saves: 5, shares: 0, follows: 1, metrics_updated_at: '2026-12-04 06:00', ...o });
const op = (rows = [row()]) => ({ op: 'posts', rows });
const errs = (rows) => validateBatch({ batch_id: 'x', ops: [op(rows)] }).join('\n');

test('posts op: a valid op passes', () => { assert.strictEqual(errs(), ''); });

test('posts op: never carries topic_tag, hook_type or template_id; numbers are non-negative', () => {
  assert.match(errs([row({ template_id: 'K1' })]), /template_id/);
  assert.match(errs([row({ topic_tag: 'x' })]), /topic_tag/);
  assert.match(errs([row({ reach: -1 })]), /reach/);
  assert.match(errs([row({ post_id: '' })]), /post_id/);
  assert.strictEqual(errs([row({ saves: null, shares: null })]), '', 'a metric Meta refused is blank');
  assert.match(errs([row(), row()]), /twice/);
});

test('posts op: updates an existing post and keeps its topic_tag and template_id; appends a new one; one write', async () => {
  const f = mk([{ post_id: '1790000000000001', shortcode: 'DxFake001', topic_tag: 'protein', template_id: 'K3', reach: 10 }]);
  const before = f.calls.length;
  const { code, err } = await go(f, { batch_id: 'batch-20261204-060000-posts', ops: [op([row(), row({ post_id: '1790000000000002', shortcode: 'DxFake002', reach: 50 })])] }, ['--apply']);
  assert.strictEqual(code, 0, err.join('\n'));
  const rows = f.rows('Posts').slice(1);
  assert.strictEqual(rows.length, 2);
  const a = rows.find((r) => String(r[C('post_id')]) === '1790000000000001');
  assert.strictEqual(a[C('reach')], 3304);
  assert.strictEqual(a[C('topic_tag')], 'protein');
  assert.strictEqual(a[C('template_id')], 'K3');
  const b = rows.find((r) => String(r[C('post_id')]) === '1790000000000002');
  assert.strictEqual(b[C('reach')], 50);
  const postWrites = f.calls.slice(before).filter((c) => c.op === 'batchUpdate' && JSON.stringify(c.requests).includes('DxFake002'));
  assert.strictEqual(postWrites.length, 1);
});

test('posts op: dry-run prints one line and writes nothing', async () => {
  const f = mk();
  const { code, out } = await go(f, { batch_id: 'batch-20261204-060000-posts', ops: [op()] });
  assert.strictEqual(code, 0);
  assert.ok(out.join('\n').includes('POSTS 1 rows'));
  assert.strictEqual(f.rows('Posts').length, 1);
});
