// The dashboard's view of the Sheet. The PC computes the Today lists with the brief's own code and publishes them
// in the TodayList tab every 10 min (03_sheet/sheets/lead-state.js); the Worker reads that small tab plus Exclude,
// Following and four narrow Tickets columns, never all of Tickets (the free Workers plan allows ~10 ms CPU a request).
// One batchGet, cached 60 s per isolate. The full exclusion rule runs again here on every read, so a lead Coach
// excludes, marks client or dnc disappears within a minute even before the next PC sync; an empty Following tab
// hides everyone (fail-closed).
import schemaMod from '../../../03_sheet/sheets/schema.js';
import listsMod from '../../../04_whatsapp/whatsapp/today-lists.js';
import exclusionsMod from '../../../03_sheet/sheets/exclusions.js';
import type { SheetsClient } from './sheets.ts';
import { cellStamp, dublinToUtcMs, dublinDate, toSerial } from './time.ts';
const dublinDateOf = (ms: number) => dublinDate(new Date(ms));

const { normHandle } = schemaMod as { normHandle(s: unknown): string };
type Act = { stamp: string; action: string; reason: string };
const { firstName, latestActions } = listsMod as { firstName(s: string): string; latestActions(tab: unknown[][], kinds?: string[]): Map<string, Act> };
const { build: buildExclusions } = exclusionsMod as { build(o: object): { isExcluded(h: string): { excluded: boolean; reason?: string } } };

export const CACHE_MS = 20_000; // Edgar 2026-12-07: fresher lists (one batchGet per 20 s at most)
export const STALE_MS = 30 * 60_000;
export type Row = Record<string, unknown>;
export interface ListItem { handle: string; first: string; days?: number; when?: string; time?: string; text: string }
export interface TodayLists { needs: ListItem[]; followUps: ListItem[]; calls: ListItem[]; outcomes: ListItem[] }
// Phase 9: a New follower or Post Engager. label: Welcome DM | Killshot | Killshot from Thu 3 (greyed until then).
export interface Prospect { handle: string; first: string; display_name: string; label: string; greyed: boolean; reason: string; pic?: boolean; followed?: string; engaged?: string; shortcode?: string; via?: 'like' | 'comment' | 'both' }
// A tap counts as "not yet in the PC's TodayList" when it is no older than the last sync time minus this margin
// (the PC reads Actions at the start of a sync and stamps the time at its end).
export const SYNC_MARGIN_MS = 20 * 60_000;
// Rows re-read before the PC's Actions row count, in case rows landed while it was syncing.
export const ACTIONS_OVERLAP = 50;
export interface User { email: string; display_name: string; role: 'owner' | 'admin'; active: boolean }

export interface Snapshot {
  today: Row[];
  isExcluded(h: string): { excluded: boolean; reason?: string };
  unclear: Set<string>;
  handles: Set<string>; // every handle on Tickets
  exclude: Set<string>;
  following: Set<string>;
  excludeRows: unknown[][];
  followingRefreshedAt: string;
  users: User[];
  config: Record<string, unknown>;
  outbox: Row[];
  // Newest Done / No tap, and newest outcome tap, per handle among the Actions rows after the PC's last read (6b).
  // Kept apart so a later note, stage change or outcome never cancels a Done.
  recent: Map<string, Act>;
  recentOutcome: Map<string, Act>;
  // New followers swiped "Welcome already sent" (2026-12-09) since the PC's last read; the PC drops them for good.
  recentWelcomed: Map<string, Act>;
  // DailyCounts and Templates rows (small tabs), for the metrics panel and the Templates page. null when the tab's
  // header is not what the dashboard expects (the panel / page then says so; the rest keeps working).
  daily: Row[] | null;
  templates: Row[] | null;
  postStats: Row[] | null;
  prospects: Row[]; // [] when the tab's header is not the expected one
  loadedAt: number;
}
export const DAILY_HEADER = ['date', 'welcome_dms', 'killshots', 'call_bookings', 'source', 'computed_at', 'partial'];
export const TEMPLATE_HEADER = ['template_id', 'kind', 'post_id', 'msg_1', 'msg_2', 'msg_3', 'active'];
export const PROSPECTS_HEADER = ['section', 'handle', 'first', 'display_name', 'action', 'from', 'reason', 'at']; // + shortcode, posts, pic (I:K, optional)
export const POST_STATS_HEADER = ['template_id', 'kind', 'outbounds', 'replies', 'response_rate', 'calls_booked', 'engaged', 'qualified', 'engagement_at', 'reach', 'views', 'saves', 'shares', 'metrics_updated_at'];

export class HeaderError extends Error {}
const RANGES = ['TodayList!A1:I', 'Exclude!A1:C', 'Following!A1:B', 'Users!A1:D', 'Config!A1:C', 'Outbox!A1:J',
  // Four narrow Tickets columns, so the full exclusion rule (client, dnc, she_follows_now, gender) runs on every read.
  'Tickets!A1:A', 'Tickets!V1:V', 'Tickets!AI1:AJ', 'Tickets!AO1:AO',
  // Small tabs for the metrics panel and the Templates page (UI round 2026-12-02).
  'DailyCounts!A1:G', 'Templates!A1:G',
  // Per-template numbers the PC publishes (round 3).
  'PostStats!A1:N',
  // New followers / Post Engagers the PC publishes (Phase 9). Provision the tab before deploying: a missing tab fails the read.
  'Prospects!A1:K'];
const TICKET_COLS: [number, string[]][] = [[6, ['handle']], [7, ['stage']], [8, ['dnc', 'she_follows_now']], [9, ['gender']]];
const EXPECT: Record<number, string[]> = {
  0: ['section', 'handle', 'first', 'days', 'when', 'time', 'text', 'display_name', 'excerpt_json'],
  2: ['handle', 'refreshed_at'],
  3: ['email', 'display_name', 'role', 'active'],
};
const txt = (v: unknown) => (v == null ? '' : String(v).trim());
const truthy = (v: unknown) => v === true || /^true$/i.test(txt(v));

function objects(values: unknown[][]): Row[] {
  const header = (values[0] || []).map(txt);
  return values.slice(1).map((r, i) => {
    const o: Row = { _row: i + 2 };
    header.forEach((h, j) => { if (h) o[h] = r[j] === undefined ? '' : r[j]; });
    return o;
  });
}

export function parseSnapshot(v: unknown[][][], now: number): Snapshot {
  for (const [k, names] of Object.entries(EXPECT)) {
    const got = (v[Number(k)][0] || []).map(txt);
    if (names.some((n, j) => got[j] !== n)) throw new HeaderError(`${RANGES[Number(k)].split('!')[0]} columns changed`);
  }
  const tickets: Row[] = [];
  for (const [k, names] of TICKET_COLS) {
    const b = v[k];
    const got = (b[0] || []).map(txt);
    if (names.some((n, j) => got[j] !== n)) throw new HeaderError('Tickets columns moved');
    for (let i = 1; i < b.length; i++) { const t = (tickets[i - 1] ||= {}); names.forEach((n, j) => { const x = (b[i] || [])[j]; t[n] = x === undefined ? '' : x; }); }
  }
  const [tl, ex, fol, us, cfg, ob] = v;
  const soft = (vals: unknown[][] | undefined, want: string[]) => {
    const got = ((vals || [])[0] || []).map(txt);
    return vals && want.every((n, j) => got[j] === n) ? objects(vals) : null;
  };
  const folRows = objects(fol);
  const users: User[] = objects(us).map((r) => ({
    email: txt(r.email).toLowerCase(), display_name: txt(r.display_name),
    role: (txt(r.role).toLowerCase() === 'admin' ? 'admin' : txt(r.role).toLowerCase() === 'owner' ? 'owner' : 'none') as User['role'],
    active: truthy(r.active),
  })).filter((u) => u.email && (u.role === 'owner' || u.role === 'admin'));
  const config: Record<string, unknown> = {};
  for (const r of cfg.slice(1)) { const k = txt(r[0]); if (k && !(k in config)) config[k] = r[1]; }
  const following = folRows.map((r) => normHandle(r.handle)).filter(Boolean);
  const { isExcluded } = buildExclusions({ tickets, excludeRows: ex.slice(1), followingHandles: following.length ? following : null });
  const unclear = new Set(tickets.filter((t) => /^\s*unclear\s*$/i.test(txt(t.gender))).map((t) => normHandle(t.handle)));
  return {
    isExcluded, unclear,
    handles: new Set(tickets.map((t) => normHandle(t.handle)).filter(Boolean)),
    today: objects(tl),
    exclude: new Set(ex.slice(1).map((r) => normHandle(r[0])).filter(Boolean)),
    excludeRows: ex.slice(1),
    following: new Set(folRows.map((r) => normHandle(r.handle)).filter(Boolean)),
    followingRefreshedAt: folRows.map((r) => cellStamp(r.refreshed_at)).filter(Boolean).sort().pop() || '',
    users, config, outbox: objects(ob), recent: new Map(), recentOutcome: new Map(), recentWelcomed: new Map(),
    // PostStats: only the first 9 columns are required; the Phase 8 number columns are optional until provisioned.
    daily: soft(v[10], DAILY_HEADER), templates: soft(v[11], TEMPLATE_HEADER), postStats: soft(v[12], POST_STATS_HEADER.slice(0, 9)), prospects: soft(v[13], PROSPECTS_HEADER) || [], loadedAt: now,
  };
}

// ---- metrics panel: yesterday and this week (Mon-Sun), from DailyCounts --------------------------------------
// A date may have a `nightly` and an `end_shift` row; a final nightly one wins (Phase 5 spec §7.2), else the newest.
export interface DayCounts { welcome_dms: number; killshots: number; call_bookings: number; partial: boolean }
function countsByDate(rows: Row[]): Map<string, DayCounts & { source: string }> {
  const out = new Map<string, DayCounts & { source: string }>();
  for (const r of rows) {
    const d = cellStamp(r.date).slice(0, 10);
    if (!d) continue;
    const source = txt(r.source);
    // 05_reports/reports/week.js isFinalCount: a nightly row computed on or before its own date is the 06:30 brief's
    // early snapshot of a day not yet over, not its count (unreadable computed_at = trusted).
    const computed = cellStamp(r.computed_at).slice(0, 10);
    if (source === 'nightly' && computed && computed <= d) continue;
    const prev = out.get(d);
    if (prev && prev.source === 'nightly' && source !== 'nightly') continue;
    const n = (x: unknown) => { const v = Number(x); return Number.isFinite(v) && v >= 0 ? v : 0; };
    out.set(d, { welcome_dms: n(r.welcome_dms), killshots: n(r.killshots), call_bookings: n(r.call_bookings), partial: /^yes$/i.test(txt(r.partial)), source });
  }
  return out;
}
const addDays = (ymd: string, k: number) => new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10) + k)).toISOString().slice(0, 10);
export function metrics(s: Snapshot, now: number) {
  if (!s.daily) return null;
  const by = countsByDate(s.daily);
  const today = dublinDateOf(now);
  // Edgar 2026-12-07: today counts at once from the PC's 'sent' Prospects rows (people a message today took off the
  // lists); the nightly / end-of-shift count is the real one, so the larger number wins per kind.
  const sent = (s.prospects || []).filter((r) => txt(r.section) === 'sent' && cellStamp(r.at).slice(0, 10) === today);
  if (sent.length) {
    const c = by.get(today);
    const n = (k: string) => sent.filter((r) => txt(r.action) === k).length;
    by.set(today, { welcome_dms: Math.max(c?.welcome_dms || 0, n('welcome')), killshots: Math.max(c?.killshots || 0, n('killshot')),
      call_bookings: c?.call_bookings || 0, partial: c ? c.partial : false, source: c?.source || 'live' });
  }
  const yesterday = addDays(today, -1);
  const dow = new Date(`${today}T12:00:00Z`).getUTCDay(); // 0 Sun .. 6 Sat
  const monday = addDays(today, -((dow + 6) % 7));
  const y = by.get(yesterday);
  const span = (from: string, to: string) => {
    const t = { from, to, welcome_dms: 0, killshots: 0, call_bookings: 0, partial: false, days: 0 };
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const c = by.get(d);
      if (!c) continue;
      t.welcome_dms += c.welcome_dms; t.killshots += c.killshots; t.call_bookings += c.call_bookings;
      t.partial ||= c.partial; t.days++;
    }
    return t;
  };
  // Charts (UI 2026-12-05): the last 30 days, a day with no row is null ("not counted", never 0); calls booked for the
  // last 6 calendar months (null = no counted day that month); last week up to the same weekday, for the trend marks.
  const days = Array.from({ length: 30 }, (_, i) => {
    const date = addDays(today, i - 29);
    const c = by.get(date);
    return { date, welcome_dms: c ? c.welcome_dms : null, killshots: c ? c.killshots : null, call_bookings: c ? c.call_bookings : null };
  });
  const months = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 6 + i, 1));
    const month = d.toISOString().slice(0, 7);
    let calls: number | null = null;
    for (const [date, c] of by) if (date.startsWith(month)) calls = (calls || 0) + c.call_bookings;
    return { month, call_bookings: calls };
  });
  return {
    yesterday: { date: yesterday, found: !!y, welcome_dms: y?.welcome_dms || 0, killshots: y?.killshots || 0, call_bookings: y?.call_bookings || 0, partial: y ? y.partial : false },
    week: span(monday, today),
    lastWeek: span(addDays(monday, -7), addDays(today, -7)),
    days,
    months,
  };
}

// ---- Templates page: active templates, Welcome first, then Killshots by name --------------------------------------
// `slots` are msg_1..msg_3 as stored (for editing, and the stale check); `stats` the PC's PostStats row, or null.
const msgText = (m: unknown) => String(m ?? '').replace(/\r\n/g, '\n');
export function templateList(s: Snapshot) {
  if (!s.templates) return null;
  const n = (v: unknown) => (txt(v) === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  const stats = new Map((s.postStats || []).map((r) => [txt(r.template_id), {
    outbounds: n(r.outbounds), replies: n(r.replies), response_rate: n(r.response_rate), calls_booked: n(r.calls_booked),
    engaged: n(r.engaged), qualified: n(r.qualified), engagement_at: cellStamp(r.engagement_at),
    reach: n(r.reach), views: n(r.views), saves: n(r.saves), shares: n(r.shares), metrics_updated_at: cellStamp(r.metrics_updated_at),
  }]));
  return s.templates
    .filter((r) => txt(r.template_id) && truthy(r.active))
    .map((r) => {
      const slots = [r.msg_1, r.msg_2, r.msg_3].map(msgText);
      return { template_id: txt(r.template_id), kind: txt(r.kind).toLowerCase(), post_id: txt(r.post_id), slots, messages: slots.map((m) => m.trim()).filter(Boolean), stats: stats.get(txt(r.template_id)) || null };
    })
    .sort((a, b) => (a.kind === b.kind ? a.template_id.localeCompare(b.template_id) : a.kind === 'welcome' ? -1 : b.kind === 'welcome' ? 1 : a.kind.localeCompare(b.kind)));
}

// The first Actions row to read: the PC's row count (Config actions_seen_rows) minus an overlap; row 2 when unknown.
export function actionsStart(config: Record<string, unknown>): number {
  const n = Number(config.actions_seen_rows);
  return Number.isFinite(n) && n > 0 && txt(config.actions_seen_rows) !== '' ? Math.max(2, Math.floor(n) + 2 - ACTIONS_OVERLAP) : 2;
}

// ---- Leads page (6b step 2): every lead who passes the full exclusion rule --------------------------------------
// Narrow Tickets columns (never the whole tab: ~2,200 rows) plus LeadState without its excerpts, header-checked like
// the snapshot. Cached 60 s on its own, read only when the Leads page asks. CPU (free plan ~10 ms a request): one
// pass over the raw rows, no per-row objects, and dates are passed through as the Sheet's serial numbers for the
// phone to format; the answer is column arrays (one array per field), not one object per lead.
// ---- Content (Edgar 2026-12-09): her Instagram posts with their numbers, newest first ---------------------------
// From the Posts tab the PC fills each morning (Meta API, Phase 8). The page embeds each post from its shortcode
// (Instagram's public embed page, no token). Read on its own, only when the Templates page asks.
export const POSTS_RANGE = 'Posts!A1:S';
export interface PostCard {
  post_id: string; shortcode: string; permalink: string; posted_at: string; media_type: string; caption: string;
  views: number | null; reach: number | null; likes: number | null; comments: number | null; saves: number | null; shares: number | null; metrics_updated_at: string;
  thumb: boolean; // a picture link is in the Sheet (shown through /api/postpic/:shortcode)
  video: boolean; // a video file link is in the Sheet (streamed through /api/postvideo/:shortcode; Edgar 2026-12-10)
}
export function postList(values: unknown[][]): PostCard[] {
  const head = ((values || [])[0] || []).map(txt);
  if (!head.includes('post_id') || !head.includes('shortcode')) return [];
  const n = (v: unknown) => (txt(v) === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  return objects(values)
    .filter((r) => /^[A-Za-z0-9_-]{5,40}$/.test(txt(r.shortcode)))
    .map((r) => ({
      post_id: txt(r.post_id), shortcode: txt(r.shortcode),
      permalink: /^https:\/\/www\.instagram\.com\//.test(txt(r.permalink)) ? txt(r.permalink) : `https://www.instagram.com/p/${txt(r.shortcode)}/`,
      posted_at: cellStamp(r.posted_at), media_type: txt(r.media_type), caption: txt(r.caption),
      views: n(r.views), reach: n(r.reach), likes: n(r.likes), comments: n(r.comments), saves: n(r.saves), shares: n(r.shares),
      metrics_updated_at: cellStamp(r.metrics_updated_at), thumb: PIC_RX.test(txt(r.thumb)),
      video: PIC_RX.test(txt(r.video)),
    }))
    .sort((a, b) => b.posted_at.localeCompare(a.posted_at));
}

const LEAD_RANGES = ['Tickets!A1:A', 'Tickets!C1:C', 'Tickets!K1:M', 'Tickets!U1:V', 'LeadState!A1:F'];
const LEAD_HEADS: string[][] = [['handle'], ['name'], ['source', 'first_seen', 'last_engagement'], ['priority_score', 'stage']];
const LEADSTATE_HEADER = ['handle', 'last_sender', 'last_msg_at', 'last_in_at', 'last_out_at', 'display_name'];
// ticketRow: handle -> its first Tickets row number (a hint for the card; rows shift, so the card checks the handle).
export interface LeadsRaw { cols: unknown[][][]; state: Map<string, [string, unknown]>; stateRow: Map<string, number>; ticketRow: Map<string, number>; loadedAt: number }
// Dates are a serial number (Dublin wall clock) or 'yyyy-mm-dd…' text, or '' when blank.
export type SheetDate = number | string;
export interface LeadColumns { handle: string[]; name: string[]; stage: string[]; source: string[]; priority: (number | null)[]; firstSeen: SheetDate[]; lastAt: SheetDate[] }
export function parseLeads(v: unknown[][][], now: number): LeadsRaw {
  LEAD_HEADS.forEach((names, k) => {
    const got = ((v[k] || [])[0] || []).map(txt);
    if (names.some((n, j) => got[j] !== n)) throw new HeaderError('Tickets columns moved');
  });
  const ls = v[LEAD_HEADS.length] || [];
  const got = (ls[0] || []).map(txt);
  if (LEADSTATE_HEADER.some((n, j) => got[j] !== n)) throw new HeaderError('LeadState columns changed');
  const state = new Map<string, [string, unknown]>();
  const stateRow = new Map<string, number>();
  for (let i = 1; i < ls.length; i++) {
    const r = ls[i] || [];
    const h = normHandle(r[0]);
    if (h && !state.has(h)) { state.set(h, [txt(r[5]), r[2]]); stateRow.set(h, i + 1); }
  }
  const ticketRow = new Map<string, number>();
  const hA = v[0] || [];
  for (let i = 1; i < hA.length; i++) { const h = normHandle((hA[i] || [])[0]); if (h && !ticketRow.has(h)) ticketRow.set(h, i + 1); }
  return { cols: v.slice(0, LEAD_HEADS.length), state, stateRow, ticketRow, loadedAt: now };
}
const sheetDate = (v: unknown): SheetDate => (typeof v === 'number' && Number.isFinite(v) ? v : txt(v));
// Visible on the Leads page = on Tickets and not excluded right now (same rule as Today), not gender unclear.
export function leadColumns(s: Snapshot, raw: LeadsRaw): LeadColumns {
  const [hA, nC, kM, uV] = raw.cols;
  const out: LeadColumns = { handle: [], name: [], stage: [], source: [], priority: [], firstSeen: [], lastAt: [] };
  const seen = new Set<string>();
  for (let i = 1; i < hA.length; i++) {
    const h = normHandle((hA[i] || [])[0]);
    if (!h || seen.has(h)) continue;
    seen.add(h);
    if (!visible(s, h)) continue;
    const st = raw.state.get(h);
    const k = kM[i] || [];
    const u = uV[i] || [];
    const p = u[0];
    out.handle.push(h);
    out.name.push((st && st[0]) || txt((nC[i] || [])[0]));
    out.stage.push(txt(u[1]));
    out.source.push(txt(k[0]));
    out.priority.push(typeof p === 'number' && Number.isFinite(p) ? p : null);
    out.firstSeen.push(sheetDate(k[1]));
    out.lastAt.push(sheetDate(st && st[1] !== '' && st[1] != null ? st[1] : k[2]));
  }
  return out;
}
// A lead that may get a card: on the TodayList, or on Tickets (any stage) and visible.
export function leadVisible(s: Snapshot, handleIn: string): boolean {
  const h = normHandle(handleIn);
  return visible(s, h) && s.handles.has(h);
}

export function createData(sheets: SheetsClient, now: () => number = () => Date.now()) {
  let cached: Snapshot | null = null;
  let leadsCached: LeadsRaw | null = null;
  let postsCached: { list: PostCard[]; thumbs: Map<string, string>; videos: Map<string, string>; loadedAt: number } | null = null;
  // Finished data is shared between requests; a read in progress never is: Cloudflare never settles a promise in a
  // request other than the one that created it, so a shared read whose request ended would fail every later request
  // (live 503s, 2026-12-04). A write (clear) bumps gen, so a read that started before it is not cached.
  let gen = 0;
  const loadPosts = async () => {
    if (postsCached && now() - postsCached.loadedAt < CACHE_MS) return postsCached;
    const g = gen;
    const [vals] = await sheets.batchGet([POSTS_RANGE]);
    const thumbs = new Map(objects(vals || []).filter((r) => PIC_RX.test(txt(r.thumb))).map((r) => [txt(r.shortcode), txt(r.thumb)] as [string, string]));
    const videos = new Map(objects(vals || []).filter((r) => PIC_RX.test(txt(r.video))).map((r) => [txt(r.shortcode), txt(r.video)] as [string, string]));
    const fresh = { list: postList(vals || []), thumbs, videos, loadedAt: now() };
    if (g === gen) postsCached = fresh;
    return fresh;
  };
  return {
    async posts(): Promise<PostCard[]> { return (await loadPosts()).list; },
    // The picture link of one post, from the Sheet only (never from the page).
    async postThumb(shortcode: string): Promise<string> { return (await loadPosts()).thumbs.get(shortcode) || ''; },
    async postVideo(shortcode: string): Promise<string> { return (await loadPosts()).videos.get(shortcode) || ''; },
    async leads(): Promise<LeadsRaw> {
      if (leadsCached && now() - leadsCached.loadedAt < CACHE_MS) return leadsCached;
      const g = gen;
      const raw = parseLeads(await sheets.batchGet(LEAD_RANGES), now());
      if (g === gen) leadsCached = raw;
      return raw;
    },
    async snapshot(): Promise<Snapshot> {
      if (cached && now() - cached.loadedAt < CACHE_MS) return cached;
      const g = gen;
      const s = parseSnapshot(await sheets.batchGet(RANGES), now());
      const [rows] = await sheets.batchGet([`Actions!A${actionsStart(s.config)}:C`]);
      const tab = [['ts', 'handle', 'action'], ...rows];
      s.recent = latestActions(tab, ['done', 'no']);
      s.recentOutcome = latestActions(tab, ['outcome']);
      s.recentWelcomed = latestActions(tab, ['welcomed']);
      if (g === gen) cached = s;
      return s;
    },
    clear() { cached = null; leadsCached = null; postsCached = null; gen++; },
  };
}

export function syncedAt(s: Snapshot): string { return cellStamp(s.config.lead_state_synced_at); }

// Visible = on the TodayList and not excluded right now by the full shared rule (Exclude, client, dnc,
// she_follows_now, following, gender M; everyone when Following is empty), and not gender unclear.
function visible(s: Snapshot, handle: string): boolean {
  const h = normHandle(handle);
  return !!h && s.following.size > 0 && !s.isExcluded(h).excluded && !s.unclear.has(h);
}

// A tap the PC's TodayList may not reflect yet hides the lead now: Done / No from Needs and Follow-ups, an outcome
// from "What happened?". Taps older than the sync (minus the margin) are already in TodayList, which the PC rebuilt
// with them, so they are ignored here (a newer message may have brought the lead back).
function tappedSinceSync(s: Snapshot, handle: string, section: string): boolean {
  const h = normHandle(handle);
  const a = section === 'outcomes' ? s.recentOutcome.get(h) : section === 'needs' || section === 'followUps' ? s.recent.get(h) : undefined;
  if (!a) return false;
  const at = syncedAt(s);
  const atMs = at ? dublinToUtcMs(at) : NaN;
  if (!Number.isFinite(atMs)) return true;
  return dublinToUtcMs(a.stamp) >= atMs - SYNC_MARGIN_MS;
}

function item(r: Row): ListItem {
  const days = r.days === '' || r.days == null ? undefined : Number(r.days);
  // The PC writes an outcome's day as 'yyyy-mm-dd' text, which the Sheet stores as a date (read back as a serial).
  const when = typeof r.when === 'number' ? cellStamp(r.when).slice(0, 10) : txt(r.when);
  return { handle: normHandle(r.handle), first: txt(r.first), ...(days !== undefined && Number.isFinite(days) ? { days } : {}), when, time: txt(r.time), text: txt(r.text) };
}

// A profile picture link the reader saw: only a signed Instagram CDN link is ever fetched (by /api/pic).
export const PIC_RX = /^https:\/\/[a-z0-9.-]+\.(cdninstagram\.com|fbcdn\.net)\//;

function prospect(s: Snapshot, r: Row, now: number): Prospect {
  const from = cellStamp(r.from).slice(0, 10);
  const later = txt(r.action) === 'killshot' && !!from && from > dublinDateOf(now);
  const label = txt(r.action) === 'welcome' ? 'Welcome DM'
    : later ? `Killshot from ${new Date(`${from}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', timeZone: 'UTC' }).replace(',', '')}` : 'Killshot';
  // A New follower: how long ago they followed (blank from = an older follower who liked a post).
  let followed: string | undefined;
  if (txt(r.action) === 'welcome') {
    const days = from ? Math.round((Date.parse(`${dublinDateOf(now)}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) : NaN;
    followed = !Number.isFinite(days) ? 'followed a while ago' : days <= 0 ? 'followed today' : days === 1 ? 'followed yesterday' : `followed ${days} days ago`;
  }
  // A Post Engager: how long ago their latest engagement was (Prospects `at`; for a like, when the PC first saw it).
  let engaged: string | undefined;
  const at = dublinToUtcMs(cellStamp(r.at));
  if (txt(r.section) === 'engagers' && Number.isFinite(at)) {
    const min = Math.max(0, Math.floor((now - at) / 60000));
    const days = Math.round((Date.parse(`${dublinDateOf(now)}T00:00:00Z`) - Date.parse(`${dublinDateOf(at)}T00:00:00Z`)) / 86400000);
    engaged = min < 1 ? 'just now' : min < 60 ? `${min} min ago` : min < 24 * 60 ? `${Math.floor(min / 60)} h ago` : days <= 1 ? 'yesterday' : `${days} days ago`;
  }
  // The post tag on the PC: how they engaged with the post the reason names first ("liked + commented on ..." = both).
  const lead = txt(r.reason).split(/;| · /)[0];
  const liked = /\bliked\b/.test(lead), commented = /\bcommented\b/.test(lead);
  const via = liked && commented ? 'both' : liked ? 'like' : commented ? 'comment' : undefined;
  return { handle: normHandle(r.handle), first: txt(r.first), display_name: txt(r.display_name), label, greyed: later, reason: txt(r.reason), ...(PIC_RX.test(txt(r.pic)) ? { pic: true } : {}), ...(followed ? { followed } : {}), ...(engaged ? { engaged } : {}),
    ...(txt(r.shortcode) ? { shortcode: txt(r.shortcode) } : {}), ...(via ? { via } : {}) };
}
const prospectsOf = (s: Snapshot, section: string) => s.prospects.filter((r) => txt(r.section) === section && visible(s, txt(r.handle))
  && !(section === 'followers' && s.recentWelcomed.has(normHandle(r.handle))));
// The visible Prospects row of a handle, or null (Phase 9 card and Exclude without a ticket).
export function prospectRow(s: Snapshot, handleIn: string): Row | null {
  const h = normHandle(handleIn);
  if (!visible(s, h)) return null;
  return s.prospects.find((r) => normHandle(r.handle) === h) || null;
}
// The card of a prospect: profile link, the reason and the next action. Sections tell the page which list it is on.
export function prospectPage(s: Snapshot, r: Row, now: number) {
  const p = prospect(s, r, now);
  return {
    handle: p.handle, first: p.first, display_name: p.display_name, stage: '', next_action: '', next_action_due: '', call_datetime: '', notes: '',
    igUrl: `https://www.instagram.com/${p.handle}/`, linkVerified: false, excerpt: [], sections: [txt(r.section)], stages: [],
    prospect: { label: p.label, greyed: p.greyed, reason: p.reason, shortcode: txt(r.shortcode), posts: Number(r.posts) || 0, pic: !!p.pic },
  };
}

// Live Meta events (2026-12-09): a person on New followers or Post Engagers whom Coach messaged today (live.ts)
// counts as the PC's 'sent' row at once, so they leave the list and the Welcome DM / Killshot cards move now; the PC's
// own 'sent' row replaces this a little later (the snapshot rows then already say 'sent', so nothing counts twice).
export function withLive(s: Snapshot, sent: { handle: string; at: number }[], now: number): Snapshot {
  const day = dublinDateOf(now);
  const by = new Map<string, number>();
  for (const x of sent) if (dublinDateOf(x.at) === day) by.set(normHandle(x.handle), x.at);
  if (!by.size) return s;
  const prospects = s.prospects.map((r) => {
    const at = by.get(normHandle(r.handle));
    const sec = txt(r.section);
    return at != null && (sec === 'followers' || sec === 'engagers') ? { ...r, section: 'sent', at: toSerial(at) } : r;
  });
  return { ...s, prospects };
}

export function today(s: Snapshot, now: number) {
  const rows = s.today.filter((r) => visible(s, txt(r.handle)) && !tappedSinceSync(s, txt(r.handle), txt(r.section)));
  const of = (section: string) => rows.filter((r) => txt(r.section) === section).map(item);
  const at = syncedAt(s);
  const atMs = at ? dublinToUtcMs(at) : NaN;
  return {
    needs: of('needs'), followUps: of('followUps'), calls: of('calls'), outcomes: of('outcomes'), metrics: metrics(s, now),
    followers: prospectsOf(s, 'followers').map((r) => prospect(s, r, now)), // Newest engagement first (Edgar 2026-12-11).
    engagers: prospectsOf(s, 'engagers').sort((a, b) => cellStamp(b.at).localeCompare(cellStamp(a.at))).map((r) => prospect(s, r, now)),
    syncedAt: at, stale: !Number.isFinite(atMs) || now - atMs > STALE_MS, followingOk: s.following.size > 0,
  };
}

// The TodayList row of a lead that may get a page (6a: only leads on Today), or null.
export function todayRow(s: Snapshot, handleIn: string): Row | null {
  const h = normHandle(handleIn);
  if (!visible(s, h)) return null;
  return s.today.find((r) => normHandle(r.handle) === h) || null;
}

// The sections a lead is listed in right now (after the tap check), e.g. ['needs'] or ['calls', 'outcomes'].
export function sectionsOf(s: Snapshot, handleIn: string): string[] {
  const h = normHandle(handleIn);
  if (!visible(s, h)) return [];
  return s.today.filter((r) => normHandle(r.handle) === h && !tappedSinceSync(s, h, txt(r.section))).map((r) => txt(r.section));
}

// The lead page from the TodayList row and the lead's own Tickets row (header + that row, read by the route).
// The full exclusion rule runs again on the ticket itself (client, dnc, she_follows_now, gender M), and gender
// unclear is refused too; any of them -> null.
export function leadPage(s: Snapshot, tr: Row, header: unknown[], row: unknown[]) {
  const h = header.map(txt);
  const t: Row = {};
  h.forEach((n, j) => { if (n) t[n] = row[j] === undefined ? '' : row[j]; });
  const handle = normHandle(tr.handle);
  if (normHandle(t.handle) !== handle) return null;
  const { isExcluded } = buildExclusions({ tickets: [t], excludeRows: s.excludeRows, followingHandles: s.following.size ? [...s.following] : null });
  if (isExcluded(handle).excluded || /^\s*unclear\s*$/i.test(txt(t.gender))) return null;
  let excerpt: { from: string; at: string; text: string }[] = [];
  try { const j = JSON.parse(txt(tr.excerpt_json) || '[]'); if (Array.isArray(j)) excerpt = j.slice(0, 3); } catch { excerpt = []; }
  const url = txt(t.thread_url);
  const verified = cellStamp(t.link_verified_at) !== '';
  const linkOk = !!url && verified && /^https:\/\/www\.instagram\.com\/direct\/t\/\d+\/?$/.test(url);
  return {
    handle,
    first: txt(tr.first) || firstName(txt(tr.display_name) || txt(t.name)),
    display_name: txt(tr.display_name) || txt(t.name),
    stage: txt(t.stage),
    next_action: txt(t.next_action),
    next_action_due: cellStamp(t.next_action_due).slice(0, 10),
    call_datetime: cellStamp(t.call_datetime).slice(0, 16),
    notes: txt(t.notes),
    igUrl: linkOk ? url : `https://www.instagram.com/${encodeURIComponent(handle)}/`,
    linkVerified: linkOk,
    excerpt,
  };
}
