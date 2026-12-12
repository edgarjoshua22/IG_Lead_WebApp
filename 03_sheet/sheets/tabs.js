// Header-mapped writes to the non-Tickets tabs, plus SystemLog and Config.
// Row writes are ONE structural batchUpdate each (appendCells / updateCells / deleteDimension): the server picks the
// append row, grows the grid, and the call is all-or-nothing. A structural call that throws is tagged
// structuralUnknown (it is not retried, so it may or may not have applied). Writes return `rows` descriptors that
// verifyRows() finds by content, never by a precomputed row number.
const { dublinStamp, dublinDate } = require('./time');
const S = require('./schema');
const T = require('./tickets');

const UNFORMATTED = { valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER' };
const LOG_STATUS = ['ok', 'warn', 'error', 'heartbeat'];
const MAX_COL = 'Z';
const EXCLUDE_HEADER = ['handle', 'reason', 'added_on'];
const CELL_FIELDS = 'userEnteredValue,userEnteredFormat.numberFormat';

class TabError extends T.InvalidValue {}

const cellText = (v) => (v === undefined || v === null ? '' : v);

// Expected header names per tab (a live header must contain all of them).
function expectedHeader(tab) {
  if (tab === 'Prospects') return S.NEW_TABS.Prospects.slice(0, 8); // shortcode, posts: later columns, optional until provisioned
  if (tab === 'Posts') return S.NEW_TABS.Posts.slice(0, 17); // thumb (R, 2026-12-10): optional until provisioned
  return tab === 'Exclude' ? EXCLUDE_HEADER : S.NEW_TABS[tab] || null;
}

// Header row + data rows, read UNFORMATTED so dates come back as serials.
async function readTab(client, tab) {
  const g = await client.batchGet([`${tab}!A1:${MAX_COL}`], UNFORMATTED);
  const all = (g.valueRanges[0] && g.valueRanges[0].values) || [];
  const header = checkHeader(tab, (all[0] || []).map((v) => String(cellText(v))));
  return { header, rows: all.slice(1), nrows: all.length };
}

function checkHeader(tab, header) {
  if (!header.length) throw new TabError(`Tab ${tab} has no header row`);
  const want = expectedHeader(tab);
  const missing = want ? want.filter((h) => !header.includes(h)) : [];
  if (missing.length) throw new TabError(`${tab} header is missing ${missing.join(', ')} (have: ${header.join(', ')})`, { missing });
  return header;
}

// Header row only (A1:Z1): appending never needs the tab's body. A header the caller already read
// (apply's precheck) is reused as is.
async function readHeader(client, tab, known) {
  if (known) return checkHeader(tab, known);
  const g = await client.batchGet([`${tab}!A1:${MAX_COL}1`]);
  return checkHeader(tab, (((g.valueRanges[0] && g.valueRanges[0].values) || [])[0] || []).map((v) => String(cellText(v))));
}

function mapObject(tab, header, obj) {
  const unknown = Object.keys(obj).filter((k) => !header.includes(k));
  if (unknown.length) throw new TabError(`${tab}: unknown column(s) ${unknown.map((k) => `"${k}"`).join(', ')}. Header: ${header.join(', ')}`, { columns: unknown });
  return header.map((h) => (Object.prototype.hasOwnProperty.call(obj, h) ? cellText(obj[h]) : ''));
}

async function structural(client, requests) {
  try {
    return await client.batchUpdate(requests);
  } catch (e) {
    // Only a network failure (no status) or a 5xx may have applied; a 4xx definitely did not.
    if (e.status === undefined || e.status >= 500) e.structuralUnknown = true;
    throw e;
  }
}

async function sheetIdOf(client, tab) {
  const meta = await client.meta('sheets(properties(sheetId,title,gridProperties(rowCount)))');
  const sh = (meta.sheets || []).find((s) => s.properties.title === tab);
  if (!sh) throw new TabError(`No tab ${tab}`);
  return sh.properties.sheetId;
}

// Text is a literal stringValue (never parsed); date-looking strings become serials with a date format.
function cellFor(v) {
  if (v === '' || v === null || v === undefined) return { cell: {}, kind: 'plain' };
  if (typeof v === 'string' && T.DATE_RE.test(v)) {
    const dt = v.length > 10;
    return {
      kind: 'date',
      cell: { userEnteredValue: { numberValue: T.serial(v) }, userEnteredFormat: { numberFormat: { type: dt ? 'DATE_TIME' : 'DATE', pattern: dt ? 'yyyy-mm-dd hh:mm:ss' : 'yyyy-mm-dd' } } },
    };
  }
  if (typeof v === 'number') return { cell: { userEnteredValue: { numberValue: v } }, kind: 'plain' };
  if (typeof v === 'boolean') return { cell: { userEnteredValue: { boolValue: v } }, kind: 'plain' };
  return { cell: { userEnteredValue: { stringValue: String(v) } }, kind: 'plain' };
}

// One row of values (header order) -> {values, desc}.
function buildRow(tab, header, mapped, label) {
  const cols = [];
  const values = mapped.map((v, i) => {
    const c = cellFor(v);
    if (v !== '' && v !== null && v !== undefined) cols.push({ name: header[i], value: v, kind: c.kind });
    return c.cell;
  });
  return { values, desc: { tab, cols, label } };
}

function compareDesc(header, row, desc) {
  return desc.cols.every((c) => {
    const have = row[header.indexOf(c.name)];
    return c.kind === 'date' ? T.dateMatches(c.value, have) : T.str(c.value) === T.str(have);
  });
}

// Finds each descriptor's row by content (each row can satisfy only one descriptor).
async function verifyRows(client, descs) {
  const mismatches = [];
  const byTab = new Map();
  for (const d of descs) { if (!byTab.has(d.tab)) byTab.set(d.tab, []); byTab.get(d.tab).push(d); }
  for (const [tab, list] of byTab) {
    const { header, rows } = await readTab(client, tab);
    const used = new Set();
    for (const d of list) {
      if (d.absentHandle) {
        const hi = header.indexOf('handle');
        const left = rows.map((r, i) => i + 2).filter((n) => S.normHandle(rows[n - 2][hi]) === d.absentHandle);
        if (left.length) mismatches.push({ op: d.op, tab, expected: `handle=${d.absentHandle} gone`, text: `${tab}: handle ${d.absentHandle} still on row(s) ${left.join(', ')}`, label: d.label });
        continue;
      }
      const hit = rows.findIndex((r, i) => !used.has(i) && compareDesc(header, r, d));
      if (hit < 0) mismatches.push({ op: d.op, tab, expected: d.cols.map((c) => `${c.name}=${T.str(c.value)}`).join(', '), label: d.label });
      else used.add(hit);
    }
  }
  return { ok: mismatches.length === 0, mismatches };
}

// Single cells (Config) by address.
async function verifyCells(client, cells) {
  if (!cells.length) return { ok: true, mismatches: [] };
  const got = await T.readCells(client, cells.map((c) => c.a1), new Set());
  const mismatches = cells.filter((c) => T.str(c.value) !== T.str(got.get(c.a1))).map((c) => ({ a1: c.a1, expected: T.str(c.value), actual: T.str(got.get(c.a1)) }));
  return { ok: mismatches.length === 0, mismatches };
}

async function appendRows(client, tab, objects, { header: known } = {}) {
  const header = await readHeader(client, tab, known);
  const built = objects.map((o, i) => buildRow(tab, header, mapObject(tab, header, o), `${tab} row ${i + 1}`));
  if (!built.length) return { rows: [], appended: 0 };
  const sheetId = await sheetIdOf(client, tab);
  await structural(client, [{ appendCells: { sheetId, rows: built.map((b) => ({ values: b.values })), fields: CELL_FIELDS } }]);
  return { rows: built.map((b) => b.desc), appended: built.length };
}

const keyMatches = (want, have) => (typeof want === 'string' && T.DATE_RE.test(want) ? T.dateMatches(want, have) : T.str(want) === T.str(have));

// Rows (2-based) whose key columns match the object.
async function findKeyRows(client, tab, keyCols, object) {
  const { header, rows } = await readTab(client, tab);
  for (const k of keyCols) if (!Object.prototype.hasOwnProperty.call(object, k)) throw new TabError(`${tab}: upsert key "${k}" missing from object`);
  const idx = keyCols.map((k) => header.indexOf(k));
  const hits = [];
  rows.forEach((r, i) => { if (keyCols.every((k, n) => keyMatches(object[k], r[idx[n]]))) hits.push(i + 2); });
  return { header, hits };
}

// Update the row whose keyCols match, else append. Two matching rows is an error, never a silent pick.
// With mustExist, no matching row throws (nothing written) instead of appending.
async function upsert(client, tab, keyCols, object, { mustExist = false } = {}) {
  const { header, hits } = await findKeyRows(client, tab, keyCols, object);
  mapObject(tab, header, object);
  if (hits.length > 1) throw new TabError(`${tab}: key ${keyCols.map((k) => object[k]).join('+')} matches rows ${hits.join(' and ')}; refusing to write`, { rows: hits });
  if (!hits.length && mustExist) throw new TabError(`${tab}: no row with ${keyCols.map((k) => `${k}=${object[k]}`).join(', ')}; nothing written`);
  if (!hits.length) return { ...(await appendRows(client, tab, [object], { header })), action: 'insert' };
  const sheetId = await sheetIdOf(client, tab);
  const cols = [];
  const requests = Object.keys(object).map((k) => {
    const c = cellFor(cellText(object[k]));
    if (object[k] !== '' && object[k] != null) cols.push({ name: k, value: object[k], kind: c.kind });
    return { updateCells: { rows: [{ values: [c.cell] }], fields: CELL_FIELDS, start: { sheetId, rowIndex: hits[0] - 1, columnIndex: header.indexOf(k) } } };
  });
  await structural(client, requests);
  return { rows: [{ tab, cols: [...keyCols.map((k) => ({ name: k, value: object[k], kind: cellFor(object[k]).kind })), ...cols.filter((c) => !keyCols.includes(c.name))], label: `${tab} row ${hits[0]}` }], action: 'update', row: hits[0] };
}

// Phase 8: update-or-append many objects keyed by one column in ONE batchUpdate (one read, one write). Only the keys
// present on each object are written, so other columns of an existing row stay as they are. A key on two rows refuses.
async function upsertMany(client, tab, keyCol, objects) {
  const [{ header, rows }, sheetId] = await Promise.all([readTab(client, tab), sheetIdOf(client, tab)]);
  const ki = header.indexOf(keyCol);
  if (ki < 0) throw new TabError(`${tab}: no column ${keyCol}`);
  const at = new Map();
  rows.forEach((r, i) => {
    const k = T.str(r[ki]).trim();
    if (!k) return;
    if (at.has(k)) throw new TabError(`${tab}: ${keyCol} ${k} is on rows ${at.get(k)} and ${i + 2}; refusing to write`);
    at.set(k, i + 2);
  });
  const requests = [];
  const appends = [];
  const descs = [];
  for (const o of objects) {
    mapObject(tab, header, o);
    const row = at.get(T.str(o[keyCol]).trim());
    if (!row) { const b = buildRow(tab, header, mapObject(tab, header, o), `${tab} new ${o[keyCol]}`); appends.push(b.values); descs.push(b.desc); continue; }
    const cols = [];
    for (const k of Object.keys(o)) {
      const c = cellFor(cellText(o[k]));
      if (o[k] !== '' && o[k] != null) cols.push({ name: k, value: o[k], kind: c.kind });
      requests.push({ updateCells: { rows: [{ values: [c.cell] }], fields: CELL_FIELDS, start: { sheetId, rowIndex: row - 1, columnIndex: header.indexOf(k) } } });
    }
    descs.push({ tab, cols, label: `${tab} row ${row}` });
  }
  if (appends.length) requests.push({ appendCells: { sheetId, rows: appends.map((values) => ({ values })), fields: CELL_FIELDS } });
  if (requests.length) await structural(client, requests);
  return { rows: descs };
}

// Clears rows 2+ (never deletes them: Sheets refuses to delete every non-frozen row, and deleting would shrink the
// grid) and appends the new rows in ONE batchUpdate (all or nothing). appendCells reuses the cleared rows and grows the grid.
async function replaceAll(client, tab, objects) {
  const [{ header, nrows }, sheetId] = await Promise.all([readTab(client, tab), sheetIdOf(client, tab)]);
  const built = objects.map((o, i) => buildRow(tab, header, mapObject(tab, header, o), `${tab} row ${i + 1}`));
  const requests = [];
  if (nrows > 1) {
    const blank = { values: header.map(() => ({})) };
    requests.push({ updateCells: { rows: Array.from({ length: nrows - 1 }, () => blank), fields: CELL_FIELDS, start: { sheetId, rowIndex: 1, columnIndex: 0 } } });
  }
  if (built.length) requests.push({ appendCells: { sheetId, rows: built.map((b) => ({ values: b.values })), fields: CELL_FIELDS } });
  if (requests.length) await structural(client, requests);
  return { rows: built.map((b) => b.desc), replaced: objects.length };
}

async function addExclusion(client, handle, reason, { now = new Date() } = {}) {
  const key = S.normHandle(handle);
  if (!key) throw new TabError('exclusion needs a handle');
  if (!S.ALLOWED.exclude_reason.includes(reason)) {
    throw new TabError(`Exclude reason "${reason}" is not allowed. Allowed: ${S.ALLOWED.exclude_reason.join(', ')}`);
  }
  const { header, rows } = await readTab(client, 'Exclude');
  const hi = header.indexOf('handle');
  if (rows.some((r) => S.normHandle(r[hi]) === key)) return { rows: [], skipped: true };
  return { ...(await appendRows(client, 'Exclude', [{ handle: key, reason, added_on: dublinDate(now) }], { header })), skipped: false };
}

// Rewrite the handle cell of every row whose handle is `from` (normHandle) to `to`, keeping the rest of the row.
// Refuses when `to` is already in the tab (that would duplicate it). With requireFrom, a missing `from` is an
// error; otherwise there is nothing to do. One RAW values write (idempotent, so the client may retry it).
async function replaceHandle(client, tab, from, to, { requireFrom = false } = {}) {
  const f = S.normHandle(from);
  const t = S.normHandle(to);
  const { header, rows } = await readTab(client, tab);
  const hi = header.indexOf('handle');
  if (hi < 0) throw new TabError(`${tab} has no handle column`);
  const clash = rows.map((r, i) => i + 2).filter((n) => S.normHandle(rows[n - 2][hi]) === t);
  if (clash.length) throw new TabError(`${tab}: "${t}" is already in ${tab} (row ${clash.join(', ')}); not renaming "${f}" onto it`, { rows: clash });
  const hits = rows.map((r, i) => i + 2).filter((n) => S.normHandle(rows[n - 2][hi]) === f);
  if (!hits.length) {
    if (requireFrom) throw new TabError(`${tab}: "${f}" is not in ${tab}`);
    return { rows: [], changed: 0, at: [] };
  }
  try {
    await client.batchUpdateValues(hits.map((n) => ({ range: `${tab}!${T.colLetter(hi + 1)}${n}`, values: [[t]] })), 'RAW');
  } catch (e) {
    if (e.status === undefined || e.status >= 500) e.writeUnknown = true; // sent and failed: it may have applied
    throw e;
  }
  return {
    rows: [
      { tab, cols: [{ name: 'handle', value: t, kind: 'plain' }], label: `${tab} ${f} -> ${t}` },
      { tab, absentHandle: f, label: `${tab} ${f} gone` },
    ],
    changed: hits.length,
    at: hits,
  };
}

async function log(client, job, status, detail, { now = new Date(), header } = {}) {
  if (!LOG_STATUS.includes(status)) throw new TabError(`SystemLog status "${status}" must be one of ${LOG_STATUS.join('|')}`);
  return appendRows(client, 'SystemLog', [{ ts: dublinStamp(now), job, status, detail: String(detail == null ? '' : detail).slice(0, 2000) }], { header });
}

// Config settings block A:C = SETTING, VALUE, NOTES. Updates column B of the row whose A equals key (one RAW cell).
async function setConfig(client, key, value) {
  const g = await client.get('Config!A:C');
  const rows = g.values || [];
  let row = 0;
  for (let i = 0; i < rows.length; i++) if (String(rows[i][0] || '').trim() === key) { row = i + 1; break; }
  if (!row) throw new TabError(`Config key "${key}" not found (run 03_sheet/sheets/provision.js first)`, { key });
  const cell = { a1: `Config!B${row}`, value };
  await client.batchUpdateValues([{ range: cell.a1, values: [[value]] }], 'RAW');
  return { cells: [cell] };
}

async function configKeys(client) {
  const g = await client.get('Config!A:A');
  return new Set((g.values || []).map((r) => String(r[0] || '').trim()).filter(Boolean));
}

module.exports = {
  appendRows, upsert, upsertMany, replaceAll, addExclusion, replaceHandle, log, setConfig, verifyRows, verifyCells, configKeys, readTab, readHeader, findKeyRows,
  expectedHeader, structural, TabError, LOG_STATUS, sheetIdOf,
};
