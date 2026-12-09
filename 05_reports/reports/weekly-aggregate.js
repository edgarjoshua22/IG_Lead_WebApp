/**
 * Figures for the weekly video script (05_reports/output/Weekly/Loom Script/weekly_script_<start>_to_<end>.md).
 *
 * Usage: node 05_reports/reports/weekly-aggregate.js <monday YYYY-MM-DD> [days=5] [--json]
 *
 * Reads every data/transcripts/<handle>/messages.jsonl, buckets messages by Europe/Dublin
 * calendar day, and joins the canonical Tickets CSV for stages, calls and outcomes.
 *
 * - Only as good as the sweeps: a day with no daily scan has no messages. Check `unswept` in
 *   the output before quoting any number - run the catch-up scan first if it is non-empty.
 * - "Wrote back" counts written replies only. Likes, reactions, shares and other bracketed
 *   items ("[liked a message]", "[clip]", "[reel_share]") are counted separately as reactions.
 * - Outbound counts include blocked-send notices that come back on Coach's side; those are
 *   listed under `blocked` so they can be subtracted.
 */
const fs = require('fs');
const path = require('path');

const P = require('../../_shared/lib/paths');
const ROOT = P.TRANSCRIPTS;
const TICKETS = P.TICKETS_CSV;
const BLOCKED = /can't receive|couldn't be sent|not delivered|don't allow/i;

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const pos = args.filter(a => !a.startsWith('--'));
const start = pos[0];
const days = +(pos[1] || 5);
if (!/^\d{4}-\d{2}-\d{2}$/.test(start || '')) {
  console.error('usage: node 05_reports/reports/weekly-aggregate.js <monday YYYY-MM-DD> [days=5] [--json]');
  process.exit(1);
}

const dayList = [];
for (let i = 0; i < days; i++) {
  const d = new Date(start + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + i);
  dayList.push(d.toISOString().slice(0, 10));
}
const fmtDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin' });
const dublinDate = ts => fmtDay.format(new Date(ts));
const weekday = iso => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' });
const isReaction = t => /^\[.*\]$/s.test(String(t || '').trim());

const perDay = {};
dayList.forEach(d => { perDay[d] = { out: 0, inWritten: 0, inReact: 0, threads: new Set() }; });
const byPost = {};
const peopleByPost = {}; // post -> Set of handles Coach messaged under that tag
const messaged = new Set(), wroteBack = new Set(), anyInbound = new Set();
const replies = {}; // handle -> { name, count, first, last }
const blocked = [];

for (const h of fs.existsSync(ROOT) ? fs.readdirSync(ROOT) : []) {
  const p = path.join(ROOT, h, 'messages.jsonl');
  if (!fs.existsSync(p)) continue;
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let m;
    try { m = JSON.parse(line); } catch (e) { continue; }
    const d = dublinDate(m.ts);
    if (!perDay[d]) continue;
    const day = perDay[d];
    day.threads.add(m.handle);
    if (m.sender === 'Coach') {
      day.out++;
      messaged.add(m.handle);
      const post = m.post || '(untagged / direct conversation)';
      byPost[post] = (byPost[post] || 0) + 1;
      (peopleByPost[post] || (peopleByPost[post] = new Set())).add(m.handle);
      if (BLOCKED.test(m.text)) blocked.push({ handle: m.handle, day: d });
    } else if (isReaction(m.text)) {
      day.inReact++;
      anyInbound.add(m.handle);
    } else {
      day.inWritten++;
      wroteBack.add(m.handle);
      anyInbound.add(m.handle);
      const r = replies[m.handle] || (replies[m.handle] = { name: m.display_name, count: 0, first: d, last: d });
      r.count++;
      r.last = d;
    }
  }
}

// ---- Tickets join (optional - skipped with a warning if the CSV is missing) ----
function parseCsv(t) {
  const rows = []; let r = [], f = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { r.push(f); f = ''; }
    else if (c === '\n') { r.push(f); rows.push(r); r = []; f = ''; }
    else if (c !== '\r') f += c;
  }
  if (f || r.length) { r.push(f); rows.push(r); } // last row has no trailing newline
  return rows;
}
// Sheet exports dates as M/D/YYYY; call_datetime is free text starting YYYY-MM-DD.
function isoOf(s) {
  s = String(s || '').trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return m[1] + '-' + m[2] + '-' + m[3];
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0');
  return '';
}
let tickets = null;
const weekEnd = dayList[dayList.length - 1];
const inWeek = iso => iso && iso >= start && iso <= weekEnd;
if (fs.existsSync(TICKETS)) {
  const rows = parseCsv(fs.readFileSync(TICKETS, 'utf8')).slice(1).filter(r => (r[0] || '').trim());
  const col = { handle: 0, name: 2, first_seen: 11, stage: 21, next_action_due: 27, objection: 28,
                call_datetime: 30, call_attended: 32, outcome: 33 };
  const g = (r, k) => (r[col[k]] || '').trim();
  const stages = {};
  rows.forEach(r => { const s = g(r, 'stage') || '(blank)'; stages[s] = (stages[s] || 0) + 1; });
  tickets = {
    csv_mtime: fs.statSync(TICKETS).mtime.toISOString(),
    total: rows.length,
    stages,
    created_this_week: rows.filter(r => inWeek(isoOf(g(r, 'first_seen'))))
      .map(r => ({ handle: g(r, 'handle'), stage: g(r, 'stage') })),
    calls_this_week: rows.filter(r => inWeek(isoOf(g(r, 'call_datetime'))))
      .map(r => ({ handle: g(r, 'handle'), when: g(r, 'call_datetime'), stage: g(r, 'stage'),
                   attended: g(r, 'call_attended'), outcome: g(r, 'outcome') })),
    calls_next_week: rows.filter(r => { const d = isoOf(g(r, 'call_datetime')); return d > weekEnd; })
      .map(r => ({ handle: g(r, 'handle'), when: g(r, 'call_datetime'), stage: g(r, 'stage') })),
    clients: rows.filter(r => g(r, 'stage') === '8-Client' || g(r, 'outcome') === 'signed').length,
    price_objections_open: rows.filter(r => g(r, 'objection') === 'price' && !g(r, 'outcome'))
      .map(r => r[0]).length
  };
}

const out = {
  week: start + ' to ' + weekEnd,
  unswept: dayList.filter(d => perDay[d].threads.size === 0),
  totals: {
    messages_out: dayList.reduce((a, d) => a + perDay[d].out, 0),
    messages_in_written: dayList.reduce((a, d) => a + perDay[d].inWritten, 0),
    messages_in_reactions: dayList.reduce((a, d) => a + perDay[d].inReact, 0),
    people_messaged: messaged.size,
    people_wrote_back: wroteBack.size,
    people_any_inbound: anyInbound.size
  },
  by_day: dayList.map(d => ({ day: d, weekday: weekday(d), out: perDay[d].out, in_written: perDay[d].inWritten,
                              in_reactions: perDay[d].inReact, conversations: perDay[d].threads.size })),
  // n counts messages; people counts distinct handles. Quote people when saying "went to N followers" -
  // a thank-you is two messages and replies in the thread carry the same tag, so n/2 overstates it.
  outbound_by_post: Object.entries(byPost).sort((a, b) => b[1] - a[1])
    .map(([post, n]) => ({ post, n, people: peopleByPost[post].size })),
  top_repliers: Object.entries(replies).sort((a, b) => b[1].count - a[1].count).slice(0, 25)
    .map(([handle, r]) => ({ handle, name: r.name, written: r.count, first: r.first, last: r.last })),
  blocked,
  tickets
};

if (asJson) { console.log(JSON.stringify(out, null, 2)); process.exit(0); }

const L = [];
L.push('Week ' + out.week + (out.unswept.length ? '   !! UNSWEPT: ' + out.unswept.join(', ') : ''));
const t = out.totals;
L.push('Out ' + t.messages_out + ' | in ' + (t.messages_in_written + t.messages_in_reactions) + ' (' +
       t.messages_in_written + ' written, ' + t.messages_in_reactions + ' likes/reactions)');
L.push('People messaged ' + t.people_messaged + ' | wrote back ' + t.people_wrote_back +
       ' (' + t.people_any_inbound + ' incl. likes)');
L.push('By day (out/in/conversations): ' + out.by_day.map(d =>
  d.weekday + ' ' + d.out + '/' + (d.in_written + d.in_reactions) + '/' + d.conversations).join(' · '));
L.push('Outbounds by post (messages/people): ' + out.outbound_by_post.map(p => p.post + ' ' + p.n + '/' + p.people).join(' · '));
L.push('Blocked sends: ' + (blocked.length ? blocked.map(b => b.handle + ' ' + b.day).join(', ') : 'none'));
L.push('Top repliers: ' + out.top_repliers.slice(0, 15).map(r => (r.name || r.handle) + ' ' + r.written).join(', '));
if (tickets) {
  L.push('Tickets CSV as of ' + tickets.csv_mtime + ': ' + tickets.total + ' rows, ' + tickets.clients + ' clients');
  L.push('Created this week (' + tickets.created_this_week.length + '): ' +
         tickets.created_this_week.map(c => c.handle + ' [' + c.stage + ']').join(', '));
  L.push('Calls dated this week:');
  tickets.calls_this_week.forEach(c => L.push('  ' + c.when + '  ' + c.handle + '  ' + c.stage +
    (c.attended ? '  ' + c.attended : '') + (c.outcome ? '  outcome=' + c.outcome : '  (no outcome)')));
  L.push('Calls dated after this week:');
  tickets.calls_next_week.forEach(c => L.push('  ' + c.when + '  ' + c.handle + '  ' + c.stage));
} else {
  L.push('(no Tickets CSV at ' + TICKETS + ' - stage/call figures skipped)');
}
console.log(L.join('\n'));
