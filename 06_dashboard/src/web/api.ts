// Fetch helpers. A 401 sends the browser to Google sign-in; every POST carries x-crm: 1 (the server requires it).
export class ApiError extends Error { status: number; constructor(m: string, s: number) { super(m); this.status = s; } }

async function handle<T>(res: Response): Promise<T> {
  if (res.status === 401) { window.location.href = '/auth/login'; throw new ApiError('sign in', 401); }
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError((j as { error?: string }).error || `error ${res.status}`, res.status);
  return j as T;
}
export const get = <T,>(path: string) => fetch(path, { credentials: 'same-origin' }).then((r) => handle<T>(r));
// Every write the server answered (saved or refused as out of date) empties the cache below, so no screen shows an
// answer from before it.
export const post = <T,>(path: string, body?: unknown) => fetch(path, {
  method: 'POST', credentials: 'same-origin',
  headers: { 'x-crm': '1', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body),
}).then((r) => { clearCache(); return handle<T>(r); });
// Sign-out is a POST (the server revokes the session), then back to the start page whatever it answered.
export const signOut = () => post('/auth/logout').catch(() => undefined).finally(() => { window.location.href = '/'; });

// ---- The phone's cache (app speed 2026-12-04) -------------------------------------------------------------------
// The last good answer per GET path, kept in memory only (gone on reload). A screen starts from peek() and always
// asks again with load(), so coming back shows the last list at once and the fresh one a moment later. Two loads of
// the same path at once share one request (a card prefetched on touch-down). A load that a write overtook (it started
// before the cache was emptied) is not stored and rejects as stale, so a screen never puts back a row a tap removed.
// 12 h (Edgar 2026-12-09: switching tabs must never wait): any answer this phone has shows at once, the fresh one follows.
export const MAX_AGE_MS = 12 * 3_600_000;
const store = new Map<string, { value: unknown; at: number }>();
const inflight = new Map<string, Promise<unknown>>();
let generation = 0;
class StaleError extends Error { constructor() { super('stale'); } }
export const isStale = (e: unknown): boolean => e instanceof StaleError;
export function peek<T>(path: string, maxAgeMs = MAX_AGE_MS, now = Date.now()): T | undefined {
  const e = store.get(path);
  return e && now - e.at <= maxAgeMs ? (e.value as T) : undefined;
}
export function load<T>(path: string): Promise<T> {
  const running = inflight.get(path);
  if (running) return running as Promise<T>;
  const gen = generation;
  const p = get<T>(path).then((v) => {
    if (gen !== generation) throw new StaleError();
    store.set(path, { value: v, at: Date.now() });
    return v;
  }).finally(() => { if (inflight.get(path) === p) inflight.delete(path); });
  inflight.set(path, p);
  return p;
}
// A touch-down load: skipped when this phone already has an answer under a minute old (opening the card still asks
// again), so resting on rows does not cost a Sheets read each time.
export const PREFETCH_FRESH_MS = 60_000;
export function prefetch(path: string): void {
  if (peek(path, PREFETCH_FRESH_MS) !== undefined) return;
  load(path).catch(() => { /* the screen asks again and shows the error */ });
}
export function clearCache(): void { store.clear(); inflight.clear(); generation++; }

export const leadPath = (handle: string) => `/api/lead/${encodeURIComponent(handle)}`;

export interface Me { email: string; name: string; role: 'owner' | 'admin' }
export interface Item { handle: string; first: string; days?: number; when?: string; time?: string; text: string }
export interface Counts { welcome_dms: number; killshots: number; call_bookings: number; partial: boolean }
type Span = Counts & { from: string; to: string; days: number };
export interface DayPoint { date: string; welcome_dms: number | null; killshots: number | null; call_bookings: number | null }
export interface Metrics { yesterday: Counts & { date: string; found: boolean }; week: Span; lastWeek: Span; days: DayPoint[]; months: { month: string; call_bookings: number | null }[] }
// Phase 9: New followers and Post Engagers. label: Welcome DM | Killshot | Killshot from Thu 3 (greyed until then).
export interface Prospect { handle: string; first: string; display_name: string; label: string; greyed: boolean; reason: string; pic?: boolean; followed?: string; engaged?: string; shortcode?: string; via?: 'like' | 'comment' | 'both' }
export interface Today { needs: Item[]; followUps: Item[]; calls: Item[]; outcomes: Item[]; followers?: Prospect[]; engagers?: Prospect[]; metrics: Metrics | null; syncedAt: string; stale: boolean; followingOk: boolean }
export interface PostStats { outbounds: number | null; replies: number | null; response_rate: number | null; calls_booked: number | null; engaged: number | null; qualified: number | null; engagement_at: string; reach: number | null; views: number | null; saves: number | null; shares: number | null; metrics_updated_at: string }
// Her posts for the Content section (Edgar 2026-12-09).
export interface PostCard { post_id: string; shortcode: string; permalink: string; posted_at: string; media_type: string; caption: string; views: number | null; reach: number | null; likes: number | null; comments: number | null; saves: number | null; shares: number | null; metrics_updated_at: string; thumb?: boolean; video?: boolean }
export interface Template { template_id: string; kind: string; post_id: string; slots: string[]; messages: string[]; stats: PostStats | null }
export interface Lead {
  handle: string; first: string; display_name: string; stage: string; next_action: string; next_action_due: string;
  call_datetime: string; notes: string; igUrl: string; linkVerified: boolean; excerpt: { from: string; at: string; text: string }[];
  sections: string[]; stages: string[];
  prospect?: { label: string; greyed: boolean; reason: string; shortcode?: string; posts?: number; pic?: boolean }; // Phase 9: a New follower / Post Engager card; shortcode = an engager's latest post, posts = how many
}
export interface OutboxRow { outbox_id: string; created_at: string; kind: string; recipient: string; body: string; status: string; approved_by: string; approved_at: string; sent_at: string; error: string }
export interface Outbox { rows: OutboxRow[]; paused: boolean; retry: { allowed: boolean; reason: string }; refresh?: { allowed: boolean; reason: string; day: string } }
export interface LogRow { ts: string; job: string; status: string; detail: string }
export interface Health { wa: LogRow | null; reader: LogRow | null; leadStateSyncedAt: string; followingCount: number; followingRefreshedAt: string; waPaused: boolean; readerMode: 'on' | 'auto' | 'off'; briefLastGoodAt: string; matches: { waiting: number; decided: number } | { error: true } | null; meta: LogRow | null; problems: LogRow[] }
// Phase 7: the week's Loom script (admin only).
export interface Weekly { weeks: string[]; week: string | null; sections: { script: string; on_screen: string; figures: string } | null }
// 6b step 2: Leads page and the admin Link Review / Exclusions lists.
export interface LeadItem { handle: string; name: string; stage: string; source: string; priority: number | null; firstSeen: string; lastAt: string }
type SheetDate = number | string;
// The Worker sends one array per field (smaller, and cheaper for it); dates as Sheet serials (Dublin wall clock).
export interface LeadsWire {
  leads: { handle: string[]; name: string[]; stage: string[]; source: string[]; priority: (number | null)[]; firstSeen: SheetDate[]; lastAt: SheetDate[] };
  stages: string[]; sources: string[]; syncedAt: string; followingOk: boolean;
}
export interface Leads { leads: LeadItem[]; stages: string[]; sources: string[]; syncedAt: string; followingOk: boolean }
// serial (days since 1899-12-30, Dublin wall clock) or 'yyyy-mm-dd[ hh:mm…]' text -> 'yyyy-mm-dd hh:mm', '' when unreadable.
export function sheetStamp(v: SheetDate): string {
  if (typeof v === 'number' && Number.isFinite(v)) return new Date(Date.UTC(1899, 11, 30) + Math.round(v * 86400) * 1000).toISOString().slice(0, 16).replace('T', ' ');
  const m = /^(\d{4}-\d{2}-\d{2})(?: (\d{2}:\d{2}))?/.exec(String(v || '').trim());
  return m ? `${m[1]} ${m[2] || '00:00'}` : '';
}
export function leadsFromWire(w: LeadsWire): Leads {
  const c = w.leads;
  const leads = c.handle.map((handle, i) => ({ handle, name: c.name[i] || '', stage: c.stage[i] || '', source: c.source[i] || '', priority: c.priority[i] ?? null, firstSeen: sheetStamp(c.firstSeen[i]), lastAt: sheetStamp(c.lastAt[i]) }));
  return { leads, stages: w.stages, sources: w.sources, syncedAt: w.syncedAt, followingOk: w.followingOk };
}
export interface LinkItem { ts: string; kind: 'cleared' | 'duplicate' | 'collision' | 'other'; detail: string; handle: string }
export interface ExcludeRow { handle: string; reason: string; added: string }
export interface MatchItem { send_id: string; sent_at: string; handle: string; template_id: string; kind: string; text: string; decision: '' | 'confirm' | 'reject'; decided_by: string }
export interface MatchReview { ready: boolean; items: MatchItem[]; templates: Record<string, string[]>; syncedAt: string }
export interface Exclusions { rows: ExcludeRow[]; followingCount: number; followingRefreshedAt: string; followingAgeDays: number | null }
