'use strict';
// Phase 8 post numbers. collectPosts reads the account's posts of the last 60 days and each one's insights, paced as
// 'post' calls; posts older than 14 days are refreshed only on a full run (last full run 3+ days ago). runPosts (the
// service's daily 06:00 job, or the CLI) writes a posts batch and lands it through the gate (kind 'posts'), and logs
// the follower count. CLI: node 01_capture/instagram/api/posts.js [--sheet test|live] [--apply]
const fs = require('node:fs');
const path = require('node:path');
const { MetaRefused, MetaStop } = require('./graph');
const { dublinStamp } = require('./pace');

const DAY = 86400000;
const BACK_DAYS = 60;
const RECENT_DAYS = 14;
const FULL_EVERY_DAYS = 3;
const METRICS = ['reach', 'views', 'saved', 'shares', 'total_interactions', 'follows'];
// media_url / thumbnail_url: the post picture for the dashboard (2026-12-10); Meta leaves media_url out for some media.
const MEDIA_FIELDS = 'id,shortcode,permalink,timestamp,media_type,caption,like_count,comments_count,media_url,thumbnail_url';
const minute = (ms) => dublinStamp(ms).slice(0, 16);
const num = (v) => (Number.isInteger(v) && v >= 0 ? v : null);

async function insights(graph, id, skipped) {
  let metrics = METRICS.slice();
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const body = await graph.get(`/${id}/insights`, { metric: metrics.join(',') }, { bucket: 'post', gap: 'open', kind: 'insights', refusable: true });
      const out = {};
      for (const m of (body && body.data) || []) out[m.name] = num(m.values && m.values[0] && m.values[0].value);
      return out;
    } catch (e) {
      if (!(e instanceof MetaRefused) || attempt === 1) {
        if (e instanceof MetaRefused) return {}; // refused twice: the post keeps blank numbers
        throw e;
      }
      const bad = METRICS.find((m) => new RegExp(`\\b${m}\\b`).test(e.message));
      if (!bad) return {}; // Meta did not say which metric: leave this post blank rather than guess
      skipped.push({ post_id: id, metric: bad });
      metrics = metrics.filter((m) => m !== bad);
    }
  }
  return {};
}

// -> {rows, skipped, followers, full}
async function collectPosts({ graph, now, lastFull }) {
  const ig = await graph.igId();
  const today = dublinStamp(now).slice(0, 10);
  const full = !lastFull || (Date.parse(today) - Date.parse(lastFull)) / DAY >= FULL_EVERY_DAYS;
  const oldest = now - (full ? BACK_DAYS : RECENT_DAYS) * DAY;
  const list = [];
  for await (const page of graph.pages(`/${ig}/media`, { fields: MEDIA_FIELDS, limit: 25 }, { bucket: 'post', maxPages: 8, kind: 'media' })) {
    let older = false;
    for (const m of page) { const t = Date.parse(m.timestamp); if (t >= oldest) list.push(m); else older = true; }
    if (older) break;
  }
  const rows = []; const skipped = [];
  for (const m of list) {
    const i = await insights(graph, String(m.id), skipped);
    rows.push({
      post_id: String(m.id), shortcode: m.shortcode || '', permalink: m.permalink || '', posted_at: minute(Date.parse(m.timestamp)),
      media_type: m.media_type || '', caption: String(m.caption || '').slice(0, 200),
      reach: i.reach ?? null, views: i.views ?? null, likes: num(m.like_count), comments: num(m.comments_count),
      saves: i.saved ?? null, shares: i.shares ?? null, follows: i.follows ?? null, metrics_updated_at: minute(now),
      // A video's still, else the photo (a video's media_url is the video itself). The link expires: renewed whenever this post is read (14 days daily, 60 every 3rd day).
      thumb: String(m.thumbnail_url || (m.media_type !== 'VIDEO' && m.media_url) || ''),
      // The video file itself, played in the dashboard (Edgar 2026-12-10); Meta leaves it out for reels it will not share.
      video: String((m.media_type === 'VIDEO' && m.media_url) || ''),
    });
  }
  const me = await graph.get(`/${ig}`, { fields: 'followers_count' }, { bucket: 'post', gap: 'open', kind: 'node' });
  return { rows, skipped, followers: num(me && me.followers_count), full };
}

function buildPostsBatch(rows, now) {
  const st = dublinStamp(now).replace(/[-: ]/g, '');
  return { batch_id: `batch-${st.slice(0, 8)}-${st.slice(8)}-posts`, ops: [{ op: 'posts', rows }] };
}

// The daily job. -> {stopped|null, rows, landed}
async function runPosts({ graph, which, log, now = Date.now(), batchesDir, land = require('../../../04_whatsapp/whatsapp/gate.js').land, apply = true }) {
  const dir = batchesDir || require('../../../_shared/lib/paths.js').ARCHIVE_BATCHES;
  let r;
  try { r = await collectPosts({ graph, now, lastFull: graph.state().lastFullPosts || '' }); } catch (e) {
    if (e instanceof MetaStop) return { stopped: e.reason, rows: 0, landed: false };
    throw e;
  }
  if (r.followers != null) await log('ok', `followers=${r.followers}`);
  if (r.skipped.length) await log('ok', `posts: metrics not offered for ${r.skipped.map((x) => `${x.post_id}:${x.metric}`).join(', ')}`.slice(0, 200));
  if (!r.rows.length) return { stopped: null, rows: 0, landed: false };
  const batch = buildPostsBatch(r.rows, now);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${batch.batch_id}.json`);
  fs.writeFileSync(file, JSON.stringify(batch, null, 1));
  const res = land(file, { sheet: which, kind: 'posts', apply });
  // postIds: which posts are on the Posts tab, so the 10-minute posts listing can spot a new one (newPostSeen).
  if (res.applied) graph.update((s) => ({ ...s, postIds: r.rows.map((x) => x.post_id), ...(r.full ? { lastFullPosts: dublinStamp(now).slice(0, 10) } : {}) }));
  if (!res.applied && (res.reasons || []).length) await log('warn', `posts batch not applied: ${res.reasons.join('; ')}`.slice(0, 200));
  return { stopped: null, rows: r.rows.length, landed: !!res.applied };
}

// Edgar 2026-12-10: a post she made after the 06:00 run should not wait a day. True when the recent listing (every
// 10 min, engage-posts.js) has a post the last applied posts run did not write, or there is no record yet.
function newPostSeen(state, recent) {
  const known = new Set((state && state.postIds) || []);
  return (recent || []).some((p) => !known.has(String(p.post_id)));
}

async function main(argv) {
  const paths = require('../../../_shared/lib/paths.js');
  const i = argv.indexOf('--sheet');
  const which = i >= 0 ? argv[i + 1] : 'test';
  const { createGraph } = require('./graph');
  const graph = createGraph({ tokenFile: paths.META_TOKEN, stateFile: paths.API_STATE, usageFile: paths.API_USAGE, log: async (st, d) => console.log(`meta ${st}: ${d}`) });
  const r = await runPosts({ graph, which, log: async (st, d) => console.log(`${st}: ${d}`), apply: argv.includes('--apply') });
  console.log(r.stopped ? `stopped: ${r.stopped}` : `posts: ${r.rows} rows, ${r.landed ? 'applied' : 'not applied'}`);
}

if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(require('./graph').scrub(e.message)); process.exit(1); });
module.exports = { collectPosts, buildPostsBatch, runPosts, METRICS, newPostSeen };
