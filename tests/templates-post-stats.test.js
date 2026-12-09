'use strict';
// Synthetic people only.
const { test } = require('node:test');
const assert = require('node:assert');
const { postStats } = require('../02_match/templates/post-stats.js');

const T = [{ template_id: 'Welcome', kind: 'welcome' }, { template_id: 'Post A', kind: 'killshot' }, { template_id: 'Post B', kind: 'killshot' }];
const send = (handle, template_id, kind, sent_at, match = 'full', reviewed_by = '') => ({ handle, template_id, kind, sent_at, match, reviewed_by });
const iso = (s) => s.replace(' ', 'T') + 'Z'; // December: Dublin = UTC

test('outbounds count people per template; partial counts only once reviewed; rejected never', () => {
  const r = postStats({ templates: T, sends: [
    send('a', 'Post A', 'killshot', '2026-11-20 10:00'), send('b', 'Post A', 'killshot', '2026-11-20 11:00', 'partial'),
    send('c', 'Post A', 'killshot', '2026-11-20 12:00', 'partial', 'Edgar'), send('d', 'Post A', 'killshot', '2026-11-20 12:00', 'rejected'),
  ] });
  const a = r.find((x) => x.template_id === 'Post A');
  assert.strictEqual(a.outbounds, 2);
  assert.strictEqual(r.find((x) => x.template_id === 'Post B').outbounds, 0);
  assert.strictEqual(r.find((x) => x.template_id === 'Post B').response_rate, '');
});

test('a reply counts for the send it follows, up to the next send to that person', () => {
  const sends = [send('a', 'Welcome', 'welcome', '2026-11-01 10:00'), send('a', 'Post A', 'killshot', '2026-11-05 10:00'), send('a', 'Post B', 'killshot', '2026-11-10 10:00'),
    send('b', 'Post A', 'killshot', '2026-11-05 10:00'), send('c', 'Post A', 'killshot', '2026-11-05 10:00')];
  const msgs = {
    a: [{ sender: 'Coach', ts: iso('2026-11-05 10:00:00') }, { sender: 'lead', ts: iso('2026-11-06 09:00:00') }], // replied to Post A only
    b: [{ sender: 'lead', ts: iso('2026-11-04 09:00:00') }], // wrote before the Killshot: not a reply
    c: [{ sender: 'lead', ts: 'not a date' }, { sender: 'lead', ts: iso('2026-11-07 09:00:00') }],
  };
  const r = postStats({ templates: T, sends, readMessages: (h) => msgs[h] || [] });
  const get = (id) => r.find((x) => x.template_id === id);
  assert.deepStrictEqual([get('Welcome').replies, get('Post A').replies, get('Post B').replies], [0, 2, 0]);
  assert.deepStrictEqual([get('Post A').outbounds, get('Post A').response_rate], [3, 66.7]);
});

test('a booked call goes to the last Killshot before the booking; Welcome gets no call credit', () => {
  const sends = [send('a', 'Welcome', 'welcome', '2026-11-01 10:00'), send('a', 'Post A', 'killshot', '2026-11-05 10:00'), send('a', 'Post B', 'killshot', '2026-11-10 10:00'),
    send('b', 'Post A', 'killshot', '2026-11-05 10:00'), send('c', 'Welcome', 'welcome', '2026-11-05 10:00')];
  const tickets = { header: ['handle', 'call_booked_at'], rows: [['a', '2026-11-12 09:00'], ['B', 46335.5], ['c', '2026-11-06'], ['a', '2026-11-30 09:00'], ['nobody', '2026-11-30']] };
  const r = postStats({ templates: T, sends, tickets });
  const get = (id) => r.find((x) => x.template_id === id);
  assert.deepStrictEqual([get('Welcome').calls_booked, get('Post A').calls_booked, get('Post B').calls_booked], ['', 1, 1]);
});

test('engagement numbers come from the scan file, blank until scanned; unknown templates in Sends still appear', () => {
  const r = postStats({ templates: T, sends: [send('a', 'Old post', 'killshot', '2026-10-01 10:00')], engagement: { 'Post A': { engaged: 140, qualified: 37, scanned_at: '2026-12-03 10:00' } } });
  const a = r.find((x) => x.template_id === 'Post A');
  assert.deepStrictEqual([a.engaged, a.qualified, a.engagement_at], [140, 37, '2026-12-03 10:00']);
  const b = r.find((x) => x.template_id === 'Post B');
  assert.deepStrictEqual([b.engaged, b.qualified, b.engagement_at], ['', '', '']);
  assert.strictEqual(r[r.length - 1].template_id, 'Old post');
});

test('P8: post numbers join on Templates.post_id = Posts.post_id or Posts.shortcode; unmatched stays blank', () => {
  const templates = [{ template_id: 'Post A', kind: 'killshot', post_id: 'DxA' }, { template_id: 'Post B', kind: 'killshot', post_id: '1790002' }, { template_id: 'Welcome', kind: 'welcome', post_id: '' }];
  const posts = [{ post_id: '1790001', shortcode: 'DxA', reach: 300, views: 400, saves: 5, shares: 2, metrics_updated_at: '2026-12-04 06:05' },
    { post_id: '1790002', shortcode: 'DxB', reach: 10, views: '', saves: '', shares: 0, metrics_updated_at: '2026-12-04 06:05' }];
  const r = postStats({ templates, sends: [], posts });
  const a = r.find((x) => x.template_id === 'Post A');
  assert.deepStrictEqual([a.reach, a.views, a.saves, a.shares, a.metrics_updated_at], [300, 400, 5, 2, '2026-12-04 06:05']);
  const b = r.find((x) => x.template_id === 'Post B');
  assert.deepStrictEqual([b.reach, b.views, b.saves, b.shares], [10, '', '', 0]);
  const w = r.find((x) => x.template_id === 'Welcome');
  assert.deepStrictEqual([w.reach, w.views, w.saves, w.shares, w.metrics_updated_at], ['', '', '', '', '']);
  const S = require('../03_sheet/sheets/schema');
  for (const row of r) assert.deepStrictEqual(Object.keys(row).sort(), S.NEW_TABS.PostStats.slice().sort());
});
