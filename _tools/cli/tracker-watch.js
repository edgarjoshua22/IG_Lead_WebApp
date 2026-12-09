#!/usr/bin/env node
/**
 * tracker-watch.js - detect manual edits Coach makes to the sheet.
 *
 * From 2026-09-06 Coach edits the tracker directly, so a session can no
 * longer assume the sheet only changes when we change it. This takes a
 * fingerprint of Tickets + Exclude + Priority and diffs the current
 * export against the last one, field by field.
 *
 *   node _tools/cli/tracker-watch.js snapshot   -> write baseline
 *   node _tools/cli/tracker-watch.js diff       -> show what changed since baseline
 *   node _tools/cli/tracker-watch.js diff --log -> also append the diff to the ledger
 *
 * Run `diff` at the START of every session, before touching anything.
 * Run `snapshot` at the END of every session, after the final recomputeAll.
 *
 * Derived columns are ignored - recomputeAll rewrites them on every run and
 * they would bury the human edits in noise.
 */

const fs = require('fs');
const path = require('path');

const P = require('../../_shared/lib/paths');
const DL = P.DOWNLOADS;
const SNAP_DIR = P.SNAPSHOTS;
const SNAP = path.join(SNAP_DIR, 'tracker_state.json');
const LEDGER = P.LEDGER;

// recomputeAll regenerates these every run - noise, not signal.
const DERIVED = new Set([
  'last_engagement', 'last_reply_in', 'dm_silent_days', 'active_days_30d',
  'engagement_total', 'warmth_1_5', '🔥', 'suggested_warmth', 'priority_score',
  'lead_state', 'last_touch_out', 'hours_awaiting_reply', 'why_now',
  'suggested_angle', 'reopen_attempts'
]);

function parseCsv(s) {
  const rows = []; let f = [], c = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === '"') { if (s[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { f.push(c); c = ''; }
    else if (ch === '\n') { f.push(c); rows.push(f); f = []; c = ''; }
    else if (ch !== '\r') c += ch;
  }
  if (c || f.length) { f.push(c); rows.push(f); }
  return rows;
}

function newest(prefix) {
  const files = fs.readdirSync(DL)
    .filter(f => f.startsWith(prefix) && f.endsWith('.csv'))
    .map(f => ({ f, m: fs.statSync(path.join(DL, f)).mtimeMs }))
    .sort((a, b) => b.m - a.m);
  if (!files.length) throw new Error('no export found for "' + prefix + '" in ' + DL);
  return path.join(DL, files[0].f);
}

function readState() {
  const tk = parseCsv(fs.readFileSync(newest('IG LEAD Tracker - Tickets'), 'utf8'));
  const hdr = tk[0];
  const keep = hdr.map((h, i) => ({ h, i })).filter(x => x.h && !DERIVED.has(x.h));

  const tickets = {};
  for (let r = 1; r < tk.length; r++) {
    const handle = (tk[r][0] || '').trim().toLowerCase();
    if (!handle) continue;
    const rec = {};
    keep.forEach(x => { const v = (tk[r][x.i] || '').trim(); if (v) rec[x.h] = v; });
    tickets[handle] = rec;
  }

  let exclude = {}, priority = [];
  try {
    parseCsv(fs.readFileSync(newest('IG LEAD Tracker - Exclude'), 'utf8'))
      // Row 1 is the handle/reason/added_on header again from 2026-10-22 (it had been lost).
      .filter(r => (r[0] || '').trim() && (r[0] || '').trim().toLowerCase() !== 'handle')
      .forEach(r => { exclude[(r[0] || '').trim().toLowerCase()] = (r[1] || '').trim(); });
  } catch (e) { exclude = null; }
  try {
    priority = parseCsv(fs.readFileSync(newest('IG LEAD Tracker - Priority'), 'utf8'))
      .slice(1).filter(r => (r[2] || '').trim()).map(r => (r[2] || '').trim());
  } catch (e) { priority = null; }

  return { taken_at: new Date().toISOString(), tickets, exclude, priority };
}

function diff(prev, cur) {
  const out = { added: [], removed: [], changed: [], exclude_added: [], exclude_removed: [], priority_added: [], priority_removed: [] };

  for (const h in cur.tickets) if (!prev.tickets[h]) out.added.push({ handle: h, stage: cur.tickets[h].stage || '' });
  for (const h in prev.tickets) if (!cur.tickets[h]) out.removed.push({ handle: h, stage: prev.tickets[h].stage || '' });

  for (const h in cur.tickets) {
    if (!prev.tickets[h]) continue;
    const a = prev.tickets[h], b = cur.tickets[h], fields = {};
    const keys = new Set(Object.keys(a).concat(Object.keys(b)));
    keys.forEach(k => {
      const av = a[k] || '', bv = b[k] || '';
      if (av !== bv) fields[k] = { from: av.slice(0, 220), to: bv.slice(0, 220) };
    });
    if (Object.keys(fields).length) out.changed.push({ handle: h, fields });
  }

  if (prev.exclude && cur.exclude) {
    for (const h in cur.exclude) if (!(h in prev.exclude)) out.exclude_added.push(h + ' (' + cur.exclude[h] + ')');
    for (const h in prev.exclude) if (!(h in cur.exclude)) out.exclude_removed.push(h + ' (' + prev.exclude[h] + ')');
  }
  if (prev.priority && cur.priority) {
    out.priority_added = cur.priority.filter(h => !prev.priority.includes(h));
    out.priority_removed = prev.priority.filter(h => !cur.priority.includes(h));
  }
  return out;
}

const cmd = process.argv[2];

if (cmd === 'snapshot') {
  fs.mkdirSync(SNAP_DIR, { recursive: true });
  const st = readState();
  fs.writeFileSync(SNAP, JSON.stringify(st, null, 1));
  console.log('snapshot written', SNAP);
  console.log('  tickets', Object.keys(st.tickets).length,
    '| exclude', st.exclude ? Object.keys(st.exclude).length : 'n/a',
    '| priority', st.priority ? st.priority.length : 'n/a');

} else if (cmd === 'diff') {
  if (!fs.existsSync(SNAP)) { console.error('no baseline - run: node _tools/cli/tracker-watch.js snapshot'); process.exit(2); }
  const prev = JSON.parse(fs.readFileSync(SNAP, 'utf8'));
  const cur = readState();
  const d = diff(prev, cur);
  const total = d.added.length + d.removed.length + d.changed.length +
    d.exclude_added.length + d.exclude_removed.length +
    d.priority_added.length + d.priority_removed.length;

  console.log('baseline taken', prev.taken_at);
  console.log('comparing against exports as of', cur.taken_at);
  if (!total) { console.log('NO CHANGES since the last snapshot.'); process.exit(0); }

  console.log('\n' + total + ' change(s):');
  if (d.added.length) { console.log('\nNEW TICKETS (' + d.added.length + '):'); d.added.forEach(x => console.log('  + ' + x.handle + '  [' + x.stage + ']')); }
  if (d.removed.length) { console.log('\nDELETED TICKETS (' + d.removed.length + '):'); d.removed.forEach(x => console.log('  - ' + x.handle + '  [' + x.stage + ']')); }
  if (d.changed.length) {
    console.log('\nEDITED TICKETS (' + d.changed.length + '):');
    d.changed.forEach(x => {
      console.log('  ~ ' + x.handle);
      Object.keys(x.fields).forEach(k => console.log('      ' + k + ': "' + x.fields[k].from + '" -> "' + x.fields[k].to + '"'));
    });
  }
  if (d.exclude_added.length) console.log('\nEXCLUDE added: ' + d.exclude_added.join(', '));
  if (d.exclude_removed.length) console.log('EXCLUDE removed: ' + d.exclude_removed.join(', '));
  if (d.priority_added.length) console.log('\nPRIORITY added: ' + d.priority_added.join(', '));
  if (d.priority_removed.length) console.log('PRIORITY removed: ' + d.priority_removed.join(', '));

  if (process.argv.includes('--log')) {
    const entry = {
      ts: new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin' }).format(new Date()),
      handle: '__tracker_diff__', display_name: '', action: 'external_change',
      reason: 'Manual/external tracker changes detected against the snapshot taken ' + prev.taken_at +
        '. ' + total + ' change(s): ' + d.added.length + ' new, ' + d.removed.length + ' deleted, ' +
        d.changed.length + ' edited, exclude +' + d.exclude_added.length + '/-' + d.exclude_removed.length +
        ', priority +' + d.priority_added.length + '/-' + d.priority_removed.length + '.',
      detail: d, sweep: 'tracker-watch', thread: ''
    };
    fs.appendFileSync(LEDGER, JSON.stringify(entry) + '\n');
    console.log('\nlogged to ledger.');
  }

} else {
  console.error('usage: tracker-watch.js snapshot | diff [--log]');
  process.exit(1);
}
