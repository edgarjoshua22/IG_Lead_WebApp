// Google sign-in (OAuth 2.0 authorization code flow) and the session cookie.
// Session = base64url(JSON {email, exp}) + '.' + base64url(HMAC-SHA256(SESSION_SECRET, payload)). It only proves who
// signed in; the role is looked up in the Users tab on every request, so deactivating a user works within the 60 s
// cache. The OAuth `state` sits in its own short-lived signed cookie and must match the callback.
import { b64url, type Fetcher } from './sheets.ts';

export const SESSION_COOKIE = 'crm_session';
export const STATE_COOKIE = 'crm_oauth_state';
export const SESSION_DAYS = 7;
const enc = new TextEncoder();

async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(data))));
}

function fromB64url(s: string): string {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return new TextDecoder().decode(Uint8Array.from(b, (c) => c.charCodeAt(0)));
}

// Constant-time string compare (both are our own base64url signatures).
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export async function signValue(secret: string, obj: object): Promise<string> {
  const payload = b64url(JSON.stringify(obj));
  return `${payload}.${await hmac(secret, payload)}`;
}

// The object inside a signed value, or null when forged, malformed or expired (exp = ms).
export async function verifyValue<T extends { exp: number }>(secret: string, value: string | undefined, now: number): Promise<T | null> {
  if (!secret || !value) return null;
  const i = value.indexOf('.');
  if (i <= 0) return null;
  const payload = value.slice(0, i);
  if (!same(value.slice(i + 1), await hmac(secret, payload))) return null;
  try {
    const o = JSON.parse(fromB64url(payload)) as T;
    return o && typeof o.exp === 'number' && o.exp > now ? o : null;
  } catch { return null; }
}

export function randomState(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(24)));
}

export function loginUrl(clientId: string, redirectUri: string, state: string): string {
  const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'openid email', state, prompt: 'select_account' });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

// Exchanges the code and returns the verified email, or null. Uses Google's userinfo endpoint with the fresh access
// token (no ID-token signature handling needed); an unverified email is refused.
export async function emailFromCode(o: { code: string; clientId: string; clientSecret: string; redirectUri: string; fetcher?: Fetcher }): Promise<string | null> {
  const f = o.fetcher || fetch;
  const tok = await f('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code: o.code, client_id: o.clientId, client_secret: o.clientSecret, redirect_uri: o.redirectUri, grant_type: 'authorization_code' }).toString(),
  });
  if (!tok.ok) return null;
  const { access_token } = (await tok.json()) as { access_token?: string };
  if (!access_token) return null;
  const ui = await f('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${access_token}` } });
  if (!ui.ok) return null;
  const j = (await ui.json()) as { email?: string; email_verified?: boolean };
  return j.email && j.email_verified === true ? j.email.toLowerCase() : null;
}
