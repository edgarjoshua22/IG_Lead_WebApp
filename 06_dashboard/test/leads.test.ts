// 6b step 2: the Leads page, the lead card for leads not on Today, and the admin Link Review and Exclusions lists.
import { test } from 'node:test';
import assert from 'node:assert';
import { createApp } from '../src/worker/app.ts';
import { toSerial } from '../src/worker/time.ts';
import { fakeSheets, baseTabs, cookie, ticket, SECRET, NOW, D } from './fake.ts';
import { leadsFromWire } from '../src/web/api.ts';

const secrets = { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csecret', SESSION_SECRET: SECRET };
const OWNER = 'owner@example.com';
const ADMIN = 'admin@example.com';

// Two leads not on Today: old_a (nurture, with a LeadState row and messages) and new_a (no LeadState row, a name on
// its ticket only); need_a appears twice on Tickets (a duplicate row) and must be listed once.
function tabs() {
  const t = baseTabs();
  t.Tickets.push(
    ticket({ handle: 'old_a', name: 'Olive Old', stage: '9-Nurture', source: 'story_like', warmth_1_5: 3, priority_score: 12, first_seen: '2026-10-01' }),
    ticket({ handle: 'new_a', name: 'Nina New', stage: '0-New', source: 'post_like' }),
    ticket({ handle: 'Need_A', stage: '3-Replied' }),
  );
  t.LeadState.push(['old_a', 'us', toSerial(NOW - 20 * D), toSerial(NOW - 30 * D), toSerial(NOW - 20 * D), 'Olive O.', JSON.stringify([{ from: 'us', at: '2026-11-12 10:00:00', text: 'checking in' }])]);
  return t;
}
function setup(t = tabs()) {
  const sheets = fakeSheets(t);
  const app = createApp({ sheets, secrets, now: () => NOW });
  const req = async (method: string, path: string, who?: string, body?: unknown) => {
    const h: Record<string, string> = {};
    if (who) h.cookie = await cookie(who);
    if (method !== 'GET') h['x-crm'] = '1';
    if (body !== undefined) h['content-type'] = 'application/json';
    const res = await app.request(`https://dash.example${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    let json: any = null;
    try { json = await res.clone().json(); } catch { /* none */ }
    return { status: res.status, json };
  };
  return { sheets, req, t };
}

test('/api/leads: every visible lead once, never an excluded, followed, dnc or unclear one; 401 without a session', async () => {
  const { req } = setup();
  assert.strictEqual((await req('GET', '/api/leads')).status, 401);
  const r = await req('GET', '/api/leads', OWNER);
  assert.strictEqual(r.status, 200);
  const leads = leadsFromWire(r.json).leads;
  const hs = leads.map((l: any) => l.handle);
  assert.deepStrictEqual([...hs].sort(), ['call_a', 'fu_a', 'need_a', 'need_b', 'new_a', 'old_a']);
  const all = JSON.stringify(r.json);
  for (const h of ['ex_a', 'unc_a', 'fol_a', 'dnc_a']) assert.ok(!all.includes(h), h);
  const old = leads.find((l: any) => l.handle === 'old_a')!;
  assert.deepStrictEqual({ name: old.name, stage: old.stage, source: old.source, priority: old.priority, firstSeen: old.firstSeen },
    { name: 'Olive O.', stage: '9-Nurture', source: 'story_like', priority: 12, firstSeen: '2026-10-01 00:00' });
  assert.strictEqual(old.lastAt.slice(0, 10), '2026-11-12');
  assert.strictEqual(leads.find((l: any) => l.handle === 'new_a')!.name, 'Nina New');
  assert.strictEqual(leads.find((l: any) => l.handle === 'new_a')!.lastAt, '');
  assert.ok(r.json.stages.includes('9-Nurture'));
});

test('/api/leads: an empty Following tab shows nobody (fail-closed); a moved Tickets column is a 503', async () => {
  const t = tabs();
  t.Following = [t.Following[0]];
  const r = await setup(t).req('GET', '/api/leads', OWNER);
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json.leads.handle, []);
  assert.strictEqual(r.json.followingOk, false);
  const t2 = tabs();
  t2.Tickets[0][10] = 'origin'; // column K is no longer `source`
  assert.strictEqual((await setup(t2).req('GET', '/api/leads', OWNER)).status, 503);
});

test('/api/lead opens a lead who is not on Today, with LeadState messages; excluded ones stay 404', async () => {
  const { req } = setup();
  const r = await req('GET', '/api/lead/old_a', OWNER);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.display_name, 'Olive O.');
  assert.strictEqual(r.json.stage, '9-Nurture');
  assert.deepStrictEqual(r.json.sections, []);
  assert.deepStrictEqual(r.json.excerpt.map((e: any) => e.text), ['checking in']);
  const n = await req('GET', '/api/lead/new_a', OWNER);
  assert.strictEqual(n.status, 200);
  assert.strictEqual(n.json.display_name, 'Nina New');
  assert.deepStrictEqual(n.json.excerpt, []);
  for (const h of ['ex_a', 'unc_a', 'fol_a', 'dnc_a', 'nobody']) assert.strictEqual((await req('GET', `/api/lead/${h}`, OWNER)).status, 404, h);
});

test('a lead not on Today: stage and note are saved, Done / No / outcome refused (409)', async () => {
  const { req, t } = setup();
  const row = t.Tickets.findIndex((r) => r[0] === 'old_a');
  assert.strictEqual((await req('POST', '/api/lead/old_a/act', OWNER, { kind: 'stage', stage: '3-Replied', stage_seen: '9-Nurture' })).status, 200);
  assert.strictEqual(t.Tickets[row][21], '3-Replied');
  assert.strictEqual((await req('POST', '/api/lead/old_a/act', OWNER, { kind: 'done' })).status, 409);
  assert.strictEqual((await req('POST', '/api/lead/old_a/act', OWNER, { kind: 'outcome', value: 'signed' })).status, 409);
  assert.strictEqual((await req('POST', '/api/lead/fol_a/act', OWNER, { kind: 'note', text: 'x' })).status, 404);
});

test('a stage change shows on the Leads page at once (the leads cache is cleared by a write)', async () => {
  const { req } = setup();
  await req('GET', '/api/leads', OWNER);
  await req('POST', '/api/lead/old_a/act', OWNER, { kind: 'stage', stage: '3-Replied', stage_seen: '9-Nurture' });
  const r = await req('GET', '/api/leads', OWNER);
  assert.strictEqual(leadsFromWire(r.json).leads.find((l) => l.handle === 'old_a')!.stage, '3-Replied');
});

test('admin Link Review: link warnings newest first with the handle; Exclusions newest first with the following age', async () => {
  const t = tabs();
  t.SystemLog.push(
    [toSerial(NOW - 3 * D), 'link', 'warn', 'cleared need_b 111, thread belongs to someone'],
    [toSerial(NOW - 2 * D), 'link', 'warn', 'duplicate ticket need_a: link step skipped'],
    [toSerial(NOW - D), 'reader', 'warn', 'not a link row'],
  );
  t.Exclude.push(['zed_a', 'time_waster', '2026-11-20'], ['Yan_A', 'manual', '2026-11-20']);
  const { req } = setup(t);
  for (const p of ['/api/admin/links', '/api/admin/exclusions']) assert.strictEqual((await req('GET', p, OWNER)).status, 403, p);
  const l = await req('GET', '/api/admin/links', ADMIN);
  assert.deepStrictEqual(l.json.items.map((i: any) => [i.kind, i.handle]), [['duplicate', 'need_a'], ['cleared', 'need_b']]);
  const e = await req('GET', '/api/admin/exclusions', ADMIN);
  assert.deepStrictEqual(e.json.rows.map((r: any) => [r.handle, r.reason, r.added]), [['yan_a', 'manual', '2026-11-20'], ['zed_a', 'time_waster', '2026-11-20'], ['ex_a', 'manual', '2026-11-01']]);
  assert.strictEqual(e.json.followingCount, 2);
  assert.strictEqual(e.json.followingAgeDays, 1);
});

// ---- App speed (2026-12-04): the card finds the row from the cached handle column ----------------------------------
const gets = (sheets: { calls: { op: string }[] }) => sheets.calls.filter((c) => c.op === 'get').length;

test('a warm card asks Google once, for a lead on Today and for one who is not', async () => {
  const { req, sheets } = setup();
  for (const h of ['need_a', 'old_a']) {
    assert.strictEqual((await req('GET', `/api/lead/${h}`, OWNER)).status, 200, h);
    const before = gets(sheets);
    const r = await req('GET', `/api/lead/${h}`, OWNER);
    assert.strictEqual(r.status, 200, h);
    assert.strictEqual(gets(sheets) - before, 1, h);
  }
  const o = await req('GET', '/api/lead/old_a', OWNER);
  assert.strictEqual(o.json.display_name, 'Olive O.');
  assert.deepStrictEqual(o.json.excerpt.map((e: any) => e.text), ['checking in']);
  const a = await req('GET', '/api/lead/need_a', OWNER);
  assert.strictEqual(a.json.notes, 'likes running');
});

test('a LeadState row that moved since the cached read is not used for another lead', async () => {
  const { req, t } = setup();
  assert.strictEqual((await req('GET', '/api/lead/old_a', OWNER)).status, 200);
  const i = t.LeadState.findIndex((r) => r[0] === 'old_a');
  t.LeadState[i] = ['someone_else', 'us', '', '', '', 'Wrong Person', JSON.stringify([{ from: 'us', at: 'x', text: 'not hers' }])];
  const r = await req('GET', '/api/lead/old_a', OWNER);
  assert.strictEqual(r.status, 200);
  assert.notStrictEqual(r.json.display_name, 'Wrong Person');
  assert.deepStrictEqual(r.json.excerpt, []);
});

test('a ticket added after the cached handle column still opens (the full search runs)', async () => {
  const t = tabs();
  const sheets = fakeSheets(t);
  let clock = NOW;
  const app = createApp({ sheets, secrets, now: () => clock });
  const get = async (path: string) => {
    const res = await app.request(`https://dash.example${path}`, { headers: { cookie: await cookie(OWNER, clock + D) } });
    return { status: res.status, json: await res.json().catch(() => null) as any };
  };
  assert.strictEqual((await get('/api/today')).status, 200);          // snapshot read at +0 s
  clock = NOW + 50_000;
  assert.strictEqual((await get('/api/leads')).status, 200);          // handle column read at +50 s
  t.Tickets.splice(1, 0, ticket({ handle: 'late_a', name: 'Lara Late', stage: '0-New', notes: 'added late' }));
  clock = NOW + 70_000;                                               // snapshot fresh again, handle column still cached
  const r = await get('/api/lead/late_a');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.notes, 'added late');
  const b = await get('/api/lead/need_a');                            // every row shifted down by one: still need_a's
  assert.strictEqual(b.json.notes, 'likes running');
});

test('a LeadState tab whose columns changed does not stop a Today lead\'s card from opening', async () => {
  const t = tabs();
  t.LeadState[0] = ['handle', 'who', 'x', 'y', 'z', 'name'];
  const r = await setup(t).req('GET', '/api/lead/need_a', OWNER);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.notes, 'likes running');
});
