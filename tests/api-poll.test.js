const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const P = require('../01_capture/instagram/api/pace');
const { MetaStop } = require('../01_capture/instagram/api/graph');
const { pollOnce } = require('../01_capture/instagram/api/poll');

// Invented ids, names and text only. A fake graph stands in for graph.js (same get/igId/state/update surface).
const IG = '17841400000000001';
const NOW = Date.UTC(2026, 11, 4, 15, 0); // Dublin 15:00
const iso = (ms) => new Date(ms).toISOString().replace('.000Z', '+0000');
const H = 3600000;

function fakeGraph({ convs = [], msgs = {}, stopAt = null, state = {} } = {}) {
  let st = { ...P.emptyState(), day: '2026-12-04', igId: IG, ...state };
  const calls = [];
  return {
    calls,
    igId: async () => IG,
    state: () => JSON.parse(JSON.stringify(st)),
    update: (fn) => { st = fn(JSON.parse(JSON.stringify(st))); },
    get: async (p, params, opts) => {
      calls.push({ p, params, opts });
      if (stopAt != null && calls.length >= stopAt) throw new MetaStop('ceiling');
      if (p === `/${IG}/conversations`) {
        const start = params.after ? Number(params.after) : 0;
        const data = convs.slice(start, start + 25);
        const more = start + 25 < convs.length;
        return { data, paging: more ? { cursors: { after: String(start + 25) }, next: 'x' } : {} };
      }
      const m = /^\/(.+)\/messages$/.exec(p);
      const all = msgs[m[1]] || [];
      const start = params.after ? Number(params.after) : 0;
      const data = all.slice(start, start + 25);
      const more = start + 25 < all.length;
      return { data, paging: more ? { cursors: { after: String(start + 25) }, next: 'x' } : {} };
    },
  };
}
const conv = (n, updated) => ({ id: 'c' + n, updated_time: iso(updated), participants: { data: [{ id: IG, username: 'coach' }, { id: '90' + n, username: 'lead' + n }] } });
const msg = (ts, text, out = false) => ({ id: 'm' + ts, created_time: iso(ts), from: { id: out ? IG : '9' }, message: text });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'poll-'));
const files = (dir) => { const out = []; for (const d of fs.existsSync(dir) ? fs.readdirSync(dir) : []) for (const f of fs.readdirSync(path.join(dir, d))) out.push(path.join(dir, d, f)); return out; };

test('first ever poll looks back 24 h only', async () => {
  const g = fakeGraph({ convs: [conv(1, NOW - H), conv(2, NOW - 30 * H)], msgs: { c1: [msg(NOW - H, 'hi')], c2: [msg(NOW - 30 * H, 'old')] } });
  const dir = tmp();
  const r = await pollOnce({ graph: g, capturesDir: dir, readNewestTs: () => 0, clock: () => NOW });
  assert.strictEqual(r.written, 1);
  assert.deepStrictEqual(r.handles, ['lead1'], 'who sent new messages, for the thread-link reload');
  assert.strictEqual(r.conversations, 1);
  assert.ok(g.state().highWater >= NOW - H);
});

test('only conversations newer than the high-water mark are opened', async () => {
  const g = fakeGraph({ convs: [conv(1, NOW - H), conv(2, NOW - 3 * H)], msgs: { c1: [msg(NOW - H, 'hi')] }, state: { highWater: NOW - 2 * H } });
  const r = await pollOnce({ graph: g, capturesDir: tmp(), readNewestTs: () => 0, clock: () => NOW });
  assert.strictEqual(r.written, 1);
  assert.ok(!g.calls.some((c) => c.p === '/c2/messages'));
});

test('paging stops at the newest stored message', async () => {
  const all = Array.from({ length: 60 }, (_, i) => msg(NOW - i * 60000, 'm' + i));
  const g = fakeGraph({ convs: [conv(1, NOW)], msgs: { c1: all }, state: { highWater: NOW - H } });
  const dir = tmp();
  const r = await pollOnce({ graph: g, capturesDir: dir, readNewestTs: () => NOW - 10 * 60000, clock: () => NOW });
  assert.strictEqual(g.calls.filter((c) => c.p === '/c1/messages').length, 1);
  const cap = JSON.parse(fs.readFileSync(files(dir)[0], 'utf8'));
  assert.strictEqual(cap.msgs.length, 25); // the page is kept whole; ingest drops what it already has
  assert.strictEqual(r.historyPages, 0);
});

test('history: at most 3 pages a thread a poll, counted to the history bucket', async () => {
  const all = Array.from({ length: 200 }, (_, i) => msg(NOW - i * 6 * H, 'm' + i)); // goes back weeks
  const g = fakeGraph({ convs: [conv(1, NOW)], msgs: { c1: all }, state: { highWater: NOW - H } });
  const r = await pollOnce({ graph: g, capturesDir: tmp(), readNewestTs: () => 0, clock: () => NOW });
  const pages = g.calls.filter((c) => c.p === '/c1/messages');
  assert.strictEqual(pages.length, 4); // first page + 3 history pages
  assert.deepStrictEqual(pages.map((c) => c.opts.bucket), ['msg', 'history', 'history', 'history']);
  assert.deepStrictEqual(pages.map((c) => c.opts.gap), ['open', 'page', 'page', 'page']);
  assert.strictEqual(r.historyPages, 3);
});

test('a stop mid-poll keeps the files already written and returns the reason', async () => {
  const convs = [conv(1, NOW - 60000), conv(2, NOW - 120000), conv(3, NOW - 180000)];
  const msgs = { c1: [msg(NOW - 60000, 'a')], c2: [msg(NOW - 120000, 'b')], c3: [msg(NOW - 180000, 'c')] };
  const g = fakeGraph({ convs, msgs, stopAt: 3, state: { highWater: NOW - H } }); // list + c1 ok, c2 stops
  const dir = tmp();
  const r = await pollOnce({ graph: g, capturesDir: dir, readNewestTs: () => 0, clock: () => NOW });
  assert.strictEqual(r.stopped, 'ceiling');
  assert.strictEqual(r.written, 1);
  assert.strictEqual(files(dir).length, 1);
  assert.deepStrictEqual(g.state().pending.map((p) => p.id).sort(), ['c2', 'c3']);
});

test('capture file name and content', async () => {
  const g = fakeGraph({ convs: [conv(1, NOW)], msgs: { c1: [msg(NOW, 'hello')] }, state: { highWater: NOW - H } });
  const dir = tmp();
  await pollOnce({ graph: g, capturesDir: dir, readNewestTs: () => 0, clock: () => NOW });
  const [f] = files(dir);
  assert.match(f.replace(/\\/g, '/'), /\/2026-12-04\/\d+-api-[0-9a-f]{12}\.json$/);
  const cap = JSON.parse(fs.readFileSync(f, 'utf8'));
  assert.strictEqual(cap.username, 'lead1');
  assert.strictEqual(cap.user_count, 1);
  assert.ok(!('thread_fbid' in cap));
  assert.deepStrictEqual(cap.msgs, [{ ts: NOW, out: false, type: 'text', text: 'hello' }]);
});

test('readNewestTs gets the lower-cased handle', async () => {
  const seen = [];
  const c = conv(1, NOW); c.participants.data[1].username = 'Lead.One';
  const g = fakeGraph({ convs: [c], msgs: { c1: [msg(NOW, 'x')] }, state: { highWater: NOW - H } });
  await pollOnce({ graph: g, capturesDir: tmp(), readNewestTs: (h) => { seen.push(h); return 0; }, clock: () => NOW });
  assert.deepStrictEqual(seen, ['lead.one']);
});

test('every changed chat opens in one poll (no per-poll cap)', async () => {
  const convs = Array.from({ length: 12 }, (_, i) => conv(i, NOW - (i + 1) * 60000));
  const msgs = Object.fromEntries(convs.map((c, i) => [c.id, [msg(NOW - (i + 1) * 60000, 'x' + i)]]));
  const g = fakeGraph({ convs, msgs, state: { highWater: NOW - 24 * H } });
  const r1 = await pollOnce({ graph: g, capturesDir: tmp(), readNewestTs: () => 0, clock: () => NOW });
  assert.strictEqual(r1.written, 12);
  assert.strictEqual(r1.deferred, 0);
});
