// Google Sheets REST from the Worker: a service-account JWT signed with WebCrypto (RS256), exchanged for an access
// token (cached until 5 min before expiry), then values:batchGet / values:batchUpdate / values:append.
// No Node APIs: runs in workerd and in Node 24 (tests) alike.

export interface ServiceAccount { client_email: string; private_key: string; token_uri?: string }
export interface Fetcher { (url: string, init?: RequestInit): Promise<Response> }

const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const TOKEN_URI = 'https://oauth2.googleapis.com/token';
const API = 'https://sheets.googleapis.com/v4/spreadsheets';

const enc = new TextEncoder();
export function b64url(bytes: Uint8Array | string): string {
  const b = typeof bytes === 'string' ? enc.encode(bytes) : bytes;
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function pemToDer(pem: string): ArrayBuffer {
  const body = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const bin = atob(body);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

// The signed assertion for the token exchange. Exported for tests (claims and signature).
export async function signJwt(sa: ServiceAccount, nowSec: number): Promise<string> {
  const header = { alg: 'RS256', typ: 'JWT' };
  const claims = { iss: sa.client_email, scope: SCOPE, aud: sa.token_uri || TOKEN_URI, iat: nowSec, exp: nowSec + 3600 };
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const key = await crypto.subtle.importKey('pkcs8', pemToDer(sa.private_key), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(input)));
  return `${input}.${b64url(sig)}`;
}

export class SheetsError extends Error {
  status: number;
  constructor(msg: string, status: number) { super(msg); this.status = status; }
}

// A cell for the structural writes: text, number, boolean, blank (null / ''), or a Dublin wall-clock serial shown as a
// date-time (the same value and format the PC writes through 03_sheet/sheets/tabs.js cellFor).
export type CellIn = string | number | boolean | null | { date: number };
export interface TabInfo { sheetId: number; rowCount: number }

export interface SheetsClient {
  batchGet(ranges: string[]): Promise<unknown[][][]>;
  update(range: string, values: unknown[][]): Promise<void>;
  // Several RAW value ranges in one values:batchUpdate (all or nothing).
  updateMany(data: { range: string; values: unknown[][] }[]): Promise<void>;
  tabInfo(tab: string): Promise<TabInfo>;
  updateCells(tab: string, rowIndex: number, colIndex: number, rows: CellIn[][]): Promise<void>;
  appendCells(tab: string, rows: CellIn[][]): Promise<void>;
}

export const CELL_FIELDS = 'userEnteredValue,userEnteredFormat.numberFormat';
export function cellData(v: CellIn): Record<string, unknown> {
  if (v === null || v === '' || v === undefined) return {};
  if (typeof v === 'object') return { userEnteredValue: { numberValue: v.date }, userEnteredFormat: { numberFormat: { type: 'DATE_TIME', pattern: 'yyyy-mm-dd hh:mm:ss' } } };
  if (typeof v === 'number') return { userEnteredValue: { numberValue: v } };
  if (typeof v === 'boolean') return { userEnteredValue: { boolValue: v } };
  return { userEnteredValue: { stringValue: String(v) } };
}

export function createSheets({ sa, sheetId, fetcher = fetch, now = () => Date.now() }: { sa: ServiceAccount; sheetId: string; fetcher?: Fetcher; now?: () => number }): SheetsClient {
  let token: { value: string; until: number } | null = null;

  async function accessToken(): Promise<string> {
    if (token && now() < token.until) return token.value;
    const assertion = await signJwt(sa, Math.floor(now() / 1000));
    const res = await fetcher(sa.token_uri || TOKEN_URI, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${assertion}`,
    });
    if (!res.ok) throw new SheetsError(`token exchange failed (${res.status})`, res.status);
    const j = (await res.json()) as { access_token: string; expires_in: number };
    token = { value: j.access_token, until: now() + (Number(j.expires_in) - 300) * 1000 };
    return token.value;
  }

  async function call(method: string, url: string, body?: unknown): Promise<any> {
    const res = await fetcher(url, {
      method,
      headers: { authorization: `Bearer ${await accessToken()}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new SheetsError(`Sheets ${method} failed (${res.status})`, res.status);
    return res.json();
  }

  return {
    async batchGet(ranges) {
      const q = ranges.map((r) => `ranges=${encodeURIComponent(r)}`).join('&');
      const j = await call('GET', `${API}/${sheetId}/values:batchGet?${q}&valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER`);
      return (j.valueRanges || []).map((v: { values?: unknown[][] }) => v.values || []);
    },
    async update(range, values) {
      await call('POST', `${API}/${sheetId}/values:batchUpdate`, { valueInputOption: 'RAW', data: [{ range, values }] });
    },
    async updateMany(data) {
      await call('POST', `${API}/${sheetId}/values:batchUpdate`, { valueInputOption: 'RAW', data });
    },
    async tabInfo(tab) {
      const j = await call('GET', `${API}/${sheetId}?fields=${encodeURIComponent('sheets.properties(sheetId,title,gridProperties.rowCount)')}`);
      const sh = (j.sheets || []).find((x: { properties: { title: string } }) => x.properties.title === tab);
      if (!sh) throw new SheetsError(`no tab ${tab}`, 404);
      return { sheetId: Number(sh.properties.sheetId), rowCount: Number(sh.properties.gridProperties.rowCount) || 0 };
    },
    async updateCells(tab, rowIndex, colIndex, rows) {
      const { sheetId: gid } = await this.tabInfo(tab);
      await call('POST', `${API}/${sheetId}:batchUpdate`, { requests: [{ updateCells: { rows: rows.map((r) => ({ values: r.map(cellData) })), fields: CELL_FIELDS, start: { sheetId: gid, rowIndex, columnIndex: colIndex } } }] });
    },
    async appendCells(tab, rows) {
      const { sheetId: gid } = await this.tabInfo(tab);
      await call('POST', `${API}/${sheetId}:batchUpdate`, { requests: [{ appendCells: { sheetId: gid, rows: rows.map((r) => ({ values: r.map(cellData) })), fields: CELL_FIELDS } }] });
    },
  };
}
