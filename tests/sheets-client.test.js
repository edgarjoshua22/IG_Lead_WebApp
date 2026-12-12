const { test } = require('node:test');
const assert = require('node:assert');
const { createClient } = require('../03_sheet/sheets/client');

const SID = 'SHEETID';
function res(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => headers[k] ?? headers[k.toLowerCase()] ?? null },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}
function mk(responses) {
  const calls = [];
  const sleeps = [];
  const tokens = [];
  let i = 0;
  const client = createClient({
    sheetId: SID,
    fetchImpl: async (url, opts) => { calls.push({ url, opts }); return responses[Math.min(i++, responses.length - 1)]; },
    tokenProvider: async (o) => { tokens.push(o && o.force ? 'forced' : 'normal'); return 'T' + tokens.length; },
    sleep: async (ms) => { sleeps.push(ms); },
    random: () => 0,
  });
  return { client, calls, sleeps, tokens };
}

test('429 then 200 retries once honouring Retry-After', async () => {
  const { client, calls, sleeps } = mk([res(429, {}, { 'Retry-After': '1' }), res(200, { values: [] })]);
  const out = await client.get('Tickets!A1:B2');
  assert.deepStrictEqual(out, { values: [] });
  assert.strictEqual(calls.length, 2);
  assert.deepStrictEqual(sleeps, [1000]);
});

test('500 x5 throws after 5 attempts', async () => {
  const { client, calls } = mk([res(500, { error: { message: 'boom' } })]);
  await assert.rejects(client.get('A1'), /500/);
  assert.strictEqual(calls.length, 5);
});

test('400 throws immediately with Google error message', async () => {
  const { client, calls } = mk([res(400, { error: { message: 'Unable to parse range: Nope' } })]);
  await assert.rejects(client.get('Nope!A1'), /Unable to parse range: Nope/);
  assert.strictEqual(calls.length, 1);
});

test('401 refreshes token once and retries', async () => {
  const { client, calls, tokens } = mk([res(401, { error: { message: 'expired' } }), res(200, { ok: 1 })]);
  assert.deepStrictEqual(await client.get('A1'), { ok: 1 });
  assert.strictEqual(calls.length, 2);
  assert.deepStrictEqual(tokens, ['normal', 'forced']);
  assert.strictEqual(calls[1].opts.headers.Authorization, 'Bearer T2');
});

test('persistent 401 gives up after one refresh', async () => {
  const { client, calls } = mk([res(401, { error: { message: 'nope' } })]);
  await assert.rejects(client.get('A1'), /nope/);
  assert.strictEqual(calls.length, 2);
});

test('ranges are URL-encoded', async () => {
  const { client, calls } = mk([res(200, {})]);
  await client.get('Reply Drivers!A1:C5');
  assert.ok(calls[0].url.includes('Reply%20Drivers'), calls[0].url);
  assert.ok(calls[0].url.includes(`/spreadsheets/${SID}/values/`));
});

test('batchGet encodes every range', async () => {
  const { client, calls } = mk([res(200, {})]);
  await client.batchGet(['Reply Drivers!A1:B2', 'Tickets!A1']);
  assert.ok(calls[0].url.includes('values:batchGet?'));
  assert.ok(calls[0].url.includes('ranges=Reply%20Drivers'));
  assert.strictEqual((calls[0].url.match(/ranges=/g) || []).length, 2);
});

test('batchUpdateValues posts data and valueInputOption', async () => {
  const { client, calls } = mk([res(200, {})]);
  await client.batchUpdateValues([{ range: 'A1', values: [['x']] }], 'RAW');
  assert.strictEqual(calls[0].opts.method, 'POST');
  assert.deepStrictEqual(JSON.parse(calls[0].opts.body), { valueInputOption: 'RAW', data: [{ range: 'A1', values: [['x']] }] });
  assert.ok(calls[0].url.endsWith('/values:batchUpdate'));
});

test('batchUpdate posts requests', async () => {
  const { client, calls } = mk([res(200, {})]);
  await client.batchUpdate([{ addSheet: {} }]);
  assert.ok(calls[0].url.endsWith(`/spreadsheets/${SID}:batchUpdate`));
  assert.deepStrictEqual(JSON.parse(calls[0].opts.body), { requests: [{ addSheet: {} }] });
});

test('meta passes fields and optional ranges', async () => {
  const { client, calls } = mk([res(200, {})]);
  await client.meta('sheets.properties', ['Reply Drivers!A1:A2']);
  assert.ok(calls[0].url.includes('fields=sheets.properties'));
  assert.ok(calls[0].url.includes('ranges=Reply%20Drivers'));
  const m2 = mk([res(200, {})]);
  await m2.client.meta('sheets.properties');
  assert.ok(!m2.calls[0].url.includes('ranges='));
});

test('batchUpdate does not retry a 5xx (structural op may have applied)', async () => {
  const { client, calls } = mk([res(500, { error: { message: 'boom' } }), res(200, {})]);
  await assert.rejects(client.batchUpdate([{ insertDimension: {} }]), /500/);
  assert.strictEqual(calls.length, 1);
});

test('batchUpdate still retries 429 and the single 401 refresh', async () => {
  const a = mk([res(429, {}, { 'Retry-After': '1' }), res(200, { ok: 1 })]);
  assert.deepStrictEqual(await a.client.batchUpdate([{ addSheet: {} }]), { ok: 1 });
  assert.strictEqual(a.calls.length, 2);
  const b = mk([res(401, { error: { message: 'expired' } }), res(200, { ok: 2 })]);
  assert.deepStrictEqual(await b.client.batchUpdate([{ addSheet: {} }]), { ok: 2 });
  assert.strictEqual(b.calls.length, 2);
});

test('batchUpdateValues keeps retrying 5xx', async () => {
  const { client, calls } = mk([res(503, {}), res(200, { ok: 1 })]);
  await client.batchUpdateValues([{ range: 'A1', values: [['x']] }], 'RAW');
  assert.strictEqual(calls.length, 2);
});

test('batchGet passes render options', async () => {
  const { client, calls } = mk([res(200, {})]);
  await client.batchGet(['Tickets!A1'], { valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER' });
  assert.ok(calls[0].url.includes('valueRenderOption=UNFORMATTED_VALUE'));
  assert.ok(calls[0].url.includes('dateTimeRenderOption=SERIAL_NUMBER'));
});

// ---- I3: quota-friendly retries ----
function mkSeq(seq) {
  // seq: array of responses or Error instances (a rejected fetch); the last entry repeats.
  const calls = []; const sleeps = []; let i = 0;
  const client = createClient({
    sheetId: SID,
    fetchImpl: async (url, opts) => { calls.push({ url, opts }); const r = seq[Math.min(i++, seq.length - 1)]; if (r instanceof Error) throw r; return r; },
    tokenProvider: async () => 'T',
    sleep: async (ms) => { sleeps.push(ms); },
    random: () => 0,
  });
  return { client, calls, sleeps };
}
const sum = (a) => a.reduce((x, y) => x + y, 0);

test('429 keeps backing off for about 70 s in total (outlasts a per-minute quota window), then throws', async () => {
  const { client, calls, sleeps } = mkSeq([res(429, { error: { message: 'Quota exceeded' } })]);
  await assert.rejects(client.get('A1'), (e) => e.status === 429);
  assert.ok(sum(sleeps) >= 60000 && sum(sleeps) <= 70000, `total backoff ${sum(sleeps)} ms`);
  assert.ok(calls.length > 5, `429 is not limited to 5 attempts (made ${calls.length})`);
});

test('429 Retry-After is honoured but capped at 60 s', async () => {
  const { client, sleeps } = mkSeq([res(429, {}, { 'Retry-After': '120' }), res(200, { ok: 1 })]);
  assert.deepStrictEqual(await client.get('A1'), { ok: 1 });
  assert.deepStrictEqual(sleeps, [60000]);
});

test('a run of 429s that clears inside the budget succeeds', async () => {
  const seq = Array.from({ length: 7 }, () => res(429, {}));
  seq.push(res(200, { ok: 7 }));
  const { client, calls } = mkSeq(seq);
  assert.deepStrictEqual(await client.batchGet(['A1']), { ok: 7 });
  assert.strictEqual(calls.length, 8);
});

test('GET retries a network error (fetch rejection)', async () => {
  const { client, calls } = mkSeq([new TypeError('fetch failed'), new TypeError('fetch failed'), res(200, { ok: 1 })]);
  assert.deepStrictEqual(await client.get('A1'), { ok: 1 });
  assert.strictEqual(calls.length, 3);
  const m = mkSeq([new TypeError('fetch failed'), res(200, { ok: 2 })]);
  assert.deepStrictEqual(await m.client.meta('sheets.properties'), { ok: 2 });
});

test('a POST network error is never retried and carries no status (it may have applied)', async () => {
  for (const call of [(c) => c.batchUpdateValues([{ range: 'A1', values: [['x']] }], 'RAW'), (c) => c.batchUpdate([{ addSheet: {} }])]) {
    const { client, calls } = mkSeq([new TypeError('fetch failed'), res(200, {})]);
    await assert.rejects(call(client), (e) => e.status === undefined && /fetch failed/.test(e.message));
    assert.strictEqual(calls.length, 1);
  }
});

test('GET network errors give up after 5 attempts', async () => {
  const { client, calls } = mkSeq([new TypeError('fetch failed')]);
  await assert.rejects(client.get('A1'), /fetch failed/);
  assert.strictEqual(calls.length, 5);
});

test('a 429 with Retry-After 0 cannot spin: each retry waits at least 1 s and the budget still ends it', async () => {
  const { client, sleeps } = mkSeq([res(429, {}, { 'Retry-After': '0' })]);
  await assert.rejects(client.get('A1'), (e) => e.status === 429);
  assert.ok(sleeps.every((ms) => ms >= 1000) && sum(sleeps) <= 70000);
});

test('every request carries a deadline, so a hung connection cannot freeze the caller (2026-12-12)', async () => {
  const { client, calls } = mk([res(200, { values: [] })]);
  await client.get('A1');
  assert.ok(calls[0].opts.signal instanceof AbortSignal);
  assert.strictEqual(calls[0].opts.signal.aborted, false);
});
