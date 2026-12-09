// Handle-keyed writes to the Tickets tab. Rows are never addressed by number across a read/write gap:
// commit() re-reads column A and re-resolves every handle immediately before writing.
const { dublinStamp } = require('./time');
const S = require('./schema');

const TAB = 'Tickets';
const LAST_COL = S.TICKET_COLUMNS.length; // 45
const PRE_PROVISION_COLS = 39;            // names present before Task 5 provisioning (A:AM)
const FIRST_NEW_COL = 41;                 // AO

class SheetsError extends Error {
  constructor(message, extra) {
    super(message);
    this.name = this.constructor.name;
    Object.assign(this, extra);
  }
}
class HeaderMismatch extends SheetsError {}
class UnknownHandle extends SheetsError {}
class DuplicateHandle extends SheetsError {}
class UnknownColumn extends SheetsError {}
class ReadOnlyColumn extends SheetsError {}
class GuardedColumn extends SheetsError {}
class NotProvisioned extends SheetsError {}
class InvalidValue extends SheetsError {}
class Conflict extends SheetsError {}

function colLetter(n) {
  let s = '';
  for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

const trimTail = (arr) => { const a = arr.slice(); while (a.length && a[a.length - 1] === '') a.pop(); return a; };
const sameStr = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const str = (v) => (v === undefined || v === null ? '' : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : String(v));

// Accepts the full 45 names, or the pre-provision shape (first 39, AN1 blank or content_engaged, nothing after).
function classifyHeader(raw) {
  const h = trimTail(raw.map((v) => (v == null ? '' : String(v))));
  const cols = S.TICKET_COLUMNS;
  if (sameStr(h, cols)) return { provisioned: true };
  const head = cols.slice(0, PRE_PROVISION_COLS);
  if (h.length >= PRE_PROVISION_COLS && sameStr(h.slice(0, PRE_PROVISION_COLS), head)) {
    if (h.length === PRE_PROVISION_COLS) return { provisioned: false };
    if (h.length === PRE_PROVISION_COLS + 1 && h[PRE_PROVISION_COLS] === 'content_engaged') return { provisioned: false };
  }
  const bad = [];
  for (let i = 0; i < Math.max(h.length, cols.length) && bad.length < 5; i++) {
    if ((h[i] || '') !== (cols[i] || '') && !(i === PRE_PROVISION_COLS && !h[i])) bad.push(`col ${i + 1}: have "${h[i] || ''}", want "${cols[i] || ''}"`);
  }
  throw new HeaderMismatch(`Tickets header does not match the expected layout (${h.length} names). ${bad.join('; ')}`, { header: h });
}

async function loadTickets(client) {
  const [meta, vals] = await Promise.all([
    client.meta('sheets(properties(sheetId,title,gridProperties(rowCount)))'),
    client.get(`${TAB}!A1:${colLetter(LAST_COL)}`),
  ]);
  const sheet = (meta.sheets || []).find((s) => s.properties.title === TAB);
  if (!sheet) throw new HeaderMismatch('No Tickets tab');
  const all = vals.values || [];
  const header = (all[0] || []).map((v) => (v == null ? '' : String(v)));
  const { provisioned } = classifyHeader(header);
  const rows = all.slice(1).map((r) => { const p = r.slice(); while (p.length < LAST_COL) p.push(''); return p; });
  const index = new Map();
  rows.forEach((r, i) => {
    const k = S.normHandle(r[0]);
    if (!k) return;
    if (!index.has(k)) index.set(k, []);
    index.get(k).push(i + 2);
  });
  return { header, rows, index, sheetId: sheet.properties.sheetId, provisioned };
}

function resolve(index, handle) {
  const k = S.normHandle(handle);
  const hit = index.get(k);
  if (!hit || !hit.length) throw new UnknownHandle(`Unknown handle "${k}"`, { handle: k });
  if (hit.length > 1) throw new DuplicateHandle(`Handle "${k}" appears on rows ${hit.join(' and ')}; refusing to write`, { handle: k, rows: hit });
  return hit[0];
}

// Validate one column write; returns {column, col, value, input, kind}. kind: 'date' | 'plain'.
function prepareField(state, field, value, { allowExclusionSwitch = false, forInsert = false } = {}) {
  if (field === 'handle') throw new ReadOnlyColumn('handle is the key and is never rewritten here');
  if (field === 'notes' && !forInsert) throw new ReadOnlyColumn('notes is prepend-only; use planNote');
  const col = S.COL[field];
  if (!col) throw new UnknownColumn(`Unknown Tickets column "${field}"`, { column: field });
  if (S.READ_ONLY.has(field)) throw new ReadOnlyColumn(`${field} is computed and never written`, { column: field });
  if (S.GUARDED.has(field) && !allowExclusionSwitch) {
    throw new GuardedColumn(`${field} is only written with allowExclusionSwitch: true`, { column: field });
  }
  if (col >= FIRST_NEW_COL && !state.provisioned) {
    throw new NotProvisioned(`${field} is column ${colLetter(col)}, which has no header yet (run provisioning first)`, { column: field });
  }
  if (value === undefined) throw new InvalidValue(`${field}: value is undefined`, { column: field });
  if (value instanceof Date) {
    if (!S.DATE_COLS.has(field)) throw new InvalidValue(`${field}: a Date is only accepted for a date column`, { column: field });
    if (Number.isNaN(value.getTime())) throw new InvalidValue(`${field}: invalid Date`, { column: field });
    value = dublinStamp(value);
  }
  // One type rule for insert and update (schema.coerceTyped): BOOL -> boolean, NUM -> number, DATE -> normalised stamp.
  const typed = S.coerceTyped(field, value);
  if (typed.error) throw new InvalidValue(typed.error, { column: field });
  value = typed.value === null ? '' : typed.value;

  if (S.ALLOWED[field] && !S.ALLOWED[field].includes(str(value))) {
    throw new InvalidValue(`${field}: "${str(value)}" is not allowed. Allowed: ${S.ALLOWED[field].map((v) => `"${v}"`).join(', ')}`, { column: field, allowed: S.ALLOWED[field] });
  }
  // Dates go USER_ENTERED (Sheets parses the stamp into a serial). Everything else is RAW, so text never becomes a
  // formula and booleans/numbers keep their JSON type. planInsert sends the same types as structural cell values.
  if (S.DATE_COLS.has(field) && value !== '') return { column: field, col, value, input: 'USER_ENTERED', kind: 'date' };
  return { column: field, col, value, input: 'RAW', kind: 'plain' };
}

// A Date, or a date-looking string, is compared by serial against an UNFORMATTED read at commit time.
const DATE_RE = /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}:\d{2})?$/;
function dateExpect(v) {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return { stamp: dublinStamp(v) };
  if (typeof v === 'string' && DATE_RE.test(v)) return { stamp: v };
  return null;
}

// Typed expect values are checked and normalised like written values ('' = currently blank is allowed).
function normExpect(expect) {
  const out = {};
  for (const [field, want] of Object.entries(expect || {})) {
    if (!S.COL[field]) throw new UnknownColumn(`expect: unknown column "${field}"`, { column: field });
    const t = S.coerceTyped(field, want instanceof Date ? dublinStamp(want) : want, { expect: true });
    if (t.error) throw new InvalidValue(`expect: ${t.error}`, { column: field });
    out[field] = t.value === null ? '' : t.value;
  }
  return out;
}

// An unticked checkbox can read back blank, so an expected false also matches ''.
function plainExpectMatches(want, have) {
  if (want === false) return str(have) === '' || str(have) === 'FALSE';
  return str(have) === str(want);
}

function checkExpect(expect, current, handle) {
  for (const [field, want] of Object.entries(expect || {})) {
    if (!S.COL[field]) throw new UnknownColumn(`expect: unknown column "${field}"`, { column: field });
    if (dateExpect(want)) continue; // formatted state cannot be compared to a date; commit checks the serial
    const have = str(current(field));
    if (!plainExpectMatches(want, have)) {
      throw new Conflict(`${handle}.${field} is "${have}", expected "${str(want)}"; nothing written`, { handle, column: field, expected: str(want), actual: have });
    }
  }
}

function planUpdate(state, handle, fields, { expect: rawExpect, allowExclusionSwitch = false } = {}) {
  const key = S.normHandle(handle);
  const expect = rawExpect ? normExpect(rawExpect) : rawExpect;
  const row = resolve(state.index, key);
  const names = Object.keys(fields || {});
  for (const f of Object.keys(expect || {})) {
    if (!names.includes(f)) throw new InvalidValue(`expect.${f} is not among the fields being written`, { column: f });
  }
  const prepared = names.map((f) => prepareField(state, f, fields[f], { allowExclusionSwitch }));
  const cur = state.rows[row - 2];
  checkExpect(expect, (f) => cur[S.COL[f] - 1], key);
  return prepared.map((p) => {
    const w = { a1: `${TAB}!${colLetter(p.col)}${row}`, value: p.value, input: p.input, handle: key, column: p.column };
    if (p.kind === 'date') w.kind = 'date';
    if (expect && Object.prototype.hasOwnProperty.call(expect, p.column)) {
      const d = dateExpect(expect[p.column]);
      w.expect = d ? d.stamp : str(expect[p.column]);
      if (d) w.expectDate = true;
      if (expect[p.column] === false) w.expectFalse = true;
    }
    return w;
  });
}

function planNote(state, handle, text) {
  const key = S.normHandle(handle);
  const row = resolve(state.index, key);
  if (typeof text !== 'string' || !text.trim()) throw new InvalidValue('note text must be a non-empty string', { column: 'notes' });
  const cur = str(state.rows[row - 2][S.COL.notes - 1]);
  return [{
    a1: `${TAB}!${colLetter(S.COL.notes)}${row}`,
    value: cur ? `${text} | ${cur}` : text,
    input: 'RAW', handle: key, column: 'notes', prepend: text,
  }];
}

// Rename a ticket's handle in place (column A of its row; every other cell is kept). profile_url is computed
// and is regenerated by recomputeAll. `expect` checks other cells of the row (e.g. {stage}) at commit time.
function planRename(state, from, to, { expect: rawExpect } = {}) {
  const f = S.normHandle(from);
  const t = S.normHandle(to);
  if (!f || !t) throw new InvalidValue('rename needs from and to');
  if (f === t) throw new InvalidValue(`rename ${f} -> ${t}: from and to are the same handle`);
  const row = resolve(state.index, f);
  const there = state.index.get(t);
  if (there && there.length) {
    throw new DuplicateHandle(`Cannot rename "${f}" to "${t}": "${t}" already exists on row(s) ${there.join(', ')}`, { handle: t, rows: there });
  }
  const expect = rawExpect ? normExpect(rawExpect) : null;
  const w = { a1: `${TAB}!A${row}`, value: t, input: 'RAW', handle: f, column: 'handle', renameTo: t };
  if (expect) {
    const cur = state.rows[row - 2];
    checkExpect(expect, (c) => cur[S.COL[c] - 1], f);
    w.checks = Object.entries(expect).map(([column, v]) => {
      const d = dateExpect(v);
      return { column, expect: d ? d.stamp : str(v), expectDate: !!d, expectFalse: v === false };
    });
  }
  return [w];
}

const EPOCH_MS = Date.UTC(1899, 11, 30);
function serial(stamp) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}):(\d{2}))?$/.exec(stamp);
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  return (ms - EPOCH_MS) / 86400000;
}

function cellValue(p) {
  if (p.kind === 'date') return { userEnteredValue: { numberValue: serial(p.value) } };
  if (p.value === '') return {};
  if (typeof p.value === 'number') return { userEnteredValue: { numberValue: p.value } };
  if (typeof p.value === 'boolean') return { userEnteredValue: { boolValue: p.value } };
  return { userEnteredValue: { stringValue: p.value } }; // stringValue is literal, never parsed
}

// tickets: [{handle, ...fields}]. Returns [insertDimension, updateCells]: one structural batchUpdate, rows at the top.
function planInsert(state, tickets) {
  if (!Array.isArray(tickets) || !tickets.length) throw new InvalidValue('planInsert needs at least one ticket');
  const seen = new Set();
  const expected = [];
  const rows = tickets.map((t) => {
    const key = S.normHandle(t.handle);
    if (!key) throw new InvalidValue('ticket has no handle', { column: 'handle' });
    const existing = state.index.get(key);
    if (existing && existing.length) throw new DuplicateHandle(`Handle "${key}" already exists on row(s) ${existing.join(', ')}`, { handle: key, rows: existing });
    if (seen.has(key)) throw new DuplicateHandle(`Handle "${key}" appears twice in this insert`, { handle: key, rows: [] });
    seen.add(key);
    const cells = Array.from({ length: LAST_COL }, () => ({}));
    cells[0] = { userEnteredValue: { stringValue: key } };
    expected.push({ handle: key, column: 'handle', value: key, kind: 'plain' });
    for (const [f, v] of Object.entries(t)) {
      if (f === 'handle') continue;
      const p = prepareField(state, f, v, { forInsert: true });
      cells[p.col - 1] = cellValue(p);
      if (p.value !== '') expected.push({ handle: key, column: f, value: p.value, kind: p.kind });
    }
    let end = cells.length;
    while (end > 1 && !cells[end - 1].userEnteredValue) end--;
    return { values: cells.slice(0, end) };
  });
  const n = tickets.length;
  const reqs = [
    { insertDimension: { range: { sheetId: state.sheetId, dimension: 'ROWS', startIndex: 1, endIndex: 1 + n }, inheritFromBefore: false } },
    { updateCells: { rows, fields: 'userEnteredValue', start: { sheetId: state.sheetId, rowIndex: 1, columnIndex: 0 } } },
  ];
  reqs.expected = expected; // verify() descriptors built from the prepared (typed, normalised) values; never sent
  return reqs;
}

// Fresh column-A read -> Map<normHandle, rowNumber[]>.
async function freshIndex(client) {
  const r = await client.get(`${TAB}!A:A`);
  const index = new Map();
  (r.values || []).forEach((v, i) => {
    if (i === 0) return;
    const k = S.normHandle(v[0]);
    if (!k) return;
    if (!index.has(k)) index.set(k, []);
    index.get(k).push(i + 1);
  });
  return index;
}

const cellOf = (col, row) => `${TAB}!${colLetter(col)}${row}`;
const UNFORMATTED = { valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER' };

const firstVal = (vr) => (vr.values && vr.values[0] && vr.values[0][0] !== undefined ? vr.values[0][0] : '');

// Date cells compare by serial (1899-12-30 epoch, 1 s tolerance); a cell holding text compares as text.
function dateMatches(stamp, have) {
  if (typeof have === 'number') return Math.abs(have - serial(stamp)) * 86400 <= 1 + 1e-6;
  return str(have) === stamp;
}

// Read cells; `dateCells` are read UNFORMATTED, the rest formatted. Returns Map<a1, value>.
async function readCells(client, cells, dateCells) {
  const out = new Map();
  const plain = [...new Set(cells.filter((c) => !dateCells.has(c)))];
  const dates = [...new Set(cells.filter((c) => dateCells.has(c)))];
  if (plain.length) { const g = await client.batchGet(plain); plain.forEach((c, i) => out.set(c, firstVal(g.valueRanges[i]))); }
  if (dates.length) { const g = await client.batchGet(dates, UNFORMATTED); dates.forEach((c, i) => out.set(c, firstVal(g.valueRanges[i]))); }
  return out;
}

// Re-resolve every write by handle against the live sheet, apply conflict checks and note prepends.
// Returns resolved writes (new a1, final value). Throws before anything is written.
async function resolveWrites(client, writes, skipHandles = new Set(), knownIndex = null) {
  const todo = writes.filter((w) => !skipHandles.has(w.handle));
  if (!todo.length) return [];
  const index = knownIndex || await freshIndex(client);
  const rowOf = new Map();
  for (const w of todo) if (!rowOf.has(w.handle)) rowOf.set(w.handle, resolve(index, w.handle));

  // A rename's new handle must still be free on this read.
  for (const w of todo) {
    if (w.renameTo && index.has(w.renameTo)) {
      throw new DuplicateHandle(`Cannot rename "${w.handle}" to "${w.renameTo}": it already exists on row(s) ${index.get(w.renameTo).join(', ')}; nothing written`, { handle: w.renameTo, rows: index.get(w.renameTo) });
    }
  }
  const need = todo.filter((w) => w.prepend !== undefined || w.expect !== undefined);
  const checked = todo.filter((w) => w.checks && w.checks.length); // a rename's expect: other cells of the row
  let cur = new Map();
  if (need.length || checked.length) {
    const a1s = need.map((w) => cellOf(S.COL[w.column], rowOf.get(w.handle)));
    const dates = new Set(need.filter((w) => w.expectDate).map((w) => cellOf(S.COL[w.column], rowOf.get(w.handle))));
    for (const w of checked) {
      for (const c of w.checks) {
        const a1 = cellOf(S.COL[c.column], rowOf.get(w.handle));
        a1s.push(a1);
        if (c.expectDate) dates.add(a1);
      }
    }
    cur = await readCells(client, a1s, dates);
  }
  const out = [];
  for (const w of todo) {
    const a1 = cellOf(S.COL[w.column], rowOf.get(w.handle));
    for (const c of w.checks || []) {
      const ca1 = cellOf(S.COL[c.column], rowOf.get(w.handle));
      const ok = c.expectDate ? dateMatches(c.expect, cur.get(ca1)) : plainExpectMatches(c.expectFalse ? false : c.expect, cur.get(ca1));
      if (!ok) {
        throw new Conflict(`${w.handle}.${c.column} is "${str(cur.get(ca1))}", expected "${c.expect}"; nothing written`, { handle: w.handle, column: c.column, expected: c.expect, actual: str(cur.get(ca1)) });
      }
    }
    if (w.expect !== undefined) {
      const ok = w.expectDate ? dateMatches(w.expect, cur.get(a1)) : plainExpectMatches(w.expectFalse ? false : w.expect, cur.get(a1));
      if (!ok) {
        throw new Conflict(`${w.handle}.${w.column} is "${str(cur.get(a1))}", expected "${w.expect}"; nothing written`, { handle: w.handle, column: w.column, expected: w.expect, actual: str(cur.get(a1)) });
      }
    }
    let value = w.value;
    if (w.prepend !== undefined) {
      const c = str(cur.get(a1));
      value = c ? `${w.prepend} | ${c}` : w.prepend;
      cur.set(a1, value); // a second note for the same handle chains onto this one
    }
    out.push({ ...w, a1, value });
  }
  return out;
}

// plan: any mix of Request objects (from planInsert) and CellWrites. Inserts first, then values.
// Errors thrown after the structural batchUpdate returned carry structuralApplied=true and inserted=[handles];
// a failure of the batchUpdate call itself carries structuralUnknown=true (it may or may not have applied).
async function commit(client, plan) {
  const requests = plan.filter((p) => !p.a1);
  const writes = plan.filter((p) => p.a1);
  const insertedList = [];
  for (const r of requests) {
    if (!r.updateCells) continue;
    for (const row of r.updateCells.rows) {
      const v = row.values && row.values[0] && row.values[0].userEnteredValue;
      if (v && v.stringValue) insertedList.push(S.normHandle(v.stringValue));
    }
  }
  const inserted = new Set(insertedList);
  if (inserted.size !== insertedList.length) {
    const dup = insertedList.find((h, i) => insertedList.indexOf(h) !== i);
    throw new DuplicateHandle(`Handle "${dup}" is inserted more than once in this plan`, { handle: dup, rows: [] });
  }

  let structuralApplied = false;
  try {
    if (requests.length) {
      // Validate against the live sheet first so a duplicate or conflict leaves it untouched.
      const live = await freshIndex(client);
      for (const h of inserted) {
        if (live.has(h)) throw new DuplicateHandle(`Handle "${h}" already exists on row(s) ${live.get(h).join(', ')}; not inserting a second copy`, { handle: h, rows: live.get(h) });
      }
      await resolveWrites(client, writes, inserted, live);
      try {
        await client.batchUpdate(requests);
      } catch (e) {
        // Only a network failure (no status) or a 5xx may have applied; a 4xx definitely did not.
        if (e.status === undefined || e.status >= 500) e.structuralUnknown = true;
        throw e;
      }
      structuralApplied = true;
    }
    const resolved = [];
    // Re-read column A after the structural step (rows moved); with no insert this is the only read.
    // The index is returned so verify() can reuse it: values writes never move rows.
    const index = writes.length ? await freshIndex(client) : null;
    {
      // Several writes to one cell in a plan (e.g. two notes): only the last value is sent and reported.
      const last = new Map();
      for (const w of await resolveWrites(client, writes, new Set(), index)) last.set(w.a1, w);
      resolved.push(...last.values());
    }
    const written = [];
    for (const input of ['RAW', 'USER_ENTERED']) {
      const group = resolved.filter((w) => w.input === input);
      if (!group.length) continue;
      try {
        await client.batchUpdateValues(group.map((w) => ({ range: w.a1, values: [[w.value]] })), input);
      } catch (e) {
        e.written = written.slice();
        e.unknownWrites = group; // this call failed after being sent: whether it applied is unknown
        throw e;
      }
      written.push(...group);
    }
    return { written, inserted: inserted.size, index };
  } catch (e) {
    if (structuralApplied) {
      e.structuralApplied = true;
      e.inserted = [...inserted];
      if (!e.written) e.written = [];
    }
    throw e;
  }
}

// opts.index: a column-A index read after the last structural change (commit returns one), saving a read.
async function verify(client, written, { index: known } = {}) {
  if (!written.length) return { ok: true, mismatches: [] };
  const index = known || await freshIndex(client);
  const mismatches = [];
  const located = [];
  for (const w of written) {
    // A rename is looked up by its old handle on commit's (pre-write) index, by its new one on a fresh read.
    const key = w.renameTo && !index.has(w.handle) ? w.renameTo : w.handle;
    try { located.push({ w, a1: cellOf(S.COL[w.column], resolve(index, key)) }); } catch (e) {
      mismatches.push({ handle: w.handle, column: w.column, expected: str(w.value), actual: `(${e.name})` });
    }
  }
  if (located.length) {
    const dateSet = new Set(located.filter((l) => l.w.kind === 'date').map((l) => l.a1));
    const got = await readCells(client, located.map((l) => l.a1), dateSet);
    for (const l of located) {
      const have = got.get(l.a1);
      const ok = l.w.kind === 'date' ? dateMatches(l.w.value, have) : str(l.w.value) === str(have);
      if (!ok) mismatches.push({ handle: l.w.handle, column: l.w.column, expected: str(l.w.value), actual: str(have) });
    }
  }
  return { ok: mismatches.length === 0, mismatches };
}

module.exports = {
  loadTickets, planUpdate, planNote, planInsert, planRename, commit, verify, colLetter,
  freshIndex, readCells, dateMatches, serial, DATE_RE, str,
  HeaderMismatch, UnknownHandle, DuplicateHandle, UnknownColumn, ReadOnlyColumn, GuardedColumn,
  NotProvisioned, InvalidValue, Conflict,
};
