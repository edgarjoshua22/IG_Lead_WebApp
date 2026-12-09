const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const C = require('../01_capture/instagram/capture-to-payload');
const TT = require('../_tools/cli/transcript-tool');

const FIX = path.join(__dirname, 'fixtures');
const SAMPLE = JSON.parse(fs.readFileSync(path.join(FIX, 'ig-cap-sample.json'), 'utf8'));
const GOLDEN = (h) => JSON.parse(fs.readFileSync(path.join(FIX, 'cap-golden', h + '.json'), 'utf8'));
const WIN = Date.parse('2026-11-01T00:00:00Z');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'c2p-'));

// The golden files were produced by the pre-refactor build-cap-payloads.js on tests/fixtures/ig-cap-sample.json
// with winStart 2026-11-01T00:00:00Z (synthetic names and text, real timestamps).
test('plan() on 3 archived captures equals the old CLI payload JSON', () => {
  for (const c of SAMPLE) {
    const p = C.plan(C.normalizeCapture(c), [], { winStart: WIN });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(p.payload)), GOLDEN(c.username), c.username);
  }
});

test('the build-cap-payloads CLI is a wrapper with unchanged output (--write payloads and summary lines)', () => {
  const out = tmp();
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', '01_capture', 'instagram', 'build-cap-payloads.js'),
    path.join(FIX, 'ig-cap-sample.json'), '2026-11-01T00:00:00Z', '--write', '--out', out], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  for (const c of SAMPLE) assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(out, c.username + '.json'), 'utf8')), GOLDEN(c.username));
  assert.match(r.stdout, /^fx_alpha \[NEW\] new=4 out=2 in=2 post="Oreo protein balls post"$/m);
  assert.match(r.stdout, /^fx_beta \[NEW\] new=7 out=2 in=5 post=""$/m);
});

test('the CLI usage error is unchanged', () => {
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', '01_capture', 'instagram', 'build-cap-payloads.js')], { encoding: 'utf8' });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /usage: node 01_capture\/instagram\/build-cap-payloads.js <captures.json> <winStartISO> \[--write\] \[--out <dir>\]/);
});

test('the reader capture shape (thread_fbid) gives the same payload as the archived shape', () => {
  const a = SAMPLE[0];
  const reader = { at: 1, source: 'scroll', username: a.username, title: a.title, thread_fbid: a.ids[1], thread_key: 'k', folder: a.folder, read_fields: {}, msgs: a.msgs };
  const pa = C.plan(C.normalizeCapture(a), [], { winStart: WIN }).payload;
  const pr = C.plan(C.normalizeCapture(reader), [], { winStart: WIN }).payload;
  assert.deepStrictEqual(pr, pa);
  assert.strictEqual(pr.thread_url, `https://www.instagram.com/direct/t/${a.ids[1]}/`);
});

test('senders are exactly Coach / lead and empty text becomes a placeholder', () => {
  const p = C.plan(C.normalizeCapture(SAMPLE[0]), [], { winStart: WIN });
  assert.deepStrictEqual([...new Set(p.out.map((m) => m.sender))].sort(), ['Coach', 'lead']);
  assert.ok(p.out.every((m) => m.text.length > 0));
  assert.ok(p.out.some((m) => m.text === '[liked a message]'));
});

test('only messages newer than the stored newest are kept (dedupe by ts)', () => {
  const c = C.normalizeCapture(SAMPLE[2]);
  const all = C.plan(c, [], { winStart: 0 });
  assert.strictEqual(all.out.length, 4);
  const stored = [{ ts: new Date(c.msgs[2].ts).toISOString() }]; // third newest
  const p = C.plan(c, stored, { winStart: 0 });
  assert.strictEqual(p.out.length, 2);
  assert.strictEqual(p.isNew, false);
  const again = C.plan(c, [{ ts: new Date(c.msgs[0].ts).toISOString() }], { winStart: 0 });
  assert.strictEqual(again.out.length, 0);
  assert.strictEqual(again.payload, null);
});

test('CAPPED-20: 20 messages all newer than the stored newest', () => {
  const msgs = Array.from({ length: 20 }, (_, i) => ({ ts: Date.UTC(2026, 10, 20, 10, 0, 0) + i * 60000, out: false, type: 'TEXT', text: 'm' + i }));
  const c = { handle: 'h', msgs, threadId: '1' };
  assert.strictEqual(C.plan(c, [{ ts: '2026-11-19T10:00:00.000Z' }]).capped, true);
  assert.strictEqual(C.plan(c, [{ ts: '2026-11-20T10:05:00.000Z' }]).capped, false, 'overlap with stored');
  assert.strictEqual(C.plan({ ...c, msgs: msgs.slice(0, 19) }, [{ ts: '2026-11-19T10:00:00.000Z' }]).capped, false, 'under the cap');
});

test('INHERIT: a recent label carries over, a label older than 30 days does not', () => {
  const now = Date.UTC(2026, 10, 28);
  const c = { handle: 'h', threadId: '1', msgs: [{ ts: Date.UTC(2026, 10, 27), out: false, type: 'TEXT', text: 'hello' }] };
  const recent = [{ ts: '2026-11-20T10:00:00.000Z', post: 'Macro guide' }];
  const old = [{ ts: '2026-09-20T10:00:00.000Z', post: 'Macro guide' }];
  assert.strictEqual(C.plan(c, recent, { nowMs: now }).payload.new_messages[0].post, 'Macro guide');
  assert.strictEqual(C.plan(c, old, { nowMs: now }).payload.new_messages[0].post, '');
});

test('dub() uses the offset in force on that date', () => {
  assert.strictEqual(C.dub(Date.UTC(2026, 6, 1, 12, 0, 0)), '2026-07-01T13:00:00+01:00');
  assert.strictEqual(C.dub(Date.UTC(2026, 11, 1, 12, 0, 0)), '2026-12-01T12:00:00+00:00');
});

test('transcript-tool exports save/check over a temp root and the CLI keeps its messages', () => {
  const root = tmp();
  assert.strictEqual(TT.check('nobody', { root }), null);
  const res = TT.save('@Fx_One', { display_name: 'Fixture One', thread_url: 'u', new_messages: [{ sender: 'Coach', text: 'hi', ts: '2026-11-20T10:00:00+00:00' }], last_message_at: '2026-11-20T10:00:00+00:00', last_message_preview: 'hi' }, { root });
  assert.strictEqual(res.meta.message_count, 1);
  assert.strictEqual(TT.check('fx_one', { root }).display_name, 'Fixture One');
  assert.strictEqual(TT.readMessages('fx_one', { root }).length, 1);
  assert.throws(() => TT.save('fx_one', { new_messages: [{ sender: 'x', text: 'y', ts: 'not a date' }] }, { root }), (e) => e.rejected && /^REJECTED: new_messages\[0\]\.ts \("not a date"\)/.test(e.message));
  assert.strictEqual(TT.readMessages('fx_one', { root }).length, 1, 'a rejected save writes nothing');

  const cli = (...a) => spawnSync(process.execPath, [path.join(__dirname, '..', '_tools', 'cli', 'transcript-tool.js'), ...a], { encoding: 'utf8' });
  const none = cli('check', 'zz_no_such_handle_fixture');
  assert.strictEqual(none.stdout.trim(), 'NEW');
  const bad = path.join(tmp(), 'p.json');
  fs.writeFileSync(bad, JSON.stringify({ new_messages: [{ sender: 'a', text: 'b', ts: 'x' }] }));
  const rej = cli('save', 'zz_no_such_handle_fixture', bad);
  assert.strictEqual(rej.status, 1);
  assert.match(rej.stderr, /^REJECTED: new_messages\[0\]\.ts \("x"\) is not a valid ISO 8601 timestamp\./);
  assert.match(cli().stderr, /usage: node transcript-tool.js check\|save\|list\|report/);
});
