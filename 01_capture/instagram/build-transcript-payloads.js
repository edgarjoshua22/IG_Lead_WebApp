// Build transcript-tool payloads from the window JSON.
// SHAPE FIX (2026-09-20): for any handle present in w.refetch, build from the
// refetch item list, never from t.items — t.items is capped at 20 and silently
// drops older in-window messages (cost lead_example1 14 messages on 2026-09-19).
const fs = require('fs'), path = require('path'), cp = require('child_process');
// usage: node 01_capture/instagram/build-transcript-payloads.js <YYYY-MM-DD> <outDir> [postmap.json]
//   postmap.json maps handle -> content-post label; omit for untagged.
const DAY = process.argv[2];
const w = require(path.join(require('../../_shared/lib/paths').CONVOS, 'ig_window_' + DAY + '.json'));
const SIN = '507013019';
const OUT = process.argv[3];
const POST = process.argv[4] ? JSON.parse(fs.readFileSync(process.argv[4], 'utf8')) : {};

function dublin(us) {
  // API timestamps are UTC microseconds; the store wants Dublin local with offset.
  // Derive the offset from the date itself - do NOT hardcode +01:00 across the DST edge.
  const ms = us / 1000;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Dublin', hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).formatToParts(new Date(ms)).reduce((a, p) => (a[p.type] = p.value, a), {});
  const local = Date.UTC(+parts.year, +parts.month - 1, +parts.day,
                         +parts.hour % 24, +parts.minute, +parts.second);
  const offMin = Math.round((local - Math.floor(ms / 1000) * 1000) / 60000);
  const sign = offMin < 0 ? '-' : '+';
  const a = Math.abs(offMin);
  const off = sign + String(Math.floor(a / 60)).padStart(2, '0') + ':' + String(a % 60).padStart(2, '0');
  return parts.year + '-' + parts.month + '-' + parts.day + 'T' +
         (parts.hour % 24 < 10 ? '0' : '') + (parts.hour % 24) + ':' + parts.minute + ':' + parts.second + off;
}
function body(i) {
  if (i.text) return i.text;
  if (i.al) {
    if (/^Liked a message/i.test(i.al)) return '[liked a message]';
    if (/^Reacted/i.test(i.al)) return '[' + i.al.toLowerCase() + ']';
    return '[' + i.al + ']';
  }
  if (i.type === 'media') return '[photo/video]';
  if (i.type === 'raven_media') return '[raven_media]';
  return '[' + i.type + ']';
}

for (const t of w.threads) {
  const handle = t.users.map(u => u.un).join('/');
  const src = (w.refetch && w.refetch[handle]) ? w.refetch[handle] : t.items;
  const items = src.filter(i => i.ts >= w.start_us && i.ts < w.end_us)
                   .sort((a, b) => a.ts - b.ts);
  if (!items.length) continue;
  const payload = {
    display_name: t.users.map(u => u.fn).join('/'),
    thread_url: 'https://www.instagram.com/direct/t/' + t.tv2 + '/',
    new_messages: items.map(i => ({
      sender: i.uid === SIN ? 'Coach' : 'lead',
      text: body(i),
      ts: dublin(i.ts),
      post: POST[handle] || ''
    })),
    last_message_at: dublin(items[items.length - 1].ts),
    last_message_preview: body(items[items.length - 1]).slice(0, 80)
  };
  const f = path.join(OUT, handle.replace(/[^\w.]/g, '_') + '.json');
  fs.writeFileSync(f, JSON.stringify(payload, null, 2));
  const r = cp.spawnSync('node', [path.join(__dirname, '..', '..', '_tools', 'cli', 'transcript-tool.js'), 'save', handle, f],
                         { encoding: 'utf8' });
  console.log(handle, '|', items.length, 'msgs |', (r.stdout || r.stderr).trim().slice(0, 120));
}
