'use strict';
// The facts behind /weekly (Phase 7, spec §6.2). Read-only: Sheet tabs + the transcript store -> facts.json and
// excerpts.md under data/weekly/<week_end>/ (git-ignored: names and message text). Claude writes the script from them.
//
//   node 05_reports/reports/weekly-facts.js [--week-end yyyy-MM-dd] [--sheet test|live]
//
// Rules: counts are people (DailyCounts: nightly, else end_shift, else backfill, else "not counted" - never 0).
// Every person who could be named passes exclusions.js first; unreadable exclusion inputs stop the run (exit 2).
// No Instagram actions: transcripts are trusted, and a transcript not updated in 24 h is flagged `stale`.
const fs = require('node:fs');
const path = require('node:path');
const W = require('./week.js');
const exclusions = require('../../03_sheet/sheets/exclusions.js');
const { normHandle } = require('../../03_sheet/sheets/schema.js');
const { dublinStamp } = require('../../03_sheet/sheets/time.js');
const { ticketObjects, firstName } = require('../../04_whatsapp/whatsapp/today-lists.js');
const { isCounted } = require('../../02_match/templates/plan.js');
const { postStats } = require('../../02_match/templates/post-stats.js');

const EARLY_SIGNAL_SENDS = 30;
const STALE_MS = 24 * 3600000;
const EXCERPT_MSGS = 30;
const EXCERPT_CHARS = 400;
const CALL_STAGES = /^\s*(5-Call Agreed|6-Call Booked|7-Call Done)\s*$/i;
// Coach's lead taps on the dashboard (Match Review's match_confirm / match_reject are Edgar's, not hers).
const LEAD_TAPS = new Set(['done', 'no', 'outcome', 'stage', 'note', 'exclude']);
// First words of display names that are not first names (business and coach accounts).
const NAME_STOPWORDS = new Set(['the', 'a', 'an', 'my', 'your', 'our', 'mr', 'mrs', 'ms', 'miss', 'dr', 'coach', 'team', 'official',
  'fit', 'fitness', 'mama', 'mum', 'mom', 'mammy', 'hey', 'hi', 'dublin', 'ireland', 'irish', 'one', 'two', 'three', 'four', 'five']);
const escapeRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

class ExclusionsUnreadable extends Error {}

const txt = (v) => (v == null ? '' : String(v).trim());
const truthy = (v) => v === true || /^true$/i.test(txt(v));
const isReaction = (t) => /^\[.*\]$/s.test(txt(t));
// Tickets dates arrive as display text; one tolerant reader shared with the brief (sheets/cell-date.js).
const { looseStamp } = require('../../03_sheet/sheets/cell-date.js');
const stamp = looseStamp;
const dayOfTs = (iso) => dublinStamp(new Date(iso)).slice(0, 10);
const inDays = (d, days) => !!d && d >= days[0] && d <= days[days.length - 1];

function sumCounts(days) {
  const t = { welcome_dms: 0, killshots: 0, call_bookings: 0, days_counted: 0 };
  for (const d of days) {
    if (!d.source) continue;
    t.days_counted++;
    for (const k of W.COUNTS) t[k] += d[k];
  }
  return t;
}

// The "What I need from you" cue up to (not including) the next **[...]** cue.
function cutAsks(script) {
  const lines = txt(script).split('\n');
  const i = lines.findIndex((l) => /^\*\*\[.*what i need from you.*\]\*\*/i.test(l.trim()));
  if (i < 0) return '';
  let j = lines.findIndex((l, k) => k > i && /^\*\*\[.*\]\*\*/.test(l.trim()));
  if (j < 0) j = lines.length;
  return lines.slice(i, j).join('\n').trim();
}

// input: {weekEnd, now, dailyCounts, sends, templates, posts (Phase 8 Posts rows, optional), tickets, excludeRows, following, actionsTab, transcripts:{handles, read(h), meta(h)}, lastAsks}
function buildWeeklyFacts(input) {
  const { weekEnd, now, dailyCounts = [], sends = [], templates = [], posts = [], excludeRows, following, actionsTab, transcripts, lastAsks = '' } = input;
  const week = W.weekOf(weekEnd);
  const prev = W.weekOf(W.previousWeekEnd(weekEnd));
  const next = W.weekOf(W.addDays(weekEnd, 7));
  const tks = ticketObjects(input.tickets);

  if (!input.tickets || !Array.isArray(excludeRows) || !Array.isArray(following) || following.length === 0) {
    throw new ExclusionsUnreadable('exclusion inputs unreadable (Tickets, Exclude or the following list); nothing was written');
  }
  const { isExcluded } = exclusions.build({ tickets: tks, excludeRows, followingHandles: following });
  const excludedSeen = new Set();
  const ok = (h) => {
    const k = normHandle(h);
    if (!k) return false;
    if (isExcluded(k).excluded) { excludedSeen.add(k); return false; }
    return true;
  };
  const byHandle = new Map();
  for (const t of tks) { const k = normHandle(t.handle); if (k && !byHandle.has(k)) byHandle.set(k, t); }

  // counts
  const days = W.pickDayCounts(dailyCounts, week.days);
  const prevDays = W.pickDayCounts(dailyCounts, prev.days);

  // messages this week (all people: counts measure effort)
  const readMsgs = (h) => { try { return transcripts.read(h) || []; } catch (_) { return []; } };
  const volume = { out: 0, in_written: 0, in_reactions: 0 };
  const wroteBack = new Set();
  const newConv = new Set();
  const weekMsgs = new Map();
  for (const h of transcripts.handles) {
    const all = readMsgs(h).filter((m) => m && m.ts).slice().sort((a, b) => (a.ts < b.ts ? -1 : 1));
    if (!all.length) continue;
    const mine = all.filter((m) => inDays(dayOfTs(m.ts), week.days));
    if (!mine.length) continue;
    const k = normHandle(h);
    weekMsgs.set(k, mine);
    if (inDays(dayOfTs(all[0].ts), week.days)) newConv.add(k);
    for (const m of mine) {
      if (m.sender === 'Coach') volume.out++;
      else if (isReaction(m.text)) volume.in_reactions++;
      else { volume.in_written++; wroteBack.add(k); }
    }
  }

  // templates: this week's counted sends, replies after the send (PostStats rule)
  const weekSends = sends.filter((s) => isCounted(s) && inDays(stamp(s.sent_at).slice(0, 10), week.days));
  const ps = postStats({ templates, sends: weekSends, tickets: input.tickets, readMessages: (h) => readMsgs(h), posts: posts || [] });
  const tplRows = ps.filter((r) => r.outbounds > 0).map((r) => ({ template_id: r.template_id, kind: r.kind, sent: r.outbounds, replied: r.replies, early_signal: r.outbounds < EARLY_SIGNAL_SENDS,
    ...(r.metrics_updated_at ? { post: { reach: r.reach, views: r.views, saves: r.saves, shares: r.shares } } : {}) }));

  // calls
  const callItem = (t, at) => ({ handle: normHandle(t.handle), name: '', stage: txt(t.stage), at });
  const calls = { booked: [], held: [], next_week: [], zoom_owed: [], no_outcome: [] };
  const nowStamp = dublinStamp(new Date(now));
  for (const t of tks) {
    if (!normHandle(t.handle)) continue;
    const booked = stamp(t.call_booked_at);
    const cd = stamp(t.call_datetime);
    const add = (list, at) => { if (ok(t.handle)) list.push(callItem(t, at)); };
    if (inDays(booked.slice(0, 10), week.days)) add(calls.booked, booked);
    if (cd && inDays(cd.slice(0, 10), week.days) && cd <= nowStamp) add(calls.held, cd);
    if (cd && inDays(cd.slice(0, 10), next.days)) add(calls.next_week, cd);
    if (/^\s*5-Call Agreed\s*$/i.test(txt(t.stage)) && !truthy(t.zoom_link_sent)) add(calls.zoom_owed, cd);
    if (cd && cd <= nowStamp && CALL_STAGES.test(txt(t.stage)) && !txt(t.outcome)) add(calls.no_outcome, cd);
  }

  // Coach's taps this week (excluded people's taps are counted, never named)
  const actions = [];
  let actionsExcluded = 0;
  if (actionsTab && Array.isArray(actionsTab.rows)) {
    const h = (actionsTab.header || []).map(txt);
    for (const r of actionsTab.rows) {
      const o = {}; h.forEach((n, i) => { o[n] = r[i]; });
      const at = stamp(o.ts);
      if (!inDays(at.slice(0, 10), week.days) || !LEAD_TAPS.has(txt(o.action).toLowerCase())) continue;
      if (!ok(o.handle)) { actionsExcluded++; continue; }
      actions.push({ ts: at, handle: normHandle(o.handle), action: txt(o.action), reason: txt(o.reason), by: txt(o.by) });
    }
  }

  // leads with a story this week
  const why = new Map();
  const tag = (hh, w) => { const k = normHandle(hh); if (!k || !ok(k)) return; if (!why.has(k)) why.set(k, []); if (!why.get(k).includes(w)) why.get(k).push(w); };
  for (const k of wroteBack) tag(k, 'wrote back');
  for (const k of newConv) tag(k, 'new');
  for (const t of tks) if (inDays(stamp(t.first_seen).slice(0, 10), week.days)) tag(t.handle, 'new');
  for (const c of calls.booked) tag(c.handle, 'call booked');
  for (const c of calls.held) tag(c.handle, 'call held');
  for (const a of actions) tag(a.handle, 'tap');
  const metaOf = (k) => { try { return transcripts.meta(k) || null; } catch (_) { return null; } };
  const nameOf = (k) => { const m = metaOf(k); const t = byHandle.get(k); return firstName(m && m.display_name) || firstName(t && t.name) || ''; };
  const leads = [...why.entries()].map(([k, w]) => {
    const t = byHandle.get(k) || {};
    const m = metaOf(k);
    const swept = m && Date.parse(m.last_swept_at);
    return {
      handle: k, name: nameOf(k), stage: txt(t.stage), last_sender: txt(t.last_sender), next_action_due: stamp(t.next_action_due).slice(0, 10),
      why: w, stale: !(Number.isFinite(swept) && now - swept <= STALE_MS),
    };
  }).sort((a, b) => (a.handle < b.handle ? -1 : 1));
  for (const list of Object.values(calls)) for (const c of list) c.name = nameOf(c.handle);

  // Last week's asks: drop every line naming an excluded person. Handles match in any case (with or without @); first
  // names match only as written with their capital, and common words that start business names ("The Fit Mum") are
  // skipped. Fail-closed: a shared first name also drops a line about someone else; Edgar sees the count.
  const exHandles = new Set();
  const exFirst = new Set();
  const addEx = (hh) => {
    const k = normHandle(hh);
    if (!k || !isExcluded(k).excluded) return;
    exHandles.add(k);
    const t = byHandle.get(k); const m = metaOf(k);
    for (const n of [firstName(t && t.name), firstName(m && m.display_name)]) {
      if (n && n.length > 1 && /^\p{Lu}/u.test(n) && !NAME_STOPWORDS.has(n.toLowerCase())) exFirst.add(n);
    }
  };
  for (const t of tks) addEx(t.handle);
  for (const r of excludeRows) addEx(Array.isArray(r) ? r[0] : r && r.handle);
  const word = (x) => `(?<![\\p{L}\\p{N}_])${x}(?![\\p{L}\\p{N}_])`;
  const exRes = [
    ...[...exHandles].map((k) => new RegExp(word(`@?${escapeRe(k)}`), 'iu')),
    ...[...exFirst].map((n) => new RegExp(word(`(?:${escapeRe(n)}|${escapeRe(n.toUpperCase())})`), 'u')),
  ];
  let asksDropped = 0;
  const asks = txt(lastAsks).split('\n').filter((line) => {
    if (/^\*\*\[/.test(line.trim())) return true;
    const hit = exRes.some((re) => re.test(line));
    if (hit) asksDropped++;
    return !hit;
  }).join('\n').trim();

  return {
    week: { start: week.start, end: week.end, label: W.weekLabel(weekEnd) },
    days, totals: sumCounts(days), shift_totals: sumCounts(days.filter((d) => week.shiftDays.includes(d.date))), prev_totals: sumCounts(prevDays),
    not_counted: days.filter((d) => !d.source).map((d) => d.date), partial_days: days.filter((d) => d.partial).map((d) => d.date),
    templates: tplRows, people: { wrote_back: wroteBack.size, new_conversations: newConv.size }, volume,
    calls, actions, actions_excluded: actionsExcluded, leads, last_asks: asks, last_asks_dropped: asksDropped, excluded_count: excludedSeen.size,
    excerpts: leads.map((l) => ({ handle: l.handle, name: l.name, stage: l.stage, msgs: (weekMsgs.get(l.handle) || []).slice(-EXCERPT_MSGS).map((m) => ({ ts: m.ts, sender: m.sender === 'Coach' ? 'Coach' : 'lead', text: txt(m.text).slice(0, EXCERPT_CHARS) })) })),
    generated_at: dublinStamp(new Date(now)),
  };
}

function renderExcerpts(facts) {
  const out = [`# Excerpts — week ${facts.week.label}`, ''];
  for (const e of facts.excerpts) {
    out.push(`## ${e.name ? `${e.name} (@${e.handle})` : `@${e.handle}`} — ${e.stage || 'no stage'}`);
    if (!e.msgs.length) out.push('(no messages this week)');
    for (const m of e.msgs) out.push(`- ${dublinStamp(new Date(m.ts)).slice(0, 16)} ${m.sender}: ${m.text.replace(/\s+/g, ' ')}`);
    out.push('');
  }
  return out.join('\n');
}

// ---- CLI ----
function parseArgs(argv) {
  const o = { weekEnd: null, sheet: 'test' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--week-end') o.weekEnd = argv[++i];
    else if (argv[i] === '--sheet') o.sheet = argv[++i];
    else throw new Error(`unknown argument ${argv[i]}\nusage: weekly-facts.js [--week-end yyyy-MM-dd] [--sheet test|live]`);
  }
  if (!['test', 'live'].includes(o.sheet)) throw new Error('--sheet must be test or live');
  return o;
}

function transcriptStore(root) {
  const handles = fs.existsSync(root) ? fs.readdirSync(root).filter((h) => fs.existsSync(path.join(root, h, 'messages.jsonl'))) : [];
  const read = (h) => fs.readFileSync(path.join(root, h, 'messages.jsonl'), 'utf8').split('\n').filter((l) => l.trim())
    .map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean);
  const meta = (h) => { try { return JSON.parse(fs.readFileSync(path.join(root, h, 'meta.json'), 'utf8')); } catch (_) { return null; } };
  return { handles, read, meta };
}

// The previous week's asks: the Weekly tab's script row, else the newest script file that ended on or before this
// week's Friday (weekStart), looked for in loomDir and its parent (pre-Phase 7 Mon-Fri scripts sit in either), else ''.
function previousAsks({ weeklyTab, prevEnd, weekStart, loomDir }) {
  if (weeklyTab) {
    const h = weeklyTab.header.map(txt);
    const row = weeklyTab.rows.find((r) => stamp(r[h.indexOf('week_end')]).slice(0, 10) === prevEnd && txt(r[h.indexOf('section')]) === 'script');
    if (row) return cutAsks(row[h.indexOf('body_md')]);
  }
  const limit = weekStart || prevEnd;
  const found = [];
  for (const dir of [loomDir, path.dirname(loomDir)]) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch (_) { continue; }
    for (const f of names) {
      const end = (/^weekly_script_.*_to_(\d{4}-\d{2}-\d{2})\.md$/.exec(f) || [])[1];
      if (end && end <= limit) found.push({ end, file: path.join(dir, f) });
    }
  }
  found.sort((a, b) => (a.end < b.end ? -1 : a.end > b.end ? 1 : 0));
  if (found.length) return cutAsks(fs.readFileSync(found[found.length - 1].file, 'utf8'));
  return '';
}

async function main(argv) {
  let opt;
  try { opt = parseArgs(argv); } catch (e) { console.error(e.message); return 2; }
  const paths = require('../../_shared/lib/paths.js');
  const tabs = require('../../03_sheet/sheets/tabs.js');
  const io = require('../../02_match/templates/sheet-io.js');
  const { loadTickets } = require('../../03_sheet/sheets/tickets.js');
  const { resolveSheetId } = require('../../03_sheet/sheets/probe.js');
  const { createClient } = require('../../03_sheet/sheets/client.js');
  const auth = require('../../03_sheet/sheets/auth.js');
  const client = createClient({ sheetId: resolveSheetId(opt.sheet), tokenProvider: (o) => auth.getToken({ keyPath: paths.SA_KEY, ...o }) });
  const now = Date.now();
  let weekEnd;
  try { weekEnd = opt.weekEnd || W.lastFinishedWeekEnd(now); W.weekOf(weekEnd); } catch (e) { console.error(e.message); return 2; }

  const safe = async (f) => { try { return await f(); } catch (_) { return null; } };
  const [dcTab, sends, templates, tickets, ex, actionsTab, weeklyTab, postsTab] = await Promise.all([
    tabs.readTab(client, 'DailyCounts'), io.loadSends(client), io.loadTemplates(client), safe(() => loadTickets(client)),
    safe(() => tabs.readTab(client, 'Exclude')), safe(() => tabs.readTab(client, 'Actions')), safe(() => tabs.readTab(client, 'Weekly')),
    safe(() => tabs.readTab(client, 'Posts')),
  ]);
  const posts = postsTab ? postsTab.rows.map((r) => Object.fromEntries(postsTab.header.map((h, i) => [h, r[i]]))) : [];
  let following = null;
  try { following = fs.readFileSync(paths.FOLLOWING, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')); } catch (_) { following = null; }

  let facts;
  try {
    facts = buildWeeklyFacts({
      weekEnd, now, dailyCounts: W.dailyCountsFromTab(dcTab), sends, templates, posts, tickets, excludeRows: ex && ex.rows, following, actionsTab,
      transcripts: transcriptStore(paths.TRANSCRIPTS),
      lastAsks: previousAsks({ weeklyTab, prevEnd: W.previousWeekEnd(weekEnd), weekStart: W.weekOf(weekEnd).start, loomDir: paths.REPORTS_WEEKLY_LOOM }),
    });
  } catch (e) {
    if (e instanceof ExclusionsUnreadable) { console.error(e.message); return 2; }
    throw e;
  }
  const dir = path.join(paths.WEEKLY_DATA, weekEnd);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'facts.json'), JSON.stringify(facts, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'excerpts.md'), renderExcerpts(facts) + '\n');
  const t = facts.totals;
  console.log(`week ${facts.week.label} (${weekEnd}): ${t.days_counted}/7 days counted; Welcome ${t.welcome_dms}, Killshots ${t.killshots}, Calls ${t.call_bookings}; ` +
    `${facts.leads.length} leads, ${facts.leads.filter((l) => l.stale).length} stale; not counted: ${facts.not_counted.join(', ') || 'none'}`);
  console.log(`wrote ${path.relative(paths.ROOT, dir)}/facts.json and excerpts.md`);
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(String((e && e.message) || e).slice(0, 300)); process.exitCode = 1; });
}

module.exports = { buildWeeklyFacts, renderExcerpts, cutAsks, previousAsks, looseStamp, ExclusionsUnreadable, parseArgs, EARLY_SIGNAL_SENDS };
