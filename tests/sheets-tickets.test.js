const { test } = require('node:test');
const assert = require('node:assert');
const T = require('../03_sheet/sheets/tickets');
const S = require('../03_sheet/sheets/schema');
const { createFakeSheet } = require('./helpers/fake-sheet');

const FULL = S.TICKET_COLUMNS.slice();
const PRE = S.TICKET_COLUMNS.slice(0, 39);

function row(fields) {
  const r = new Array(45).fill('');
  for (const [k, v] of Object.entries(fields)) r[S.COL[k] - 1] = v;
  return r;
}
function mk(rows, header = FULL, opts) {
  return createFakeSheet({ Tickets: [header, ...rows] }, opts);
}
const cell = (fake, r, field) => fake.rows('Tickets')[r - 1][S.COL[field] - 1];

test('update by handle: @Clara matches lead_example16-style row by normalised handle', async () => {
  const f = mk([row({ handle: 'other', stage: '0-New' }), row({ handle: 'Clara_E94', stage: '3-Replied', next_action: 'old' })]);
  const st = await T.loadTickets(f.client);
  const plan = T.planUpdate(st, '@Clara_E94 ', { next_action: 'send link' });
  assert.strictEqual(plan[0].a1, 'Tickets!AA3');
  const { written } = await T.commit(f.client, plan);
  assert.strictEqual(written.length, 1);
  assert.strictEqual(cell(f, 3, 'next_action'), 'send link');
  assert.strictEqual(cell(f, 2, 'next_action'), '');
});

test('unknown handle throws UnknownHandle', async () => {
  const f = mk([row({ handle: 'a' })]);
  const st = await T.loadTickets(f.client);
  assert.throws(() => T.planUpdate(st, 'nobody', { next_action: 'x' }), T.UnknownHandle);
});

test('duplicate handle throws DuplicateHandle naming both rows', async () => {
  const f = mk([row({ handle: 'x' }), row({ handle: 'a' }), row({ handle: 'X' })]);
  const st = await T.loadTickets(f.client);
  assert.throws(() => T.planUpdate(st, 'x', { next_action: 'y' }), (e) => e instanceof T.DuplicateHandle && /2/.test(e.message) && /4/.test(e.message) && e.rows.join() === '2,4');
  assert.throws(() => T.planNote(st, 'x', 'n'), T.DuplicateHandle);
});

test('read-only column refused', async () => {
  const st = await T.loadTickets(mk([row({ handle: 'a' })]).client);
  assert.throws(() => T.planUpdate(st, 'a', { why_now: 'x' }), T.ReadOnlyColumn);
  assert.throws(() => T.planUpdate(st, 'a', { lead_state: 'x' }), T.ReadOnlyColumn);
});

test('notes and handle cannot be set through planUpdate', async () => {
  const st = await T.loadTickets(mk([row({ handle: 'a' })]).client);
  assert.throws(() => T.planUpdate(st, 'a', { notes: 'x' }), T.ReadOnlyColumn);
  assert.throws(() => T.planUpdate(st, 'a', { handle: 'b' }), T.ReadOnlyColumn);
});

test('unknown column refused', async () => {
  const st = await T.loadTickets(mk([row({ handle: 'a' })]).client);
  assert.throws(() => T.planUpdate(st, 'a', { nope: 'x' }), T.UnknownColumn);
});

test('guarded she_follows_now needs allowExclusionSwitch', async () => {
  const st = await T.loadTickets(mk([row({ handle: 'a' })]).client);
  assert.throws(() => T.planUpdate(st, 'a', { she_follows_now: true }), T.GuardedColumn);
  const plan = T.planUpdate(st, 'a', { she_follows_now: true }, { allowExclusionSwitch: true });
  assert.strictEqual(plan[0].column, 'she_follows_now');
});

test('invalid value lists allowed values; stage checked against ALLOWED.stage', async () => {
  const st = await T.loadTickets(mk([row({ handle: 'a' })]).client);
  assert.throws(() => T.planUpdate(st, 'a', { source: 'content' }), (e) => e instanceof T.InvalidValue && /story_like/.test(e.message) && /manual/.test(e.message));
  assert.throws(() => T.planUpdate(st, 'a', { stage: '3-replied' }), T.InvalidValue);
  assert.doesNotThrow(() => T.planUpdate(st, 'a', { stage: '10-Lost' }));
});

test('conflict: expect mismatch throws with both values and writes nothing', async () => {
  const f = mk([row({ handle: 'a', stage: '4-Prequalifying' })]);
  const st = await T.loadTickets(f.client);
  assert.throws(() => T.planUpdate(st, 'a', { stage: '5-Call Agreed' }, { expect: { stage: '3-Replied' } }),
    (e) => e instanceof T.Conflict && e.expected === '3-Replied' && e.actual === '4-Prequalifying');
  // Conflict that appears after the plan was made (Coach edits in between) is caught at commit.
  const plan = T.planUpdate(st, 'a', { stage: '5-Call Agreed' }, { expect: { stage: '4-Prequalifying' } });
  f.setCell('Tickets', 2, S.COL.stage, '4s-Stalled');
  await assert.rejects(T.commit(f.client, plan), (e) => e instanceof T.Conflict && e.actual === '4s-Stalled');
  assert.strictEqual(cell(f, 2, 'stage'), '4s-Stalled');
  assert.ok(!f.calls.some((c) => c.op === 'batchUpdateValues'));
});

test('row shifted: a row inserted at the top after load still writes to the right handle', async () => {
  const f = mk([row({ handle: 'a' }), row({ handle: 'target', next_action: 'old' })]);
  const st = await T.loadTickets(f.client);
  const plan = T.planUpdate(st, 'target', { next_action: 'new' }, { expect: { next_action: 'old' } });
  assert.strictEqual(plan[0].a1, 'Tickets!AA3');
  f.insertTop('Tickets', row({ handle: 'coach_added' }));
  const { written } = await T.commit(f.client, plan);
  assert.strictEqual(written[0].a1, 'Tickets!AA4');
  assert.strictEqual(cell(f, 4, 'next_action'), 'new');
  assert.strictEqual(cell(f, 3, 'next_action'), '');
  assert.strictEqual(cell(f, 2, 'next_action'), '');
});

test('row deleted between load and commit: UnknownHandle, nothing written', async () => {
  const f = mk([row({ handle: 'a' })]);
  const st = await T.loadTickets(f.client);
  const plan = T.planUpdate(st, 'a', { next_action: 'x' });
  f.rows('Tickets').splice(1, 1);
  await assert.rejects(T.commit(f.client, plan), T.UnknownHandle);
});

test('note prepend: old + new = "new | old"; empty cell = "new"', async () => {
  const f = mk([row({ handle: 'a', notes: 'old' }), row({ handle: 'b' })]);
  const st = await T.loadTickets(f.client);
  await T.commit(f.client, [...T.planNote(st, 'a', 'new'), ...T.planNote(st, 'b', 'first')]);
  assert.strictEqual(cell(f, 2, 'notes'), 'new | old');
  assert.strictEqual(cell(f, 3, 'notes'), 'first');
});

test('note prepend uses the live value at commit, and two notes for one handle chain', async () => {
  const f = mk([row({ handle: 'a', notes: 'old' })]);
  const st = await T.loadTickets(f.client);
  const plan = [...T.planNote(st, 'a', 'n1'), ...T.planNote(st, 'a', 'n2')];
  f.setCell('Tickets', 2, S.COL.notes, 'edited by hand');
  await T.commit(f.client, plan);
  assert.strictEqual(cell(f, 2, 'notes'), 'n2 | n1 | edited by hand');
});

test('two notes in one plan send one write per cell and verify cleanly', async () => {
  const f = mk([row({ handle: 'a', notes: 'old' })]);
  const st = await T.loadTickets(f.client);
  const { written } = await T.commit(f.client, [...T.planNote(st, 'a', 'n1'), ...T.planNote(st, 'a', 'n2')]);
  assert.strictEqual(written.length, 1);
  assert.strictEqual(cell(f, 2, 'notes'), 'n2 | n1 | old');
  assert.strictEqual((await T.verify(f.client, written)).ok, true);
});

test('RAW text lands verbatim and is sent RAW', async () => {
  const notes = ['=SUM(A1)', '+353 87 123 4567', '-2kg', 'she said "yes" \u{1F525}'];
  for (const n of notes) {
    const f = mk([row({ handle: 'a' })]);
    const st = await T.loadTickets(f.client);
    const plan = T.planNote(st, 'a', n);
    assert.strictEqual(plan[0].input, 'RAW');
    await T.commit(f.client, plan);
    const w = f.calls.find((c) => c.op === 'batchUpdateValues');
    assert.strictEqual(w.valueInputOption, 'RAW');
    assert.strictEqual(cell(f, 2, 'notes'), n);
    const st2 = await T.loadTickets(f.client);
    assert.strictEqual(st2.rows[0][S.COL.notes - 1], n);
  }
});

test('free-text field next_action starting with = is RAW too', async () => {
  const f = mk([row({ handle: 'a' })]);
  const st = await T.loadTickets(f.client);
  const plan = T.planUpdate(st, 'a', { next_action: '=HYPERLINK("x")' });
  assert.strictEqual(plan[0].input, 'RAW');
});

test('dates: Date becomes a Dublin stamp, USER_ENTERED', async () => {
  const f = mk([row({ handle: 'a' })]);
  const st = await T.loadTickets(f.client);
  // 2026-07-01T23:30Z is 00:30 on 2026-07-02 in Dublin (IST).
  const plan = T.planUpdate(st, 'a', { call_booked_at: new Date('2026-07-01T23:30:00Z') });
  assert.strictEqual(plan[0].value, '2026-07-02 00:30:00');
  assert.strictEqual(plan[0].input, 'USER_ENTERED');
  await T.commit(f.client, plan);
  assert.strictEqual(f.calls.find((c) => c.op === 'batchUpdateValues').valueInputOption, 'USER_ENTERED');
});

test('commit sends one values:batchUpdate per input mode', async () => {
  const f = mk([row({ handle: 'a' })]);
  const st = await T.loadTickets(f.client);
  const plan = T.planUpdate(st, 'a', { next_action: 'x', stage: '3-Replied', next_action_due: '2026-12-01', call_booked_at: new Date('2026-12-01T10:00:00Z') });
  await T.commit(f.client, plan);
  const writes = f.calls.filter((c) => c.op === 'batchUpdateValues');
  assert.deepStrictEqual(writes.map((w) => w.valueInputOption).sort(), ['RAW', 'USER_ENTERED']);
  assert.strictEqual(writes.find((w) => w.valueInputOption === 'RAW').data.length, 2);
  assert.strictEqual(writes.find((w) => w.valueInputOption === 'USER_ENTERED').data.length, 2);
});

test('partial failure reports what landed (e.written)', async () => {
  const f = mk([row({ handle: 'a' })], FULL, { failValuesWriteOn: 'USER_ENTERED' });
  const st = await T.loadTickets(f.client);
  const plan = T.planUpdate(st, 'a', { next_action: 'x', next_action_due: '2026-12-01' });
  await assert.rejects(T.commit(f.client, plan), (e) => Array.isArray(e.written) && e.written.length === 1 && e.written[0].column === 'next_action');
});

test('insert at top: one batchUpdate, row 2 moves to 2+n', async () => {
  const f = mk([row({ handle: 'keep1', notes: 'k1' }), row({ handle: 'keep2' })]);
  const st = await T.loadTickets(f.client);
  const reqs = T.planInsert(st, [
    { handle: '@New_One', source: 'comment', stage: '0-New', notes: '=SUM(A1)', next_action_due: '2026-12-01' },
    { handle: 'new_two', stage: '0-New' },
  ]);
  assert.strictEqual(reqs[0].insertDimension.range.startIndex, 1);
  assert.strictEqual(reqs[0].insertDimension.range.endIndex, 3);
  assert.strictEqual(reqs[1].updateCells.start.rowIndex, 1);
  await T.commit(f.client, reqs);
  assert.strictEqual(f.calls.filter((c) => c.op === 'batchUpdate').length, 1);
  assert.strictEqual(cell(f, 2, 'handle'), 'new_one');
  assert.strictEqual(cell(f, 3, 'handle'), 'new_two');
  assert.strictEqual(cell(f, 4, 'handle'), 'keep1');
  assert.strictEqual(cell(f, 4, 'notes'), 'k1');
  assert.strictEqual(cell(f, 2, 'notes'), '=SUM(A1)');
  assert.strictEqual(cell(f, 2, 'source'), 'comment');
  assert.strictEqual(typeof cell(f, 2, 'next_action_due'), 'number'); // serial date
});

test('insert duplicate refused (existing and within batch)', async () => {
  const st = await T.loadTickets(mk([row({ handle: 'Exists' })]).client);
  assert.throws(() => T.planInsert(st, [{ handle: '@exists' }]), T.DuplicateHandle);
  assert.throws(() => T.planInsert(st, [{ handle: 'n' }, { handle: 'N' }]), T.DuplicateHandle);
});

test('insert validates fields like update', async () => {
  const st = await T.loadTickets(mk([row({ handle: 'a' })]).client);
  assert.throws(() => T.planInsert(st, [{ handle: 'n', source: 'content' }]), T.InvalidValue);
  assert.throws(() => T.planInsert(st, [{ handle: 'n', why_now: 'x' }]), T.ReadOnlyColumn);
});

test('insert + update in one plan: inserts first, then values resolve to shifted rows', async () => {
  const f = mk([row({ handle: 'a', next_action: 'old' })]);
  const st = await T.loadTickets(f.client);
  const plan = [...T.planInsert(st, [{ handle: 'fresh' }]), ...T.planUpdate(st, 'a', { next_action: 'new' })];
  await T.commit(f.client, plan);
  assert.strictEqual(cell(f, 3, 'handle'), 'a');
  assert.strictEqual(cell(f, 3, 'next_action'), 'new');
  assert.strictEqual(cell(f, 2, 'handle'), 'fresh');
});

test('verify detects a mismatch when a cell changes after commit', async () => {
  const f = mk([row({ handle: 'a' })]);
  const st = await T.loadTickets(f.client);
  const { written } = await T.commit(f.client, T.planUpdate(st, 'a', { next_action: 'x', stage: '3-Replied' }));
  assert.deepStrictEqual(await T.verify(f.client, written), { ok: true, mismatches: [] });
  f.setCell('Tickets', 2, S.COL.next_action, 'tampered');
  const v = await T.verify(f.client, written);
  assert.strictEqual(v.ok, false);
  assert.strictEqual(v.mismatches.length, 1);
  assert.strictEqual(v.mismatches[0].column, 'next_action');
  assert.strictEqual(v.mismatches[0].actual, 'tampered');
});

test('verify follows the handle after a row shift', async () => {
  const f = mk([row({ handle: 'a' })]);
  const st = await T.loadTickets(f.client);
  const { written } = await T.commit(f.client, T.planUpdate(st, 'a', { next_action: 'x' }));
  f.insertTop('Tickets', row({ handle: 'zzz' }));
  assert.strictEqual((await T.verify(f.client, written)).ok, true);
});

// ---- header handling (R10) ----
test('loadTickets accepts the full 45-column header', async () => {
  const st = await T.loadTickets(mk([row({ handle: 'a' })]).client);
  assert.strictEqual(st.provisioned, true);
  assert.strictEqual(st.index.get('a')[0], 2);
});

test('loadTickets accepts pre-provision: 39 names with AN1 blank or content_engaged', async () => {
  for (const hdr of [PRE, [...PRE, ''], [...PRE, 'content_engaged']]) {
    const st = await T.loadTickets(mk([row({ handle: 'a' })], hdr).client);
    assert.strictEqual(st.provisioned, false);
  }
});

test('HeaderMismatch for anything else', async () => {
  const bad = [
    [...PRE.slice(0, 38), 'oops'],                       // wrong name
    PRE.slice(0, 38),                                    // too short
    [...PRE, 'something_else'],                          // AN1 wrong
    [...PRE, '', 'gender'],                              // cols after a blank AN1
    [...PRE, 'content_engaged', 'gender'],               // partial provisioning
    [...FULL.slice(0, 39), '', ...FULL.slice(40)],       // full width but AN1 blank
    [...FULL.slice(0, 44), 'wrong'],
  ];
  for (const hdr of bad) {
    await assert.rejects(T.loadTickets(mk([row({ handle: 'a' })], hdr).client), T.HeaderMismatch, JSON.stringify(hdr.slice(36)));
  }
});

test('pre-provision: writes to columns 41-45 are refused with a clear error; col 40 is allowed', async () => {
  const st = await T.loadTickets(mk([row({ handle: 'a' })], PRE).client);
  for (const f of ['gender', 'thread_url', 'last_sender', 'call_booked_at', 'link_verified_at']) {
    assert.throws(() => T.planUpdate(st, 'a', { [f]: f === 'call_booked_at' ? new Date() : 'x' }), (e) => e instanceof T.NotProvisioned && /no header/.test(e.message));
  }
  assert.throws(() => T.planInsert(st, [{ handle: 'n', gender: 'F' }]), T.NotProvisioned);
  assert.doesNotThrow(() => T.planUpdate(st, 'a', { content_engaged: 'post x' }));
});

test('column letters come from the index (AO = 41)', () => {
  assert.strictEqual(T.colLetter(41), 'AO');
  assert.strictEqual(T.colLetter(45), 'AS');
  assert.strictEqual(T.colLetter(1), 'A');
  assert.strictEqual(T.colLetter(27), 'AA');
});

test('loadTickets reads once (no per-row fetches)', async () => {
  const f = mk(Array.from({ length: 50 }, (_, i) => row({ handle: 'h' + i })));
  await T.loadTickets(f.client);
  assert.strictEqual(f.calls.filter((c) => c.op === 'get').length, 1);
});

// ---- fix round 1: live duplicate check, applied-insert reporting, date-aware verify ----
test('insert: a handle added by hand between plan and commit is refused, nothing inserted', async () => {
  const f = mk([row({ handle: 'a' })]);
  const st = await T.loadTickets(f.client);
  const plan = T.planInsert(st, [{ handle: 'Racer' }]);
  f.insertTop('Tickets', row({ handle: 'racer' }));
  await assert.rejects(T.commit(f.client, plan), (e) => e instanceof T.DuplicateHandle && e.rows.join() === '2' && !e.structuralApplied);
  assert.ok(!f.calls.some((c) => c.op === 'batchUpdate'));
  assert.strictEqual(f.rows('Tickets').length, 3);
});

test('two planInsert outputs with the same handle in one plan are refused', async () => {
  const f = mk([row({ handle: 'a' })]);
  const st = await T.loadTickets(f.client);
  const plan = [...T.planInsert(st, [{ handle: 'dup' }]), ...T.planInsert(st, [{ handle: 'DUP' }])];
  await assert.rejects(T.commit(f.client, plan), T.DuplicateHandle);
  assert.ok(!f.calls.some((c) => c.op === 'batchUpdate'));
});

test('failure after the insert landed carries structuralApplied and inserted', async () => {
  const f = mk([row({ handle: 'a', stage: '3-Replied' })]);
  const st = await T.loadTickets(f.client);
  const plan = [...T.planInsert(st, [{ handle: 'fresh' }]), ...T.planUpdate(st, 'a', { stage: '4-Prequalifying' }, { expect: { stage: '3-Replied' } })];
  f.hooks.afterStructural = () => f.setCell('Tickets', 3, S.COL.stage, '9-Nurture'); // Coach edits after the insert
  await assert.rejects(T.commit(f.client, plan), (e) => e instanceof T.Conflict && e.structuralApplied === true && e.inserted.join() === 'fresh');
  assert.strictEqual(cell(f, 2, 'handle'), 'fresh');
  assert.strictEqual(f.rows('Tickets').length, 3);
});

test('values-write failure after an insert also carries inserted + written', async () => {
  const f = mk([row({ handle: 'a' })], FULL, { failValuesWriteOn: 'RAW' });
  const st = await T.loadTickets(f.client);
  const plan = [...T.planInsert(st, [{ handle: 'fresh' }]), ...T.planUpdate(st, 'a', { next_action: 'x' })];
  await assert.rejects(T.commit(f.client, plan), (e) => e.structuralApplied === true && e.inserted.join() === 'fresh' && Array.isArray(e.written));
});

test('a failing structural call is flagged structuralUnknown', async () => {
  const f = mk([row({ handle: 'a' })]);
  const st = await T.loadTickets(f.client);
  const plan = T.planInsert(st, [{ handle: 'fresh' }]);
  const orig = f.client.batchUpdate;
  f.client.batchUpdate = async () => { throw new Error('HTTP 500'); };
  await assert.rejects(T.commit(f.client, plan), (e) => e.structuralUnknown === true && !e.structuralApplied);
  f.client.batchUpdate = orig;
});

test('verify compares date cells by serial, not by the formatted display', async () => {
  const f = mk([row({ handle: 'a' })], FULL, { parseDates: true });
  const st = await T.loadTickets(f.client);
  const { written } = await T.commit(f.client, T.planUpdate(st, 'a', { call_booked_at: new Date('2026-12-01T10:15:30Z'), next_action_due: '2026-12-05' }));
  // Formatted read-back is "01/12/2026"; the old comparison would have flagged both.
  assert.strictEqual(f.rows('Tickets')[1][S.COL.next_action_due - 1].f, '05/12/2026');
  assert.deepStrictEqual(await T.verify(f.client, written), { ok: true, mismatches: [] });
  assert.ok(f.calls.some((c) => c.op === 'batchGet' && c.ro && c.ro.valueRenderOption === 'UNFORMATTED_VALUE'));
  // Off by 5 seconds is a real mismatch; off by under 1 second is fine.
  const cur = f.rows('Tickets')[1][S.COL.call_booked_at - 1];
  cur.u += 5 / 86400;
  assert.strictEqual((await T.verify(f.client, written)).ok, false);
  cur.u -= 4.5 / 86400;
  assert.strictEqual((await T.verify(f.client, written)).ok, true);
});

test('expect on a date column compares serials, so a formatted cell is not a false Conflict', async () => {
  const f = mk([row({ handle: 'a' })], FULL, { parseDates: true });
  let st = await T.loadTickets(f.client);
  await T.commit(f.client, T.planUpdate(st, 'a', { call_booked_at: new Date('2026-12-01T10:15:30Z') }));
  st = await T.loadTickets(f.client); // state now holds the formatted string "01/12/2026"
  const plan = T.planUpdate(st, 'a', { call_booked_at: new Date('2026-12-02T09:00:00Z') }, { expect: { call_booked_at: new Date('2026-12-01T10:15:30Z') } });
  await T.commit(f.client, plan);
  const bad = T.planUpdate(st, 'a', { call_booked_at: new Date('2026-12-03T09:00:00Z') }, { expect: { call_booked_at: new Date('2026-12-01T10:15:30Z') } });
  await assert.rejects(T.commit(f.client, bad), T.Conflict);
});
