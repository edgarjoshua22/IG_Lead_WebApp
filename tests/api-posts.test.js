const { test } = require('node:test');
const assert = require('node:assert');
const { collectPosts, buildPostsBatch } = require('../01_capture/instagram/api/posts');
const { MetaRefused } = require('../01_capture/instagram/api/graph');

// Invented ids and captions. Dublin is GMT in December.
const NOW = Date.UTC(2026, 11, 4, 6, 5);
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString().replace('Z', '+0000');
const media = [
  { id: '101', shortcode: 'DxA', permalink: 'https://www.instagram.com/p/DxA/', timestamp: iso(NOW - 1 * DAY), media_type: 'VIDEO', media_product_type: 'REELS', caption: 'x'.repeat(250), like_count: 81, comments_count: 2 },
  { id: '102', shortcode: 'DxB', permalink: 'https://www.instagram.com/p/DxB/', timestamp: iso(NOW - 5 * DAY), media_type: 'IMAGE', caption: 'b', like_count: 10, comments_count: 0 },
  { id: '103', shortcode: 'DxC', permalink: 'https://www.instagram.com/p/DxC/', timestamp: iso(NOW - 20 * DAY), media_type: 'IMAGE', caption: 'c', like_count: 5, comments_count: 1 },
  { id: '104', shortcode: 'DxD', permalink: 'https://www.instagram.com/p/DxD/', timestamp: iso(NOW - 70 * DAY), media_type: 'IMAGE', caption: 'd', like_count: 1, comments_count: 0 },
];
function fakeGraph({ refuse = {} } = {}) {
  const calls = [];
  return {
    calls,
    igId: async () => '178',
    async *pages(p, params, opts) { calls.push(['pages', p, params, opts]); yield media.slice(0, 2); yield media.slice(2); },
    async get(p, params, opts) {
      calls.push(['get', p, params, opts]);
      if (p === '/178') return { followers_count: 4321 };
      const id = p.split('/')[1];
      const metrics = params.metric.split(',');
      const bad = metrics.find((m) => (refuse[id] || []).includes(m));
      if (bad) { if (!opts.refusable) throw new Error('should be refusable'); throw new MetaRefused(`metric ${bad}`); }
      const vals = { reach: 300, views: 400, saved: 5, shares: 2, total_interactions: 90, follows: 1 };
      return { data: metrics.map((m) => ({ name: m, values: [{ value: vals[m] }] })) };
    },
  };
}

test('recent posts only, unless the last full run is 3+ days old; 60 days back at most', async () => {
  const g = fakeGraph();
  const a = await collectPosts({ graph: g, now: NOW, lastFull: '2026-12-03' });
  assert.deepStrictEqual(a.rows.map((r) => r.post_id), ['101', '102']);
  assert.strictEqual(a.full, false);
  const b = await collectPosts({ graph: fakeGraph(), now: NOW, lastFull: '2026-12-01' });
  assert.deepStrictEqual(b.rows.map((r) => r.post_id), ['101', '102', '103']);
  assert.strictEqual(b.full, true);
  const c = await collectPosts({ graph: fakeGraph(), now: NOW, lastFull: '' });
  assert.strictEqual(c.full, true);
});

test('row shape: saved -> saves, Dublin stamps, caption cut to 200, insights paced as post calls', async () => {
  const g = fakeGraph();
  const { rows, followers } = await collectPosts({ graph: g, now: NOW, lastFull: '2026-12-03' });
  assert.deepStrictEqual(rows[0], { post_id: '101', shortcode: 'DxA', permalink: 'https://www.instagram.com/p/DxA/', posted_at: '2026-12-03 06:05', media_type: 'VIDEO',
    caption: 'x'.repeat(200), reach: 300, views: 400, likes: 81, comments: 2, saves: 5, shares: 2, follows: 1, metrics_updated_at: '2026-12-04 06:05', thumb: '', video: '' });
  assert.strictEqual(followers, 4321);
  for (const c of g.calls.filter((x) => x[0] === 'get' && x[1].endsWith('/insights'))) assert.strictEqual(c[3].bucket, 'post');
  assert.strictEqual(g.calls.find((x) => x[0] === 'pages')[3].bucket, 'post');
});

test('a metric Meta refuses is dropped for that post, retried once, recorded in skipped', async () => {
  const g = fakeGraph({ refuse: { 101: ['saved'] } });
  const { rows, skipped } = await collectPosts({ graph: g, now: NOW, lastFull: '2026-12-03' });
  assert.strictEqual(rows[0].saves, null);
  assert.strictEqual(rows[0].reach, 300);
  assert.deepStrictEqual(skipped, [{ post_id: '101', metric: 'saved' }]);
});

test('buildPostsBatch: a posts op that the schema accepts', () => {
  const { validateBatch } = require('../03_sheet/sheets/batch-schema');
  const rows = [{ post_id: '101', shortcode: 'DxA', permalink: 'p', posted_at: '2026-12-03 06:05', media_type: 'VIDEO', caption: 'c', reach: 1, views: 2, likes: 3, comments: 4, saves: null, shares: 0, follows: 0, metrics_updated_at: '2026-12-04 06:05' }];
  const b = buildPostsBatch(rows, NOW);
  assert.match(b.batch_id, /^batch-20261204-060500-posts$/);
  assert.deepStrictEqual(validateBatch(b), []);
});

test('post pictures: asked for with the same call; a video uses its still, a photo its image, none is blank', async () => {
  const g = fakeGraph();
  media[0].thumbnail_url = 'https://scontent.cdninstagram.com/v/still.jpg'; media[0].media_url = 'https://scontent.cdninstagram.com/v/video.mp4';
  media[1].media_url = 'https://scontent.cdninstagram.com/v/photo.jpg';
  try {
    const { rows } = await collectPosts({ graph: g, now: NOW, lastFull: '2026-12-01' });
    const fields = g.calls.find((x) => x[0] === 'pages')[2].fields.split(',');
    assert.ok(fields.includes('media_url') && fields.includes('thumbnail_url'));
    assert.deepStrictEqual(rows.map((r) => r.thumb), ['https://scontent.cdninstagram.com/v/still.jpg', 'https://scontent.cdninstagram.com/v/photo.jpg', '']);
    // Edgar 2026-12-10: a video's own file (played in the dashboard); Meta leaves it out for reels it will not share.
    assert.deepStrictEqual(rows.map((r) => r.video), ['https://scontent.cdninstagram.com/v/video.mp4', '', '']);
    const { validateBatch } = require('../03_sheet/sheets/batch-schema');
    assert.deepStrictEqual(validateBatch(buildPostsBatch(rows, NOW)), []);
  } finally { delete media[0].thumbnail_url; delete media[0].media_url; delete media[1].media_url; }
});

test('newPostSeen (Edgar 2026-12-10): a recent post missing from the last posts run, or no record yet', () => {
  const { newPostSeen } = require('../01_capture/instagram/api/posts.js');
  assert.strictEqual(newPostSeen({ postIds: ['1', '2'] }, [{ post_id: '2' }, { post_id: '1' }]), false);
  assert.strictEqual(newPostSeen({ postIds: ['1', '2'] }, [{ post_id: '3' }, { post_id: '2' }]), true);
  assert.strictEqual(newPostSeen({}, [{ post_id: '1' }]), true, 'no record yet');
  assert.strictEqual(newPostSeen({}, []), false);
});
