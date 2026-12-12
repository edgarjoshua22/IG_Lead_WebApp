const test = require('node:test');
const assert = require('node:assert');
const { renameSync } = require('../_shared/lib/rename.js');

test('renameSync waits out a brief Windows lock, but not other errors or a lock that stays (2026-12-12)', () => {
  const err = (code) => Object.assign(new Error(code), { code });
  let n = 0;
  renameSync('a', 'b', { wait: () => {}, rename: () => { if (++n < 3) throw err('EPERM'); } });
  assert.strictEqual(n, 3);
  assert.throws(() => renameSync('a', 'b', { wait: () => {}, rename: () => { throw err('ENOENT'); } }), /ENOENT/);
  let m = 0;
  assert.throws(() => renameSync('a', 'b', { tries: 4, wait: () => {}, rename: () => { m++; throw err('EBUSY'); } }), /EBUSY/);
  assert.strictEqual(m, 4);
});
