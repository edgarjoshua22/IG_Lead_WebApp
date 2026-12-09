// Read-only probe of the live sheet structure. Writes data/tmp/probe-<sheet>.json.
// Prints headers, keys, tab names and validation lists only, never lead data.
// Usage: node 03_sheet/sheets/probe.js [--sheet test|live]
const fs = require('node:fs');
const path = require('node:path');
const paths = require('../../_shared/lib/paths');
const auth = require('./auth');
const { createClient } = require('./client');

const LIVE_ID = 'YOUR_LIVE_SHEET_ID';

function resolveSheetId(which, env = process.env) {
  if (which === 'live') return LIVE_ID;
  if (which !== 'test') throw new Error(`--sheet must be "test" or "live", got "${which}"`);
  if (!env.CRM_TEST_SHEET_ID) throw new Error('CRM_TEST_SHEET_ID is not set; the probe defaults to the test copy');
  return env.CRM_TEST_SHEET_ID;
}

// Turn a dataValidation object into {type, values?, range?}.
function describeRule(dv) {
  if (!dv || !dv.condition) return null;
  const c = dv.condition;
  const vals = (c.values || []).map((v) => v.userEnteredValue);
  if (c.type === 'ONE_OF_LIST') return { type: c.type, values: vals };
  if (c.type === 'ONE_OF_RANGE') return { type: c.type, range: String(vals[0] || '').replace(/^=/, '') };
  return { type: c.type, args: vals };
}

async function probe(client, sampleRows = 5) {
  const top = await client.meta('properties(timeZone,locale),sheets(properties(title,sheetId))');
  const tabs = top.sheets.map((s) => ({ title: s.properties.title, gid: s.properties.sheetId }));
  const titles = tabs.map((t) => t.title);
  const out = { timeZone: top.properties.timeZone, locale: top.properties.locale, tabs };

  const hdr = await client.batchGet(['Tickets!A1:AS1', 'Exclude!A1:Z1', 'Config!A:C']);
  const [tRange, eRange, cRange] = hdr.valueRanges;
  out.ticketsHeader = (tRange.values && tRange.values[0]) || [];
  out.excludeHeader = (eRange.values && eRange.values[0]) || [];
  out.configKeys = (cRange.values || []).map((r) => r[0]).filter((k) => k);

  const dvFields = 'sheets(properties(title),data(startRow,startColumn,rowData(values(dataValidation))))';
  const rule = async (range) => {
    const m = await client.meta(dvFields, [range]);
    const sh = m.sheets[0];
    const d = sh.data[0];
    return (d.rowData || []).map((r) => (r.values || []).map((v) => describeRule(v.dataValidation)));
  };

  const rows = await rule(`Tickets!A2:AS${sampleRows}`);
  out.validation = {};
  out.validationRowSampled = {};
  out.ticketsHeader.forEach((h, i) => {
    for (let r = 0; r < rows.length; r++) {
      const d = rows[r] && rows[r][i];
      if (d) {
        out.validation[h] = d;
        out.validationRowSampled[h] = r + 2;
        break;
      }
    }
  });

  const exRows = await rule(`Exclude!B2:B${sampleRows}`);
  out.excludeReasonRule = null;
  for (const r of exRows) {
    if (r && r[0]) { out.excludeReasonRule = r[0]; break; }
  }

  // Resolve range-reference rules into literal lists.
  const toResolve = [];
  for (const [h, d] of Object.entries(out.validation)) if (d.type === 'ONE_OF_RANGE') toResolve.push([h, d]);
  if (out.excludeReasonRule && out.excludeReasonRule.type === 'ONE_OF_RANGE') toResolve.push(['__exclude', out.excludeReasonRule]);
  for (const [, d] of toResolve) {
    const res = await client.get(d.range);
    d.values = (res.values || []).map((r) => r[0]).filter((v) => v !== undefined && v !== '');
  }
  return out;
}

function summary(out) {
  const lines = [];
  lines.push(`timeZone=${out.timeZone} locale=${out.locale}`);
  lines.push('tabs: ' + out.tabs.map((t) => `${t.title}(${t.gid})`).join(', '));
  lines.push(`Tickets headers: ${out.ticketsHeader.length}; Exclude: ${out.excludeHeader.join(',')}`);
  lines.push('Config keys: ' + out.configKeys.join(', '));
  for (const [h, d] of Object.entries(out.validation)) {
    lines.push(`validation ${h} (row ${out.validationRowSampled[h]}, ${d.type}${d.range ? ' ' + d.range : ''}): ${JSON.stringify(d.values || d.args)}`);
  }
  lines.push('Exclude.reason rule: ' + (out.excludeReasonRule ? JSON.stringify(out.excludeReasonRule) : 'none'));
  return lines.join('\n');
}

async function main(argv) {
  const i = argv.indexOf('--sheet');
  const which = i >= 0 ? argv[i + 1] : 'test';
  const sheetId = resolveSheetId(which);
  const client = createClient({
    sheetId,
    tokenProvider: (o) => auth.getToken({ keyPath: paths.SA_KEY, ...o }),
  });
  const out = await probe(client);
  paths.ensureDir(path.join(paths.ROOT, 'data', 'tmp'));
  const file = path.join(paths.ROOT, 'data', 'tmp', `probe-${which}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  console.log(summary(out));
  console.log('wrote ' + file);
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
}

module.exports = { probe, resolveSheetId, describeRule };
