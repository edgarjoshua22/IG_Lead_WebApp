'use strict';
// Phase 8 trial check: does the API copy of a Dublin day hold every message the Chrome reader captured?
// compareDay is pure. runCompare reads both capture folders, writes data/reader/api-compare/<date>.json (counts and
// handles only, never message text), logs one SystemLog row (job=api-compare) and queues one self notice.
// CLI: node 01_capture/instagram/api/compare.js <yyyy-MM-dd> [--sheet test|live] [--offline]
const fs = require('node:fs');
const path = require('node:path');

const TS_SLACK = 2000;
const normText = (s) => String(s == null ? '' : s).replace(/…$/, '').replace(/\s+/g, ' ').trim();
const key = (m) => `${m.out ? 1 : 0}|${normText(m.text)}`;

function mergeByHandle(captures) {
  const out = new Map();
  for (const c of captures || []) {
    const h = String((c && c.username) || '').toLowerCase();
    if (!h || !Array.isArray(c.msgs)) continue;
    if (!out.has(h)) out.set(h, new Map());
    const seen = out.get(h);
    for (const m of c.msgs) seen.set(`${m.ts}|${key(m)}`, m);
  }
  return new Map([...out].map(([h, m]) => [h, [...m.values()]]));
}

function compareDay({ chromeCaptures, apiCaptures }) {
  const chrome = mergeByHandle(chromeCaptures);
  const api = mergeByHandle(apiCaptures);
  const res = { threads: chrome.size, matched: 0, missingInApi: [], extraInApi: [], ok: true };
  for (const [h, cm] of chrome) {
    const pool = [...(api.get(h) || [])];
    let missing = 0;
    for (const m of cm) {
      const i = pool.findIndex((a) => key(a) === key(m) && Math.abs(a.ts - m.ts) <= TS_SLACK);
      if (i < 0) { missing += 1; continue; }
      pool.splice(i, 1);
      res.matched += 1;
    }
    if (missing) res.missingInApi.push({ handle: h, n: missing });
    if (pool.length) res.extraInApi.push({ handle: h, n: pool.length });
  }
  res.ok = res.missingInApi.length === 0;
  return res;
}

function noticeText(date, r) {
  const d = new Date(date + 'T12:00:00Z');
  const label = `${d.toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })} ${d.getUTCDate()} ${d.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' })}`;
  if (r.ok) return `API check ${label}: ${r.threads} chats, all match`;
  const n = r.missingInApi.reduce((a, x) => a + x.n, 0);
  return `API check ${label}: ${n} messages missing in ${r.missingInApi.length} chats; see api-compare`;
}

function readDay(root, date) {
  const out = [];
  for (const dir of [path.join(root, date), path.join(root, date, 'done')]) {
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')); } catch (_) { continue; }
    for (const n of names) { try { out.push(JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'))); } catch (_) { /* unreadable: skip */ } }
  }
  return out;
}

// opts: {chromeRoot, apiRoot, outDir, client|null, appendNotice(client,{text,now}), log(client,job,status,detail,{now}), now}
async function runCompare(date, { chromeRoot, apiRoot, outDir, client = null, appendNotice, log, now = new Date() }) {
  const r = compareDay({ chromeCaptures: readDay(chromeRoot, date).filter((c) => c.source !== 'api'), apiCaptures: readDay(apiRoot, date) });
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, `${date}.json`), JSON.stringify({ date, ...r }, null, 1));
  const missing = r.missingInApi.reduce((a, x) => a + x.n, 0);
  const extra = r.extraInApi.reduce((a, x) => a + x.n, 0);
  if (client) {
    await log(client, 'api-compare', r.ok ? 'ok' : 'warn', `day ${date}: threads ${r.threads}, missing ${missing}, extra ${extra}`, { now });
    await appendNotice(client, { text: noticeText(date, r), now });
  }
  return r;
}

async function main(argv) {
  const date = argv[0];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw new Error('usage: compare.js <yyyy-MM-dd> [--sheet test|live] [--offline]');
  const paths = require('../../../_shared/lib/paths.js');
  let client = null;
  if (!argv.includes('--offline')) {
    const i = argv.indexOf('--sheet');
    const { resolveSheetId } = require('../../../03_sheet/sheets/probe.js');
    const { createClient } = require('../../../03_sheet/sheets/client.js');
    const auth = require('../../../03_sheet/sheets/auth.js');
    client = createClient({ sheetId: resolveSheetId(i >= 0 ? argv[i + 1] : 'test'), tokenProvider: (o) => auth.getToken({ keyPath: paths.SA_KEY, ...o }) });
  }
  const r = await runCompare(date, {
    chromeRoot: paths.CAPTURES, apiRoot: paths.CAPTURES_API, outDir: paths.API_COMPARE, client,
    appendNotice: require('../../../04_whatsapp/whatsapp/sheet-io.js').appendNotice, log: require('../../../03_sheet/sheets/tabs.js').log,
  });
  console.log(noticeText(date, r));
}

if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
module.exports = { compareDay, noticeText, runCompare, normText };
