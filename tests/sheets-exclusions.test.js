const { test } = require('node:test');
const assert = require('node:assert');
const ex = require('../03_sheet/sheets/exclusions');

const base = () => ({
  tickets: [
    { handle: 'ok_lead', stage: '3-Replied', dnc: false, she_follows_now: false, gender: 'F' },
    { handle: 'blank_gender', stage: '2-Opened', dnc: '', she_follows_now: '', gender: '' },
    { handle: 'a_client', stage: '8-Client' },
    { handle: 'do_not', stage: '3-Replied', dnc: true },
    { handle: 'do_not_str', stage: '3-Replied', dnc: 'TRUE' },
    { handle: 'she_follows', stage: '3-Replied', she_follows_now: true },
    { handle: 'a_man', stage: '3-Replied', gender: 'M' },
    { handle: 'unclear_one', stage: '3-Replied', gender: 'unclear' },
  ],
  excludeRows: [['listed_one', 'reason'], ['@Spaced_One ', 'x']],
  followingHandles: ['followed_one', '@Other_Followed'],
});

test('each of the six rules excludes, with its reason', () => {
  const f = ex.build(base());
  assert.deepStrictEqual(f.isExcluded('listed_one'), { excluded: true, reason: 'exclude_tab' });
  assert.deepStrictEqual(f.isExcluded('a_client'), { excluded: true, reason: 'client' });
  assert.deepStrictEqual(f.isExcluded('do_not'), { excluded: true, reason: 'dnc' });
  assert.deepStrictEqual(f.isExcluded('do_not_str'), { excluded: true, reason: 'dnc' });
  assert.deepStrictEqual(f.isExcluded('she_follows'), { excluded: true, reason: 'she_follows' });
  assert.deepStrictEqual(f.isExcluded('followed_one'), { excluded: true, reason: 'following' });
  assert.deepStrictEqual(f.isExcluded('a_man'), { excluded: true, reason: 'male' });
});

test('handles are normalised on both sides', () => {
  const f = ex.build(base());
  assert.strictEqual(f.isExcluded('@LISTED_ONE ').excluded, true);
  assert.strictEqual(f.isExcluded('spaced_one').reason, 'exclude_tab');
  assert.strictEqual(f.isExcluded('other_followed').reason, 'following');
  assert.strictEqual(f.isExcluded(' @A_Man').reason, 'male');
});

test('blank and unclear gender do not exclude; an unknown handle is not excluded', () => {
  const f = ex.build(base());
  for (const h of ['blank_gender', 'unclear_one', 'ok_lead', 'never_heard_of']) {
    assert.deepStrictEqual(f.isExcluded(h), { excluded: false, reason: '' }, h);
  }
});

test('fail-closed: any unreadable source excludes everything', () => {
  for (const k of ['tickets', 'excludeRows', 'followingHandles']) {
    const input = base();
    input[k] = null;
    const f = ex.build(input);
    assert.deepStrictEqual(f.isExcluded('ok_lead'), { excluded: true, reason: 'unreadable' }, k);
  }
  assert.strictEqual(ex.build().isExcluded('x').excluded, true);
});

test('an empty handle is excluded', () => {
  assert.strictEqual(ex.build(base()).isExcluded('  ').excluded, true);
});
