// Admin System health (iOS style): the PC's heartbeats, the dashboard data age, the following list, recent problems.
import { useEffect, useState } from 'react';
import { get, isStale, load, peek, post, type Health, type PostCard } from '../api.ts';
import { titleOf } from './Content.tsx';
import { Banner, Group, Icon, LargeTitle, Loading, Row, niceDate, useToast } from '../ui.tsx';
import { SyncButton } from '../SyncButton.tsx';
import { readHeartbeat, type Tone } from '../health.ts';

const TONE: Record<Tone, string> = { good: 'text-ok', warn: 'text-[#9a3412]', bad: 'text-danger' };
const State = ({ text, tone }: { text: string; tone: Tone }) => <span className={`font-semibold ${TONE[tone]}`}>{text}</span>;

// The reader's switch (Edgar 2026-12-11): On reads now, also outside its hours; Auto keeps its hours; Off pauses it.
const MODES: ['on' | 'auto' | 'off', string][] = [['on', 'On'], ['auto', 'Auto'], ['off', 'Off']];
const MODE_SAY = { on: 'Reading now, also outside its hours', auto: 'Reads 06:30–07:00 and 08:00–23:30 Dublin', off: 'Paused: reads nothing' };
function ReaderMode({ initial }: { initial: Health['readerMode'] }) {
  const [mode, setMode] = useState(initial);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const pick = async (m: Health['readerMode']) => {
    if (m === mode || busy) return;
    const was = mode; setMode(m); setBusy(true);
    try { await post('/api/reader/mode', { mode: m }); toast(`Reader: ${m === 'on' ? 'On' : m === 'off' ? 'Off' : 'Auto'} (the PC picks it up within a minute)`); }
    catch (e) { setMode(was); toast(`Not saved: ${String((e as Error).message)}`, 'bad'); }
    setBusy(false);
  };
  return (
    <div className="px-4 py-3 flex items-center gap-3">
      {/* Phone (Edgar 2026-12-10): one row, Mode and the switch filling the rest; the line under Mode is PC only. */}
      <span className="shrink-0 lg:flex-1 lg:min-w-0">
        <span className="block text-[16px] lg:text-[15px] font-semibold">Mode</span>
        <span className="hidden lg:block text-[13px] text-muted">{MODE_SAY[mode]}</span>
      </span>
      <span role="radiogroup" aria-label="Reader mode" title={MODE_SAY[mode]} className="flex-1 lg:flex-none flex lg:inline-flex p-0.5 rounded-full bg-fill">
        {MODES.map(([m, label]) => (
          <button key={m} type="button" role="radio" aria-checked={mode === m} disabled={busy} onClick={() => void pick(m)}
            className={`flex-1 lg:flex-none h-8 px-3.5 rounded-full text-[13px] font-bold cursor-pointer transition-colors ${mode === m ? (m === 'off' ? 'bg-ink text-white' : 'bg-brand text-ink') + ' shadow' : 'text-muted'}`}>{label}</button>
        ))}
      </span>
    </div>
  );
}

// "Read now" (Edgar 2026-12-11): ask the Chrome reader for her followers list or one recent post's likers next. The PC
// takes it within a minute; it reads outside its hours too, never while Off; its budget and breakers still bind.
// Progress (asked -> reading -> done | failed | lapsed) comes back from the PC; Read stays locked until it ends.
export type ReadRun = { target: string; at: number; state: 'none' | 'asked' | 'reading' | 'done' | 'failed' | 'lapsed'; n: number | null };
const ago = (ms: number) => { const m = Math.round((Date.now() - ms) / 60_000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
const busyRun = (r: ReadRun | null) => !!r && (r.state === 'asked' || r.state === 'reading');
const recentPosts = (posts: PostCard[]) => posts.filter((p) => Date.now() - Date.parse(p.posted_at.replace(' ', 'T') + 'Z') <= 14 * 86_400_000);
const runName = (r: ReadRun, posts: PostCard[]) => {
  if (r.target === 'followers') return 'new followers';
  const p = posts.find((x) => x.shortcode === r.target);
  return p ? `likers of "${titleOf(p).slice(0, 28)}"` : 'post likers';
};
export function runSay(r: ReadRun, posts: PostCard[]): { text: string; tone: Tone } | null {
  const what = runName(r, posts);
  switch (r.state) {
    case 'asked': return { text: `Waiting to read ${what}`, tone: 'warn' };
    case 'reading': return { text: `Reading ${what}`, tone: 'good' };
    case 'done': return { text: `Read ${what}: ${r.n ?? 0} people`, tone: 'good' };
    case 'failed': return { text: `Could not open ${what}`, tone: 'bad' };
    case 'lapsed': return { text: `Not read in 30 min: ${what}`, tone: 'bad' };
    default: return null;
  }
}
function useReadRun() {
  const [run, setRun] = useState<ReadRun | null>(null);
  const busy = busyRun(run);
  useEffect(() => {
    let live = true;
    const pull = () => get<ReadRun>('/api/reader/read').then((r) => { if (live) setRun(r); }).catch(() => {});
    void pull();
    const t = window.setInterval(pull, busy ? 10_000 : 60_000);
    return () => { live = false; window.clearInterval(t); };
  }, [busy]);
  return [run, setRun] as const;
}

function ReadNow({ run, setRun, posts }: { run: ReadRun | null; setRun: (r: ReadRun) => void; posts: PostCard[] }) {
  const [target, setTarget] = useState('followers');
  const [sending, setSending] = useState(false);
  const toast = useToast();
  const recent = recentPosts(posts);
  const busy = sending || busyRun(run);
  const ask = async () => {
    setSending(true);
    try { setRun(await post<ReadRun>('/api/reader/read', { target })); toast('Asked: the reader opens it within a few minutes (not while Off)'); }
    catch (e) { toast(`Not asked: ${String((e as Error).message)}`, 'bad'); }
    setSending(false);
  };
  const say = run && runSay(run, posts);
  return (
    <div className="px-4 py-3">
      <div className="flex items-center gap-3">
        <span className="shrink-0 text-[16px] lg:text-[15px] font-semibold">Read now</span>
        {/* Own arrow (Edgar 2026-12-11): the browser's sat off-centre against the pill's right edge. */}
        <span className="relative flex-1 min-w-0">
          <select value={target} onChange={(e) => setTarget(e.target.value)} disabled={busy} aria-label="What the reader reads next"
            className="appearance-none w-full h-9 pl-3.5 pr-9 rounded-full bg-fill text-ink text-[14px] font-semibold truncate cursor-pointer disabled:opacity-50 disabled:cursor-default">
            <option value="followers">New followers</option>
            {recent.map((p) => <option key={p.shortcode} value={p.shortcode}>{`Likers: ${titleOf(p).slice(0, 34)} (${niceDate(p.posted_at)})`}</option>)}
          </select>
          <Icon name="chevron-down" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted" />
        </span>
        <button type="button" onClick={() => void ask()} disabled={busy} aria-busy={busy}
          className="shrink-0 h-9 min-w-[72px] px-4 rounded-full bg-brand text-ink text-[14px] font-bold flex items-center justify-center pressable cursor-pointer disabled:opacity-60 disabled:cursor-default">
          {busy ? <span aria-label="Reading" className="w-4 h-4 rounded-full border-2 border-ink/25 border-t-ink animate-spin" /> : 'Read'}
        </button>
      </div>
      {say && <p className={`mt-1.5 text-[13px] ${TONE[say.tone]}`} aria-live="polite">{say.text}{run && !busyRun(run) ? ` · asked ${ago(run.at)}` : ''}</p>}
    </div>
  );
}

const matchesDetail = (m: Health['matches']) => (m === null ? 'not set up' : 'error' in m ? 'unreadable' : String(m.waiting));

export function HealthPage() {
  const [h, setH] = useState<Health | null>(() => peek<Health>('/api/health') ?? null);
  const [err, setErr] = useState('');
  const [run, setRun] = useReadRun();
  const [posts, setPosts] = useState(() => peek<{ posts: PostCard[] }>('/api/posts', Infinity)?.posts ?? []);
  useEffect(() => { load<{ posts: PostCard[] }>('/api/posts').then((x) => setPosts(x.posts)).catch(() => {}); }, []);
  useEffect(() => { load<Health>('/api/health').then(setH).catch((e) => { if (!isStale(e)) setErr(String(e.message)); }); }, []);
  if (err && !h) return <div className="px-safe pt-safe pt-6"><Banner tone="bad">{err}</Banner></div>;
  if (!h) return <Loading />;
  const hb = h.reader ? readHeartbeat(h.reader.detail, h.reader.ts, Date.now()) : null;
  return (
    <div className="pb-28">
      <LargeTitle title="Health" sub="Dublin time" right={<SyncButton />} />
      <div className="px-safe lg:columns-2 lg:gap-6 lg:[&>*]:break-inside-avoid">
        {h.meta && <Banner tone="bad">Meta access failed {niceDate(h.meta.ts)}: {h.meta.detail}</Banner>}
        {h.followingCount === 0 && <Banner tone="bad">The Following tab is empty: Coach's lists show nobody until the PC publishes it.</Banner>}
        <Group header="PC services">
          <Row title="WhatsApp" subtitle={h.wa ? h.wa.detail : 'No heartbeat found'} detail={h.wa ? niceDate(h.wa.ts) : '—'} chevron={false} />
          <Row title="WhatsApp sending" detail={h.waPaused ? 'Paused' : 'On'} chevron={false} />
        </Group>
        <Group header="Instagram reader (Chrome extension)" footer={hb?.stale ? 'No report for over 30 min: is the PC on and the reader service running?' : 'Reports every 15 min. Reads new followers and post likes every 30 min.'}>
          <ReaderMode initial={h.readerMode || 'auto'} />
          <ReadNow run={run} setRun={setRun} posts={posts} />
          {/* A Read now under way shows in Status too (Edgar 2026-12-11). */}
          <Row title="Status" detail={run && busyRun(run) ? <State text={run.state === 'reading' ? 'Reading (Read now)' : 'Waiting (Read now)'} tone={run.state === 'reading' ? 'good' : 'warn'} /> : hb ? <State text={hb.stale ? 'No recent report' : hb.reader.state} tone={hb.stale ? 'bad' : hb.reader.tone} /> : 'No report found'} chevron={false} />
          <Row title="Last report" detail={h.reader ? niceDate(h.reader.ts) : '—'} chevron={false} />
          {hb && <>
            <Row title="Instagram actions today" detail={hb.reader.actions} chevron={false} />
            <Row title="Followers and likes reads today" detail={hb.reader.lists} chevron={false} />
            <Row title="Chats captured today" detail={hb.reader.captures} chevron={false} />
            <Row title="Saving to transcripts" detail={<State text={hb.reader.ingest} tone={hb.reader.ingest === 'OK' ? 'good' : 'bad'} />} chevron={false} />
          </>}
        </Group>
        <Group header="Meta API (DMs, comments, post numbers)" footer="Meta's own limits only: pauses 10 min when Meta's meter reads 90%; stops for the day only if Meta refuses a call.">
          {hb?.meta ? <>
            <Row title="Status" detail={<State text={hb.meta.state} tone={hb.meta.tone} />} chevron={false} />
            <Row title="Usage now" detail={hb.meta.usage} chevron={false} />
            <Row title="Peak today" detail={hb.meta.peak} chevron={false} />
            <Row title="Calls in the last hour" detail={hb.meta.hour} chevron={false} />
            <Row title="Calls today" detail={hb.meta.calls} chevron={false} />
          </> : <Row title="Status" detail="Not reported yet" chevron={false} />}
        </Group>
        <Group header="Data">
          <Row title="Dashboard data" detail={h.leadStateSyncedAt ? niceDate(h.leadStateSyncedAt) : '—'} chevron={false} />
          <Row title="Following list" subtitle={`refreshed ${h.followingRefreshedAt ? niceDate(h.followingRefreshedAt.slice(0, 10)) : '—'}`} detail={`${h.followingCount}`} chevron={false} />
          <Row title="Brief data last good" detail={h.briefLastGoodAt ? niceDate(h.briefLastGoodAt) : '—'} chevron={false} />
          <Row title="Partial matches waiting" to="/admin/matches" detail={matchesDetail(h.matches)}
            subtitle={h.matches && 'decided' in h.matches && h.matches.decided ? `${h.matches.decided} decided, applied at the next brief or end of shift` : undefined} />
        </Group>
        <Group header="Review">
          <Row title="Link Review" subtitle="Chat links cleared or doubled up" to="/admin/links" icon={<Icon name="link" />} />
          <Row title="Exclusions" subtitle="Who is left out, and the following list" to="/admin/exclusions" icon={<Icon name="ban" />} />
          <Row title="Match Review" subtitle="Confirm or reject near-template messages" to="/admin/matches" icon={<Icon name="check" />} />
          <Row title="Weekly" subtitle="Loom script for the week" to="/admin/weekly" icon={<Icon name="message" />} />
        </Group>
        <Group header="Warnings and errors, last 24 h">
          {h.problems.length ? h.problems.map((p, i) => (
            <div key={i} className="px-4 py-2.5">
              <p className="text-[13px] text-muted"><span className={`font-semibold uppercase ${p.status === 'error' ? 'text-danger' : 'text-[#9a3412]'}`}>{p.status}</span> · {p.job} · {niceDate(p.ts)}</p>
              <p className="text-[15px] leading-5 break-words">{p.detail}</p>
            </div>
          )) : <p className="px-4 py-3 text-[15px] text-muted">None.</p>}
        </Group>
      </div>
    </div>
  );
}
