'use strict';
// Post Engagers input (Phase 9): Coach's posts of the last 14 days and who commented on them, every 2 h from the API
// runner. Only usernames and times are kept: comment text is never asked for, replies are not followed, her own
// comments are dropped. Written to data/reader/recent-posts.json, which the Chrome reader (likers) and the Prospects
// builder read, so neither depends on the gated Posts tab.
const fs = require('node:fs');
const { renameSync } = require('../../../_shared/lib/rename.js');
const path = require('node:path');
const { MetaStop } = require('./graph');
const { dublinStamp } = require('./pace');

const DAYS = 14;
const OWN = 'coach_';
const norm = (u) => String(u || '').trim().toLowerCase().replace(/^@/, '');
const title = (caption, shortcode) => String(caption || '').split('\n')[0].trim().split(/\s+/).filter(Boolean).slice(0, 5).join(' ') || shortcode;

async function collectRecent({ graph, now = Date.now(), maxPosts = Infinity }) {
  const posts = [];
  try {
    const ig = await graph.igId();
    const recent = [];
    for await (const page of graph.pages(`/${ig}/media`, { fields: 'id,shortcode,timestamp,caption,like_count', limit: 25 }, { bucket: 'post', maxPages: 2, kind: 'media' })) {
      for (const m of page || []) {
        const at = Date.parse(m.timestamp);
        if (Number.isFinite(at) && now - at <= DAYS * 86400000) recent.push({ m, at });
      }
      if ((page || []).some((m) => now - Date.parse(m.timestamp) > DAYS * 86400000)) break;
    }
    recent.sort((a, b) => b.at - a.at);
    for (const { m, at } of recent.slice(0, maxPosts)) {
      const commenters = [];
      for await (const page of graph.pages(`/${m.id}/comments`, { fields: 'username,timestamp', limit: 50 }, { bucket: 'post', maxPages: 4, kind: 'comments' })) {
        for (const c of page || []) {
          const username = norm(c.username);
          if (!username || username === OWN) continue;
          commenters.push({ username, ts: Date.parse(c.timestamp) || null });
        }
      }
      posts.push({ post_id: String(m.id), shortcode: m.shortcode || '', posted_at: dublinStamp(at).slice(0, 16), title: title(m.caption, m.shortcode), likes: Number.isFinite(m.like_count) ? m.like_count : null, commenters });
    }
  } catch (e) {
    if (!(e instanceof MetaStop)) throw e;
    return { posts, stopped: e.reason };
  }
  return { posts, stopped: null };
}

function writeRecent(file, result, now = Date.now()) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ updated_at: now, posts: result.posts }));
  renameSync(tmp, file);
}

module.exports = { collectRecent, writeRecent, DAYS };
