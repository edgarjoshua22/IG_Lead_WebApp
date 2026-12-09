// Match Review (6b step 2b): the admin page's read, the confirm / reject tap, and Health's waiting line.
import { test } from 'node:test';
import assert from 'node:assert';
import { createApp } from '../src/worker/app.ts';
import { fakeSheets, baseTabs, cookie, SECRET, NOW } from './fake.ts';
import { toSerial } from '../src/worker/time.ts';
import schemaMod from '../../03_sheet/sheets/schema.js';

const S = schemaMod as { NEW_TABS: Record<string, string[]> };
const secrets = { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csecret', SESSION_SECRET: SECRET };
const OWNER = 'owner@example.com';
const ADMIN = 'admin@example.com';

function tabs(withTab = true) {
  const t = baseTabs();
  if (withTab) {
    t.MatchReview = [S.NEW_TABS.MatchReview.slice(),
      ['s_a', toSerial(NOW - 2 * 86_400_000), 'Ann_A', 'Test killshot post', 'killshot', 'Hey Ann! Saw you liked it', '', '', ''],
      ['s_b', toSerial(NOW - 86_400_000), 'bea_b', 'Test killshot post', 'killshot', '(no message text on the PC)', 'reject', 'Admin', toSerial(NOW - 3600_000)],
    ];
  }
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
    return { status: res.status, json: await res.json().catch(() => null) as any };
  };
  return { sheets, req, t };
}

test('Match Review routes are admin only', async () => {
  const { req } = setup();
  assert.strictEqual((await req('GET', '/api/admin/matches')).status, 401);
  assert.strictEqual((await req('GET', '/api/admin/matches', OWNER)).status, 403);
  assert.strictEqual((await req('POST', '/api/admin/matches/s_a', OWNER, { decision: 'confirm' })).status, 403);
});

test('GET /api/admin/matches: the published items, a newer tap on top, and the template messages', async () => {
  const { req, t } = setup();
  t.Actions.push([toSerial(NOW - 60_000), 'bea_b', 'match_confirm', 's_b', '', 'Admin']);
  const r = await req('GET', '/api/admin/matches', ADMIN);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.ready, true);
  assert.deepStrictEqual(r.json.items.map((i: any) => [i.send_id, i.handle, i.decision]), [['s_a', 'ann_a', ''], ['s_b', 'bea_b', 'confirm']]);
  assert.strictEqual(r.json.items[0].text, 'Hey Ann! Saw you liked it');
  assert.match(r.json.items[0].sent_at, /^2026-11-30 /);
  assert.deepStrictEqual(r.json.templates['Test killshot post'], ['Hey NAME! Saw you liked the post', 'Want the recipe?']);
});

test('POST a decision: one Actions row + one SystemLog row; same decision again writes nothing; unknown id is 409', async () => {
  const { req, t } = setup();
  const before = t.Actions.length;
  const r = await req('POST', '/api/admin/matches/s_a', ADMIN, { decision: 'confirm' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(t.Actions.length, before + 1);
  assert.deepStrictEqual(t.Actions[t.Actions.length - 1].slice(1), ['ann_a', 'match_confirm', 's_a', '', 'Admin']);
  const log = t.SystemLog[t.SystemLog.length - 1];
  assert.deepStrictEqual([log[1], log[2], log[3]], ['dashboard', 'ok', 'match confirm s_a by admin@example.com']);
  // The tap shows at once (read from the Actions tail), and a repeat is a no-op.
  const g = await req('GET', '/api/admin/matches', ADMIN);
  assert.strictEqual(g.json.items[0].decision, 'confirm');
  assert.strictEqual((await req('POST', '/api/admin/matches/s_a', ADMIN, { decision: 'confirm' })).status, 200);
  assert.strictEqual(t.Actions.length, before + 1);
  // Changing her mind before the PC applies it: a newer row.
  assert.strictEqual((await req('POST', '/api/admin/matches/s_a', ADMIN, { decision: 'reject' })).status, 200);
  assert.strictEqual(t.Actions[t.Actions.length - 1][2], 'match_reject');
  assert.strictEqual((await req('POST', '/api/admin/matches/s_gone', ADMIN, { decision: 'reject' })).status, 409);
  assert.strictEqual((await req('POST', '/api/admin/matches/s_a', ADMIN, { decision: 'maybe' })).status, 400);
});

test('no MatchReview tab yet: the page says not set up, a tap is 503, and Today and Health still work', async () => {
  const { req } = setup(tabs(false));
  const r = await req('GET', '/api/admin/matches', ADMIN);
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual([r.json.ready, r.json.items], [false, []]);
  assert.strictEqual((await req('POST', '/api/admin/matches/s_a', ADMIN, { decision: 'confirm' })).status, 503);
  assert.strictEqual((await req('GET', '/api/today', OWNER)).status, 200);
  const h = await req('GET', '/api/health', ADMIN);
  assert.strictEqual(h.status, 200);
  assert.strictEqual(h.json.matches, null);
});

test('Health: partial matches waiting and decided counts', async () => {
  const { req } = setup();
  const h = await req('GET', '/api/health', ADMIN);
  assert.strictEqual(h.status, 200);
  assert.deepStrictEqual(h.json.matches, { waiting: 1, decided: 1 });
});

test('a changed MatchReview header is reported, not guessed at', async () => {
  const t = tabs();
  t.MatchReview[0] = ['send_id', 'handle'];
  const { req } = setup(t);
  assert.strictEqual((await req('GET', '/api/admin/matches', ADMIN)).status, 503);
  const h = await req('GET', '/api/health', ADMIN);
  assert.strictEqual(h.status, 200);
  assert.deepStrictEqual(h.json.matches, { error: true });
});
