'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('../05_reports/reports/week.js');

test('weekOf gives the Fri–Thu dates and the Sun–Thu shift days', () => {
  const w = W.weekOf('2026-12-03');
  assert.equal(w.start, '2026-11-27');
  assert.equal(w.end, '2026-12-03');
  assert.deepEqual(w.days, ['2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03']);
  assert.deepEqual(w.shiftDays, ['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03']);
});

test('weekOf refuses a day that is not a Thursday', () => {
  assert.throws(() => W.weekOf('2026-12-02'), /Thursday/);
  assert.throws(() => W.weekOf('nonsense'), /Thursday/);
});

test('lastFinishedWeekEnd: Thursday itself is not finished until Dublin midnight', () => {
  assert.equal(W.lastFinishedWeekEnd(Date.parse('2026-12-03T23:00:00Z')), '2026-11-26');
  assert.equal(W.lastFinishedWeekEnd(Date.parse('2026-12-04T00:05:00Z')), '2026-12-03');
  assert.equal(W.lastFinishedWeekEnd(Date.parse('2026-12-09T12:00:00Z')), '2026-12-03');
});

test('lastFinishedWeekEnd uses Dublin, not UTC, in summer', () => {
  // 23:30 UTC Thu 2 Jul = 00:30 Fri 3 Jul in Dublin
  assert.equal(W.lastFinishedWeekEnd(Date.parse('2026-07-02T23:30:00Z')), '2026-07-02');
});

test('a week over the March clock change still has 7 distinct days', () => {
  const w = W.weekOf('2027-04-01');
  assert.equal(w.days.length, 7);
  assert.equal(new Set(w.days).size, 7);
  assert.equal(w.start, '2027-03-26');
  assert.ok(w.days.includes('2027-03-28'));
});

test('a week over the October clock change still has 7 distinct days', () => {
  const w = W.weekOf('2026-10-29');
  assert.equal(new Set(w.days).size, 7);
  assert.ok(w.days.includes('2026-10-25'));
});

test('previousWeekEnd and weekLabel', () => {
  assert.equal(W.previousWeekEnd('2026-12-03'), '2026-11-26');
  assert.equal(W.weekLabel('2026-12-03'), 'Fri 27 Nov – Thu 3 Dec');
  assert.equal(W.weekLabel('2027-01-07'), 'Fri 1 Jan – Thu 7 Jan');
});

test('pickDayCounts prefers nightly, then end_shift, and never invents a zero', () => {
  const rows = [
    { date: '2026-12-01', source: 'end_shift', welcome_dms: 5, killshots: 1, call_bookings: 0, partial: 'no' },
    { date: '2026-12-01', source: 'nightly', welcome_dms: 7, killshots: 2, call_bookings: 1, partial: 'yes' },
    { date: '2026-12-02', source: 'end_shift', welcome_dms: 3, killshots: 0, call_bookings: 0, partial: '' },
    { date: '2026-12-02', source: 'backfill', welcome_dms: 99, killshots: 99, call_bookings: 99, partial: '' },
  ];
  const got = W.pickDayCounts(rows, ['2026-12-01', '2026-12-02', '2026-12-03']);
  assert.deepEqual(got[0], { date: '2026-12-01', source: 'nightly', partial: true, welcome_dms: 7, killshots: 2, call_bookings: 1 });
  assert.deepEqual(got[1], { date: '2026-12-02', source: 'end_shift', partial: false, welcome_dms: 3, killshots: 0, call_bookings: 0 });
  assert.deepEqual(got[2], { date: '2026-12-03', source: '', partial: false, welcome_dms: null, killshots: null, call_bookings: null });
});

test('pickDayCounts uses backfill only when nothing else exists', () => {
  const got = W.pickDayCounts([{ date: '2026-11-20', source: 'backfill', welcome_dms: 4, killshots: 1, call_bookings: 0 }], ['2026-11-20']);
  assert.equal(got[0].source, 'backfill');
  assert.equal(got[0].welcome_dms, 4);
});

test('dailyCountsFromTab reads serial dates and named columns', () => {
  const header = ['date', 'welcome_dms', 'killshots', 'call_bookings', 'source', 'computed_at', 'partial'];
  const serial = 46359; // 2026-12-03
  const rows = W.dailyCountsFromTab({ header, rows: [[serial, 2, 1, 0, 'nightly', 46360.1, 'no'], ['2026-12-02', '4', 0, 0, 'end_shift', '', '']] });
  assert.equal(rows[0].date, '2026-12-03');
  assert.equal(rows[0].welcome_dms, 2);
  assert.equal(rows[1].welcome_dms, 4);
});

// ---- a nightly row saved on its own day is the 06:30 brief's morning snapshot, not the day's count ----
test('dailyCountsFromTab carries the Dublin date the row was computed on', () => {
  const header = ['date', 'welcome_dms', 'killshots', 'call_bookings', 'source', 'computed_at', 'partial'];
  const rows = W.dailyCountsFromTab({ header, rows: [
    [46358, 0, 0, 0, 'nightly', 46358.29329861111, 'no'],        // 2026-12-02, computed 2026-12-02 07:02
    ['2026-12-01', 9, 0, 0, 'end_shift', '2026-12-02 00:16:35', 'yes'],
    ['2026-11-27', 14, 0, 0, 'nightly', '', ''],
  ] });
  assert.equal(rows[0].computed_date, '2026-12-02');
  assert.equal(rows[1].computed_date, '2026-12-02');
  assert.equal(rows[2].computed_date, '');
});

test('isFinalCount: a nightly row computed on or before its own day is a snapshot', () => {
  assert.equal(W.isFinalCount({ date: '2026-12-03', source: 'nightly', computed_date: '2026-12-03' }), false);
  assert.equal(W.isFinalCount({ date: '2026-12-03', source: 'nightly', computed_date: '2026-12-04' }), true);
  assert.equal(W.isFinalCount({ date: '2026-12-03', source: 'nightly', computed_date: '' }), true);
  assert.equal(W.isFinalCount({ date: '2026-12-03', source: 'nightly' }), true);
  assert.equal(W.isFinalCount({ date: '2026-12-03', source: 'end_shift', computed_date: '2026-12-03' }), true);
});

test('pickDayCounts skips a same-day nightly snapshot for the end_shift count', () => {
  const rows = [
    { date: '2026-12-03', source: 'nightly', computed_date: '2026-12-03', welcome_dms: 0, killshots: 0, call_bookings: 0, partial: 'no' },
    { date: '2026-12-03', source: 'end_shift', computed_date: '2026-12-03', welcome_dms: 11, killshots: 2, call_bookings: 1, partial: 'no' },
  ];
  const got = W.pickDayCounts(rows, ['2026-12-03']);
  assert.deepEqual(got[0], { date: '2026-12-03', source: 'end_shift', partial: false, welcome_dms: 11, killshots: 2, call_bookings: 1 });
});

test('pickDayCounts: a same-day nightly snapshot alone is not counted, never a 0', () => {
  const got = W.pickDayCounts([{ date: '2026-12-03', source: 'nightly', computed_date: '2026-12-03', welcome_dms: 0, killshots: 0, call_bookings: 0, partial: 'no' }], ['2026-12-03']);
  assert.deepEqual(got[0], { date: '2026-12-03', source: '', partial: false, welcome_dms: null, killshots: null, call_bookings: null });
});

test('pickDayCounts: the next morning\'s nightly still wins over end_shift', () => {
  const rows = [
    { date: '2026-12-03', source: 'end_shift', computed_date: '2026-12-03', welcome_dms: 11, killshots: 0, call_bookings: 0, partial: 'no' },
    { date: '2026-12-03', source: 'nightly', computed_date: '2026-12-04', welcome_dms: 13, killshots: 0, call_bookings: 0, partial: 'no' },
  ];
  assert.equal(W.pickDayCounts(rows, ['2026-12-03'])[0].welcome_dms, 13);
});
