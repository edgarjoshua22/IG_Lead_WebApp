// Phase 9: the followers / likers store and planner (01_capture/instagram/reader/engage.js). Invented usernames only.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const E = require('../01_capture/instagram/reader/engage.js');

const MIN = 60000;
const HOUR = 60 * MIN;
const NOW = Date.UTC(2026, 11, 5, 12, 0, 0); // Dublin 12:00
const u = (...names) => names.map((n) => ({ username: n, full_name: n.toUpperCase() }));
const OWNER = E.FOLLOWERS_TARGET;
const posts = [
  { shortcode: 'DxNew0001', posted_at: '2026-12-04 19:00' },
  { shortcode: 'DxOld0002', posted_at: '2026-11-28 19:00' },
  { shortcode: 'DxGone003', posted_at: '2026-11-10 19:00' }, // older than 14 days
];
const followersVisit = (st, at, users, source = 'nav') => {
  E.acted(st, source === 'nav' ? 'followers' : 'escroll', OWNER, at);
  return E.mergePeople(st, { list: 'followers', users, source }, at + 5000);
};

test('first followers capture (Edgar 2026-12-06): its first reply (the newest, ~12) counts as new; scrolls after it are baseline', () => {
  const st = E.emptyState();
  followersVisit(st, NOW, u('fake_a', 'fake_b'));
  assert.ok(Number.isFinite(st.followers.baselineAt));
  assert.deepStrictEqual(E.listsFor(st, NOW).newFollowers.map((x) => x.username).sort(), ['fake_a', 'fake_b']);
  assert.deepStrictEqual([...E.listsFor(st, NOW).followerSet].sort(), ['fake_a', 'fake_b']);
  assert.notStrictEqual(E.nextEngage(st, posts, NOW + MIN).action, 'escroll', 'the Notifications page shows them all: no scroll');
  followersVisit(st, NOW + 2 * MIN, u('fake_c'), 'scroll');
  assert.deepStrictEqual(E.listsFor(st, NOW + 3 * MIN).newFollowers.map((x) => x.username).sort(), ['fake_a', 'fake_b'], 'a scroll in the baseline visit is baseline');
});

test('a followers reply outside the reader visit before any baseline marks nobody new', () => {
  const st = E.emptyState();
  E.mergePeople(st, { list: 'followers', users: u('fake_x'), source: 'nav' }, NOW);
  assert.deepStrictEqual(E.listsFor(st, NOW).newFollowers, []);
});

test('after baseline: three unknown users above a known one are new; unknown users below it are not; the visit then ends', () => {
  const st = E.emptyState();
  E.mergePeople(st, { list: 'followers', users: u('fake_a', 'fake_b'), source: 'nav' }, NOW - 3 * HOUR); // an earlier baseline
  followersVisit(st, NOW, u('new_1', 'new_2', 'new_3', 'fake_a', 'older_x'));
  const l = E.listsFor(st, NOW + MIN);
  assert.deepStrictEqual(l.newFollowers.map((x) => x.username), ['new_1', 'new_2', 'new_3']);
  assert.deepStrictEqual(l.newFollowers[0], { username: 'new_1', full_name: 'NEW_1', first_seen: NOW + 5000 });
  assert.ok(l.followerSet.has('older_x'));
  assert.notDeepStrictEqual(E.nextEngage(st, posts, NOW + MIN), { action: 'escroll', target: OWNER });
  assert.deepStrictEqual(E.listsFor(st, NOW + 8 * 24 * HOUR).newFollowers, [], 'new for 7 days only');
});

test('likers stop at 200 per post; likers carry follows; posts older than 14 days drop out', () => {
  const st = E.emptyState();
  E.acted(st, 'likers', 'DxNew0001', NOW);
  const many = Array.from({ length: 100 }, (_, i) => ({ username: `liker_${i}`, full_name: '', follows: i === 0 }));
  E.mergePeople(st, { list: 'likers', shortcode: 'DxNew0001', users: many, source: 'nav' }, NOW);
  E.mergePeople(st, { list: 'likers', shortcode: 'DxNew0001', users: many.map((x) => ({ ...x, username: x.username + 'b' })), source: 'nav' }, NOW);
  E.mergePeople(st, { list: 'likers', shortcode: 'DxNew0001', users: u('one_more'), source: 'nav' }, NOW);
  assert.strictEqual(Object.keys(st.posts.DxNew0001.likers).length, 200);
  assert.strictEqual(st.posts.DxNew0001.full, true);
  const l = E.listsFor(st, NOW);
  assert.strictEqual(l.likers.length, 200);
  assert.deepStrictEqual(l.likers.find((x) => x.username === 'liker_0'), { username: 'liker_0', full_name: '', shortcode: 'DxNew0001', first_seen: NOW, follows: true });
  E.acted(st, 'likers', 'DxGone003', NOW);
  E.mergePeople(st, { list: 'likers', shortcode: 'DxGone003', users: u('stale_1'), source: 'nav' }, NOW);
  st.posts.DxGone003.postedAt = Date.UTC(2026, 10, 10);
  assert.ok(!E.listsFor(st, NOW).likers.some((x) => x.shortcode === 'DxGone003'));
});

test('nextEngage order: followers every 30 min (Edgar 2026-12-10), likers every 30 min (no escroll: Notifications shows them all), then newest unvisited post (Edgar 2026-12-06) ', () => {
  const st = E.emptyState();
  assert.deepStrictEqual(E.nextEngage(st, posts, NOW), { action: 'followers', target: OWNER }, 'no baseline yet');
  followersVisit(st, NOW, u('fake_a'));
  const p = E.nextEngage(st, posts, NOW + 2 * MIN);
  assert.deepStrictEqual(p, { action: 'likers', target: 'DxNew0001' }, 'then the newest post');
  E.acted(st, 'likers', 'DxNew0001', NOW + 2 * MIN);
  E.mergePeople(st, { list: 'likers', shortcode: 'DxNew0001', users: u('l1'), source: 'nav' }, NOW + 2 * MIN);
  assert.deepStrictEqual(E.nextEngage(st, posts, NOW + 3 * MIN), { action: 'likers', target: 'DxOld0002' });
  E.acted(st, 'likers', 'DxOld0002', NOW + 3 * MIN);
  E.mergePeople(st, { list: 'likers', shortcode: 'DxOld0002', users: u('l2'), source: 'nav' }, NOW + 3 * MIN);
  assert.strictEqual(E.nextEngage(st, posts, NOW + 4 * MIN), null, 'all visited, followers not due, the 14+ day post never');
  assert.strictEqual(E.nextEngage(st, posts, NOW + 29 * MIN), null, 'followers not due before 30 min');
  assert.deepStrictEqual(E.nextEngage(st, posts, NOW + 31 * MIN), { action: 'followers', target: OWNER }, 'the 30 min backstop');
});

test('a target that jams twice is skipped for the rest of the Dublin day, one warn; next day it is tried again', () => {
  const st = E.emptyState();
  st.followers.baselineAt = NOW - HOUR; st.followers.lastVisitAt = NOW;
  const warns = [];
  E.acted(st, 'likers', 'DxNew0001', NOW);
  assert.strictEqual(E.checkJam(st, NOW + 10000), null, 'too soon to call it');
  assert.strictEqual(E.checkJam(st, NOW + MIN), null, 'first miss: retried');
  assert.deepStrictEqual(E.nextEngage(st, posts, NOW + MIN), { action: 'likers', target: 'DxNew0001' });
  E.acted(st, 'likers', 'DxNew0001', NOW + 2 * MIN);
  warns.push(E.checkJam(st, NOW + 3 * MIN));
  assert.deepStrictEqual(warns, ['engage jam likers']);
  assert.deepStrictEqual(E.nextEngage(st, posts, NOW + 4 * MIN), { action: 'likers', target: 'DxOld0002' });
  assert.strictEqual(E.checkJam(st, NOW + 5 * MIN), null, 'no visit open');
  st.followers.lastVisitAt = NOW + 24 * HOUR;
  assert.deepStrictEqual(E.nextEngage(st, posts, NOW + 24 * HOUR).target, 'DxNew0001');
});

test('an escroll that brings nothing ends the visit without a jam', () => {
  const st = E.emptyState();
  followersVisit(st, NOW, u('fake_a'));
  E.acted(st, 'escroll', OWNER, NOW + MIN);
  assert.strictEqual(E.checkJam(st, NOW + 2 * MIN), null);
  assert.strictEqual(st.visit, null);
});

test('validPeople: usernames, list, shortcode and size are checked; full_name is cut to 60', () => {
  const ok = E.validPeople({ list: 'likers', shortcode: 'DxNew0001', source: 'nav', users: [{ username: 'a.b_c9', full_name: 'x'.repeat(80), follows: true }] });
  assert.strictEqual(ok.users[0].full_name.length, 60);
  assert.strictEqual(ok.users[0].follows, true);
  for (const bad of [
    { list: 'followers', source: 'nav', users: [{ username: 'Bad Name' }] },
    { list: 'followers', source: 'nav', users: [{ username: 'x'.repeat(31) }] },
    { list: 'others', source: 'nav', users: [] },
    { list: 'likers', source: 'nav', users: [] },
    { list: 'followers', source: 'hack', users: [] },
    { list: 'followers', source: 'nav', users: Array.from({ length: 101 }, (_, i) => ({ username: `u${i}` })) },
    null,
  ]) assert.strictEqual(E.validPeople(bad), null, JSON.stringify(bad).slice(0, 80));
});

test('load/save round-trip; a missing or corrupt file starts empty', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engage-'));
  try {
    const f = path.join(dir, 'engage.json');
    assert.deepStrictEqual(E.load(f), E.emptyState());
    const st = E.emptyState();
    followersVisit(st, NOW, u('fake_a'));
    E.save(f, st);
    assert.deepStrictEqual(E.load(f), JSON.parse(JSON.stringify(st)));
    fs.writeFileSync(f, '{bad');
    assert.deepStrictEqual(E.load(f), E.emptyState());
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('C1: an inbox action between a followers page and its escroll ends the visit; a stale visit never blocks reading', () => {
  const st = E.emptyState();
  followersVisit(st, NOW, u('fake_a'));
  assert.ok(st.visit);
  E.acted(st, 'reload', '', NOW + 2 * MIN);
  assert.strictEqual(st.visit, null);
  assert.notStrictEqual(E.nextEngage(st, posts, NOW + 3 * MIN).action, 'escroll');
  // backstop: a fresh visit left open (no inbox event seen) expires after 30 min
  const s2 = E.emptyState();
  followersVisit(s2, NOW, u('fake_a'));
  assert.notStrictEqual((E.nextEngage(s2, posts, NOW + 31 * MIN) || {}).action, 'escroll');
  assert.notStrictEqual((E.nextEngage(s2, posts, NOW + 72 * 60 * MIN) || {}).action, 'escroll');
});

test('I1: a followers reply with no reader visit open marks nobody new', () => {
  const st = E.emptyState();
  E.mergePeople(st, { list: 'followers', users: u('fake_a'), source: 'nav' }, NOW - 3 * HOUR); // an earlier baseline
  E.mergePeople(st, { list: 'followers', users: u('deep_1', 'deep_2'), source: 'scroll' }, NOW);
  assert.deepStrictEqual(E.listsFor(st, NOW).newFollowers, []);
  assert.ok(E.listsFor(st, NOW).followerSet.has('deep_1'));
  // and a followers visit that went stale (> 10 min) counts as none
  E.acted(st, 'followers', OWNER, NOW);
  E.mergePeople(st, { list: 'followers', users: u('late_1'), source: 'nav' }, NOW + 11 * MIN);
  assert.deepStrictEqual(E.listsFor(st, NOW + 12 * MIN).newFollowers, []);
});

test('forceFollowers (Sync): followers become due now, unless the last visit was under 10 min ago', () => {
  const st = E.emptyState();
  st.followers.baselineAt = NOW - HOUR; st.followers.lastVisitAt = NOW - 15 * MIN;
  assert.notDeepStrictEqual(E.nextEngage(st, [], NOW), { action: 'followers', target: OWNER });
  E.forceFollowers(st, NOW);
  assert.deepStrictEqual(E.nextEngage(st, [], NOW), { action: 'followers', target: OWNER });
  const st2 = E.emptyState();
  st2.followers.baselineAt = NOW - HOUR; st2.followers.lastVisitAt = NOW - 5 * MIN;
  E.forceFollowers(st2, NOW);
  assert.strictEqual(E.nextEngage(st2, [], NOW), null, 'too soon: Instagram is not hit again');
});

test('forceFollowers (Sync) also makes recent posts likers due, unless read under 10 min ago', () => {
  const st = E.emptyState();
  st.followers.baselineAt = NOW - HOUR; st.followers.lastVisitAt = NOW - 5 * MIN;
  st.posts.DxNew0001 = { likers: {}, lastVisitAt: NOW - 20 * MIN, full: false, postedAt: null };
  st.posts.DxOld0002 = { likers: {}, lastVisitAt: NOW - 5 * MIN, full: false, postedAt: null };
  E.forceFollowers(st, NOW);
  assert.strictEqual(st.posts.DxNew0001.lastVisitAt, 0);
  assert.strictEqual(st.posts.DxOld0002.lastVisitAt, NOW - 5 * MIN);
});

test('Notifications rows (Edgar 2026-12-06): someone she already follows back (follows: true) is never new, and drops out if she follows back later', () => {
  const st = E.emptyState();
  E.mergePeople(st, { list: 'followers', users: u('fake_old'), source: 'nav' }, NOW - 3 * HOUR); // baseline
  followersVisit(st, NOW, [{ username: 'fake_new', full_name: '' }, { username: 'fake_mutual', full_name: '', follows: true }, { username: 'fake_old', full_name: '' }]);
  assert.deepStrictEqual(E.listsFor(st, NOW + MIN).newFollowers.map((x) => x.username), ['fake_new']);
  followersVisit(st, NOW + 40 * MIN, [{ username: 'fake_new', full_name: '', follows: true }]);
  assert.deepStrictEqual(E.listsFor(st, NOW + 41 * MIN).newFollowers, []);
});

test('Follows pane rows (Edgar 2026-12-06): followed_at sets when they followed; Follow Back within 7 days = new, Following never', () => {
  const st = E.emptyState();
  E.mergePeople(st, { list: 'followers', users: u('fake_known'), source: 'nav' }, NOW - 3 * HOUR); // an earlier read
  followersVisit(st, NOW, [
    { username: 'fake_new', full_name: '', follows: false, followed_at: NOW - 12 * HOUR },
    { username: 'fake_mutual', full_name: '', follows: true, followed_at: NOW - 6 * 24 * HOUR },
    { username: 'fake_known', full_name: '', follows: false, followed_at: NOW - 24 * HOUR },
    { username: 'fake_old', full_name: '', follows: false, followed_at: NOW - 9 * 24 * HOUR },
  ]);
  assert.deepStrictEqual(E.listsFor(st, NOW).newFollowers.map((x) => [x.username, x.first_seen]),
    [['fake_new', NOW - 12 * HOUR], ['fake_known', NOW - 24 * HOUR]], 'order newest first; older than 7 days drops out');
  followersVisit(st, NOW + HOUR, [{ username: 'fake_new', full_name: '', follows: true, followed_at: NOW - 13 * HOUR }]);
  assert.deepStrictEqual(E.listsFor(st, NOW + HOUR).newFollowers.map((x) => x.username), ['fake_known'], 'she followed back');
});

test('a profile picture: only an Instagram CDN https link is kept; the newest one reaches listsFor', () => {
  const CDN = 'https://scontent-fake.cdninstagram.com/v/a.jpg';
  const ok = E.validPeople({ list: 'likers', shortcode: 'DxNew0001', source: 'nav', users: [
    { username: 'a_b', pic: CDN }, { username: 'c_d', pic: 'https://evil.example/x.jpg' }, { username: 'e_f', pic: 'http://x.cdninstagram.com/a' }, { username: 'g_h', pic: CDN + 'x'.repeat(1000) }] });
  assert.deepStrictEqual(ok.users.map((x) => x.pic), [CDN, undefined, undefined, undefined]);
  const st = E.emptyState();
  E.mergePeople(st, { list: 'likers', shortcode: 'DxNew0001', users: [{ username: 'a_b', full_name: '', pic: CDN }] }, NOW);
  E.mergePeople(st, { list: 'likers', shortcode: 'DxNew0001', users: [{ username: 'a_b', full_name: '', pic: CDN + '?new' }] }, NOW);
  E.mergePeople(st, { list: 'followers', users: [{ username: 'n_f', full_name: '', followed_at: NOW - HOUR, pic: CDN }] }, NOW);
  E.mergePeople(st, { list: 'followers', users: [{ username: 'n_f', full_name: '', followed_at: NOW - HOUR }] }, NOW);
  const l = E.listsFor(st, NOW);
  assert.strictEqual(l.likers.find((x) => x.username === 'a_b').pic, CDN + '?new');
  assert.strictEqual(l.newFollowers.find((x) => x.username === 'n_f').pic, CDN, 'a row without a picture keeps the old one');
});

test('a followers open that jams is never given up for the day: one warn, then a retry every 30 min or at once on a follower-count rise', () => {
  const st = E.emptyState();
  st.followers.baselineAt = NOW - HOUR; st.followers.lastVisitAt = NOW - HOUR; st.followers.count = 100;
  const warns = [];
  for (const t of [0, 2, 40, 80]) {
    assert.deepStrictEqual(E.nextEngage(st, [], NOW + t * MIN), { action: 'followers', target: OWNER }, `due at ${t} min`);
    E.acted(st, 'followers', OWNER, NOW + t * MIN);
    warns.push(E.checkJam(st, NOW + (t + 1) * MIN));
  }
  assert.deepStrictEqual(warns, [null, 'engage jam followers', null, null]);
  assert.strictEqual(E.nextEngage(st, [], NOW + 90 * MIN), null, 'waits 30 min after a miss');
  assert.strictEqual(E.followerCount(st, 101, NOW + 91 * MIN), true);
  assert.deepStrictEqual(E.nextEngage(st, [], NOW + 91 * MIN), { action: 'followers', target: OWNER }, 'a new follower: tried at once');
  E.acted(st, 'followers', OWNER, NOW + 91 * MIN);
  E.mergePeople(st, { list: 'followers', users: [{ username: 'n_f', full_name: '', followed_at: NOW }] }, NOW + 91 * MIN);
  assert.strictEqual(st.followers.retryAt, null);
});

test('validPeople keeps a numeric followed_at only', () => {
  const ok = E.validPeople({ list: 'followers', source: 'nav', users: [{ username: 'a_b', followed_at: NOW }, { username: 'c_d', followed_at: 'x' }] });
  assert.strictEqual(ok.users[0].followed_at, NOW);
  assert.strictEqual('followed_at' in ok.users[1], false);
});

test('followerCount: a rise makes the followers list due, a fall or the first count does not', () => {
  const st = E.emptyState();
  st.followers.baselineAt = NOW - HOUR; st.followers.lastVisitAt = NOW;
  assert.equal(E.followerCount(st, 500, NOW + MIN), false); // first count only remembered
  assert.equal(E.followerCount(st, 499, NOW + 2 * MIN), false); // unfollow
  assert.equal(E.followerCount(st, 501, NOW + 5 * MIN), false); // rise right after a read: asks again next check
  assert.equal(st.followers.count, 499);
  assert.equal(E.nextEngage(st, [], NOW + 15 * MIN), null, 'not due without a rise');
  assert.equal(E.followerCount(st, 501, NOW + 15 * MIN), true);
  assert.equal(E.nextEngage(st, [], NOW + 15 * MIN).action, 'followers');
  assert.equal(E.followerCount(st, 'x', NOW + 16 * MIN), false);
});

test("likeCounts: a rise makes that post's likers due; first count, a fall and a rise right after a read do not", () => {
  const st = E.emptyState();
  st.followers.baselineAt = NOW - HOUR; st.followers.lastVisitAt = NOW;
  const recent = [{ shortcode: 'DxNew0001', posted_at: '2026-12-04 10:00', likes: 40 }, { shortcode: 'DxOld0002', posted_at: '2026-12-03 10:00', likes: 90 }];
  assert.deepStrictEqual(E.likeCounts(st, recent, NOW), []);
  for (const sc of ['DxNew0001', 'DxOld0002']) { E.acted(st, 'likers', sc, NOW); E.mergePeople(st, { list: 'likers', shortcode: sc, users: u('l1'), source: 'nav' }, NOW); }
  assert.strictEqual(E.nextEngage(st, recent, NOW + 5 * MIN), null);
  assert.deepStrictEqual(E.likeCounts(st, [{ shortcode: 'DxOld0002', likes: 91 }], NOW + 5 * MIN), [], 'read 5 min ago: next check');
  assert.deepStrictEqual(E.likeCounts(st, [{ shortcode: 'DxNew0001', likes: 39 }, { shortcode: 'DxOld0002', likes: 91 }, { shortcode: 'bad!', likes: 5 }, { shortcode: 'DxNew0001', likes: null }], NOW + 12 * MIN), ['DxOld0002']);
  assert.deepStrictEqual(E.nextEngage(st, recent, NOW + 12 * MIN), { action: 'likers', target: 'DxOld0002' });
});

test('the routine likers pass reads only the 5 newest posts', () => {
  const st = E.emptyState();
  st.followers.baselineAt = NOW - HOUR; st.followers.lastVisitAt = NOW;
  const recent = [1, 2, 3, 4, 5, 6].map((d) => ({ shortcode: `DxPost000${d}`, posted_at: `2026-11-2${9 - d} 10:00` }));
  const seen = [];
  for (let i = 0; i < 7; i++) {
    const a = E.nextEngage(st, recent, NOW + i * MIN);
    if (!a) break;
    seen.push(a.target);
    E.acted(st, 'likers', a.target, NOW + i * MIN);
    E.mergePeople(st, { list: 'likers', shortcode: a.target, users: u('x' + i), source: 'nav' }, NOW + i * MIN);
  }
  assert.strictEqual(seen.length, 5);
  assert.ok(!seen.includes('DxPost0006'), 'the 6th newest is left out');
});

test('a capture that lands before the action event is not a jam', () => {
  const st = E.emptyState();
  st.followers.baselineAt = NOW - HOUR; st.followers.lastVisitAt = NOW;
  E.mergePeople(st, { list: 'likers', shortcode: 'DxNew0001', users: u('l1'), source: 'nav' }, NOW);
  E.acted(st, 'likers', 'DxNew0001', NOW + 2000);
  assert.strictEqual(E.checkJam(st, NOW + MIN), null);
  assert.deepStrictEqual(st.jams, {});
  // another post's capture does not count for this one
  E.acted(st, 'likers', 'DxOld0002', NOW + 2 * MIN);
  E.checkJam(st, NOW + 3 * MIN);
  assert.deepStrictEqual(st.jams, { 'likers:DxOld0002': 1 });
});

test('forceRead (Edgar 2026-12-11, Health "Read now"): the asked list goes first, even read minutes ago or skipped; done once opened', () => {
  const st = E.emptyState();
  followersVisit(st, NOW - 5 * MIN, u('fake_a'));
  st.visit = null;
  st.skip.targets.push('DxOld0002');
  assert.notDeepStrictEqual(E.nextEngage(st, posts, NOW), { action: 'likers', target: 'DxOld0002', forced: true });
  E.forceRead(st, 'DxOld0002', NOW);
  assert.deepStrictEqual(E.nextEngage(st, posts, NOW), { action: 'likers', target: 'DxOld0002', forced: true });
  assert.ok(!st.skip.targets.includes('DxOld0002'), 'a jam earlier today no longer blocks it');
  E.acted(st, 'likers', 'DxOld0002', NOW + MIN);
  assert.strictEqual(st.force, null, 'opened: the request is done');
  E.forceRead(st, OWNER, NOW + 2 * MIN);
  st.visit = null;
  assert.deepStrictEqual(E.nextEngage(st, posts, NOW + 2 * MIN), { action: 'followers', target: OWNER, forced: true });
  assert.notDeepStrictEqual(E.nextEngage(st, posts, NOW + 40 * MIN), { action: 'followers', target: OWNER, forced: true }, 'a request not taken in 30 min lapses');
});

test('forceRun (Edgar 2026-12-11): asked -> reading when opened -> done with how many people; a failed open, an unanswered ask', () => {
  const st = E.emptyState();
  E.forceRead(st, 'DxNew0001', NOW, 1234);
  assert.deepStrictEqual([st.forceRun.state, st.forceRun.req], ['asked', 1234]);
  E.acted(st, 'likers', 'DxNew0001', NOW + MIN);
  assert.strictEqual(st.forceRun.state, 'reading');
  E.mergePeople(st, { list: 'likers', shortcode: 'DxOld0002', users: u('fake_x') }, NOW + MIN + 1000);
  assert.strictEqual(st.forceRun.state, 'reading', 'another post\'s list is not it');
  E.mergePeople(st, { list: 'likers', shortcode: 'DxNew0001', users: u('fake_a', 'fake_b') }, NOW + MIN + 2000);
  assert.deepStrictEqual([st.forceRun.state, st.forceRun.n], ['done', 2]);
  E.forceRead(st, 'DxOld0002', NOW + 5 * MIN, 99);
  E.acted(st, 'likers', 'DxOld0002', NOW + 6 * MIN);
  E.checkJam(st, NOW + 20 * MIN);
  assert.strictEqual(st.forceRun.state, 'failed', 'opened but nothing came');
  E.forceRead(st, E.FOLLOWERS_TARGET, NOW + 21 * MIN, 100);
  st.visit = { kind: 'likers', target: 'DxNew0001', awaiting: true, at: NOW + 21 * MIN, scrolls: 0 };
  E.nextEngage(st, posts, NOW + 60 * MIN);
  assert.strictEqual(st.forceRun.state, 'lapsed');
});
