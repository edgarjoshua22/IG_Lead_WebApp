// The Health page's reader and Meta API rows, read from the reader heartbeat detail (2026-12-06). Pure.
import { test } from 'node:test';
import assert from 'node:assert';
import { readHeartbeat } from '../src/web/health.ts';

const NOW = Date.parse('2026-12-06T12:00:00Z');

test('a full heartbeat becomes reader and Meta API lines', () => {
  const h = readHeartbeat('status=active used=12 ceiling=280 cap=200 engage=5 captures=30 ingest=ok meta=slow calls=40 hour=22/100 usage=55 peak=61', '2026-12-06 11:50:00', NOW);
  assert.deepStrictEqual(h.reader, { state: 'Reading', tone: 'good', actions: '12 of 200', lists: '5 of 80', captures: '30', ingest: 'OK' });
  assert.deepStrictEqual(h.meta, { state: 'Slowing down (usage over 50%)', tone: 'warn', calls: '40', hour: '22 of 100', usage: '55%', peak: '61%' });
  assert.strictEqual(h.stale, false);
});

test('an old heartbeat (no meta fields) or a quiet PC', () => {
  const h = readHeartbeat('status=idle-hours used=0 ceiling=280 cap=200 engage=0 captures=0 ingest=err', '2026-12-06 11:00:00', NOW);
  assert.strictEqual(h.reader.state, 'Off hours (reads 06:30–23:30 Dublin)');
  assert.strictEqual(h.reader.ingest, 'Error');
  assert.strictEqual(h.meta, null);
  assert.strictEqual(h.stale, true, 'over 30 min since the last heartbeat');
  assert.strictEqual(readHeartbeat('status=tripped used=1 ceiling=280 cap=200 engage=0 captures=0 ingest=ok meta=stopped calls=70 hour=0/100 usage=0 peak=75', '2026-12-06 11:59:00', NOW).meta?.tone, 'bad');
});

test('staleness reads the SystemLog stamp as Dublin time (summer: IST, UTC+1)', () => {
  const summerNoonUtc = Date.parse('2026-07-01T12:00:00Z'); // 13:00 Dublin
  assert.strictEqual(readHeartbeat('status=active', '2026-07-01 12:50:00', summerNoonUtc).stale, false, '10 min old in Dublin time');
  assert.strictEqual(readHeartbeat('status=active', '2026-07-01 12:20:00', summerNoonUtc).stale, true, '40 min old');
});
