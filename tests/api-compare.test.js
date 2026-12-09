const { test } = require('node:test');
const assert = require('node:assert');
const { compareDay, noticeText } = require('../01_capture/instagram/api/compare');

// Invented handles and text only.
const T = Date.UTC(2026, 11, 4, 10, 0);
const cap = (username, msgs) => ({ username, msgs: msgs.map(([dt, out, text]) => ({ ts: T + dt, out, type: 'text', text })) });

test('identical copies match', () => {
  const r = compareDay({ chromeCaptures: [cap('a', [[0, false, 'hi'], [1000, true, 'hello']])], apiCaptures: [cap('a', [[0, false, 'hi'], [1000, true, 'hello']])] });
  assert.deepStrictEqual(r, { threads: 1, matched: 2, missingInApi: [], extraInApi: [], ok: true });
});

test('API holding older history is fine', () => {
  const r = compareDay({ chromeCaptures: [cap('a', [[0, false, 'hi']])], apiCaptures: [cap('a', [[0, false, 'hi'], [-86400000, true, 'old'], [-90000000, false, 'older']])] });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.extraInApi, [{ handle: 'a', n: 2 }]);
});

test('time within 2 s matches, 3 s does not', () => {
  assert.strictEqual(compareDay({ chromeCaptures: [cap('a', [[0, false, 'hi']])], apiCaptures: [cap('a', [[1500, false, 'hi']])] }).ok, true);
  const r = compareDay({ chromeCaptures: [cap('a', [[0, false, 'hi']])], apiCaptures: [cap('a', [[3000, false, 'hi']])] });
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(r.missingInApi, [{ handle: 'a', n: 1 }]);
});

test('direction must match', () => {
  assert.strictEqual(compareDay({ chromeCaptures: [cap('a', [[0, false, 'hi']])], apiCaptures: [cap('a', [[0, true, 'hi']])] }).ok, false);
});

test('text differing only by spaces or a trailing ellipsis matches', () => {
  assert.strictEqual(compareDay({ chromeCaptures: [cap('a', [[0, false, 'see you  soon…']])], apiCaptures: [cap('a', [[0, false, ' see you soon ']])] }).ok, true);
});

test('several Chrome captures of one thread are merged; a thread missing from the API counts every message', () => {
  const r = compareDay({ chromeCaptures: [cap('a', [[0, false, 'x']]), cap('a', [[0, false, 'x'], [5000, true, 'y']]), cap('b', [[0, false, 'z']])], apiCaptures: [cap('a', [[0, false, 'x'], [5000, true, 'y']])] });
  assert.strictEqual(r.threads, 2);
  assert.deepStrictEqual(r.missingInApi, [{ handle: 'b', n: 1 }]);
});

test('notice text', () => {
  assert.strictEqual(noticeText('2026-12-04', { threads: 14, missingInApi: [], ok: true }), 'API check Fri 4 Dec: 14 chats, all match');
  assert.strictEqual(noticeText('2026-12-04', { threads: 14, missingInApi: [{ handle: 'a', n: 2 }, { handle: 'b', n: 1 }], ok: false }), 'API check Fri 4 Dec: 3 messages missing in 2 chats; see api-compare');
});
