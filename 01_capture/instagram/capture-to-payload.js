'use strict';
// Pure payload building for one thread capture (no I/O, no clock unless nowMs is omitted).
// Shared by build-cap-payloads.js (the Claude-run CLI) and reader/ingest.js (the unattended reader).
// Accepts both capture shapes: the archived ig_cap entry ({username, title, ids:[..], msgs}) and the
// reader's capture file ({username, title, thread_fbid, msgs, ...}). msgs are {ts UTC ms, out, type, text}.

// Dublin local time with the offset that applies on that date (IST +01:00 / GMT +00:00).
function dub(ms) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(ms)).reduce((a, x) => (a[x.type] = x.value, a), {});
  const local = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  const offMin = Math.round((local - Math.floor(ms / 1000) * 1000) / 60000);
  const a = Math.abs(offMin);
  const off = (offMin < 0 ? '-' : '+') + String(Math.floor(a / 60)).padStart(2, '0') + ':' + String(a % 60).padStart(2, '0');
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${off}`;
}

const label = (text) => /bank holiday guide/i.test(text) ? 'Bank holiday guide post'
  : /thanks for liking my Galaxy Minstrels protein balls/i.test(text) ? 'Galaxy Minstrels protein balls post'
  : /thanks for liking my Oreo protein balls/i.test(text) ? 'Oreo protein balls post'
  : /thanks for liking my protein balls/i.test(text) ? 'Protein balls post (22 Nov)'
  : /thanks for liking my Dubai Chocolate protein balls/i.test(text) ? 'Dubai Chocolate protein balls post' : /liking my post about my struggles with weight/i.test(text) ? 'Why I became a coach post'
  : /thank(s| you)( so much)? for (the )?follow|and if you ever have any questions on food/i.test(text) ? 'New follower thank-yous'
  : /^wait ?list|commented wait ?list|wait ?list' comments|your .wait ?list/i.test(text) ? 'Wait list' : /macro guide/i.test(text) ? 'Macro guide'
  : /reel about sauces and hidden calories/i.test(text) ? 'Hidden calories in sauces reel' : /liking my client Chelle/i.test(text) ? "Chelle's progress post" : /supporting my client Chelle/i.test(text) ? "Chelle's Tryka post" : '';
// A thread's old label only carries over if its last labelled message is recent. Otherwise a
// months-old thread hands its label to a fresh conversation (Kate Bullman got the Aug wave label, 10-25).
const INHERIT_MS = 30 * 864e5;
const CAP = 20; // IGDThreadDetailQuery returns at most 20 messages
const TYPES = { REACTION_LOG_XMAT: '[liked a message]', MONTAGE_SHARE_XMA: '[reel_share]', RAVEN_IMAGE: '[raven_media]', IMAGES: '[photo/video]', VIDEOS: '[photo/video]', AUDIOS: '[voice message]', MESSAGE_INLINE_SHARE: '[link]' };
const placeholder = m => m.text || TYPES[m.type] || (m.type ? `[${String(m.type).toLowerCase()}]` : '[attachment]');

// Either capture shape -> {handle, username, title, threadId, msgs}, or null when it has no msgs array.
function normalizeCapture(c) {
  if (!c || !c.msgs) return null;
  const threadId = c.threadId || c.thread_fbid || (c.ids && (c.ids[1] || c.ids[0]));
  return { handle: c.handle || c.username, username: c.username, title: c.title, threadId: threadId ? String(threadId) : threadId, msgs: c.msgs };
}

// capture: a normalised capture. stored: the handle's stored messages ({ts ISO, post}). Options:
//   winStart: UTC ms lower bound (default 0); nowMs: clock for the INHERIT rule (default Date.now()).
// Returns {handle, isNew, capped, post, out, payload, maxTs, oldestTs, newestTs}. payload is null when nothing is new.
function plan(capture, stored = [], { winStart = 0, nowMs = Date.now() } = {}) {
  const h = capture.handle || capture.username;
  const maxTs = stored.reduce((a, m) => Math.max(a, Date.parse(m.ts)), 0);
  const lastTagged = [...stored].reverse().find(m => m.post);
  const lastPost = lastTagged && Date.parse(lastTagged.ts) > nowMs - INHERIT_MS ? lastTagged.post : '';
  const msgs = [...capture.msgs].sort((a, b) => a.ts - b.ts).filter(m => m.ts > maxTs + 1000 && m.ts >= winStart);
  const tss = capture.msgs.map(m => m.ts);
  const oldestTs = tss.length ? Math.min(...tss) : null;
  const newestTs = tss.length ? Math.max(...tss) : null;
  const capped = capture.msgs.length >= CAP && oldestTs > Math.max(maxTs, winStart);
  const fresh = msgs.map(m => label(placeholder(m))).find(Boolean);
  const post = fresh || lastPost;
  const out = msgs.map(m => ({ sender: m.out ? 'Coach' : 'lead', text: placeholder(m), ts: dub(m.ts), post }));
  const last = out[out.length - 1];
  const payload = out.length ? {
    display_name: capture.title || h, thread_url: capture.threadId ? `https://www.instagram.com/direct/t/${capture.threadId}/` : '',
    new_messages: out, last_message_at: last.ts, last_message_preview: last.text.slice(0, 80)
  } : null;
  return { handle: h, isNew: !stored.length, capped, post, out, payload, maxTs, oldestTs, newestTs };
}

module.exports = { dub, label, placeholder, normalizeCapture, plan, INHERIT_MS, CAP };
