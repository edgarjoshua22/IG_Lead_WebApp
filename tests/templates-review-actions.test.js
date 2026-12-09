// Match Review from the dashboard (6b step 2b): the tap rules, the review batch, the publisher and the landing step.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const S = require('../03_sheet/sheets/schema');
const T = require('../03_sheet/sheets/tickets');
const { validateBatch, sendsFingerprint } = require('../03_sheet/sheets/batch-schema');
const { createFakeSheet } = require('./helpers/fake-sheet');
const ra = require('../02_match/templates/review-actions');
const { cellStamp } = require('../02_match/templates/sheet-io');
const { dashboardReviews } = require('../02_match/templates/match');
const { landReviews } = require('../04_whatsapp/whatsapp/landing');
const { syncLeadState } = require('../03_sheet/sheets/lead-state');

const NOW = Date.parse('2026-11-28T09:00:00Z');
const AH = S.NEW_TABS.Actions;
const tap = (ts, handle, action, id, by = 'Edgar') => [T.serial(ts), handle, action, id, '', by];
const send = (o) => ({ send_id: 's_1', sent_at: '2026-11-27 10:00:00', handle: 'ann', template_id: 't_kill', kind: 'killshot', match: 'partial', reviewed_by: '', ...o });

test('latestDecisions: newest tap per send_id wins; other actions and rows without id, name or time are ignored', () => {
  const tab = { header: AH, rows: [
    tap('2026-11-28 10:00:00', 'ann', 'match_confirm', 's_1'),
    tap('2026-11-28 11:00:00', 'ann', 'match_reject', 's_1'),
    tap('2026-11-28 12:00:00', 'ann', 'done', 's_1'),
    tap('2026-11-28 09:00:00', 'bea', 'match_confirm', 's_2'),
    tap('2026-11-28 13:00:00', 'bea', 'match_reject', 's_2', ''),
    tap('2026-11-28 13:00:00', 'cat', 'match_reject', ''),
    ['', 'dee', 'match_confirm', 's_4', '', 'Edgar'],
  ] };
  const d = ra.latestDecisions(tab, cellStamp);
  assert.deepStrictEqual([...d.keys()].sort(), ['s_1', 's_2']);
  assert.deepStrictEqual(d.get('s_1'), { decision: 'reject', by: 'Edgar', stamp: '2026-11-28 11:00:00', handle: 'ann' });
  assert.strictEqual(d.get('s_2').decision, 'confirm');
});

test('planDecisions: only rows still waiting, on one Sends row, with a readable day', () => {
  const decisions = new Map(['s_1', 's_2', 's_3', 's_4', 's_5', 's_6'].map((id) => [id, { decision: 'confirm', by: 'Edgar', stamp: '2026-11-28 10:00:00' }]));
  const sends = [
    send({ send_id: 's_1' }),
    send({ send_id: 's_2', reviewed_by: 'Edgar' }),      // settled by the CLI
    send({ send_id: 's_3', match: 'rejected', reviewed_by: 'Edgar' }),
    send({ send_id: 's_4', match: 'full' }),
    send({ send_id: 's_5' }), send({ send_id: 's_5' }),  // on two rows: apply.js would refuse it
    send({ send_id: 's_6', sent_at: '' }),
    send({ send_id: 's_7' }),                            // no tap
  ];
  assert.deepStrictEqual(ra.planDecisions({ sends, decisions }), [{ send_id: 's_1', decision: 'confirm', by: 'Edgar', day: '2026-11-27' }]);
});

test('matchReviewRows: waiting rows oldest first, text capped or a placeholder, newest tap shown', () => {
  const sends = [send({ send_id: 's_b', sent_at: '2026-11-27 12:00:00' }), send({ send_id: 's_a', sent_at: '2026-11-26 09:00:00' }), send({ send_id: 's_done', reviewed_by: 'Edgar' })];
  const store = { s_a: { text: 'x'.repeat(900) } };
  const decisions = new Map([['s_b', { decision: 'reject', by: 'Edgar', stamp: '2026-11-28 10:00:00' }]]);
  const rows = ra.matchReviewRows({ sends, store, decisions });
  assert.deepStrictEqual(rows.map((r) => r.send_id), ['s_a', 's_b']);
  assert.strictEqual(rows[0].text.length, ra.TEXT_CHARS);
  assert.ok(rows[0].text.endsWith('…'));
  assert.deepStrictEqual([rows[0].decision, rows[0].decided_by, rows[0].decided_at], ['', '', '']);
  assert.strictEqual(rows[1].text, ra.NO_TEXT);
  assert.deepStrictEqual([rows[1].decision, rows[1].decided_by, rows[1].decided_at], ['reject', 'Edgar', '2026-11-28 10:00:00']);
  assert.deepStrictEqual(Object.keys(rows[0]), S.NEW_TABS.MatchReview);
});

// ---- the review batch -------------------------------------------------------------------------------------------
function sheet(sends, actions) {
  const sendRow = (r) => [r.send_id, T.serial(r.sent_at), r.handle, r.template_id, r.kind, '', r.match, r.reviewed_by, '', 'nightly'];
  return createFakeSheet({
    Sends: [S.NEW_TABS.Sends, ...sends.map(sendRow)],
    Actions: [AH, ...actions],
    Tickets: [S.TICKET_COLUMNS.slice()],
  });
}
function env(f) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-review-'));
  const out = []; const err = [];
  return { deps: { client: f.client, batchesDir: path.join(dir, 'b'), now: NOW, out: (s) => out.push(s), err: (s) => err.push(s) }, out, err };
}

test('dashboardReviews: one review batch with the live taps, counts per touched day, expect_sends of Sends as read', async () => {
  const sends = [
    send({ send_id: 's_1', handle: 'ann', sent_at: '2026-11-25 10:00:00' }),
    send({ send_id: 's_2', handle: 'bea', sent_at: '2026-11-27 10:00:00' }),
    send({ send_id: 's_3', handle: 'cat', sent_at: '2026-11-27 11:00:00', reviewed_by: 'Edgar' }),
    send({ send_id: 's_4', handle: 'dee', sent_at: '2026-11-27 12:00:00', match: 'full' }),
  ];
  const f = sheet(sends, [
    tap('2026-11-28 08:00:00', 'ann', 'match_reject', 's_1'),
    tap('2026-11-28 08:05:00', 'ann', 'match_confirm', 's_1'),   // changed her mind: confirm wins
    tap('2026-11-28 08:10:00', 'bea', 'match_reject', 's_2'),
    tap('2026-11-28 08:20:00', 'cat', 'match_reject', 's_3'),    // already settled by the CLI: dropped
  ]);
  const e = env(f);
  const r = await dashboardReviews(e.deps);
  assert.strictEqual(r.n, 2);
  const b = JSON.parse(fs.readFileSync(r.file, 'utf8'));
  assert.match(path.basename(r.file), /-review\.json$/);
  assert.deepStrictEqual(validateBatch(b), []);
  assert.deepStrictEqual(b.ops.filter((o) => o.op === 'sends_review'), [
    { op: 'sends_review', send_id: 's_1', decision: 'confirm', by: 'Edgar' },
    { op: 'sends_review', send_id: 's_2', decision: 'reject', by: 'Edgar' },
  ]);
  const counts = b.ops.filter((o) => o.op === 'daily_counts');
  assert.deepStrictEqual(counts.map((c) => [c.date, c.killshots, c.source, 'partial' in c]), [['2026-11-25', 1, 'nightly', false], ['2026-11-27', 2, 'nightly', false]]);
  const read = sends.map((s) => ({ send_id: s.send_id, match: s.match, reviewed_by: s.reviewed_by }));
  assert.deepStrictEqual(b.expect_sends, { rows: 4, hash: sendsFingerprint(read) });
  assert.match(e.out.join('\n'), /dashboard reviews: 2 \(1 confirmed, 1 rejected\)/);
  assert.ok(!e.out.join('\n').includes('ann'));
});

test('dashboardReviews: nothing to apply writes no batch', async () => {
  const f = sheet([send({ reviewed_by: 'Edgar' })], [tap('2026-11-28 08:00:00', 'ann', 'match_confirm', 's_1')]);
  const e = env(f);
  const r = await dashboardReviews(e.deps);
  assert.deepStrictEqual(r, { file: null, n: 0 });
  assert.ok(!fs.existsSync(e.deps.batchesDir));
});

// ---- landing (brief and /end-shift) -----------------------------------------------------------------------------
function approvals(obj) {
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'crm-gate-')), 'gate.json');
  fs.writeFileSync(p, JSON.stringify(obj));
  return p;
}

test('landReviews: not approved -> --apply builds nothing; a dry-run still previews', async () => {
  const approvedPath = approvals({ match: true, outbox: true, call_booked: true });
  const seen = [];
  const out = [];
  const build = async () => { seen.push('build'); return { file: 'f.json', n: 1 }; };
  const landStep = async (job, kind, file) => { seen.push(`${job}:${kind}:${file}`); return true; };
  assert.strictEqual(await landReviews({ landStep, build, apply: true, sheet: 'live', approvedPath, out: (s) => out.push(s), err: () => {} }), false);
  assert.deepStrictEqual(seen, []);
  assert.match(out[0], /until review is approved/);
  assert.strictEqual(await landReviews({ landStep, build, apply: false, sheet: 'live', approvedPath, out: () => {}, err: () => {} }), true);
  assert.deepStrictEqual(seen, ['build', 'review:review:f.json']);
});

test('landReviews: approved lands the batch; nothing to apply is fine; a failure is reported and never thrown', async () => {
  const approvedPath = approvals({ match: true, review: true });
  const landed = [];
  const landStep = async (job, kind, file) => { landed.push(file); return true; };
  assert.strictEqual(await landReviews({ landStep, build: async () => ({ file: 'r.json', n: 2 }), apply: true, sheet: 'live', approvedPath, out: () => {}, err: () => {} }), true);
  assert.strictEqual(await landReviews({ landStep, build: async () => ({ file: null, n: 0 }), apply: true, sheet: 'live', approvedPath, out: () => {}, err: () => {} }), true);
  assert.deepStrictEqual(landed, ['r.json']);
  const err = [];
  assert.strictEqual(await landReviews({ landStep, build: async () => { throw new Error('Sends unreadable'); }, apply: true, sheet: 'live', approvedPath, out: () => {}, err: (s) => err.push(s) }), false);
  assert.deepStrictEqual(err, ['review failed: Sends unreadable']);
});

// ---- the publisher (lead-state sync) ----------------------------------------------------------------------------
test('syncLeadState publishes MatchReview (only on change, emptied when all are decided); a missing tab is logged', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-mr-'));
  const reviewPath = path.join(dir, 'review.json');
  fs.writeFileSync(reviewPath, JSON.stringify({ s_1: { text: 'hello there\nsecond line' } }));
  const followingPath = path.join(dir, 'following.txt');
  fs.writeFileSync(followingPath, 'someone\n');
  const tabsInit = {
    Exclude: [['handle', 'reason', 'added_on']], LeadState: [S.NEW_TABS.LeadState.slice()], Following: [S.NEW_TABS.Following.slice()],
    TodayList: [S.NEW_TABS.TodayList.slice()], PostStats: [S.NEW_TABS.PostStats.slice()], MatchReview: [S.NEW_TABS.MatchReview.slice()],
    Actions: [AH, tap('2026-11-28 08:00:00', 'ann', 'match_reject', 's_2')],
    Config: [['SETTING', 'VALUE', 'NOTES'], ['lead_state_synced_at', '', ''], ['actions_seen_rows', '', '']],
  };
  const f = createFakeSheet(tabsInit);
  let sends = [send({ send_id: 's_1', handle: 'ann' }), send({ send_id: 's_2', handle: 'bea', sent_at: '2026-11-27 11:00:00' })];
  const deps = {
    client: f.client, readMessages: () => [], followingPath, stateFile: path.join(dir, 'state.json'), reviewPath, now: NOW,
    loadTickets: async () => ({ header: S.TICKET_COLUMNS.slice(), rows: [] }),
    loadPostInputs: async () => ({ templates: [], sends }),
  };
  const r1 = await syncLeadState(deps);
  assert.deepStrictEqual([r1.matchRows, r1.matchWritten], [2, true]);
  const rows = f.rows('MatchReview');
  assert.strictEqual(rows.length, 3);
  assert.strictEqual(rows[1][0], 's_1');
  assert.strictEqual(rows[1][5], 'hello there\nsecond line');
  assert.deepStrictEqual([rows[2][0], rows[2][6], rows[2][7]], ['s_2', 'reject', 'Edgar']);
  const r2 = await syncLeadState({ ...deps, now: NOW + 600000 });
  assert.strictEqual(r2.matchWritten, false);
  sends = sends.map((s) => ({ ...s, reviewed_by: 'Edgar' }));
  const r3 = await syncLeadState({ ...deps, now: NOW + 1200000 });
  assert.deepStrictEqual([r3.matchRows, r3.matchWritten], [0, true]);
  assert.strictEqual(f.rows('MatchReview').filter((r) => r.some((v) => v !== '' && v !== undefined)).length, 1);

  const logs = [];
  const noTab = Object.fromEntries(Object.entries(tabsInit).filter(([k]) => k !== 'MatchReview'));
  const h = createFakeSheet(noTab);
  const r4 = await syncLeadState({ ...deps, client: h.client, stateFile: path.join(dir, 'state2.json'), log: (l) => logs.push(l) });
  assert.strictEqual(r4.matchWritten, false);
  assert.ok(logs.some((l) => /^lead-state: MatchReview not written/.test(l)), logs.join('\n'));
  assert.ok(!logs.join('\n').includes('hello there'));
});
