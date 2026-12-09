// Typed notes on the lead card: only "(note)" entries, newest first, with who and when. Synthetic text only.
import { test } from 'node:test';
import assert from 'node:assert';
import { typedNotes, noteLabel } from '../src/web/notes.ts';

test('only typed notes are kept; sweep logs and button logs are dropped; order is kept (newest first)', () => {
  const cell = [
    '2026-12-04 14:32 Coach (note): call her after 6',
    '2026-12-04 Coach (dashboard): Done',
    '2026-11-28 reader-ig: last inbound 26 Nov 09:49',
    '2026-12-03 09:05 Edgar (note): likes the Dubai post',
    'plain old note from the sweep',
  ].join(' | ');
  assert.deepStrictEqual(typedNotes(cell), [
    { who: 'Coach', at: '2026-12-04 14:32', text: 'call her after 6' },
    { who: 'Edgar', at: '2026-12-03 09:05', text: 'likes the Dubai post' },
  ]);
});

test('a note whose text holds "(note):", a slash or a date stays one note', () => {
  const cell = '2026-12-04 08:00 Coach (note): 2026-12-10 (note): price / call | 2026-12-01 Edgar (dashboard): Stage: 3-Replied';
  assert.deepStrictEqual(typedNotes(cell), [{ who: 'Coach', at: '2026-12-04 08:00', text: '2026-12-10 (note): price / call' }]);
});

test('empty, blank or log-only cells give no notes', () => {
  assert.deepStrictEqual(typedNotes(''), []);
  assert.deepStrictEqual(typedNotes('   '), []);
  assert.deepStrictEqual(typedNotes('2026-12-04 Coach (dashboard): Done'), []);
});

test('label: name · day month, HH:mm', () => {
  assert.strictEqual(noteLabel({ who: 'Coach', at: '2026-12-04 14:32', text: 'x' }), 'Coach · 4 Dec, 14:32');
  assert.strictEqual(noteLabel({ who: 'Edgar', at: '2026-01-09 07:05', text: 'x' }), 'Edgar · 9 Jan, 07:05');
});
