const test = require('node:test');
const assert = require('node:assert');
const { toPrune } = require('../03_sheet/sheets/backup.js');

test('backup keeps the newest N files of that sheet only', () => {
  const names = ['live-2026-12-01.json.gz', 'live-2026-12-03.json.gz', 'live-2026-12-02.json.gz', 'test-2026-11-01.json.gz', 'notes.txt'];
  assert.deepStrictEqual(toPrune(names, 'live', 2), ['live-2026-12-01.json.gz']);
  assert.deepStrictEqual(toPrune(names, 'live', 5), []);
});
