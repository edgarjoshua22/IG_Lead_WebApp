'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { notice } = require('../04_whatsapp/whatsapp/text.js');

test('Phase 7 notice texts are exact', () => {
  assert.equal(notice('endShiftFailed', { day: '2026-12-03', reason: 'exited with code 1' }),
    'End-shift for 2026-12-03 failed (exited with code 1). Run it by hand.');
  assert.equal(notice('endShiftMissed', { day: '2026-12-03' }),
    'End-shift for 2026-12-03 did not run (PC was off). Run it by hand with --date 2026-12-03.');
  assert.equal(notice('shiftEndsBad', { error: 'bad token "Thu 8pm"' }),
    'Config shift_ends is unreadable (bad token "Thu 8pm"), so end-shift will not run by itself.');
  assert.equal(notice('weekReady', { label: 'Fri 27 Nov – Thu 3 Dec' }),
    'Week Fri 27 Nov – Thu 3 Dec is counted. The script comes Friday 08:00 PHT (or type /weekly).');
  assert.equal(notice('weekNotCounted', { label: 'Fri 27 Nov – Thu 3 Dec' }),
    "Thursday isn't counted yet, so /weekly would show it as not counted (week Fri 27 Nov – Thu 3 Dec).");
});
