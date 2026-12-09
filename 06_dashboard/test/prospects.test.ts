// Phase 9: New followers and Post Engagers on Today, the prospect card, and Exclude without a ticket. Synthetic people.
import { test } from 'node:test';
import assert from 'node:assert';
import { createApp } from '../src/worker/app.ts';
import { fakeSheets, baseTabs, cookie, SECRET, NOW } from './fake.ts';

const secrets = { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csecret', SESSION_SECRET: SECRET };
const OWNER = 'owner@example.com';
function setup(tabs = baseTabs()) {
  const sheets = fakeSheets(tabs);
  const app = createApp({ sheets, secrets, now: () => NOW });
  const req = async (method: string, path: string, body?: unknown) => {
    const h: Record<string, string> = { cookie: await cookie(OWNER) };
    if (method !== 'GET') h['x-crm'] = '1';
    if (body !== undefined) h['content-type'] = 'application/json';
    const res = await app.request(`https://dash.example${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    let json: any = null;
    try { json = await res.clone().json(); } catch { /* html */ }
    return { status: res.status, json };
  };
  return { sheets, tabs, req };
}

test('today lists followers then engagers from Prospects; excluded and followed handles are hidden', async () => {
  const e = setup();
  const t = (await e.req('GET', '/api/today')).json;
  assert.deepStrictEqual(t.followers, [{ handle: 'new_f', first: 'Nora', display_name: 'Nora Fake', label: 'Welcome DM', greyed: false, reason: 'followed Tue 1 Dec' }]);
  assert.deepStrictEqual(t.engagers.map((x: any) => x.handle), ['eng_a', 'eng_ready', 'eng_grey']);
});

test('greyed is worked out at read time: from = tomorrow -> greyed "Killshot from Thu 3"; from = today -> Killshot', async () => {
  const t = (await setup().req('GET', '/api/today')).json;
  const by = Object.fromEntries(t.engagers.map((x: any) => [x.handle, x]));
  assert.deepStrictEqual([by.eng_grey.label, by.eng_grey.greyed], ['Killshot from Thu 3', true]);
  assert.deepStrictEqual([by.eng_ready.label, by.eng_ready.greyed], ['Killshot', false]);
  assert.deepStrictEqual([by.eng_a.label, by.eng_a.greyed], ['Killshot', false]);
});

test('an empty Following list hides every prospect', async () => {
  const tabs = baseTabs();
  tabs.Following = [tabs.Following[0]];
  const t = (await setup(tabs).req('GET', '/api/today')).json;
  assert.deepStrictEqual([t.followers, t.engagers], [[], []]);
});

test('a Prospects tab with another header switches the lists off, the page still works', async () => {
  const tabs = baseTabs();
  tabs.Prospects = [['something', 'else']];
  const r = await setup(tabs).req('GET', '/api/today');
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual([r.json.followers, r.json.engagers], [[], []]);
  assert.ok(r.json.needs.length > 0);
});

test('GET /api/lead/<prospect without ticket> -> 200 with the prospect block and the profile link', async () => {
  const r = await setup().req('GET', '/api/lead/eng_grey');
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.deepStrictEqual(r.json.prospect, { label: 'Killshot from Thu 3', greyed: true, reason: 'commented on "Cookies" · follows you' });
  assert.strictEqual(r.json.igUrl, 'https://www.instagram.com/eng_grey/');
  assert.deepStrictEqual(r.json.sections, ['engagers']);
  assert.strictEqual((await setup().req('GET', '/api/lead/ex_a')).status, 404, 'an excluded prospect has no card');
});

test('act exclude on a prospect without ticket -> 200: one Exclude, one Actions, one SystemLog append; no Tickets write', async () => {
  const e = setup();
  const before = e.tabs.Tickets.map((r) => r.slice());
  const r = await e.req('POST', '/api/lead/eng_a/act', { kind: 'exclude' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.deepStrictEqual(e.tabs.Exclude[e.tabs.Exclude.length - 1], ['eng_a', 'manual', '2026-12-02']);
  assert.deepStrictEqual(e.tabs.Actions[e.tabs.Actions.length - 1].slice(1, 4), ['eng_a', 'exclude', 'manual']);
  assert.match(String(e.tabs.SystemLog[e.tabs.SystemLog.length - 1][3]), /^exclude eng_a/);
  assert.deepStrictEqual(e.tabs.Tickets, before);
  assert.ok(!e.sheets.calls.some((c: any) => c.op === 'update' && /Tickets/.test(c.range || '')));
  const t = (await e.req('GET', '/api/today')).json;
  assert.ok(!t.engagers.some((x: any) => x.handle === 'eng_a'));
  assert.strictEqual((await e.req('POST', '/api/lead/eng_a/act', { kind: 'exclude' })).status, 404);
});

test('act stage / note / done on a prospect without ticket -> 404, nothing written', async () => {
  const e = setup();
  for (const body of [{ kind: 'stage', stage: '3-Replied', stage_seen: '' }, { kind: 'note', text: 'x' }, { kind: 'done' }]) {
    assert.strictEqual((await e.req('POST', '/api/lead/new_f/act', body)).status, 404, JSON.stringify(body));
  }
  assert.ok(!e.sheets.calls.some((c: any) => c.op === 'update' || c.op === 'append'));
});

test('sent today (Edgar 2026-12-07): the card counts today\'s Welcome DMs / Killshots from the "sent" rows at once; never listed', async () => {
  const tabs = baseTabs();
  tabs.Prospects.push(
    ['sent', 'sent_w1', 'A', 'A Fake', 'welcome', '', '', '2026-12-02 10:00'],
    ['sent', 'sent_w2', 'B', 'B Fake', 'welcome', '', '', '2026-12-02 11:00'],
    ['sent', 'sent_k1', 'C', 'C Fake', 'killshot', '', '', '2026-12-02 11:30'],
    ['sent', 'sent_old', 'D', 'D Fake', 'welcome', '', '', '2026-12-01 23:00']);
  const t = (await setup(tabs).req('GET', '/api/today')).json;
  // today's DailyCounts row says 1 welcome / 0 killshots; the larger number wins per kind
  assert.deepStrictEqual(t.metrics.week, { from: '2026-11-30', to: '2026-12-02', welcome_dms: 13, killshots: 6, call_bookings: 2, partial: false, days: 3 });
  assert.deepStrictEqual(t.metrics.days.at(-1), { date: '2026-12-02', welcome_dms: 2, killshots: 1, call_bookings: 0 });
  assert.ok(![...t.followers, ...t.engagers].some((x: any) => x.handle.startsWith('sent_')));
});

test('welcomed (swipe right on New followers): off the list at once, one Actions + one SystemLog row, never excluded, no Tickets write', async () => {
  const e = setup();
  assert.strictEqual((await e.req('POST', '/api/lead/eng_a/act', { kind: 'welcomed' })).status, 409, 'only from New followers');
  const r = await e.req('POST', '/api/lead/new_f/act', { kind: 'welcomed' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.deepStrictEqual(e.tabs.Actions[e.tabs.Actions.length - 1].slice(1, 4), ['new_f', 'welcomed', 'manual']);
  assert.match(String(e.tabs.SystemLog[e.tabs.SystemLog.length - 1][3]), /^welcomed new_f/);
  assert.ok(!e.tabs.Exclude.some((x) => x[0] === 'new_f'), 'not excluded');
  assert.ok(!e.sheets.calls.some((c: any) => c.op === 'update' && /Tickets/.test(c.range || '')));
  assert.deepStrictEqual((await e.req('GET', '/api/today')).json.followers, []);
  assert.strictEqual((await e.req('POST', '/api/lead/new_f/act', { kind: 'welcomed' })).status, 409, 'a second swipe is refused');
});
