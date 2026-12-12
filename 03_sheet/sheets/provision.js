// Idempotent provisioning: new tabs, Tickets columns AN1:AS1, Config keys, PriorityList seed.
// Usage: node 03_sheet/sheets/provision.js [--sheet test|live] [--apply]
// Dry-run is the default and changes nothing. Tickets rows 2+ are never touched.
// Step 1 (one structural batchUpdate): create missing tabs (frozen row 1, bold exact header) and write Tickets AN1:AS1.
// Step 2: Config keys (one values update into A:C, never appendCells) and the PriorityList seed (tabs.replaceAll).
const S = require('./schema');
const tabs = require('./tabs');
const { dublinStamp } = require('./time');
const { readCurated } = require('./curated-extract');

const NEW_TICKET_COLS = S.TICKET_COLUMNS.slice(39, 45); // AN1 content_engaged, AO1:AS1 the 5 new names
const TAB_ORDER = Object.keys(S.NEW_TABS);

class ProvisionAbort extends Error {}

const cell = (v) => (v === undefined || v === null ? '' : String(v));
const blank = (v) => cell(v).trim() === '';

async function planTickets(client) {
  const g = await client.get('Tickets!AN1:AS1');
  const have = ((g.values || [])[0] || []).map(cell);
  const got = NEW_TICKET_COLS.map((_, i) => have[i] || '');
  if (got[0] !== '' && got[0] !== NEW_TICKET_COLS[0]) {
    throw new ProvisionAbort(`Tickets AN1 holds "${got[0]}"; expected blank or "content_engaged". Nothing written.`);
  }
  for (let i = 1; i < NEW_TICKET_COLS.length; i++) {
    if (got[i] !== '' && got[i] !== NEW_TICKET_COLS[i]) {
      throw new ProvisionAbort(`Tickets AO1:AS1 holds "${got[i]}" at ${['AO', 'AP', 'AQ', 'AR', 'AS'][i - 1]}1 (expected blank or "${NEW_TICKET_COLS[i]}"). Nothing written.`);
    }
  }
  return got.every((v, i) => v === NEW_TICKET_COLS[i]) ? null : NEW_TICKET_COLS;
}

async function planConfig(client) {
  const g = await client.get('Config!A:C');
  const rows = g.values || [];
  let lastA = 0;
  const present = new Set();
  rows.forEach((r, i) => { if (!blank(r[0])) { lastA = i + 1; present.add(cell(r[0]).trim()); } });
  const missing = S.CONFIG_KEYS.filter((k) => !present.has(k[0]));
  if (!missing.length) return null;
  const start = lastA + 1;
  const end = start + missing.length - 1;
  const t = await client.get(`Config!A${start}:C${end}`);
  if ((t.values || []).some((r) => r.some((v) => !blank(v)))) {
    throw new ProvisionAbort(`Config A${start}:C${end} is not blank, so the new keys cannot be added there. Nothing written.`);
  }
  return { start, keys: missing };
}

// Phase 5 additions to existing tabs. The name of the column appended to DailyCounts after launch.
const DAILY_PARTIAL = 'partial';
// Phase 8: number columns appended to PostStats after launch (J1:N1).
const POSTSTATS_LATER = S.NEW_TABS.PostStats.slice(9);
// 2026-12-09: Prospects shortcode, posts (I1:J1) appended after launch; 2026-12-10: pic (K1).
const PROSPECTS_LATER = S.NEW_TABS.Prospects.slice(8);
const POSTS_LATER = S.NEW_TABS.Posts.slice(17); // thumb (R), video (S), 2026-12-10
const OUTBOX_STATUS_COL = 5; // F, 0-based

const statusRule = () => ({
  condition: { type: 'ONE_OF_LIST', values: S.OUTBOX_STATUS.map((v) => ({ userEnteredValue: v })) },
  strict: true,
  showCustomUi: true,
});

// Reads the rule on Outbox F2, a middle row and the last grid row. Returns 'ok' (all three are the strict
// OUTBOX_STATUS dropdown), 'replace' (some cell holds a different rule: other values, not strict, no dropdown)
// or 'missing' (no rule on some cell, none different). A missing tab is 'missing'.
async function outboxValidationState(client, rowCount) {
  const last = Math.max(2, rowCount || 2);
  const rows = [...new Set([2, Math.ceil((2 + last) / 2), last])];
  const m = await client.meta('sheets(properties(title,sheetId),data(startRow,startColumn,rowData(values(dataValidation))))', rows.map((r) => `Outbox!F${r}:F${r}`));
  let state = 'ok';
  (m.sheets || []).forEach((sh) => {
    const rule = ((((((sh.data || [])[0] || {}).rowData || [])[0] || {}).values || [])[0] || {}).dataValidation;
    if (!rule || !rule.condition) { if (state === 'ok') state = 'missing'; return; }
    const vals = (rule.condition.values || []).map((v) => v.userEnteredValue);
    const good = rule.condition.type === 'ONE_OF_LIST' && JSON.stringify(vals) === JSON.stringify(S.OUTBOX_STATUS) && rule.strict === true && rule.showCustomUi === true;
    if (!good) state = 'replace';
  });
  return state;
}

// Phase 6b: dropdown lists that gained values (ALLOWED). Each list rule is read from rows 2-50 of its column; values
// ALLOWED has and the rule lacks are appended to the rule's own list (order and the rest of the rule kept), and the
// rule is set again on the whole column from row 2. A column with no rule is left alone (nothing to extend); a rule
// that is not a plain list (e.g. a range) stops provisioning, since it cannot be extended safely here.
const LIST_EXTENSIONS = [
  { tab: 'Tickets', col: S.TICKET_COLUMNS.indexOf('outcome'), allowed: S.ALLOWED.outcome, label: 'Tickets outcome dropdown' },
  { tab: 'Exclude', col: 1, allowed: S.ALLOWED.exclude_reason, label: 'Exclude reason dropdown' },
];
const colLetter = (i) => (i < 26 ? String.fromCharCode(65 + i) : String.fromCharCode(64 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26)));

async function planListExtensions(client, sheets) {
  const todo = LIST_EXTENSIONS.filter((x) => sheets.has(x.tab));
  if (!todo.length) return [];
  // Rows 2-50, like probe.js: on some copies the rule does not start at row 2. The first rule found is the list.
  const m = await client.meta('sheets(properties(title),data(rowData(values(dataValidation))))', todo.map((x) => `${x.tab}!${colLetter(x.col)}2:${colLetter(x.col)}50`));
  const out = [];
  todo.forEach((x) => {
    const sh = (m.sheets || []).find((s) => s.properties && s.properties.title === x.tab) || {};
    const rule = ((((sh.data || [])[0] || {}).rowData || []).map((r) => ((r.values || [])[0] || {}).dataValidation).find((d) => d && d.condition));
    if (!rule || !rule.condition) return;
    if (rule.condition.type !== 'ONE_OF_LIST') throw new ProvisionAbort(`${x.label} is a ${rule.condition.type} rule, not a list; add ${x.allowed.join(', ')} by hand. Nothing written.`);
    const have = (rule.condition.values || []).map((v) => v.userEnteredValue);
    const add = x.allowed.filter((v) => v !== '' && !have.includes(v));
    if (!add.length) return;
    const values = (rule.condition.values || []).concat(add.map((v) => ({ userEnteredValue: v })));
    out.push({ ...x, add, rule: { ...rule, condition: { ...rule.condition, values } } });
  });
  return out;
}

async function plan(client, { src } = {}) {
  const meta = await client.meta('sheets(properties(sheetId,title,gridProperties(rowCount)))');
  const sheets = new Map((meta.sheets || []).map((s) => [s.properties.title, s.properties.sheetId]));
  for (const need of ['Tickets', 'Config']) if (!sheets.has(need)) throw new ProvisionAbort(`Tab ${need} not found. Nothing written.`);

  const tickets = await planTickets(client);
  const config = await planConfig(client);

  const existing = TAB_ORDER.filter((t) => sheets.has(t));
  const headerFix = [];
  let dailyPartial = false;
  let postStatsTail = false;
  let prospectsShortcode = false; // or the index in PROSPECTS_LATER of the first missing name
  let postsThumb = false; // or the index in POSTS_LATER of the first missing name
  if (existing.length) {
    const g = await client.batchGet(existing.map((t) => `${t}!A1:Z1`));
    existing.forEach((t, i) => {
      const h = ((g.valueRanges[i].values || [])[0] || []).map(cell);
      if (!h.length) headerFix.push(t);
      else {
        // DailyCounts.partial is a later column: handled below by its own check, not as a missing name.
        const gone = S.NEW_TABS[t].filter((n) => !h.includes(n) && !(t === 'DailyCounts' && n === DAILY_PARTIAL) && !(t === 'PostStats' && POSTSTATS_LATER.includes(n)) && !(t === 'Prospects' && PROSPECTS_LATER.includes(n)) && !(t === 'Posts' && POSTS_LATER.includes(n)));
        if (gone.length) throw new ProvisionAbort(`Existing tab ${t} has a header missing ${gone.join(', ')}. Nothing written.`);
        if (t === 'PostStats') {
          const tail = h.slice(9, 9 + POSTSTATS_LATER.length);
          if (tail.every((v) => v === '')) postStatsTail = true;
          else if (POSTSTATS_LATER.some((n, i) => tail[i] !== n)) throw new ProvisionAbort(`PostStats J1 holds "${tail.filter(Boolean).join(', ')}"; expected blank or ${POSTSTATS_LATER.join(', ')}. Nothing written.`);
        }
        if (t === 'Prospects') {
          const tail = PROSPECTS_LATER.map((_, i) => h[8 + i] || '');
          const from = tail.indexOf('') === -1 ? tail.length : tail.indexOf('');
          const ok = tail.every((v, i) => (i < from ? v === PROSPECTS_LATER[i] : v === ''));
          if (ok && from < tail.length) prospectsShortcode = from;
          else if (!ok) throw new ProvisionAbort(`Prospects I1 holds "${tail.filter(Boolean).join(', ')}"; expected blank or ${PROSPECTS_LATER.join(', ')}. Nothing written.`);
        }
        if (t === 'Posts') {
          const tail = POSTS_LATER.map((_, i) => h[17 + i] || '');
          const from = tail.indexOf('') === -1 ? tail.length : tail.indexOf('');
          const ok = tail.every((v, i) => (i < from ? v === POSTS_LATER[i] : v === ''));
          if (ok && from < tail.length) postsThumb = from;
          else if (!ok) throw new ProvisionAbort(`Posts R1 holds "${tail.filter(Boolean).join(', ')}"; expected blank or ${POSTS_LATER.join(', ')}. Nothing written.`);
        }
        if (t === 'DailyCounts') {
          const g1 = h[S.NEW_TABS.DailyCounts.indexOf(DAILY_PARTIAL)] || '';
          if (g1 === '') dailyPartial = true;
          else if (g1 !== DAILY_PARTIAL) throw new ProvisionAbort(`DailyCounts G1 holds "${g1}"; expected blank or "${DAILY_PARTIAL}". Nothing written.`);
        }
      }
    });
  }
  const create = TAB_ORDER.filter((t) => !sheets.has(t));

  let seed = null;
  let seedNeeded = create.includes('PriorityList');
  if (!seedNeeded && sheets.has('PriorityList')) {
    const d = await client.get('PriorityList!A2:E');
    seedNeeded = !(d.values || []).some((r) => r.some((v) => !blank(v)));
  }
  if (seedNeeded) seed = readCurated(src);

  // The Outbox rule is wanted on a tab that is about to be created, and on one whose F2 has no matching rule.
  const outboxRows = ((meta.sheets || []).find((x) => x.properties.title === 'Outbox') || { properties: {} }).properties.gridProperties;
  const outboxState = create.includes('Outbox') || !sheets.has('Outbox') ? 'missing' : await outboxValidationState(client, outboxRows && outboxRows.rowCount);
  const outboxValidation = outboxState !== 'ok';
  const items = [];
  if (dailyPartial) items.push('DailyCounts partial header');
  if (postStatsTail) items.push('PostStats number columns');
  if (prospectsShortcode !== false) items.push(`Prospects ${PROSPECTS_LATER.slice(prospectsShortcode).join(', ')} header`);
  if (postsThumb !== false) items.push(`Posts ${POSTS_LATER.slice(postsThumb).join(', ')} header`);
  if (outboxValidation) items.push(outboxState === 'replace' ? 'Outbox status validation (replace existing rule)' : 'Outbox status validation');
  const lists = await planListExtensions(client, sheets);
  for (const l of lists) items.push(`${l.label}: add ${l.add.join(', ')}`);

  return { sheets, create, headerFix, tickets, config, seed, dailyPartial, postStatsTail, prospectsShortcode, postsThumb, outboxValidation, lists, items, nothing: !create.length && !headerFix.length && !tickets && !config && !seed && !dailyPartial && !postStatsTail && prospectsShortcode === false && postsThumb === false && !outboxValidation && !lists.length };
}

function describe(p) {
  if (p.nothing) return ['nothing to do'];
  const L = [];
  for (const t of p.create) L.push(`create tab ${t} (${S.NEW_TABS[t].length} columns, frozen row 1, bold header)`);
  for (const t of p.headerFix) L.push(`write header on empty tab ${t}`);
  if (p.tickets) L.push(`write Tickets AN1:AS1 = ${p.tickets.join(', ')}`);
  if (p.config) L.push(`write Config A${p.config.start}:C${p.config.start + p.config.keys.length - 1}: ${p.config.keys.map((k) => k[0]).join(', ')}`);
  for (const i of p.items) L.push(i);
  if (p.seed) L.push(`seed PriorityList with ${p.seed.length} rows from CURATED_ (rank 1..${p.seed.length})`);
  return L;
}

const BOLD_HEADER = (names) => ({
  rows: [{ values: names.map((n) => ({ userEnteredValue: { stringValue: n }, userEnteredFormat: { textFormat: { bold: true } } })) }],
  fields: 'userEnteredValue,userEnteredFormat.textFormat.bold',
});

function structureRequests(p) {
  const reqs = [];
  let nextId = Math.max(0, ...p.sheets.values()) + 1;
  const ids = new Map(p.sheets);
  for (const t of p.create) {
    const sheetId = nextId++;
    ids.set(t, sheetId);
    reqs.push({ addSheet: { properties: { sheetId, title: t, gridProperties: { frozenRowCount: 1 } } } });
    reqs.push({ updateCells: { ...BOLD_HEADER(S.NEW_TABS[t]), start: { sheetId, rowIndex: 0, columnIndex: 0 } } });
  }
  for (const t of p.headerFix) {
    const sheetId = p.sheets.get(t);
    reqs.push({ updateCells: { ...BOLD_HEADER(S.NEW_TABS[t]), start: { sheetId, rowIndex: 0, columnIndex: 0 } } });
    reqs.push({ updateSheetProperties: { properties: { sheetId, gridProperties: { frozenRowCount: 1 } }, fields: 'gridProperties.frozenRowCount' } });
  }
  if (p.dailyPartial) {
    reqs.push({ updateCells: { ...BOLD_HEADER([DAILY_PARTIAL]), start: { sheetId: p.sheets.get('DailyCounts'), rowIndex: 0, columnIndex: S.NEW_TABS.DailyCounts.indexOf(DAILY_PARTIAL) } } });
  }
  if (p.postStatsTail) {
    reqs.push({ updateCells: { ...BOLD_HEADER(POSTSTATS_LATER), start: { sheetId: p.sheets.get('PostStats'), rowIndex: 0, columnIndex: 9 } } });
  }
  if (p.postsThumb !== false) reqs.push({ updateCells: { ...BOLD_HEADER(POSTS_LATER.slice(p.postsThumb)), start: { sheetId: p.sheets.get('Posts'), rowIndex: 0, columnIndex: 17 + p.postsThumb } } });
  if (p.prospectsShortcode !== false) {
    reqs.push({ updateCells: { ...BOLD_HEADER(PROSPECTS_LATER.slice(p.prospectsShortcode)), start: { sheetId: p.sheets.get('Prospects'), rowIndex: 0, columnIndex: 8 + p.prospectsShortcode } } });
  }
  if (p.outboxValidation) {
    reqs.push({ setDataValidation: { range: { sheetId: ids.get('Outbox'), startRowIndex: 1, startColumnIndex: OUTBOX_STATUS_COL, endColumnIndex: OUTBOX_STATUS_COL + 1 }, rule: statusRule() } });
  }
  for (const l of p.lists || []) {
    reqs.push({ setDataValidation: { range: { sheetId: ids.get(l.tab), startRowIndex: 1, startColumnIndex: l.col, endColumnIndex: l.col + 1 }, rule: l.rule } });
  }
  if (p.tickets) {
    reqs.push({
      updateCells: {
        rows: [{ values: p.tickets.map((n) => ({ userEnteredValue: { stringValue: n } })) }],
        fields: 'userEnteredValue',
        start: { sheetId: p.sheets.get('Tickets'), rowIndex: 0, columnIndex: 39 },
      },
    });
  }
  return reqs;
}

// The old Priority render was a stable sort by category (booked, talks, stalled_by_us). Seed ranks in that
// order so Coach's positions do not shift. Ties keep array order.
const CAT_ORDER = { booked: 0, talks: 1, stalled_by_us: 2 };
function seedOrder(list) {
  return list.map((e, i) => ({ e, i }))
    .sort((x, y) => (CAT_ORDER[x.e.cat] - CAT_ORDER[y.e.cat]) || (x.i - y.i))
    .map((x) => x.e);
}

async function provision(client, { apply = false, now = new Date(), out = console.log, src } = {}) {
  const p = await plan(client, { src });
  out(apply ? '# provision (apply)' : '# provision (dry-run; nothing is changed)');
  for (const l of describe(p)) out(l);
  if (p.nothing || !apply) return { applied: false, nothing: p.nothing, plan: p };

  const reqs = structureRequests(p);
  if (reqs.length) await tabs.structural(client, reqs);
  if (p.config) {
    const rows = p.config.keys.map(([k, v, note]) => [k, v, note]);
    await client.batchUpdateValues([{ range: `Config!A${p.config.start}:C${p.config.start + rows.length - 1}`, values: rows }], 'USER_ENTERED');
  }
  if (p.seed) {
    const stamp = dublinStamp(now);
    await tabs.replaceAll(client, 'PriorityList', seedOrder(p.seed).map((e, i) => ({ rank: i + 1, handle: e.handle, cat: e.cat, why: e.why, updated_at: stamp })));
  }
  const after = await plan(client, { src });
  if (!after.nothing) throw new Error(`Provisioning verify failed, still pending: ${describe(after).join('; ')}`);
  out('# OK: provisioned and verified');
  return { applied: true, nothing: false, plan: p };
}

async function main(argv) {
  const o = { sheet: 'test', apply: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--apply') o.apply = true;
    else if (argv[i] === '--sheet') o.sheet = argv[++i];
    else throw new Error(`unknown option ${argv[i]}`);
  }
  const paths = require('../../_shared/lib/paths');
  const auth = require('./auth');
  const { resolveSheetId } = require('./probe');
  const client = require('./client').createClient({
    sheetId: resolveSheetId(o.sheet),
    tokenProvider: (x) => auth.getToken({ keyPath: paths.SA_KEY, ...x }),
  });
  await provision(client, { apply: o.apply });
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((e) => { console.error(e instanceof ProvisionAbort ? `ABORT: ${e.message}` : e.message); process.exit(e instanceof ProvisionAbort ? 2 : 3); });
}

module.exports = { provision, plan, seedOrder, ProvisionAbort, NEW_TICKET_COLS };
