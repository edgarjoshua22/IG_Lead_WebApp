'use strict';
// Match CLI: turns the coach's outbound DMs into person-level Sends rows and daily counts.
// READS the sheet (Templates, Sends, Tickets, Exclude); writes only a batch file (landed later by
// 03_sheet/sheets/apply.js) and data/matching/review.json. Never writes to the sheet.
const fs = require('node:fs');
const path = require('node:path');
const paths = require('../../_shared/lib/paths.js');
const { dublinStamp, dublinDate } = require('../../03_sheet/sheets/time.js');
const { validateBatch, sendsFingerprint } = require('../../03_sheet/sheets/batch-schema.js');
const exclusions = require('../../03_sheet/sheets/exclusions.js');
const tabs = require('../../03_sheet/sheets/tabs.js');
const tickets = require('../../03_sheet/sheets/tickets.js');
const { loadSequences } = require('./sequences.js');
const { matchSequence } = require('./matcher.js');
const { sendId, isCounted, planSends, countDay } = require('./plan.js');
const io = require('./sheet-io.js');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const GENERAL = 'General chats (not from a post)';
const USAGE = [
  'usage:',
  '  match.js day <yyyy-MM-dd> [<yyyy-MM-dd> ...] [--sheet test|live] [--source nightly|end_shift] [--partial yes|no]',
  '  match.js backfill --days <n> [--sheet test|live]',
  '  match.js review list | confirm <send_id> --by <name> | reject <send_id> --by <name> [--sheet test|live]',
  '  match.js report <yyyy-MM-dd> [--sheet test|live]',
].join('\n');

class Usage extends Error {}

const normHandle = (h) => String(h == null ? '' : h).trim().toLowerCase().replace(/^@/, '');

function validDate(s) {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(Date.parse(s + 'T00:00:00Z'));
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}

// Calendar-date arithmetic on a yyyy-MM-dd string (pure UTC, no clock involved).
function addDays(ymd, n) {
  const d = new Date(Date.parse(ymd + 'T00:00:00Z'));
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function parseArgs(argv) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      if (!['--sheet', '--source', '--days', '--by', '--partial'].includes(a)) throw new Usage(`unknown option ${a}`);
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) throw new Usage(`${a} needs a value`);
      opt[a.slice(2)] = argv[++i];
    } else pos.push(a);
  }
  return { pos, opt };
}

// "2026-11-28 09:00:00" -> "20261128-090000"
const stampCompact = (now) => dublinStamp(new Date(now)).replace(/[-:]/g, '').replace(' ', '-');

// extra: optional top-level fields (match batches pass expect_sends; seed batches pass nothing).
function writeBatch(deps, suffix, ops, extra = {}) {
  const base = `batch-${stampCompact(deps.now)}-${suffix}`;
  const batch = { batch_id: base, ...extra, ops };
  const errs = validateBatch(batch);
  if (errs.length) throw new Error('batch failed validation:\n  ' + errs.join('\n  '));
  fs.mkdirSync(deps.batchesDir, { recursive: true });
  const file = path.join(deps.batchesDir, base + '.json');
  try {
    fs.writeFileSync(file, JSON.stringify(batch, null, 2) + '\n', { flag: 'wx' });
  } catch (e) {
    if (e.code === 'EEXIST') throw new Error(`batch file already exists (two runs in the same second): ${file}`);
    throw e;
  }
  return file;
}

// Upsert by key, keep other keys, atomic (temp + rename).
function mergeReview(deps, items) {
  const keys = Object.keys(items);
  if (!keys.length) return;
  const file = path.join(deps.matchingDir, 'review.json');
  let cur = {};
  try { cur = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (e) { if (e.code !== 'ENOENT') throw e; }
  for (const k of keys) cur[k] = items[k];
  fs.mkdirSync(deps.matchingDir, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(cur, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

const seqText = (seq) => seq.msgs.map((m) => m.text).join('\n');

function reviewItems(review, sequences) {
  const out = {};
  for (const it of review) {
    const seq = it.send_id
      ? sequences.find((s) => s.handle === it.handle && sendId(s.handle, it.template_id, s.startTs) === it.send_id)
      : sequences.find((s) => s.handle === it.handle && s.day === it.day && s.blocked);
    out[it.send_id || `blocked:${it.handle}:${it.day}`] = { ...it, text: seq ? seqText(seq) : '' };
  }
  return out;
}

function summary({ rows, review, counts, file }) {
  const f = rows.filter((r) => r.match === 'full').length;
  const p = rows.filter((r) => r.match === 'partial').length;
  const b = review.filter((r) => r.reason === 'blocked').length;
  const sum = (k) => counts.reduce((a, c) => a + c[k], 0);
  return `${rows.length} new sends (${f} full, ${p} partial, ${b} blocked) · welcome ${sum('welcome_dms')} · killshots ${sum('killshots')} · calls ${sum('call_bookings')} · batch ${file}`;
}

// I2: the Sends rows this batch was planned against. apply.js refuses the batch once Sends has changed, because its
// daily_counts would then be stale (recovery: re-run match.js).
const expectSends = (sends) => ({ expect_sends: { rows: sends.length, hash: sendsFingerprint(sends) } });

// partial is omitted when absent: an upsert that carries it would overwrite an existing value with blank.
const countOp = (c, source = 'nightly', partial) => ({
  op: 'daily_counts', date: c.date, welcome_dms: c.welcome_dms, killshots: c.killshots, call_bookings: c.call_bookings, source,
  ...(partial ? { partial } : {}),
});

// Local diagnostics only (stderr): date cells the counts could not read.
function warnUnreadable(deps, sends, calls) {
  if (sends && sends.unreadable > 0) deps.err(`warning: ${sends.unreadable} unreadable Sends sent_at cells`);
  if (calls && calls.unreadable > 0) deps.err(`warning: ${calls.unreadable} unreadable call_booked_at cells`);
}

// planSends dedupes against non-rejected rows only, and send_id is deterministic, so a rejected partial would be
// planned again with the same id and apply.js would refuse the whole batch. Drop any planned row whose id is
// already in Sends, with its review item.
function planNew(sequences, templates, existing, source) {
  const have = new Set(existing.map((r) => r.send_id));
  const p = planSends({ sequences, templates, existingSends: existing, source });
  return { rows: p.rows.filter((r) => !have.has(r.send_id)), review: p.review.filter((i) => !i.send_id || !have.has(i.send_id)), skippedEarlier: p.skippedEarlier };
}

// Returns {file, counts, rows}; file is null when there are no templates (nothing written).
async function matchDays(deps, days, source, suffix, { partial } = {}) {
  const templates = await io.loadTemplates(deps.client);
  if (!templates.length) { deps.out('no templates yet'); return { file: null, counts: [], rows: [] }; }
  const existing = await io.loadSends(deps.client);
  const calls = await io.callBookingsByDate(deps.client);
  warnUnreadable(deps, existing, calls);
  const sequences = loadSequences({ root: deps.root, days: new Set(days) });
  const { rows, review, skippedEarlier } = planNew(sequences, templates, existing, source);
  // I4: the first backfill must land before any nightly day run; otherwise a later re-send holds the pair.
  if (source === 'backfill' && skippedEarlier > 0) deps.err(`warning: ${skippedEarlier} earlier first sends were skipped because a later row already exists; see docs`);
  const all = existing.concat(rows);
  const counts = days.map((d) => countDay({ day: d, sends: all, callBookings: calls }));
  const ops = [];
  if (rows.length) ops.push({ op: 'sends', rows });
  // A backfill's counts keep the 'nightly' label they always carried.
  for (const c of counts) ops.push(countOp(c, source === 'backfill' ? 'nightly' : source, partial));
  const file = writeBatch(deps, suffix, ops, expectSends(existing));
  mergeReview(deps, reviewItems(review, sequences));
  deps.out(summary({ rows, review, counts, file }));
  return { file, counts, rows };
}

async function reviewCmd(deps, pos, opt) {
  const sub = pos[0];
  if (sub === 'list') {
    if (pos.length !== 1) throw new Usage('review list takes no arguments');
    const sends = await io.loadSends(deps.client);
    const pending = sends.filter((r) => r.match === 'partial' && r.reviewed_by === '');
    let store = {};
    try { store = JSON.parse(fs.readFileSync(path.join(deps.matchingDir, 'review.json'), 'utf8')) || {}; } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (!pending.length) { deps.out('no partial matches waiting for review'); return 0; }
    for (const r of pending) {
      const it = store[r.send_id];
      if (!it) { deps.out(`${r.send_id} ${r.handle} ${r.template_id} (no local detail)`); continue; }
      const text = String(it.text || '').replace(/\s+/g, ' ');
      deps.out(`${r.send_id} ${r.handle} ${r.template_id} perMsg=${JSON.stringify(it.perMsg || [])}
  ${text.slice(0, 120)}`);
    }
    return 0;
  }
  if (sub !== 'confirm' && sub !== 'reject') throw new Usage('review needs list, confirm or reject');
  if (pos.length !== 2) throw new Usage(`review ${sub} needs exactly one send_id`);
  const id = pos[1];
  const by = (deps.by || '').trim();
  if (!by) throw new Usage(`review ${sub} needs --by <name>`);
  const sends = await io.loadSends(deps.client);
  const row = sends.find((r) => r.send_id === id);
  if (!row) throw new Usage(`unknown send_id ${id}`);
  if (row.match !== 'partial') throw new Usage(`send_id ${id} has match "${row.match}"; only a partial match can be reviewed`);
  const day = String(row.sent_at || '').slice(0, 10);
  if (!validDate(day)) throw new Error(`send ${id} has no readable sent_at`);
  const next = sends.map((r) => (r === row ? { ...r, match: sub === 'reject' ? 'rejected' : 'partial', reviewed_by: by } : r));
  const calls = await io.callBookingsByDate(deps.client);
  warnUnreadable(deps, sends, calls);
  const c = countDay({ day, sends: next, callBookings: calls });
  const file = writeBatch(deps, 'review', [{ op: 'sends_review', send_id: id, decision: sub, by }, countOp(c)], expectSends(sends));
  deps.out(summary({ rows: [], review: [], counts: [c], file }));
  return 0;
}

// 6b step 2b: the admin's Match Review taps on the dashboard (Actions rows match_confirm | match_reject, reason =
// send_id), as one `review` batch planned against Sends as it is now. Only the newest tap per send_id on a row still
// waiting goes in (a row settled by the CLI or by an earlier batch is skipped, so a stale tap never makes apply.js
// refuse the batch); one daily_counts op per touched day, counted with all of them applied. Run by the 06:30 brief and
// /end-shift before their match step, which then plans against the reviewed Sends. -> {file, n}; file null when none.
async function dashboardReviews(deps) {
  const ra = require('./review-actions.js');
  const sends = await io.loadSends(deps.client);
  const actions = await tabs.readTab(deps.client, 'Actions');
  const plan = ra.planDecisions({ sends, decisions: ra.latestDecisions(actions, io.cellStamp) });
  if (!plan.length) { deps.out('dashboard reviews: none to apply'); return { file: null, n: 0 }; }
  const by = new Map(plan.map((p) => [p.send_id, p]));
  const next = sends.map((r) => { const p = by.get(r.send_id); return p ? { ...r, match: p.decision === 'reject' ? 'rejected' : 'partial', reviewed_by: p.by } : r; });
  const calls = await io.callBookingsByDate(deps.client);
  warnUnreadable(deps, sends, calls);
  const ops = plan.map((p) => ({ op: 'sends_review', send_id: p.send_id, decision: p.decision, by: p.by }));
  for (const day of [...new Set(plan.map((p) => p.day))].sort()) ops.push(countOp(countDay({ day, sends: next, callBookings: calls })));
  const file = writeBatch(deps, 'review', ops, expectSends(sends));
  const yes = plan.filter((p) => p.decision === 'confirm').length;
  deps.out(`dashboard reviews: ${plan.length} (${yes} confirmed, ${plan.length - yes} rejected) · batch ${file}`);
  return { file, n: plan.length };
}

function ticketObjects({ header, rows }) {
  const at = (r, n) => { const i = header.indexOf(n); return i >= 0 ? r[i] : ''; };
  return rows.map((r) => ({ handle: at(r, 'handle'), stage: at(r, 'stage'), dnc: at(r, 'dnc'), she_follows_now: at(r, 'she_follows_now'), gender: at(r, 'gender') }));
}

async function reportCmd(deps, day) {
  const templates = await io.loadTemplates(deps.client);
  const sends = await io.loadSends(deps.client);
  const calls = await io.callBookingsByDate(deps.client);
  warnUnreadable(deps, sends, calls);
  const tk = ticketObjects(await tickets.loadTickets(deps.client));
  const excludeRows = (await tabs.readTab(deps.client, 'Exclude')).rows;
  let following = null;
  try {
    following = fs.readFileSync(deps.followingPath, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  } catch (_) {
    deps.err('warning: following list unreadable; every accounts list is left empty');
  }
  const { isExcluded } = exclusions.build({ tickets: tk, excludeRows, followingHandles: following });

  const emit = (g) => ({
    post: g.post,
    outbound: g.people.size,
    partial_pending: g.pending,
    accounts: [...g.people.values()].filter((h) => !isExcluded(h).excluded),
  });
  const groups = new Map();
  const grp = (post) => { if (!groups.has(post)) groups.set(post, { post, people: new Map(), pending: 0 }); return groups.get(post); };
  const seen = new Set();
  const today = sends
    .filter((r) => String(r.sent_at).slice(0, 10) === day && !seen.has(r.send_id) && seen.add(r.send_id))
    .sort((a, b) => (a.template_id < b.template_id ? -1 : a.template_id > b.template_id ? 1 : 0));
  for (const r of today) {
    if (isCounted(r)) grp(r.template_id).people.set(normHandle(r.handle), r.handle);
    else if (r.match === 'partial') grp(r.template_id).pending++;
  }
  const posts = [...groups.values()].map(emit);

  const fb = new Map();
  const sequences = loadSequences({ root: deps.root, days: new Set([day]) });
  // Unmatched, or matched only to rows the coach rejected (nothing counted for that person on those templates).
  const rejectedOnly = (s, ms) => {
    let rej = false;
    for (const m of ms) {
      const mine = sends.filter((r) => normHandle(r.handle) === normHandle(s.handle) && r.template_id === m.template_id);
      if (mine.some((r) => r.match !== 'rejected')) return false;
      if (mine.some((r) => r.send_id === sendId(s.handle, m.template_id, s.startTs))) rej = true;
    }
    return rej;
  };
  for (const s of sequences) {
    if (s.blocked) continue;
    const ms = matchSequence(s, templates);
    if (ms.length && !rejectedOnly(s, ms)) continue;
    const post = s.label || GENERAL;
    if (!fb.has(post)) fb.set(post, { post, people: new Map(), pending: 0 });
    fb.get(post).people.set(normHandle(s.handle), s.handle);
  }
  // Labelled groups alphabetically, the unlabelled bucket last, so the output is stable.
  const fbKeys = [...fb.keys()].sort((a, b) => (a === GENERAL) - (b === GENERAL) || (a < b ? -1 : a > b ? 1 : 0));
  for (const k of fbKeys) posts.push(emit(fb.get(k)));

  const unapplied = planNew(sequences, templates, sends, 'nightly').rows.length;
  if (unapplied) deps.err(`warning: ${unapplied} matched sends for ${day} are not in the Sends tab yet (apply the day batch, or re-run day if templates changed)`);
  const c = countDay({ day, sends, callBookings: calls });
  deps.out(JSON.stringify({ day, unapplied_sends: unapplied, posts, counts: { welcome_dms: c.welcome_dms, killshots: c.killshots, call_bookings: c.call_bookings } }, null, 2));
  return 0;
}

async function run(argv, deps) {
  const d = {
    out: (s) => process.stdout.write(s + '\n'),
    err: (s) => process.stderr.write(s + '\n'),
    now: Date.now(),
    ...deps,
  };
  try {
    const { pos, opt } = parseArgs(argv);
    const cmd = pos[0];
    const rest = pos.slice(1);
    if (cmd === 'day') {
      // I3: one or more dates (deduped, sorted), one batch, one daily_counts op per date.
      if (!rest.length || !rest.every(validDate)) throw new Usage('day needs one or more dates yyyy-MM-dd');
      const source = opt.source || 'nightly';
      if (!['nightly', 'end_shift'].includes(source)) throw new Usage('--source must be nightly or end_shift');
      if (opt.days || opt.by) throw new Usage('day takes only --sheet, --source and --partial');
      if (opt.partial !== undefined && !['yes', 'no'].includes(opt.partial)) throw new Usage('--partial must be yes or no');
      await matchDays(d, [...new Set(rest)].sort(), source, 'match', { partial: opt.partial });
      return 0;
    }
    if (cmd === 'backfill') {
      if (rest.length || opt.source || opt.by || opt.partial) throw new Usage('backfill takes only --days and --sheet');
      if (!/^\d+$/.test(opt.days || '') || Number(opt.days) < 1) throw new Usage('backfill needs --days <n>, a positive integer');
      const yesterday = addDays(dublinDate(new Date(d.now)), -1);
      const days = [];
      for (let i = Number(opt.days) - 1; i >= 0; i--) days.push(addDays(yesterday, -i));
      await matchDays(d, days, 'backfill', 'backfill');
      return 0;
    }
    if (cmd === 'review') {
      if (opt.source || opt.days || opt.partial) throw new Usage('review takes only --by and --sheet');
      return await reviewCmd({ ...d, by: opt.by }, rest, opt);
    }
    if (cmd === 'report') {
      if (rest.length !== 1 || !validDate(rest[0]) || opt.source || opt.days || opt.by || opt.partial) throw new Usage('report needs one date yyyy-MM-dd');
      return await reportCmd(d, rest[0]);
    }
    throw new Usage('unknown or missing command');
  } catch (e) {
    if (e instanceof Usage) { d.err(`${e.message}\n${USAGE}`); return 2; }
    d.err(e.message || String(e));
    return 1;
  }
}

async function main(argv) {
  const i = argv.indexOf('--sheet');
  const which = (i >= 0 && argv[i + 1]) || 'test';
  let client;
  try {
    const { resolveSheetId } = require('../../03_sheet/sheets/probe');
    const { createClient } = require('../../03_sheet/sheets/client');
    const auth = require('../../03_sheet/sheets/auth');
    client = createClient({ sheetId: resolveSheetId(which), tokenProvider: (o) => auth.getToken({ keyPath: paths.SA_KEY, ...o }) });
  } catch (e) {
    console.error(e.message);
    return 1;
  }
  return run(argv, {
    client,
    root: paths.TRANSCRIPTS,
    batchesDir: paths.ARCHIVE_BATCHES,
    matchingDir: paths.MATCHING,
    followingPath: paths.FOLLOWING,
    now: Date.now(),
  });
}

if (require.main === module) main(process.argv.slice(2)).then((c) => { process.exitCode = c; });

module.exports = { run, main, writeBatch, addDays, matchDays, dashboardReviews };
