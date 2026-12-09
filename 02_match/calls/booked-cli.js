'use strict';
// node 02_match/calls/booked-cli.js day <yyyy-MM-dd...> | backfill [--sheet test|live] [--dry-run]
// Reads the sheet (Tickets) and the transcripts; writes _archive/batches/batch-<stamp>-call_booked[_backfill].json
// (landed later by 03_sheet/sheets/apply.js). Prints only stats, never handles or message text.
const paths = require('../../_shared/lib/paths.js');
const { buildBookedBatch } = require('./booked.js');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const USAGE = 'usage: booked-cli.js day <yyyy-MM-dd> [<yyyy-MM-dd> ...] | backfill  [--sheet test|live] [--dry-run]';

async function run(argv, deps) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--sheet') opt.sheet = argv[++i];
    else if (argv[i] === '--dry-run') opt.dry = true;
    else if (argv[i].startsWith('--')) { deps.err(`unknown option ${argv[i]}\n${USAGE}`); return 2; }
    else pos.push(argv[i]);
  }
  const cmd = pos[0];
  const rest = pos.slice(1);
  let mode, days;
  if (cmd === 'day') {
    if (!rest.length || rest.some((d) => !DATE_RE.test(d))) { deps.err(`day needs one or more dates yyyy-MM-dd\n${USAGE}`); return 2; }
    mode = 'live';
    days = [...new Set(rest)].sort();
  } else if (cmd === 'backfill') {
    if (rest.length) { deps.err(`backfill takes no dates\n${USAGE}`); return 2; }
    mode = 'backfill';
    days = [];
  } else { deps.err(USAGE); return 2; }
  try {
    const res = await buildBookedBatch({ client: deps.client, root: deps.root, days, mode, now: deps.now, write: !opt.dry, sheet: deps.sheet, seenFile: deps.seenFile, batchesDir: deps.batchesDir });
    if (!res.ops.length) { deps.out(`no bookings ${JSON.stringify(res.stats)}`); return 0; }
    if (!res.file) { deps.out(`dry-run: ${res.ops.length} ops (no batch written) ${JSON.stringify(res.stats)}`); return 0; }
    deps.out(`${res.file} ${JSON.stringify(res.stats)}`);
    return 0;
  } catch (e) { deps.err(`error: ${e.code || e.name || 'Error'}`); return 1; }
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
  } catch (e) { console.error(e.message); return 1; }
  return run(argv, {
    client, root: paths.TRANSCRIPTS, batchesDir: paths.ARCHIVE_BATCHES, sheet: which, seenFile: require('./booked.js').seenFileFor(which),
    now: Date.now(), out: (s) => console.log(s), err: (s) => console.error(s),
  });
}

if (require.main === module) main(process.argv.slice(2)).then((c) => { process.exitCode = c; });

module.exports = { run, main };
