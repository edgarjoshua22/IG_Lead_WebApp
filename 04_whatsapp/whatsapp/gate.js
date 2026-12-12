'use strict';
// The automatic write gate for routine batches (match, call_booked, outbox): dry-run apply.js, check the limits
// and the per-kind approval, then apply. Never sends anything and never writes a phone number.
//   node 04_whatsapp/whatsapp/gate.js approve <kind> [--sheet test|live]     (run by the controller after Edgar's OK; default test)
// Approvals are per sheet (gate-approved.<sheet>.json): an approval given on the test sheet never counts on live.
const fs = require('node:fs');
const { renameSync } = require('../../_shared/lib/rename.js');
const path = require('node:path');
const cp = require('node:child_process');
const paths = require('../../_shared/lib/paths.js');

const MAX_BOOKINGS = 15;
const MAX_SENDS = 400;
const MAX_STAGE_CHANGES = 50;
// review: the admin's Match Review taps from the dashboard (match.js dashboardReviews); off until Edgar approves it.
const KINDS = ['match', 'outbox', 'call_booked', 'review', 'posts'];
const INITIAL = { match: true, outbox: true, call_booked: false, review: false };

const approvedFile = (sheet = 'test') => path.join(paths.WHATSAPP, `gate-approved.${sheet}.json`);
const hasField = (op, f) => op && op.fields && Object.prototype.hasOwnProperty.call(op.fields, f);

// Reasons the batch must not be applied, or []. sendsToday and bookingsToday = rows already in the Sheet for that
// Dublin day (the limits are per day, not per batch). A batch with no booking ops is never flagged for bookings.
function checkLimits(batch, { sendsToday = 0, bookingsToday = 0 } = {}) {
  const ops = (batch && batch.ops) || [];
  const reasons = [];
  const backfill = /backfill/.test(String((batch && batch.batch_id) || ''));
  const bookings = ops.filter((o) => o.op === 'update' && hasField(o, 'call_booked_at')).length;
  if (!backfill && bookings > 0 && bookings + bookingsToday > MAX_BOOKINGS) reasons.push(`more than ${MAX_BOOKINGS} call bookings`);
  const sends = ops.filter((o) => o.op === 'sends').reduce((n, o) => n + ((o.rows && o.rows.length) || 0), 0) + sendsToday;
  if (sends > MAX_SENDS) reasons.push(`more than ${MAX_SENDS} Sends`);
  const stages = ops.filter((o) => o.op === 'update' && hasField(o, 'stage')).length;
  if (stages > MAX_STAGE_CHANGES) reasons.push(`more than ${MAX_STAGE_CHANGES} stage changes`);
  return reasons;
}

// Created with the initial content on first read. An unreadable file fails closed (nothing approved).
function readApproved(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (!e || e.code !== 'ENOENT') return {};
    writeApproved(file, INITIAL);
    return { ...INITIAL };
  }
  try { const j = JSON.parse(raw); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch (_) { return {}; }
}

function writeApproved(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(obj) + '\n');
  renameSync(tmp, file);
}

const isApproved = (kind, { sheet = 'test', file = approvedFile(sheet) } = {}) => readApproved(file)[kind] === true;

function approve(kind, { sheet = 'test', file = approvedFile(sheet) } = {}) {
  if (!KINDS.includes(kind)) throw new Error(`unknown kind "${kind}" (use ${KINDS.join('|')})`);
  writeApproved(file, { ...readApproved(file), [kind]: true });
}

const defaultSpawn = (cmd, args) => cp.spawnSync(cmd, args, { encoding: 'utf8', cwd: paths.ROOT });
const applyArgs = (file, sheet, extra) => [path.join(paths.ROOT, '03_sheet', 'sheets', 'apply.js'), file, '--sheet', sheet, ...extra];

// First non-blank stderr line, trimmed and capped: apply.js writes every diagnostic to stderr.
const firstLine = (r) => String((r && r.stderr) || '').split(String.fromCharCode(10)).map((l) => l.trim()).find((l) => l) || '';
function forward(r, out, err) {
  if (!r) return;
  if (r.stdout) out(String(r.stdout).trimEnd());
  if (r.stderr) err(String(r.stderr).trim());
  if (r.error) err(String(r.error.message || r.error));
}
const withDetail = (head, r) => { const l = firstLine(r); return l ? `${head}: ${l.slice(0, 200)}` : head; };

// -> {applied, code, reasons, stage, wouldStop}. stage says where a stop happened: 'dry-run' (before anything was
// written, which covers the limits and the approval check) or 'apply' (the --apply run failed, so ops may have landed).
// A null file is a no-op success. apply:false stops after the dry-run: an unapproved kind is then reported in
// wouldStop (not reasons), so the dry-run is a faithful preview.
function land(file, { sheet = 'test', kind, spawn = defaultSpawn, apply = true, sendsToday = 0, bookingsToday = 0, approvedPath, out = () => {}, err = () => {} } = {}) {
  if (!file) return { applied: false, code: 0, reasons: [], stage: null, wouldStop: [] };
  const dry = spawn(process.execPath, applyArgs(file, sheet, []));
  forward(dry, out, err);
  const code = dry && typeof dry.status === 'number' ? dry.status : 1;
  const reasons = [];
  if (code !== 0) reasons.push(withDetail(`apply.js dry-run exited ${code}`, dry));
  let batch = null;
  try { batch = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { reasons.push('batch file unreadable'); }
  if (batch) reasons.push(...checkLimits(batch, { sendsToday, bookingsToday }));
  const approved = isApproved(kind, { file: approvedPath || approvedFile(sheet) });
  if (apply && !approved) reasons.push(`${kind} is not approved yet`);
  if (reasons.length) return { applied: false, code: code || 3, reasons, stage: 'dry-run', wouldStop: [] };
  if (!apply) return { applied: false, code: 0, reasons: [], stage: null, wouldStop: approved ? [] : [`${kind} is not approved yet`] };
  const run = spawn(process.execPath, applyArgs(file, sheet, ['--apply']));
  forward(run, out, err);
  const c = run && typeof run.status === 'number' ? run.status : 1;
  if (c === 0) return { applied: true, code: 0, reasons: [], stage: null, wouldStop: [] };
  return { applied: false, code: c, reasons: [withDetail(`apply.js --apply exited ${c}`, run)], stage: 'apply', wouldStop: [] };
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const si = argv.indexOf('--sheet');
  const sheet = si >= 0 ? argv[si + 1] : 'test';
  const [cmd, kind] = si >= 0 ? argv.filter((a, i) => i !== si && i !== si + 1) : argv;
  if (cmd !== 'approve' || !kind || (sheet !== 'test' && sheet !== 'live')) { console.error('usage: gate.js approve <match|outbox|call_booked|review|posts> [--sheet test|live]'); process.exitCode = 2; } else {
    try { approve(kind, { sheet }); console.log(`${kind} approved for automatic writes on the ${sheet} sheet`); } catch (e) { console.error(e.message); process.exitCode = 2; }
  }
}

module.exports = { checkLimits, isApproved, approve, approvedFile, land, INITIAL };
