// The lead card's journey strip and due marker (UI 2026-12-05).
import { test } from 'node:test';
import assert from 'node:assert';
import { journey, dueState, JOURNEY } from '../src/web/stage.ts';

test('every Sheet stage lands on the journey strip; side stages carry a tag', () => {
  assert.deepStrictEqual(JOURNEY, ['New', 'Opened', 'Replied', 'Qualifying', 'Call', 'Client']);
  assert.deepStrictEqual(journey('0-New'), { step: 0, tag: null });
  assert.deepStrictEqual(journey('1-Researched'), { step: 0, tag: null });
  assert.deepStrictEqual(journey('3-Replied'), { step: 2, tag: null });
  assert.deepStrictEqual(journey('4s-Stalled'), { step: 3, tag: 'Stalled' });
  assert.deepStrictEqual(journey('5-Call Agreed'), { step: 4, tag: null });
  assert.deepStrictEqual(journey('7-Call Done'), { step: 4, tag: null });
  assert.deepStrictEqual(journey('8-Client'), { step: 5, tag: null });
  assert.deepStrictEqual(journey('9-Nurture'), { step: null, tag: 'Nurture' });
  assert.deepStrictEqual(journey('10-Lost'), { step: null, tag: 'Lost' });
  assert.deepStrictEqual(journey(''), { step: null, tag: null });
});

test('due marker: overdue before today, today on the day, nothing later or unreadable', () => {
  assert.strictEqual(dueState('2026-12-04', '2026-12-05'), 'overdue');
  assert.strictEqual(dueState('2026-12-05 18:00', '2026-12-05'), 'today');
  assert.strictEqual(dueState('2026-12-06', '2026-12-05'), null);
  assert.strictEqual(dueState('soon', '2026-12-05'), null);
});
