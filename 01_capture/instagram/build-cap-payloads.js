// Build transcript-tool payloads from IGT GraphQL captures (IGDThreadDetailQuery).
// Replaces the per-day data/convos/payloads_<date>/build.js copies (2026-10-22), whose dub()
// hardcoded +01:00 and would have stamped every message an hour wrong after the 25 Oct clock change.
//
// Usage: node 01_capture/instagram/build-cap-payloads.js <captures.json> <winStartISO> [--write] [--out <dir>]
//   captures.json: {cap:[{username, title, ids, msgs:[{ts,out,type,text}]}]} (IGT.cap export) or
//                  [{handle, username, title, threadId, msgs}] (IGT.open export)
//   winStartISO:   UTC lower bound, e.g. 2026-10-20T23:00:00Z (overlap is fine; dedupe is by stored ts)
//   --write:       save <handle>.json payloads into --out (default: the captures file's folder)
// Keeps only messages newer than the handle's newest stored message, prints a summary.
const fs = require('fs'), path = require('path');
const P = require('../../_shared/lib/paths');
const { dub, normalizeCapture, plan } = require('./capture-to-payload');
const ROOT = P.TRANSCRIPTS;
const args = process.argv.slice(2);
const capPath = args[0], winArg = args[1];
if (require.main === module && (!capPath || !winArg || isNaN(Date.parse(winArg)))) {
  console.error('usage: node 01_capture/instagram/build-cap-payloads.js <captures.json> <winStartISO> [--write] [--out <dir>]');
  process.exit(1);
}
const WRITE = args.includes('--write');
const OUT = args.includes('--out') ? args[args.indexOf('--out') + 1] : path.dirname(capPath || '.');
const WIN_START = Date.parse(winArg);

let caps = require.main === module ? JSON.parse(fs.readFileSync(capPath, 'utf8')) : [];
if (caps.cap) caps = caps.cap;
caps = caps.map(normalizeCapture).filter(Boolean);

if (require.main === module) {
  for (const c of caps) {
    const h = c.handle || c.username;
    if (!h) continue;
    if (c.handle && c.username && c.handle !== c.username) console.log(`!! ${c.handle}: capture username is ${c.username} - check before saving`);
    const dir = path.join(ROOT, h);
    let stored = [];
    try { stored = fs.readFileSync(path.join(dir, 'messages.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); } catch (e) {}
    const { capped, post, out, payload } = plan(c, stored, { winStart: WIN_START });
    console.log(`${h}${stored.length ? '' : ' [NEW]'}${capped ? ' [CAPPED-20: older msgs lost]' : ''} new=${out.length} out=${out.filter(m => m.sender === 'Coach').length} in=${out.filter(m => m.sender !== 'Coach').length} post="${post}"`);
    out.forEach(m => console.log(`   ${m.ts.slice(5, 16)} ${m.sender === 'Coach' ? 'S' : 'L'}: ${m.text.replace(/\s+/g, ' ').slice(0, 140)}`));
    if (WRITE && out.length) {
      fs.mkdirSync(OUT, { recursive: true });
      fs.writeFileSync(path.join(OUT, h + '.json'), JSON.stringify(payload, null, 1));
    }
  }
}
module.exports = { dub };
