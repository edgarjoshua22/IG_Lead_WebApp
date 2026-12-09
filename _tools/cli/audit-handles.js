/**
 * Diagnostic: for every DM thread, compares the folder-derived "partner" handle
 * against the actual sender names found in the thread. Flags threads where the
 * folder-derived handle does NOT literally appear as a sender name (a proxy for
 * "the profile_url we built points at the wrong account").
 */
const fs = require('fs');
const path = require('path');

const INBOX = 'D:/Downloads/instagram-export-folder/your_instagram_activity/messages/inbox';
const P = require('../../_shared/lib/paths');
const OUT_DIR = P.SNAPSHOTS;

function decodeEntities(s) {
  return s.replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
          .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"').replace(/&#039;/g, "'");
}

const dirs = fs.readdirSync(INBOX).filter(d => fs.statSync(path.join(INBOX, d)).isDirectory());

let ownerCount = {};
const parsed = [];
dirs.forEach(dir => {
  const file = path.join(INBOX, dir, 'message_1.html');
  if (!fs.existsSync(file)) return;
  const html = fs.readFileSync(file, 'utf8');
  const h1Match = html.match(/<h1[^>]*>([^<]*)<\/h1>/);
  const title = h1Match ? decodeEntities(h1Match[1]).trim() : '';
  const senderSet = new Set();
  const h2Re = /<h2[^>]*>([^<]*)<\/h2>/g;
  let m;
  while ((m = h2Re.exec(html)) !== null) senderSet.add(decodeEntities(m[1]).trim());
  senderSet.forEach(s => { ownerCount[s] = (ownerCount[s] || 0) + 1; });
  parsed.push({ dir, title, senders: [...senderSet] });
});
delete ownerCount[''];
const ownerName = Object.keys(ownerCount).sort((a, b) => ownerCount[b] - ownerCount[a])[0];

const results = parsed.map(t => {
  const partner = t.dir.replace(/_\d+$/, '').toLowerCase();
  const others = t.senders.filter(s => s !== ownerName);
  const otherLower = others.map(s => s.toLowerCase().replace(/[^a-z0-9._]/g, ''));
  const matches = otherLower.includes(partner) || others.some(s => s.toLowerCase() === partner);
  const groupLike = others.length > 1;
  return { dir: t.dir, partner, title: t.title, others, matches, groupLike };
});

const mismatches = results.filter(r => !r.matches);
const groups = results.filter(r => r.groupLike);

fs.writeFileSync(path.join(OUT_DIR, 'handle_audit.json'), JSON.stringify(results, null, 2));

console.log('Owner:', ownerName);
console.log('Total threads:', results.length);
console.log('Mismatches (folder handle != any sender name):', mismatches.length);
console.log('Group-like threads (>1 non-owner sender):', groups.length);
console.log('\n--- Sample mismatches ---');
mismatches.slice(0, 30).forEach(r => console.log(r.dir, '-> partner=' + r.partner, '| others=', JSON.stringify(r.others)));
console.log('\n--- Sample group-like ---');
groups.slice(0, 20).forEach(r => console.log(r.dir, '| others=', JSON.stringify(r.others)));
