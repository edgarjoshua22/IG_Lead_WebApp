// The phone's in-memory cache (app speed 2026-12-04): the last good answer per GET path, shared in-flight requests,
// emptied by every successful write.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert';
import { peek, load, prefetch, clearCache, post, isStale, MAX_AGE_MS } from '../src/web/api.ts';

let calls: string[] = [];
let answers: Record<string, () => Response> = {};
beforeEach(() => {
  clearCache();
  calls = [];
  answers = {};
  (globalThis as any).fetch = async (path: string, init?: RequestInit) => {
    calls.push(`${init?.method || 'GET'} ${path}`);
    return (answers[path] || (() => new Response('{"error":"x"}', { status: 500 })))();
  };
});
const ok = (v: unknown) => () => new Response(JSON.stringify(v), { status: 200 });

test('peek is empty until a load succeeds, then returns that answer', async () => {
  answers['/api/today'] = ok({ n: 1 });
  assert.strictEqual(peek('/api/today'), undefined);
  assert.deepStrictEqual(await load('/api/today'), { n: 1 });
  assert.deepStrictEqual(peek('/api/today'), { n: 1 });
});

test('two loads of the same path at once make one request', async () => {
  answers['/api/lead/a'] = ok({ h: 'a' });
  prefetch('/api/lead/a');
  const v = await load('/api/lead/a');
  assert.deepStrictEqual(v, { h: 'a' });
  assert.deepStrictEqual(calls, ['GET /api/lead/a']);
});

test('a finished load is not reused: the next load asks again (refresh)', async () => {
  answers['/api/today'] = ok({ n: 1 });
  await load('/api/today');
  answers['/api/today'] = ok({ n: 2 });
  assert.deepStrictEqual(await load('/api/today'), { n: 2 });
  assert.deepStrictEqual(peek('/api/today'), { n: 2 });
  assert.strictEqual(calls.length, 2);
});

test('a failed load stores nothing and keeps the earlier answer; prefetch swallows the error', async () => {
  answers['/api/today'] = ok({ n: 1 });
  await load('/api/today');
  answers['/api/today'] = () => new Response('{"error":"boom"}', { status: 500 });
  await assert.rejects(load('/api/today'), /boom/);
  assert.deepStrictEqual(peek('/api/today'), { n: 1 });
  prefetch('/api/nothing');
  await new Promise((r) => setTimeout(r, 0));
  assert.strictEqual(peek('/api/nothing'), undefined);
});

test('an answer older than the max age is not shown', async () => {
  answers['/api/today'] = ok({ n: 1 });
  await load('/api/today');
  assert.deepStrictEqual(peek('/api/today', MAX_AGE_MS, Date.now() + MAX_AGE_MS - 1000), { n: 1 });
  assert.strictEqual(peek('/api/today', MAX_AGE_MS, Date.now() + MAX_AGE_MS + 1000), undefined);
});

test('a successful write empties the cache; a load it overtook is not stored and rejects as stale (never shown)', async () => {
  answers['/api/today'] = ok({ n: 1 });
  await load('/api/today');
  let release: () => void = () => {};
  answers['/api/lead/a'] = () => new Response(JSON.stringify({ old: true }), { status: 200 });
  const gate = new Promise<void>((r) => { release = r; });
  const realFetch = (globalThis as any).fetch;
  (globalThis as any).fetch = async (p: string, i?: RequestInit) => { if (p === '/api/lead/a') await gate; return realFetch(p, i); };
  const pending = load('/api/lead/a');
  answers['/api/lead/a/act'] = ok({ ok: true });
  await post('/api/lead/a/act', { kind: 'done' });
  assert.strictEqual(peek('/api/today'), undefined);
  release();
  await assert.rejects(pending, (e) => isStale(e));
  assert.strictEqual(peek('/api/lead/a'), undefined);
  assert.strictEqual(isStale(new Error('x')), false);
});

test('a refused write (409: the screen was out of date) empties the cache too', async () => {
  answers['/api/today'] = ok({ n: 1 });
  await load('/api/today');
  answers['/api/lead/a/act'] = () => new Response('{"error":"changed"}', { status: 409 });
  await assert.rejects(post('/api/lead/a/act', { kind: 'done' }), /changed/);
  assert.strictEqual(peek('/api/today'), undefined);
});

test('a touch-down load skips a card fetched in the last minute (no extra Sheets read), not an older one', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  answers['/api/lead/a'] = ok({ h: 'a' });
  await load('/api/lead/a');
  prefetch('/api/lead/a');
  assert.deepStrictEqual(calls, ['GET /api/lead/a']);
  t.mock.timers.tick(61_000);
  prefetch('/api/lead/a');
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(calls, ['GET /api/lead/a', 'GET /api/lead/a']);
});
