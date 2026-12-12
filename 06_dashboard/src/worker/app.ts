// The dashboard API (Phase 6a). Everything under /api needs a valid session AND an active Users row; admin routes
// also need role admin. POSTs need the header `x-crm: 1` (a custom header forces a CORS preflight, which this app
// never answers, so another site cannot post with the cookie). The Worker writes only: Outbox status/body/approval
// cells, Config retry_brief_requested and wa_paused, and one SystemLog row per write (design §7).
import { Hono, type Context } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { SheetsClient, Fetcher, CellIn } from './sheets.ts';
import { createData, today, withLive, todayRow, sectionsOf, leadPage, prospectRow, prospectPage, PIC_RX, syncedAt, templateList, leadColumns, leadVisible, actionsStart, type User, type Row } from './data.ts';
import schemaMod from '../../../03_sheet/sheets/schema.js';
import rulesMod from '../../../02_match/templates/rules.js';
import reviewMod from '../../../02_match/templates/review-actions.js';
import { SESSION_COOKIE, STATE_COOKIE, SESSION_DAYS, signValue, verifyValue, randomState, loginUrl, emailFromCode } from './auth.ts';
import { cellStamp, dublinDate, dublinStamp, toSerial } from './time.ts';
import { parseMeta, sameText, signatureOk, type LiveEvent, type NewEvent } from './live.ts';

export interface Secrets {
  GOOGLE_CLIENT_ID: string; GOOGLE_CLIENT_SECRET: string; SESSION_SECRET: string;
  META_VERIFY_TOKEN?: string; META_APP_SECRET?: string; HOOK_TOKEN?: string; // Meta webhooks + PC bridge (2026-12-09)
}
// The live hub's methods (hub.ts LiveHub, or a fake in tests).
export interface LiveStore {
  add(evs: NewEvent[], now: number): Promise<number>;
  resolve(igsid: string, username: string): Promise<number>;
  list(after: number): Promise<{ seq: number; events: LiveEvent[] }>;
  seq(): Promise<number>;
  sent(fromMs: number): Promise<{ handle: string; at: number }[]>;
  signOut(email: string, at: number): Promise<void>;
  signedOutAt(email: string): Promise<number>;
}
export interface Deps { sheets: SheetsClient; secrets: Secrets; now?: () => number; fetcher?: Fetcher; live?: LiveStore }
type Vars = { Variables: { user: User } };

const txt = (v: unknown) => (v == null ? '' : String(v).trim());
const APPROVABLE = new Set(['pending', 'failed', 'check']);

const S = schemaMod as { ALLOWED: Record<string, string[]>; TICKET_COLUMNS: string[]; normHandle(s: unknown): string };
// Phase 6b step 1 (design 2026-12-02-phase6b-step1 §2). The "No" reasons; only "Not worth it" moves the stage.
export const NO_REASONS = ['Not worth it', 'Not my ideal client', 'Already handled', 'Other'];
// "What happened?" choices -> the cells they write (only these columns; never a computed one).
export const OUTCOMES: Record<string, { label: string; outcome?: string; call_attended?: string; stage?: string; exclude?: boolean }> = {
  signed: { label: 'Signed', outcome: 'signed', call_attended: 'attended', stage: '8-Client' },
  'not-now': { label: 'Not now', outcome: 'not-now', call_attended: 'attended' },
  'no-budget': { label: 'No budget', outcome: 'no-budget', call_attended: 'attended' },
  'wrong-fit': { label: 'Wrong fit', outcome: 'wrong-fit', call_attended: 'attended' },
  declined: { label: 'Declined', outcome: 'declined', call_attended: 'attended' },
  ghosted: { label: 'Ghosted', outcome: 'ghosted' },
  'no-show': { label: 'No-show', call_attended: 'no_show' },
  'time-waster': { label: 'Time waster', outcome: 'time-waster', call_attended: 'attended', exclude: true },
};
const WRITABLE = ['stage', 'outcome', 'call_attended', 'notes'];
const templateRules = rulesMod as { messageErrors(r: object, o?: { maxLen?: number }): string[]; idErrors(id: string, ids: string[]): string[]; MAX_MSG: number };
// The shared rule texts name columns (msg_1); say it the way the page does.
const friendly = (e: string) => (/^a welcome template has exactly/.test(e)
  ? 'a Welcome template has exactly 2 messages'
  : e.replace(/msg_(\d)/g, 'message $1').replace(/ must be a non-empty string/, ' is empty'));
const MAX_NOTE = 500;
// Match Review (6b step 2b): the PC's MatchReview tab and the Actions columns a tap is written to.
const MR_HEADER = (schemaMod as { NEW_TABS: Record<string, string[]> }).NEW_TABS.MatchReview;
const ACTIONS_HEADER = ['ts', 'handle', 'action', 'reason', 'note', 'by'];
const reviewRules = reviewMod as { latestDecisions(tab: { header: string[]; rows: unknown[][] }, stampOf: (v: unknown) => string): Map<string, { decision: string; by: string; stamp: string }> };
function colA1(i: number): string { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; }

export function createApp(deps: Deps) {
  const now = deps.now || (() => Date.now());
  const data = createData(deps.sheets, now);
  const { secrets } = deps;
  const app = new Hono<Vars>();
  const secure = (c: Context) => new URL(c.req.url).protocol === 'https:';

  // OWASP WSTG review (2026-12-13): the Worker's own answers get the headers public/_headers gives the pages, JSON with
  // people's data is never kept in a browser or proxy cache, and plain http goes to https (local dev stays on http).
  app.use('*', async (c, next) => {
    const u = new URL(c.req.url);
    if (u.protocol === 'http:' && !/^(localhost|127\.0\.0\.1)$/.test(u.hostname)) { u.protocol = 'https:'; return c.redirect(u.toString(), 301); }
    await next();
    const h = c.res.headers;
    h.set('Strict-Transport-Security', 'max-age=31536000');
    h.set('X-Content-Type-Options', 'nosniff');
    h.set('X-Frame-Options', 'DENY');
    h.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (!h.has('Content-Security-Policy')) h.set('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; sandbox");
    if (!h.has('cache-control')) h.set('Cache-Control', 'no-store');
  });

  // ---- sign-in -------------------------------------------------------------------------------------------
  app.get('/auth/login', async (c) => {
    const state = randomState();
    setCookie(c, STATE_COOKIE, await signValue(secrets.SESSION_SECRET, { state, exp: now() + 10 * 60_000 }), { httpOnly: true, secure: secure(c), sameSite: 'Lax', path: '/auth', maxAge: 600 });
    return c.redirect(loginUrl(secrets.GOOGLE_CLIENT_ID, new URL('/auth/callback', c.req.url).toString(), state));
  });

  app.get('/auth/callback', async (c) => {
    const st = await verifyValue<{ state: string; exp: number }>(secrets.SESSION_SECRET, getCookie(c, STATE_COOKIE), now());
    deleteCookie(c, STATE_COOKIE, { path: '/auth' });
    const code = c.req.query('code');
    if (!st || !code || c.req.query('state') !== st.state) return c.html(page('Sign-in expired', 'Please go back and sign in again.', true), 400);
    const email = await emailFromCode({ code, clientId: secrets.GOOGLE_CLIENT_ID, clientSecret: secrets.GOOGLE_CLIENT_SECRET, redirectUri: new URL('/auth/callback', c.req.url).toString(), fetcher: deps.fetcher });
    if (!email) return c.html(page('Sign-in failed', 'Google did not confirm the email address.', true), 403);
    const user = (await data.snapshot()).users.find((u) => u.email === email && u.active);
    if (!user) return c.html(page('Not on the list', 'This Google account is not allowed to use the dashboard. Ask Edgar to add it.', true), 403);
    setCookie(c, SESSION_COOKIE, await signValue(secrets.SESSION_SECRET, { email, iat: now(), exp: now() + SESSION_DAYS * 86_400_000 }), { httpOnly: true, secure: secure(c), sameSite: 'Lax', path: '/', maxAge: SESSION_DAYS * 86_400 });
    return c.redirect('/');
  });

  // Sign-out (2026-12-13 review): a POST with x-crm (another site cannot sign anyone out), and it revokes every session
  // of that email issued before now, so a copied cookie stops working too (on every device of that person).
  const outAt = new Map<string, { at: number; read: number }>();
  const signedOutAt = async (email: string): Promise<number> => {
    const hit = outAt.get(email);
    if (!live || (hit && now() - hit.read < 60_000)) return hit?.at || 0;
    // A hub failure keeps the last known time rather than locking everyone out.
    const at = await live.signedOutAt(email).catch(() => hit?.at || 0);
    outAt.set(email, { at, read: now() });
    return at;
  };
  app.post('/auth/logout', async (c) => {
    if (c.req.header('x-crm') !== '1') return c.json({ error: 'forbidden' }, 403);
    const s = await verifyValue<{ email: string; exp: number }>(secrets.SESSION_SECRET, getCookie(c, SESSION_COOKIE), now());
    if (s && live) { await live.signOut(s.email, now()); outAt.set(s.email, { at: now(), read: now() }); }
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  // ---- Meta webhooks and the PC bridge (2026-12-09) -------------------------------------------------------
  // Meta: GET is the one-time verify handshake, POST the signed events (checked on the raw body, then stored in the
  // live hub; no text). The PC: reads new events and names the person behind each send. No secret set -> refused.
  const live = deps.live;
  app.get('/hook/meta', (c) => {
    const q = (k: string) => c.req.query(k) || '';
    if (!secrets.META_VERIFY_TOKEN || q('hub.mode') !== 'subscribe' || !sameText(q('hub.verify_token'), secrets.META_VERIFY_TOKEN)) return c.text('forbidden', 403);
    return c.text(q('hub.challenge'));
  });
  app.post('/hook/meta', async (c) => {
    if (!live || !secrets.META_APP_SECRET) return c.text('not configured', 503);
    const raw = await c.req.text();
    // META_APP_SECRET may hold two secrets, comma-separated (the Meta app secret and the Instagram app secret): Meta's
    // docs name the app secret, Instagram Login apps show their own; either signature is accepted.
    const sig = c.req.header('x-hub-signature-256');
    let ok = false;
    for (const k of secrets.META_APP_SECRET.split(',').map((x) => x.trim()).filter(Boolean)) if (await signatureOk(k, raw, sig)) ok = true;
    if (!ok) return c.text('bad signature', 401);
    let body: unknown;
    try { body = JSON.parse(raw); } catch { return c.text('ok'); } // signed but unreadable: nothing to keep, no retry
    const evs = parseMeta(body);
    if (evs.length) await live.add(evs, now());
    return c.text('ok');
  });
  const pcOk = (c: Context) => !!live && !!secrets.HOOK_TOKEN && sameText(c.req.header('x-hook-token') || '', secrets.HOOK_TOKEN);
  app.get('/hook/pc', async (c) => {
    if (!pcOk(c)) return c.json({ error: 'forbidden' }, 403);
    return c.json(await live!.list(Number(c.req.query('after')) || 0));
  });
  app.post('/hook/pc/resolve', async (c) => {
    if (!pcOk(c)) return c.json({ error: 'forbidden' }, 403);
    const b = await c.req.json().catch(() => ({})) as { igsid?: unknown; username?: unknown };
    if (typeof b.igsid !== 'string' || typeof b.username !== 'string') return c.json({ error: 'igsid and username' }, 400);
    return c.json({ seq: await live!.resolve(b.igsid, b.username) });
  });

  // ---- session + role on every /api route ----------------------------------------------------------------
  app.use('/api/*', async (c, next) => {
    if (c.req.method !== 'GET' && c.req.header('x-crm') !== '1') return c.json({ error: 'forbidden' }, 403);
    const s = await verifyValue<{ email: string; iat?: number; exp: number }>(secrets.SESSION_SECRET, getCookie(c, SESSION_COOKIE), now());
    if (!s) return c.json({ error: 'sign in' }, 401);
    // Cookies from before iat existed count as issued 7 days before they expire.
    if ((s.iat ?? s.exp - SESSION_DAYS * 86_400_000) <= await signedOutAt(s.email)) return c.json({ error: 'sign in' }, 401);
    const user = (await data.snapshot()).users.find((u) => u.email === s.email && u.active);
    if (!user) return c.json({ error: 'sign in' }, 401);
    c.set('user', user);
    await next();
  });
  const adminOnly = async (c: Context<Vars>, next: () => Promise<void>) => {
    if (c.get('user').role !== 'admin') return c.json({ error: 'admin only' }, 403);
    await next();
  };

  app.get('/api/me', (c) => { const u = c.get('user'); return c.json({ email: u.email, name: u.display_name, role: u.role }); });

  // Today with the live sends merged in (a hub failure never blocks the page: it just shows the Sheet's data).
  const liveSent = async () => {
    if (!live) return [];
    try { return await live.sent(now() - 86400000); } catch { return []; }
  };
  app.get('/api/today', async (c) => c.json(today(withLive(await data.snapshot(), await liveSent(), now()), now())));
  // The live number: the page polls it every few seconds and reloads Today only when it changes.
  app.get('/api/live', async (c) => {
    if (!live) return c.json({ seq: 0 });
    try { return c.json({ seq: await live.seq() }); } catch { return c.json({ seq: 0 }); }
  });

  // Her posts for the Content section of Templates (owner and admin); the page shows 4 at a time (Edgar 2026-12-09).
  app.get('/api/posts', async (c) => c.json({ posts: await data.posts() }));
  // A post's picture (PC post grid, 2026-12-10), fetched by the Worker like /api/pic: the link only from the Posts row.
  app.get('/api/postpic/:shortcode', async (c) => {
    const url = await data.postThumb(c.req.param('shortcode'));
    if (!PIC_RX.test(url)) return c.body(null, 404);
    const res = await (deps.fetcher || fetch)(url).catch(() => null);
    const type = res?.headers.get('content-type') || '';
    if (!res || !res.ok || !type.startsWith('image/')) return c.body(null, 404);
    return new Response(res.body, { headers: { 'content-type': type, 'cache-control': 'private, max-age=86400' } });
  });

  // A post's video (Edgar 2026-12-10): Instagram's CDN refuses a page on another site (it checks the referrer), so the
  // Worker fetches it, passing the browser's Range on for seeking; the link only from the Posts row.
  app.get('/api/postvideo/:shortcode', async (c) => {
    const url = await data.postVideo(c.req.param('shortcode'));
    if (!PIC_RX.test(url)) return c.body(null, 404);
    const range = c.req.header('range');
    const res = await (deps.fetcher || fetch)(url, range ? { headers: { range } } : undefined).catch(() => null);
    const type = res?.headers.get('content-type') || '';
    if (!res || !(res.ok || res.status === 206) || !type.startsWith('video/')) return c.body(null, 404);
    const h = new Headers({ 'content-type': type, 'cache-control': 'private, max-age=3600', 'accept-ranges': 'bytes' });
    for (const k of ['content-length', 'content-range']) { const v = res.headers.get(k); if (v) h.set(k, v); }
    return new Response(res.body, { status: res.status, headers: h });
  });

  // Post + DM templates (owner and admin), read-only: the exact messages to copy. Editing comes with 6b step 2.
  app.get('/api/templates', async (c) => {
    const list = templateList(await data.snapshot());
    return list ? c.json({ templates: list }) : c.json({ error: 'the Templates tab columns changed; tell Edgar' }, 503);
  });

  // Leads page (6b step 2; owner and admin): every lead who passes the exclusion rule, for search and filters in the
  // page. Narrow columns only; the card (/api/lead) reads the rest of one lead's row when tapped.
  // The answer is kept while both cached reads are the same objects (a write clears them), so only the first request
  // after a refresh pays for the exclusion pass (~2.5 ms cold at real size).
  let leadsMemo: { s: object; raw: object; body: string } | null = null;
  app.get('/api/leads', async (c) => {
    const s = await data.snapshot();
    const raw = await data.leads();
    if (!leadsMemo || leadsMemo.s !== s || leadsMemo.raw !== raw) {
      const leads = leadColumns(s, raw);
      leadsMemo = { s, raw, body: JSON.stringify({ leads, stages: S.ALLOWED.stage, sources: S.ALLOWED.source, syncedAt: syncedAt(s), followingOk: s.following.size > 0 }) };
    }
    return c.body(leadsMemo.body, 200, { 'content-type': 'application/json; charset=UTF-8' });
  });

  // A prospect's profile picture, fetched from Instagram's CDN by the Worker (the CDN refuses other sites' pages).
  // The link comes only from the Sheet, never from the page. Expired link -> 404 and the page shows initials.
  app.get('/api/pic/:handle', async (c) => {
    const r = prospectRow(await data.snapshot(), c.req.param('handle'));
    const url = r ? String(r.pic ?? '') : '';
    if (!PIC_RX.test(url)) return c.body(null, 404);
    const res = await (deps.fetcher || fetch)(url).catch(() => null);
    const type = res?.headers.get('content-type') || '';
    if (!res || !res.ok || !type.startsWith('image/')) return c.body(null, 404);
    return new Response(res.body, { headers: { 'content-type': type, 'cache-control': 'private, max-age=86400' } });
  });

  app.get('/api/lead/:handle', async (c) => {
    // App speed (2026-12-04): the snapshot and the Leads read (both cached 60 s) give the lead's Tickets row and
    // LeadState row numbers, so a warm card is one Sheets read. Rows shift when tickets are inserted at the top, so
    // each row read this way is kept only when its handle still matches; otherwise the full search below runs.
    // A failed Leads read (e.g. LeadState columns changed) only costs the shortcut: the full search still runs.
    const [s, raw] = await Promise.all([data.snapshot(), data.leads().catch(() => null)]);
    const h = S.normHandle(c.req.param('handle'));
    // A lead on Today, or (Leads page, 6b step 2) any visible lead on Tickets: name and last messages then come from
    // the lead's LeadState row.
    let tr = todayRow(s, h);
    // Phase 9: a New follower / Post Engager not on the other lists gets the prospect card (no Tickets read).
    const pr = !tr ? prospectRow(s, h) : null;
    if (pr) return c.json(prospectPage(s, pr, now()));
    const fromState = !tr && leadVisible(s, h);
    if (fromState) tr = { handle: h, first: '', display_name: '', excerpt_json: '' };
    if (!tr) return c.json({ error: 'not found' }, 404);
    const n = raw?.ticketRow.get(h);
    const m = fromState ? raw?.stateRow.get(h) : undefined;
    const ranges = ['Tickets!A1:AS1', ...(n ? [`Tickets!A${n}:AS${n}`] : []), ...(m ? [`LeadState!A${m}:G${m}`] : [])];
    const got = await deps.sheets.batchGet(ranges);
    const hdr = got[0];
    let row = n ? got[1] : [];
    if (m) {
      const r = (got[n ? 2 : 1][0] || []) as unknown[];
      if (S.normHandle(r[0]) === h) tr = { handle: h, first: '', display_name: txt(r[5]), excerpt_json: txt(r[6]) };
    }
    // The lead's own Tickets row only, read with the header, so a moved column is mapped by name, never by position.
    // Not where the cached column said (a ticket inserted or added since): find it by handle in column A, then read it.
    if (S.normHandle(((row[0] || []) as unknown[])[0]) !== h) {
      const [col] = await deps.sheets.batchGet(['Tickets!A2:A']);
      const i = col.findIndex((r) => S.normHandle((r || [])[0]) === h);
      if (i < 0) return c.json({ error: 'not found' }, 404);
      [row] = await deps.sheets.batchGet([`Tickets!A${i + 2}:AS${i + 2}`]);
    }
    const handle = h;
    const page = leadPage(s, tr, hdr[0] || [], row[0] || []);
    return page ? c.json({ ...page, sections: sectionsOf(s, handle), stages: S.ALLOWED.stage, noReasons: NO_REASONS, outcomes: Object.entries(OUTCOMES).map(([value, o]) => ({ value, label: o.label })) }) : c.json({ error: 'not found' }, 404);
  });

  // ---- Phase 6b: Coach's taps (owner and admin) ---------------------------------------------------------------
  // body: {kind: 'done'} | {kind: 'no', reason, text?} | {kind: 'outcome', value} | {kind: 'stage', stage, stage_seen}
  //       | {kind: 'note', text} | {kind: 'exclude'}
  // Each tap: the lead must be listed where the button is shown; its Tickets row is found by handle and read just
  // before the write; refused (409) if what the page showed has changed; one values write of only stage / outcome /
  // call_attended / notes (a note is prepended, never replaces); one Actions row; Exclude for a time waster;
  // Config recompute_requested; one SystemLog row.
  app.post('/api/lead/:handle/act', async (c) => {
    const user = c.get('user');
    const body = (await c.req.json().catch(() => ({}))) as { kind?: string; reason?: string; text?: string; value?: string; stage?: string; stage_seen?: string };
    const kind = txt(body.kind);
    const s = await data.snapshot();
    const handle = S.normHandle(c.req.param('handle'));
    const sections = sectionsOf(s, handle);
    const onTickets = s.handles.has(handle);
    if (!todayRow(s, handle) && !leadVisible(s, handle) && !((kind === 'exclude' || kind === 'welcomed') && prospectRow(s, handle))) return c.json({ error: 'not found' }, 404);
    // Edgar 2026-12-09: swipe right on New followers = "Welcome already sent": off the list for good (the PC reads the
    // Actions row too), not excluded, not counted (only the template match counts Welcome DMs). No Tickets write.
    if (kind === 'welcomed') {
      if (!s.prospects.some((r) => S.normHandle(r.handle) === handle && txt(r.section) === 'followers') || s.recentWelcomed.has(handle)) return c.json({ error: 'no longer on New followers; reload' }, 409);
      await deps.sheets.appendCells('Actions', [[{ date: toSerial(now()) }, handle, 'welcomed', 'manual', '', user.display_name || user.email]]);
      await logRow(`welcomed ${handle} (Welcome already sent) by ${user.email}`, 'ok');
      data.clear();
      return c.json({ ok: true });
    }
    // Phase 9: a prospect with no ticket can only be excluded: Exclude, Actions and SystemLog rows, no Tickets write.
    if (kind === 'exclude' && !onTickets) {
      if (!prospectRow(s, handle)) return c.json({ error: 'not found' }, 404);
      const name = user.display_name || user.email;
      await deps.sheets.appendCells('Actions', [[{ date: toSerial(now()) }, handle, 'exclude', 'manual', '', name]]);
      if (!s.exclude.has(handle)) await deps.sheets.appendCells('Exclude', [[handle, 'manual', dublinDate(new Date(now()))]]);
      await logRow(`exclude ${handle} (manual, no ticket) by ${user.email}`, 'ok');
      data.clear();
      return c.json({ ok: true });
    }
    const text = txt(body.text).replace(/\s+/g, ' ');
    if (text.length > MAX_NOTE) return c.json({ error: `keep it under ${MAX_NOTE} characters` }, 400);

    // What to write, before reading the row.
    let label = '';
    let reason = '';
    const want: Record<string, string> = {};
    let exclude = ''; // an Exclude reason when the tap also excludes the lead
    if (kind === 'done') {
      if (!sections.some((x) => x === 'needs' || x === 'followUps')) return c.json({ error: 'no longer on the list; reload' }, 409);
      label = 'Done';
    } else if (kind === 'no') {
      reason = txt(body.reason);
      if (!NO_REASONS.includes(reason)) return c.json({ error: 'pick a reason' }, 400);
      if (reason === 'Other' && !text) return c.json({ error: 'say why' }, 400);
      if (!sections.some((x) => x === 'needs' || x === 'followUps')) return c.json({ error: 'no longer on the list; reload' }, 409);
      if (reason === 'Not worth it') want.stage = '10-Lost';
      label = `No (${reason}${text ? `: ${text}` : ''})`;
    } else if (kind === 'outcome') {
      const o = OUTCOMES[txt(body.value)];
      if (!o) return c.json({ error: 'pick what happened' }, 400);
      if (!sections.includes('outcomes')) return c.json({ error: 'no longer waiting for an outcome; reload' }, 409);
      reason = txt(body.value);
      if (o.outcome) want.outcome = o.outcome;
      if (o.call_attended) want.call_attended = o.call_attended;
      if (o.stage) want.stage = o.stage;
      exclude = o.exclude ? 'time_waster' : '';
      label = `Call: ${o.label}`;
    } else if (kind === 'stage') {
      const st = txt(body.stage);
      if (!S.ALLOWED.stage.includes(st)) return c.json({ error: 'not a stage' }, 400);
      want.stage = st;
      reason = st;
      label = `Stage: ${st}`;
    } else if (kind === 'note') {
      if (!text) return c.json({ error: 'write something' }, 400);
      label = text;
    } else if (kind === 'exclude') {
      // Round 3 (Edgar 2026-12-02): swipe left -> trash = Exclude forever (reason manual). The ticket stays.
      exclude = 'manual';
      reason = 'manual';
      label = 'Excluded forever';
    } else return c.json({ error: 'unknown action' }, 400);
    for (const [k, v] of Object.entries(want)) {
      const list = S.ALLOWED[k];
      if (list && !list.includes(v)) return c.json({ error: `${k} value not allowed` }, 400);
    }

    // The lead's own row, found by handle now (rows shift when tickets are inserted at the top).
    const [hdr, col] = await deps.sheets.batchGet(['Tickets!A1:AS1', 'Tickets!A2:A']);
    const header = (hdr[0] || []).map(txt);
    const hits = col.map((r, i) => (S.normHandle((r || [])[0]) === handle ? i : -1)).filter((i) => i >= 0);
    if (hits.length !== 1) return c.json({ error: hits.length ? 'this lead is on two rows of the Sheet; ask Edgar' : 'not found' }, hits.length ? 409 : 404);
    const r = hits[0] + 2;
    const ix = (n: string) => header.indexOf(n);
    if (WRITABLE.some((n) => ix(n) < 0) || ix('handle') !== 0) return c.json({ error: 'the Sheet columns changed; ask Edgar' }, 409);
    const [rowV] = await deps.sheets.batchGet([`Tickets!A${r}:AS${r}`]);
    const row = rowV[0] || [];
    const cur = (n: string) => txt(row[ix(n)]);
    if (S.normHandle(row[0]) !== handle) return c.json({ error: 'the Sheet moved; try again' }, 409);
    if (kind === 'stage' && cur('stage') !== txt(body.stage_seen)) return c.json({ error: `changed by someone else (stage is now ${cur('stage') || 'blank'}); reload` }, 409);
    if (kind === 'outcome' && (cur('outcome') || cur('call_attended') === 'no_show')) return c.json({ error: 'an outcome was already recorded; reload' }, 409);

    const name = user.display_name || user.email;
    // A typed note carries the Dublin time and its own marker, so the card can show typed notes apart from the logs;
    // "|" would split the cell (entries are joined with " | "), so it becomes "/".
    const at = new Date(now());
    const note = kind === 'note'
      ? `${dublinStamp(at).slice(0, 16)} ${name} (note): ${label.replace(/\|/g, '/')}`
      : `${dublinDate(at)} ${name} (dashboard): ${label}`;
    const cells: Record<string, string> = { ...want, notes: cur('notes') ? `${note} | ${cur('notes')}` : note };
    for (const k of Object.keys(want)) if (cur(k) === want[k]) delete cells[k];
    await deps.sheets.updateMany(Object.entries(cells).map(([k, v]) => ({ range: `Tickets!${colA1(ix(k))}${r}`, values: [[v]] })));

    const [back] = await deps.sheets.batchGet([`Tickets!A${r}:AS${r}`]);
    const b = back[0] || [];
    const ok = S.normHandle(b[0]) === handle && Object.entries(cells).every(([k, v]) => txt(b[ix(k)]) === v);
    await deps.sheets.appendCells('Actions', [[{ date: toSerial(now()) }, handle, kind, reason, kind === 'note' || kind === 'no' ? text : '', name]]);
    if (exclude && !s.exclude.has(handle)) await deps.sheets.appendCells('Exclude', [[handle, exclude, dublinDate(new Date(now()))]]);
    await setConfig('recompute_requested', true);
    await logRow(`${kind} ${handle}${reason ? ` (${reason})` : ''} by ${user.email}${ok ? '' : ' (read-back mismatch)'}`, ok ? 'ok' : 'warn');
    data.clear();
    return ok ? c.json({ ok: true }) : c.json({ error: 'written but the read-back differs; reload' }, 409);
  });

  // PC round 2 (Edgar 2026-12-10): change up to 100 leads (one Leads page, 25/50/100) at once. One save for the group, because one
  // per lead would run into Google's per-minute write limit; the same rules as one lead's save otherwise: each row found
  // by handle and re-read, a lead changed since the page loaded skipped and named, notes prepended, values checked.
  app.post('/api/leads/bulk', async (c) => {
    const user = c.get('user');
    const body = (await c.req.json().catch(() => ({}))) as { kind?: string; value?: string; text?: string; leads?: { handle?: string; stage_seen?: string }[] };
    const kind = txt(body.kind); const value = txt(body.value);
    const text = txt(body.text).replace(/\s+/g, ' ');
    const leads = Array.isArray(body.leads) ? body.leads : [];
    if (!leads.length || leads.length > 100) return c.json({ error: 'pick 1 to 100 leads' }, 400);
    let label = ''; const want: Record<string, string> = {};
    if (kind === 'stage') { if (!S.ALLOWED.stage.includes(value)) return c.json({ error: 'not a stage' }, 400); want.stage = value; label = `Stage: ${value}`; }
    else if (kind === 'outcome') { if (!value || !S.ALLOWED.outcome.includes(value)) return c.json({ error: 'not an outcome' }, 400); want.outcome = value; label = `Outcome: ${value}`; }
    else if (kind === 'note') { if (!text) return c.json({ error: 'write something' }, 400); if (text.length > MAX_NOTE) return c.json({ error: `keep it under ${MAX_NOTE} characters` }, 400); label = text; }
    else if (kind === 'exclude') label = 'Excluded forever';
    else return c.json({ error: 'unknown action' }, 400);

    const s = await data.snapshot();
    const [hdr, colA] = await deps.sheets.batchGet(['Tickets!A1:AS1', 'Tickets!A2:A']);
    const header = (hdr[0] || []).map(txt);
    const ix = (n: string) => header.indexOf(n);
    if (WRITABLE.some((n) => ix(n) < 0) || ix('handle') !== 0) return c.json({ error: 'the Sheet columns changed; ask Edgar' }, 409);
    const skipped: { handle: string; why: string }[] = [];
    const found: { handle: string; r: number; seen: string }[] = [];
    for (const l of leads) {
      const handle = S.normHandle(txt(l.handle));
      const hits = colA.map((x, i) => (S.normHandle((x || [])[0]) === handle ? i : -1)).filter((i) => i >= 0);
      if (!handle || !leadVisible(s, handle) || !hits.length) skipped.push({ handle, why: 'not found' });
      else if (hits.length > 1) skipped.push({ handle, why: 'on two rows of the Sheet' });
      else found.push({ handle, r: hits[0] + 2, seen: txt(l.stage_seen) });
    }
    const rows = found.length ? await deps.sheets.batchGet(found.map((f) => `Tickets!A${f.r}:AS${f.r}`)) : [];
    const name = user.display_name || user.email;
    const at = new Date(now());
    const note = kind === 'note' ? `${dublinStamp(at).slice(0, 16)} ${name} (note): ${label.replace(/\|/g, '/')}` : `${dublinDate(at)} ${name} (dashboard): ${label}`;
    const updates: { range: string; values: string[][] }[] = [];
    const saved: string[] = [];
    found.forEach((f, i) => {
      const row = (rows[i] || [])[0] || [];
      const cur = (n: string) => txt(row[ix(n)]);
      if (S.normHandle(row[0]) !== f.handle) return void skipped.push({ handle: f.handle, why: 'the Sheet moved' });
      if (cur('stage') !== f.seen) return void skipped.push({ handle: f.handle, why: `changed by someone else (stage is now ${cur('stage') || 'blank'})` });
      const cells: Record<string, string> = { ...want, notes: cur('notes') ? `${note} | ${cur('notes')}` : note };
      for (const k of Object.keys(want)) if (cur(k) === want[k]) delete cells[k];
      for (const [k, v] of Object.entries(cells)) updates.push({ range: `Tickets!${colA1(ix(k))}${f.r}`, values: [[v]] });
      saved.push(f.handle);
    });
    if (saved.length) {
      await deps.sheets.updateMany(updates);
      await deps.sheets.appendCells('Actions', saved.map((h) => [{ date: toSerial(now()) }, h, kind, kind === 'note' ? '' : kind === 'exclude' ? 'manual' : value, kind === 'note' ? text : '', name]));
      const newEx = kind === 'exclude' ? saved.filter((h) => !s.exclude.has(h)) : [];
      if (newEx.length) await deps.sheets.appendCells('Exclude', newEx.map((h) => [h, 'manual', dublinDate(new Date(now()))]));
      await setConfig('recompute_requested', true);
      await logRow(`bulk ${kind}${value ? ` (${value})` : ''} ${saved.length} leads by ${user.email}${skipped.length ? `; skipped ${skipped.length}` : ''}`, 'ok');
      data.clear();
    }
    const order = leads.map((l) => S.normHandle(txt(l.handle)));
    skipped.sort((x, y) => order.indexOf(x.handle) - order.indexOf(y.handle));
    return c.json({ ok: true, saved, skipped });
  });

  // ---- Templates editing (round 3; owner and admin) -------------------------------------------------------------
  // The same message rules as the PC's `templates` batch (02_match/templates/rules.js). Matching reads Templates fresh
  // on every run, so new wording counts from the next run; sends already counted stay counted.
  async function freshTemplates(): Promise<{ header: string[]; rows: unknown[][] }> {
    const [v] = await deps.sheets.batchGet(['Templates!A1:I']);
    const header = (v[0] || []).map(txt);
    if (['template_id', 'kind', 'msg_1', 'msg_2', 'msg_3', 'active'].some((n) => !header.includes(n))) throw new Error('Templates header changed');
    return { header, rows: v.slice(1) };
  }
  const msgsOf = (b: unknown): string[] | null => {
    if (!Array.isArray(b) || b.length > 3 || b.some((m) => typeof m !== 'string')) return null;
    const out = (b as string[]).map((m) => m.replace(/\r\n/g, '\n').trim());
    while (out.length < 3) out.push('');
    return out;
  };

  app.post('/api/templates/:id/edit', async (c) => {
    const user = c.get('user');
    const id = c.req.param('id');
    const body = (await c.req.json().catch(() => ({}))) as { messages?: unknown; seen?: unknown };
    const msgs = msgsOf(body.messages);
    const seen = msgsOf(body.seen);
    if (!msgs || !seen) return c.json({ error: 'send up to 3 messages' }, 400);
    const { header, rows } = await freshTemplates();
    const ix = (n: string) => header.indexOf(n);
    const i = rows.findIndex((r) => txt((r || [])[ix('template_id')]) === id);
    if (i < 0) return c.json({ error: 'no such template' }, 404);
    const row = rows[i] || [];
    const cur = ['msg_1', 'msg_2', 'msg_3'].map((k) => String(row[ix(k)] ?? '').replace(/\r\n/g, '\n').trim());
    if (cur.some((m, j) => m !== seen[j])) return c.json({ error: 'changed by someone else since you opened it; reload' }, 409);
    const kind = txt(row[ix('kind')]).toLowerCase();
    const errs = templateRules.messageErrors({ kind, msg_1: msgs[0], msg_2: msgs[1], msg_3: msgs[2] }, { maxLen: templateRules.MAX_MSG });
    if (errs.length) return c.json({ error: friendly(errs[0]) }, 400);
    if (msgs.every((m, j) => m === cur[j])) return c.json({ ok: true, unchanged: true });
    const r = i + 2;
    await deps.sheets.updateMany(['msg_1', 'msg_2', 'msg_3'].map((k, j) => ({ range: `Templates!${colA1(ix(k))}${r}`, values: [[msgs[j]]] })));
    const back = await freshTemplates();
    const b = back.rows[i] || [];
    const ok = txt(b[ix('template_id')]) === id && ['msg_1', 'msg_2', 'msg_3'].every((k, j) => String(b[ix(k)] ?? '').trim() === msgs[j]);
    await logRow(`template edited: ${id} by ${user.email}${ok ? '' : ' (read-back mismatch)'}`, ok ? 'ok' : 'warn');
    data.clear();
    return ok ? c.json({ ok: true }) : c.json({ error: 'written but the read-back differs; reload' }, 409);
  });

  app.post('/api/templates/new', async (c) => {
    const user = c.get('user');
    const body = (await c.req.json().catch(() => ({}))) as { name?: unknown; messages?: unknown };
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const msgs = msgsOf(body.messages);
    if (!msgs) return c.json({ error: 'send up to 3 messages' }, 400);
    const { header, rows } = await freshTemplates();
    const ids = rows.map((r) => txt((r || [])[header.indexOf('template_id')]));
    const errs = [...templateRules.idErrors(name, ids), ...templateRules.messageErrors({ kind: 'killshot', msg_1: msgs[0], msg_2: msgs[1], msg_3: msgs[2] }, { maxLen: templateRules.MAX_MSG })];
    if (errs.length) return c.json({ error: friendly(errs[0]) }, 400);
    const by = user.display_name || user.email;
    const cells: Record<string, CellIn> = { template_id: name, kind: 'killshot', post_id: '', msg_1: msgs[0], msg_2: msgs[1], msg_3: msgs[2], active: true, created_at: { date: toSerial(now()) }, created_by: by };
    await deps.sheets.appendCells('Templates', [header.map((h) => (h in cells ? cells[h] : ''))]);
    const back = await freshTemplates();
    const ok = back.rows.some((r) => txt((r || [])[back.header.indexOf('template_id')]) === name);
    await logRow(`template added: ${name} by ${user.email}${ok ? '' : ' (read-back mismatch)'}`, ok ? 'ok' : 'warn');
    data.clear();
    return ok ? c.json({ ok: true }) : c.json({ error: 'written but not found on read-back; reload' }, 409);
  });

  // Content page (Edgar 2026-12-09): link a Killshot to the post it is for. Templates.post_id is the link the PC's post
  // numbers and matcher already read. seen = the post_id the page showed (409 if it changed); a post may have several
  // Killshots (Edgar 2026-12-10), each Killshot one post;
  // '' unlinks.
  app.post('/api/templates/:id/post', async (c) => {
    const user = c.get('user');
    const id = c.req.param('id');
    const body = (await c.req.json().catch(() => ({}))) as { post_id?: unknown; seen?: unknown };
    const pid = typeof body.post_id === 'string' ? body.post_id.trim() : null;
    const seen = typeof body.seen === 'string' ? body.seen.trim() : null;
    if (pid === null || seen === null || (pid && !/^\d{1,30}$/.test(pid))) return c.json({ error: 'pick a post' }, 400);
    if (pid && !(await data.posts()).some((x) => x.post_id === pid)) return c.json({ error: 'no such post; reload' }, 404);
    const { header, rows } = await freshTemplates();
    const ix = (n: string) => header.indexOf(n);
    if (ix('post_id') < 0) return c.json({ error: 'the Templates columns changed; ask Edgar' }, 409);
    const i = rows.findIndex((r) => txt((r || [])[ix('template_id')]) === id);
    if (i < 0) return c.json({ error: 'no such template' }, 404);
    const row = rows[i] || [];
    if (txt(row[ix('kind')]).toLowerCase() !== 'killshot') return c.json({ error: 'only a Killshot goes with a post' }, 400);
    if (txt(row[ix('post_id')]) !== seen) return c.json({ error: 'changed by someone else since you opened it; reload' }, 409);
    if (pid === seen) return c.json({ ok: true, unchanged: true });
    const r = i + 2;
    await deps.sheets.updateMany([{ range: `Templates!${colA1(ix('post_id'))}${r}`, values: [[pid]] }]);
    const back = await freshTemplates();
    const b = back.rows[i] || [];
    const ok = txt(b[ix('template_id')]) === id && txt(b[ix('post_id')]) === pid;
    await logRow(`template ${id} ${pid ? `linked to post ${pid}` : 'unlinked from its post'} by ${user.email}${ok ? '' : ' (read-back mismatch)'}`, ok ? 'ok' : 'warn');
    data.clear();
    return ok ? c.json({ ok: true }) : c.json({ error: 'written but the read-back differs; reload' }, 409);
  });

  // ---- admin: Outbox ----------------------------------------------------------------------------------------
  app.get('/api/outbox', adminOnly, async (c) => {
    const s = await data.snapshot();
    const d = dublinDate(new Date(now()));
    const rows = s.outbox
      .filter((r) => cellStamp(r.created_at).slice(0, 10) === d || APPROVABLE.has(txt(r.status)) || txt(r.status) === 'approved' || txt(r.status) === 'sending')
      .map((r) => ({ outbox_id: txt(r.outbox_id), created_at: cellStamp(r.created_at), kind: txt(r.kind), recipient: txt(r.recipient), body: txt(r.body), status: txt(r.status), approved_by: txt(r.approved_by), approved_at: cellStamp(r.approved_at), sent_at: cellStamp(r.sent_at), error: txt(r.error) }))
      .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    return c.json({ rows, paused: truthy(s.config.wa_paused), retry: briefRetryState(s.outbox, d), refresh: outboundsRefreshState(s.outbox, now()) });
  });

  async function freshOutbox(): Promise<{ header: string[]; rows: unknown[][] }> {
    const [v] = await deps.sheets.batchGet(['Outbox!A1:J']);
    return { header: (v[0] || []).map(txt), rows: v.slice(1) };
  }

  // Re-reads the row; refuses (409) unless its status is still the one the page showed and the move is allowed.
  async function outboxWrite(c: Context<Vars>, to: 'approved' | 'cancelled') {
    const id = c.req.param('id');
    const body = (await c.req.json().catch(() => ({}))) as { status_seen?: string; body?: string };
    const { header, rows } = await freshOutbox();
    const ix = (n: string) => header.indexOf(n);
    const i = rows.findIndex((r) => txt(r[ix('outbox_id')]) === id);
    if (i < 0) return c.json({ error: 'no such row' }, 404);
    const row = rows[i].slice();
    while (row.length < header.length) row.push('');
    const status = txt(row[ix('status')]);
    if (status !== txt(body.status_seen)) return c.json({ error: `changed by someone else (now ${status}); reload` }, 409);
    if (!APPROVABLE.has(status)) return c.json({ error: `cannot change a ${status} row` }, 409);
    const user = c.get('user');
    row[ix('status')] = to;
    if (to === 'approved') {
      row[ix('approved_by')] = user.email;
      row[ix('approved_at')] = toSerial(now());
      if (typeof body.body === 'string' && body.body.trim() && body.body !== txt(row[ix('body')])) row[ix('body')] = body.body;
    }
    // One formatted write of the cells from body to approved_at; the date column keeps its date-time format.
    const names = ['body', 'status', 'approved_by', 'approved_at'];
    const cols = names.map(ix);
    if (cols.some((x) => x < 0)) throw new Error('Outbox header changed');
    const lo = Math.min(...cols), hi = Math.max(...cols);
    const dateCol = ix('approved_at');
    const cells = row.slice(lo, hi + 1).map((v, k): CellIn => (lo + k === dateCol && typeof v === 'number' ? { date: v } : (v as CellIn)));
    await deps.sheets.updateCells('Outbox', i + 1, lo, [cells]);
    const back = await freshOutbox();
    const ok = txt((back.rows[i] || [])[ix('outbox_id')]) === id && txt((back.rows[i] || [])[ix('status')]) === to;
    await logRow(`${to === 'approved' ? 'approve' : 'cancel'} outbox ${id} by ${user.email}${ok ? '' : ' (read-back mismatch)'}`, ok ? 'ok' : 'warn');
    data.clear();
    return ok ? c.json({ ok: true }) : c.json({ error: 'written but the read-back differs; reload' }, 409);
  }
  app.post('/api/outbox/:id/approve', adminOnly, (c) => outboxWrite(c, 'approved'));
  app.post('/api/outbox/:id/cancel', adminOnly, (c) => outboxWrite(c, 'cancelled'));

  // ---- Sync button (2026-12-06): any signed-in user. Config scan_requested = epoch ms; the PC reader answers with
  // scan_done. A request the PC has not answered within SYNC_RUNNING_MS no longer counts as running.
  const SYNC_RUNNING_MS = 15 * 60_000;
  async function syncState() {
    const [v] = await deps.sheets.batchGet(['Config!A1:B']);
    const get = (k: string) => Number((v.find((r) => txt(r[0]) === k) || [])[1]) || 0;
    const requested = get('scan_requested');
    const done = get('scan_done');
    return { requested, done, running: requested > done && now() - requested < SYNC_RUNNING_MS };
  }
  app.get('/api/sync', async (c) => {
    const s = await syncState();
    // Just finished: drop the Worker's cached snapshot so the reload after a Sync reads the new data.
    if (s.requested && s.done >= s.requested && now() - s.requested < SYNC_RUNNING_MS) data.clear();
    return c.json(s);
  });
  app.post('/api/sync', async (c) => {
    const s = await syncState();
    if (s.running) return c.json({ ok: true, requested: s.requested });
    const requested = now();
    await setConfig('scan_requested', requested);
    await logRow(`sync requested by ${c.get('user').email}`, 'ok');
    return c.json({ ok: true, requested });
  });

  // ---- admin: Refresh end-of-shift report (Edgar 2026-12-09) ------------------------------------------------
  // The PC re-runs end-shift for the current shift day (within a few minutes) and replaces the unsent report with the
  // latest counts. Refused once that day's report was sent or may have gone.
  app.post('/api/outbounds/refresh', adminOnly, async (c) => {
    const { rows, header } = await freshOutbox();
    const objs = rows.map((r) => Object.fromEntries(header.map((h, j) => [h, r[j]])) as Row);
    const st = outboundsRefreshState(objs, now());
    if (!st.allowed) return c.json({ error: st.reason }, 409);
    await setConfig('refresh_outbounds_requested', true);
    await logRow(`refresh outbounds ${st.day} requested by ${c.get('user').email}`, 'ok');
    data.clear();
    return c.json({ ok: true, day: st.day });
  });

  // ---- admin: Retry brief, pause / resume -------------------------------------------------------------------
  app.post('/api/brief/retry', adminOnly, async (c) => {
    const { rows, header } = await freshOutbox();
    const objs = rows.map((r) => Object.fromEntries(header.map((h, j) => [h, r[j]])) as Row);
    const st = briefRetryState(objs, dublinDate(new Date(now())));
    if (!st.allowed) return c.json({ error: st.reason }, 409);
    await setConfig('retry_brief_requested', true);
    await logRow(`retry brief requested by ${c.get('user').email}`, 'ok');
    data.clear();
    return c.json({ ok: true });
  });
  for (const [path, value] of [['/api/wa/pause', true], ['/api/wa/resume', false]] as const) {
    app.post(path, adminOnly, async (c) => {
      await setConfig('wa_paused', value);
      await logRow(`WhatsApp ${value ? 'paused' : 'resumed'} by ${c.get('user').email}`, 'ok');
      data.clear();
      return c.json({ ok: true });
    });
  }

  // The Chrome reader's switch (Edgar 2026-12-11): Config reader_mode, read by the PC reader service once a minute.
  // on = also outside its hours, auto = its hours, off = paused. Its budget and breakers bind in every mode.
  app.post('/api/reader/mode', adminOnly, async (c) => {
    const mode = txt(((await c.req.json().catch(() => ({}))) as { mode?: string }).mode);
    if (!['on', 'auto', 'off'].includes(mode)) return c.json({ error: 'pick on, auto or off' }, 400);
    await setConfig('reader_mode', mode);
    await logRow(`reader mode ${mode} by ${c.get('user').email}`, 'ok');
    data.clear();
    return c.json({ ok: true });
  });

  // Health "Read now" (Edgar 2026-12-11): ask the Chrome reader for her followers list or one post's likers next.
  // Config reader_read = '<target>|<epoch ms>', taken by the PC within a minute; budget and breakers still bind.
  app.post('/api/reader/read', adminOnly, async (c) => {
    const target = txt(((await c.req.json().catch(() => ({}))) as { target?: string }).target);
    if (target !== 'followers' && !/^[A-Za-z0-9_-]{5,40}$/.test(target)) return c.json({ error: 'pick new followers or a post' }, 400);
    await setConfig('reader_read', `${target}|${now()}`);
    await logRow(`reader read ${target} asked by ${c.get('user').email}`, 'ok');
    return c.json({ ok: true, ...readState(`${target}|${now()}`) });
  });
  // Its progress, written back by the PC (Edgar 2026-12-11): asked -> reading -> done (people seen) | failed | lapsed.
  // Read fresh (one small range), polled by Health every 10 s while a read is under way.
  app.get('/api/reader/read', adminOnly, async (c) => {
    const [v] = await deps.sheets.batchGet(['Config!A1:B']);
    const row = (v || []).find((r) => txt(r[0]) === 'reader_read');
    return c.json(readState(row ? txt(row[1]) : ''));
  });
  function readState(cell: string) {
    const [target = '', at = '', state = '', n = ''] = cell.split('|');
    const t = Number(at);
    if (!target || !Number.isFinite(t) || !t) return { target: '', at: 0, state: 'none', n: null };
    // An ask the PC never took (reader service down) shows as lapsed after 30 min, like the PC's own rule.
    const st = state || (now() - t > 30 * 60_000 ? 'lapsed' : 'asked');
    return { target, at: t, state: ['reading', 'done', 'failed', 'lapsed', 'asked'].includes(st) ? st : 'asked', n: n === '' ? null : Number(n) };
  }

  // ---- admin: System health -------------------------------------------------------------------------------
  app.get('/api/health', adminOnly, async (c) => {
    const s = await data.snapshot();
    // The log grows ~200 rows a day and is never trimmed: read it from the end in 600-row chunks (at most 5), until
    // both heartbeats are found. The grid can hold blank rows past the data, so an all-blank chunk is just skipped.
    const has = (rows: LogRow[], job: string) => rows.some((r) => r.job === job && r.status === 'heartbeat');
    const rows = await logTail((rs) => has(rs, 'wa') && has(rs, 'reader'));
    const last = (f: (r: { job: string; status: string }) => boolean) => { for (let i = rows.length - 1; i >= 0; i--) if (f(rows[i])) return rows[i]; return null; };
    const since = dublinDate(new Date(now() - 86_400_000));
    // Match Review line: null when the MatchReview tab is not there yet; a read failure leaves the rest of Health.
    const mr = await matchReview(s).catch(() => undefined);
    const matches = mr === undefined ? { error: true } : mr === null ? null : { waiting: mr.filter((i) => !i.decision).length, decided: mr.filter((i) => i.decision).length };
    // Phase 8: the newest job=meta row read; red on Health while it is an error (a token that needs replacing).
    // Bookkeeping rows (the daily usage summary, the Monday step change) say nothing about access: skip them.
    const metaRow = last((r) => r.job === 'meta' && !/^(usage |api step )/.test((r as LogRow).detail));
    const meta = metaRow && metaRow.status === 'error' ? metaRow : null;
    const problems = rows.filter((r) => (r.status === 'error' || r.status === 'warn') && r.ts.slice(0, 10) >= since).slice(-10).reverse();
    return c.json({
      wa: last((r) => r.job === 'wa' && r.status === 'heartbeat'),
      reader: last((r) => r.job === 'reader' && r.status === 'heartbeat'),
      leadStateSyncedAt: syncedAt(s),
      followingCount: s.following.size,
      followingRefreshedAt: s.followingRefreshedAt,
      waPaused: truthy(s.config.wa_paused),
      readerMode: ['on', 'off'].includes(txt(s.config.reader_mode).toLowerCase()) ? txt(s.config.reader_mode).toLowerCase() : 'auto',
      briefLastGoodAt: cellStamp(s.config.brief_last_good_at),
      matches,
      meta,
      problems,
    });
  });

  // ---- admin: Match Review (6b step 2b) -------------------------------------------------------------------------
  // The PC publishes MatchReview: the partial matches still waiting for a decision, with the matched messages. A tap is
  // one Actions row (match_confirm | match_reject, reason = send_id, by = name) that the PC lands as a review batch at
  // the next 06:30 brief or /end-shift (02_match/templates/review-actions.js; newest tap per send_id wins, so a tap can
  // be changed until then). Read apart from the shared snapshot: a missing tab only affects this page and Health's line.
  type MatchItem = { send_id: string; sent_at: string; handle: string; template_id: string; kind: string; text: string; decision: string; decided_by: string };
  async function matchReview(s: Awaited<ReturnType<typeof data.snapshot>>): Promise<MatchItem[] | null> {
    let mr: unknown[][]; let ah: unknown[][]; let tail: unknown[][];
    try {
      [mr, ah, tail] = await deps.sheets.batchGet(['MatchReview!A1:I', 'Actions!A1:F1', `Actions!A${actionsStart(s.config)}:F`]);
    } catch (e) {
      // A range on a missing tab is a 400 from Sheets (the fake says "no tab").
      if ((e as { status?: number })?.status === 400 || /^no tab /.test(String((e as Error)?.message))) return null;
      throw e;
    }
    const header = (mr[0] || []).map(txt);
    if (MR_HEADER.some((n, i) => header[i] !== n)) throw new Error('MatchReview header changed');
    const aHeader = (ah[0] || []).map(txt);
    if (ACTIONS_HEADER.some((n, i) => aHeader[i] !== n)) throw new Error('Actions header changed');
    // Taps since the PC's last read: newer than what the tab carries.
    const recent = reviewRules.latestDecisions({ header: aHeader, rows: tail.filter((r) => txt((r || [])[0]) !== 'ts') }, cellStamp);
    return mr.slice(1).filter((r) => txt((r || [])[0])).map((r) => {
      const at = (n: string) => (r || [])[MR_HEADER.indexOf(n)];
      const id = txt(at('send_id'));
      const d = recent.get(id);
      const mine = cellStamp(at('decided_at'));
      const newer = d && (!mine || d.stamp >= mine);
      return {
        send_id: id, sent_at: cellStamp(at('sent_at')), handle: S.normHandle(at('handle')), template_id: txt(at('template_id')), kind: txt(at('kind')),
        text: txt(at('text')), decision: newer ? d!.decision : txt(at('decision')), decided_by: newer ? d!.by : txt(at('decided_by')),
      };
    });
  }

  app.get('/api/admin/matches', adminOnly, async (c) => {
    const s = await data.snapshot();
    const items = await matchReview(s);
    const templates: Record<string, string[]> = {};
    for (const r of s.templates || []) {
      const id = txt(r.template_id);
      if (id) templates[id] = [r.msg_1, r.msg_2, r.msg_3].map((m) => txt(m)).filter(Boolean);
    }
    return c.json({ ready: items !== null, items: items || [], templates, syncedAt: syncedAt(s) });
  });

  app.post('/api/admin/matches/:id', adminOnly, async (c) => {
    const user = c.get('user');
    const body = (await c.req.json().catch(() => ({}))) as { decision?: string };
    const decision = txt(body.decision);
    if (decision !== 'confirm' && decision !== 'reject') return c.json({ error: 'confirm or reject' }, 400);
    const id = txt(c.req.param('id'));
    const items = await matchReview(await data.snapshot());
    if (items === null) return c.json({ error: 'Match Review is not set up yet (no MatchReview tab)' }, 503);
    const it = items.find((i) => i.send_id === id);
    if (!it) return c.json({ error: 'no longer waiting for review; reload' }, 409);
    if (it.decision === decision) return c.json({ ok: true });
    const name = user.display_name || user.email;
    await deps.sheets.appendCells('Actions', [[{ date: toSerial(now()) }, it.handle, `match_${decision}`, id, '', name]]);
    await logRow(`match ${decision} ${id} by ${user.email}`, 'ok');
    data.clear();
    return c.json({ ok: true });
  });

  // ---- admin: Weekly (Phase 7) ---------------------------------------------------------------------------------
  // The week's Loom script for Edgar to record from (the PC writes one Weekly row per section). Admin only; the small
  // Weekly tab is read whole on each request. No tab yet = an empty answer.
  app.get('/api/admin/weekly', adminOnly, async (c) => {
    let rows: unknown[][] = [];
    try { [rows] = await deps.sheets.batchGet(['Weekly!A1:E']); } catch { return c.json({ weeks: [], week: null, sections: null }); }
    const h = (rows[0] || []).map((v) => txt(v));
    const col = (r: unknown[], name: string) => r[h.indexOf(name)];
    const items = rows.slice(1).map((r) => ({ end: cellStamp(col(r, 'week_end')).slice(0, 10), section: txt(col(r, 'section')), body: txt(col(r, 'body_md')) }))
      .filter((x) => x.end && x.section);
    const weeks = [...new Set(items.map((x) => x.end))].sort().reverse();
    const want = txt(c.req.query('week'));
    const week = want ? (weeks.includes(want) ? want : null) : (weeks[0] || null);
    if (!week) return c.json({ weeks, week: null, sections: null });
    const pick = (s: string) => items.find((x) => x.end === week && x.section === s)?.body || '';
    return c.json({ weeks, week, sections: { script: pick('script'), on_screen: pick('on_screen'), figures: pick('figures') } });
  });

  // ---- admin: Link Review and Exclusions (6b step 2, read-only) --------------------------------------------------
  // Link Review: the reader's `link` warnings (a stored thread link that belonged to someone else was cleared, two
  // tickets for one handle, two handles on one thread), newest first, from the last 3,000 SystemLog rows.
  app.get('/api/admin/links', adminOnly, async (c) => {
    const rows = (await logTail(() => false)).filter((r) => r.job === 'link' && (r.status === 'warn' || r.status === 'error'));
    const items = rows.reverse().map((r) => {
      const m = /^cleared (\S+) /.exec(r.detail) || /^duplicate ticket ([^:\s]+)/.exec(r.detail);
      const h = m ? S.normHandle(m[1]) : '';
      const kind = /^cleared /.test(r.detail) ? 'cleared' : /^duplicate ticket /.test(r.detail) ? 'duplicate' : /^collision /.test(r.detail) ? 'collision' : 'other';
      return { ts: r.ts, kind, detail: r.detail, handle: h };
    });
    return c.json({ items });
  });

  // Exclusions: the Exclude tab, newest first, with the following list's size and age (it drives the "following"
  // exclusion; a stale one may let someone she now follows through).
  app.get('/api/admin/exclusions', adminOnly, async (c) => {
    const s = await data.snapshot();
    const rows = s.excludeRows.map((r, i) => ({ handle: S.normHandle((r || [])[0]), reason: txt((r || [])[1]), added: cellStamp((r || [])[2]).slice(0, 10) || txt((r || [])[2]), i }))
      .filter((r) => r.handle)
      .sort((a, b) => (b.added === a.added ? b.i - a.i : b.added < a.added ? -1 : 1))
      .map(({ i, ...r }) => r);
    const at = s.followingRefreshedAt;
    const ageDays = at ? Math.floor((now() - Date.parse(`${at.slice(0, 10)}T12:00:00Z`)) / 86_400_000) : null;
    return c.json({ rows, followingCount: s.following.size, followingRefreshedAt: at, followingAgeDays: ageDays });
  });

  // SystemLog read from the end in 600-row chunks (at most 5), oldest first; stops early once `enough` says so.
  // The grid can hold blank rows past the data, so an all-blank chunk is just skipped.
  type LogRow = { ts: string; job: string; status: string; detail: string };
  async function logTail(enough: (rows: LogRow[]) => boolean): Promise<LogRow[]> {
    const { rowCount } = await deps.sheets.tabInfo('SystemLog');
    let rows: LogRow[] = [];
    for (let end = rowCount, k = 0; end >= 2 && k < 5; end -= 600, k++) {
      const [chunk] = await deps.sheets.batchGet([`SystemLog!A${Math.max(2, end - 599)}:D${end}`]);
      rows = chunk.filter((r) => r && r.length).map((r) => ({ ts: cellStamp(r[0]), job: txt(r[1]), status: txt(r[2]), detail: txt(r[3]) })).concat(rows);
      if (enough(rows)) break;
    }
    return rows;
  }

  async function setConfig(key: string, value: unknown) {
    const [v] = await deps.sheets.batchGet(['Config!A1:A']);
    const i = v.findIndex((r) => txt(r[0]) === key);
    if (i < 0) throw new Error(`Config key ${key} missing`);
    await deps.sheets.update(`Config!B${i + 1}`, [[value]]);
  }
  async function logRow(detail: string, status: 'ok' | 'warn') {
    await deps.sheets.appendCells('SystemLog', [[{ date: toSerial(now()) }, 'dashboard', status, detail.slice(0, 2000)]]);
  }

  app.onError((err, c) => {
    console.error('dashboard error: ' + String(err && err.message).slice(0, 200));
    return c.json({ error: 'the Sheet could not be read or written; try again in a minute' }, 503);
  });
  return app;
}

const truthy = (v: unknown) => v === true || /^true$/i.test(txt(v));

// Retry is refused once today's brief has gone or may have gone (sent / sending / check), like the PC service.
export function briefRetryState(rows: Row[], dublinToday: string): { allowed: boolean; reason: string } {
  const gone = rows.find((r) => txt(r.kind) === 'brief' && ['sent', 'sending', 'check'].includes(txt(r.status)) &&
    (cellStamp(r.created_at).slice(0, 10) === dublinToday || cellStamp(r.sent_at).slice(0, 10) === dublinToday));
  if (!gone) return { allowed: true, reason: '' };
  return { allowed: false, reason: txt(gone.status) === 'sent' ? "today's brief was already sent" : `today's brief may already have gone (${txt(gone.status)}): look at Coach's chat first` };
}

// The shift day end-shift works on: the Dublin date, or the day before until 04:00 Dublin (a late shift runs past
// midnight) - the same rule as end-shift.js shiftDay.
export function shiftDayOf(ms: number): string {
  const st = dublinStamp(new Date(ms));
  if (Number(st.slice(11, 13)) >= 4) return st.slice(0, 10);
  const d = new Date(Date.parse(st.slice(0, 10) + 'T12:00:00Z') - 86400000);
  return d.toISOString().slice(0, 10);
}
export function outboundsRefreshState(rows: Row[], nowMs: number): { allowed: boolean; reason: string; day: string } {
  const day = shiftDayOf(nowMs);
  const gone = rows.find((r) => txt(r.outbox_id).startsWith(`outbounds-${day}-`) && ['sent', 'sending', 'check'].includes(txt(r.status)));
  if (!gone) return { allowed: true, reason: '', day };
  return { allowed: false, day, reason: txt(gone.status) === 'sent' ? "this shift's report was already sent" : `this shift's report may already have gone (${txt(gone.status)}): look at Coach's chat first` };
}

function page(title: string, msg: string, back: boolean): string {
  const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>` +
    `<body style="font-family:system-ui;margin:2rem;color:#1f2937"><h1>${esc(title)}</h1><p>${esc(msg)}</p>${back ? '<p><a href="/auth/login">Sign in</a></p>' : ''}</body>`;
}
