// Integration test against the TEST COPY only. Runs only with CRM_IT=1 and CRM_TEST_SHEET_ID set.
const { test } = require('node:test');
const assert = require('node:assert');
const paths = require('../../_shared/lib/paths');
const auth = require('../../03_sheet/sheets/auth');
const { createClient } = require('../../03_sheet/sheets/client');
const { resolveSheetId } = require('../../03_sheet/sheets/probe');
const T = require('../../03_sheet/sheets/tickets');
const S = require('../../03_sheet/sheets/schema');

const enabled = !!process.env.CRM_IT && !!process.env.CRM_TEST_SHEET_ID;

test('tickets write library against the test copy', { skip: !enabled }, async () => {
  const sheetId = resolveSheetId('test'); // never the live sheet
  const client = createClient({ sheetId, tokenProvider: (o) => auth.getToken({ keyPath: paths.SA_KEY, ...o }) });
  const handle = `zz_it_probe_${Date.now()}`;
  let inserted = false;
  try {
    let st = await T.loadTickets(client);
    const before = st.rows.length;
    await T.commit(client, T.planInsert(st, [{ handle, source: 'comment', stage: '0-New', next_action: 'probe' }]));
    inserted = true;

    st = await T.loadTickets(client);
    assert.strictEqual(st.rows.length, before + 1);
    assert.deepStrictEqual(st.index.get(handle), [2]);

    const r1 = await T.commit(client, T.planUpdate(st, handle, { next_action: '=SUM(A1) probe next' }, { expect: { next_action: 'probe' } }));
    st = await T.loadTickets(client);
    const r2 = await T.commit(client, [...T.planNote(st, handle, 'first note'), ...T.planNote(st, handle, '=SUM(A1)')]);
    const v = await T.verify(client, [...r1.written, ...r2.written]);
    assert.deepStrictEqual(v.mismatches, []);
    st = await T.loadTickets(client);
    const [rowNo] = st.index.get(handle);
    assert.strictEqual(st.rows[rowNo - 2][S.COL.notes - 1], '=SUM(A1) | first note');
    assert.strictEqual(st.rows[rowNo - 2][S.COL.next_action - 1], '=SUM(A1) probe next');

    // Date columns: USER_ENTERED write, then compare what the API returns formatted vs unformatted.
    st = await T.loadTickets(client);
    const dateFields = { next_action_due: '2026-12-01' };
    if (st.provisioned) dateFields.call_booked_at = new Date('2026-12-01T10:15:30Z');
    const r3 = await T.commit(client, T.planUpdate(st, handle, dateFields));
    const dv = await T.verify(client, r3.written);
    assert.deepStrictEqual(dv.mismatches, []);
    for (const w of r3.written) {
      const fmt = await client.batchGet([w.a1]);
      const unf = await client.batchGet([w.a1], { valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER' });
      console.log(`DATE ${w.column} sent=${JSON.stringify(w.value)} FORMATTED=${JSON.stringify(fmt.valueRanges[0].values)} UNFORMATTED=${JSON.stringify(unf.valueRanges[0].values)}`);
    }

    // Does the API enforce the sheet's dropdown validation? Write an invalid source through the raw client.
    let enforced;
    try {
      await client.batchUpdateValues([{ range: `Tickets!${T.colLetter(S.COL.source)}${rowNo}`, values: [['content']] }], 'RAW');
      enforced = false;
    } catch (e) {
      enforced = true;
      console.log('API rejection message: ' + e.message);
    }
    console.log(`VALIDATION_ENFORCED_BY_API=${enforced}`);
  } finally {
    if (inserted) {
      const st = await T.loadTickets(client);
      const rows = st.index.get(handle) || [];
      for (const rowNo of rows.sort((a, b) => b - a)) {
        const h = await client.get(`Tickets!A${rowNo}`);
        if (h.values && h.values[0][0] === handle) {
          await client.batchUpdate([{ deleteDimension: { range: { sheetId: st.sheetId, dimension: 'ROWS', startIndex: rowNo - 1, endIndex: rowNo } } }]);
        }
      }
      const after = await T.loadTickets(client);
      assert.ok(!after.index.has(handle), 'probe row was not cleaned up');
    }
  }
});

// I2 + I1 on the real API: insert and update type one JSON value identically; a rename rewrites column A only.
test('typed values (bool / number / date) land identically on insert and update; rename keeps the row', { skip: !enabled }, async () => {
  const sheetId = resolveSheetId('test'); // never the live sheet
  const client = createClient({ sheetId, tokenProvider: (o) => auth.getToken({ keyPath: paths.SA_KEY, ...o }) });
  const stamp = Date.now();
  const ins = `zz_it_typed_ins_${stamp}`;
  const upd = `zz_it_typed_upd_${stamp}`;
  const ren = `zz_it_typed_ren_${stamp}`;
  const fields = { dnc: true, zoom_link_sent: false, warmth_1_5: 4, next_action_due: '2026-12-01 09:00' };
  const UNF = { valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER' };
  try {
    let st = await T.loadTickets(client);
    await T.commit(client, T.planInsert(st, [{ handle: ins, stage: '0-New', ...fields }, { handle: upd, stage: '0-New' }]));
    st = await T.loadTickets(client);
    const r = await T.commit(client, T.planUpdate(st, upd, fields));
    assert.deepStrictEqual((await T.verify(client, r.written, { index: r.index })).mismatches, []);
    st = await T.loadTickets(client);
    const cells = (h) => Object.keys(fields).map((f) => `Tickets!${T.colLetter(S.COL[f])}${st.index.get(h)[0]}`);
    const a = (await client.batchGet(cells(ins), UNF)).valueRanges.map((v) => (v.values ? v.values[0][0] : ''));
    const b = (await client.batchGet(cells(upd), UNF)).valueRanges.map((v) => (v.values ? v.values[0][0] : ''));
    console.log(`TYPED insert=${JSON.stringify(a)} update=${JSON.stringify(b)}`);
    assert.strictEqual(a[0], true, 'dnc:true on insert is a real boolean');
    assert.deepStrictEqual(a.map((x) => typeof x), b.map((x) => typeof x));
    assert.deepStrictEqual(a, b);
    assert.strictEqual(a[3], T.serial('2026-12-01 09:00:00'));

    const rr = await T.commit(client, T.planRename(st, upd, ren, { expect: { stage: '0-New' } }));
    assert.deepStrictEqual((await T.verify(client, rr.written)).mismatches, []);
    st = await T.loadTickets(client);
    assert.ok(st.index.has(ren) && !st.index.has(upd));
    assert.strictEqual(st.rows[st.index.get(ren)[0] - 2][S.COL.warmth_1_5 - 1], '4', 'the rest of the row is kept');
  } finally {
    const st = await T.loadTickets(client);
    // Bottom-up across all probe handles, so each delete leaves the remaining row numbers valid.
    const doomed = [ins, upd, ren].flatMap((h) => (st.index.get(h) || []).map((rowNo) => ({ h, rowNo }))).sort((x, y) => y.rowNo - x.rowNo);
    for (const { h, rowNo } of doomed) {
      const got = await client.get(`Tickets!A${rowNo}`);
      if (got.values && got.values[0][0] === h) {
        await client.batchUpdate([{ deleteDimension: { range: { sheetId: st.sheetId, dimension: 'ROWS', startIndex: rowNo - 1, endIndex: rowNo } } }]);
      }
    }
    const after = await T.loadTickets(client);
    for (const h of [ins, upd, ren]) assert.ok(!after.index.has(h), `probe row ${h} was not cleaned up`);
  }
});
