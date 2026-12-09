'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { todayLists, firstName } = require('../04_whatsapp/whatsapp/today-lists');
const { buildBrief } = require('../04_whatsapp/whatsapp/brief-build');
// The Phase 5 builder as it was before the list rules moved out (frozen copy): output must not change.
const { buildBrief: buildBriefV5 } = require('./fixtures/brief-build-v5');

const NOW = new Date(Date.parse('2026-12-02T12:00:00Z'));
const D = 86400000;
const none = () => ({ excluded: false });

// 11 needs, 4 follow-ups (due and silent), excluded, unclear, a too-old thread, calls and a Zoom link owed.
function fixture() {
  const tickets = [];
  const lastMsgs = {};
  for (let i = 1; i <= 11; i++) { tickets.push({ handle: `need_${i}` }); lastMsgs[`need_${i}`] = { sender: 'lead', ts: NOW - i * D, display_name: `Lead${i} X` }; }
  tickets.push({ handle: 'fu_due', next_action_due: '2026-12-01' }); lastMsgs.fu_due = { sender: 'Coach', ts: NOW - 1 * D, display_name: 'Due' };
  tickets.push({ handle: 'fu_silent' }); lastMsgs.fu_silent = { sender: 'Coach', ts: NOW - 4 * D, display_name: 'Quiet' };
  tickets.push({ handle: 'fu_recent' }); lastMsgs.fu_recent = { sender: 'Coach', ts: NOW - 1 * D, display_name: 'Recent' };
  tickets.push({ handle: 'fu_today', next_action_due: '2026-12-02' }); lastMsgs.fu_today = { sender: 'Coach', ts: NOW - 1000, display_name: '🌸' };
  tickets.push({ handle: 'old_need' }); lastMsgs.old_need = { sender: 'lead', ts: NOW - 40 * D, display_name: 'Old' };
  tickets.push({ handle: 'excl' }); lastMsgs.excl = { sender: 'lead', ts: NOW - 2 * D, display_name: 'Ex' };
  tickets.push({ handle: 'unc', gender: 'unclear' }); lastMsgs.unc = { sender: 'lead', ts: NOW - 2 * D, display_name: 'Un' };
  tickets.push({ handle: 'call_today', call_datetime: '2026-12-02 15:30' });
  tickets.push({ handle: 'call_tmrw', call_datetime: '2026-12-03' });
  tickets.push({ handle: 'zoom_owed', stage: '5-Call Agreed', call_agreed_at: '2026-11-30' });
  const isExcluded = (h) => ({ excluded: h === 'excl' });
  return { tickets, lastMsgs, isExcluded, now: NOW };
}

// Since 2026-12-04 the sections run newest first (Edgar), so the frozen Phase 5 output now differs only in order:
// with no section over the brief's 10-line cap, the same lines appear. Since 2026-12-09 the day counts read "N days
// ago" (reworded here); the fixture has no message text, so no italic lines.
const reword = (s) => s.replace(/- waiting since today/g, '- today').replace(/- waiting (\d+ days?)/g, '- $1 ago')
  .replace(/- since your last message today/g, '- today').replace(/- (\d+ days?) since your last message/g, '- $1 ago')
  .replace('Good morning Coach!', 'Good morning Coach!');
test('buildBrief has the same lines as the Phase 5 builder, only reordered (with and without the stale line)', () => {
  const f = fixture();
  f.tickets = f.tickets.filter((t) => t.handle !== 'need_11');
  const sorted = (x) => x.split(String.fromCharCode(10)).sort();
  for (const staleSince of [null, '2026-12-01 23:00']) {
    const now = buildBrief({ ...f, staleSince });
    const v5 = reword(buildBriefV5({ ...f, staleSince }));
    assert.notStrictEqual(now, v5);
    assert.deepStrictEqual(sorted(now), sorted(v5));
  }
  const empty = { tickets: [], lastMsgs: {}, isExcluded: none, now: NOW };
  assert.strictEqual(buildBrief(empty), reword(buildBriefV5(empty)));
});

test('todayLists returns every item (unbounded) where the brief shows 10 + "+1 more"', () => {
  const f = fixture();
  const l = todayLists(f);
  assert.strictEqual(l.needs.length, 11);
  assert.match(buildBrief(f), /\.\.\. \+1 more/);
  assert.deepStrictEqual(l.needs.map((n) => n.handle).slice(0, 2), ['need_1', 'need_2']); // newest first (Edgar 2026-12-04)
  assert.deepStrictEqual({ handle: l.needs[0].handle, first: l.needs[0].first, days: l.needs[0].days }, { handle: 'need_1', first: 'Lead', days: 1 });
  assert.strictEqual(l.needs[10].handle, 'need_11');
});

test('todayLists follow-ups: due date or 3-day silence; today counts as 0 days; emoji-only name has no first name', () => {
  const l = todayLists(fixture());
  assert.deepStrictEqual(l.followUps.map((x) => x.handle), ['fu_today', 'fu_due', 'fu_silent']); // newest first
  const t = l.followUps.find((x) => x.handle === 'fu_today');
  assert.strictEqual(t.days, 0);
  assert.strictEqual(t.first, '');
  assert.strictEqual(firstName('🌸 Anna'), '');
  assert.strictEqual(firstName('Anna-Marie O\'Neill'), 'AnnaMarie');
});

test('todayLists never returns excluded, unclear or >30-day threads', () => {
  const l = todayLists(fixture());
  const all = [...l.needs, ...l.followUps, ...l.calls].map((x) => x.handle);
  for (const h of ['excl', 'unc', 'old_need']) assert.ok(!all.includes(h), h);
});

test('todayLists calls: today by time, tomorrow without a time, then Zoom link owed', () => {
  const l = todayLists(fixture());
  assert.deepStrictEqual(l.calls.map((c) => [c.handle, c.when, c.time]), [
    ['call_today', 'today', '15:30'], ['call_tmrw', 'tomorrow', ''], ['zoom_owed', 'zoom', ''],
  ]);
  assert.ok(l.calls.every((c) => !('key' in c)));
});

test('Zoom link owed: not once the lead has an outcome or her stage moved on (stalled, call done, client, nurture, lost)', () => {
  const f = fixture();
  f.tickets.push({ handle: 'z_notnow', stage: '9-Nurture', call_agreed_at: '2026-11-20', outcome: 'not-now' });
  f.tickets.push({ handle: 'z_stalled', stage: '4s-Stalled', call_agreed_at: '2026-11-20' });
  f.tickets.push({ handle: 'z_done', stage: '7-Call Done', call_agreed_at: '2026-10-10' });
  f.tickets.push({ handle: 'z_agreed_out', stage: '5-Call Agreed', outcome: 'declined' });
  f.tickets.push({ handle: 'z_prequal', stage: '4-Prequalifying', call_agreed_at: '2026-11-29' }); // stage lags: still owed
  const zoom = todayLists(f).calls.filter((c) => c.when === 'zoom').map((c) => c.handle);
  assert.deepStrictEqual(zoom, ['z_prequal', 'zoom_owed']);
});

test('fail-closed: an isExcluded that excludes everything leaves every list empty', () => {
  const l = todayLists({ ...fixture(), isExcluded: () => ({ excluded: true, reason: 'unreadable' }) });
  assert.deepStrictEqual([l.needs.length, l.followUps.length, l.calls.length], [0, 0, 0]);
});

// ---- Phase 6b step 1: Done / No (Actions tab) and "What happened?" -------------------------------------------
const { latestActions, hiddenByAction } = require('../04_whatsapp/whatsapp/today-lists');
const ACT_HEADER = ['ts', 'handle', 'action', 'reason', 'note', 'by'];

test('latestActions keeps the newest row per handle, normalises handles and stamps, ignores bad rows', () => {
  const m = latestActions({ header: ACT_HEADER, rows: [
    ['2026-12-01 10:00:00', '@Need_1', 'done', '', '', 'Coach'],
    ['2026-12-01 09:00', 'need_1', 'no', 'Other', 'x', 'Coach'],
    ['', 'need_2', 'done', '', '', 'Coach'],
    ['2026-12-01 09:00', '', 'done', '', '', 'Coach'],
    [46356.5, 'need_3', 'NO', 'Not worth it', '', 'Coach'], // a serial cell (2026-11-30 12:00 Dublin)
  ] });
  assert.deepStrictEqual(m.get('need_1'), { stamp: '2026-12-01 10:00:00', action: 'done', reason: '' });
  assert.strictEqual(m.has('need_2'), false);
  assert.deepStrictEqual(m.get('need_3'), { stamp: '2026-11-30 12:00:00', action: 'no', reason: 'Not worth it' });
  assert.strictEqual(latestActions([ACT_HEADER, ['2026-12-01', 'a', 'done']]).get('a').stamp, '2026-12-01 00:00:00');
  assert.strictEqual(latestActions(undefined).size, 0);
});

test('Done / No hide a lead from Needs and Follow-ups until a newer message or a later due date comes', () => {
  const f = fixture();
  // need_2's newest message is 2 days old; need_3's is 3 days old; fu_silent's is 4 days old.
  const actions = latestActions([ACT_HEADER,
    ['2026-12-02 11:00:00', 'need_2', 'done', '', '', 'S'],
    ['2026-12-02 11:00:00', 'fu_silent', 'no', 'Already handled', '', 'S'],
    ['2026-11-01 11:00:00', 'need_3', 'done', '', '', 'S'], // older than her newest message: no effect
    ['2026-12-02 11:00:00', 'need_4', 'outcome', 'signed', '', 'S'], // not a hiding action
  ]);
  const l = todayLists({ ...f, actions });
  const needs = l.needs.map((x) => x.handle);
  assert.ok(!needs.includes('need_2'));
  assert.ok(needs.includes('need_3'));
  assert.ok(needs.includes('need_4'));
  assert.ok(!l.followUps.map((x) => x.handle).includes('fu_silent'));
  assert.strictEqual(l.needs.length, 10);
  // Without actions nothing changes (the brief's own output stays byte-identical, test above).
  assert.strictEqual(todayLists(f).needs.length, 11);
});

test('hiddenByAction: a message newer than the tap, or a later due date that has come, brings the lead back', () => {
  const a = { stamp: '2026-12-01 10:00:00', action: 'done' };
  const at = (s) => Date.parse(s + 'Z'); // December: Dublin = UTC
  assert.strictEqual(hiddenByAction(a, at('2026-12-01T09:00:00'), '', '2026-12-02'), true);
  assert.strictEqual(hiddenByAction(a, at('2026-12-01T10:00:01'), '', '2026-12-02'), false);
  assert.strictEqual(hiddenByAction(a, at('2026-12-01T09:00:00'), '2026-12-02', '2026-12-02'), false);
  assert.strictEqual(hiddenByAction(a, at('2026-12-01T09:00:00'), '2026-12-05', '2026-12-02'), true); // not come yet
  assert.strictEqual(hiddenByAction(a, at('2026-12-01T09:00:00'), '2026-12-01', '2026-12-02'), true); // not later than the tap
  assert.strictEqual(hiddenByAction({ ...a, action: 'outcome' }, at('2026-12-01T09:00:00'), '', '2026-12-02'), false);
  assert.strictEqual(hiddenByAction(undefined, 0, '', '2026-12-02'), false);
});

test('outcomes: call stages whose call time has passed, no outcome, not a no-show; newest call first; excluded/unclear never', () => {
  const tickets = [
    { handle: 'past_booked', stage: '6-Call Booked', call_datetime: '2026-11-28 15:00' },
    { handle: 'past_done', stage: '7-Call Done', call_datetime: '2026-11-20 10:30' },
    { handle: 'earlier_today', stage: '6-Call Booked', call_datetime: '2026-12-02 11:59' },
    { handle: 'later_today', stage: '6-Call Booked', call_datetime: '2026-12-02 12:30' },
    { handle: 'has_outcome', stage: '7-Call Done', call_datetime: '2026-11-25 10:00', outcome: 'signed' },
    { handle: 'no_show', stage: '6-Call Booked', call_datetime: '2026-11-25 10:00', call_attended: 'no_show' },
    { handle: 'attended_other_stage', stage: '9-Nurture', call_datetime: '2026-11-26 10:00', call_attended: 'attended' },
    { handle: 'nurture_no_call', stage: '9-Nurture', call_datetime: '2026-11-26 10:00' },
    { handle: 'date_only', stage: '6-Call Booked', call_datetime: '2026-11-26' },
    { handle: 'excl', stage: '6-Call Booked', call_datetime: '2026-11-26 10:00' },
    { handle: 'unc', stage: '6-Call Booked', call_datetime: '2026-11-26 10:00', gender: 'unclear' },
  ];
  const lastMsgs = { past_booked: { sender: 'lead', ts: NOW - 50 * D, display_name: 'Ann B' } };
  const l = todayLists({ tickets, lastMsgs, isExcluded: (h) => ({ excluded: h === 'excl' }), now: NOW });
  assert.deepStrictEqual(l.outcomes.map((x) => x.handle), ['earlier_today', 'past_booked', 'attended_other_stage', 'past_done']);
  assert.deepStrictEqual(l.outcomes[1], { handle: 'past_booked', first: 'Ann', when: '2026-11-28', time: '15:00', text: '2026-11-28 15:00 - Ann (@past_booked)' });
});

test('a later note, stage change or outcome never cancels a Done / No (only Done / No rows count for hiding)', () => {
  const f = fixture();
  for (const later of ['note', 'stage', 'outcome']) {
    const actions = latestActions([ACT_HEADER,
      ['2026-12-02 11:00:00', 'need_2', 'done', '', '', 'S'],
      ['2026-12-02 11:30:00', 'need_2', later, '', '', 'S'],
    ]);
    assert.deepStrictEqual(actions.get('need_2'), { stamp: '2026-12-02 11:00:00', action: 'done', reason: '' }, later);
    assert.ok(!todayLists({ ...f, actions }).needs.some((x) => x.handle === 'need_2'), later);
  }
  const outcomes = latestActions([ACT_HEADER, ['2026-12-02 11:30:00', 'need_2', 'outcome', 'signed', '', 'S'], ['2026-12-02 11:00:00', 'need_2', 'done', '', '', 'S']], ['outcome']);
  assert.deepStrictEqual(outcomes.get('need_2'), { stamp: '2026-12-02 11:30:00', action: 'outcome', reason: 'signed' });
});

// ---- 2026-12-03: the Sheet hands Tickets dates over as display text ----
test('display-format dates: M/D/YYYY due dates and hand-typed call times are read', () => {
  const tickets = [
    { handle: 'due_us', next_action_due: '12/2/2026' },
    { handle: 'due_later', next_action_due: '12/9/2026' },
    { handle: 'call_typed', call_datetime: '2026-12-02 15:30 (Wed)' },
    { handle: 'call_one_digit', call_datetime: '2026-12-03 9:05:00' },
    { handle: 'call_us', call_datetime: '12/3/2026' },
  ];
  const lastMsgs = {
    due_us: { sender: 'Coach', ts: NOW.getTime() - 1 * D, display_name: 'Due' },
    due_later: { sender: 'Coach', ts: NOW.getTime() - 5 * D, display_name: 'Later' },
  };
  const r = todayLists({ tickets, lastMsgs, isExcluded: none, now: NOW });
  assert.deepStrictEqual(r.followUps.map((x) => x.handle), ['due_us']);
  assert.deepStrictEqual(r.calls.map((x) => [x.handle, x.when, x.time]), [['call_typed', 'today', '15:30'], ['call_us', 'tomorrow', ''], ['call_one_digit', 'tomorrow', '09:05']]);
});

test('newest first: equal message times are ordered by handle', () => {
  const tickets = [{ handle: 'zed' }, { handle: 'amy' }, { handle: 'mid' }];
  const ts = NOW.getTime() - 1 * D;
  const lastMsgs = { zed: { sender: 'lead', ts, display_name: 'Z' }, amy: { sender: 'lead', ts, display_name: 'A' }, mid: { sender: 'lead', ts: ts + 1000, display_name: 'M' } };
  const r = todayLists({ tickets, lastMsgs, isExcluded: () => ({ excluded: false }), now: NOW });
  assert.deepStrictEqual(r.needs.map((x) => x.handle), ['mid', 'amy', 'zed']);
});
