'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { messageErrors, idErrors } = require('../02_match/templates/rules.js');

test('messageErrors: 1 and 2 required, 3 optional, welcome has exactly 2, NAME rules, length cap', () => {
  assert.deepStrictEqual(messageErrors({ kind: 'killshot', msg_1: 'Hey NAME', msg_2: 'Want it?', msg_3: '' }), []);
  assert.deepStrictEqual(messageErrors({ kind: 'killshot', msg_1: 'a', msg_2: '  ' }), ['msg_2 must be a non-empty string']);
  assert.deepStrictEqual(messageErrors({ kind: 'welcome', msg_1: 'a', msg_2: 'b', msg_3: 'c' }), ['a welcome template has exactly msg_1 and msg_2 (msg_3 must be blank)']);
  assert.deepStrictEqual(messageErrors({ kind: 'killshot', msg_1: 'Hi {name}', msg_2: 'NAME and NAME' }), ['msg_1 has a bracketed name placeholder; use bare NAME', 'msg_2 has more than one NAME (at most one per message)']);
  assert.deepStrictEqual(messageErrors({ kind: 'killshot', msg_1: 'x'.repeat(11), msg_2: 'ok' }, { maxLen: 10 }), ['msg_1 is longer than 10 characters']);
});

test('idErrors: present, trimmed, 3-80 characters, unique ignoring case', () => {
  assert.deepStrictEqual(idErrors('Xmas cookies post', ['Dubai post']), []);
  assert.deepStrictEqual(idErrors('', []), ['the name is missing']);
  assert.deepStrictEqual(idErrors(' x', []), ['the name has spaces at the start or end', 'the name must be 3 to 80 characters']);
  assert.deepStrictEqual(idErrors('dubai POST', ['Dubai post']), ['a template with this name already exists']);
});
