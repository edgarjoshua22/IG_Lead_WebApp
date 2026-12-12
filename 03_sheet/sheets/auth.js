// Service-account auth: RS256 JWT -> OAuth token. Uses WebCrypto so the same code runs in a Worker.
// Errors must never include key material.
const fs = require('node:fs');

const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SKEW_MS = 60 * 1000;

const cache = new Map(); // keyPath -> { token, expiresAt }

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const b64urlJson = (obj) => b64url(Buffer.from(JSON.stringify(obj)));

function loadKey(keyPath) {
  let raw;
  try {
    raw = fs.readFileSync(keyPath, 'utf8');
  } catch (_) {
    throw new Error(`Service-account key not found or unreadable at ${keyPath} (set CRM_SA_KEY to override the path)`);
  }
  let key;
  try {
    key = JSON.parse(raw);
  } catch (_) {
    throw new Error(`Service-account key at ${keyPath} is not valid JSON`);
  }
  if (!key || !key.client_email || !key.private_key) {
    throw new Error(`Service-account key at ${keyPath} lacks client_email or private_key`);
  }
  return key;
}

async function signJwt(key, iat) {
  const header = b64urlJson({ alg: 'RS256', typ: 'JWT' });
  const claims = b64urlJson({ iss: key.client_email, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 });
  const signingInput = `${header}.${claims}`;
  try {
    const der = Buffer.from(
      String(key.private_key).replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, ''),
      'base64'
    );
    const cryptoKey = await globalThis.crypto.subtle.importKey(
      'pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']
    );
    const sig = await globalThis.crypto.subtle.sign('RSASSA-PKCS1-v1_5', cryptoKey, Buffer.from(signingInput));
    return `${signingInput}.${b64url(sig)}`;
  } catch (_) {
    throw new Error('Could not sign the service-account JWT (private_key is not a valid PKCS#8 RSA key)');
  }
}

async function getToken({ keyPath, fetchImpl = globalThis.fetch, now = Date.now, force = false } = {}) {
  const nowMs = now();
  const hit = cache.get(keyPath);
  if (!force && hit && nowMs < hit.expiresAt - SKEW_MS) return hit.token;

  const key = loadKey(keyPath);
  const iat = Math.floor(nowMs / 1000);
  const assertion = await signJwt(key, iat);
  const res = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    signal: AbortSignal.timeout(30000), // a hung token call must not freeze the caller (2026-12-12)
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString(),
  });
  if (!res.ok) {
    throw new Error(`Token request failed with HTTP ${res.status}`);
  }
  const body = await res.json();
  if (!body.access_token) throw new Error('Token response had no access_token');
  cache.set(keyPath, { token: body.access_token, expiresAt: nowMs + (body.expires_in || 3600) * 1000 });
  return body.access_token;
}

module.exports = { getToken, SCOPE, TOKEN_URL };
