// PC round 2 (2026-12-11): change up to 25 leads at once from the Leads table. Synthetic people only.
import { test } from 'node:test';
import assert from 'node:assert';
import { createApp } from '../src/worker/app.ts';
import { fakeSheets, baseTabs, cookie, SECRET, NOW } from './fake.ts';
import schemaMod from '../../03_sheet/sheets/schema.js';

const S = schemaMod as { TICKET_COLUMNS: string[] };
const secrets = { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csecret', SESSION_SECRET: SECRET };
const col = (n: string) => S.TICKET_COLUMNS.indexOf(n);

function setup() {
  const tabs = baseTabs();
  const sheets = fakeSheets(tabs);
  let batches = 0;
  const inner = sheets.updateMany.bind(sheets);
  sheets.updateMany = async (d) => { batches++; return inner(d); };
  const app = createApp({ sheets, secrets, now: () => NOW });
  const bulk = async (body: unknown) => {
    const res = await app.request('https://dash.example/api/leads/bulk', {
      method: 'POST', headers: { cookie: await cookie('owner@example.com'), 'x-crm': '1', 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() as any };
  };
  const row = (h: string) => tabs.Tickets.find((r) => r[0] === h)!;
  const writes = () => sheets.calls.filter((c) => c.op === 'update' || c.op === 'append').length;
  return { tabs, bulk, row, writes, batches: () => batches };
}
const two = [{ handle: 'need_a', stage_seen: '3-Replied' }, { handle: 'fu_a', stage_seen: '4-In Talks' }];

test('bulk stage: every lead written in one update, notes prepended, one Actions row each, one log row, recompute asked', async () => {
  const e = setup();
  const logs = e.tabs.SystemLog.length;
  const r = await e.bulk({ kind: 'stage', value: '9-Nurture', leads: two });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.deepStrictEqual(r.json.saved, ['need_a', 'fu_a']);
  assert.deepStrictEqual(r.json.skipped, []);
  assert.strictEqual(e.row('need_a')[col('stage')], '9-Nurture');
  assert.strictEqual(e.row('fu_a')[col('stage')], '9-Nurture');
  assert.strictEqual(e.row('need_a')[col('notes')], '2026-12-02 Owner (dashboard): Stage: 9-Nurture | likes running');
  assert.strictEqual(e.batches(), 1);
  assert.deepStrictEqual(e.tabs.Actions.slice(-2).map((a) => a.slice(1, 4)), [['need_a', 'stage', '9-Nurture'], ['fu_a', 'stage', '9-Nurture']]);
  assert.strictEqual(e.tabs.SystemLog.length, logs + 1);
  const rc = e.tabs.Config.find((x) => x[0] === 'recompute_requested')![1];
  assert.ok(rc === true || rc === 'TRUE');
});

test('bulk: a lead whose stage changed since the page loaded, or that is unknown or excluded, is skipped and named', async () => {
  const e = setup();
  const r = await e.bulk({ kind: 'stage', value: '9-Nurture', leads: [{ handle: 'need_a', stage_seen: '3-Replied' }, { handle: 'fu_a', stage_seen: '2-Opened' }, { handle: 'nobody', stage_seen: '' }, { handle: 'ex_a', stage_seen: '' }] });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json.saved, ['need_a']);
  assert.deepStrictEqual(r.json.skipped.map((x: any) => x.handle), ['fu_a', 'nobody', 'ex_a']);
  assert.match(r.json.skipped[0].why, /changed/);
  assert.strictEqual(e.row('fu_a')[col('stage')], '4-In Talks');
});

test('bulk: bad requests write nothing', async () => {
  const e = setup();
  assert.strictEqual((await e.bulk({ kind: 'stage', value: 'Nope', leads: two })).status, 400);
  assert.strictEqual((await e.bulk({ kind: 'outcome', value: 'great', leads: two })).status, 400);
  assert.strictEqual((await e.bulk({ kind: 'note', text: '  ', leads: two })).status, 400);
  assert.strictEqual((await e.bulk({ kind: 'wipe', leads: two })).status, 400);
  assert.strictEqual((await e.bulk({ kind: 'stage', value: '9-Nurture', leads: [] })).status, 400);
  const many = Array.from({ length: 101 }, (_, i) => ({ handle: `h${i}`, stage_seen: '' }));
  assert.strictEqual((await e.bulk({ kind: 'stage', value: '9-Nurture', leads: many })).status, 400);
  assert.strictEqual(e.writes(), 0);
  const page100 = await e.bulk({ kind: 'stage', value: '9-Nurture', leads: Array.from({ length: 30 }, (_, i) => ({ handle: `h${i}`, stage_seen: '' })) });
  assert.strictEqual(page100.status, 200); // a 50- or 100-row page can be changed at once
  assert.strictEqual(page100.json.skipped.length, 30);
});

test('bulk outcome writes only the outcome; bulk note is a typed note; bulk exclude adds Exclude rows and keeps the tickets', async () => {
  const e = setup();
  assert.strictEqual((await e.bulk({ kind: 'outcome', value: 'not-now', leads: two })).status, 200);
  assert.strictEqual(e.row('need_a')[col('outcome')], 'not-now');
  assert.strictEqual(e.row('need_a')[col('stage')], '3-Replied');
  assert.strictEqual((await e.bulk({ kind: 'note', text: 'met at  the gym', leads: two })).status, 200);
  assert.match(String(e.row('fu_a')[col('notes')]), /^2026-12-02 12:00 Owner \(note\): met at the gym \| /);
  const ex = e.tabs.Exclude.length;
  assert.strictEqual((await e.bulk({ kind: 'exclude', leads: two })).status, 200);
  assert.deepStrictEqual(e.tabs.Exclude.slice(ex).map((x) => x.slice(0, 2)), [['need_a', 'manual'], ['fu_a', 'manual']]);
  assert.ok(e.row('need_a'));
});
