const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { getToken } = require('../03_sheet/sheets/auth');

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
let n = 0;
function makeKey() {
  const p = path.join(os.tmpdir(), `crm-sa-test-${process.pid}-${Date.now()}-${n++}.json`);
  fs.writeFileSync(p, JSON.stringify({
    client_email: 'sa@test.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  }));
  return p;
}
function fakeFetch(calls) {
  return async (url, opts) => {
    calls.push({ url, opts });
    return { ok: true, status: 200, json: async () => ({ access_token: 'tok' + calls.length, expires_in: 3600 }) };
  };
}
const b64uJson = (s) => JSON.parse(Buffer.from(s, 'base64url').toString());

test('JWT header, claims and signature', async () => {
  const keyPath = makeKey();
  const calls = [];
  const t = await getToken({ keyPath, fetchImpl: fakeFetch(calls), now: () => 1_000_000_000_000 });
  assert.strictEqual(t, 'tok1');
  assert.strictEqual(calls[0].url, 'https://oauth2.googleapis.com/token');
  const params = new URLSearchParams(calls[0].opts.body);
  assert.strictEqual(params.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
  const [h, c, s] = params.get('assertion').split('.');
  assert.deepStrictEqual(b64uJson(h), { alg: 'RS256', typ: 'JWT' });
  assert.deepStrictEqual(b64uJson(c), {
    iss: 'sa@test.iam.gserviceaccount.com',
    scope: 'https://www.googleapis.com/auth/spreadsheets',
    aud: 'https://oauth2.googleapis.com/token',
    iat: 1_000_000_000,
    exp: 1_000_003_600,
  });
  const ok = crypto.verify('RSA-SHA256', Buffer.from(h + '.' + c), publicKey, Buffer.from(s, 'base64url'));
  assert.ok(ok, 'signature verifies');
});

test('second call within expiry does not fetch', async () => {
  const keyPath = makeKey();
  const calls = [];
  const f = fakeFetch(calls);
  await getToken({ keyPath, fetchImpl: f, now: () => 2_000_000_000_000 });
  await getToken({ keyPath, fetchImpl: f, now: () => 2_000_000_000_000 + 1000 * 1000 });
  assert.strictEqual(calls.length, 1);
});

test('call 59s before expiry refetches', async () => {
  const keyPath = makeKey();
  const calls = [];
  const f = fakeFetch(calls);
  const t0 = 3_000_000_000_000;
  await getToken({ keyPath, fetchImpl: f, now: () => t0 });
  await getToken({ keyPath, fetchImpl: f, now: () => t0 + (3600 - 59) * 1000 });
  assert.strictEqual(calls.length, 2);
});

test('force refetches', async () => {
  const keyPath = makeKey();
  const calls = [];
  const f = fakeFetch(calls);
  await getToken({ keyPath, fetchImpl: f, now: () => 4_000_000_000_000 });
  await getToken({ keyPath, fetchImpl: f, now: () => 4_000_000_000_000, force: true });
  assert.strictEqual(calls.length, 2);
});

test('missing key file names the path and the CRM_SA_KEY hint', async () => {
  const keyPath = path.join(os.tmpdir(), 'crm-no-such-key.json');
  await assert.rejects(getToken({ keyPath, fetchImpl: fakeFetch([]) }), (e) => {
    assert.ok(e.message.includes(keyPath));
    assert.ok(e.message.includes('CRM_SA_KEY'));
    assert.ok(!e.message.includes('PRIVATE KEY'));
    return true;
  });
});

test('errors never contain the key material', async () => {
  const keyPath = path.join(os.tmpdir(), `crm-bad-key-${process.pid}.json`);
  fs.writeFileSync(keyPath, JSON.stringify({
    client_email: 'x@y',
    private_key: '-----BEGIN PRIVATE KEY-----\nbm90IGEga2V5\n-----END PRIVATE KEY-----\n',
  }));
  await assert.rejects(getToken({ keyPath, fetchImpl: fakeFetch([]) }), (e) => {
    assert.ok(!e.message.includes('PRIVATE KEY'));
    assert.ok(!e.message.includes('bm90IGEga2V5'));
    return true;
  });
  const keyPath2 = makeKey();
  const failing = async () => ({ ok: false, status: 400, json: async () => ({ error: 'invalid_grant' }), text: async () => 'invalid_grant' });
  await assert.rejects(getToken({ keyPath: keyPath2, fetchImpl: failing, now: () => 5_000_000_000_000 }), (e) => {
    assert.ok(!e.message.includes('PRIVATE KEY'));
    assert.ok(/400/.test(e.message));
    return true;
  });
});
