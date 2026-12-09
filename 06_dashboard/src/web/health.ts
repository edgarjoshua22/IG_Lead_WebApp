// The Health page's reader and Meta API lines, read from the reader heartbeat detail (2026-12-06). Pure, tested in node.
// Detail: 'status=.. used=.. ceiling=.. cap=.. engage=.. captures=.. ingest=ok|err [meta=.. calls=.. hour=n/cap usage=.. peak=..]'
export type Tone = 'good' | 'warn' | 'bad';
export type ReaderLine = { state: string; tone: Tone; actions: string; lists: string; captures: string; ingest: string };
export type MetaLine = { state: string; tone: Tone; calls: string; hour: string; usage: string; peak: string };

const ENGAGE_SHARE = 80; // 01_capture/instagram/reader/core.js ENGAGE_SHARE
const STALE_MS = 30 * 60000; // heartbeats come every 15 min

const READER: Record<string, [string, Tone]> = {
  active: ['Reading', 'good'],
  'idle-hours': ['Off hours (reads 06:30–23:30 Dublin)', 'good'],
  paused: ['Paused', 'warn'],
  yield: ['Claude is using the tab', 'warn'],
  hidden: ['Tab hidden', 'warn'],
  tripped: ['Stopped for today (Instagram limit)', 'bad'],
  stalled: ['No contact from Chrome', 'bad'],
};
const META: Record<string, [string, Tone]> = {
  ok: ['Running', 'good'],
  slow: ['Slowing down (usage over 50%)', 'warn'],
  off: ['Off', 'warn'],
  stopped: ['Stopped for today (75% limit)', 'bad'],
  token: ['Access failed: token needs replacing', 'bad'],
};

export function readHeartbeat(detail: string, ts: string, now: number) {
  const f: Record<string, string> = {};
  for (const m of detail.matchAll(/(\w+)=(\S+)/g)) f[m[1]] = m[2];
  const [rs, rt] = READER[f.status] || [f.status || 'Unknown', 'warn' as Tone];
  const reader: ReaderLine = { state: rs, tone: rt, actions: `${f.used ?? '–'} of ${f.cap ?? '–'}`, lists: `${f.engage ?? '–'} of ${ENGAGE_SHARE}`,
    captures: f.captures ?? '–', ingest: f.ingest === 'ok' ? 'OK' : 'Error' };
  let meta: MetaLine | null = null;
  if (f.meta) {
    const [ms, mt] = META[f.meta] || [f.meta, 'warn' as Tone];
    meta = { state: ms, tone: mt, calls: f.calls ?? '–', hour: (f.hour ?? '–').replace('/', ' of '), usage: `${f.usage ?? 0}%`, peak: `${f.peak ?? 0}%` };
  }
  // SystemLog stamps are Dublin wall-clock: compare against now written the same way.
  const nowDublin = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Dublin', dateStyle: 'short', timeStyle: 'medium' }).format(now);
  const at = Date.parse(ts.replace(' ', 'T') + 'Z');
  return { reader, meta, stale: Number.isFinite(at) ? Date.parse(nowDublin.replace(' ', 'T') + 'Z') - at > STALE_MS : true };
}
