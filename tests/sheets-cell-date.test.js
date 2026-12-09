'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { looseStamp } = require('../03_sheet/sheets/cell-date.js');

test('looseStamp reads the Sheet\'s display formats', () => {
  assert.equal(looseStamp('11/24/2026'), '2026-11-24');
  assert.equal(looseStamp('1/8/2027'), '2027-01-08');
  assert.equal(looseStamp('2026-11-03 9:19:47'), '2026-11-03 09:19:47');
  assert.equal(looseStamp('2026-11-11 11:30 (Wed)'), '2026-11-11 11:30:00');
  assert.equal(looseStamp('2026-11-06 (Fri), 10am'), '2026-11-06');
  assert.equal(looseStamp('2026-12-02 15:30'), '2026-12-02 15:30:00');
  assert.equal(looseStamp('2026-12-03'), '2026-12-03');
  assert.equal(looseStamp(46359), '2026-12-03 00:00:00');
});

test('looseStamp refuses what is not a date', () => {
  for (const bad of ['soon', '', null, undefined, '13/45/2026', '2026-02-30', 'x 2026-12-03']) assert.equal(looseStamp(bad), '', String(bad));
});
