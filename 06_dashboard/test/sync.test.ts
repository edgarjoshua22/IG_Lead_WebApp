// The Sync button's outcome from GET /api/sync (2026-12-06). Pure.
import { test } from 'node:test';
import assert from 'node:assert';
import { syncOutcome } from '../src/web/sync.ts';

test('running -> keep waiting; finished at or after my request -> done; given up (not running, not done) -> failed', () => {
  assert.strictEqual(syncOutcome({ requested: 100, done: 50, running: true }, 100), null);
  assert.strictEqual(syncOutcome({ requested: 100, done: 100, running: false }, 100), 'done');
  assert.strictEqual(syncOutcome({ requested: 200, done: 200, running: false }, 100), 'done', 'a later request that finished covers mine');
  assert.strictEqual(syncOutcome({ requested: 100, done: 50, running: false }, 100), 'failed', 'the PC never answered within 15 min');
});
