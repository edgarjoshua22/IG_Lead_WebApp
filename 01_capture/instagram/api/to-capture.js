'use strict';
// Meta API conversation + messages -> the reader's capture shape ({username, title, user_count, msgs newest first}),
// so ingest treats API and Chrome captures alike. Pure. No thread_fbid: API conversation ids are not the web thread
// ids behind the dashboard's Instagram links, so ingest leaves a ticket's link alone for these captures.
// Non-text messages carry the same type names and placeholder text the Chrome captures use (capture-to-payload TYPES).
const TEXT = { STORY_REPLY: '[story_reply]', STORY_MENTION: '[story_mention]', MESSAGE_INLINE_SHARE: '[link]', IMAGES: '[photo/video]', VIDEOS: '[photo/video]', AUDIOS: '[voice message]', other: '[attachment]' };

function typeOf(m) {
  if (m.story && m.story.mention) return 'STORY_MENTION';
  if (m.story) return 'STORY_REPLY';
  if (m.message) return 'text';
  if (m.shares && m.shares.data && m.shares.data.length) return 'MESSAGE_INLINE_SHARE';
  const a = m.attachments && m.attachments.data && m.attachments.data[0];
  if (a && a.audio_data) return 'AUDIOS';
  if (a && a.video_data) return 'VIDEOS';
  if (a && a.image_data) return 'IMAGES';
  return 'other';
}

function toCapture({ igId, conversation, messages }) {
  const parts = (conversation && conversation.participants && conversation.participants.data) || [];
  const others = parts.filter((p) => p && String(p.id) !== String(igId));
  const other = others[0];
  if (!other || !other.username) return null;
  const msgs = [];
  for (const m of messages || []) {
    const ts = Date.parse(m && m.created_time);
    if (!Number.isFinite(ts)) continue;
    const type = typeOf(m);
    const text = m.message ? String(m.message) : TEXT[type];
    msgs.push({ ts, out: String(m.from && m.from.id) === String(igId), type, text });
  }
  msgs.sort((a, b) => b.ts - a.ts);
  return {
    username: String(other.username).toLowerCase(), title: other.name || other.username, user_count: others.length,
    msgs, source: 'api', conv_id: conversation.id,
  };
}

module.exports = { toCapture };
