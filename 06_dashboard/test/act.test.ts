// Phase 6b step 1: Coach's taps (Done / No, "What happened?", stage, note). Synthetic people only.
import { test } from 'node:test';
import assert from 'node:assert';
import { createApp } from '../src/worker/app.ts';
import { actionsStart } from '../src/worker/data.ts';
import { fakeSheets, baseTabs, cookie, ticket, SECRET, NOW, D } from './fake.ts';
import { toSerial } from '../src/worker/time.ts';
import schemaMod from '../../03_sheet/sheets/schema.js';

const S = schemaMod as { TICKET_COLUMNS: string[] };
const secrets = { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csecret', SESSION_SECRET: SECRET };
const OWNER = 'owner@example.com';
const col = (n: string) => S.TICKET_COLUMNS.indexOf(n);

function tabsWithCall() {
  const t = baseTabs();
  t.Tickets.push(ticket({ handle: 'call_past', stage: '6-Call Booked', call_datetime: toSerial(NOW - 2 * D) }));
  t.TodayList.push(['outcomes', 'call_past', 'Pat', '', '2026-11-30', '12:00', '2026-11-30 12:00 - Pat (@call_past)', 'Pat Q', '']);
  return t;
}
function setup(tabs = tabsWithCall(), now = NOW) {
  const sheets = fakeSheets(tabs);
  const app = createApp({ sheets, secrets, now: () => now });
  const req = async (method: string, path: string, who: string | undefined, body?: unknown, headers: Record<string, string> = {}) => {
    const h: Record<string, string> = { ...headers };
    if (who) h.cookie = await cookie(who);
    if (method !== 'GET' && !('x-crm' in h)) h['x-crm'] = '1';
    if (body !== undefined) h['content-type'] = 'application/json';
    const res = await app.request(`https://dash.example${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    let json: any = null;
    try { json = await res.clone().json(); } catch { /* html */ }
    return { status: res.status, json };
  };
  const act = (h: string, body: unknown, who = OWNER) => req('POST', `/api/lead/${h}/act`, who, body);
  const row = (h: string) => tabs.Tickets.find((r) => r[0] === h)!;
  const writes = () => sheets.calls.filter((c) => c.op === 'update' || c.op === 'append').length;
  return { sheets, req, act, tabs, row, writes };
}
const cfg = (tabs: Record<string, unknown[][]>, k: string) => tabs.Config.find((r) => r[0] === k)![1];

test('Done: note prepended, Actions row, recompute requested, SystemLog row, and the lead leaves Today at once', async () => {
  const e = setup();
  const r = await e.act('need_a', { kind: 'done' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(e.row('need_a')[col('notes')], '2026-12-02 Owner (dashboard): Done | likes running');
  assert.strictEqual(e.row('need_a')[col('stage')], '3-Replied');
  const a = e.tabs.Actions[e.tabs.Actions.length - 1];
  assert.deepStrictEqual(a.slice(1), ['need_a', 'done', '', '', 'Owner']);
  assert.strictEqual(typeof a[0], 'number');
  assert.strictEqual(cfg(e.tabs, 'recompute_requested') === true || cfg(e.tabs, 'recompute_requested') === 'TRUE', true);
  const log = e.tabs.SystemLog[e.tabs.SystemLog.length - 1];
  assert.deepStrictEqual(log.slice(1, 3), ['dashboard', 'ok']);
  const today = await e.req('GET', '/api/today', OWNER);
  assert.deepStrictEqual(today.json.needs.map((n: any) => n.handle), ['need_b']);
});

test('No: reasons are checked; Not worth it moves the stage to 10-Lost; Other needs text', async () => {
  const e = setup();
  assert.strictEqual((await e.act('fu_a', { kind: 'no', reason: 'Meh' })).status, 400);
  assert.strictEqual((await e.act('fu_a', { kind: 'no', reason: 'Other' })).status, 400);
  assert.strictEqual(e.writes(), 0);
  const r = await e.act('fu_a', { kind: 'no', reason: 'Not worth it' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(e.row('fu_a')[col('stage')], '10-Lost');
  assert.strictEqual(e.row('fu_a')[col('notes')], '2026-12-02 Owner (dashboard): No (Not worth it)');
  const r2 = await e.act('need_b', { kind: 'no', reason: 'Other', text: 'moved   abroad' });
  assert.strictEqual(r2.status, 200);
  assert.strictEqual(e.row('need_b')[col('stage')], '3-Replied');
  assert.deepStrictEqual(e.tabs.Actions[e.tabs.Actions.length - 1].slice(1), ['need_b', 'no', 'Other', 'moved abroad', 'Owner']);
});

test('Done / No only where the button is shown: a call-only lead is 409, an excluded or unknown lead 404, nothing written', async () => {
  const e = setup();
  assert.strictEqual((await e.act('call_a', { kind: 'done' })).status, 409);
  for (const h of ['ex_a', 'fol_a', 'dnc_a', 'nobody']) assert.strictEqual((await e.act(h, { kind: 'done' })).status, 404, h);
  assert.strictEqual((await e.act('need_a', { kind: 'outcome', value: 'signed' })).status, 409);
  assert.strictEqual(e.writes(), 0);
});

test('What happened: Time waster writes the outcome, attendance and an Exclude row, and leaves the list; a second answer is refused', async () => {
  const e = setup();
  const t0 = await e.req('GET', '/api/today', OWNER);
  assert.deepStrictEqual(t0.json.outcomes.map((n: any) => n.handle), ['call_past']);
  const r = await e.act('call_past', { kind: 'outcome', value: 'time-waster' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(e.row('call_past')[col('outcome')], 'time-waster');
  assert.strictEqual(e.row('call_past')[col('call_attended')], 'attended');
  assert.strictEqual(e.row('call_past')[col('stage')], '6-Call Booked');
  assert.deepStrictEqual(e.tabs.Exclude[e.tabs.Exclude.length - 1], ['call_past', 'time_waster', '2026-12-02']);
  // Excluded now: the lead is gone everywhere, so a second tap finds nothing.
  assert.strictEqual((await e.req('GET', '/api/today', OWNER)).json.outcomes.length, 0);
  assert.strictEqual((await e.act('call_past', { kind: 'outcome', value: 'signed' })).status, 404);
});

test('What happened: Signed makes a client; No-show sets attendance only; an outcome already in the Sheet is 409', async () => {
  const e = setup();
  assert.strictEqual((await e.act('call_past', { kind: 'outcome', value: 'bogus' })).status, 400);
  const r = await e.act('call_past', { kind: 'outcome', value: 'no-show' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(e.row('call_past')[col('call_attended')], 'no_show');
  assert.strictEqual(e.row('call_past')[col('outcome')], '');
  const e2 = setup();
  e2.row('call_past')[col('outcome')] = 'declined'; // someone filled it in the Sheet after the PC sync
  assert.strictEqual((await e2.act('call_past', { kind: 'outcome', value: 'signed' })).status, 409);
  assert.strictEqual(e2.writes(), 0);
  const e3 = setup();
  assert.strictEqual((await e3.act('call_past', { kind: 'outcome', value: 'signed' })).status, 200);
  assert.deepStrictEqual([e3.row('call_past')[col('outcome')], e3.row('call_past')[col('call_attended')], e3.row('call_past')[col('stage')]], ['signed', 'attended', '8-Client']);
});

test('Stage: refused when the stage changed since the page loaded; an unknown stage is 400; otherwise written with a note', async () => {
  const e = setup();
  assert.strictEqual((await e.act('need_a', { kind: 'stage', stage: '6-Call Booked', stage_seen: '2-Opened' })).status, 409);
  assert.strictEqual((await e.act('need_a', { kind: 'stage', stage: 'Banana', stage_seen: '3-Replied' })).status, 400);
  assert.strictEqual(e.writes(), 0);
  assert.strictEqual((await e.act('need_a', { kind: 'stage', stage: '6-Call Booked', stage_seen: '3-Replied' })).status, 200);
  assert.strictEqual(e.row('need_a')[col('stage')], '6-Call Booked');
  assert.match(String(e.row('need_a')[col('notes')]), /^2026-12-02 Owner \(dashboard\): Stage: 6-Call Booked \| likes running$/);
});

test('Note: prepended, never replaces; empty or too long refused; the lead stays on Today', async () => {
  const e = setup();
  assert.strictEqual((await e.act('need_a', { kind: 'note', text: '  ' })).status, 400);
  assert.strictEqual((await e.act('need_a', { kind: 'note', text: 'x'.repeat(501) })).status, 400);
  assert.strictEqual((await e.act('need_a', { kind: 'note', text: '=SUM(1)  call after 6' })).status, 200);
  assert.strictEqual(e.row('need_a')[col('notes')], '2026-12-02 12:00 Owner (note): =SUM(1) call after 6 | likes running');
  assert.ok((await e.req('GET', '/api/today', OWNER)).json.needs.some((n: any) => n.handle === 'need_a'));
});

test('Note: Dublin date and time with the name; a "|" in the text becomes "/" so it cannot split; Done keeps its log line', async () => {
  const e = setup(tabsWithCall(), Date.parse('2026-12-02T23:59:30Z'));
  assert.strictEqual((await e.act('need_a', { kind: 'note', text: 'price | call Friday ||' })).status, 200);
  assert.strictEqual(e.row('need_a')[col('notes')], '2026-12-02 23:59 Owner (note): price / call Friday // | likes running');
  const ist = setup(tabsWithCall(), Date.parse('2026-06-10T08:05:00Z'));
  assert.strictEqual((await ist.act('need_a', { kind: 'note', text: 'summer' })).status, 200);
  assert.match(ist.row('need_a')[col('notes')] as string, /^2026-06-10 09:05 Owner \(note\): summer \| /);
  assert.strictEqual((await e.act('need_a', { kind: 'done' })).status, 200);
  assert.match(e.row('need_a')[col('notes')] as string, /^2026-12-02 Owner \(dashboard\): Done \| 2026-12-02 23:59 Owner \(note\): /);
});

test('a handle on two Tickets rows is refused; a POST without x-crm or a session is refused; admin may tap too', async () => {
  const t = tabsWithCall();
  t.Tickets.push(ticket({ handle: 'NEED_B', stage: '3-Replied' }));
  const e = setup(t);
  assert.strictEqual((await e.act('need_b', { kind: 'done' })).status, 409);
  assert.strictEqual((await e.req('POST', '/api/lead/need_a/act', OWNER, { kind: 'done' }, { 'x-crm': '' })).status, 403);
  assert.strictEqual((await e.req('POST', '/api/lead/need_a/act', undefined, { kind: 'done' })).status, 401);
  assert.strictEqual(e.writes(), 0);
  assert.strictEqual((await e.act('need_a', { kind: 'done' }, 'admin@example.com')).status, 200);
  assert.strictEqual(e.tabs.Actions[e.tabs.Actions.length - 1][5], 'Admin');
});

test('a tap older than the last PC sync (minus 20 min) no longer hides: TodayList is the truth again', async () => {
  const t = tabsWithCall();
  t.Actions.push([toSerial(NOW - 3600_000), 'need_a', 'done', '', '', 'Owner']); // 11:00, sync 11:55 -> already in TodayList
  t.Actions.push([toSerial(NOW - 10 * 60_000), 'need_b', 'done', '', '', 'Owner']); // 11:50, within the margin -> hidden
  const r = await setup(t).req('GET', '/api/today', OWNER);
  assert.deepStrictEqual(r.json.needs.map((n: any) => n.handle), ['need_a']);
});

test('lead page carries the sections, stage list, reasons and outcome choices; Actions are read only after the PC\'s count', async () => {
  const e = setup();
  const p = await e.req('GET', '/api/lead/call_past', OWNER);
  assert.deepStrictEqual(p.json.sections, ['outcomes']);
  assert.ok(p.json.stages.includes('10-Lost'));
  assert.deepStrictEqual(p.json.noReasons, ['Not worth it', 'Not my ideal client', 'Already handled', 'Other']);
  assert.ok(p.json.outcomes.some((o: any) => o.value === 'time-waster' && o.label === 'Time waster'));
  assert.strictEqual(actionsStart({}), 2);
  assert.strictEqual(actionsStart({ actions_seen_rows: '' }), 2);
  assert.strictEqual(actionsStart({ actions_seen_rows: 30 }), 2);
  assert.strictEqual(actionsStart({ actions_seen_rows: 500 }), 452);
  assert.ok(e.sheets.calls.some((c) => c.op === 'get' && c.range === 'Actions!A2:C'));
});

test('Done in Needs, then a note, a stage change and an outcome: the lead stays off Needs and leaves What happened', async () => {
  const t = tabsWithCall();
  t.TodayList.splice(1, 0, ['needs', 'call_past', 'Pat', 1, '', '', 'Pat (@call_past) - waiting 1 day', 'Pat Q', '']);
  const e = setup(t);
  assert.strictEqual((await e.act('call_past', { kind: 'done' })).status, 200);
  assert.strictEqual((await e.act('call_past', { kind: 'note', text: 'booked again' })).status, 200);
  let today = (await e.req('GET', '/api/today', OWNER)).json;
  assert.ok(!today.needs.some((n: any) => n.handle === 'call_past'));
  assert.ok(today.outcomes.some((n: any) => n.handle === 'call_past'));
  assert.strictEqual((await e.act('call_past', { kind: 'stage', stage: '7-Call Done', stage_seen: '6-Call Booked' })).status, 200);
  assert.strictEqual((await e.act('call_past', { kind: 'outcome', value: 'not-now' })).status, 200);
  today = (await e.req('GET', '/api/today', OWNER)).json;
  assert.ok(!today.needs.some((n: any) => n.handle === 'call_past'));
  assert.ok(!today.outcomes.some((n: any) => n.handle === 'call_past'));
});

test('metrics: yesterday (nightly row wins over end_shift) and this week Mon..today; templates: active only, Welcome first', async () => {
  const e = setup();
  const t = (await e.req('GET', '/api/today', OWNER)).json;
  assert.deepStrictEqual(t.metrics.yesterday, { date: '2026-12-01', found: true, welcome_dms: 7, killshots: 3, call_bookings: 1, partial: false });
  assert.deepStrictEqual(t.metrics.week, { from: '2026-11-30', to: '2026-12-02', welcome_dms: 12, killshots: 5, call_bookings: 2, partial: false, days: 3 });
  const tp = await e.req('GET', '/api/templates', OWNER);
  assert.strictEqual(tp.status, 200);
  assert.deepStrictEqual(tp.json.templates.map((x: any) => [x.template_id, x.kind, x.messages.length]), [['Test welcome', 'welcome', 1], ['Test killshot post', 'killshot', 2]]);
  assert.strictEqual((await e.req('GET', '/api/templates', undefined)).status, 401);
});

test('a changed DailyCounts or Templates header only switches that part off', async () => {
  const t = tabsWithCall();
  t.DailyCounts[0] = ['day', 'x'];
  t.Templates[0] = ['id'];
  const e = setup(t);
  const today = await e.req('GET', '/api/today', OWNER);
  assert.strictEqual(today.status, 200);
  assert.strictEqual(today.json.metrics, null);
  assert.strictEqual((await e.req('GET', '/api/templates', OWNER)).status, 503);
});

// ---- round 3: Exclude forever, template editing, per-post numbers ----------------------------------------------
test('Exclude forever: Exclude row (manual), note, Actions row; the lead disappears everywhere; works from any section', async () => {
  const e = setup();
  const r = await e.act('call_a', { kind: 'exclude' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.deepStrictEqual(e.tabs.Exclude[e.tabs.Exclude.length - 1], ['call_a', 'manual', '2026-12-02']);
  assert.match(String(e.row('call_a')[col('notes')]), /^2026-12-02 Owner \(dashboard\): Excluded forever$/);
  assert.deepStrictEqual(e.tabs.Actions[e.tabs.Actions.length - 1].slice(1, 4), ['call_a', 'exclude', 'manual']);
  const t = (await e.req('GET', '/api/today', OWNER)).json;
  assert.ok(!JSON.stringify(t).includes('call_a'));
  assert.strictEqual((await e.act('call_a', { kind: 'exclude' })).status, 404);
});

test('templates list carries the stored slots and the PostStats numbers', async () => {
  const e = setup();
  const tp = (await e.req('GET', '/api/templates', OWNER)).json.templates;
  const k = tp.find((x: any) => x.template_id === 'Test killshot post');
  assert.deepStrictEqual(k.slots, ['Hey NAME! Saw you liked the post', 'Want the recipe?', '']);
  assert.deepStrictEqual(k.stats, { outbounds: 40, replies: 10, response_rate: 25, calls_booked: 2, engaged: null, qualified: null, engagement_at: '', reach: null, views: null, saves: null, shares: null, metrics_updated_at: '' });
  assert.strictEqual(tp.find((x: any) => x.template_id === 'Test welcome').stats, null);
});

test('template edit: saved when unchanged since loaded; refused when stale, when a rule is broken, or for an unknown template', async () => {
  const e = setup();
  const seen = ['Hey NAME! Saw you liked the post', 'Want the recipe?', ''];
  const edit = (body: unknown) => e.req('POST', `/api/templates/${encodeURIComponent('Test killshot post')}/edit`, OWNER, body);
  assert.strictEqual((await edit({ messages: ['Hi', ''], seen })).status, 400); // message 2 empty
  assert.match((await edit({ messages: ['Hi {name}', 'x'], seen })).json.error, /message 1 has a bracketed name/);
  assert.strictEqual((await edit({ messages: ['a', 'b'], seen: ['old', 'b'] })).status, 409);
  assert.strictEqual((await e.req('POST', '/api/templates/nope/edit', OWNER, { messages: ['a', 'b'], seen: ['a', 'b'] })).status, 404);
  const ok = await edit({ messages: ['Hey NAME! Loved that you liked it', 'Want the recipe?', 'It takes 5 minutes'], seen });
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.json));
  const row = e.tabs.Templates.find((r) => r[0] === 'Test killshot post')!;
  assert.deepStrictEqual(row.slice(3, 6), ['Hey NAME! Loved that you liked it', 'Want the recipe?', 'It takes 5 minutes']);
  assert.strictEqual(e.tabs.SystemLog[e.tabs.SystemLog.length - 1][3], 'template edited: Test killshot post by owner@example.com');
  // A Welcome keeps exactly 2 messages.
  const w = await e.req('POST', `/api/templates/${encodeURIComponent('Test welcome')}/edit`, OWNER, { messages: ['a', 'b', 'c'], seen: ['Thanks for the follow NAME', '', ''] });
  assert.match(w.json.error, /Welcome template has exactly 2 messages/);
});

test('new Killshot template: unique name, rules checked, row appended active with today and the author', async () => {
  const e = setup();
  const add = (body: unknown) => e.req('POST', '/api/templates/new', OWNER, body);
  assert.match((await add({ name: 'test KILLSHOT post', messages: ['a', 'b'] })).json.error, /already exists/);
  assert.match((await add({ name: 'Xmas post', messages: ['a'] })).json.error, /message 2 is empty/);
  const r = await add({ name: 'Xmas cookies post', messages: ['Hey NAME!', 'Want the recipe?'] });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  const row = e.tabs.Templates[e.tabs.Templates.length - 1];
  assert.deepStrictEqual([row[0], row[1], row[2], row[3], row[4], row[5], row[6], row[8]], ['Xmas cookies post', 'killshot', '', 'Hey NAME!', 'Want the recipe?', '', true, 'Owner']);
  assert.strictEqual(typeof row[7], 'number');
  assert.ok((await e.req('GET', '/api/templates', OWNER)).json.templates.some((x: any) => x.template_id === 'Xmas cookies post'));
  assert.strictEqual((await e.req('POST', '/api/templates/new', OWNER, { name: 'X post', messages: ['a', 'b'] }, { 'x-crm': '' })).status, 403);
});

test('P8: templates carry the post numbers when PostStats has them', async () => {
  const tabs = tabsWithCall();
  tabs.PostStats = [[...tabs.PostStats[0], 'reach', 'views', 'saves', 'shares', 'metrics_updated_at'], [...tabs.PostStats[1], 3304, 4400, 5, '', '2026-12-04 06:05']];
  const s2 = setup(tabs);
  const k = (await s2.req('GET', '/api/templates', OWNER)).json.templates.find((x: any) => x.template_id === 'Test killshot post');
  assert.deepStrictEqual([k.stats.reach, k.stats.views, k.stats.saves, k.stats.shares, k.stats.metrics_updated_at], [3304, 4400, 5, null, '2026-12-04 06:05:00']);
});
