'use strict';
// The 06:30 morning brief build: refresh the day's data through the automatic write gate, then queue the brief in the
// Outbox. Never sends anything: the WhatsApp service sends an approved brief from 07:00.
//   node 04_whatsapp/whatsapp/brief.js [--sheet test|live] [--apply] [--stale]
// Without --apply nothing is written to the Sheet (ingest, Config and notices are skipped; apply.js runs as a dry-run),
// but the batch files are still written to _archive/batches/.
// --stale skips the data refresh and builds from the Sheet as it is (the service's one automatic re-run after a failure).
// Exit codes: 0 the brief row was written (or none was needed), 3 the Outbox write was stopped, 4 another build holds
// brief.<sheet>.lock, 1 anything else.
const fs = require('node:fs');
const path = require('node:path');
const paths = require('../../_shared/lib/paths.js');
const core = require('../../01_capture/instagram/reader/core.js');
const text = require('./text.js');
const wio = require('./sheet-io.js');
const partialMod = require('./partial.js');
const { makeLandStep, dayPartial, landReviews } = require('./landing.js');
const { buildBrief } = require('./brief-build.js');
const exclusions = require('../../03_sheet/sheets/exclusions.js');
const tabs = require('../../03_sheet/sheets/tabs.js');
const S = require('../../03_sheet/sheets/schema.js');
const { dublinStamp } = require('../../03_sheet/sheets/time.js');

const LOCK_MAX_AGE_MS = 45 * 60000;
const EXIT_LOCKED = 4;
const USAGE = 'usage: brief.js [--sheet test|live] [--apply] [--stale]';

function parseArgs(argv) {
  const opt = { sheet: 'test', apply: false, stale: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') opt.apply = true;
    else if (a === '--stale') opt.stale = true;
    else if (a === '--sheet') {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value\n${USAGE}`);
      opt.sheet = argv[++i];
    } else throw new Error(`unknown argument ${a}\n${USAGE}`);
  }
  if (opt.sheet !== 'test' && opt.sheet !== 'live') throw new Error(`--sheet must be test or live\n${USAGE}`);
  return opt;
}

const cell = (r, header, name) => { const i = header.indexOf(name); return i >= 0 && r[i] !== undefined ? r[i] : ''; };
const txt = (v) => (v == null ? '' : String(v).trim());

// {handle -> {sender, ts (ms), display_name}} of each ticket's newest stored message; handles without one are absent.
function newestMessages(tickets, readMessages, root) {
  const out = {};
  for (const r of tickets.rows) {
    const handle = S.normHandle(r[0]);
    if (!handle || out[handle]) continue;
    let best = null;
    let name = '';
    let said = null; // the lead's own newest message, for the brief's italic line
    for (const m of readMessages(handle, { root })) {
      const ts = Date.parse(m.ts);
      if (!Number.isFinite(ts)) continue;
      if (best === null || ts >= best.ts) { best = { sender: m.sender, ts }; name = txt(m.display_name) || name; }
      if (m.sender !== 'Coach' && txt(m.text) && (said === null || ts >= said.ts)) said = { ts, text: txt(m.text) };
    }
    if (best) out[handle] = { ...best, display_name: name, ...(said ? { said: said.text } : {}) };
  }
  return out;
}

// True while a live process holds a fresh brief.<sheet>.lock (one lock per sheet: a test build never blocks a live one).
function lockHeld(dir, { now = Date.now(), isAlive, sheet = 'test' } = {}) {
  const alive = isAlive || ((p) => { try { process.kill(p, 0); return true; } catch (e) { return e.code === 'EPERM'; } });
  let held;
  try { held = JSON.parse(fs.readFileSync(path.join(dir, `brief.${sheet}.lock`), 'utf8')); } catch (_) { return false; }
  return !!(held && Number.isFinite(held.started) && now - held.started < LOCK_MAX_AGE_MS && alive(held.pid));
}

// Exclusive lock file {pid, started}. A lock older than 45 min or held by a dead pid is stale and taken over.
// Returns a release function, or null when another live build holds it.
function acquireLock(dir, { now = Date.now(), pid = process.pid, isAlive, sheet = 'test' } = {}) {
  const alive = isAlive || ((p) => { try { process.kill(p, 0); return true; } catch (e) { return e.code === 'EPERM'; } });
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `brief.${sheet}.lock`);
  for (let i = 0; i < 2; i++) {
    try {
      fs.writeFileSync(f, JSON.stringify({ pid, started: now }), { flag: 'wx' });
      return () => { try { fs.rmSync(f, { force: true }); } catch (_) { /* ignore */ } };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let held = null;
      try { held = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { /* unreadable: stale */ }
      const fresh = held && Number.isFinite(held.started) && now - held.started < LOCK_MAX_AGE_MS && alive(held.pid);
      if (fresh) return null;
      fs.rmSync(f, { force: true });
    }
  }
  return null;
}

function readFollowing(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (_) { throw new Error('the following list is unreadable, so the brief cannot be filtered safely'); }
  return raw.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

// deps: client, sheetId, spawn, ingest, now, out, err, root, batchesDir, matchingDir, seenFile, approvedPath, followingPath,
//       buildBooked, matchDays, readMessages, loadTickets (optional test stubs),
//       readerState() -> state, pauseInfo(now) -> {paused}, health() -> Promise<boolean>
async function run(argv, deps) {
  const opt = parseArgs(argv);
  let release = null;
  if (opt.apply && deps.lockDir) {
    release = acquireLock(deps.lockDir, { now: deps.now == null ? Date.now() : deps.now, sheet: opt.sheet });
    if (!release) { deps.err('another brief build is running (brief.lock is held)'); return EXIT_LOCKED; }
  }
  try { return await runLocked(opt, deps); } finally { if (release) release(); }
}

async function runLocked(opt, deps) {
  const { client, out } = deps;
  // Under --apply the service logs this output, and it must carry no handle or name: errors keep only their label.
  const err = opt.apply ? (m) => deps.err(String(m).split(': ')[0].slice(0, 120)) : deps.err;
  const now = deps.now == null ? Date.now() : deps.now;
  const { date: today } = core.dublinParts(now);
  const { addDays, writeBatch, matchDays: realMatch, dashboardReviews } = require('../../02_match/templates/match.js');
  const yesterday = addDays(today, -1);
  out(`brief for ${today}${opt.apply ? '' : ' (dry-run: nothing is written to the Sheet; batch files are still written)'}${opt.stale ? ' (stale data path)' : ''}`);

  const notify = async (t) => { if (opt.apply) await wio.appendNotice(client, { text: t, now: new Date(now) }); else out(`notice (not written): ${t}`); };
  const landStep = makeLandStep({ client, sheet: opt.sheet, apply: opt.apply, spawn: deps.spawn, approvedPath: deps.approvedPath, out, err, notify, day: today, quiet: opt.apply });
  const loadTickets = deps.loadTickets || (() => require('../../03_sheet/sheets/tickets.js').loadTickets(client));
  const readMessages = deps.readMessages || require('../../_tools/cli/transcript-tool.js').readMessages;

  const cfg = await wio.readConfig(client);
  // True when the step completed. A failure marks the data stale; the run carries on and still queues a brief.
  let stale = opt.stale;
  const step = async (name, fn) => {
    try { if (!(await fn())) stale = true; } catch (e) { err(`${name} failed: ${String((e && e.message) || e).slice(0, 200)}`); stale = true; }
  };

  if (!opt.stale) {
    // 1. ingest (it writes transcripts and ticket links, so a dry-run skips it)
    await step('ingest', async () => {
      if (!opt.apply) { out('ingest skipped (dry-run)'); return true; }
      const r = await deps.ingest({ client, now });
      if (r && r.locked) { out('ingest: another ingest holds the lock; skipped'); return true; }
      if (r && r.error) { err(`ingest failed: ${r.error}`); return false; }
      out('ingest done');
      return true;
    });

    // 2. call bookings for yesterday and today (live mode, with the manual-stage hook)
    await step('call_booked', async () => {
      const buildBooked = deps.buildBooked || require('../../02_match/calls/booked.js').buildBookedBatch;
      const booked = await buildBooked({ client, root: deps.root, days: [yesterday, today], mode: 'live', now, write: true, persistSeen: opt.apply, sheet: opt.sheet, seenFile: deps.seenFile, batchesDir: deps.batchesDir });
      out(`call bookings: ${JSON.stringify(booked.stats)}`);
      return landStep('call_booked', 'call_booked', booked.file);
    });

    // 2b. the admin's Match Review taps (their own batch, before the match step; a failure never marks the data stale)
    await landReviews({ landStep, build: () => (deps.reviews || dashboardReviews)({ client, batchesDir: deps.batchesDir, now, out, err }), apply: opt.apply, sheet: opt.sheet, approvedPath: deps.approvedPath, out, err });

    // 3. matches and counts, one day at a time (call_booked_at is read from the Sheet, so bookings landed first)
    const health = await deps.health();
    const matchDays = deps.matchDays || realMatch;
    const matchOne = (day, suffix, healthOk) => step(`match ${day}`, async () => {
      const part = await dayPartial(day, { state: deps.readerState(), pauseInfo: deps.pauseInfo(now), healthOk, client });
      const m = await matchDays({ client, root: deps.root, batchesDir: deps.batchesDir, matchingDir: deps.matchingDir, now, out, err }, [day], 'nightly', suffix, { partial: part.partial ? 'yes' : 'no' });
      return landStep('match', 'match', m.file);
    });
    // Yesterday is a finished day: the reader's state now says nothing about it, so only its logged flag counts.
    await matchOne(yesterday, 'brief_prev', true);
    await matchOne(today, 'brief_today', health);

    // 4. last_sender from the transcript store, only where it differs
    await step('last_sender', async () => {
      const t = await loadTickets();
      const msgs = newestMessages(t, readMessages, deps.root);
      const count = new Map();
      for (const r of t.rows) { const h = S.normHandle(r[0]); if (h) count.set(h, (count.get(h) || 0) + 1); }
      const ops = [];
      for (const r of t.rows) {
        const h = S.normHandle(r[0]);
        if (!h || count.get(h) !== 1 || !msgs[h]) continue; // a handle on two rows is left alone
        const want = msgs[h].sender === 'Coach' ? 'us' : 'them';
        const have = txt(cell(r, t.header, 'last_sender'));
        if (have !== want) ops.push({ op: 'update', handle: h, fields: { last_sender: want }, expect: { last_sender: have } });
      }
      out(`last_sender: ${ops.length} to change`);
      if (!ops.length) return true;
      return landStep('last_sender', 'match', writeBatch({ now, batchesDir: deps.batchesDir }, 'last_sender', ops));
    });

    // 5. the data is good only if steps 1-4 all completed
    if (!stale && opt.apply) {
      try { await tabs.setConfig(client, 'brief_last_good_at', dublinStamp(new Date(now))); } catch (e) { err(`could not record brief_last_good_at: ${String((e && e.message) || e).slice(0, 200)}`); }
    }
  }

  // 6. build the brief from the Sheet as it now is
  const staleSince = stale ? (partialMod.stampOf(cfg.brief_last_good_at).slice(0, 16) || 'older data') : undefined;
  const t = await loadTickets();
  const msgs = newestMessages(t, readMessages, deps.root);
  const exTabs = await tabs.readTab(client, 'Exclude');
  const tk = t.rows.map((r) => ({ handle: r[0], stage: cell(r, t.header, 'stage'), dnc: cell(r, t.header, 'dnc'), she_follows_now: cell(r, t.header, 'she_follows_now'), gender: cell(r, t.header, 'gender') }));
  const { isExcluded } = exclusions.build({ tickets: tk, excludeRows: exTabs.rows, followingHandles: readFollowing(deps.followingPath || paths.FOLLOWING) });
  // Done / No taps from the dashboard (Actions tab); a failed read hides nobody and is reported.
  const actions = await require('../../03_sheet/sheets/lead-state.js').readActions(client, deps.loadActions, err);
  const body = buildBrief({ tickets: t, lastMsgs: msgs, isExcluded, now: new Date(now), staleSince, actions });
  if (opt.apply) {
    // The text names leads, and --apply output goes to the service log: print counts only. The full text is for dry-runs.
    const lines = body.split('\n');
    const n = (re) => Number((re.exec(body) || [0, 0])[1]);
    const calls = lines.filter((l) => /^• (Today|Tomorrow|Zoom link owed)/.test(l)).length;
    out(`brief: ${lines.length} lines, needs=${n(/Needs you today\* \((\d+)\)/)} followups=${n(/Follow-ups\* \((\d+)\)/)} calls=${calls}`);
  } else out(`brief:\n${body}`);

  // 7. the Outbox row. A brief in flight or already gone today is never doubled; an unsent one is replaced.
  const rows = (await wio.loadOutbox(client)).filter((o) => o.kind === 'brief' && partialMod.stampOf(o.created_at).slice(0, 10) === today);
  const held = rows.find((o) => ['sent', 'sending', 'check'].includes(o.status));
  if (held) { out(`brief for ${today}: a row is ${held.status}, so no new row was added.`); return 0; }
  const auto = cfg.auto_approve_brief === true;
  const ops = rows.filter((o) => o.status === 'pending' || o.status === 'approved').map((o) => ({ op: 'outbox_cancel', outbox_id: o.outbox_id, expect_status: o.status }));
  ops.push({ op: 'outbox', row: { outbox_id: text.outboxId('brief', now), kind: 'brief', recipient: 'coach', body, status: auto ? 'approved' : 'pending', ...(auto ? { approved_by: 'auto' } : {}) } });
  const file = writeBatch({ now, batchesDir: deps.batchesDir }, 'outbox', ops);
  if (!(await landStep('outbox', 'outbox', file))) return 3;

  // 8. the approval notice (an auto-approved brief needs none)
  // The row has landed: a failure here must not turn into a failed build.
  if (!auto) {
    try {
      const link = text.outboxLink(deps.sheetId, await wio.outboxGid(client), cfg.dashboard_url);
      await notify(text.notice('briefReady', { link }));
    } catch (e) { err(`the brief is queued but the approval notice failed: ${String((e && e.message) || e).slice(0, 200)}`); }
  }
  return 0;
}

async function main(argv) {
  let opt;
  try { opt = parseArgs(argv); } catch (e) { console.error(e.message); return 2; }
  const { resolveSheetId } = require('../../03_sheet/sheets/probe.js');
  const { createClient } = require('../../03_sheet/sheets/client.js');
  const auth = require('../../03_sheet/sheets/auth.js');
  const sheetId = resolveSheetId(opt.sheet);
  const client = createClient({ sheetId, tokenProvider: (o) => auth.getToken({ keyPath: paths.SA_KEY, ...o }) });
  const store = require('../../01_capture/instagram/reader/store.js').createStore();
  return run(argv, {
    client, sheetId, spawn: undefined, ingest: require('../../01_capture/instagram/ingest.js').run, now: Date.now(),
    out: (s) => console.log(s), err: (s) => console.error(s),
    root: paths.TRANSCRIPTS, batchesDir: paths.ARCHIVE_BATCHES, matchingDir: paths.MATCHING, followingPath: paths.FOLLOWING, lockDir: paths.WHATSAPP,
    seenFile: require('../../02_match/calls/booked.js').seenFileFor(opt.sheet),
    readerState: () => store.readState(), pauseInfo: (n) => store.pauseInfo(n), health: () => partialMod.readerHealth({}),
  });
}

if (require.main === module) {
  main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(String((e && e.message) || e).slice(0, 200)); process.exitCode = 1; });
}

module.exports = { run, parseArgs, newestMessages, acquireLock, lockHeld, EXIT_LOCKED };
