'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseShiftEnds, endShiftDecision, runTimeOf } = require('../04_whatsapp/whatsapp/shift.js');

const PROVISIONED = 'sun 21:00, mon 21:00, tue 20:00, wed 20:00, thu 20:00';
const ends = parseShiftEnds(PROVISIONED).ends;
const at = (iso) => Date.parse(iso);
const base = { ends, delayMinutes: 60, doneDays: new Set(['2026-12-02']), outboundsDays: new Set(), autoOnSince: 0 };

test('parseShiftEnds reads the provisioned schedule', () => {
  const r = parseShiftEnds(PROVISIONED);
  assert.equal(r.ok, true);
  assert.equal(r.ends.get(0), 21 * 60);
  assert.equal(r.ends.get(1), 21 * 60);
  assert.equal(r.ends.get(4), 20 * 60);
  assert.equal(r.ends.has(5), false);
  assert.equal(r.ends.has(6), false);
});

test('parseShiftEnds is case-insensitive', () => {
  assert.equal(parseShiftEnds('Thu 20:00').ends.get(4), 1200);
});

test('parseShiftEnds refuses bad values', () => {
  assert.equal(parseShiftEnds('Thu 8pm').ok, false);
  assert.equal(parseShiftEnds('').ok, false);
  assert.equal(parseShiftEnds('thu 20:00, thu 21:00').ok, false);
  assert.equal(parseShiftEnds('xyz 20:00').ok, false);
  assert.equal(parseShiftEnds('thu 24:00').ok, false);
  assert.equal(typeof parseShiftEnds('Thu 8pm').error, 'string');
});

test('before the run time nothing happens', () => {
  assert.deepEqual(endShiftDecision({ ...base, now: at('2026-12-03T20:59:00Z') }), { action: 'none' });
});

test('at end + delay the day runs', () => {
  assert.deepEqual(endShiftDecision({ ...base, now: at('2026-12-03T21:00:00Z') }), { action: 'run', day: '2026-12-03' });
});

test('a late start after midnight runs the previous day, not today', () => {
  assert.deepEqual(endShiftDecision({ ...base, now: at('2026-12-04T00:30:00Z') }), { action: 'run', day: '2026-12-03' });
});

test('from 04:00 next day a day that never ran is missed', () => {
  assert.deepEqual(endShiftDecision({ ...base, now: at('2026-12-04T04:00:00Z') }), { action: 'missed', day: '2026-12-03' });
});

test('not missed when the switch went on after that run time', () => {
  const d = endShiftDecision({ ...base, autoOnSince: at('2026-12-03T22:00:00Z'), now: at('2026-12-04T04:00:00Z') });
  assert.deepEqual(d, { action: 'none' });
});

test('not missed when autoOnSince is unknown', () => {
  assert.deepEqual(endShiftDecision({ ...base, autoOnSince: null, now: at('2026-12-04T04:00:00Z') }), { action: 'none' });
});

test('a day with an outbounds row is skipped', () => {
  const d = endShiftDecision({ ...base, outboundsDays: new Set(['2026-12-03']), now: at('2026-12-03T21:30:00Z') });
  assert.deepEqual(d, { action: 'none' });
});

test('a done day is skipped', () => {
  const d = endShiftDecision({ ...base, doneDays: new Set(['2026-12-03']), now: at('2026-12-04T05:00:00Z') });
  assert.deepEqual(d, { action: 'none' });
});

test('Saturday has no shift', () => {
  assert.deepEqual(endShiftDecision({ ...base, now: at('2026-12-05T22:00:00Z') }), { action: 'none' });
});

test('runTimeOf follows Dublin summer time', () => {
  assert.equal(runTimeOf('2027-03-28', ends, 60), at('2027-03-28T21:00:00Z')); // IST: 22:00 Dublin
  assert.equal(runTimeOf('2026-10-25', ends, 60), at('2026-10-25T22:00:00Z')); // back on GMT that morning
  assert.equal(runTimeOf('2026-12-05', ends, 60), null);
});

test('a summer Thursday runs at 21:00 Dublin = 20:00 UTC', () => {
  assert.deepEqual(endShiftDecision({ ...base, now: at('2026-07-02T20:00:00Z') }), { action: 'run', day: '2026-07-02' });
});

test('an earlier evening that never ran is reported as missed even before today\'s run time', () => {
  const d = endShiftDecision({ ...base, doneDays: new Set(), now: Date.parse('2026-12-03T20:59:00Z') });
  assert.deepEqual(d, { action: 'missed', day: '2026-12-02' });
});
