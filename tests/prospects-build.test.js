const { test } = require('node:test');
const assert = require('node:assert');
const { buildProspects, PROSPECTS_HEADER, MAX_FOLLOWERS, MAX_ENGAGERS } = require('../02_match/prospects/build');

// Invented handles and titles. Dublin is GMT in December: UTC == Dublin wall clock.
const NOW = Date.UTC(2026, 11, 10, 12);
const H = 3600000;
const DAY = 24 * H;
const posts = [
  { post_id: '1', shortcode: 'DxA', posted_at: '2026-12-08 19:00', title: 'Protein swaps', commenters: [] },
  { post_id: '2', shortcode: 'DxB', posted_at: '2026-11-20 19:00', title: 'Old post', commenters: [] },
];
const none = () => ({ excluded: false, reason: '' });
const base = (o = {}) => ({ posts, newFollowers: [], followerSet: new Set(), likers: [], sends: [], lastOutAt: () => null, isExcluded: none, now: NOW, ...o });
const liker = (username, o = {}) => ({ username, full_name: 'Fake Person', shortcode: 'DxA', first_seen: NOW - 2 * H, ...o });
const lists = (rows) => rows.filter((r) => r.section !== 'sent');
const send = (handle, kind, sent_at, match = 'full') => ({ handle, kind, sent_at, match, template_id: kind === 'welcome' ? 'W1' : 'K1' });

test('header and caps are exported', () => {
  assert.deepStrictEqual(PROSPECTS_HEADER, ['section', 'handle', 'first', 'display_name', 'action', 'from', 'reason', 'at', 'shortcode', 'posts', 'pic']);
  assert.strictEqual(MAX_FOLLOWERS, 100);
  assert.strictEqual(MAX_ENGAGERS, 150);
});

test('non-follower liker -> engagers killshot, reason liked "<title>"', () => {
  const rows = buildProspects(base({ likers: [liker('fake_a')] }));
  assert.deepStrictEqual(rows, [{ section: 'engagers', handle: 'fake_a', first: 'Fake', display_name: 'Fake Person', action: 'killshot', from: '', reason: 'liked "Protein swaps"', at: '2026-12-10 10:00', shortcode: 'DxA', posts: 1, pic: '' }]);
});

test('an engager row carries the latest post engaged with and how many posts; a follower row has neither', () => {
  const more = [...posts, { post_id: '3', shortcode: 'DxC', posted_at: '2026-12-09 19:00', title: 'Leg day', commenters: [] }];
  const rows = buildProspects(base({ posts: more, likers: [liker('fake_a'), liker('fake_a', { shortcode: 'DxC', first_seen: NOW - H })],
    newFollowers: [{ username: 'fake_f', full_name: 'Fake F', first_seen: NOW - H }] }));
  const e = rows.find((r) => r.handle === 'fake_a');
  assert.deepStrictEqual([e.shortcode, e.posts], ['DxC', 2]);
  const f = rows.find((r) => r.handle === 'fake_f');
  assert.deepStrictEqual([f.shortcode, f.posts], ['', '']);
});

test('a row carries the profile picture link the reader saw, for engagers and followers alike', () => {
  const PIC = 'https://scontent-fake.cdninstagram.com/v/a.jpg';
  const rows = buildProspects(base({ likers: [liker('fake_a', { pic: PIC })], newFollowers: [{ username: 'fake_f', full_name: 'Fake F', first_seen: NOW - H, pic: PIC }] }));
  assert.deepStrictEqual(rows.map((r) => [r.handle, r.pic]), [['fake_f', PIC], ['fake_a', PIC]]);
});

test('a commenter on a recent post is an engager; liked + commented on one post reads as one part', () => {
  const p = [{ ...posts[0], commenters: [{ username: 'fake_c', ts: NOW - H }, { username: 'fake_a', ts: NOW - H }] }];
  const rows = buildProspects(base({ posts: p, likers: [liker('fake_a')] }));
  assert.strictEqual(rows.find((r) => r.handle === 'fake_c').reason, 'commented on "Protein swaps"');
  assert.strictEqual(rows.find((r) => r.handle === 'fake_a').reason, 'liked + commented on "Protein swaps"');
});

test('follower with Welcome 1 day ago -> killshot from 2026-12-12; 4 days ago -> from \'\'', () => {
  const rows = buildProspects(base({
    likers: [liker('fake_w1', { follows: true }), liker('fake_w4', { follows: true })],
    sends: [send('fake_w1', 'welcome', '2026-12-09 17:00'), send('fake_w4', 'welcome', '2026-12-06 17:00')],
  }));
  const w1 = rows.find((r) => r.handle === 'fake_w1');
  const w4 = rows.find((r) => r.handle === 'fake_w4');
  assert.deepStrictEqual([w1.section, w1.action, w1.from], ['engagers', 'killshot', '2026-12-12']);
  assert.deepStrictEqual([w4.section, w4.action, w4.from], ['engagers', 'killshot', '']);
  assert.match(w1.reason, /follows you$/);
  assert.strictEqual(rows[0].handle, 'fake_w4', 'actionable before greyed');
});

test('follower (followers list) with no Welcome -> followers section, Welcome DM', () => {
  const rows = buildProspects(base({ likers: [liker('fake_f')], followerSet: new Set(['fake_f']) }));
  assert.deepStrictEqual([rows[0].section, rows[0].action, rows[0].reason], ['followers', 'welcome', 'liked "Protein swaps" · follows you']);
});

test('new follower who also liked -> one followers row, reason has followed and liked', () => {
  const rows = buildProspects(base({
    newFollowers: [{ username: 'fake_n', full_name: 'Niamh Fake', first_seen: NOW - DAY }],
    followerSet: new Set(['fake_n']), likers: [liker('fake_n')],
  }));
  assert.strictEqual(rows.length, 1);
  assert.deepStrictEqual([rows[0].section, rows[0].action, rows[0].first], ['followers', 'welcome', 'Niamh']);
  assert.strictEqual(rows[0].reason, 'followed Wed 9 Dec · liked "Protein swaps"');
});

test('killshot in Sends (even partial unreviewed) -> not listed; rejected killshot -> listed', () => {
  const a = buildProspects(base({ likers: [liker('fake_k')], sends: [send('fake_k', 'killshot', '2026-11-01 10:00', 'partial')] }));
  assert.deepStrictEqual(a, []);
  const b = buildProspects(base({ likers: [liker('fake_k')], sends: [send('fake_k', 'killshot', '2026-11-01 10:00', 'rejected')] }));
  assert.strictEqual(b.length, 1);
});

test('a Welcome in Sends takes a person off New followers', () => {
  const rows = buildProspects(base({ newFollowers: [{ username: 'fake_n', full_name: '', first_seen: NOW - DAY }], sends: [send('Fake_N', 'welcome', '2026-12-10 09:00', 'partial')] }));
  assert.deepStrictEqual(rows, []);
});

test('excluded -> not listed; isExcluded unreadable (everyone excluded) -> []', () => {
  const rows = buildProspects(base({ likers: [liker('fake_a'), liker('fake_b')], isExcluded: (h) => ({ excluded: h === 'fake_a', reason: 'x' }) }));
  assert.deepStrictEqual(rows.map((r) => r.handle), ['fake_b']);
  assert.deepStrictEqual(buildProspects(base({ likers: [liker('fake_a')], isExcluded: () => ({ excluded: true, reason: 'unreadable' }) })), []);
});

test('any message she ever sent (no Welcome on record) -> dropped, before or after the like (Edgar 2026-12-06)', () => {
  assert.deepStrictEqual(lists(buildProspects(base({ likers: [liker('fake_a')], lastOutAt: () => NOW - H }))), []);
  assert.deepStrictEqual(lists(buildProspects(base({ likers: [liker('fake_a')], lastOutAt: () => NOW - 300 * DAY }))), []);
  assert.strictEqual(lists(buildProspects(base({ likers: [liker('fake_a')] }))).length, 1);
  const nf = { username: 'fake_n', full_name: '', first_seen: NOW - DAY };
  assert.deepStrictEqual(lists(buildProspects(base({ newFollowers: [nf], lastOutAt: () => NOW - H }))), [], 'a DM after the follow = welcomed');
});

test('an outbound on the Welcome day does not drop a killshot-ready engager; a later one does', () => {
  const o = { likers: [liker('fake_w', { follows: true, first_seen: NOW - 6 * DAY })], sends: [send('fake_w', 'welcome', '2026-12-04 10:00')] };
  assert.strictEqual(lists(buildProspects(base({ ...o, lastOutAt: () => Date.UTC(2026, 11, 4, 10, 5) }))).length, 1);
  assert.deepStrictEqual(lists(buildProspects(base({ ...o, lastOutAt: () => NOW - H }))), []);
});

test('posts older than 14 days and followers first seen 8 days ago are ignored', () => {
  const rows = buildProspects(base({
    posts: [{ ...posts[0], posted_at: '2026-11-25 19:00' }],
    likers: [liker('fake_a')],
    newFollowers: [{ username: 'fake_n', full_name: '', first_seen: NOW - 8 * DAY }],
  }));
  assert.deepStrictEqual(rows, []);
});

test('likers of a post not in the posts list are ignored', () => {
  assert.deepStrictEqual(buildProspects(base({ likers: [liker('fake_a', { shortcode: 'DxGone' })] })), []);
});

test('handles are normalised: \'@Fake_User\' and \'fake_user\' are one person', () => {
  const p = [{ ...posts[0], commenters: [{ username: '@Fake_User', ts: NOW - H }] }];
  const rows = buildProspects(base({ posts: p, likers: [liker('fake_user')] }));
  assert.deepStrictEqual(rows.map((r) => r.handle), ['fake_user']);
});

test('caps: 200 engagers -> 150 kept, 120 new followers -> 100 kept, ordering as specified', () => {
  const likers = Array.from({ length: 200 }, (_, i) => liker('fake_l' + i, { first_seen: NOW - i * 60000 }));
  const newFollowers = Array.from({ length: 120 }, (_, i) => ({ username: 'fake_f' + i, full_name: '', first_seen: NOW - i * 60000 }));
  const rows = buildProspects(base({ likers, newFollowers }));
  const f = rows.filter((r) => r.section === 'followers');
  const e = rows.filter((r) => r.section === 'engagers');
  assert.strictEqual(f.length, 100);
  assert.strictEqual(e.length, 150);
  assert.strictEqual(f[0].handle, 'fake_f0');
  assert.strictEqual(e[0].handle, 'fake_l0');
  assert.strictEqual(e[149].handle, 'fake_l149');
  assert.strictEqual(rows.findIndex((r) => r.section === 'engagers'), 100, 'followers first');
});

test('sent today (Edgar 2026-12-07): someone taken off by a message she sent today is a "sent" row, welcome or killshot, so the card counts it at once', () => {
  const nf = { username: 'fake_n', full_name: '', first_seen: NOW - DAY };
  const todayOut = (h) => (h === 'fake_old_out' ? NOW - 2 * DAY : NOW - H);
  const rows = buildProspects(base({
    newFollowers: [nf],
    likers: [liker('fake_l', { first_seen: NOW - 3 * H }), liker('fake_w', { follows: true, first_seen: NOW - 6 * DAY }), liker('fake_old_out', { first_seen: NOW - 3 * DAY })],
    sends: [send('fake_w', 'welcome', '2026-12-04 10:00')],
    lastOutAt: todayOut,
  }));
  const sent = rows.filter((r) => r.section === 'sent').map((r) => [r.handle, r.action]).sort();
  assert.deepStrictEqual(sent, [['fake_l', 'killshot'], ['fake_n', 'welcome'], ['fake_w', 'killshot']]);
  assert.ok(!rows.some((r) => r.section !== 'sent'), 'nobody left on the lists; a message 2 days ago is not "sent today"');
});

test('welcomed swipe (dashboard): off New followers for good; liking a post later makes a Killshot, never a follower again', () => {
  const nf = [{ username: 'fake_w', full_name: 'Fake W', first_seen: NOW - DAY }];
  assert.ok(lists(buildProspects(base({ newFollowers: nf }))).some((r) => r.section === 'followers' && r.handle === 'fake_w'));
  const welcomed = new Map([['Fake_W', NOW - 2 * H]]);
  const rows = lists(buildProspects(base({ newFollowers: nf, welcomed, likers: [liker('fake_w', { follows: true })] })));
  assert.ok(!rows.some((r) => r.section === 'followers'), 'not back on New followers');
  const k = rows.find((r) => r.handle === 'fake_w');
  assert.strictEqual(k.section, 'engagers');
  assert.strictEqual(k.from, '2026-12-13', 'a Killshot 3 days after the swipe');
  assert.ok(!buildProspects(base({ newFollowers: nf, welcomed })).some((r) => r.section === 'sent'), 'never counted as sent');
});

test('byPost (Edgar 2026-12-11): per post, the Post Engagers listed now; not the followers, the excluded or the Killshot-sent', () => {
  const rows = buildProspects(base({
    likers: [liker('fake_a'), liker('fake_b'), liker('fake_c'), liker('fake_d'), liker('fake_e', { follows: true })],
    posts: [{ ...posts[0], commenters: [{ username: 'fake_a', ts: NOW - H }] }, { post_id: '3', shortcode: 'DxC', posted_at: '2026-12-09 19:00', title: 'Other', commenters: [{ username: 'fake_a', ts: NOW - H }] }],
    sends: [send('fake_b', 'killshot', '2026-12-09 10:00')],
    isExcluded: (h) => ({ excluded: h === 'fake_c', reason: '' }),
    lastOutAt: (h) => (h === 'fake_d' ? NOW - 3 * DAY : null),
  }));
  assert.deepStrictEqual(rows.byPost, { DxA: ['fake_a'], DxC: ['fake_a'] });
  assert.ok(!Object.keys(rows).includes('byPost'), 'not a row');
});
