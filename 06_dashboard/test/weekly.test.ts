// Phase 7: the admin Weekly page's read (the Loom script Edgar records from). Owner never sees it.
import { test } from 'node:test';
import assert from 'node:assert';
import { createApp } from '../src/worker/app.ts';
import { fakeSheets, baseTabs, cookie, SECRET, NOW } from './fake.ts';
import { toSerial } from '../src/worker/time.ts';

const secrets = { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csecret', SESSION_SECRET: SECRET };
const OWNER = 'owner@example.com';
const ADMIN = 'admin@example.com';
const H = ['week_start', 'week_end', 'section', 'body_md', 'generated_at'];
const day = (ymd: string) => toSerial(Date.parse(ymd + 'T12:00:00Z')) - 0.5; // the Sheet stores dates as serials

function tabs(withTab = true) {
  const t = baseTabs();
  if (withTab) {
    t.Weekly = [H,
      [day('2026-11-20'), day('2026-11-26'), 'script', 'old script', ''],
      [day('2026-11-27'), day('2026-12-03'), 'script', 'Good morning Coach.', ''],
      [day('2026-11-27'), day('2026-12-03'), 'on_screen', 'PRICE Anna', ''],
      [day('2026-11-27'), day('2026-12-03'), 'figures', '| a | 1 |', ''],
    ];
  }
  return t;
}
function setup(t = tabs()) {
  const app = createApp({ sheets: fakeSheets(t), secrets, now: () => NOW });
  return async (path: string, who?: string) => {
    const h: Record<string, string> = {};
    if (who) h.cookie = await cookie(who);
    const res = await app.request(`https://dash.example${path}`, { headers: h });
    return { status: res.status, json: await res.json().catch(() => null) as any };
  };
}

test('Weekly is admin only', async () => {
  const req = setup();
  assert.strictEqual((await req('/api/admin/weekly')).status, 401);
  assert.strictEqual((await req('/api/admin/weekly', OWNER)).status, 403);
});

test('Weekly: weeks newest first, the newest week by default', async () => {
  const r = await setup()('/api/admin/weekly', ADMIN);
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json.weeks, ['2026-12-03', '2026-11-26']);
  assert.strictEqual(r.json.week, '2026-12-03');
  assert.deepStrictEqual(r.json.sections, { script: 'Good morning Coach.', on_screen: 'PRICE Anna', figures: '| a | 1 |' });
});

test('Weekly: ?week= picks that week; a missing section is blank', async () => {
  const r = await setup()('/api/admin/weekly?week=2026-11-26', ADMIN);
  assert.strictEqual(r.json.week, '2026-11-26');
  assert.deepStrictEqual(r.json.sections, { script: 'old script', on_screen: '', figures: '' });
});

test('Weekly: an unknown week gives no sections', async () => {
  const r = await setup()('/api/admin/weekly?week=2026-10-01', ADMIN);
  assert.strictEqual(r.json.week, null);
  assert.strictEqual(r.json.sections, null);
});

test('Weekly: no Weekly tab is an empty answer, not an error', async () => {
  const r = await setup(tabs(false))('/api/admin/weekly', ADMIN);
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json, { weeks: [], week: null, sections: null });
});
