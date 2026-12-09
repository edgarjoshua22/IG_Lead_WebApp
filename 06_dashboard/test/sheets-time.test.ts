import { test } from 'node:test';
import assert from 'node:assert';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import { signJwt, createSheets } from '../src/worker/sheets.ts';
import { dublinToUtcMs, toSerial, cellStamp, serialToStamp, dublinStamp } from '../src/worker/time.ts';

// A throwaway key made for this test run only.
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const sa = { client_email: 'svc@test.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };

const fromB64url = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

test('signJwt: RS256, claims for the Sheets scope, 1 h expiry, verifiable signature', async () => {
  const jwt = await signJwt(sa, 1_800_000_000);
  const [h, c, s] = jwt.split('.');
  assert.deepStrictEqual(JSON.parse(fromB64url(h).toString()), { alg: 'RS256', typ: 'JWT' });
  assert.deepStrictEqual(JSON.parse(fromB64url(c).toString()), {
    iss: sa.client_email, scope: 'https://www.googleapis.com/auth/spreadsheets', aud: 'https://oauth2.googleapis.com/token', iat: 1_800_000_000, exp: 1_800_003_600,
  });
  const v = createVerify('RSA-SHA256');
  v.update(`${h}.${c}`);
  assert.ok(v.verify(publicKey, fromB64url(s)));
});

test('createSheets: one token exchange reused until 5 min before expiry; reads ask for serials', async () => {
  const urls: string[] = [];
  let t = 1_800_000_000_000;
  const fetcher = async (url: string) => {
    urls.push(url);
    if (url.includes('oauth2')) return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }));
    return new Response(JSON.stringify({ valueRanges: [{ values: [['a']] }, {}] }));
  };
  const sh = createSheets({ sa, sheetId: 'SHEET', fetcher, now: () => t });
  assert.deepStrictEqual(await sh.batchGet(['A!A1:B', 'B!A1']), [[['a']], []]);
  await sh.batchGet(['A!A1']);
  assert.strictEqual(urls.filter((u) => u.includes('oauth2')).length, 1);
  t += 56 * 60_000;
  await sh.batchGet(['A!A1']);
  assert.strictEqual(urls.filter((u) => u.includes('oauth2')).length, 2);
  assert.match(urls[1], /valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER/);
});

test('dublinToUtcMs: GMT, IST, and the 2026-10-25 repeated hour keeps the earlier (IST) instant', () => {
  assert.strictEqual(dublinToUtcMs('2026-12-02 12:00:00'), Date.parse('2026-12-02T12:00:00Z'));
  assert.strictEqual(dublinToUtcMs('2026-07-01 12:00:00'), Date.parse('2026-07-01T11:00:00Z'));
  assert.strictEqual(dublinToUtcMs('2026-10-25 01:30:00'), Date.parse('2026-10-25T00:30:00Z'));
  assert.ok(Number.isNaN(dublinToUtcMs('yesterday')));
});

test('toSerial is the inverse of serialToStamp in Dublin wall-clock, across both DST changes', () => {
  for (const iso of ['2026-03-29T00:59:59Z', '2026-03-29T01:00:00Z', '2026-10-25T00:30:00Z', '2026-12-02T23:59:59Z']) {
    const ms = Date.parse(iso);
    assert.strictEqual(serialToStamp(toSerial(ms)), dublinStamp(new Date(ms)), iso);
  }
  assert.strictEqual(cellStamp('2026-12-02'), '2026-12-02 00:00:00');
  assert.strictEqual(cellStamp('2026-12-02 07:05'), '2026-12-02 07:05:00');
  assert.strictEqual(cellStamp('not a date'), '');
});
