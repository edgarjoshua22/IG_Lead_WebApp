const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const S = require('../03_sheet/sheets/schema');
const T = require('../03_sheet/sheets/tickets');
const exclusions = require('../03_sheet/sheets/exclusions');
const queue = require('../01_capture/instagram/reader/queue');
const TT = require('../_tools/cli/transcript-tool');
const { createStore } = require('../01_capture/instagram/reader/store');
const ingest = require('../01_capture/instagram/ingest');
const { createFakeSheet } = require('./helpers/fake-sheet');

console.error = () => {}; // fail-closed paths report on stderr; keep test output clean

// Synthetic handles, ids and text only (P7). Everything lives in a temp dir; nothing touches data/.
const NOW = Date.UTC(2026, 10, 28, 12, 0, 0); // Dublin 12:00 (GMT), 2026-11-28
const STAMP = '2026-11-28 12:00:00'; // written as HH:mm; the library normalises to HH:mm:ss
const url = (id) => `https://www.instagram.com/direct/t/${id}/`;
const ID = { a: '111111111111111', b: '222222222222222', c: '333333333333333', old: '999999999999999' };

function ticketRow(o) {
  const r = new Array(45).fill('');
  r[0] = o.handle; r[21] = o.stage || '3-Replied'; r[34] = o.dnc === undefined ? '' : o.dnc; r[41] = o.url || ''; r[44] = o.verified || '';
  return r;
}
function msgs(n, { start = Date.UTC(2026, 10, 27, 10, 0, 0), step = 60000, out = (i) => i % 2 === 0 } = {}) {
  // newest first, like the capture
  return Array.from({ length: n }, (_, i) => ({ ts: start + (n - 1 - i) * step, out: out(i), type: 'TEXT', text: `synthetic ${start}-${n - 1 - i}` }));
}
function capture(username, fbid, m, extra = {}) {
  return { at: NOW, source: 'scroll', username, user_count: 1, title: 'Fixture ' + username, thread_fbid: fbid, thread_key: 'k', folder: 'inbox', read_fields: {}, msgs: m, ...extra };
}
function harness({ tickets = [], exclude = [], sheetOpts } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ingest-'));
  const store = createStore({ root });
  const sheet = createFakeSheet({
    Tickets: [S.TICKET_COLUMNS.slice(), ...tickets.map(ticketRow)],
    Exclude: [['handle', 'reason', 'added_on'], ...exclude],
    Config: [['SETTING', 'VALUE', 'NOTES']],
    SystemLog: [S.NEW_TABS.SystemLog],
  }, sheetOpts);
  const transcriptsRoot = path.join(root, 'data', 'transcripts');
  let seq = 0;
  const drop = (c) => store.writeCapture(c, NOW + seq++); // distinct file per call
  const run = (o = {}) => ingest.run({ client: sheet.client, now: NOW, store, transcriptsRoot, followingPath: path.join(root, 'following.txt'), ...o });
  const cell = (r, f) => sheet.rows('Tickets')[r - 1][S.COL[f] - 1];
  const log = () => sheet.rows('SystemLog').slice(1).map((r) => ({ job: r[1], status: r[2], detail: r[3] }));
  const readList = (name) => { try { return JSON.parse(fs.readFileSync(path.join(root, 'data', 'reader', name), 'utf8')); } catch (e) { return null; } };
  const stored = (h) => TT.readMessages(h, { root: transcriptsRoot });
  const files = (sub) => { const d = path.join(root, 'data', 'captures', '2026-11-28', sub || ''); try { return fs.readdirSync(d).filter((f) => f.endsWith('.json')); } catch (e) { return []; } };
  return { root, store, sheet, drop, run, cell, log, readList, stored, files, transcriptsRoot };
}

test('captures become transcripts and the files move to done/', async () => {
  const h = harness({ tickets: [{ handle: 'fx_a' }] });
  h.drop(capture('fx_a', ID.a, msgs(4)));
  const r = await h.run();
  assert.strictEqual(r.saved, 4);
  assert.strictEqual(h.stored('fx_a').length, 4);
  assert.deepStrictEqual(h.files(), []);
  assert.strictEqual(h.files('done').length, 1);
  const m = h.stored('fx_a');
  assert.ok(m.every((x) => x.sender === 'Coach' || x.sender === 'lead'));
  assert.strictEqual(TT.check('fx_a', { root: h.transcriptsRoot }).thread_url, url(ID.a));
});

test('dedupe: the same capture ingested twice saves 0 new messages the second time', async () => {
  const h = harness({ tickets: [{ handle: 'fx_a' }] });
  const c = capture('fx_a', ID.a, msgs(5));
  h.drop(c);
  assert.strictEqual((await h.run()).saved, 5);
  h.drop(c);
  const second = await h.run();
  assert.strictEqual(second.saved, 0);
  assert.strictEqual(h.stored('fx_a').length, 5);
  assert.deepStrictEqual(h.files(), []);
});

test('gap: 20 messages all newer than the stored newest is reported, logged and flagged; an overlapping capture clears it', async () => {
  const h = harness({ tickets: [{ handle: 'fx_a', url: url(ID.a), verified: '2026-11-20 10:00' }] });
  h.drop(capture('fx_a', ID.a, msgs(3, { start: Date.UTC(2026, 10, 20, 10, 0, 0) })));
  const first = await h.run();
  assert.deepStrictEqual(first.gaps, [], 'a brand-new handle is not a gap');
  const storedNewest = new Date(Date.UTC(2026, 10, 20, 10, 2, 0)).toISOString();

  const big = msgs(20, { start: Date.UTC(2026, 10, 25, 10, 0, 0) });
  h.drop(capture('fx_a', ID.a, big));
  const r = await h.run();
  assert.strictEqual(r.saved, 20);
  assert.deepStrictEqual(r.gaps, [{ handle: 'fx_a', from: storedNewest, to: new Date(Date.UTC(2026, 10, 25, 10, 0, 0)).toISOString() }]);
  assert.deepStrictEqual(h.store.readState().flags.gap, ['fx_a']);
  const g = h.log().filter((l) => l.status === 'warn' && l.job === 'reader');
  assert.deepStrictEqual(g.map((l) => l.detail), ['gap fx_a 20']);

  // The queue picks the flagged handle up first (verified thread_url on the ticket).
  const tickets = [{ handle: 'fx_a', thread_url: url(ID.a), link_verified_at: '2026-11-20 10:00', next_action_due: '' }];
  const ex = exclusions.build({ tickets: [], excludeRows: [], followingHandles: [] });
  const q = queue.build({ tickets, exclusions: ex, links: [], flags: h.store.readState().flags, todayDate: '2026-11-28' });
  assert.deepStrictEqual(q.map((i) => [i.handle, i.kind]), [['fx_a', 'gap']]);

  // The hole is recorded permanently for /daily-scan.
  const rec = h.readList('gaps.json');
  assert.deepStrictEqual(rec.map((x) => [x.handle, x.from, x.to]), [['fx_a', storedNewest, new Date(Date.UTC(2026, 10, 25, 10, 0, 0)).toISOString()]]);
  assert.ok(Number.isFinite(Date.parse(rec[0].at)));

  // The flag only means "read sooner": the next capture of the handle that is not itself a gap consumes it.
  h.drop(capture('fx_a', ID.a, msgs(2, { start: Date.UTC(2026, 10, 26, 10, 0, 0) })));
  assert.deepStrictEqual((await h.run()).gaps, []);
  assert.deepStrictEqual(h.store.readState().flags.gap, []);
  assert.strictEqual(h.readList('gaps.json').length, 1, 'the record stays');
});

test('gap flag survives a second gap capture until a non-gap capture arrives', async () => {
  const h = harness({ tickets: [{ handle: 'fx_a' }] });
  h.drop(capture('fx_a', ID.a, msgs(3, { start: Date.UTC(2026, 10, 20, 10, 0, 0) })));
  await h.run();
  h.drop(capture('fx_a', ID.a, msgs(20, { start: Date.UTC(2026, 10, 22, 10, 0, 0) })));
  h.drop(capture('fx_a', ID.a, msgs(20, { start: Date.UTC(2026, 10, 25, 10, 0, 0) })));
  const r = await h.run();
  assert.strictEqual(r.gaps.length, 2);
  assert.deepStrictEqual(h.store.readState().flags.gap, ['fx_a']);
});

test('gap detection with millisecond capture ts against second-precision stored ts: an overlap is not a gap', async () => {
  const h = harness({ tickets: [{ handle: 'fx_a' }] });
  const base = Date.UTC(2026, 10, 25, 10, 0, 0) + 537;
  h.drop(capture('fx_a', ID.a, [{ ts: base, out: false, type: 'TEXT', text: 'synthetic one' }]));
  await h.run(); // stored at second precision
  // 20 messages whose OLDEST is the already-stored message: 19 are new
  h.drop(capture('fx_a', ID.a, msgs(20, { start: base })));
  const r = await h.run();
  assert.deepStrictEqual(r.gaps, []);
  assert.strictEqual(r.saved, 19);
  assert.deepStrictEqual(h.store.readState().flags.gap, []);
  assert.deepStrictEqual(h.readList('gaps.json') || [], []);
  // 20 messages that are all new (ms ts) is still a gap
  h.drop(capture('fx_a', ID.a, msgs(20, { start: base + 3600000 + 537 })));
  assert.strictEqual((await h.run()).gaps.length, 1);
});

test('link set: a blank thread_url gets thread_url and link_verified_at in one update', async () => {
  const h = harness({ tickets: [{ handle: 'other_one' }, { handle: 'fx_a' }] });
  h.drop(capture('@Fx_A', ID.a, msgs(2)));
  const r = await h.run();
  assert.deepStrictEqual(r.links, { set: 1, cleared: 0 });
  assert.strictEqual(h.cell(3, 'thread_url'), url(ID.a));
  assert.strictEqual(h.cell(3, 'link_verified_at'), STAMP);
  assert.strictEqual(h.cell(2, 'thread_url'), '');
  assert.deepStrictEqual(r.newUsernames, []);
  const sheetWrites = h.sheet.calls.filter((c) => c.op === 'batchUpdateValues' && c.data.some((d) => d.range.startsWith('Tickets!')));
  const cols = sheetWrites.flatMap((c) => c.data.map((d) => d.range)).sort();
  assert.deepStrictEqual(cols, ['Tickets!AP3', 'Tickets!AS3']);
});

test('link: a ticket already holding this id is left alone, only a blank link_verified_at is filled', async () => {
  const h = harness({ tickets: [{ handle: 'fx_a', url: url(ID.a), verified: '2026-11-01 09:00' }, { handle: 'fx_b', url: url(ID.b) }] });
  h.drop(capture('fx_a', ID.a, msgs(2)));
  h.drop(capture('fx_b', ID.b, msgs(2)));
  const r = await h.run();
  assert.strictEqual(h.cell(2, 'link_verified_at'), '2026-11-01 09:00', 'no refresh');
  assert.strictEqual(h.cell(3, 'link_verified_at'), STAMP);
  assert.strictEqual(h.cell(3, 'thread_url'), url(ID.b));
  assert.strictEqual(r.links.set, 1);
});

test('link conflict: another ticket holding the thread id loses its thread_url, with a warn row and a Link Review entry', async () => {
  const h = harness({ tickets: [{ handle: 'fx_y', url: url(ID.a), verified: '2026-11-01 09:00' }, { handle: 'fx_x' }] });
  h.drop(capture('fx_x', ID.a, msgs(2)));
  const r = await h.run();
  assert.deepStrictEqual(r.links, { set: 1, cleared: 1 });
  assert.strictEqual(h.cell(2, 'thread_url'), '');
  assert.strictEqual(h.cell(2, 'link_verified_at'), '', 'cleared together with thread_url');
  assert.strictEqual(h.cell(3, 'thread_url'), url(ID.a));
  assert.strictEqual(h.cell(3, 'link_verified_at'), STAMP);
  const w = h.log().filter((l) => l.job === 'link');
  assert.strictEqual(w.length, 1);
  assert.strictEqual(w[0].status, 'warn');
  assert.ok(w[0].detail.includes('fx_y') && w[0].detail.includes(ID.a));
  const review = h.readList('link-review.json');
  assert.strictEqual(review.length, 1);
  assert.deepStrictEqual({ ...review[0], at: 'x' }, { handle: 'fx_y', old_thread_url: url(ID.a), seen_username: 'fx_x', at: 'x', reason: 'username-mismatch' });
  assert.ok(Number.isFinite(Date.parse(review[0].at)));
});

test('a username with no ticket: transcript saved, no link written, listed in newUsernames', async () => {
  const h = harness({ tickets: [{ handle: 'fx_a' }] });
  h.drop(capture('fx_ghost', ID.c, msgs(3)));
  const r = await h.run();
  assert.deepStrictEqual(r.newUsernames, ['fx_ghost']);
  assert.strictEqual(r.saved, 3);
  assert.strictEqual(r.links.set, 0);
  assert.strictEqual(h.sheet.calls.filter((c) => c.op === 'batchUpdateValues').length, 0);
  const nu = h.readList('new-usernames.json');
  assert.deepStrictEqual(nu.map((x) => [x.username, x.thread_fbid, x.held_by]), [['fx_ghost', ID.c, null]]);
  // Seen again: deduped by username in the file, but still reported.
  h.drop(capture('fx_ghost', ID.c, msgs(3, { start: Date.UTC(2026, 10, 27, 11, 0, 0) })));
  assert.deepStrictEqual((await h.run()).newUsernames, ['fx_ghost']);
  assert.strictEqual(h.readList('new-usernames.json').length, 1);
});

test('excluded handles: transcript saved and link verified, but nothing is queued', async () => {
  const h = harness({ tickets: [{ handle: 'fx_dnc', dnc: true, url: url(ID.b), verified: '2026-11-01 09:00' }, { handle: 'fx_ok', url: url(ID.a), verified: '2026-11-01 09:00' }, { handle: 'fx_new', dnc: true }] });
  h.drop(capture('fx_dnc', ID.b, msgs(2, { start: Date.UTC(2026, 10, 20, 10, 0, 0) })));
  h.drop(capture('fx_ok', ID.a, msgs(2, { start: Date.UTC(2026, 10, 20, 10, 0, 0) })));
  await h.run();
  h.drop(capture('fx_dnc', ID.b, msgs(20, { start: Date.UTC(2026, 10, 25, 10, 0, 0) })));
  h.drop(capture('fx_ok', ID.a, msgs(20, { start: Date.UTC(2026, 10, 25, 10, 0, 0) })));
  h.drop(capture('fx_new', ID.c, msgs(2)));
  const r = await h.run();
  assert.deepStrictEqual(r.gaps.map((g) => g.handle).sort(), ['fx_dnc', 'fx_ok']);
  assert.strictEqual(h.stored('fx_dnc').length, 22);
  assert.strictEqual(h.cell(4, 'thread_url'), url(ID.c), 'link verified for an excluded handle');
  assert.strictEqual(h.cell(4, 'link_verified_at'), STAMP);

  const rows = [['fx_dnc', true, url(ID.b)], ['fx_ok', '', url(ID.a)], ['fx_new', true, url(ID.c)]];
  const tickets = rows.map(([handle, dnc, thread_url]) => ({ handle, dnc, thread_url, link_verified_at: '2026-11-28 12:00', next_action_due: '2026-11-01' }));
  const ex = exclusions.build({ tickets, excludeRows: [], followingHandles: [] });
  const q = queue.build({ tickets, exclusions: ex, links: [], flags: h.store.readState().flags, todayDate: '2026-11-28' });
  assert.deepStrictEqual(q.map((i) => i.handle), ['fx_ok'], 'only the non-excluded handle is queued');
});

test('all link writes of one run go through a single tickets.commit', async () => {
  const h = harness({ tickets: [{ handle: 'fx_a' }, { handle: 'fx_b' }, { handle: 'fx_c', url: url(ID.a) }] });
  const real = T.commit;
  let n = 0;
  T.commit = (...a) => { n++; return real(...a); };
  try {
    h.drop(capture('fx_a', ID.a, msgs(2)));
    h.drop(capture('fx_b', ID.b, msgs(2)));
    h.drop(capture('fx_a', ID.a, msgs(3, { start: Date.UTC(2026, 10, 27, 12, 0, 0) })));
    const r = await h.run();
    assert.strictEqual(n, 1);
    assert.deepStrictEqual(r.links, { set: 2, cleared: 1 });
    n = 0;
    await h.run(); // nothing left to do
    assert.strictEqual(n, 0);
  } finally { T.commit = real; }
});

test('a Conflict on the link write keeps the transcripts, files go to done/, and one error row is logged', async () => {
  const h = harness({ tickets: [{ handle: 'fx_a' }] });
  h.sheet.hooks.afterRead = (op, range) => {
    if (op === 'get' && range.startsWith('Tickets!A1:')) { h.sheet.hooks.afterRead = null; h.sheet.setCell('Tickets', 2, S.COL.thread_url, url(ID.old)); } // Coach edits mid-run
  };
  h.drop(capture('fx_a', ID.a, msgs(2)));
  const r = await h.run();
  assert.strictEqual(r.saved, 2);
  assert.strictEqual(r.links.set, 0);
  assert.strictEqual(h.cell(2, 'thread_url'), url(ID.old), 'her edit is not clobbered');
  assert.deepStrictEqual(h.files(), []);
  assert.deepStrictEqual(h.log().filter((l) => l.status === 'error').map((l) => [l.job, l.detail]), [['reader', 'ingest: link write Conflict']]);
});

test('a Conflict on one ticket does not stop the other links', async () => {
  const h = harness({ tickets: [{ handle: 'fx_a' }, { handle: 'fx_b' }] });
  h.sheet.hooks.afterRead = (op, range) => {
    if (op === 'get' && range.startsWith('Tickets!A1:')) { h.sheet.hooks.afterRead = null; h.sheet.setCell('Tickets', 2, S.COL.thread_url, url(ID.old)); }
  };
  h.drop(capture('fx_a', ID.a, msgs(2)));
  h.drop(capture('fx_b', ID.b, msgs(2)));
  const r = await h.run();
  assert.strictEqual(h.cell(2, 'thread_url'), url(ID.old));
  assert.strictEqual(h.cell(3, 'thread_url'), url(ID.b));
  assert.strictEqual(r.links.set, 1);
  assert.strictEqual(h.log().filter((l) => l.status === 'error').length, 1);
});

test('a capture with no username is skipped and moved to done/, never guessed', async () => {
  const h = harness({ tickets: [{ handle: 'fx_a' }] });
  h.drop(capture('', ID.a, msgs(2)));
  const r = await h.run();
  assert.strictEqual(r.saved, 0);
  assert.strictEqual(r.skipped, 1);
  assert.deepStrictEqual(h.files(), []);
  assert.strictEqual(h.files('done').length, 1);
  assert.deepStrictEqual(fs.existsSync(h.transcriptsRoot) ? fs.readdirSync(h.transcriptsRoot) : [], []);
});

test('offline (client null): transcripts are saved, no Sheet access, links untouched', async () => {
  const h = harness({ tickets: [{ handle: 'fx_a' }] });
  h.drop(capture('fx_a', ID.a, msgs(2)));
  const r = await h.run({ client: null });
  assert.strictEqual(r.saved, 2);
  assert.deepStrictEqual(r.links, { set: 0, cleared: 0 });
  assert.strictEqual(h.sheet.calls.length, 0);
  assert.strictEqual(h.cell(2, 'thread_url'), '');
});

test('a failing Sheet read logs one error row (short code, no text) and returns instead of throwing', async () => {
  const h = harness({ tickets: [{ handle: 'fx_a' }] });
  const failLoad = { ...h.sheet.client, get: async (rg) => { if (rg.startsWith('Tickets!A1')) throw Object.assign(new Error('boom synthetic text'), { code: 'ECONNRESET' }); return h.sheet.client.get(rg); } };
  h.drop(capture('fx_a', ID.a, msgs(2)));
  const r = await h.run({ client: failLoad });
  assert.strictEqual(r.saved, 2, 'transcripts survive');
  assert.deepStrictEqual(h.files(), []);
  assert.strictEqual(r.error, 'ingest: ECONNRESET');
  assert.deepStrictEqual(h.log().filter((l) => l.status === 'error').map((l) => [l.job, l.detail]), [['reader', 'ingest: ECONNRESET']]);
  assert.ok(!JSON.stringify(h.log()).includes('synthetic'));
});

test('a SystemLog that cannot be written never makes run() throw', async () => {
  const h = harness({ tickets: [{ handle: 'fx_a' }] });
  const broken = { ...h.sheet.client, meta: async () => { throw new Error('down'); } };
  h.drop(capture('fx_a', ID.a, msgs(2)));
  const r = await h.run({ client: broken });
  assert.strictEqual(r.saved, 2);
  assert.ok(r.error);
});

test('no captures: nothing read, nothing written', async () => {
  const h = harness();
  const r = await h.run();
  assert.deepStrictEqual(r, { saved: 0, newUsernames: [], gaps: [], links: { set: 0, cleared: 0 }, captures: 0, skipped: 0, skipped_group: 0, verified: [] });
  assert.ok(!fs.existsSync(h.store.lockFile), 'the ingest lock is released');
  assert.strictEqual(h.sheet.calls.length, 0);
});

test('logs and the Sheet never carry message text', async () => {
  const h = harness({ tickets: [{ handle: 'fx_y', url: url(ID.a) }, { handle: 'fx_a' }] });
  h.drop(capture('fx_a', ID.a, msgs(20)));
  h.drop(capture('fx_ghost', ID.c, msgs(2)));
  await h.run();
  const all = JSON.stringify(h.sheet.rows('SystemLog')) + JSON.stringify(h.sheet.rows('Tickets'));
  assert.ok(!all.includes('synthetic'));
});

for (const order of ['x first', 'y first']) {
  test(`link swap (${order}): two tickets holding each other's thread, both captured in one run, are both corrected with no clear`, async () => {
    const h = harness({ tickets: [{ handle: 'fx_x', url: url(ID.b), verified: '2026-11-01 09:00' }, { handle: 'fx_y', url: url(ID.a), verified: '2026-11-01 09:00' }] });
    const cx = capture('fx_x', ID.a, msgs(2)); // x really owns A, y really owns B
    const cy = capture('fx_y', ID.b, msgs(2));
    if (order === 'x first') { h.drop(cx); h.drop(cy); } else { h.drop(cy); h.drop(cx); }
    const r = await h.run();
    assert.deepStrictEqual(r.links, { set: 2, cleared: 0 });
    assert.strictEqual(r.error, undefined);
    assert.strictEqual(h.cell(2, 'thread_url'), url(ID.a));
    assert.strictEqual(h.cell(3, 'thread_url'), url(ID.b));
    assert.strictEqual(h.cell(2, 'link_verified_at'), STAMP);
    assert.strictEqual(h.cell(3, 'link_verified_at'), STAMP);
    assert.strictEqual(h.readList('link-review.json'), null);
    assert.strictEqual(h.log().filter((l) => l.job === 'link').length, 0);
  });

  test(`link: y wrongly holds x's thread but y's own capture is another thread (${order})`, async () => {
    const h = harness({ tickets: [{ handle: 'fx_x' }, { handle: 'fx_y', url: url(ID.a), verified: '2026-11-01 09:00' }] });
    const cx = capture('fx_x', ID.a, msgs(2)); // x's capture is A, y's capture is B
    const cy = capture('fx_y', ID.b, msgs(2));
    if (order === 'x first') { h.drop(cx); h.drop(cy); } else { h.drop(cy); h.drop(cx); }
    const r = await h.run();
    assert.deepStrictEqual(r.links, { set: 2, cleared: 0 });
    assert.strictEqual(h.cell(2, 'thread_url'), url(ID.a));
    assert.strictEqual(h.cell(3, 'thread_url'), url(ID.b));
    assert.strictEqual(h.cell(3, 'link_verified_at'), STAMP);
  });
}

test('an Exclude-tab handle with no ticket is not listed as a new username', async () => {
  const h = harness({ tickets: [{ handle: 'fx_a' }], exclude: [['fx_blocked', 'manual', '2026-11-01']] });
  h.drop(capture('fx_blocked', ID.b, msgs(2)));
  h.drop(capture('fx_ghost', ID.c, msgs(2)));
  const r = await h.run();
  assert.strictEqual(r.saved, 4, 'transcripts are still saved');
  assert.deepStrictEqual(r.newUsernames, ['fx_ghost']);
  assert.deepStrictEqual(h.readList('new-usernames.json').map((x) => x.username), ['fx_ghost']);
});

test('two usernames claiming one thread id: warn row, neither linked, both listed when ticketless', async () => {
  const h = harness({ tickets: [{ handle: 'fx_a' }] });
  h.drop(capture('fx_a', ID.b, msgs(2)));
  h.drop(capture('fx_ghost', ID.b, msgs(2)));
  const r = await h.run();
  assert.strictEqual(h.cell(2, 'thread_url'), '');
  assert.deepStrictEqual(r.newUsernames, ['fx_ghost']);
  assert.deepStrictEqual(h.log().filter((l) => l.job === 'link').map((l) => [l.status, l.detail]), [['warn', 'collision ' + ID.b]]);
  const h2 = harness({ tickets: [{ handle: 'fx_other' }] });
  h2.drop(capture('fx_g1', ID.b, msgs(2)));
  h2.drop(capture('fx_g2', ID.b, msgs(2)));
  assert.deepStrictEqual((await h2.run()).newUsernames, ['fx_g1', 'fx_g2']);
});

test('an unparseable capture goes to failed/ with one error row, not done/', async () => {
  const h = harness({ tickets: [{ handle: 'fx_a' }] });
  const dir = path.join(h.root, 'data', 'captures', '2026-11-28');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${NOW}-${ID.a}.json`), '{ not json');
  const r = await h.run();
  assert.strictEqual(r.skipped, 1);
  assert.deepStrictEqual(h.files(), []);
  assert.deepStrictEqual(h.files('done'), []);
  assert.strictEqual(h.files('failed').length, 1);
  assert.deepStrictEqual(h.log().filter((l) => l.status === 'error').map((l) => [l.job, l.detail]), [['reader', 'ingest: capture unreadable']]);
});

// ---------- final-review fixes (I2, I3, I6, I7, I8) ----------

test('I2: a ticketless username in a thread a ticket holds clears that ticket (thread_url and link_verified_at), warns, lists it', async () => {
  const h = harness({ tickets: [{ handle: 'fx_holder', url: url(ID.a), verified: '2026-11-01 09:00' }, { handle: 'fx_b' }] });
  h.drop(capture('fx_renamed', ID.a, msgs(2)));
  const r = await h.run();
  assert.strictEqual(r.error, undefined);
  assert.deepStrictEqual(r.links, { set: 0, cleared: 1 });
  assert.deepStrictEqual([h.cell(2, 'thread_url'), h.cell(2, 'link_verified_at')], ['', '']);
  assert.deepStrictEqual(h.log().filter((l) => l.job === 'link').map((l) => [l.status, l.detail]),
    [['warn', `cleared fx_holder ${ID.a}, thread belongs to fx_renamed`]]);
  const review = h.readList('link-review.json');
  assert.deepStrictEqual(review.map((x) => ({ ...x, at: 'x' })), [{ handle: 'fx_holder', old_thread_url: url(ID.a), seen_username: 'fx_renamed', at: 'x', reason: 'username-mismatch' }]);
  assert.deepStrictEqual(h.readList('new-usernames.json').map((x) => [x.username, x.held_by]), [['fx_renamed', ['fx_holder']]]);
  assert.deepStrictEqual(r.newUsernames, ['fx_renamed']);
});

test('I2: the swap-safety and collision rules still hold for a ticketless username', async () => {
  // the holder has its own capture this run (of another thread): never cleared
  const h = harness({ tickets: [{ handle: 'fx_holder', url: url(ID.a), verified: '2026-11-01 09:00' }] });
  h.drop(capture('fx_ghost', ID.a, msgs(2)));
  h.drop(capture('fx_holder', ID.b, msgs(2)));
  const r = await h.run();
  assert.strictEqual(r.links.cleared, 0);
  assert.strictEqual(h.cell(2, 'thread_url'), url(ID.b), 'its own capture moves it to its own thread');
  // two usernames claiming the held thread: ambiguous, nothing cleared
  const h2 = harness({ tickets: [{ handle: 'fx_holder', url: url(ID.a), verified: '2026-11-01 09:00' }] });
  h2.drop(capture('fx_g1', ID.a, msgs(2)));
  h2.drop(capture('fx_g2', ID.a, msgs(2)));
  const r2 = await h2.run();
  assert.strictEqual(r2.links.cleared, 0);
  assert.strictEqual(h2.cell(2, 'thread_url'), url(ID.a));
});

test('I6: a handle on two Tickets rows: transcript saved, link step skipped with one warn and one review entry a day, no error', async () => {
  const h = harness({ tickets: [{ handle: 'fx_dup' }, { handle: 'fx_dup' }, { handle: 'fx_ok' }] });
  h.drop(capture('fx_dup', ID.a, msgs(2)));
  h.drop(capture('fx_ok', ID.b, msgs(2)));
  const r = await h.run();
  assert.strictEqual(r.error, undefined);
  assert.strictEqual(r.saved, 4);
  assert.deepStrictEqual([h.cell(2, 'thread_url'), h.cell(3, 'thread_url'), h.cell(4, 'thread_url')], ['', '', url(ID.b)]);
  const warns = () => h.log().filter((l) => l.job === 'link');
  assert.deepStrictEqual(warns().map((l) => [l.status, l.detail]), [['warn', 'duplicate ticket fx_dup: link step skipped']]);
  assert.strictEqual(h.log().filter((l) => l.status === 'error').length, 0);
  assert.deepStrictEqual(h.readList('link-review.json').map((x) => [x.handle, x.reason]), [['fx_dup', 'duplicate-ticket']]);
  h.drop(capture('fx_dup', ID.a, msgs(2, { start: Date.UTC(2026, 10, 27, 11, 0, 0) })));
  await h.run();
  assert.strictEqual(warns().length, 1, 'once per handle per Dublin day');
  assert.strictEqual(h.readList('link-review.json').length, 1);
  // a duplicated holder of a thread someone else proves is not cleared either
  const h2 = harness({ tickets: [{ handle: 'fx_dup', url: url(ID.a) }, { handle: 'fx_dup' }, { handle: 'fx_x' }] });
  h2.drop(capture('fx_x', ID.a, msgs(2)));
  const r2 = await h2.run();
  assert.strictEqual(r2.error, undefined);
  assert.strictEqual(h2.cell(2, 'thread_url'), url(ID.a));
  assert.strictEqual(h2.cell(4, 'thread_url'), url(ID.a));
});

test('I7: an ingested capture consumes its verify items, logging proven | mismatch | no-ticket to verify-log.json', async () => {
  const h = harness({ tickets: [{ handle: 'fx_a', url: url(ID.a) }, { handle: 'fx_b', url: url(ID.b) }, { handle: 'fx_other' }] });
  const st = h.store.readState();
  st.verify = [{ threadId: ID.a, handle: 'fx_a' }, { threadId: ID.b, handle: 'fx_b' }, { threadId: ID.c, handle: 'fx_c' }, { threadId: ID.old, handle: 'fx_keep' }];
  h.store.writeState(st);
  h.drop(capture('fx_a', ID.a, msgs(2)));
  h.drop(capture('fx_other', ID.b, msgs(2)));
  h.drop(capture('fx_stranger', ID.c, msgs(2)));
  const r = await h.run();
  assert.deepStrictEqual(r.verified.map((v) => [v.threadId, v.outcome]), [[ID.a, 'proven'], [ID.b, 'mismatch'], [ID.c, 'no-ticket']]);
  assert.deepStrictEqual(h.store.readState().verify, [{ threadId: ID.old, handle: 'fx_keep' }]);
  const vl = h.readList('verify-log.json');
  assert.deepStrictEqual(vl.map((x) => [x.threadId, x.handle, x.seen_username, x.outcome]),
    [[ID.a, 'fx_a', 'fx_a', 'proven'], [ID.b, 'fx_b', 'fx_other', 'mismatch'], [ID.c, 'fx_c', 'fx_stranger', 'no-ticket']]);
  // the queue no longer offers them
  const q = queue.build({ tickets: [], exclusions: exclusions.build({ tickets: [], excludeRows: [], followingHandles: [] }), links: h.store.readState().verify, flags: {}, todayDate: '2026-11-28' });
  assert.deepStrictEqual(q.map((i) => i.threadId), [ID.old]);
});

test('I7: offline, only proven verify items are consumed; the rest wait for a run that can read Tickets', async () => {
  const h = harness();
  const st = h.store.readState();
  st.verify = [{ threadId: ID.a, handle: 'fx_a' }, { threadId: ID.b, handle: 'fx_b' }];
  h.store.writeState(st);
  h.drop(capture('fx_a', ID.a, msgs(2)));
  h.drop(capture('fx_someone', ID.b, msgs(2)));
  const r = await h.run({ client: null });
  assert.deepStrictEqual(r.verified, [{ threadId: ID.a, outcome: 'proven' }]);
  assert.deepStrictEqual(h.store.readState().verify, [{ threadId: ID.b, handle: 'fx_b' }]);
});

test('I8: a group thread (user_count != 1) is skipped whole: no transcript, no link, file to done/', async () => {
  const h = harness({ tickets: [{ handle: 'fx_a' }] });
  h.drop(capture('fx_a', ID.a, msgs(3), { user_count: 3 }));
  h.drop(capture('fx_a', ID.b, msgs(3), { user_count: undefined }));
  const r = await h.run();
  assert.deepStrictEqual([r.skipped_group, r.saved, r.links.set], [2, 0, 0]);
  assert.deepStrictEqual(h.stored('fx_a'), []);
  assert.strictEqual(h.cell(2, 'thread_url'), '');
  assert.deepStrictEqual(h.files(), []);
  assert.strictEqual(h.files('done').length, 2);
});

test('I3: a second ingest waits briefly, then skips while the lock is held; a stale lock is taken over', async () => {
  const h = harness({ tickets: [{ handle: 'fx_a' }] });
  h.drop(capture('fx_a', ID.a, msgs(2)));
  const release = await h.store.acquireIngestLock();
  assert.ok(release);
  const t0 = Date.now();
  const r = await h.run({ lockWaitMs: 150 });
  assert.ok(Date.now() - t0 >= 100, 'it waited');
  assert.deepStrictEqual([r.locked, r.saved, r.captures], [true, 0, 0]);
  assert.strictEqual(h.files().length, 1, 'nothing touched');
  assert.strictEqual(h.log().length, 0, 'a skip is not an error');
  assert.strictEqual(await h.store.acquireIngestLock({ waitMs: 0 }), null, 'exclusive');
  release();
  assert.strictEqual((await h.run()).saved, 2);
  // a lock left by a crashed holder (older than 10 min) is taken over
  fs.writeFileSync(h.store.lockFile, '{}\n');
  const old = new Date(Date.now() - 11 * 60000);
  fs.utimesSync(h.store.lockFile, old, old);
  h.drop(capture('fx_a', ID.a, msgs(2, { start: Date.UTC(2026, 10, 27, 11, 0, 0) })));
  const r3 = await h.run({ lockWaitMs: 0 });
  assert.strictEqual(r3.locked, undefined);
  assert.strictEqual(r3.saved, 2);
});

test('I3: transcript-tool save drops messages not newer than the stored newest + 1 s; its CLI save holds the ingest lock', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-'));
  const m = (ts, text) => ({ sender: 'lead', text, ts });
  const p = (list) => ({ display_name: 'Fixture', thread_url: 'u', new_messages: list, last_message_at: list.length ? list[list.length - 1].ts : '', last_message_preview: 'synthetic' });
  TT.save('fx_t', p([m('2026-11-27T10:00:00+00:00', 'synthetic one'), m('2026-11-27T10:05:00+00:00', 'synthetic two')]), { root });
  const r = TT.save('fx_t', p([m('2026-11-27T10:05:00.500+00:00', 'synthetic two again'), m('2026-11-27T10:05:01+00:00', 'synthetic edge'), m('2026-11-27T10:06:00+00:00', 'synthetic three')]), { root });
  assert.deepStrictEqual([r.added, r.dropped], [1, 2]);
  assert.deepStrictEqual(TT.readMessages('fx_t', { root }).map((x) => x.text), ['synthetic one', 'synthetic two', 'synthetic three']);
  assert.strictEqual(r.meta.message_count, 3);
  const none = TT.save('fx_t', p([m('2026-11-27T10:00:00+00:00', 'synthetic old')]), { root });
  assert.strictEqual(none.added, 0);
  assert.strictEqual(none.meta.last_message_at, '2026-11-27T10:06:00+00:00', 'an all-old payload never moves last_message_at back');
  fs.rmSync(root, { recursive: true, force: true });
  const src = fs.readFileSync(path.join(__dirname, '..', '_tools', 'cli', 'transcript-tool.js'), 'utf8');
  const cli = src.slice(src.indexOf("cmd === 'save'"), src.indexOf("cmd === 'list'"));
  assert.match(cli, /acquireIngestLock\(/);
  assert.match(cli, /ingest\.lock is held/);
});

test('I3 dedupe: a message 1-2 s after the stored newest (second-precision) is still saved by ingest', async () => {
  const h = harness({ tickets: [{ handle: 'fx_a' }] });
  const S0 = Date.UTC(2026, 10, 27, 10, 0, 0);
  h.drop(capture('fx_a', ID.a, [{ ts: S0 + 300, out: false, type: 'TEXT', text: 'synthetic first' }]));
  await h.run();
  assert.strictEqual(h.stored('fx_a').length, 1); // stored as S0 (seconds)
  h.drop(capture('fx_a', ID.a, [{ ts: S0 + 1500, out: true, type: 'TEXT', text: 'synthetic second' }, { ts: S0 + 300, out: false, type: 'TEXT', text: 'synthetic first' }]));
  const r = await h.run();
  assert.strictEqual(r.saved, 1);
  assert.deepStrictEqual(h.stored('fx_a').map((m) => m.text), ['synthetic first', 'synthetic second']);
});

// Phase 8: API captures carry no thread_fbid (API conversation ids are not web thread ids).
test('P8: an API capture (no thread_fbid) saves its transcript but never sets or clears a link, and consumes no verify item', async () => {
  const h = harness({ tickets: [{ handle: 'fx_a', url: url(ID.a), verified: '2026-11-20 10:00' }, { handle: 'fx_b' }] });
  const st = h.store.readState(); st.verify = [{ threadId: ID.a, handle: 'fx_a' }]; h.store.writeState(st);
  const api = (u, m) => { const c = capture(u, undefined, m, { source: 'api', conv_id: 'aWdfZAG1fake' }); delete c.thread_fbid; return c; };
  h.drop(api('fx_a', msgs(3)));
  h.drop(api('fx_b', msgs(2)));
  const r = await h.run();
  assert.strictEqual(r.saved, 5);
  assert.deepStrictEqual(r.links, { set: 0, cleared: 0 });
  assert.strictEqual(h.cell(2, 'thread_url'), url(ID.a));
  assert.strictEqual(h.cell(2, 'link_verified_at'), '2026-11-20 10:00');
  assert.strictEqual(h.cell(3, 'thread_url'), '');
  assert.deepStrictEqual(h.store.readState().verify, [{ threadId: ID.a, handle: 'fx_a' }]);
});

test('P8: an API capture of 40 messages that reaches back past the stored newest is not a gap', async () => {
  const h = harness({ tickets: [{ handle: 'fx_a' }] });
  h.drop(capture('fx_a', ID.a, msgs(3, { start: Date.UTC(2026, 10, 27, 9, 0, 0) })));
  await h.run();
  const c = capture('fx_a', undefined, msgs(40, { start: Date.UTC(2026, 10, 27, 9, 1, 0) }), { source: 'api' });
  delete c.thread_fbid;
  h.drop(c);
  const r = await h.run();
  assert.deepStrictEqual(r.gaps, []);
  assert.ok(r.saved > 0);
});
