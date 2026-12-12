// Meta webhooks -> live hub -> Today (2026-12-09). Synthetic ids and handles only.
import { test } from 'node:test';
import assert from 'node:assert';
import { createHmac } from 'node:crypto';
import { createApp, type LiveStore } from '../src/worker/app.ts';
import { addEvents, after, empty, parseMeta, resolve, sentSince, signatureOk, type LiveState } from '../src/worker/live.ts';
import { fakeSheets, baseTabs, cookie, SECRET, NOW, D } from './fake.ts';
import { SESSION_COOKIE, signValue } from '../src/worker/auth.ts';

const APP_SECRET = 'meta-app-secret-not-real';
const secrets = { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csecret', SESSION_SECRET: SECRET, META_VERIFY_TOKEN: 'verify-not-real', META_APP_SECRET: APP_SECRET, HOOK_TOKEN: 'hook-not-real' };

function memLive(): LiveStore & { st: LiveState } {
  const m = {
    st: empty(),
    async add(evs: any, now: number) { m.st = addEvents(m.st, evs, now); return m.st.seq; },
    async resolve(i: string, u: string) { m.st = resolve(m.st, i, u); return m.st.seq; },
    async list(n: number) { return { seq: m.st.seq, events: after(m.st, n) }; },
    async seq() { return m.st.seq; },
    async sent(from: number) { return sentSince(m.st, from); },
    out: new Map<string, number>(),
    async signOut(e: string, at: number) { m.out.set(e, at); },
    async signedOutAt(e: string) { return m.out.get(e) || 0; },
  };
  return m;
}
function setup() {
  const live = memLive();
  const app = createApp({ sheets: fakeSheets(baseTabs()), secrets, now: () => NOW, live });
  const req = (path: string, init: RequestInit = {}) => app.request(`https://dash.example${path}`, init);
  return { live, req };
}
const echo = (mid: string, to: string, at = NOW - 60_000) => ({ sender: { id: 'me' }, recipient: { id: to }, timestamp: at, message: { mid, is_echo: true, text: 'not stored' } });
const body = (...messaging: unknown[]) => JSON.stringify({ object: 'instagram', entry: [{ id: 'me', time: NOW, messaging }] });
const sign = (raw: string, key = APP_SECRET) => 'sha256=' + createHmac('sha256', key).update(raw).digest('hex');
const post = (req: any, raw: string, sig = sign(raw)) => req('/hook/meta', { method: 'POST', body: raw, headers: { 'x-hub-signature-256': sig, 'content-type': 'application/json' } });

test('parseMeta: an echo is her send (the other party = recipient), an inbound is the sender; text is never kept', () => {
  const evs = parseMeta(JSON.parse(body(echo('m1', '555'), { sender: { id: '777' }, recipient: { id: 'me' }, timestamp: 5, message: { mid: 'm2', text: 'hi' } })));
  assert.deepStrictEqual(evs, [{ mid: 'm1', igsid: '555', echo: true, at: NOW - 60_000 }, { mid: 'm2', igsid: '777', echo: false, at: 5000 }]);
  assert.deepStrictEqual(parseMeta({ object: 'page', entry: [] }), []);
  // The App Dashboard Test button's shape.
  const t = { object: 'instagram', entry: [{ id: '0', time: 1, changes: [{ field: 'messages', value: { sender: { id: '12334' }, recipient: { id: '23245' }, timestamp: '1527459824', message: { mid: 'random_mid', text: 'random_text' } } }, { field: 'comments', value: {} }] }] };
  assert.deepStrictEqual(parseMeta(t), [{ mid: 'random_mid', igsid: '12334', echo: false, at: 1527459824000 }]);
});

test('addEvents drops a repeated message id (Meta retries); resolve renumbers and refuses a bad name', () => {
  let s = addEvents(empty(), [{ mid: 'a', igsid: '1', echo: true, at: NOW }, { mid: 'a', igsid: '1', echo: true, at: NOW }], NOW);
  assert.strictEqual(s.events.length, 1);
  assert.strictEqual(resolve(s, '1', 'bad name!'), s);
  s = resolve(s, '1', '@Jane.Doe');
  assert.deepStrictEqual([s.seq, s.events[0].username], [2, 'jane.doe']);
  assert.strictEqual(resolve(s, '1', 'jane.doe'), s, 'same name again: no change, no reload');
  assert.deepStrictEqual(sentSince(s, NOW - 1), [{ handle: 'jane.doe', at: NOW }]);
});

test('signatureOk: right key only', async () => {
  assert.strictEqual(await signatureOk(APP_SECRET, 'x', sign('x')), true);
  assert.strictEqual(await signatureOk(APP_SECRET, 'x', sign('x', 'other')), false);
  assert.strictEqual(await signatureOk(APP_SECRET, 'x', undefined), false);
});

test('GET /hook/meta: the verify handshake answers the challenge only with the right token', async () => {
  const { req } = setup();
  const ok = await req('/hook/meta?hub.mode=subscribe&hub.verify_token=verify-not-real&hub.challenge=123');
  assert.deepStrictEqual([ok.status, await ok.text()], [200, '123']);
  assert.strictEqual((await req('/hook/meta?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=123')).status, 403);
});

test('POST /hook/meta: unsigned or wrongly signed is refused and stores nothing', async () => {
  const { req, live } = setup();
  const raw = body(echo('m1', '555'));
  assert.strictEqual((await post(req, raw, sign(raw, 'other'))).status, 401);
  assert.strictEqual((await req('/hook/meta', { method: 'POST', body: raw })).status, 401);
  assert.strictEqual(live.st.events.length, 0);
});

test('META_APP_SECRET with two comma-separated secrets: a payload signed with either is stored', async () => {
  const live = memLive();
  const app = createApp({ sheets: fakeSheets(baseTabs()), secrets: { ...secrets, META_APP_SECRET: 'first-not-real, ' + APP_SECRET }, now: () => NOW, live });
  const raw = body(echo('m1', '555'));
  const r = await app.request('https://d/hook/meta', { method: 'POST', body: raw, headers: { 'x-hub-signature-256': sign(raw) } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(live.st.events.length, 1);
});

test('/hook/pc needs the hook token; the PC reads events and names the person', async () => {
  const { req, live } = setup();
  await post(req, body(echo('m1', '555')));
  assert.strictEqual((await req('/hook/pc?after=0')).status, 403);
  assert.strictEqual((await req('/hook/pc?after=0', { headers: { 'x-hook-token': 'wrong' } })).status, 403);
  const r = await (await req('/hook/pc?after=0', { headers: { 'x-hook-token': 'hook-not-real' } })).json() as any;
  assert.deepStrictEqual(r.events.map((e: any) => [e.seq, e.igsid, e.echo]), [[1, '555', true]]);
  const res = await req('/hook/pc/resolve', { method: 'POST', headers: { 'x-hook-token': 'hook-not-real' }, body: JSON.stringify({ igsid: '555', username: 'new_f' }) });
  assert.deepStrictEqual(await res.json(), { seq: 2 });
  assert.strictEqual(live.st.events[0].username, 'new_f');
});

test('a Welcome DM she just sent: the follower leaves the list, the card counts it, /api/live moves', async () => {
  const { req } = setup();
  const who = { headers: { cookie: await cookie('owner@example.com') } };
  const before = await (await req('/api/today', who)).json() as any;
  assert.deepStrictEqual(before.followers.map((x: any) => x.handle), ['new_f']);
  const seq0 = (await (await req('/api/live', who)).json() as any).seq;
  await post(req, body(echo('m1', '555')));
  await req('/hook/pc/resolve', { method: 'POST', headers: { 'x-hook-token': 'hook-not-real' }, body: JSON.stringify({ igsid: '555', username: 'new_f' }) });
  assert.notStrictEqual((await (await req('/api/live', who)).json() as any).seq, seq0);
  const after = await (await req('/api/today', who)).json() as any;
  assert.deepStrictEqual(after.followers, []);
  const day = (t: any) => t.metrics.days[t.metrics.days.length - 1];
  assert.strictEqual(day(after).welcome_dms, Math.max(day(before).welcome_dms || 0, 1));
});

test('no hub (local dev) or no secrets: Today still works, the hooks refuse', async () => {
  const app = createApp({ sheets: fakeSheets(baseTabs()), secrets: { GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 'c', SESSION_SECRET: SECRET }, now: () => NOW });
  const who = { headers: { cookie: await cookie('owner@example.com') } };
  assert.strictEqual((await app.request('https://d/api/today', who)).status, 200);
  assert.deepStrictEqual(await (await app.request('https://d/api/live', who)).json(), { seq: 0 });
  assert.strictEqual((await app.request('https://d/hook/meta?hub.mode=subscribe&hub.verify_token=&hub.challenge=1')).status, 403);
  assert.strictEqual((await app.request('https://d/hook/pc?after=0', { headers: { 'x-hook-token': '' } })).status, 403);
});

test('sign-out is a POST with x-crm and revokes that email\'s earlier sessions, a copied cookie included', async () => {
  let t = NOW;
  const app = createApp({ sheets: fakeSheets(baseTabs()), secrets, now: () => t, live: memLive() });
  const old = { headers: { cookie: await cookie('owner@example.com') } }; // a pre-iat cookie: issued exp - 7 days
  const copied = `${SESSION_COOKIE}=${await signValue(SECRET, { email: 'owner@example.com', iat: NOW - 1000, exp: NOW + D })}`;
  assert.strictEqual((await app.request('https://d/api/me', old)).status, 200);
  assert.strictEqual((await app.request('https://d/auth/logout', old)).status, 404); // GET is gone
  assert.strictEqual((await app.request('https://d/auth/logout', { method: 'POST', ...old })).status, 403); // no x-crm
  const out = await app.request('https://d/auth/logout', { method: 'POST', headers: { cookie: copied, 'x-crm': '1' } });
  assert.strictEqual(out.status, 200);
  assert.match(out.headers.get('set-cookie') || '', /crm_session=;.*Max-Age=0/);
  assert.strictEqual((await app.request('https://d/api/me', old)).status, 401);
  assert.strictEqual((await app.request('https://d/api/me', { headers: { cookie: copied } })).status, 401);
  t = NOW + 5000; // signing in again afterwards works
  const fresh = `${SESSION_COOKIE}=${await signValue(SECRET, { email: 'owner@example.com', iat: t, exp: t + D })}`;
  assert.strictEqual((await app.request('https://d/api/me', { headers: { cookie: fresh } })).status, 200);
});
