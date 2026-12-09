'use strict';
const test = require('node:test');
const assert = require('node:assert');
const S = require('../02_match/templates/similarity.js');

const T = 'Hey NAME, thanks for liking my soup post!';

test('normalize: case, emoji, stylised letters, accents, spacing', () => {
  assert.strictEqual(S.normalize('Thanks so much!! \u{1F60A}'), 'thanks so much');
  assert.strictEqual(S.normalize('  Hey,   \u{1D400}\u{1D427}\u{1D427}  '), 'hey ann');
  assert.strictEqual(S.normalize('Zo\u00EB'), 'zo\u00EB');
  assert.strictEqual(S.normalize('Zoe\u0308'), 'zo\u00EB');
  assert.strictEqual(S.normalize('\u2764\uFE0F'), '');
});

test('similarity: NAME stands in for one to three tokens', () => {
  assert.strictEqual(S.similarity(T, 'hey Ann thanks for liking my soup post'), 1);
  assert.strictEqual(S.similarity('Hey NAME, thanks for liking my soup post!', 'hey Mary Ann thanks for liking my soup post'), 1);
  assert.ok(S.similarity(T, 'hey Mary Jane Ann Lee thanks for liking my soup post') < 1);
});

test('similarity: accented and stylised names', () => {
  assert.strictEqual(S.similarity(T, 'Hey Zo\u00EB, thanks for liking my soup post!'), 1);
  assert.strictEqual(S.similarity(T, 'Hey \u{1D400}\u{1D427}\u{1D427}, thanks for liking my soup post!'), 1);
});

test('similarity: NAME is case-sensitive', () => {
  assert.strictEqual(S.similarity('What is your name?', 'what is your name'), 1);
  assert.ok(S.similarity('What is your name?', 'What is your goal?') < 0.9);
});

test('plainSimilarity and empty sides', () => {
  assert.strictEqual(S.plainSimilarity('Thanks so much!! \u{1F60A}', 'thanks   so much'), 1);
  assert.strictEqual(S.similarity('Hey NAME', '\u{1F60A}'), 0);
  assert.strictEqual(S.plainSimilarity('', ''), 0);
});

test('similarity: omitted name is not a miss', () => {
  assert.ok(S.similarity('Hey NAME, thanks for liking my soup post', 'Hey, thanks for liking my soup post') >= 0.7);
});

test('similarity: two NAME tokens throw', () => {
  assert.throws(() => S.similarity('Hi NAME NAME', 'x'), /more than one NAME/);
});

test('templateSimilarity', () => {
  const a = { msgs: ['Hey NAME, loved your soup post', 'Fancy a quick chat this week?'] };
  const b = { msgs: ['Zebra quartz jumping over violet fog', 'Completely unrelated invented words here'] };
  assert.strictEqual(S.templateSimilarity(a, a), 1);
  assert.ok(S.templateSimilarity(a, b) < 0.5);
  assert.strictEqual(S.templateSimilarity({ msgs: ['abc'] }, { msgs: ['abc', 'def'] }), 0.5);
});
