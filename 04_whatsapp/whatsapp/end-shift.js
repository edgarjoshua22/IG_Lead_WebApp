'use strict';
// /end-shift: ingest the day's Instagram data, land the call-booked and match batches through the automatic gate,
// and queue the Outbounds WhatsApp message in the Outbox. Never sends anything: the WhatsApp service sends approved rows.
//   node 04_whatsapp/whatsapp/end-shift.js [--sheet test|live] [--apply] [--date yyyy-MM-dd]
// Without --apply nothing is written to the Sheet (ingest and notices are skipped; apply.js runs as a dry-run).
const path = require('node:path');
const paths = require('../../_shared/lib/paths.js');
const core = require('../../01_capture/instagram/reader/core.js');
const text = require('./text.js');
const wio = require('./sheet-io.js');
const partialMod = require('./partial.js');
const { makeLandStep, dayPartial, landReviews } = require('./landing.js');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const USAGE = 'usage: end-shift.js [--sheet test|live] [--apply] [--date yyyy-MM-dd]';

// The Dublin date of now, minus one day before 04:00 Dublin (a late shift runs past midnight).
function shiftDay(now) {
  const p = core.dublinParts(now);
  if (p.minutes >= 240) return p.date;
  const { addDays } = require('../../02_match/templates/match.js');
  return addDays(p.date, -1);
}

function parseArgs(argv) {
  const opt = { sheet: 'test', apply: false, date: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') opt.apply = true;
    else if (a === '--sheet' || a === '--date') {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value\n${USAGE}`);
      opt[a.slice(2)] = argv[++i];
    } else throw new Error(`unknown argument ${a}\n${USAGE}`);
  }
  if (opt.sheet !== 'test' && opt.sheet !== 'live') throw new Error(`--sheet must be test or live\n${USAGE}`);
  if (opt.date !== null && !DATE_RE.test(opt.date)) throw new Error(`--date must be yyyy-MM-dd\n${USAGE}`);
  return opt;
}

// deps: client, sheetId, spawn, ingest, now, out, err, root, batchesDir, matchingDir, seenFile, approvedPath,
//       buildBooked and matchDays (optional test stubs), readerState() -> state, pauseInfo(now) -> {paused}, health() -> Promise<boolean>
async function run(argv, deps) {
  const opt = parseArgs(argv);
  const { client, out, err } = deps;
  const now = deps.now == null ? Date.now() : deps.now;
  const day = opt.date || shiftDay(now);
  out(`shift day ${day}${opt.apply ? '' : ' (dry-run: nothing is written to the Sheet)'}`);

  const notify = async (t) => { if (opt.apply) await wio.appendNotice(client, { text: t, now: new Date(now) }); else out(`notice (not written): ${t}`); };
  // Lands one batch; a stop sends the gateStopped notice and ends the run with exit 3.
  const landStep = makeLandStep({ client, sheet: opt.sheet, apply: opt.apply, spawn: deps.spawn, approvedPath: deps.approvedPath, out, err, notify, day });

  // 1. ingest (it writes transcripts and ticket links, so a dry-run skips it)
  if (opt.apply) {
    const r = await deps.ingest({ client, now });
    if (r && r.locked) out('ingest: another ingest holds the lock; skipped');
    else if (r && r.error) { err(`ingest failed: ${r.error}`); return 1; }
    else out('ingest done');
  } else out('ingest skipped (dry-run)');

  // 2. call bookings (live mode, with the manual-stage hook)
  const buildBooked = deps.buildBooked || require('../../02_match/calls/booked.js').buildBookedBatch;
  const booked = await buildBooked({ client, root: deps.root, days: [day], mode: 'live', now, write: true, persistSeen: opt.apply, sheet: opt.sheet, seenFile: deps.seenFile, batchesDir: deps.batchesDir });
  out(`call bookings: ${JSON.stringify(booked.stats)}`);
  if (!(await landStep('call_booked', 'call_booked', booked.file))) return 3;

  // 2b. the admin's Match Review taps (their own batch, before the match step; a failure does not stop the run)
  const { matchDays: realMatch, writeBatch, dashboardReviews } = require('../../02_match/templates/match.js');
  await landReviews({ landStep, build: () => (deps.reviews || dashboardReviews)({ client, batchesDir: deps.batchesDir, now, out, err }), apply: opt.apply, sheet: opt.sheet, approvedPath: deps.approvedPath, out, err });

  // 3. matches and counts (call_booked_at is read from the Sheet, so bookings land first)
  const health = await deps.health();
  const part = await dayPartial(day, { state: deps.readerState(), pauseInfo: deps.pauseInfo(now), healthOk: health, client });
  const readerDown = part.reasons.includes('reader-down');
  const m = await (deps.matchDays || realMatch)({ client, root: deps.root, batchesDir: deps.batchesDir, matchingDir: deps.matchingDir, now, out, err }, [day], 'end_shift', 'end_shift', { partial: part.partial ? 'yes' : 'no' });
  if (!(await landStep('match', 'match', m.file))) return 3;
  const counts = m.counts[0];
  if (!counts) { out('no templates yet, so no counts: the Outbounds message is not built'); return 0; }

  // 4. the Outbounds message
  const prefix = `outbounds-${day}-`;
  const existing = (await wio.loadOutbox(client)).filter((o) => String(o.outbox_id).startsWith(prefix));
  if (existing.some((o) => o.status === 'sent')) { out(`outbounds for ${day}: already sent`); return 0; }
  // sending, or check (unknown whether it went): never replace it, a replacement could reach Coach twice.
  const held = existing.find((o) => o.status === 'sending' || o.status === 'check');
  if (held) { out(`outbounds for ${day}: a row is ${held.status} (it may already have gone), so no new row was added. Look at the chat, then settle that row in the Outbox.`); return 0; }
  const body = text.outboundsText({ welcome_dms: counts.welcome_dms, killshots: counts.killshots, call_bookings: counts.call_bookings, partial: part.partial });
  out(`message: ${body}`);
  const cfg = await wio.readConfig(client);
  const auto = cfg.auto_approve_outbounds === true;
  // The id carries the shift day (not the clock's date), so a run after midnight still finds its own earlier row.
  const id = text.outboxId('outbounds', now).replace(/^outbounds-\d{4}-\d{2}-\d{2}/, `outbounds-${day}`);
  const ops = existing
    .filter((o) => ['pending', 'approved', 'failed'].includes(o.status))
    .map((o) => ({ op: 'outbox_cancel', outbox_id: o.outbox_id, expect_status: o.status }));
  ops.push({ op: 'outbox', row: { outbox_id: id, kind: 'outbounds', recipient: 'coach', body, status: auto ? 'approved' : 'pending', ...(auto ? { approved_by: 'auto' } : {}) } });
  const file = writeBatch({ now, batchesDir: deps.batchesDir }, 'outbox', ops);
  if (!(await landStep('outbox', 'outbox', file))) return 3;

  // 5. notices
  if (readerDown) await notify(text.notice('readerDown'));
  if (!auto) {
    const link = text.outboxLink(deps.sheetId, await wio.outboxGid(client), cfg.dashboard_url);
    await notify(text.notice('approval', { what: 'Outbounds', link }));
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
    root: paths.TRANSCRIPTS, batchesDir: paths.ARCHIVE_BATCHES, matchingDir: paths.MATCHING,
    seenFile: require('../../02_match/calls/booked.js').seenFileFor(opt.sheet),
    readerState: () => store.readState(), pauseInfo: (n) => store.pauseInfo(n), health: () => partialMod.readerHealth({}),
  });
}

if (require.main === module) {
  main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(String((e && e.message) || e).slice(0, 200)); process.exitCode = 1; });
}

module.exports = { run, shiftDay, parseArgs };
