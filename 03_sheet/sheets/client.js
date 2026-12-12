// Thin Google Sheets v4 client: retries with backoff, one token refresh on 401, returns parsed JSON.
// Structural batchUpdate never retries a 5xx: it may have applied (a repeated insertDimension would duplicate rows).
// 429 (quota; the request was not applied) backs off for up to QUOTA_BUDGET_MS in total, long enough to outlast the
// per-minute read quota, honouring Retry-After capped at RETRY_AFTER_CAP_MS. A network error (fetch rejected) is
// retried only for GETs; a POST that failed in flight may have applied, so it surfaces with no status.
const BASE = 'https://sheets.googleapis.com/v4/spreadsheets';
const MAX_ATTEMPTS = 5;
const QUOTA_BUDGET_MS = 70000;
const RETRY_AFTER_CAP_MS = 60000;
// A hung connection rejects after this (an abort is a network error: a GET retries, a POST surfaces). 2026-12-12.
const REQUEST_TIMEOUT_MS = 60000;

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createClient({ sheetId, fetchImpl = globalThis.fetch, tokenProvider, sleep = defaultSleep, random = Math.random }) {
  async function request(method, url, body, { retry5xx = true } = {}) {
    let refreshed = false;
    let force = false;
    let quotaWaited = 0;
    let quota = 0; // 429s seen; they do not use up the 5xx/network attempts
    for (let attempt = 1; ; attempt++) {
      const token = await tokenProvider(force ? { force: true } : undefined);
      force = false;
      const headers = { Authorization: `Bearer ${token}` };
      const opts = { method, headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) };
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(body);
      }
      let res;
      try {
        res = await fetchImpl(url, opts);
      } catch (e) {
        if (method !== 'GET' || attempt >= MAX_ATTEMPTS) throw e;
        await sleep(Math.pow(2, attempt - 1) * 500 + Math.floor(random() * 250));
        continue;
      }
      if (res.ok) return res.json();

      let msg = '';
      try {
        const j = await res.json();
        msg = (j && j.error && j.error.message) || '';
      } catch (_) { /* non-JSON body */ }
      const fail = () => Object.assign(new Error(`Sheets API ${method} failed: HTTP ${res.status}${msg ? ' ' + msg : ''}`), { status: res.status });

      if (res.status === 401 && !refreshed) {
        refreshed = true;
        force = true;
        attempt--; // the refresh retry does not consume a backoff attempt
        continue;
      }
      const ra = res.headers && res.headers.get && res.headers.get('Retry-After');
      const raMs = ra && !Number.isNaN(Number(ra)) ? Math.min(Number(ra) * 1000, RETRY_AFTER_CAP_MS) : null;
      if (res.status === 429) {
        if (quotaWaited >= QUOTA_BUDGET_MS) throw fail();
        quota++;
        attempt--; // quota retries run on the time budget, not the attempt count
        // At least 1 s per retry, so a Retry-After of 0 cannot spin the loop.
        const wait = Math.min(Math.max(1000, raMs !== null ? raMs : Math.pow(2, quota - 1) * 1000 + Math.floor(random() * 250)), QUOTA_BUDGET_MS - quotaWaited);
        quotaWaited += wait;
        await sleep(wait);
        continue;
      }
      const retryable = retry5xx && res.status >= 500;
      if (!retryable || attempt >= MAX_ATTEMPTS) throw fail();
      await sleep(raMs !== null ? raMs : Math.pow(2, attempt - 1) * 500 + Math.floor(random() * 250));
    }
  }

  const enc = encodeURIComponent;
  const sheetUrl = `${BASE}/${enc(sheetId)}`;

  return {
    get: (range) => request('GET', `${sheetUrl}/values/${enc(range)}`),
    // opts: {valueRenderOption, dateTimeRenderOption}, e.g. UNFORMATTED_VALUE / SERIAL_NUMBER for date cells.
    batchGet: (ranges, opts = {}) => {
      const q = ranges.map((r) => 'ranges=' + enc(r));
      if (opts.valueRenderOption) q.push('valueRenderOption=' + enc(opts.valueRenderOption));
      if (opts.dateTimeRenderOption) q.push('dateTimeRenderOption=' + enc(opts.dateTimeRenderOption));
      return request('GET', `${sheetUrl}/values:batchGet?${q.join('&')}`);
    },
    batchUpdateValues: (data, valueInputOption) =>
      request('POST', `${sheetUrl}/values:batchUpdate`, { valueInputOption, data }),
    batchUpdate: (requests) => request('POST', `${sheetUrl}:batchUpdate`, { requests }, { retry5xx: false }),
    meta: (fields, ranges) => {
      const q = [`fields=${enc(fields).replace(/%2C/g, ',').replace(/%28/g, '(').replace(/%29/g, ')')}`];
      for (const r of ranges || []) q.push('ranges=' + enc(r));
      return request('GET', `${sheetUrl}?${q.join('&')}`);
    },
  };
}

module.exports = { createClient };
