// Refresh end-of-shift report (Edgar 2026-12-09): admin only, refused once the shift's report went. Synthetic data.
import { test } from 'node:test';
import assert from 'node:assert';
import { createApp, shiftDayOf, outboundsRefreshState } from '../src/worker/app.ts';
import { fakeSheets, baseTabs, cookie, SECRET, NOW } from './fake.ts';

const secrets = { GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 'c', SESSION_SECRET: SECRET };
function setup(tabs = baseTabs()) {
  tabs.Config.push(['refresh_outbounds_requested', false, '']);
  const app = createApp({ sheets: fakeSheets(tabs), secrets, now: () => NOW });
  const req = async (method: string, path: string, who: string) => {
    const res = await app.request(`https://d${path}`, { method, headers: { cookie: await cookie(who), 'x-crm': '1' } });
    return { status: res.status, json: await res.json() as any };
  };
  return { tabs, req };
}
const cfg = (tabs: Record<string, unknown[][]>, k: string) => tabs.Config.find((r) => r[0] === k)![1];

test('shiftDayOf: the Dublin date, or the day before until 04:00 Dublin', () => {
  assert.strictEqual(shiftDayOf(Date.parse('2026-12-04T01:30:00Z')), '2026-12-03');
  assert.strictEqual(shiftDayOf(Date.parse('2026-12-04T04:00:00Z')), '2026-12-04');
  assert.strictEqual(shiftDayOf(Date.parse('2026-07-04T02:30:00Z')), '2026-07-03', 'summer: 03:30 Dublin is still before 04:00');
  assert.strictEqual(shiftDayOf(Date.parse('2026-07-04T03:30:00Z')), '2026-07-04');
});

test('state: refused once the shift day report is sent or may have gone; other days do not matter', () => {
  const row = (id: string, status: string) => ({ outbox_id: id, status });
  assert.strictEqual(outboundsRefreshState([row('outbounds-2026-12-01-230000', 'sent')], NOW).allowed, true);
  assert.strictEqual(outboundsRefreshState([row('outbounds-2026-12-02-210000', 'pending')], NOW).allowed, true);
  for (const st of ['sent', 'sending', 'check']) assert.strictEqual(outboundsRefreshState([row('outbounds-2026-12-02-210000', st)], NOW).allowed, false, st);
});

test('POST /api/outbounds/refresh: admin sets the Config flag; owner is refused; the Outbox page shows the state', async () => {
  const s = setup();
  assert.strictEqual((await s.req('POST', '/api/outbounds/refresh', 'owner@example.com')).status, 403);
  const r = await s.req('POST', '/api/outbounds/refresh', 'admin@example.com');
  assert.deepStrictEqual([r.status, r.json.day], [200, '2026-12-02']);
  assert.strictEqual(cfg(s.tabs, 'refresh_outbounds_requested'), true);
  const o = await s.req('GET', '/api/outbox', 'admin@example.com');
  assert.deepStrictEqual(o.json.refresh, { allowed: true, reason: '', day: '2026-12-02' });
});

test('POST /api/outbounds/refresh: 409 once the report was sent', async () => {
  const tabs = baseTabs();
  tabs.Outbox.push(['outbounds-2026-12-02-210000', '', 'outbounds', 'coach', 'x', 'sent', '', '', '', '']);
  const r = await setup(tabs).req('POST', '/api/outbounds/refresh', 'admin@example.com');
  assert.strictEqual(r.status, 409);
  assert.match(r.json.error, /already sent/);
});
