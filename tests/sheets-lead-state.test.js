'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const S = require('../03_sheet/sheets/schema');
const { buildLeadState, syncLeadState } = require('../03_sheet/sheets/lead-state');
const { createFakeSheet } = require('./helpers/fake-sheet');

const NOW = Date.parse('2026-12-02T12:00:00Z'); // Dublin 12:00 (GMT)
const D = 86400000;
const iso = (ms) => new Date(ms).toISOString();
const none = () => ({ excluded: false });

function tickets(list) {
  const header = S.TICKET_COLUMNS.slice();
  return { header, rows: list.map((t) => header.map((h) => (t[h] === undefined ? '' : t[h]))) };
}
// Synthetic transcripts only (no real people).
const MSGS = {
  lead_a: [
    { sender: 'lead', text: 'first', ts: iso(NOW - 3 * D), display_name: 'Alpha One' },
    { sender: 'Coach', text: 'reply one', ts: iso(NOW - 2 * D) },
    { sender: 'lead', text: 'x'.repeat(300), ts: iso(NOW - 1 * D), display_name: 'Alpha One' },
    { sender: 'Coach', text: 'reply two', ts: iso(NOW - 1000) },
  ],
  lead_old: [{ sender: 'lead', text: 'ancient', ts: iso(NOW - 40 * D), display_name: 'Old' }],
  lead_ex: [{ sender: 'lead', text: 'hidden', ts: iso(NOW - D), display_name: 'Ex' }],
  lead_unc: [{ sender: 'lead', text: 'unclear one', ts: iso(NOW - D), display_name: 'Un' }],
  lead_bad: [{ sender: 'lead', text: 'no date', ts: 'yesterday' }],
};
const readMessages = (h) => MSGS[h] || [];
const T = tickets([{ handle: 'lead_a' }, { handle: 'lead_old' }, { handle: 'lead_ex' }, { handle: 'lead_unc', gender: 'unclear' }, { handle: 'lead_bad' }, { handle: 'no_msgs' }, { handle: 'LEAD_A' }]);

test('buildLeadState: last sender and times per ticket, one row per handle, undated messages ignored', () => {
  const rows = buildLeadState({ tickets: T, readMessages, isExcluded: none, now: NOW });
  assert.deepStrictEqual(rows.map((r) => r.handle), ['lead_a', 'lead_old', 'lead_ex', 'lead_unc']);
  const a = rows[0];
  assert.strictEqual(a.last_sender, 'us');
  assert.strictEqual(a.last_msg_at, '2026-12-02 11:59:59');
  assert.strictEqual(a.last_in_at, '2026-12-01 12:00:00');
  assert.strictEqual(a.display_name, 'Alpha One');
});

test('buildLeadState: excerpt is the last 3 messages, newest first, 200 chars each', () => {
  const a = buildLeadState({ tickets: T, readMessages, isExcluded: none, now: NOW })[0];
  const ex = JSON.parse(a.excerpt_json);
  assert.deepStrictEqual(ex.map((m) => m.from), ['us', 'them', 'us']);
  assert.strictEqual(ex[0].text, 'reply two');
  assert.strictEqual(ex[1].text.length, 200);
});

test('buildLeadState: no excerpt for excluded, unclear or >30-day leads, or when everyone is excluded (fail-closed)', () => {
  const rows = buildLeadState({ tickets: T, readMessages, isExcluded: (h) => ({ excluded: h === 'lead_ex' }), now: NOW });
  const by = Object.fromEntries(rows.map((r) => [r.handle, r]));
  for (const h of ['lead_old', 'lead_ex', 'lead_unc']) assert.strictEqual(by[h].excerpt_json, '', h);
  const closed = buildLeadState({ tickets: T, readMessages, isExcluded: () => ({ excluded: true }), now: NOW });
  assert.ok(closed.every((r) => r.excerpt_json === ''));
});

function setup(following) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lead-state-'));
  const followingPath = path.join(dir, 'following.txt');
  if (following !== null) fs.writeFileSync(followingPath, following);
  const sheet = createFakeSheet({
    Exclude: [['handle', 'reason', 'added_on'], ['lead_ex', 'manual', '2026-11-01']],
    LeadState: [S.NEW_TABS.LeadState.slice()],
    Following: [S.NEW_TABS.Following.slice()],
    TodayList: [S.NEW_TABS.TodayList.slice()],
    PostStats: [S.NEW_TABS.PostStats.slice()],
    Prospects: [(S.NEW_TABS.Prospects || []).slice()],
    Config: [['SETTING', 'VALUE', 'NOTES'], ['lead_state_synced_at', '', '']],
  });
  const deps = { client: sheet.client, readMessages, followingPath, stateFile: path.join(dir, 'state.json'), loadTickets: async () => T, now: NOW };
  return { sheet, deps, dir };
}

test('syncLeadState writes both tabs once, then nothing while unchanged; the sync time is stamped every run', async () => {
  const { sheet, deps } = setup('someone_followed\n# comment\nlead_old\n');
  const r1 = await syncLeadState(deps);
  assert.deepStrictEqual([r1.leadWritten, r1.followingWritten, r1.leadRows], [true, true, 4]);
  assert.deepStrictEqual(sheet.rows('Following').slice(1).map((r) => r[0]), ['lead_old', 'someone_followed']);
  assert.strictEqual(sheet.rows('LeadState').length, 5);
  // lead_old is on the following list: excluded, so no excerpt; lead_ex is on Exclude
  const ls = Object.fromEntries(sheet.rows('LeadState').slice(1).map((r) => [r[0], r]));
  assert.strictEqual(ls.lead_old[6] || '', '');
  assert.strictEqual(ls.lead_ex[6] || '', '');
  assert.ok(String(ls.lead_a[6]).startsWith('['));
  // TodayList: lead_a wrote last as us 1 s ago -> not a follow-up yet (0 days, no due date); nothing else qualifies
  assert.strictEqual(r1.todayWritten, true);
  const r2 = await syncLeadState({ ...deps, now: NOW + 600000 });
  assert.deepStrictEqual([r2.leadWritten, r2.followingWritten, r2.todayWritten], [false, false, false]);
  const cfg = sheet.rows('Config').find((r) => r[0] === 'lead_state_synced_at');
  assert.strictEqual(cfg[1], '2026-12-02 12:10:00');
});

test('syncLeadState never empties Following: empty or unreadable list leaves the tab and publishes no excerpts', async () => {
  for (const content of ['\n# nothing\n', null]) {
    const { sheet, deps } = setup(content);
    sheet.rows('Following'); // header only
    const r = await syncLeadState(deps);
    assert.strictEqual(r.followingWritten, false);
    assert.strictEqual(r.followingSkipped, content === null ? 'unreadable' : 'empty');
    assert.ok(sheet.rows('LeadState').slice(1).every((row) => (row[6] || '') === ''), 'no excerpts when the list is unusable');
    assert.strictEqual(r.todayWritten, false);
    assert.strictEqual(sheet.rows('Config').find((x) => x[0] === 'lead_state_synced_at')[1], '', 'sync time not stamped');
  }
});

test('buildTodayList: the brief lists in order, with display name and excerpt for the dashboard', () => {
  const { buildTodayList, buildLeadState: bls } = require('../03_sheet/sheets/lead-state');
  const t = tickets([{ handle: 'lead_a' }, { handle: 'need_1' }, { handle: 'call_1', call_datetime: '2026-12-02 18:00' }, { handle: 'lead_ex' }]);
  const msgs = { ...MSGS, need_1: [{ sender: 'lead', text: 'hi', ts: iso(NOW - 2 * D), display_name: 'Nina B' }] };
  const isExcluded = (h) => ({ excluded: h === 'lead_ex' });
  const lastMsgs = {};
  const leadRows = bls({ tickets: t, readMessages: (h) => msgs[h] || [], isExcluded, now: NOW, lastMsgs });
  const rows = buildTodayList({ tickets: t, lastMsgs, isExcluded, now: NOW, leadRows });
  assert.deepStrictEqual(rows.map((r) => [r.section, r.handle, r.days, r.when, r.time]), [['needs', 'need_1', 2, '', ''], ['calls', 'call_1', '', 'today', '18:00']]);
  assert.strictEqual(rows[0].display_name, 'Nina B');
  assert.ok(rows[0].excerpt_json.startsWith('['));
  assert.strictEqual(rows[0].text, 'Nina (@need_1) - 2 days ago');
});

// ---- Phase 6b: Actions tab and the outcomes section ----------------------------------------------------------
test('buildTodayList: a Done lead is left out and passed calls with no outcome form the outcomes section', () => {
  const { buildTodayList, buildLeadState: bls } = require('../03_sheet/sheets/lead-state');
  const { latestActions } = require('../04_whatsapp/whatsapp/today-lists');
  const t = tickets([{ handle: 'need_1' }, { handle: 'need_2' }, { handle: 'past_call', stage: '6-Call Booked', call_datetime: '2026-11-30 10:00' }]);
  const msgs = {
    need_1: [{ sender: 'lead', text: 'hi', ts: iso(NOW - 2 * D), display_name: 'Nina B' }],
    need_2: [{ sender: 'lead', text: 'hi', ts: iso(NOW - 2 * D), display_name: 'Ola C' }],
  };
  const lastMsgs = {};
  const leadRows = bls({ tickets: t, readMessages: (h) => msgs[h] || [], isExcluded: none, now: NOW, lastMsgs });
  const actions = latestActions([S.NEW_TABS.Actions, ['2026-12-02 11:00:00', 'need_2', 'done', '', '', 'Coach']]);
  const rows = buildTodayList({ tickets: t, lastMsgs, isExcluded: none, now: NOW, leadRows, actions });
  assert.deepStrictEqual(rows.map((r) => [r.section, r.handle, r.when, r.time]), [['needs', 'need_1', '', ''], ['outcomes', 'past_call', '2026-11-30', '10:00']]);
});

test('syncLeadState reads the Actions tab; an unreadable Actions tab hides nobody and is logged', async () => {
  const { sheet, deps } = setup('someone_followed\n');
  const T2 = tickets([{ handle: 'lead_a' }, { handle: 'need_x' }]);
  const msgs = { ...MSGS, need_x: [{ sender: 'lead', text: 'hi', ts: iso(NOW - 2 * D), display_name: 'X' }] };
  const base = { ...deps, loadTickets: async () => T2, readMessages: (h) => msgs[h] || [] };
  // No Actions tab in the fake sheet -> read fails -> need_x stays; the failure is logged.
  const logs = [];
  await syncLeadState({ ...base, log: (l) => logs.push(l) });
  assert.ok(sheet.rows('TodayList').some((r) => r[1] === 'need_x'));
  assert.ok(logs.some((l) => /Actions not read/.test(l)), logs.join('|'));
  // With a Done row the lead leaves TodayList, and the Actions row count is stamped for the dashboard.
  sheet.rows('Config').push(['actions_seen_rows', '', '']);
  await syncLeadState({ ...base, now: NOW + 60000, loadActions: async () => ({ header: S.NEW_TABS.Actions, rows: [['2026-12-02 11:30:00', 'need_x', 'done', '', '', 'Coach']] }) });
  assert.ok(!sheet.rows('TodayList').some((r) => r[1] === 'need_x'));
  assert.strictEqual(sheet.rows('Config').find((r) => r[0] === 'actions_seen_rows')[1], 1);
});

test('syncLeadState publishes PostStats (then only when it changes); a failure is logged and the sync goes on', async () => {
  const { sheet, deps } = setup('someone_followed\n');
  const loadPostInputs = async () => ({ templates: [{ template_id: 'Post A', kind: 'killshot' }], sends: [{ handle: 'lead_a', template_id: 'Post A', kind: 'killshot', sent_at: '2026-11-29 09:00', match: 'full', reviewed_by: '' }] });
  const r1 = await syncLeadState({ ...deps, loadPostInputs });
  assert.deepStrictEqual([r1.postStatsRows, r1.postStatsWritten], [1, true]);
  const row = sheet.rows('PostStats')[1];
  assert.deepStrictEqual(row.slice(0, 6), ['Post A', 'killshot', 1, 1, 100, 0]); // lead_a wrote back after 11-29 09:00
  const r2 = await syncLeadState({ ...deps, loadPostInputs, now: NOW + 600000 });
  assert.strictEqual(r2.postStatsWritten, false);
  const logs = [];
  const r3 = await syncLeadState({ ...deps, loadPostInputs: async () => { throw new Error('boom'); }, log: (l) => logs.push(l), now: NOW + 1200000 });
  assert.strictEqual(r3.postStatsWritten, false);
  assert.ok(logs.some((l) => /PostStats not written \(boom\)/.test(l)));
  assert.strictEqual(sheet.rows('Config').find((x) => x[0] === 'lead_state_synced_at')[1], '2026-12-02 12:20:00');
});

// Phase 9: the Prospects tab (New followers / Post Engagers). Invented handles and titles.
function prospectsSetup(following = 'someone_followed\n') {
  const s = setup(following);
  const recentPostsPath = path.join(s.dir, 'recent-posts.json');
  fs.writeFileSync(recentPostsPath, JSON.stringify({ updated_at: NOW, posts: [{ post_id: '1', shortcode: 'DxA', posted_at: '2026-12-01 19:00', title: 'Protein swaps', commenters: [{ username: 'fake_commenter', ts: NOW - 3600000 }, { username: 'fake_killed', ts: NOW - 3600000 }] }] }));
  const loadPostInputs = async () => ({ templates: [], sends: [{ handle: 'fake_killed', template_id: 'K1', kind: 'killshot', sent_at: '2026-11-29 09:00', match: 'full', reviewed_by: '' }] });
  return { ...s, deps: { ...s.deps, loadPostInputs, recentPostsPath, engagePath: path.join(s.dir, 'engage.json') }, recentPostsPath };
}

test('P9: Prospects written from recent posts + Sends; rewritten only on change', async () => {
  const { sheet, deps } = prospectsSetup();
  const r1 = await syncLeadState(deps);
  assert.deepStrictEqual([r1.prospectRows, r1.prospectsWritten], [1, true]);
  const rows = sheet.rows('Prospects');
  assert.deepStrictEqual(rows[0], S.NEW_TABS.Prospects);
  assert.deepStrictEqual(rows[1].slice(0, 7), ['engagers', 'fake_commenter', '', '', 'killshot', '', 'commented on "Protein swaps"']);
  const r2 = await syncLeadState({ ...deps, now: NOW + 60000 });
  assert.strictEqual(r2.prospectsWritten, false);
});

test('P9: a Prospects tab without the later shortcode / posts columns is still written, without them', async () => {
  const { sheet, deps } = prospectsSetup();
  sheet.rows('Prospects')[0].splice(8);
  const r = await syncLeadState(deps);
  assert.strictEqual(r.prospectsWritten, true);
  assert.deepStrictEqual(sheet.rows('Prospects')[1].slice(0, 2), ['engagers', 'fake_commenter']);
});

test('P9: a Prospects tab with shortcode, posts but no pic column is still written with the first two', async () => {
  const { sheet, deps } = prospectsSetup();
  sheet.rows('Prospects')[0].splice(10);
  const r = await syncLeadState(deps);
  assert.strictEqual(r.prospectsWritten, true);
  assert.deepStrictEqual(sheet.rows('Prospects')[1].slice(8, 10), ['DxA', 1]);
});

test('P9: unusable following list -> Prospects not written', async () => {
  const { sheet, deps } = prospectsSetup('\n# nothing\n');
  const r = await syncLeadState(deps);
  assert.strictEqual(r.prospectsWritten, false);
  assert.strictEqual(sheet.rows('Prospects').length, 1);
});

test('P9: a broken recent-posts file -> Prospects written without engagers, sync still succeeds, log has no handles', async () => {
  const { sheet, deps, recentPostsPath } = prospectsSetup();
  fs.writeFileSync(recentPostsPath, '{not json');
  const logs = [];
  const r = await syncLeadState({ ...deps, log: (l) => logs.push(l) });
  assert.strictEqual(r.prospectRows, 0);
  assert.strictEqual(sheet.rows('Prospects').length, 1);
  assert.ok(logs.some((l) => /recent posts unreadable/.test(l)));
  assert.ok(logs.every((l) => !/fake_/.test(l)));
});

test('P9: an outbound message in the transcript after the comment takes the person off', async () => {
  const { deps } = prospectsSetup();
  const msgs = { fake_commenter: [{ sender: 'Coach', text: 'hi', ts: iso(NOW - 60000) }] };
  const r = await syncLeadState({ ...deps, readMessages: (h) => msgs[h] || readMessages(h) });
  assert.strictEqual(r.prospectRows, 0);
});

test('P9: the reader engage file feeds New followers and likers into Prospects', async () => {
  const E = require('../01_capture/instagram/reader/engage.js');
  const { sheet, deps } = prospectsSetup();
  const st = E.emptyState();
  E.mergePeople(st, { list: 'followers', users: [{ username: 'fake_old', full_name: '' }] }, NOW - 7200000); // an earlier baseline
  st.visit = null;
  E.acted(st, 'followers', E.FOLLOWERS_TARGET, NOW - 3600000);
  E.mergePeople(st, { list: 'followers', users: [{ username: 'fake_newf', full_name: 'Nora Fake' }, { username: 'fake_old' }] }, NOW - 3600000);
  E.acted(st, 'likers', 'DxA', NOW - 1800000);
  E.mergePeople(st, { list: 'likers', shortcode: 'DxA', users: [{ username: 'fake_liker', full_name: '', follows: false }] }, NOW - 1800000);
  E.save(deps.engagePath, st);
  await syncLeadState(deps);
  const rows = sheet.rows('Prospects').slice(1).map((r) => [r[0], r[1], r[4]]);
  assert.deepStrictEqual(rows.filter((r) => r[1] !== 'fake_commenter'), [['followers', 'fake_newf', 'welcome'], ['engagers', 'fake_liker', 'killshot']]);
});

test('leadsEngagement (Edgar 2026-12-11): a Killshot gets its post\'s Leads generated (ledger) and Available leads (listed now)', () => {
  const { leadsEngagement } = require('../03_sheet/sheets/lead-state');
  const templates = [{ template_id: 'K1', kind: 'killshot', post_id: '1' }, { template_id: 'K2', kind: 'killshot', post_id: '1' }, { template_id: 'W', kind: 'welcome', post_id: '' }, { template_id: 'K3', kind: 'killshot', post_id: '' }];
  const out = leadsEngagement(templates, [{ post_id: '1', shortcode: 'DxA' }], { DxA: ['a', 'b', 'c'] }, { DxA: ['c'] });
  assert.deepStrictEqual(out, { K1: { engaged: 3, qualified: 1, scanned_at: '' }, K2: { engaged: 3, qualified: 1, scanned_at: '' } });
});
