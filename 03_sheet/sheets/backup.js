'use strict';
// Daily values backup of the Sheet (2026-12-12): every tab, formulas as written (so computed tabs restore as formulas),
// gzipped JSON in data/backup/<sheet>-<Dublin date>.json.gz, the newest KEEP kept. Read-only on the Sheet.
// Restore is by hand (Coach edits it): read the file, find the rows, write them back through apply.js.
//   node 03_sheet/sheets/backup.js [--sheet test|live]
const fs = require('node:fs');
const { renameSync } = require('../../_shared/lib/rename.js');
const path = require('node:path');
const zlib = require('node:zlib');
const paths = require('../../_shared/lib/paths');
const auth = require('./auth');
const { createClient } = require('./client');
const { resolveSheetId } = require('./probe');

const KEEP = 30;
const DIR = path.join(paths.ROOT, 'data', 'backup');

// Pure: backup file names for one sheet, oldest first -> the ones to delete.
const toPrune = (names, which, keep = KEEP) => names.filter((n) => n.startsWith(which + '-') && n.endsWith('.json.gz')).sort().slice(0, -keep);

async function main(argv) {
  const i = argv.indexOf('--sheet');
  const which = i >= 0 ? argv[i + 1] : 'test';
  const client = createClient({ sheetId: resolveSheetId(which), tokenProvider: (o) => auth.getToken({ keyPath: paths.SA_KEY, ...o }) });
  const titles = (await client.meta('sheets(properties(title))')).sheets.map((s) => s.properties.title);
  const tabs = {};
  for (const t of titles) {
    const r = await client.batchGet([`'${t.replace(/'/g, "''")}'`], { valueRenderOption: 'FORMULA' });
    tabs[t] = (r.valueRanges[0] && r.valueRanges[0].values) || [];
  }
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin' }).format(new Date());
  fs.mkdirSync(DIR, { recursive: true });
  const file = path.join(DIR, `${which}-${day}.json.gz`);
  fs.writeFileSync(file + '.tmp', zlib.gzipSync(JSON.stringify({ sheet: which, at: new Date().toISOString(), tabs })));
  renameSync(file + '.tmp', file);
  for (const n of toPrune(fs.readdirSync(DIR), which)) fs.rmSync(path.join(DIR, n));
  const rows = Object.values(tabs).reduce((a, v) => a + v.length, 0);
  console.log(`backup ${path.relative(paths.ROOT, file)}: ${titles.length} tabs, ${rows} rows, ${(fs.statSync(file).size / 1e6).toFixed(1)} MB`);
}

if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error('backup failed: ' + e.message); process.exit(1); });
module.exports = { toPrune };
