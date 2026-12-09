const { test } = require('node:test');
const assert = require('node:assert');
const queue = require('../01_capture/instagram/reader/queue');
const ex = require('../03_sheet/sheets/exclusions');

const NOW = Date.UTC(2026, 11, 1, 12, 0, 0);
const ser = (iso) => { const [y, m, d] = iso.split('-').map(Number); return (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000; };
const url = (id) => `https://www.instagram.com/direct/t/${id}/`;
const mkEx = (extra = {}) => ex.build({ tickets: [], excludeRows: [], followingHandles: [], ...extra });
const t = (handle, id, due, verified = '2026-11-20 10:00:00') => ({ handle, thread_url: url(id), next_action_due: due, link_verified_at: verified });

test('excluded handles never appear in any kind', () => {
  const exclusions = mkEx({ excludeRows: [['bad']] });
  const q = queue.build({
    tickets: [t('bad', '11111', '2026-11-30'), t('fine', '22222', '2026-11-30')],
    exclusions, links: [{ threadId: '33333', handle: 'bad' }], flags: { gap: ['bad'] }, todayDate: '2026-12-01',
  });
  assert.deepStrictEqual(q.map((i) => i.handle), ['fine']);
});

test('due leads without a verified thread_url are skipped', () => {
  const q = queue.build({
    tickets: [t('no_verify', '11111', '2026-11-30', ''), { handle: 'no_url', next_action_due: '2026-11-30', link_verified_at: 'x' }, t('good', '22222', '2026-11-30')],
    exclusions: mkEx(), links: [], flags: { gap: [] }, todayDate: '2026-12-01',
  });
  assert.deepStrictEqual(q.map((i) => i.handle), ['good']);
});

test('only due-or-overdue leads are queued; due dates parse as serials, with a yyyy-MM-dd string fallback', () => {
  const q = queue.build({
    tickets: [t('future', '11111', ser('2026-12-02')), t('today', '22222', ser('2026-12-01')), t('serial', '33333', ser('2026-11-30') + 0.5), t('iso', '55555', '2026-11-29 10:00:00'), t('blank', '44444', '')],
    exclusions: mkEx(), links: [], flags: { gap: [] }, todayDate: '2026-12-01',
  });
  assert.deepStrictEqual(q.map((i) => i.handle), ['iso', 'serial', 'today']);
});

test('an unparseable due date leaves the lead out', () => {
  const q = queue.build({
    tickets: [t('a', '11111', '30/11/2026'), t('b', '22222', 'soon'), t('c', '33333', 0), t('d', '44444', NaN), t('e', '55555', true)],
    exclusions: mkEx(), links: [], flags: { gap: [] }, todayDate: '2026-12-01',
  });
  assert.deepStrictEqual(q, []);
});

test('priority order is gap > due > verify, with kinds and priorities set', () => {
  const q = queue.build({
    tickets: [t('d', '22222', '2026-11-30'), t('g', '11111', '')],
    exclusions: mkEx(), links: [{ threadId: '33333', handle: 'v' }], flags: { gap: ['G'] }, todayDate: '2026-12-01',
  });
  assert.deepStrictEqual(q.map((i) => [i.threadId, i.handle, i.kind]), [['11111', 'g', 'gap'], ['22222', 'd', 'due'], ['33333', 'v', 'verify']]);
  assert.ok(q[0].priority > q[1].priority && q[1].priority > q[2].priority);
});

test('a thread in two kinds keeps its highest priority once', () => {
  const q = queue.build({
    tickets: [t('both', '11111', '2026-11-30')], exclusions: mkEx(),
    links: [{ threadId: '11111', handle: 'both' }], flags: { gap: ['both'] }, todayDate: '2026-12-01',
  });
  assert.strictEqual(q.length, 1);
  assert.strictEqual(q[0].kind, 'gap');
});

test('a thread captured in the last 6 h is not re-queued; older is', () => {
  const lastCapture = { 11111: { at: NOW - 5 * 3600000 }, 22222: { at: NOW - 7 * 3600000 } };
  const q = queue.build({
    tickets: [t('recent', '11111', '2026-11-30'), t('old', '22222', '2026-11-30')],
    exclusions: mkEx(), links: [], flags: { gap: [] }, todayDate: '2026-12-01', lastCapture, nowMs: NOW,
  });
  assert.deepStrictEqual(q.map((i) => i.handle), ['old']);
});

test('a gap item is held back only by a capture in the last hour, not 6 h', () => {
  const lastCapture = { 11111: { at: NOW - 2 * 3600000 }, 22222: { at: NOW - 30 * 60000 }, 33333: { at: NOW - 2 * 3600000 } };
  const q = queue.build({
    tickets: [t('gap_2h', '11111', ''), t('gap_30m', '22222', ''), t('due_2h', '33333', '2026-11-30')],
    exclusions: mkEx(), links: [], flags: { gap: ['gap_2h', 'gap_30m'] }, todayDate: '2026-12-01', lastCapture, nowMs: NOW,
  });
  assert.deepStrictEqual(q.map((i) => [i.handle, i.kind]), [['gap_2h', 'gap']]);
  assert.strictEqual(queue.RECENT_GAP_MS, 3600000);
});
