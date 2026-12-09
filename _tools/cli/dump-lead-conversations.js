/**
 * Dumps full conversation transcripts for every lead handle (99 dm_in
 * survivors + real content-engager handles, deduped) into batched text
 * files for manual/LLM reading - one block per handle, clearly delimited,
 * so each conversation's actual content (not just the regex-matched line)
 * can be understood.
 */
const fs = require('fs');
const path = require('path');

const INBOX = 'D:/Downloads/instagram-export-folder/your_instagram_activity/messages/inbox';
const P = require('../../_shared/lib/paths');
const OUT_DIR = P.CONVOS;
const JULY = path.join(P.ROOT, '_archive', 'backfill', '2026-07-import');
fs.mkdirSync(OUT_DIR, { recursive: true });

function decodeEntities(s) {
  return s.replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
          .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"').replace(/&#039;/g, "'");
}
function stripTags(s) {
  return decodeEntities(s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}
function parseThread(dir) {
  const file = path.join(INBOX, dir, 'message_1.html');
  if (!fs.existsSync(file)) return null;
  const html = fs.readFileSync(file, 'utf8');
  const h1 = html.match(/<h1[^>]*>([^<]*)<\/h1>/);
  if (!h1) return null;
  const displayName = decodeEntities(h1[1]).trim();
  const partner = dir.replace(/_\d+$/, '').toLowerCase();
  const blockRe = /<h2[^>]*>([^<]*)<\/h2><div class="_3-95 _a6-p">([\s\S]*?)<\/div><div class="_3-94 _a6-o">([^<]*)<\/div>/g;
  const messages = [];
  let m;
  while ((m = blockRe.exec(html)) !== null) {
    messages.push({ sender: decodeEntities(m[1]).trim(), bodyText: stripTags(m[2]), timestamp: decodeEntities(m[3]).trim() });
  }
  messages.reverse();
  return { partner, displayName, messages };
}

const survivors = fs.readFileSync(path.join(JULY, 'survivor_handles.txt'), 'utf8')
  .split('\n').map(s => s.trim()).filter(Boolean);
const contentData = JSON.parse(fs.readFileSync(path.join(JULY, 'content_thankyou_candidates.json'), 'utf8'));
const contentHandles = contentData
  .map(c => c.handle)
  .filter(h => h !== 'instagramuser' && /^[a-z0-9._]+$/.test(h) && !/^[0-9]+$/.test(h));

const wanted = new Set([...survivors, ...contentHandles]);
console.log('Total unique lead handles to dump:', wanted.size);

const dirs = fs.readdirSync(INBOX).filter(d => fs.statSync(path.join(INBOX, d)).isDirectory());

const byHandle = {}; // handle -> array of thread transcripts (a handle can have >1 thread folder)
let matchedThreads = 0;
dirs.forEach(d => {
  const partner = d.replace(/_\d+$/, '').toLowerCase();
  if (!wanted.has(partner)) return;
  const t = parseThread(d);
  if (!t || !t.messages.length) return;
  matchedThreads++;
  if (!byHandle[partner]) byHandle[partner] = [];
  byHandle[partner].push(t);
});

const handles = Object.keys(byHandle).sort();
console.log('Handles with at least one thread found:', handles.length, '(of', wanted.size, 'wanted)');
console.log('Total threads matched:', matchedThreads);

// Build one block per handle (merge multiple threads for same handle back-to-back).
function block(handle) {
  const threads = byHandle[handle];
  const displayName = threads.map(t => t.displayName).find(Boolean) || '';
  const lines = [`##### @${handle} | ${displayName}`];
  threads.forEach((t, ti) => {
    if (threads.length > 1) lines.push(`-- thread ${ti + 1} --`);
    t.messages.forEach(m => {
      lines.push(`[${m.timestamp}] ${m.sender}: ${m.bodyText}`);
    });
  });
  return lines.join('\n');
}

const blocks = handles.map(block);

// Batch into files of roughly BATCH_CHARS each, without splitting a handle's block.
const BATCH_CHARS = 60000;
let batches = [];
let cur = [];
let curLen = 0;
blocks.forEach(b => {
  if (curLen + b.length > BATCH_CHARS && cur.length) {
    batches.push(cur);
    cur = [];
    curLen = 0;
  }
  cur.push(b);
  curLen += b.length + 2;
});
if (cur.length) batches.push(cur);

batches.forEach((batch, i) => {
  const fname = path.join(OUT_DIR, 'batch_' + String(i).padStart(2, '0') + '.txt');
  fs.writeFileSync(fname, batch.join('\n\n'));
});

console.log('Batches written:', batches.length, 'to', OUT_DIR);
console.log('Handles per batch (approx):', Math.round(handles.length / batches.length));
