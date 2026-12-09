'use strict';
// Publishes the week's Loom script (Phase 7, spec §6.4) from its file
// 05_reports/output/Weekly/Loom Script/weekly_script_<fri>_to_<thu>.md, which has exactly three H2 sections in this order:
// "## Script" (spoken), "## On screen", "## Figures".
//
//   node 05_reports/reports/weekly-publish.js batch  <file> --week-end <thu>                       -> _archive/batches/batch-...-weekly.json
//   node 05_reports/reports/weekly-publish.js notify <file> --week-end <thu> [--sheet test|live] [--apply]
//
// `batch` only writes the batch file: land it with apply.js (dry-run, then --apply). `notify` dry-runs by default and
// prints the WhatsApp text; --apply appends one approved self notice (spoken script + the dashboard link).
const fs = require('node:fs');
const W = require('./week.js');

const HEADINGS = [['script', '## Script'], ['on_screen', '## On screen'], ['figures', '## Figures']];
const USAGE = 'usage: weekly-publish.js batch|notify <file> --week-end yyyy-MM-dd [--sheet test|live] [--apply]';

function splitScript(md) {
  const lines = String(md).replace(/\r\n/g, '\n').split('\n');
  const at = HEADINGS.map(([, h]) => lines.findIndex((l) => l.trim() === h));
  HEADINGS.forEach(([, h], i) => { if (at[i] < 0) throw new Error(`script file has no "${h}" heading`); });
  if (!(at[0] < at[1] && at[1] < at[2])) throw new Error('script file headings must be in this order: ## Script, ## On screen, ## Figures');
  const body = (from, to) => lines.slice(from + 1, to).join('\n').trim();
  return { script: body(at[0], at[1]), on_screen: body(at[1], at[2]), figures: body(at[2], lines.length) };
}

// WhatsApp text: *single-asterisk* bold, no markdown headings or table rows, at most one blank line in a row.
function toWhatsApp(script) {
  return String(script)
    .split('\n').filter((l) => !/^\s*#/.test(l) && !/^\s*\|/.test(l)).join('\n')
    .replace(/\*\*(.+?)\*\*/g, '*$1*')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function noticeText({ script, weekEnd, dashboardUrl }) {
  const url = String(dashboardUrl || '').trim().replace(/\/+$/, '');
  const link = /^https:\/\//.test(url) ? `\n\nFull version: ${url}/admin/weekly?week=${weekEnd}` : '';
  return toWhatsApp(script) + link;
}

function buildBatch({ weekEnd, sections, now, batchesDir }) {
  const w = W.weekOf(weekEnd);
  const { writeBatch } = require('../../02_match/templates/match.js');
  return writeBatch({ now, batchesDir }, 'weekly', [{ op: 'weekly', week_start: w.start, week_end: w.end, sections }]);
}

function parseArgs(argv) {
  const o = { cmd: argv[0], file: argv[1], weekEnd: null, sheet: 'test', apply: false };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--week-end') o.weekEnd = argv[++i];
    else if (argv[i] === '--sheet') o.sheet = argv[++i];
    else if (argv[i] === '--apply') o.apply = true;
    else throw new Error(`unknown argument ${argv[i]}\n${USAGE}`);
  }
  if (!['batch', 'notify'].includes(o.cmd) || !o.file || !o.weekEnd) throw new Error(USAGE);
  if (!['test', 'live'].includes(o.sheet)) throw new Error('--sheet must be test or live');
  W.weekOf(o.weekEnd);
  return o;
}

async function main(argv) {
  let opt;
  try { opt = parseArgs(argv); } catch (e) { console.error(e.message); return 2; }
  const paths = require('../../_shared/lib/paths.js');
  let sections;
  try { sections = splitScript(fs.readFileSync(opt.file, 'utf8')); } catch (e) { console.error(e.message); return 2; }
  if (opt.cmd === 'batch') {
    const file = buildBatch({ weekEnd: opt.weekEnd, sections, now: Date.now(), batchesDir: paths.ARCHIVE_BATCHES });
    console.log(file);
    return 0;
  }
  const { resolveSheetId } = require('../../03_sheet/sheets/probe.js');
  const { createClient } = require('../../03_sheet/sheets/client.js');
  const auth = require('../../03_sheet/sheets/auth.js');
  const io = require('../../04_whatsapp/whatsapp/sheet-io.js');
  const client = createClient({ sheetId: resolveSheetId(opt.sheet), tokenProvider: (o) => auth.getToken({ keyPath: paths.SA_KEY, ...o }) });
  const cfg = await io.readConfig(client);
  const text = noticeText({ script: sections.script, weekEnd: opt.weekEnd, dashboardUrl: cfg.dashboard_url });
  if (!opt.apply) {
    console.log(`(dry-run: nothing written) self notice, ${text.length} chars:\n\n${text}`);
    return 0;
  }
  const id = await io.appendNotice(client, { text });
  console.log(`queued self notice ${id} (${text.length} chars); the WhatsApp service sends it within a minute`);
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(String((e && e.message) || e).slice(0, 300)); process.exitCode = 1; });
}

module.exports = { splitScript, toWhatsApp, noticeText, buildBatch, parseArgs };
