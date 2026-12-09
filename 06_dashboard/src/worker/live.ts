// Live Meta events (Edgar 2026-12-09): Meta's message webhooks land here, are kept in one Durable Object (hub.ts) and
// make the dashboard drop a person off New followers / Post Engagers the moment Coach's DM to them arrives. Pure:
// the Durable Object only loads and saves the state. Never stores message text.

export interface LiveEvent { seq: number; mid: string; igsid: string; echo: boolean; at: number; username?: string }
export interface LiveState { seq: number; events: LiveEvent[] }
export type NewEvent = Omit<LiveEvent, 'seq' | 'username'>;

export const KEEP_MS = 2 * 86400000;
export const MAX_EVENTS = 500;
export const empty = (): LiveState => ({ seq: 0, events: [] });

const prune = (events: LiveEvent[], now: number) => events.filter((e) => now - e.at < KEEP_MS).slice(-MAX_EVENTS);

// New events get the next sequence numbers; a message id seen before (Meta retries for 36 h) is dropped.
export function addEvents(st: LiveState, evs: NewEvent[], now: number): LiveState {
  const seen = new Set(st.events.map((e) => e.mid));
  let seq = st.seq;
  const events = [...st.events];
  for (const e of evs) {
    if (!e.mid || seen.has(e.mid)) continue;
    seen.add(e.mid);
    events.push({ ...e, seq: ++seq });
  }
  return { seq, events: prune(events, now) };
}

// The PC names the person behind an app-scoped id: every event of that id gets the username and a new number, so the
// dashboard (which watches the number) reloads.
export function resolve(st: LiveState, igsid: string, username: string): LiveState {
  const name = String(username || '').trim().toLowerCase().replace(/^@/, '');
  if (!name || !/^[a-z0-9._]{1,30}$/.test(name)) return st;
  let seq = st.seq;
  const events = st.events.map((e) => (e.igsid === igsid && e.username !== name ? { ...e, username: name, seq: ++seq } : e));
  return seq === st.seq ? st : { seq, events };
}

export const after = (st: LiveState, n: number) => st.events.filter((e) => e.seq > n);

// People Coach messaged (resolved echoes) since `fromMs`, newest send per handle.
export function sentSince(st: LiveState, fromMs: number): { handle: string; at: number }[] {
  const by = new Map<string, number>();
  for (const e of st.events) if (e.echo && e.username && e.at >= fromMs) by.set(e.username, Math.max(by.get(e.username) || 0, e.at));
  return [...by].map(([handle, at]) => ({ handle, at }));
}

// Meta's `messages` webhook body -> events. Echo = a message she sent; the other party is then the recipient.
export function parseMeta(body: unknown): NewEvent[] {
  const b = body as { object?: string; entry?: { messaging?: unknown[]; changes?: { field?: string; value?: unknown }[] }[] };
  if (!b || b.object !== 'instagram' || !Array.isArray(b.entry)) return [];
  const out: NewEvent[] = [];
  for (const entry of b.entry) {
    // Real DMs come as entry.messaging[]; the App Dashboard's Test button sends entry.changes[{field:'messages', value}].
    const items = [
      ...(entry && Array.isArray(entry.messaging) ? entry.messaging : []),
      ...(entry && Array.isArray(entry.changes) ? entry.changes.filter((c) => c && c.field === 'messages').map((c) => c.value) : []),
    ];
    for (const raw of items) {
      const m = raw as { sender?: { id?: unknown }; recipient?: { id?: unknown }; timestamp?: unknown; message?: { mid?: unknown; is_echo?: unknown; is_deleted?: unknown } };
      if (!m || !m.message || !m.message.mid || m.message.is_deleted) continue;
      const echo = m.message.is_echo === true;
      const igsid = String((echo ? m.recipient?.id : m.sender?.id) ?? '');
      const t = Number(m.timestamp);
      const at = t < 1e12 ? t * 1000 : t; // milliseconds; the Test sample gives seconds
      if (!igsid || !Number.isFinite(at)) continue;
      out.push({ mid: String(m.message.mid), igsid, echo, at });
    }
  }
  return out;
}

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');

// Same length and every character compared, so the time taken says nothing about where two strings differ.
export function sameText(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || !a.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// X-Hub-Signature-256: "sha256=" + HMAC-SHA256(app secret, raw body) in hex, checked before the body is parsed.
export async function signatureOk(secret: string, raw: string, header: string | null | undefined): Promise<boolean> {
  if (!secret || !header || !header.startsWith('sha256=')) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw)));
  return sameText(header.slice(7).toLowerCase(), mac);
}
