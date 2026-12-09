/**
 * Quick classifier used while re-reading the live IG inbox thread-by-thread.
 * Usage: node lookup-thread.js "<Display Name>" "<real_handle_or_blank>"
 * Prints: FOLLOWS yes/no, and any existing Tickets CSV row whose handle
 * slug-matches the display name (old handles were slugified display names,
 * so this is how we find "this live thread = this already-imported row").
 */
const fs = require('fs');

const P = require('../../_shared/lib/paths');
const CSV = P.TICKETS_CSV;
const FOLLOWING = P.FOLLOWING;

const displayName = process.argv[2] || '';
const realHandle = (process.argv[3] || '').toLowerCase().replace(/^@/, '');

function slug(s) { return s.toLowerCase().replace(/[^a-z0-9]/g, ''); }

const following = new Set(
  fs.readFileSync(FOLLOWING, 'utf8').split('\n').map(s => s.trim().toLowerCase()).filter(Boolean)
);

console.log('FOLLOWS:', realHandle ? following.has(realHandle) : '(no real handle given)');

// naive CSV line parser good enough for this file (quoted fields may contain commas)
function parseCsvLine(line) {
  const out = []; let cur = ''; let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') inQ = false;
      else cur += c;
    } else {
      if (c === '"') inQ = true;
      else if (c === ',') { out.push(cur); cur = ''; }
      else cur += c;
    }
  }
  out.push(cur);
  return out;
}

const lines = fs.readFileSync(CSV, 'utf8').split('\n').filter(Boolean);
const header = parseCsvLine(lines[0]);
const targetSlug = slug(displayName);

// Two independent match passes, merged+deduped by row index:
// 1) slug(handle) === slug(displayName) - catches rows still under an old DM-export slug
// 2) exact handle === realHandle - catches rows already renamed to the real handle
//    (pass 1 alone misses these, since a real handle's slug rarely matches the display-name
//    slug - this was the confirmed gap that caused duplicate creates on xxsal_mxx18/lead_example15)
const matchedIdx = new Set();
for (let i = 1; i < lines.length; i++) {
  const row = parseCsvLine(lines[i]);
  const handle = (row[0] || '').trim();
  const handleLower = handle.toLowerCase().replace(/^@/, '');
  if (targetSlug && slug(handle) === targetSlug) matchedIdx.add(i);
  if (realHandle && handleLower === realHandle) matchedIdx.add(i);
}

if (!matchedIdx.size) {
  console.log('EXISTING_MATCH: none (new lead, no ticket yet)');
} else {
  [...matchedIdx].sort((a, b) => a - b).forEach(i => {
    const row = parseCsvLine(lines[i]);
    const rec = {};
    header.forEach((h, j) => { rec[h] = row[j]; });
    console.log('EXISTING_MATCH:', JSON.stringify({
      handle: rec.handle, stage: rec.stage, dnc: rec.dnc, outcome: rec.outcome,
      zoom_link_sent: rec.zoom_link_sent, notes: (rec.notes || '').slice(0, 150)
    }));
  });
  if (matchedIdx.size > 1) {
    console.log('WARNING: multiple matching rows - possible duplicate-slug case, verify manually before create/rename.');
  }
}
