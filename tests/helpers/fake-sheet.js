// In-memory fake of the Task 1 client interface over a 2-D array per tab.
// Mirrors the real API where it matters: reads trim trailing blanks, values writes land at a start cell,
// structural batchUpdate supports insertDimension / deleteDimension / updateCells.
function colNum(letters) {
  let n = 0;
  for (const c of letters) n = n * 26 + (c.charCodeAt(0) - 64);
  return n;
}

function parseRange(range) {
  const m = /^(?:'?([^'!]+)'?!)?([A-Z]+)(\d*)(?::([A-Z]+)(\d*))?$/.exec(range);
  if (!m) throw new Error('fake-sheet: cannot parse range ' + range);
  const c1 = colNum(m[2]);
  const r1 = m[3] ? Number(m[3]) : 1;
  const c2 = m[4] ? colNum(m[4]) : c1;
  const r2 = m[4] ? (m[5] ? Number(m[5]) : Infinity) : r1;
  return { tab: m[1] || 'Tickets', c1, r1, c2, r2 };
}

function createFakeSheet(initial = {}, opts = {}) {
  const tabs = {};
  let nextId = 0;
  for (const [title, rows] of Object.entries(initial)) tabs[title] = { sheetId: nextId++, rows: rows.map((r) => r.slice()), gridRows: Math.max(opts.gridRows || Infinity, rows.length), frozen: opts.frozenRows || 0 };
  const calls = [];
  const hooks = { afterRead: null, beforeValuesWrite: null, afterValuesWrite: null, afterStructural: null, beforeStructural: null };

  const tab = (name) => {
    if (!tabs[name]) throw new Error('fake-sheet: no tab ' + name);
    return tabs[name];
  };
  const byId = (id) => Object.values(tabs).find((t) => t.sheetId === id);

  // A cell may be {f, u}: formatted text vs unformatted value (e.g. a date shown as 01/12/2026).
  function read(range, ro) {
    const unf = ro && ro.valueRenderOption === 'UNFORMATTED_VALUE';
    const p = parseRange(range);
    const t = tab(p.tab);
    const last = Math.min(p.r2, t.rows.length);
    const out = [];
    for (let r = p.r1; r <= last; r++) {
      const row = t.rows[r - 1] || [];
      const cells = [];
      for (let c = p.c1; c <= p.c2; c++) {
        let v = row[c - 1];
        if (v && typeof v === 'object') v = unf ? v.u : v.f;
        cells.push(v === undefined || v === null ? '' : v);
      }
      while (cells.length && cells[cells.length - 1] === '') cells.pop();
      out.push(cells);
    }
    while (out.length && out[out.length - 1].length === 0) out.pop();
    return out.length ? { range, majorDimension: 'ROWS', values: out } : { range, majorDimension: 'ROWS' };
  }

  function writeAt(t, r, c, v) {
    while (t.rows.length < r) t.rows.push([]);
    const row = t.rows[r - 1];
    while (row.length < c - 1) row.push('');
    row[c - 1] = v;
  }

  function cellToValue(cell) {
    const u = cell.userEnteredValue;
    if (!u) return '';
    return u.stringValue !== undefined ? u.stringValue : u.numberValue !== undefined ? u.numberValue : u.boolValue !== undefined ? u.boolValue : u.formulaValue !== undefined ? u.formulaValue : '';
  }

  const client = {
    async get(range) { calls.push({ op: 'get', range }); const out = read(range); if (hooks.afterRead) hooks.afterRead('get', range); return out; },
    async batchGet(ranges, ro) {
      calls.push({ op: 'batchGet', ranges, ro });
      const out = { valueRanges: ranges.map((r) => read(r, ro)) };
      if (hooks.afterRead) hooks.afterRead('batchGet', ranges);
      return out;
    },
    async batchUpdateValues(data, valueInputOption) {
      calls.push({ op: 'batchUpdateValues', data, valueInputOption });
      if (hooks.beforeValuesWrite) hooks.beforeValuesWrite(data, valueInputOption);
      if (opts.failValuesWriteOn === valueInputOption) throw new Error('fake-sheet: injected failure');
      let cells = 0;
      for (const d of data) {
        const p = parseRange(d.range);
        const t = tab(p.tab);
        if (p.r1 + d.values.length - 1 > t.gridRows) throw new Error('fake-sheet: values write beyond grid rows');
        if (opts.gridColumns && p.c1 + (d.values[0] || []).length - 1 > opts.gridColumns) throw new Error('fake-sheet: beyond grid');
        d.values.forEach((row, i) => row.forEach((v, j) => {
          if (opts.parseUserEntered && valueInputOption === 'USER_ENTERED' && typeof v === 'string') {
            // Sheets parses USER_ENTERED text: TRUE/FALSE become booleans, numeric text a number.
            if (/^(true|false)$/i.test(v)) v = v.toUpperCase() === 'TRUE';
            else if (/^-?\d+(\.\d+)?$/.test(v)) v = Number(v);
          }
          if (opts.parseDates && valueInputOption === 'USER_ENTERED' && typeof v === 'string') {
            const m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}):(\d{2}))?$/.exec(v);
            if (m) v = { f: `${m[3]}/${m[2]}/${m[1]}`, u: (Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) - Date.UTC(1899, 11, 30)) / 86400000 };
          }
          writeAt(t, p.r1 + i, p.c1 + j, v); cells++;
        }));
      }
      if (hooks.afterValuesWrite) hooks.afterValuesWrite(data, valueInputOption);
      return { totalUpdatedCells: cells };
    },
    async batchUpdate(requests) {
      calls.push({ op: 'batchUpdate', requests });
      if (hooks.beforeStructural) hooks.beforeStructural(requests);
      for (const rq of requests) {
        if (rq.insertDimension) {
          const { range } = rq.insertDimension;
          const t = byId(range.sheetId);
          if (range.dimension !== 'ROWS') throw new Error('fake-sheet: only ROWS');
          while (t.rows.length < range.startIndex) t.rows.push([]);
          t.rows.splice(range.startIndex, 0, ...Array.from({ length: range.endIndex - range.startIndex }, () => []));
          t.gridRows += range.endIndex - range.startIndex;
        } else if (rq.deleteDimension) {
          const { range } = rq.deleteDimension;
          if (byId(range.sheetId).frozen && range.startIndex <= byId(range.sheetId).frozen && range.endIndex >= byId(range.sheetId).gridRows) {
            throw Object.assign(new Error("Sheets API POST failed: HTTP 400 You can't delete all the non-frozen rows on the sheet."), { status: 400 });
          }
          const t = byId(range.sheetId);
          t.rows.splice(range.startIndex, range.endIndex - range.startIndex);
          t.gridRows = Math.max(t.rows.length, t.gridRows - (range.endIndex - range.startIndex));
        } else if (rq.addSheet) {
          const p = rq.addSheet.properties;
          if (tabs[p.title]) throw Object.assign(new Error('Sheets API POST failed: HTTP 400 A sheet with the name "' + p.title + '" already exists.'), { status: 400 });
          const id = p.sheetId !== undefined ? p.sheetId : nextId;
          if (byId(id)) throw Object.assign(new Error('Sheets API POST failed: HTTP 400 sheetId ' + id + ' already exists'), { status: 400 });
          nextId = Math.max(nextId, id + 1);
          const gp = p.gridProperties || {};
          tabs[p.title] = { sheetId: id, rows: [], gridRows: gp.rowCount || 1000, frozen: gp.frozenRowCount || 0, bold: {} };
        } else if (rq.updateSheetProperties) {
          const { properties, fields } = rq.updateSheetProperties;
          const t = byId(properties.sheetId);
          if (!t) throw Object.assign(new Error('Sheets API POST failed: HTTP 400 no sheet ' + properties.sheetId), { status: 400 });
          if (/frozenRowCount/.test(fields)) t.frozen = properties.gridProperties.frozenRowCount;
        } else if (rq.updateCells) {
          const { start, rows } = rq.updateCells;
          const t = byId(start.sheetId);
          if (start.rowIndex + rows.length > t.gridRows) throw new Error('fake-sheet: updateCells beyond grid rows');
          rows.forEach((row, i) => (row.values || []).forEach((cell, j) => {
            writeAt(t, start.rowIndex + 1 + i, start.columnIndex + 1 + j, cellToValue(cell));
            if (cell.userEnteredFormat && cell.userEnteredFormat.textFormat && cell.userEnteredFormat.textFormat.bold) { t.bold = t.bold || {}; t.bold[start.rowIndex + 1 + i] = true; }
          }));
        } else if (rq.appendCells) {
          // Real semantics: after the last row that holds data, growing the grid when needed.
          const { sheetId, rows } = rq.appendCells;
          const t = byId(sheetId);
          let last = t.rows.length;
          while (last > 0 && t.rows[last - 1].every((c) => c === '' || c === undefined || c === null)) last--;
          t.rows.length = last;
          rows.forEach((row, i) => (row.values || []).forEach((cell, j) => writeAt(t, last + 1 + i, 1 + j, cellToValue(cell))));
          if (rows.length && t.rows.length < last + rows.length) t.rows.length = last + rows.length;
          t.gridRows = Math.max(t.gridRows, t.rows.length);
        } else if (rq.setDataValidation) {
          const { range, rule } = rq.setDataValidation;
          const t = byId(range.sheetId);
          if (!t) throw Object.assign(new Error('Sheets API POST failed: HTTP 400 no sheet ' + range.sheetId), { status: 400 });
          t.validations = t.validations || [];
          t.validations.push({ range, rule });
        } else throw new Error('fake-sheet: unsupported request ' + Object.keys(rq)[0]);
      }
      if (hooks.afterStructural) hooks.afterStructural();
      return { replies: requests.map(() => ({})) };
    },
    async meta(fields, ranges) {
      calls.push({ op: 'meta' });
      if (ranges && ranges.length) {
        // One data block per range, rowData carrying dataValidation where a stored rule covers the cell.
        return {
          sheets: ranges.map((rg) => {
            const p = parseRange(rg);
            const t = tab(p.tab);
            const rowData = [];
            for (let r = p.r1; r <= Math.min(p.r2, p.r1 + 49); r++) {
              const values = [];
              for (let c = p.c1; c <= p.c2; c++) {
                const hit = (t.validations || []).filter((v) => v.range.startRowIndex <= r - 1 && (v.range.endRowIndex === undefined || r - 1 < v.range.endRowIndex) && v.range.startColumnIndex <= c - 1 && c - 1 < v.range.endColumnIndex).pop();
                values.push(hit ? { dataValidation: hit.rule } : {});
              }
              rowData.push({ values });
            }
            return { properties: { title: p.tab, sheetId: t.sheetId }, data: [{ startRow: p.r1 - 1, startColumn: p.c1 - 1, rowData }] };
          }),
        };
      }
      return { sheets: Object.entries(tabs).map(([title, t]) => ({ properties: { title, sheetId: t.sheetId, gridProperties: { rowCount: t.gridRows === Infinity ? 1000 : t.gridRows, frozenRowCount: t.frozen, columnCount: 55 } } })) };
    },
  };

  return {
    client,
    calls,
    hooks,
    tabs,
    isBold: (name, row) => !!(tab(name).bold && tab(name).bold[row]),
    sheetId: (name) => tab(name).sheetId,
    // The data-validation rule covering 0-based column `col` on the first data row, or null.
    validation: (name, col) => {
      const h = (tab(name).validations || []).filter((v) => v.range.startRowIndex <= 1 && v.range.startColumnIndex <= col && col < v.range.endColumnIndex).pop();
      return h ? h.rule : null;
    },
    rows: (name) => tab(name).rows,
    // Simulate Coach editing by hand.
    insertTop: (name, row) => tab(name).rows.splice(1, 0, row),
    setCell: (name, r, c, v) => writeAt(tab(name), r, c, v),
  };
}

module.exports = { createFakeSheet };
