#!/usr/bin/env node
/**
 * outcome-capture.js - close the loop after a call.
 *
 * The `outcome` column has always allowed signed / not-now / no-budget /
 * wrong-fit / ghosted / declined. It just never gets filled, so call
 * conversion has never been measurable. Only Coach knows the answers, so
 * this makes asking and applying them cheap.
 *
 *   node _tools/cli/outcome-capture.js pending
 *       -> who reached a call with no outcome recorded, as an answer sheet
 *
 *   node _tools/cli/outcome-capture.js template > answers.txt
 *       -> the same list as a fill-in-the-blank file
 *
 *   node _tools/cli/outcome-capture.js apply answers.txt
 *       -> validates the answers and writes scratch_batchN.gs ready to push
 *
 *   node _tools/cli/outcome-capture.js stats
 *       -> call conversion, once outcomes exist
 *
 * Answer file format - one per line, blank/unknown lines ignored:
 *   handle: outcome            # optional free-text note after a second colon
 *   lead_example6: signed
 *   lead_example9: ghosted : never came back after the call
 */

const fs = require('fs');
const path = require('path');

const OUTCOMES = ['signed', 'not-now', 'no-budget', 'wrong-fit', 'ghosted', 'declined', 'time-waster'];
const CALL_STAGES = /^(5-Call Agreed|6-Call Booked|7-Call Done)/;
const P = require('../../_shared/lib/paths');
const TICKETS = P.TICKETS_CSV;

// Dublin date, never the machine clock (fixed UTC+8, no DST).
const dublinToday = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin' }).format(new Date());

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

function load() {
  if (!fs.existsSync(TICKETS)) {
    console.error('No Tickets CSV at ' + TICKETS + ' - export gid=1221509658 first.');
    process.exit(2);
  }
  const rows = parseCsv(fs.readFileSync(TICKETS, 'utf8'));
  const hdr = rows[0], ci = n => hdr.indexOf(n);
  const recs = rows.slice(1).filter(r => (r[0] || '').trim()).map(r => ({
    handle: (r[0] || '').trim(),
    name: (r[ci('name')] || '').trim(),
    stage: (r[ci('stage')] || '').trim(),
    outcome: (r[ci('outcome')] || '').trim(),
    callAt: (r[ci('call_datetime')] || '').trim(),
    attended: (r[ci('call_attended')] || '').trim()
  }));
  return recs;
}

// A lead who attended a call and has since moved on (9-Nurture) still reached a call.
// Filtering on the live call stages alone dropped every one of them - which is every
// not-now - from both the ask-loop and the conversion denominator.
const reachedCall = r => CALL_STAGES.test(r.stage) || r.stage === '8-Client' ||
  r.attended || r.outcome;
const pendingOf = recs => recs.filter(r => (CALL_STAGES.test(r.stage) || r.attended) && !r.outcome);

function cmdPending() {
  const recs = load();
  const p = pendingOf(recs);
  const withOutcome = recs.filter(r => reachedCall(r) && r.outcome);
  console.log('Reached a call: ' + (p.length + withOutcome.length) +
    ' | outcome recorded: ' + withOutcome.length + ' | MISSING: ' + p.length);
  if (!p.length) { console.log('\nNothing outstanding.'); return; }
  console.log('\nAsk Coach about these. One word each:\n');
  p.sort((a, b) => (b.callAt || '').localeCompare(a.callAt || ''));
  p.forEach(r => {
    const who = r.name || r.handle;
    const when = r.callAt ? ('call ' + r.callAt.slice(0, 16)) : 'no call date recorded';
    const att = r.attended ? (', ' + r.attended) : '';
    console.log('  ' + who + (r.name ? ' (' + r.handle + ')' : '') + ' - ' + when + att);
  });
  console.log('\nAllowed answers: ' + OUTCOMES.join(' / '));
}

function cmdTemplate() {
  const p = pendingOf(load());
  console.log('# One line each. Allowed: ' + OUTCOMES.join(' / '));
  console.log('# Format:  handle: outcome            (optional)  : free-text note');
  console.log('# Delete or leave blank any you do not know yet.');
  p.sort((a, b) => (b.callAt || '').localeCompare(a.callAt || ''));
  p.forEach(r => {
    console.log('');
    console.log('# ' + (r.name || r.handle) + (r.callAt ? ('  - call ' + r.callAt.slice(0, 16)) : '  - no call date'));
    console.log(r.handle + ': ');
  });
}

function cmdApply(file) {
  if (!file || !fs.existsSync(file)) { console.error('answer file not found: ' + file); process.exit(2); }
  const recs = load();
  const byHandle = {}; recs.forEach(r => byHandle[r.handle.toLowerCase()] = r);

  const answers = [], problems = [];
  fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, i) => {
    const raw = line.trim();
    if (!raw || raw.startsWith('#')) return;
    const parts = raw.split(':');
    const handle = (parts[0] || '').trim().toLowerCase();
    const outcome = (parts[1] || '').trim().toLowerCase();
    const note = parts.slice(2).join(':').trim();
    if (!outcome) return;                                  // not answered yet
    if (!byHandle[handle]) { problems.push('line ' + (i + 1) + ': no ticket for "' + handle + '"'); return; }
    if (OUTCOMES.indexOf(outcome) < 0) {
      problems.push('line ' + (i + 1) + ': "' + outcome + '" is not allowed (' + OUTCOMES.join('/') + ')');
      return;
    }
    answers.push({ handle, outcome, note, rec: byHandle[handle] });
  });

  if (problems.length) { console.error('REJECTED:\n  ' + problems.join('\n  ')); process.exit(1); }
  if (!answers.length) { console.error('No answers found in ' + file); process.exit(1); }

  // next batch number from the newest scratch file
  const nums = fs.readdirSync(P.ensureDir(P.ARCHIVE_BATCHES))
    .map(f => (f.match(/^scratch_batch(\d+)\.gs$/) || [])[1]).filter(Boolean).map(Number);
  const nextN = (nums.length ? Math.max(...nums) : 0) + 1;

  const esc = s => String(s).replace(/'/g, "\\'");
  let out = 'function liveSweepBatch' + nextN + '_applyOutcomes() {\n' +
    '  var ss = SpreadsheetApp.getActive();\n' +
    '  var tk = ss.getSheetByName(SH_TICKETS);\n' +
    '  var log = [];\n\n' +
    '  var n = tk.getLastRow() - 1;\n' +
    '  var handles = tk.getRange(2, T.handle, n, 1).getValues();\n' +
    '  var rowOf = {};\n' +
    '  for (var i = 0; i < n; i++) {\n' +
    '    var h = String(handles[i][0] || DQ).trim().toLowerCase();\n'.replace('DQ', "''") +
    '    if (h) rowOf[h] = i + 2;\n  }\n\n' +
    '  function addNote(handle, text) {\n' +
    '    var r = rowOf[handle];\n' +
    '    if (!r) { log.push(MISS + handle); return false; }\n'.replace('MISS', "'MISS '") +
    '    var cell = tk.getRange(r, T.notes);\n' +
    "    var cur = String(cell.getValue() || '').trim();\n" +
    "    cell.setValue(cur ? text + ' | ' + cur : text);\n" +
    '    return true;\n  }\n\n' +
    '  function setOutcome(handle, outcome, note) {\n' +
    '    var r = rowOf[handle];\n' +
    "    if (!r) { log.push('MISS ' + handle); return; }\n" +
    '    try {\n' +
    '      tk.getRange(r, T.outcome).setValue(outcome);\n' +
    "    } catch (e) { log.push('REJECTED ' + handle + '.outcome'); return; }\n" +
    "    tk.getRange(r, T.next_action_due).setValue('');\n" +
    '    addNote(handle, note);\n' +
    "    log.push(handle + ' -> ' + outcome);\n" +
    '  }\n\n' +
    '  // Outcomes supplied by Coach, applied ' + dublinToday() + '.\n' +
    '  // Recording the result closes the loop that made call conversion unmeasurable.\n\n';

  answers.forEach(a => {
    const who = a.rec.name || a.handle;
    const note = 'Outcome recorded ' + dublinToday() + ': ' + a.outcome +
      (a.note ? (' - ' + a.note) : '') + '. Supplied by Coach.';
    out += "  setOutcome('" + esc(a.handle) + "', '" + esc(a.outcome) + "', '" + esc(note) + "');\n";
  });

  out += '\n  Logger.log(' + "'Batch" + nextN + " applyOutcomes: ' + log.join(' | ')" + ');\n' +
    '  recomputeAll();\n}\n';

  const file2 = path.join(P.ARCHIVE_BATCHES, 'scratch_batch' + nextN + '.gs');
  fs.writeFileSync(file2, out);
  try { new Function(out); } catch (e) { console.error('GENERATED CODE FAILED SYNTAX CHECK: ' + e.message); process.exit(1); }
  console.log('wrote ' + file2 + ' with ' + answers.length + ' outcome(s):');
  answers.forEach(a => console.log('  ' + a.handle + ' -> ' + a.outcome));
  console.log('\nSyntax OK. Hand it to sheet-pusher (see the apps-script-push skill).');
}

function cmdStats() {
  const recs = load();
  const reached = recs.filter(reachedCall);
  const withO = reached.filter(r => r.outcome);
  console.log('Reached a call or became a client: ' + reached.length);
  console.log('  outcome recorded: ' + withO.length + '  (' + Math.round(100 * withO.length / (reached.length || 1)) + '%)');
  if (!withO.length) { console.log('\nNo outcomes recorded yet - conversion cannot be computed.'); return; }
  const byOutcome = {};
  withO.forEach(r => byOutcome[r.outcome] = (byOutcome[r.outcome] || 0) + 1);
  console.log('\nOutcomes:');
  Object.keys(byOutcome).sort((a, b) => byOutcome[b] - byOutcome[a])
    .forEach(k => console.log('  ' + k.padEnd(12) + byOutcome[k]));
  const signed = byOutcome['signed'] || 0;
  console.log('\nCall-to-client on recorded outcomes: ' + signed + '/' + withO.length +
    ' = ' + Math.round(100 * signed / withO.length) + '%');
  const missing = reached.length - withO.length;
  if (missing) console.log('CAVEAT: ' + missing + ' still unrecorded, so this is a floor, not the real rate.');
}

const cmd = process.argv[2];
if (cmd === 'pending') cmdPending();
else if (cmd === 'template') cmdTemplate();
else if (cmd === 'apply') cmdApply(process.argv[3]);
else if (cmd === 'stats') cmdStats();
else { console.error('usage: outcome-capture.js pending | template | apply <file> | stats'); process.exit(1); }
