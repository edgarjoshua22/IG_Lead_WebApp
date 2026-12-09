/**
 * Month-end aggregation for the monthly brief.
 *
 *   node 05_reports/reports/monthly-aggregate.js <YYYY-MM> [jul-end-tickets.csv] [aug-end-tickets.csv]
 *
 * Reads the transcript store (data/transcripts/<handle>/messages.jsonl) and, if two
 * Tickets CSV snapshots are given, diffs them for net-new leads.
 *
 * Everything is bucketed by Europe/Dublin calendar day — the machine clock is fixed
 * Asia/Manila and must never be trusted for a day boundary.
 *
 * Prints, in order:
 *   1. month totals (outbound, inbound, distinct people both ways)
 *   2. per-day outbound/inbound/threads, so coverage gaps are visible
 *   3. per-post: people messaged, replies within 4 days, reply rate, and who replied
 *   4. sender-label audit — outbound messages are only counted for the labels in OUTBOUND
 *   5. lead diff, if CSVs were passed
 *
 * OUTBOUND label drift is a real, recurring bug: the store has held 'Coach', 'coach'
 * and 'coach_' for the same person. A label not in this set is counted as an
 * INBOUND lead message, which silently deflates outbound and files her own words under
 * the lead's notes. Check section 4 every run and add any new outbound label found.
 */
const fs = require('fs');
const path = require('path');

const OUTBOUND = new Set(['Coach', 'coach', 'coach_']);
const P = require('../../_shared/lib/paths');
const ROOT = P.TRANSCRIPTS;
const dublinDate = (ts) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin' }).format(new Date(ts));

const month = process.argv[2];
if (!month || !/^\d{4}-\d{2}$/.test(month)) {
  console.error('usage: node 05_reports/reports/monthly-aggregate.js <YYYY-MM> [start-tickets.csv] [end-tickets.csv]');
  process.exit(1);
}

// ---- load every message once -------------------------------------------------
const all = [];
for (const handle of fs.readdirSync(ROOT)) {
  const p = path.join(ROOT, handle, 'messages.jsonl');
  if (!fs.existsSync(p)) continue;
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let m;
    try { m = JSON.parse(line); } catch (e) { continue; }
    const d = dublinDate(m.ts);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    m._handle = handle;
    m._day = d;
    m._t = new Date(m.ts).getTime();
    m._out = OUTBOUND.has(m.sender);
    all.push(m);
  }
}
const inMonth = all.filter((m) => m._day.startsWith(month));

// ---- 1. totals ---------------------------------------------------------------
const out = inMonth.filter((m) => m._out);
const inb = inMonth.filter((m) => !m._out);
const peopleOut = new Set(out.map((m) => m._handle));
const peopleIn = new Set(inb.map((m) => m._handle));
console.log(`=== ${month} TOTALS (Europe/Dublin) ===`);
console.log(`messages         ${inMonth.length}`);
console.log(`outbound         ${out.length}   to ${peopleOut.size} people`);
console.log(`inbound          ${inb.length}   from ${peopleIn.size} people`);
console.log(`reply rate       ${peopleOut.size ? Math.round((peopleIn.size / peopleOut.size) * 100) : 0}% of people messaged`);

// ---- 2. per day --------------------------------------------------------------
console.log(`\n=== PER DAY ===`);
const days = {};
for (const m of inMonth) {
  const d = (days[m._day] = days[m._day] || { out: 0, in: 0, threads: new Set() });
  d[m._out ? 'out' : 'in']++;
  d.threads.add(m._handle);
}
const [y, mo] = month.split('-').map(Number);
const lastDay = new Date(Date.UTC(y, mo, 0)).getUTCDate();
for (let i = 1; i <= lastDay; i++) {
  const d = `${month}-${String(i).padStart(2, '0')}`;
  const v = days[d];
  console.log(v ? `${d}  out=${v.out}  in=${v.in}  threads=${v.threads.size}` : `${d}  -- no messages recorded --`);
}

// ---- 3. per post -------------------------------------------------------------
console.log(`\n=== PER POST (reply = any inbound from that person within 4 days of the first outbound) ===`);
const posts = {};
for (const m of out) {
  const label = (m.post || '').trim();
  if (!label) continue;
  const p = (posts[label] = posts[label] || { msgs: 0, first: {} });
  p.msgs++;
  if (!p.first[m._handle] || m._t < p.first[m._handle]) p.first[m._handle] = m._t;
}
const rows = [];
for (const [label, p] of Object.entries(posts)) {
  const who = [];
  for (const [handle, t0] of Object.entries(p.first)) {
    if (all.some((x) => x._handle === handle && !x._out && x._t >= t0 && x._t <= t0 + 4 * 864e5)) who.push(handle);
  }
  const sent = Object.keys(p.first).length;
  rows.push({ label, msgs: p.msgs, sent, replied: who.length, rate: Math.round((who.length / sent) * 100), who });
}
rows.sort((a, b) => b.sent - a.sent);
for (const r of rows) {
  console.log(`${String(r.sent).padStart(3)} people | ${String(r.msgs).padStart(3)} msgs | ${String(r.replied).padStart(2)} replied (${r.rate}%) | ${r.label}`);
}
console.log('\nwho replied, by post:');
for (const r of rows) if (r.replied) console.log(`  ${r.label}: ${r.who.join(', ')}`);

const untaggedOut = out.filter((m) => !(m.post || '').trim()).length;
const untaggedIn = inb.filter((m) => !(m.post || '').trim()).length;
console.log(`\nnot tied to any post: ${untaggedOut} outbound, ${untaggedIn} inbound`);
console.log(`inbound traceable to a post: ${inb.length - untaggedIn}`);

// ---- 4. sender-label audit ---------------------------------------------------
console.log(`\n=== SENDER LABELS THIS MONTH (check for new outbound aliases) ===`);
const labels = {};
for (const m of inMonth) labels[m.sender] = (labels[m.sender] || 0) + 1;
for (const [s, n] of Object.entries(labels).sort((a, b) => b[1] - a[1])) {
  console.log(`${String(n).padStart(4)}  ${OUTBOUND.has(s) ? 'OUT ' : 'in  '} ${s}`);
}

// ---- 5. lead diff ------------------------------------------------------------
const startCsv = process.argv[3];
const endCsv = process.argv[4];
if (!startCsv || !endCsv) {
  console.log('\n(no Tickets CSVs passed — skipping the lead diff)');
  process.exit(0);
}

function parseCsv(txt) {
  const rows = [];
  let field = '', row = [], quoted = false;
  for (let i = 0; i < txt.length; i++) {
    const c = txt[i];
    if (quoted) {
      if (c === '"') { if (txt[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); field = ''; rows.push(row); row = []; }
    else if (c !== '\r') field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const hdr = rows.shift();
  return rows
    .filter((r) => r.some((x) => x && x.trim()))
    .map((r) => { const o = {}; hdr.forEach((h, i) => (o[h.trim()] = (r[i] || '').trim())); return o; });
}

const A = parseCsv(fs.readFileSync(startCsv, 'utf8'));
const B = parseCsv(fs.readFileSync(endCsv, 'utf8'));

// Handles that arrived via a rename are NOT new leads — the person was already tracked
// under a wrong slug. Pull every rename target out of the ledger before counting.
const ledger = P.LEDGER;
const renamed = new Set();
if (fs.existsSync(ledger)) {
  for (const line of fs.readFileSync(ledger, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch (err) { continue; }
    const isRename = e.old_handle || /rename/.test(String(e.action || '')) || /rename/.test(String(e.decision || ''));
    if (!isRename) continue;
    const target = String(e.real_handle || e.handle || '').toLowerCase();
    if (target) renamed.add(target);
  }
}

const before = new Set(A.map((r) => (r.handle || '').toLowerCase()).filter(Boolean));
const arrived = B.filter((r) => r.handle && !before.has(r.handle.toLowerCase()));
const netNew = arrived.filter((r) => !renamed.has(r.handle.toLowerCase()));

console.log(`\n=== LEADS ===`);
console.log(`rows at start of month   ${A.length}`);
console.log(`rows at end of month     ${B.length}`);
console.log(`handles not present before  ${arrived.length}`);
console.log(`  minus rename targets      ${netNew.length}  <- net-new leads`);

const bySource = {};
const byStage = {};
for (const r of netNew) {
  bySource[r.source || '(blank)'] = (bySource[r.source || '(blank)'] || 0) + 1;
  byStage[r.stage || '(blank)'] = (byStage[r.stage || '(blank)'] || 0) + 1;
}
console.log(`source: ${Object.entries(bySource).sort((a, b) => b[1] - a[1]).map((x) => x.join('=')).join('  ')}`);
console.log(`stage:  ${Object.entries(byStage).sort((a, b) => b[1] - a[1]).map((x) => x.join('=')).join('  ')}`);

console.log(`\n=== CALL FIELDS AT MONTH END ===`);
for (const r of B) {
  if (!(r.call_agreed_at || r.call_datetime || r.call_attended || r.outcome) && r.stage !== '5-Call Agreed') continue;
  console.log(`${r.handle} | ${r.name || '(no name)'} | ${r.stage} | agreed=${r.call_agreed_at} | when=${r.call_datetime} | attended=${r.call_attended} | outcome=${r.outcome}`);
}

console.log(`\n=== CLIENTS ===`);
const clientsA = A.filter((r) => r.stage === '8-Client').map((r) => r.handle);
const clientsB = B.filter((r) => r.stage === '8-Client').map((r) => r.handle);
console.log(`start (${clientsA.length}): ${clientsA.join(', ')}`);
console.log(`end   (${clientsB.length}): ${clientsB.join(', ')}`);

console.log(`\n=== OBJECTIONS ON RECORD (whole tracker) ===`);
const obj = {};
for (const r of B) if (r.objection_blocker) obj[r.objection_blocker] = (obj[r.objection_blocker] || 0) + 1;
for (const [k, v] of Object.entries(obj).sort((a, b) => b[1] - a[1])) console.log(`${String(v).padStart(3)}  ${k}`);
