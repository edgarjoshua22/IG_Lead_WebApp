/**
 * Per-ticket conversation transcript store.
 * One folder per handle under data/transcripts/<handle>/:
 *   meta.json         - {handle, display_name, thread_url, last_message_at, last_message_preview, last_swept_at, message_count}
 *   transcript.md      - full chronological human-readable transcript, appended to over time
 *   messages.jsonl      - one JSON message per line, machine-readable (what report/aggregation reads)
 *
 * Point: next sweep only needs to open the thread, read the LATEST message,
 * and compare it to meta.last_message_preview. If unchanged, skip - full
 * context is already in transcript.md. If changed, read only the new
 * messages since last_message_at and append them.
 *
 * Message shape (all fields required except post):
 *   { sender: 'Coach' | '<lead display name>', text: '...', ts: ISO_8601_WITH_OFFSET, post: 'Ozempic rant post' (optional) }
 * ts MUST be a real, parseable ISO 8601 timestamp with offset (e.g. "2026-08-02T01:44:00+01:00").
 * Free text like "1:44 AM" is rejected - per-day/per-post aggregation needs real dates.
 * `post` tags an OUTBOUND message with the content piece that prompted it (for the nightly
 * "No. of Outbounds per post" report). Leave blank for messages not tied to a specific post.
 *
 * Usage:
 *   node _tools/cli/transcript-tool.js check <handle>
 *     -> prints meta JSON if a transcript exists, or "NEW" if not.
 *   node _tools/cli/transcript-tool.js save <handle> <path-to-json-payload>
 *     -> payload: { display_name, thread_url, new_messages: [{sender, text, ts, post?}], last_message_at, last_message_preview }
 *     -> appends new_messages to transcript.md + messages.jsonl, writes meta.json.
 *   node _tools/cli/transcript-tool.js list
 *     -> prints handle + last_swept_at + last_message_preview for every stored transcript, oldest-swept first.
 *   node _tools/cli/transcript-tool.js report <YYYY-MM-DD>
 *     -> Europe/Dublin calendar day. Prints, grouped by `post`: outbound count + which
 *        handles engaged that day, pulled from every handle's messages.jsonl. This is the
 *        source data for the nightly report's "Post Name / No. of Outbounds" section.
 */
const fs = require('fs');
const path = require('path');

const P = require('../../_shared/lib/paths');
const ROOT = P.TRANSCRIPTS;
const norm = (h) => String(h || '').toLowerCase().replace(/^@/, '').trim();

function dirFor(handle, root = ROOT) { return path.join(root, norm(handle)); }
function metaPath(handle, root = ROOT) { return path.join(dirFor(handle, root), 'meta.json'); }
function transcriptPath(handle, root = ROOT) { return path.join(dirFor(handle, root), 'transcript.md'); }
function messagesPath(handle, root = ROOT) { return path.join(dirFor(handle, root), 'messages.jsonl'); }

function dublinDate(ts) {
  // en-CA gives YYYY-MM-DD directly
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin' }).format(new Date(ts));
}

// Library API; the CLI below is a thin wrapper. opts.root overrides data/transcripts (tests use a temp dir).
// check: the parsed meta, or null when the handle has no transcript.
function check(handle, { root = ROOT } = {}) {
  if (!fs.existsSync(metaPath(handle, root))) return null;
  return JSON.parse(fs.readFileSync(metaPath(handle, root), 'utf8'));
}

// Every stored message of a handle (messages.jsonl), in file order. [] when there is none.
function readMessages(handle, { root = ROOT } = {}) {
  try {
    return fs.readFileSync(messagesPath(handle, root), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch (e) { return []; }
}

// Validates every message before writing anything. A rejected payload throws an Error with .rejected = true
// whose message is exactly what the CLI prints. Returns {meta, added, dropped}.
// Dedupe: a message whose ts is not more than 1 s newer than the newest stored message is dropped (the same rule as
// capture-to-payload: stored ts are second-precision), so a payload that overlaps what ingest already saved adds nothing
// twice. It also drops OLDER messages that were never stored: save only appends past the newest. dedupe: false is for
// ingest, whose plan() already applied this rule to the exact capture ms (the second-truncated payload ts would
// otherwise lose a message 1-2 s after the stored newest).
function save(handle, payload, { root = ROOT, dedupe = true } = {}) {
  const given = payload.new_messages || [];
  const reject = (msg) => Object.assign(new Error(msg), { rejected: true });

  // Validate every ts before writing anything - reject the whole save rather than
  // silently corrupt the aggregation data with an unparseable timestamp.
  given.forEach((m, i) => {
    const d = new Date(m.ts);
    if (!m.ts || isNaN(d.getTime())) {
      throw reject(`REJECTED: new_messages[${i}].ts ("${m.ts}") is not a valid ISO 8601 timestamp. Use e.g. "2026-08-02T01:44:00+01:00".`);
    }
    if (!m.sender || !m.text) {
      throw reject(`REJECTED: new_messages[${i}] missing sender or text.`);
    }
  });
  const maxTs = dedupe ? readMessages(handle, { root }).reduce((a, m) => Math.max(a, Date.parse(m.ts) || 0), 0) : 0;
  const newMessages = dedupe ? given.filter((m) => Date.parse(m.ts) > maxTs + 1000) : given;

  const dir = dirFor(handle, root);
  fs.mkdirSync(dir, { recursive: true });

  const tPath = transcriptPath(handle, root);
  const isNew = !fs.existsSync(tPath);
  let out = '';
  if (isNew) {
    out += `# ${payload.display_name || handle} (@${norm(handle)})\n\n`;
    out += `Thread: ${payload.thread_url || ''}\n\n---\n\n`;
  }
  newMessages.forEach(m => {
    out += `**${m.sender}** (${m.ts}${m.post ? `, post: ${m.post}` : ''}): ${m.text}\n\n`;
  });
  fs.appendFileSync(tPath, out);

  const mPath = messagesPath(handle, root);
  const jsonlOut = newMessages.map(m => JSON.stringify({
    handle: norm(handle), display_name: payload.display_name || '',
    sender: m.sender, text: m.text, ts: new Date(m.ts).toISOString(), post: m.post || ''
  })).join('\n');
  if (jsonlOut) fs.appendFileSync(mPath, jsonlOut + '\n');

  const prevMeta = fs.existsSync(metaPath(handle, root)) ? JSON.parse(fs.readFileSync(metaPath(handle, root), 'utf8')) : {};
  const meta = {
    handle: norm(handle),
    display_name: payload.display_name || prevMeta.display_name || '',
    thread_url: payload.thread_url || prevMeta.thread_url || '',
    // Nothing new (all deduped): the stored newest stays the newest.
    last_message_at: (newMessages.length && payload.last_message_at) || prevMeta.last_message_at || payload.last_message_at || '',
    last_message_preview: (newMessages.length && payload.last_message_preview) || prevMeta.last_message_preview || payload.last_message_preview || '',
    last_swept_at: new Date().toISOString(),
    message_count: (prevMeta.message_count || 0) + newMessages.length
  };
  fs.writeFileSync(metaPath(handle, root), JSON.stringify(meta, null, 2));
  return { meta, added: newMessages.length, dropped: given.length - newMessages.length };
}

const cmd = require.main === module ? process.argv[2] : undefined;

if (cmd === 'check') {
  const handle = process.argv[3];
  if (!handle) { console.error('usage: check <handle>'); process.exit(1); }
  if (!fs.existsSync(metaPath(handle))) { console.log('NEW'); process.exit(0); }
  console.log(fs.readFileSync(metaPath(handle), 'utf8'));

} else if (cmd === 'save') {
  const handle = process.argv[3];
  const payloadPath = process.argv[4];
  if (!handle || !payloadPath) { console.error('usage: save <handle> <path-to-json-payload>'); process.exit(1); }
  const payload = JSON.parse(fs.readFileSync(payloadPath, 'utf8'));
  // The reader's ingest appends to the same files: hold data/reader/ingest.lock for the write.
  (async () => {
    const { createStore } = require('../../01_capture/instagram/reader/store');
    const release = await createStore().acquireIngestLock({ waitMs: 5000 });
    if (!release) {
      console.error('REJECTED: the reader ingest is writing transcripts right now (data/reader/ingest.lock is held). Nothing saved; run the same save again in a minute.');
      process.exit(1);
    }
    let res;
    try { res = save(handle, payload); } catch (e) {
      release();
      if (e.rejected) { console.error(e.message); process.exit(1); }
      throw e;
    }
    release();
    console.log('SAVED', res.meta.message_count, 'total messages,', res.added, 'new' + (res.dropped ? `, ${res.dropped} skipped: not newer than the newest stored message (save only appends newer ones)` : ''));
  })().catch((e) => { console.error(String((e && e.message) || e).slice(0, 200)); process.exit(1); });

} else if (cmd === 'list') {
  if (!fs.existsSync(ROOT)) { console.log('(no transcripts yet)'); process.exit(0); }
  const rows = fs.readdirSync(ROOT)
    .filter(h => fs.existsSync(path.join(ROOT, h, 'meta.json')))
    .map(h => JSON.parse(fs.readFileSync(path.join(ROOT, h, 'meta.json'), 'utf8')))
    .sort((a, b) => (a.last_swept_at || '').localeCompare(b.last_swept_at || ''));
  rows.forEach(m => console.log(m.handle, '|', m.last_swept_at, '|', (m.last_message_preview || '').slice(0, 60)));

} else if (cmd === 'report') {
  const day = process.argv[3];
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) { console.error('usage: report <YYYY-MM-DD>  (Europe/Dublin calendar day)'); process.exit(1); }
  if (!fs.existsSync(ROOT)) { console.log('(no transcripts yet)'); process.exit(0); }

  const byPost = {}; // post -> { outbound: 0, handles: Map(handle -> {display_name, notes: [text,...]}) }
  const noPost = { outbound: 0, handles: new Map() };

  fs.readdirSync(ROOT).forEach(h => {
    const mPath = messagesPath(h);
    if (!fs.existsSync(mPath)) return;
    const lines = fs.readFileSync(mPath, 'utf8').split('\n').filter(Boolean);
    lines.forEach(line => {
      const m = JSON.parse(line);
      if (dublinDate(m.ts) !== day) return;
      const isOutbound = m.sender === 'Coach';
      const bucket = m.post ? (byPost[m.post] || (byPost[m.post] = { outbound: 0, handles: new Map() })) : noPost;
      if (isOutbound) bucket.outbound++;
      if (!bucket.handles.has(m.handle)) bucket.handles.set(m.handle, { display_name: m.display_name, notes: [] });
      if (!isOutbound) bucket.handles.get(m.handle).notes.push(m.text);
    });
  });

  const out = { day, posts: [] };
  Object.keys(byPost).forEach(post => {
    const b = byPost[post];
    out.posts.push({
      post, outbound: b.outbound,
      accounts: Array.from(b.handles.entries()).map(([handle, v]) => ({ handle, display_name: v.display_name, notes: v.notes }))
    });
  });
  if (noPost.handles.size) {
    out.posts.push({
      post: '(untagged / direct conversation)', outbound: noPost.outbound,
      accounts: Array.from(noPost.handles.entries()).map(([handle, v]) => ({ handle, display_name: v.display_name, notes: v.notes }))
    });
  }
  console.log(JSON.stringify(out, null, 2));

} else if (require.main === module) {
  console.error('usage: node transcript-tool.js check|save|list|report ...');
  process.exit(1);
}

module.exports = { save, check, readMessages };
