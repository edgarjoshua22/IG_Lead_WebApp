const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const S = require('../03_sheet/sheets/schema');
const T = require('../03_sheet/sheets/tickets');
const { validateBatch } = require('../03_sheet/sheets/batch-schema');
const { createFakeSheet } = require('./helpers/fake-sheet');
const { writeTranscript } = require('./helpers/transcripts');
const { run } = require('../02_match/templates/match');

const WELC = ['Welcome aboard to the Fernwood circle, so glad you joined', 'Pop any questions about plums or pears my way'];
const KILL = ['Your sunrise kettlebell reel made my morning', 'Fancy trying the Fernwood tempo plan for two weeks?', 'Say the word and I will send details'];
const DAY = '2026-11-27';
const NOW = Date.parse('2026-11-28T09:00:00Z');
const SOUP = 'Plain unrelated greeting about soup recipes today';

function seed() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-cli-'));
  const dirs = { root: path.join(root, 'tr'), batchesDir: path.join(root, 'batches'), matchingDir: path.join(root, 'matching'), followingPath: path.join(root, 'following.txt') };
  fs.writeFileSync(dirs.followingPath, 'followed_one\n');
  const f = createFakeSheet({ Sends: [S.NEW_TABS.Sends], Templates: [S.NEW_TABS.Templates], Tickets: [S.TICKET_COLUMNS.slice()], Exclude: [['handle', 'reason', 'added_on']] });
  f.rows('Templates').push(['t_wel', 'welcome', '', ...WELC, '', true, '', 'e'], ['t_kill', 'killshot', '', ...KILL, true, '', 'e']);
  return { f, dirs, root };
}
function say(dirs, handle, startIso, texts, post) {
  const t0 = Date.parse(startIso);
  writeTranscript(dirs.root, handle, texts.map((text, i) => ({ sender: 'Coach', text, ts: new Date(t0 + i * 20000).toISOString(), post })), { display_name: handle });
}
function ticket(f, handle, extra = {}) {
  const r = new Array(S.TICKET_COLUMNS.length).fill('');
  r[0] = handle;
  for (const [k, v] of Object.entries(extra)) r[S.COL[k] - 1] = v;
  f.rows('Tickets').push(r);
}
async function go(env, argv, over = {}) {
  const out = []; const err = [];
  const code = await run(argv, { client: env.f.client, ...env.dirs, now: NOW, out: (s) => out.push(s), err: (s) => err.push(s), ...over });
  return { code, out, err };
}
const batches = (env) => (fs.existsSync(env.dirs.batchesDir) ? fs.readdirSync(env.dirs.batchesDir).sort() : []);
const readBatch = (env, n = 0) => JSON.parse(fs.readFileSync(path.join(env.dirs.batchesDir, batches(env)[n]), 'utf8'));
const sendRow = (r) => [r.send_id, T.serial(r.sent_at), r.handle, r.template_id, r.kind, r.post_id, r.match, r.reviewed_by, r.worker, r.source];

test('day: batch with sends and daily_counts, no message text on stdout, idempotent re-run', async () => {
  const env = seed();
  say(env.dirs, 'ann_w', '2026-11-27T10:00:00Z', WELC);
  say(env.dirs, 'bea_k', '2026-11-27T11:00:00Z', KILL);
  ticket(env.f, 'dee_c', { call_booked_at: T.serial('2026-11-27 12:00:00') });
  const r = await go(env, ['day', DAY]);
  assert.strictEqual(r.code, 0, r.err.join('\n'));
  assert.strictEqual(batches(env).length, 1);
  assert.match(batches(env)[0], /^batch-20261128-090000-match\.json$/);
  const b = readBatch(env);
  assert.deepStrictEqual(validateBatch(b), []);
  assert.strictEqual(b.batch_id, 'batch-20261128-090000-match');
  const sends = b.ops.find((o) => o.op === 'sends');
  assert.deepStrictEqual(sends.rows.map((x) => [x.handle, x.template_id, x.match, x.source]).sort(), [['ann_w', 't_wel', 'full', 'nightly'], ['bea_k', 't_kill', 'full', 'nightly']]);
  assert.deepStrictEqual(b.ops.find((o) => o.op === 'daily_counts'), { op: 'daily_counts', date: DAY, welcome_dms: 1, killshots: 1, call_bookings: 1, source: 'nightly' });
  const text = r.out.join('\n');
  assert.match(text, /2 new sends \(2 full, 0 partial, 0 blocked\) · welcome 1 · killshots 1 · calls 1 · batch /);
  for (const m of [...WELC, ...KILL]) assert.ok(!text.includes(m.slice(0, 15)));

  for (const x of sends.rows) env.f.rows('Sends').push(sendRow(x));
  const again = await go(env, ['day', DAY], { now: NOW + 5000 });
  assert.strictEqual(again.code, 0);
  const b2 = readBatch(env, 1);
  assert.ok(!b2.ops.some((o) => o.op === 'sends'));
  assert.deepStrictEqual(b2.ops.find((o) => o.op === 'daily_counts'), b.ops.find((o) => o.op === 'daily_counts'));
});

test('same-second rerun fails without overwriting', async () => {
  const env = seed();
  say(env.dirs, 'ann_w', '2026-11-27T10:00:00Z', WELC);
  assert.strictEqual((await go(env, ['day', DAY])).code, 0);
  const before = fs.readFileSync(path.join(env.dirs.batchesDir, batches(env)[0]), 'utf8');
  const r = await go(env, ['day', DAY]);
  assert.strictEqual(r.code, 1);
  assert.match(r.err.join('\n'), /already exists/);
  assert.strictEqual(fs.readFileSync(path.join(env.dirs.batchesDir, batches(env)[0]), 'utf8'), before);
});

test('no templates: exit 0, message, no batch', async () => {
  const env = seed();
  env.f.rows('Templates').length = 1;
  const r = await go(env, ['day', DAY]);
  assert.strictEqual(r.code, 0);
  assert.deepStrictEqual(r.out, ['no templates yet']);
  assert.strictEqual(batches(env).length, 0);
});

test('day --source end_shift writes daily_counts with source end_shift', async () => {
  const env = seed();
  say(env.dirs, 'ann_w', '2026-11-27T10:00:00Z', WELC);
  await go(env, ['day', DAY, '--source', 'end_shift']);
  const b = readBatch(env);
  assert.strictEqual(b.ops.find((o) => o.op === 'sends').rows[0].source, 'end_shift');
  const dc = b.ops.find((o) => o.op === 'daily_counts');
  assert.strictEqual(dc.source, 'end_shift');
  assert.ok(!('partial' in dc));
});

test('day --partial yes writes partial yes on every day', async () => {
  const env = seed();
  say(env.dirs, 'ann_w', '2026-11-27T10:00:00Z', WELC);
  const r = await go(env, ['day', DAY, '2026-11-26', '--partial', 'yes']);
  assert.strictEqual(r.code, 0, r.err.join(' '));
  const b = readBatch(env);
  assert.deepStrictEqual(validateBatch(b), []);
  const dcs = b.ops.filter((o) => o.op === 'daily_counts');
  assert.strictEqual(dcs.length, 2);
  assert.ok(dcs.every((o) => o.partial === 'yes'));
});

test('day --partial other is a usage error', async () => {
  const env = seed();
  const r = await go(env, ['day', DAY, '--partial', 'maybe']);
  assert.strictEqual(r.code, 2);
  assert.strictEqual(batches(env).length, 0);
});

test('matchDays returns the batch file path and the per-day counts', async () => {
  const env = seed();
  say(env.dirs, 'ann_w', '2026-11-27T10:00:00Z', WELC);
  const { matchDays } = require('../02_match/templates/match');
  const d = { client: env.f.client, ...env.dirs, now: NOW, out: () => {}, err: () => {} };
  const res = await matchDays(d, [DAY], 'end_shift', 'brief', { partial: 'no' });
  assert.strictEqual(res.file, path.join(env.dirs.batchesDir, batches(env)[0]));
  assert.match(res.file, /-brief[.]json$/);
  assert.deepStrictEqual(res.counts.map((c) => [c.date, c.welcome_dms]), [[DAY, 1]]);
  assert.strictEqual(res.rows.length, 1);
  assert.strictEqual(readBatch(env).ops.find((o) => o.op === 'daily_counts').partial, 'no');
});

test('backfill --days 3', async () => {
  const env = seed();
  say(env.dirs, 'ann_w', '2026-11-25T10:00:00Z', WELC);
  say(env.dirs, 'bea_k', '2026-11-27T11:00:00Z', KILL);
  say(env.dirs, 'old_k', '2026-11-24T11:00:00Z', KILL);
  const r = await go(env, ['backfill', '--days', '3']);
  assert.strictEqual(r.code, 0, r.err.join('\n'));
  assert.match(batches(env)[0], /-backfill[.]json$/);
  const b = readBatch(env);
  assert.deepStrictEqual(validateBatch(b), []);
  assert.deepStrictEqual(b.ops.filter((o) => o.op === 'daily_counts').map((o) => o.date), ['2026-11-25', '2026-11-26', '2026-11-27']);
  const rows = b.ops.find((o) => o.op === 'sends').rows;
  assert.strictEqual(rows.length, 2);
  assert.ok(rows.every((x) => x.source === 'backfill'));
  assert.strictEqual((await go(env, ['backfill', '--days', '0'])).code, 2);
});

test('backfill steps Dublin dates across a month boundary', async () => {
  const env = seed();
  const r = await go(env, ['backfill', '--days', '2'], { now: Date.parse('2026-12-01T00:30:00Z') });
  assert.strictEqual(r.code, 0);
  assert.deepStrictEqual(readBatch(env).ops.map((o) => o.date), ['2026-11-29', '2026-11-30']);
});

test('partial: review.json written, review list, confirm and reject', async () => {
  const env = seed();
  say(env.dirs, 'cat_p', '2026-11-27T10:00:00Z', KILL.slice(0, 2));
  await go(env, ['day', DAY]);
  const b = readBatch(env);
  const row = b.ops.find((o) => o.op === 'sends').rows[0];
  assert.strictEqual(row.match, 'partial');
  assert.strictEqual(b.ops.find((o) => o.op === 'daily_counts').killshots, 0);
  const store = JSON.parse(fs.readFileSync(path.join(env.dirs.matchingDir, 'review.json'), 'utf8'));
  assert.ok(store[row.send_id].text.includes(KILL[0]));
  env.f.rows('Sends').push(sendRow(row));

  const l = await go(env, ['review', 'list']);
  const lt = l.out.join('\n');
  assert.ok(lt.includes(row.send_id) && lt.includes('cat_p') && lt.includes('t_kill') && lt.includes('perMsg'));
  assert.ok(lt.includes(KILL[0].slice(0, 20)), lt);

  const c = await go(env, ['review', 'confirm', row.send_id, '--by', 'Edgar'], { now: NOW + 60000 });
  assert.strictEqual(c.code, 0, c.err.join('\n'));
  const rb = readBatch(env, 1);
  assert.deepStrictEqual(validateBatch(rb), []);
  assert.match(batches(env)[1], /-review\.json$/);
  assert.deepStrictEqual(rb.ops[0], { op: 'sends_review', send_id: row.send_id, decision: 'confirm', by: 'Edgar' });
  assert.deepStrictEqual(rb.ops[1], { op: 'daily_counts', date: DAY, welcome_dms: 0, killshots: 1, call_bookings: 0, source: 'nightly' });

  const j = await go(env, ['review', 'reject', row.send_id, '--by', 'Edgar'], { now: NOW + 120000 });
  assert.strictEqual(j.code, 0);
  assert.strictEqual(readBatch(env, 2).ops[1].killshots, 0);
});

test('review refuses unknown, non-partial, and missing --by with exit 2 and no batch', async () => {
  const env = seed();
  env.f.rows('Sends').push(['s_full', T.serial('2026-11-27 09:00:00'), 'x', 't_wel', 'welcome', '', 'full', '', '', 'nightly']);
  assert.strictEqual((await go(env, ['review', 'confirm', 's_nope', '--by', 'E'])).code, 2);
  assert.strictEqual((await go(env, ['review', 'confirm', 's_full', '--by', 'E'])).code, 2);
  assert.strictEqual((await go(env, ['review', 'confirm', 's_full'])).code, 2);
  assert.strictEqual(batches(env).length, 0);
});

test('bad usage exits 2', async () => {
  const env = seed();
  for (const a of [[], ['nope'], ['day'], ['day', '2026-13-45'], ['day', DAY, '--source', 'x'], ['day', DAY, '--wat', '1'], ['report'], ['backfill'], ['review'], ['review', 'zap']]) {
    assert.strictEqual((await go(env, a)).code, 2, JSON.stringify(a));
  }
});

test('.gitignore and paths', () => {
  const gi = fs.readFileSync(path.join(__dirname, '..', '.gitignore'), 'utf8').split(/\r?\n/);
  assert.ok(gi.includes('data/templates/') && gi.includes('data/matching/'));
  const paths = require('../_shared/lib/paths');
  assert.ok(paths.TEMPLATES_DATA.endsWith(path.join('data', 'templates')) && paths.MATCHING.endsWith(path.join('data', 'matching')));
});

test('report: people-level posts, fallbacks, partials, exclusions', async () => {
  const env = seed();
  say(env.dirs, 'ann_w', '2026-11-27T10:00:00Z', WELC);
  say(env.dirs, 'bea_k', '2026-11-27T11:00:00Z', KILL);
  say(env.dirs, 'followed_one', '2026-11-27T11:30:00Z', KILL);
  say(env.dirs, 'cat_p', '2026-11-27T12:00:00Z', KILL.slice(0, 2));
  say(env.dirs, 'soup_s', '2026-11-27T13:00:00Z', [SOUP], 'Soup post');
  say(env.dirs, 'gen_g', '2026-11-27T13:30:00Z', ['Something else entirely about the weather outside']);
  say(env.dirs, 'resend_r', '2026-11-27T14:00:00Z', KILL);
  say(env.dirs, 'blk_b', '2026-11-27T15:00:00Z', [WELC[0], "Message could not be sent: this account can't receive your message"]);
  ticket(env.f, 'ann_w', { gender: 'M' });
  const S1 = (id, h, t, k, m, rb = '', at = '2026-11-27 11:00:00') => env.f.rows('Sends').push([id, T.serial(at), h, t, k, '', m, rb, '', 'nightly']);
  S1('s1', 'ann_w', 't_wel', 'welcome', 'full', '', '2026-11-27 10:00:00');
  S1('s2', 'bea_k', 't_kill', 'killshot', 'full');
  S1('s3', 'followed_one', 't_kill', 'killshot', 'full');
  S1('s4', 'cat_p', 't_kill', 'killshot', 'partial');
  S1('s5', 'resend_r', 't_kill', 'killshot', 'full', '', '2026-11-20 11:00:00');
  const r = await go(env, ['report', DAY]);
  assert.strictEqual(r.code, 0, r.err.join('\n'));
  assert.strictEqual(r.out.length, 1);
  const rep = JSON.parse(r.out[0]);
  assert.strictEqual(rep.day, DAY);
  assert.deepStrictEqual(rep.posts.map((p) => p.post), ['t_kill', 't_wel', 'Soup post', 'General chats (not from a post)']);
  const by = Object.fromEntries(rep.posts.map((p) => [p.post, p]));
  assert.deepStrictEqual(by.t_kill, { post: 't_kill', outbound: 2, partial_pending: 1, accounts: ['bea_k'] });
  assert.deepStrictEqual(by.t_wel, { post: 't_wel', outbound: 1, partial_pending: 0, accounts: [] });
  assert.deepStrictEqual(by['Soup post'], { post: 'Soup post', outbound: 1, partial_pending: 0, accounts: ['soup_s'] });
  assert.deepStrictEqual(by['General chats (not from a post)'].accounts, ['gen_g']);
  assert.ok(!JSON.stringify(rep).includes('resend_r') && !JSON.stringify(rep).includes('blk_b'));
  assert.deepStrictEqual(rep.counts, { welcome_dms: 1, killshots: 2, call_bookings: 0 });
  assert.strictEqual(r.err.length, 0);
});

test('report: unreadable following file is fail-closed with a warning', async () => {
  const env = seed();
  say(env.dirs, 'bea_k', '2026-11-27T11:00:00Z', KILL);
  say(env.dirs, 'soup_s', '2026-11-27T13:00:00Z', [SOUP], 'Soup post');
  env.f.rows('Sends').push(['s2', T.serial('2026-11-27 11:00:00'), 'bea_k', 't_kill', 'killshot', '', 'full', '', '', 'nightly']);
  const r = await go(env, ['report', DAY], { followingPath: path.join(env.dirs.matchingDir, 'missing.txt') });
  assert.strictEqual(r.code, 0);
  const rep = JSON.parse(r.out[0]);
  assert.ok(rep.posts.length === 2 && rep.posts.every((p) => p.accounts.length === 0));
  assert.strictEqual(rep.posts[0].outbound, 1);
  assert.strictEqual(r.err.length, 1);
  assert.match(r.err[0], /warning/);
});

test('rejected partial is not re-planned by a later day run; report still shows the person', async () => {
  const env = seed();
  say(env.dirs, 'cat_p', '2026-11-27T10:00:00Z', KILL.slice(0, 2), 'Soup post');
  await go(env, ['day', DAY]);
  const first = readBatch(env);
  const row = first.ops.find((o) => o.op === 'sends').rows[0];
  env.f.rows('Sends').push(sendRow({ ...row, match: 'rejected', reviewed_by: 'Edgar' }));
  const r = await go(env, ['day', DAY], { now: NOW + 5000 });
  assert.strictEqual(r.code, 0);
  assert.match(r.out[0], /^0 new sends \(0 full, 0 partial, 0 blocked\)/);
  const b = readBatch(env, 1);
  assert.deepStrictEqual(validateBatch(b), []);
  assert.ok(!b.ops.some((o) => o.op === 'sends'));
  assert.deepStrictEqual(b.ops.find((o) => o.op === 'daily_counts'), first.ops.find((o) => o.op === 'daily_counts'));
  const rep = JSON.parse((await go(env, ['report', DAY])).out[0]);
  assert.strictEqual(rep.unapplied_sends, 0);
  assert.deepStrictEqual(rep.posts, [{ post: 'Soup post', outbound: 1, partial_pending: 0, accounts: ['cat_p'] }]);
});

test('report flags unapplied sends and warns', async () => {
  const env = seed();
  say(env.dirs, 'bea_k', '2026-11-27T11:00:00Z', KILL);
  const r = await go(env, ['report', DAY]);
  assert.strictEqual(r.code, 0);
  assert.strictEqual(JSON.parse(r.out[0]).unapplied_sends, 1);
  assert.deepStrictEqual(r.err, [`warning: 1 matched sends for ${DAY} are not in the Sends tab yet (apply the day batch, or re-run day if templates changed)`]);
  env.f.rows('Sends').push(['s_x', T.serial('2026-11-27 11:00:00'), 'bea_k', 't_kill', 'killshot', '', 'full', '', '', 'nightly']);
  const ok = await go(env, ['report', DAY]);
  assert.strictEqual(JSON.parse(ok.out[0]).unapplied_sends, 0);
  assert.strictEqual(ok.err.length, 0);
});

test('review list reads Sends partials, with or without local detail', async () => {
  const env = seed();
  env.f.rows('Sends').push(['s_orphan', T.serial('2026-11-27 11:00:00'), 'zed_z', 't_kill', 'killshot', '', 'partial', '', '', 'nightly']);
  const l = await go(env, ['review', 'list']);
  assert.deepStrictEqual(l.out, ['s_orphan zed_z t_kill (no local detail)']);
});

// ---- I2: match.js batches carry expect_sends; a stale one is refused by apply.js ----
const apply = require('../03_sheet/sheets/apply');
const { sendsFingerprint } = require('../03_sheet/sheets/batch-schema');
function seedFull() {
  const env = seed();
  const f = createFakeSheet({
    Tickets: [S.TICKET_COLUMNS.slice()], Exclude: [['handle', 'reason', 'added_on']], Config: [['SETTING', 'VALUE', 'NOTES'], ['recompute_requested', false, 'x']],
    SystemLog: [S.NEW_TABS.SystemLog], PriorityList: [S.NEW_TABS.PriorityList], DailyCounts: [S.NEW_TABS.DailyCounts], Sends: [S.NEW_TABS.Sends], Templates: [S.NEW_TABS.Templates],
  });
  f.rows('Templates').push(...env.f.rows('Templates').slice(1));
  return { ...env, f };
}
const latestBatch = (env) => path.join(env.dirs.batchesDir, batches(env).filter((x) => !x.includes('remainder')).pop());
async function applyFile(env, file, now) {
  const err = [];
  const code = await apply.run([file, '--apply'], { client: env.f.client, out: () => {}, err: (s) => err.push(s), now: () => new Date(now) });
  return { code, err };
}

test('I2: day, backfill and review batches carry expect_sends of the Sends they were planned against', async () => {
  const env = seed();
  say(env.dirs, 'ann_w', '2026-11-27T10:00:00Z', WELC);
  env.f.rows('Sends').push(['s_x', T.serial('2026-11-26 11:00:00'), 'old_k', 't_kill', 'killshot', '', 'partial', '', '', 'nightly'], ['', '', '', '', '', '', '', '', '', '']);
  const want = { rows: 1, hash: sendsFingerprint([{ send_id: 's_x', match: 'partial', reviewed_by: '' }]) };
  await go(env, ['day', DAY]);
  assert.deepStrictEqual(readBatch(env, 0).expect_sends, want);
  await go(env, ['backfill', '--days', '2'], { now: NOW + 1000 });
  assert.deepStrictEqual(readBatch(env, 1).expect_sends, want);
  await go(env, ['review', 'confirm', 's_x', '--by', 'Edgar'], { now: NOW + 2000 });
  assert.deepStrictEqual(readBatch(env, 2).expect_sends, want);
});

test('I2 (P5): a review batch built before a late day re-run lands is refused; a rebuilt one lands', async () => {
  const env = seedFull();
  say(env.dirs, 'hana_p', '2026-11-27T10:00:00Z', KILL.slice(0, 2));
  say(env.dirs, 'ines_w', '2026-11-27T11:00:00Z', WELC);
  const t = Date.parse('2026-11-27T23:30:00Z');
  await go(env, ['day', DAY], { now: t });
  assert.strictEqual((await applyFile(env, latestBatch(env), t + 60000)).code, 0);
  const pid = env.f.rows('Sends').slice(1).find((r) => r[6] === 'partial')[0];
  await go(env, ['review', 'confirm', pid, '--by', 'Edgar'], { now: t + 120000 });
  const review = latestBatch(env);
  say(env.dirs, 'jo_w', '2026-11-27T23:45:00Z', WELC);
  await go(env, ['day', DAY], { now: t + 180000 });
  assert.strictEqual((await applyFile(env, latestBatch(env), t + 240000)).code, 0);
  const stale = await applyFile(env, review, t + 300000);
  assert.strictEqual(stale.code, 2);
  assert.match(stale.err.join('\n'), /Sends changed since this batch was planned \(expected 2 rows, found 3\); re-run match\.js/);
  await go(env, ['review', 'confirm', pid, '--by', 'Edgar'], { now: t + 360000 });
  assert.strictEqual((await applyFile(env, latestBatch(env), t + 420000)).code, 0);
  const dc = env.f.rows('DailyCounts').slice(1).find((r) => r[0] === DAY || T.serial(DAY) === r[0]);
  const H = S.NEW_TABS.DailyCounts;
  assert.deepStrictEqual([dc[H.indexOf('welcome_dms')], dc[H.indexOf('killshots')]], [2, 1]);
});

// ---- I3: day takes one or more dates ----
test('I3: day <d1> <d2> builds one batch with a daily_counts op per date; a midnight burst counts once', async () => {
  const env = seed();
  say(env.dirs, 'bea_mid', '2026-11-27T23:58:00Z', [WELC[0]]);
  say(env.dirs, 'bea_mid', '2026-11-28T00:03:00Z', [WELC[1]]);
  say(env.dirs, 'cat_k', '2026-11-28T08:00:00Z', KILL);
  const r = await go(env, ['day', '2026-11-28', DAY, '2026-11-28']);
  assert.strictEqual(r.code, 0, r.err.join('\n'));
  assert.strictEqual(batches(env).length, 1);
  const b = readBatch(env);
  assert.deepStrictEqual(validateBatch(b), []);
  assert.deepStrictEqual(b.ops.find((o) => o.op === 'sends').rows.map((x) => [x.handle, x.template_id, x.sent_at.slice(0, 10)]).sort(),
    [['bea_mid', 't_wel', DAY], ['cat_k', 't_kill', '2026-11-28']]);
  assert.deepStrictEqual(b.ops.filter((o) => o.op === 'daily_counts').map((o) => [o.date, o.welcome_dms, o.killshots]), [[DAY, 1, 0], ['2026-11-28', 0, 1]]);
  for (const a of [['day', DAY, '2026-02-30'], ['day', DAY, 'x']]) assert.strictEqual((await go(env, a, { now: NOW + 1000 })).code, 2, JSON.stringify(a));
});

// ---- I4: backfill warns when a later row already holds a pair's first send ----
test('I4: backfill warns once with a count when an earlier first send was skipped for a later existing row', async () => {
  const env = seed();
  const two = (h) => writeTranscript(env.dirs.root, h, [
    ...KILL.map((text, i) => ({ sender: 'Coach', text, ts: new Date(Date.parse('2026-11-20T10:00:00Z') + i * 20000).toISOString() })),
    { sender: h, text: 'thanks', ts: '2026-11-20T12:00:00Z' },
    ...KILL.map((text, i) => ({ sender: 'Coach', text, ts: new Date(Date.parse('2026-11-27T10:00:00Z') + i * 20000).toISOString() })),
  ], { display_name: h });
  two('kim_k'); two('lou_k');
  say(env.dirs, 'early_k', '2026-11-21T10:00:00Z', KILL);
  env.f.rows('Sends').push(
    ['s_kim', T.serial('2026-11-27 10:00:00'), 'kim_k', 't_kill', 'killshot', '', 'full', '', '', 'nightly'],
    ['s_lou', T.serial('2026-11-27 10:00:00'), 'lou_k', 't_kill', 'killshot', '', 'full', '', '', 'nightly'],
    ['s_early', T.serial('2026-11-21 10:00:00'), 'early_k', 't_kill', 'killshot', '', 'full', '', '', 'nightly']);
  const r = await go(env, ['backfill', '--days', '30']);
  assert.strictEqual(r.code, 0, r.err.join('\n'));
  assert.deepStrictEqual(r.err, ['warning: 2 earlier first sends were skipped because a later row already exists; see docs']);
  const quiet = await go(env, ['day', '2026-11-20'], { now: NOW + 1000 });
  assert.deepStrictEqual(quiet.err, []);
});

// ---- minors ----
test('unreadable call_booked_at and Sends sent_at cells are counted and warned about on stderr', async () => {
  const env = seed();
  say(env.dirs, 'ann_w', '2026-11-27T10:00:00Z', WELC);
  ticket(env.f, 'dee_c', { call_booked_at: 'next tuesday' });
  ticket(env.f, 'eve_c', { call_booked_at: 'tbc' });
  ticket(env.f, 'fay_c', { call_booked_at: T.serial('2026-11-27 12:00:00') });
  env.f.rows('Sends').push(['s_bad', 'last week', 'old_k', 't_kill', 'killshot', '', 'full', '', '', 'nightly']);
  const r = await go(env, ['day', DAY]);
  assert.strictEqual(r.code, 0, r.err.join('\n'));
  assert.ok(r.err.includes('warning: 2 unreadable call_booked_at cells'), r.err.join('\n'));
  assert.ok(r.err.includes('warning: 1 unreadable Sends sent_at cells'), r.err.join('\n'));
  assert.strictEqual(readBatch(env).ops.find((o) => o.op === 'daily_counts').call_bookings, 1);
});

test('report: a handle on the Exclude tab is removed from accounts but still counted', async () => {
  const env = seed();
  say(env.dirs, 'bea_k', '2026-11-27T11:00:00Z', KILL);
  say(env.dirs, 'gone_k', '2026-11-27T11:30:00Z', KILL);
  say(env.dirs, 'gone_s', '2026-11-27T13:00:00Z', [SOUP], 'Soup post');
  env.f.rows('Exclude').push(['gone_k', 'manual', ''], ['@Gone_S', 'manual', '']);
  env.f.rows('Sends').push(['s2', T.serial('2026-11-27 11:00:00'), 'bea_k', 't_kill', 'killshot', '', 'full', '', '', 'nightly'],
    ['s3', T.serial('2026-11-27 11:30:00'), 'gone_k', 't_kill', 'killshot', '', 'full', '', '', 'nightly']);
  const rep = JSON.parse((await go(env, ['report', DAY])).out[0]);
  const by = Object.fromEntries(rep.posts.map((p) => [p.post, p]));
  assert.deepStrictEqual(by.t_kill, { post: 't_kill', outbound: 2, partial_pending: 0, accounts: ['bea_k'] });
  assert.deepStrictEqual(by['Soup post'], { post: 'Soup post', outbound: 1, partial_pending: 0, accounts: [] });
});

test('I2: a review landing between planning and applying a day batch makes the day batch stale', async () => {
  const env = seedFull();
  say(env.dirs, 'hana_p', '2026-11-27T10:00:00Z', KILL.slice(0, 2));
  const t = Date.parse('2026-11-27T23:30:00Z');
  await go(env, ['day', DAY], { now: t });
  assert.strictEqual((await applyFile(env, latestBatch(env), t + 60000)).code, 0);
  const pid = env.f.rows('Sends').slice(1).find((r) => r[6] === 'partial')[0];
  await go(env, ['day', DAY], { now: t + 120000 }); // day re-run planned while the partial is unreviewed
  const day = latestBatch(env);
  await go(env, ['review', 'confirm', pid, '--by', 'Edgar'], { now: t + 180000 });
  assert.strictEqual((await applyFile(env, latestBatch(env), t + 240000)).code, 0);
  const stale = await applyFile(env, day, t + 300000);
  assert.strictEqual(stale.code, 2);
  assert.match(stale.err.join('\n'), /Sends changed since this batch was planned \(expected 1 rows, found 1\)/);
  const H = S.NEW_TABS.DailyCounts;
  const dc = env.f.rows('DailyCounts').slice(1).find((r) => r[0] === DAY || T.serial(DAY) === r[0]);
  assert.strictEqual(dc[H.indexOf('killshots')], 1, 'the confirmed count stands');
});

// ---- N1: the fingerprint normalises cell values, so plan (String) and apply (T.str) sides agree on booleans ----
test('N1: sendsFingerprint treats boolean true and the string TRUE as the same cell', () => {
  const a = sendsFingerprint([{ send_id: 's_1', match: 'full', reviewed_by: true }]);
  const b = sendsFingerprint([{ send_id: 's_1', match: 'full', reviewed_by: 'TRUE' }]);
  assert.strictEqual(a, b);
  assert.strictEqual(sendsFingerprint([{ send_id: 's_1', match: 'full', reviewed_by: false }]), sendsFingerprint([{ send_id: 's_1', match: 'full', reviewed_by: 'FALSE' }]));
});

test('N1: a Sends tab with a boolean reviewed_by cell does not make a fresh day batch stale', async () => {
  const env = seedFull();
  say(env.dirs, 'kay_w', '2026-11-27T10:00:00Z', WELC);
  const t = Date.parse('2026-11-27T23:30:00Z');
  env.f.rows('Sends').push(['s_b', T.serial('2026-11-26 11:00:00'), 'old_k', 't_kill', 'killshot', '', 'full', true, '', 'nightly']);
  const planned = await go(env, ['day', DAY], { now: t });
  assert.strictEqual(planned.code, 0, planned.err.join('\n'));
  const r = await applyFile(env, latestBatch(env), t + 60000);
  assert.strictEqual(r.code, 0, r.err.join('\n'));
});
