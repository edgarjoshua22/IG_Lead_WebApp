'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../03_sheet/sheets/schema');
const { buildWeeklyFacts, ExclusionsUnreadable, renderExcerpts, cutAsks } = require('../05_reports/reports/weekly-facts.js');

const NOW = Date.parse('2026-12-04T06:00:00Z'); // Fri 06:00 Dublin
const tk = (o) => { const r = S.TICKET_COLUMNS.map(() => ''); for (const [k, v] of Object.entries(o)) r[S.TICKET_COLUMNS.indexOf(k)] = v; return r; };
const tickets = (...objs) => ({ header: S.TICKET_COLUMNS.slice(), rows: objs.map(tk) });
const ACT_H = ['ts', 'handle', 'action', 'reason', 'note', 'by'];
const dc = (date, source, w, k = 0, c = 0, partial = 'no') => ({ date, source, welcome_dms: w, killshots: k, call_bookings: c, partial });
const msg = (sender, ts, text) => ({ sender, ts, text });

function input(o = {}) {
  const msgs = o.msgs || {
    anna: [msg('Coach', '2026-11-20T10:00:00Z', 'old hello'), msg('lead', '2026-12-01T19:00:00Z', 'How much is it?'), msg('Coach', '2026-12-02T09:00:00Z', 'It is 300 a month')],
    bea: [msg('Coach', '2026-11-29T18:00:00Z', 'Thanks for the follow'), msg('lead', '2026-11-29T18:30:00Z', '[liked a message]')],
    tw: [msg('lead', '2026-12-01T10:00:00Z', 'what a waste')],
  };
  return {
    weekEnd: '2026-12-03', now: NOW,
    dailyCounts: o.dailyCounts || [
      dc('2026-11-27', 'nightly', 10), dc('2026-11-28', 'nightly', 5, 0, 0, 'yes'), dc('2026-11-29', 'nightly', 20, 2),
      dc('2026-11-30', 'nightly', 15, 1, 1), dc('2026-12-01', 'nightly', 12), dc('2026-12-02', 'nightly', 8),
      dc('2026-12-03', 'end_shift', 9, 1),
      dc('2026-11-20', 'nightly', 30), dc('2026-11-26', 'nightly', 10),
    ],
    sends: o.sends || [
      ...Array.from({ length: 12 }, (_, i) => ({ send_id: 's' + i, sent_at: '2026-11-30 18:00:00', handle: i === 0 ? 'anna' : 'p' + i, template_id: 'ks1', kind: 'killshot', match: 'full', reviewed_by: '' })),
      { send_id: 'x', sent_at: '2026-11-30 18:00:00', handle: 'q', template_id: 'ks1', kind: 'killshot', match: 'partial', reviewed_by: '' },
    ],
    templates: o.templates || [{ template_id: 'ks1', kind: 'killshot' }],
    posts: o.posts,
    tickets: o.tickets || tickets(
      { handle: 'anna', stage: '4-Prequalifying', first_seen: '2026-11-20', call_datetime: '2026-12-08 11:00', last_sender: 'Coach' },
      { handle: 'bea', stage: '0-New', first_seen: '2026-11-29' },
      { handle: 'tw', stage: '3-Replied', first_seen: '2026-10-01', call_datetime: '2026-12-02 10:00' },
      { handle: 'cara', stage: '7-Call Done', call_datetime: '2026-12-01 12:00', call_booked_at: '2026-11-28 09:00' },
    ),
    excludeRows: o.excludeRows || [['tw', 'time_waster', '2026-12-02']],
    following: o.following === undefined ? ['someone_she_follows'] : o.following,
    actionsTab: { header: ACT_H, rows: [['2026-12-02 10:00:00', 'tw', 'outcome', 'time-waster', '', 'Coach'], ['2026-11-30 09:00:00', 'cara', 'done', '', '', 'Coach']] },
    transcripts: {
      handles: Object.keys(msgs),
      read: (h) => msgs[h] || [],
      meta: (h) => (o.meta && o.meta[h]) || { display_name: h === 'anna' ? 'Anna Byrne' : h, last_swept_at: '2026-12-04T05:30:00Z' },
    },
    lastAsks: 'Anna: nudge her',
  };
}

test('counts: nightly then end_shift, totals and shift totals', () => {
  const f = buildWeeklyFacts(input());
  assert.equal(f.week.label, 'Fri 27 Nov – Thu 3 Dec');
  assert.equal(f.days.find((d) => d.date === '2026-12-03').source, 'end_shift');
  assert.equal(f.totals.welcome_dms, 79);
  assert.equal(f.shift_totals.welcome_dms, 64); // Sun-Thu: 20+15+12+8+9
  assert.equal(f.totals.killshots, 4);
  assert.deepEqual(f.partial_days, ['2026-11-28']);
  assert.deepEqual(f.not_counted, []);
});

test('a missing day is listed as not counted and never summed as 0', () => {
  const f = buildWeeklyFacts(input({ dailyCounts: [dc('2026-11-27', 'nightly', 10)] }));
  assert.equal(f.not_counted.length, 6);
  assert.equal(f.totals.welcome_dms, 10);
  assert.equal(f.totals.days_counted, 1);
  assert.equal(f.days.find((d) => d.date === '2026-12-03').welcome_dms, null);
});

test('previous week totals come from the Fri-Thu before', () => {
  const f = buildWeeklyFacts(input());
  assert.equal(f.prev_totals.welcome_dms, 40);
  assert.equal(f.prev_totals.days_counted, 2);
});

test('templates: counted sends only, replies after the send, early signal under 30', () => {
  const f = buildWeeklyFacts(input());
  const t = f.templates.find((x) => x.template_id === 'ks1');
  assert.equal(t.sent, 12);
  assert.equal(t.replied, 1); // anna wrote back on Dec 1, after her Killshot on Nov 30
  assert.equal(t.early_signal, true);
});

test('excluded people are never named, but counted', () => {
  const f = buildWeeklyFacts(input());
  const named = JSON.stringify({ leads: f.leads, calls: f.calls, actions: f.actions });
  assert.ok(!named.includes('"tw"'), named);
  assert.ok(!renderExcerpts(f).includes('@tw'));
  assert.ok(f.excluded_count >= 1);
});

test('unreadable exclusion inputs stop the run', () => {
  assert.throws(() => buildWeeklyFacts(input({ following: null })), ExclusionsUnreadable);
  assert.throws(() => buildWeeklyFacts(input({ following: [] })), ExclusionsUnreadable);
  assert.throws(() => buildWeeklyFacts({ ...input(), excludeRows: null }), ExclusionsUnreadable);
});

test('people and volume: written replies separate from likes', () => {
  const f = buildWeeklyFacts(input());
  assert.equal(f.people.wrote_back, 2); // anna + tw (counts measure effort, exclusions only hide names)
  assert.equal(f.volume.in_reactions, 1);
  assert.equal(f.volume.out, 2);
  assert.equal(f.people.new_conversations, 2); // bea, tw first messages in the week
});

test('leads: wrote back, new, call events and taps, with reasons', () => {
  const f = buildWeeklyFacts(input());
  const anna = f.leads.find((l) => l.handle === 'anna');
  assert.equal(anna.name, 'Anna');
  assert.ok(anna.why.includes('wrote back'));
  assert.equal(anna.stale, false);
  assert.ok(f.leads.find((l) => l.handle === 'bea').why.includes('new'));
  assert.ok(f.leads.find((l) => l.handle === 'cara').why.includes('call held'));
});

test('calls: booked, held, next week, no outcome', () => {
  const f = buildWeeklyFacts(input());
  assert.deepEqual(f.calls.booked.map((c) => c.handle), ['cara']);
  assert.deepEqual(f.calls.held.map((c) => c.handle), ['cara']);
  assert.deepEqual(f.calls.next_week.map((c) => c.handle), ['anna']);
  assert.deepEqual(f.calls.no_outcome.map((c) => c.handle), ['cara']);
});

test('a transcript last updated 25 h before the run is stale', () => {
  const f = buildWeeklyFacts(input({ meta: { anna: { display_name: 'Anna Byrne', last_swept_at: '2026-12-03T05:00:00Z' } } }));
  assert.equal(f.leads.find((l) => l.handle === 'anna').stale, true);
});

test('excerpts: this week only, capped at 400 chars a message', () => {
  const long = 'x'.repeat(500);
  const f = buildWeeklyFacts(input({ msgs: { anna: [msg('Coach', '2026-11-20T10:00:00Z', 'old hello'), msg('lead', '2026-12-01T19:00:00Z', long)] } }));
  const md = renderExcerpts(f);
  assert.ok(!md.includes('old hello'));
  assert.ok(!md.includes('x'.repeat(401)));
  assert.ok(md.includes('Anna (@anna)'));
});

test('actions: this week\'s taps, excluded handles left out', () => {
  const f = buildWeeklyFacts(input());
  assert.deepEqual(f.actions.map((a) => a.handle), ['cara']);
});

test('cutAsks keeps the "What I need from you" part up to the next cue', () => {
  const script = 'intro\n**[2:40 — what I need from you]**\nOne. Anna.\nTwo. Bea.\n\n**[3:45 — close]**\nbye';
  assert.equal(cutAsks(script), '**[2:40 — what I need from you]**\nOne. Anna.\nTwo. Bea.');
  assert.equal(cutAsks('nothing here'), '');
});

test('previousAsks reads last week\'s script row (dates as serials) before any file', () => {
  const { previousAsks } = require('../05_reports/reports/weekly-facts.js');
  const header = ['week_start', 'week_end', 'section', 'body_md', 'generated_at'];
  const weeklyTab = { header, rows: [[46346, 46352, 'script', 'a\n**[2:40 — what I need from you]**\nOne. Anna.\n**[3:45 — close]**', '']] }; // Fri 20 Nov - Thu 26 Nov
  assert.equal(previousAsks({ weeklyTab, prevEnd: '2026-11-26', loomDir: 'no-such-dir' }), '**[2:40 — what I need from you]**\nOne. Anna.');
  assert.equal(previousAsks({ weeklyTab: null, prevEnd: '2026-11-26', loomDir: 'no-such-dir' }), '');
});

test('looseStamp reads the Sheet\'s display formats', () => {
  const { looseStamp } = require('../05_reports/reports/weekly-facts.js');
  assert.equal(looseStamp('11/24/2026'), '2026-11-24');
  assert.equal(looseStamp('1/8/2027'), '2027-01-08');
  assert.equal(looseStamp('2026-11-03 9:19:47'), '2026-11-03 09:19:47');
  assert.equal(looseStamp('2026-11-11 11:30 (Wed)'), '2026-11-11 11:30:00');
  assert.equal(looseStamp('2026-11-06 (Fri), 10am'), '2026-11-06');
  assert.equal(looseStamp(46359), '2026-12-03 00:00:00');
  assert.equal(looseStamp('soon'), '');
  assert.equal(looseStamp('13/45/2026'), '');
});

test('call and first_seen dates in display format are used', () => {
  const f = buildWeeklyFacts({ ...input(), tickets: tickets(
    { handle: 'anna', stage: '6-Call Booked', first_seen: '11/20/2026', call_datetime: '2026-12-08 11:00 (Tue)' },
    { handle: 'dee', stage: '0-New', first_seen: '12/1/2026' },
    { handle: 'cara', stage: '7-Call Done', call_datetime: '2026-12-01 12:00', call_booked_at: '2026-11-28 9:05:00' },
  ) });
  assert.deepEqual(f.calls.next_week.map((c) => c.handle), ['anna']);
  assert.deepEqual(f.calls.booked.map((c) => c.handle), ['cara']);
  assert.ok(f.leads.find((l) => l.handle === 'dee').why.includes('new'));
});

// ---- final review fixes ----
test('final: last week\'s asks drop lines naming an excluded person (by first name or handle)', () => {
  const base = input();
  const f = buildWeeklyFacts({
    ...base,
    tickets: tickets(
      { handle: 'anna', stage: '4-Prequalifying', name: 'Anna Byrne' },
      { handle: 'ciara_k', stage: '3-Replied', name: 'Ciara Kelly' },
      { handle: 'tw', stage: '3-Replied' },
    ),
    excludeRows: [['ciara_k', 'time_waster', '2026-12-02'], ['tw', 'time_waster', '2026-12-02']],
    lastAsks: '**[2:40 — what I need from you]**\nOne. Anna, a light nudge.\nTwo. Ciara asked about price again.\nThree. Check in with @tw.\nFour. CIARA once more.',
  });
  assert.equal(f.last_asks, '**[2:40 — what I need from you]**\nOne. Anna, a light nudge.');
  assert.equal(f.last_asks_dropped, 3);
});

test('final: actions keep only Coach\'s lead taps, not Match Review decisions; excluded taps are counted', () => {
  const base = input();
  const f = buildWeeklyFacts({ ...base, actionsTab: { header: ACT_H, rows: [
    ['2026-11-30 09:00:00', 'cara', 'done', '', '', 'Coach'],
    ['2026-11-30 10:00:00', 'bea', 'match_confirm', 's_1', '', 'Edgar'],
    ['2026-12-02 10:00:00', 'tw', 'outcome', 'time-waster', '', 'Coach'],
  ] } });
  assert.deepEqual(f.actions.map((a) => [a.handle, a.action]), [['cara', 'done']]);
  assert.equal(f.actions_excluded, 1);
});

test('final: previousAsks finds the newest older script in both Weekly folders, old Mon-Fri names included', () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const { previousAsks } = require('../05_reports/reports/weekly-facts.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wk-'));
  const loom = path.join(root, 'Loom Script');
  fs.mkdirSync(loom);
  const body = (who) => `x\n**[2:40 — what I need from you]**\nOne. ${who}.\n**[3:45 — close]**`;
  fs.writeFileSync(path.join(loom, 'weekly_script_2026-11-16_to_2026-11-20.md'), body('Old'));
  fs.writeFileSync(path.join(root, 'weekly_script_2026-11-23_to_2026-11-27.md'), body('Newest'));
  fs.writeFileSync(path.join(loom, 'weekly_script_2026-11-27_to_2026-12-03.md'), body('ThisWeek'));
  const asks = previousAsks({ weeklyTab: null, prevEnd: '2026-11-26', weekStart: '2026-11-27', loomDir: loom });
  assert.match(asks, /Newest/);
});

test('final: an excluded account named "The Fit Mum" does not drop lines that just contain "the"', () => {
  const base = input();
  const f = buildWeeklyFacts({
    ...base,
    tickets: tickets({ handle: 'anna', stage: '4-Prequalifying', name: 'Anna Byrne' }, { handle: 'fitmum_coach', stage: '0-New', name: 'The Fit Mum' }, { handle: 'tw', stage: '3-Replied' }),
    excludeRows: [['fitmum_coach', 'coach', '2026-11-01'], ['tw', 'time_waster', '2026-12-02']],
    lastAsks: '**[2:40 — what I need from you]**\nOne. The Loom list is nearly ready.\nTwo. Anna asked about the price.\nThree. Ping @fitmum_coach.',
  });
  assert.equal(f.last_asks, '**[2:40 — what I need from you]**\nOne. The Loom list is nearly ready.\nTwo. Anna asked about the price.');
  assert.equal(f.last_asks_dropped, 1);
});

test('final: first names match with their capital only; handles match in any case', () => {
  const base = input();
  const f = buildWeeklyFacts({
    ...base,
    tickets: tickets({ handle: 'grace_o', stage: '8-Client', name: 'Grace O' }, { handle: 'tw', stage: '3-Replied' }),
    excludeRows: [['tw', 'time_waster', '2026-12-02']],
    lastAsks: 'One. Say grace before meals.\nTwo. Grace signed!\nThree. @GRACE_O again.',
  });
  assert.equal(f.last_asks, 'One. Say grace before meals.');
  assert.equal(f.last_asks_dropped, 2);
});

test('P8: a template whose post has Meta numbers carries them; one without has none', () => {
  const posts = [{ post_id: '1790001', shortcode: 'DxA', reach: 3304, views: 4400, saves: 5, shares: 0, metrics_updated_at: '2026-12-04 06:05' }];
  const f = buildWeeklyFacts(input({ templates: [{ template_id: 'ks1', kind: 'killshot', post_id: 'DxA' }], posts }));
  assert.deepStrictEqual(f.templates.find((x) => x.template_id === 'ks1').post, { reach: 3304, views: 4400, saves: 5, shares: 0 });
  const g = buildWeeklyFacts(input());
  assert.strictEqual(g.templates.find((x) => x.template_id === 'ks1').post, undefined);
});
