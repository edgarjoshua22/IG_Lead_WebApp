import { test } from 'node:test';
import assert from 'node:assert';
import { createApp } from '../src/worker/app.ts';
import { fakeSheets, baseTabs, cookie, SECRET, NOW } from './fake.ts';

const secrets = { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csecret', SESSION_SECRET: SECRET };
function setup(tabs = baseTabs(), now = NOW) {
  const sheets = fakeSheets(tabs);
  const app = createApp({ sheets, secrets, now: () => now });
  const req = async (method: string, path: string, who?: string, body?: unknown, headers: Record<string, string> = {}) => {
    const h: Record<string, string> = { ...headers };
    if (who) h.cookie = await cookie(who);
    if (method !== 'GET' && !('x-crm' in h)) h['x-crm'] = '1';
    if (body !== undefined) h['content-type'] = 'application/json';
    const res = await app.request(`https://dash.example${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    let json: any = null;
    try { json = await res.clone().json(); } catch { /* html */ }
    return { status: res.status, json, res };
  };
  return { sheets, app, req, tabs };
}
const OWNER = 'owner@example.com';
const ADMIN = 'admin@example.com';
const ROUTES: [string, string][] = [['GET', '/api/me'], ['GET', '/api/today'], ['GET', '/api/lead/need_a'], ['GET', '/api/leads'], ['GET', '/api/outbox'], ['GET', '/api/health'],
  ['GET', '/api/admin/links'], ['GET', '/api/admin/exclusions'], ['GET', '/api/admin/matches'], ['POST', '/api/admin/matches/s_x'],
  ['POST', '/api/outbox/x/approve'], ['POST', '/api/outbox/x/cancel'], ['POST', '/api/brief/retry'], ['POST', '/api/wa/pause'], ['POST', '/api/wa/resume'], ['GET', '/api/sync'], ['POST', '/api/sync'], ['POST', '/api/reader/mode'], ['POST', '/api/reader/read']];
const cfg = (tabs: Record<string, unknown[][]>, k: string) => tabs.Config.find((r) => r[0] === k)![1];

test('every /api route is 401 without a session, with a forged or expired cookie, or for an inactive or unknown user', async () => {
  const { req, app } = setup();
  const forged = 'crm_session=eyJlbWFpbCI6ImFkbWluQGV4YW1wbGUuY29tIiwiZXhwIjo5OTk5OTk5OTk5OTk5fQ.forged';
  for (const [m, p] of ROUTES) {
    assert.strictEqual((await req(m, p)).status, 401, `${m} ${p} no cookie`);
    assert.strictEqual((await req(m, p, undefined, undefined, { cookie: forged })).status, 401, `${m} ${p} forged`);
    assert.strictEqual((await req(m, p, 'gone@example.com')).status, 401, `${m} ${p} inactive`);
    assert.strictEqual((await req(m, p, 'stranger@example.com')).status, 401, `${m} ${p} unknown`);
  }
  const expired = await cookie(ADMIN, NOW - 1);
  assert.strictEqual((await app.request('https://dash.example/api/me', { headers: { cookie: expired } })).status, 401);
});

test('owner gets 403 on every admin route; a POST without x-crm is 403', async () => {
  const { req } = setup();
  for (const [m, p] of ROUTES.filter(([, p]) => !['/api/me', '/api/today', '/api/lead/need_a', '/api/leads', '/api/sync'].includes(p))) {
    assert.strictEqual((await req(m, p, OWNER)).status, 403, `${m} ${p}`);
  }
  assert.strictEqual((await req('POST', '/api/wa/pause', ADMIN, undefined, { 'x-crm': '' })).status, 403);
});

test('/api/today: the TodayList in order; leads excluded, followed, dnc or unclear since the PC sync never present', async () => {
  const { req } = setup();
  const r = await req('GET', '/api/today', OWNER);
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json.needs.map((n: any) => [n.handle, n.days]), [['need_a', 2], ['need_b', 1]]);
  assert.deepStrictEqual(r.json.followUps.map((n: any) => n.handle), ['fu_a']);
  assert.deepStrictEqual(r.json.calls.map((n: any) => [n.handle, n.when, n.time]), [['call_a', 'today', '15:00']]);
  const all = JSON.stringify(r.json);
  for (const h of ['ex_a', 'unc_a', 'fol_a', 'dnc_a']) assert.ok(!all.includes(h), h);
  assert.strictEqual(r.json.stale, false);
  assert.strictEqual(r.json.followingOk, true);
});

test('stale flag after 30 min without a sync; an empty Following tab excludes everyone (fail-closed)', async () => {
  const tabs = baseTabs();
  tabs.Config[3][1] = '2026-12-02 11:00:00';
  tabs.Following = [tabs.Following[0]];
  const r = await setup(tabs).req('GET', '/api/today', OWNER);
  assert.strictEqual(r.json.stale, true);
  assert.strictEqual(r.json.followingOk, false);
  assert.deepStrictEqual([r.json.needs.length, r.json.followUps.length, r.json.calls.length], [0, 0, 0]);
});

test('/api/lead: verified thread link and excerpt; unverified link falls back to the profile; excluded and unclear are 404', async () => {
  const { req } = setup();
  const a = await req('GET', '/api/lead/NEED_A', OWNER);
  assert.strictEqual(a.json.igUrl, 'https://www.instagram.com/direct/t/1234567890/');
  assert.strictEqual(a.json.first, 'Alpha');
  assert.deepStrictEqual(a.json.excerpt.map((m: any) => m.text), ['hello there']);
  const b = await req('GET', '/api/lead/need_b', OWNER);
  assert.strictEqual(b.json.igUrl, 'https://www.instagram.com/need_b/');
  for (const h of ['ex_a', 'unc_a', 'fol_a', 'dnc_a', 'nobody']) assert.strictEqual((await req('GET', `/api/lead/${h}`, ADMIN)).status, 404, h);
});

test('approve: a pending row becomes approved by the admin with one SystemLog row; an edited body is written', async () => {
  const { req, tabs } = setup();
  const r = await req('POST', '/api/outbox/brief-2026-12-02-063000/approve', ADMIN, { status_seen: 'pending', body: 'Edited brief' });
  assert.strictEqual(r.status, 200);
  const row = tabs.Outbox[1];
  assert.deepStrictEqual([row[4], row[5], row[6]], ['Edited brief', 'approved', ADMIN]);
  assert.strictEqual(typeof row[7], 'number');
  const logs = tabs.SystemLog.filter((x) => x[1] === 'dashboard');
  assert.strictEqual(logs.length, 1);
  assert.strictEqual(logs[0][3], 'approve outbox brief-2026-12-02-063000 by admin@example.com');
});

test('approve or cancel refused (409, nothing written) when the row changed or is sending/sent; unknown id 404', async () => {
  const { req, sheets } = setup();
  assert.strictEqual((await req('POST', '/api/outbox/brief-2026-12-02-063000/approve', ADMIN, { status_seen: 'failed' })).status, 409);
  assert.strictEqual((await req('POST', '/api/outbox/outbounds-2026-12-01-230000/approve', ADMIN, { status_seen: 'sending' })).status, 409);
  assert.strictEqual((await req('POST', '/api/outbox/notice-2026-12-02-063500-ab12/cancel', ADMIN, { status_seen: 'sent' })).status, 409);
  assert.strictEqual((await req('POST', '/api/outbox/nope/approve', ADMIN, { status_seen: 'pending' })).status, 404);
  assert.ok(!sheets.calls.some((c) => c.op === 'update' || c.op === 'append'));
});

test('cancel a pending row leaves approval cells blank', async () => {
  const { req, tabs } = setup();
  assert.strictEqual((await req('POST', '/api/outbox/brief-2026-12-02-063000/cancel', ADMIN, { status_seen: 'pending' })).status, 200);
  assert.strictEqual(tabs.Outbox[1][5], 'cancelled');
  assert.strictEqual(tabs.Outbox[1][6], '');
});

test('Retry brief sets the Config flag; refused once the brief of today is sent or may have gone', async () => {
  const s1 = setup();
  assert.strictEqual((await s1.req('POST', '/api/brief/retry', ADMIN)).status, 200);
  assert.strictEqual(cfg(s1.tabs, 'retry_brief_requested'), true);
  for (const status of ['sent', 'sending', 'check']) {
    const tabs = baseTabs();
    tabs.Outbox[1][5] = status;
    const r = await setup(tabs).req('POST', '/api/brief/retry', ADMIN);
    assert.strictEqual(r.status, 409, status);
    assert.strictEqual(cfg(tabs, 'retry_brief_requested'), false);
  }
});

test('pause and resume write Config wa_paused and log each', async () => {
  const { req, tabs } = setup();
  await req('POST', '/api/wa/pause', ADMIN);
  assert.strictEqual(cfg(tabs, 'wa_paused'), true);
  await req('POST', '/api/wa/resume', ADMIN);
  assert.strictEqual(cfg(tabs, 'wa_paused'), false);
  assert.strictEqual(tabs.SystemLog.filter((x) => x[1] === 'dashboard').length, 2);
});

test('reader mode (Edgar 2026-12-11): admin sets on / auto / off in Config, logged; anything else 400; health shows it', async () => {
  const { req, tabs } = setup();
  assert.strictEqual((await req('POST', '/api/reader/mode', ADMIN, { mode: 'on' })).status, 200);
  assert.strictEqual(cfg(tabs, 'reader_mode'), 'on');
  assert.strictEqual((await req('GET', '/api/health', ADMIN)).json.readerMode, 'on');
  assert.strictEqual((await req('POST', '/api/reader/mode', ADMIN, { mode: 'max' })).status, 400);
  assert.strictEqual(cfg(tabs, 'reader_mode'), 'on');
  await req('POST', '/api/reader/mode', ADMIN, { mode: 'off' });
  assert.strictEqual(cfg(tabs, 'reader_mode'), 'off');
  assert.strictEqual(tabs.SystemLog.filter((x) => x[1] === 'dashboard').length, 2);
});

test('outbox (newest first) and health for admin', async () => {
  const { req } = setup();
  const o = await req('GET', '/api/outbox', ADMIN);
  assert.deepStrictEqual(o.json.rows.map((r: any) => r.outbox_id), ['notice-2026-12-02-063500-ab12', 'brief-2026-12-02-063000', 'outbounds-2026-12-01-230000']);
  assert.strictEqual(o.json.retry.allowed, true);
  const h = await req('GET', '/api/health', ADMIN);
  assert.match(h.json.wa.detail, /state=ready/);
  assert.strictEqual(h.json.followingCount, 2);
});

test('a Sheet failure is a 503 with a plain message, never the error text', async () => {
  const s = setup();
  s.sheets.failNext = true;
  const r = await s.req('GET', '/api/today', OWNER);
  assert.strictEqual(r.status, 503);
  assert.ok(!JSON.stringify(r.json).includes('boom'));
});

test('sign-in: state mismatch refused, unknown email refused, listed email gets a Secure HttpOnly session', async () => {
  const { app } = setup();
  assert.strictEqual((await app.request('https://dash.example/auth/callback?code=x&state=y')).status, 400);
  const login = await app.request('https://dash.example/auth/login');
  assert.strictEqual(login.status, 302);
  assert.match(login.headers.get('location') || '', /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?client_id=cid&redirect_uri=https%3A%2F%2Fdash\.example%2Fauth%2Fcallback/);
  const stateCookie = (login.headers.get('set-cookie') || '').split(';')[0];
  const state = new URL(login.headers.get('location')!).searchParams.get('state')!;
  const as = (email: string) => async (url: string) => (url.includes('/token')
    ? new Response(JSON.stringify({ access_token: 'at' }))
    : new Response(JSON.stringify({ email, email_verified: true })));
  const stranger = createApp({ sheets: fakeSheets(baseTabs()), secrets, now: () => NOW, fetcher: as('stranger@example.com') });
  assert.strictEqual((await stranger.request(`https://dash.example/auth/callback?code=c&state=${state}`, { headers: { cookie: stateCookie } })).status, 403);
  const owner = createApp({ sheets: fakeSheets(baseTabs()), secrets, now: () => NOW, fetcher: as('Owner@Example.com') });
  const ok = await owner.request(`https://dash.example/auth/callback?code=c&state=${state}`, { headers: { cookie: stateCookie } });
  assert.strictEqual(ok.status, 302);
  assert.match(ok.headers.getSetCookie().join('\n'), /crm_session=[^;]+;.*HttpOnly.*Secure/i);
  const wrongState = await owner.request(`https://dash.example/auth/callback?code=c&state=other`, { headers: { cookie: stateCookie } });
  assert.strictEqual(wrongState.status, 400);
});

test('a moved Tickets column fails the read (503) instead of showing wrong data', async () => {
  const tabs = baseTabs();
  const hdr = tabs.Tickets[0] as string[];
  [hdr[21], hdr[22]] = [hdr[22], hdr[21]]; // stage no longer in column V
  const r = await setup(tabs).req('GET', '/api/today', OWNER);
  assert.strictEqual(r.status, 503);
});

test('health reads only the last 600 SystemLog rows', async () => {
  const tabs = baseTabs();
  const old = tabs.SystemLog.slice(1);
  tabs.SystemLog = [tabs.SystemLog[0], ...Array.from({ length: 2000 }, (_, i) => [1, 'old', 'ok', 'row ' + i]), ...old];
  const s = setup(tabs);
  const h = await s.req('GET', '/api/health', ADMIN);
  assert.match(h.json.reader.detail, /status=active/);
  const get = s.sheets.calls.filter((c) => c.op === 'get' && c.range.startsWith('SystemLog'));
  assert.deepStrictEqual(get.map((c) => c.range), ['SystemLog!A1404:D2003']);
});

test('health steps back past blank grid rows and old chunks until both heartbeats are found (at most 5 chunks)', async () => {
  const tabs = baseTabs();
  const hb = tabs.SystemLog.slice(1);
  tabs.SystemLog = [tabs.SystemLog[0], ...hb, ...Array.from({ length: 900 }, (_, i) => [1, 'old', 'ok', 'row ' + i])];
  const s = setup(tabs);
  s.sheets.blankGridRows = 700; // grid larger than the data
  const h = await s.req('GET', '/api/health', ADMIN);
  assert.match(h.json.wa.detail, /state=ready/);
  assert.match(h.json.reader.detail, /status=active/);
  const gets = s.sheets.calls.filter((c) => c.op === 'get' && c.range.startsWith('SystemLog')).map((c) => c.range);
  assert.deepStrictEqual(gets, ['SystemLog!A1004:D1603', 'SystemLog!A404:D1003', 'SystemLog!A2:D403']);
});

test('the dashboard SystemLog row and approved_at are written as formatted date cells', async () => {
  const { req, sheets } = setup();
  await req('POST', '/api/outbox/brief-2026-12-02-063000/approve', ADMIN, { status_seen: 'pending' });
  const upd = sheets.calls.find((c) => c.op === 'update')!;
  assert.strictEqual(upd.range, 'Outbox@1,4');
  assert.ok(typeof (upd.values![0][3] as { date: number }).date === 'number');
  const app = sheets.calls.find((c) => c.op === 'append')!;
  assert.ok(typeof (app.values![0][0] as { date: number }).date === 'number');
});

test('the lead page finds its ticket row by handle: a ticket inserted at the top never shows another lead\'s notes', async () => {
  const { req, tabs } = setup();
  const a = await req('GET', '/api/lead/need_a', OWNER);
  assert.strictEqual(a.json.notes, 'likes running');
  (tabs.Tickets as unknown[][]).splice(1, 0, tabs.Tickets[3].slice()); // a ticket inserted at the top; snapshot still cached
  const b = await req('GET', '/api/lead/need_a', OWNER);
  assert.strictEqual(b.json.notes, 'likes running');
  assert.strictEqual(b.json.stage, '3-Replied');
});

test('P8: Health shows the newest job=meta error, and nothing once a newer meta row is ok', async () => {
  const { toSerial } = await import('../src/worker/time.ts');
  const tabs = baseTabs();
  tabs.SystemLog.push([toSerial(NOW - 120_000), 'meta', 'error', 'meta token: 400 code 190']);
  const h = await setup(tabs).req('GET', '/api/health', ADMIN);
  assert.strictEqual(h.json.meta.detail, 'meta token: 400 code 190');
  assert.ok(h.json.meta.ts);
  tabs.SystemLog.push([toSerial(NOW - 60_000), 'meta', 'ok', 'meta token ok again']);
  assert.strictEqual((await setup(tabs).req('GET', '/api/health', ADMIN)).json.meta, null);
  assert.strictEqual((await setup().req('GET', '/api/health', ADMIN)).json.meta, null);
});

test('P8: the daily usage and step rows do not clear the Meta error on Health', async () => {
  const { toSerial } = await import('../src/worker/time.ts');
  const tabs = baseTabs();
  tabs.SystemLog.push([toSerial(NOW - 180_000), 'meta', 'error', 'meta token: 400 code 190']);
  tabs.SystemLog.push([toSerial(NOW - 120_000), 'meta', 'ok', 'usage 2026-12-03: calls 0, peak call 0%, cpu 0%, time 0%, step 1, trips 0']);
  tabs.SystemLog.push([toSerial(NOW - 60_000), 'meta', 'warn', 'api step 2 -> 1']);
  assert.strictEqual((await setup(tabs).req('GET', '/api/health', ADMIN)).json.meta.detail, 'meta token: 400 code 190');
});

test('Sync: any signed-in user asks once; a second tap while it runs writes nothing; GET says running until the PC is done', async () => {
  const s = setup();
  const r = await s.req('POST', '/api/sync', OWNER);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(cfg(s.tabs, 'scan_requested'), NOW);
  assert.ok(s.tabs.SystemLog.some((x) => /sync requested by owner@example.com/.test(String(x[3]))));
  assert.deepStrictEqual((await s.req('GET', '/api/sync', OWNER)).json, { requested: NOW, done: 0, running: true });
  const logs = s.tabs.SystemLog.length;
  const again = setup(s.tabs, NOW + 60_000);
  assert.deepStrictEqual((await again.req('POST', '/api/sync', ADMIN)).json, { ok: true, requested: NOW });
  assert.strictEqual(cfg(s.tabs, 'scan_requested'), NOW, 'still the first request');
  assert.strictEqual(s.tabs.SystemLog.length, logs);
  s.tabs.Config.find((x) => x[0] === 'scan_done')![1] = NOW;
  assert.deepStrictEqual((await again.req('GET', '/api/sync', OWNER)).json, { requested: NOW, done: NOW, running: false });
  const later = setup(s.tabs, NOW + 120_000);
  assert.deepStrictEqual((await later.req('POST', '/api/sync', OWNER)).json, { ok: true, requested: NOW + 120_000 });
});

test('Sync: a request the PC never answered stops counting as running after 15 min', async () => {
  const s = setup();
  await s.req('POST', '/api/sync', OWNER);
  const late = setup(s.tabs, NOW + 16 * 60_000);
  assert.strictEqual((await late.req('GET', '/api/sync', OWNER)).json.running, false);
  assert.strictEqual((await late.req('POST', '/api/sync', OWNER)).json.requested, NOW + 16 * 60_000);
});

test('POST /api/reader/read (Edgar 2026-12-11): admin asks the Chrome reader for new followers or one post\'s likers now', async () => {
  const { req, tabs } = setup();
  assert.strictEqual((await req('POST', '/api/reader/read', ADMIN, { target: 'followers' })).status, 200);
  assert.match(String(cfg(tabs, 'reader_read')), /^followers\|\d+$/);
  assert.strictEqual((await req('POST', '/api/reader/read', ADMIN, { target: 'DxAbc_12' })).status, 200);
  assert.match(String(cfg(tabs, 'reader_read')), /^DxAbc_12\|\d+$/);
  assert.strictEqual((await req('POST', '/api/reader/read', ADMIN, { target: 'not a code!' })).status, 400);
  assert.match(String(cfg(tabs, 'reader_read')), /^DxAbc_12\|/);
  assert.deepStrictEqual(((await req('GET', '/api/reader/read', ADMIN)).json as any).state, 'asked');
  const row = tabs.Config.find((r: unknown[]) => r[0] === 'reader_read')!;
  row[1] = `${row[1]}|done|14`;
  const done = (await req('GET', '/api/reader/read', ADMIN)).json as any;
  assert.deepStrictEqual([done.target, done.state, done.n], ['DxAbc_12', 'done', 14]);
  row[1] = 'followers|1000|reading';
  assert.strictEqual(((await req('GET', '/api/reader/read', ADMIN)).json as any).state, 'reading');
  row[1] = 'followers|1000';
  assert.strictEqual(((await req('GET', '/api/reader/read', ADMIN)).json as any).state, 'lapsed', 'never taken in 30 min');
});

test('OWASP WSTG: Worker answers carry security headers and no-store; plain http goes to https (2026-12-13)', async () => {
  const { app } = setup();
  const r = await app.request('https://dash.example/api/me');
  assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
  assert.strictEqual(r.headers.get('x-frame-options'), 'DENY');
  assert.strictEqual(r.headers.get('cache-control'), 'no-store');
  assert.match(r.headers.get('content-security-policy') || '', /default-src 'none'/);
  const h = await app.request('http://dash.example/api/me');
  assert.deepStrictEqual([h.status, h.headers.get('location')], [301, 'https://dash.example/api/me']);
  assert.notStrictEqual((await app.request('http://localhost/api/me')).status, 301);
});
