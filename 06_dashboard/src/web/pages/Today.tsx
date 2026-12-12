// Coach's landing page (iOS style): large title, a summary line, then four collapsible sections — Needs you today,
// Follow-ups, Calls (same lists and order as the 07:00 brief, unbounded) and What happened? (passed calls with no
// outcome). Tapping a person floats their card over the blurred list; swiping a row left shows Exclude.
import { useEffect, useRef, useState } from 'react';
import { get, load, peek, prefetch, isStale, signOut, leadPath, type Today, type Item, type Metrics, type Prospect, type Template } from '../api.ts';
import { Avatar, picSrc, Banner, Collapsible, Group, Icon, Loading, BrandBar, Pill, Row, SwipeRow, niceDate, useToast, useWide, CountUp, PostThumb, TILE, type SwipeSide } from '../ui.tsx';
import { listDiff } from '../live.ts';
import { trend } from '../charts.ts';
import { TodayDeck } from './TodayDeck.tsx';
import { ExcludeAlert, act, nameOf, RELOAD_EVENT, type Section } from './Actions.tsx';
import { LeadCard } from './LeadCard.tsx';
import { copyText } from './Templates.tsx';
import { dmLink } from '../iglink.ts';
// How often the open Today page checks the live number (Meta webhook events, 2026-12-09). One tiny request each time.
const LIVE_MS = 3000;

const days = (n = 0) => `${n} ${n === 1 ? 'day' : 'days'}`;
const key = (i: Item) => `${i.handle}-${i.when || ''}`;
const todayLabel = () => new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Dublin' });

// "Your numbers" (Edgar 2026-12-02: "a dashboard at the top with her daily metrics"): yesterday's complete numbers and
// this week's running total (Mon-Sun) from DailyCounts, which update at the 07:00 brief and at the end of Edgar's
// shift. The mark on the right compares this week with last week up to the same weekday (UI 2026-12-05).
const TREND = { up: { icon: 'trendUp', cls: 'bg-[#e3f3e7] text-[#1e7a35]', say: 'up on last week' }, same: { icon: 'minus', cls: 'bg-fill text-[#8a8170]', say: 'same as last week' }, down: { icon: 'trendDown', cls: 'bg-[#ffe7e9] text-[#b00012]', say: 'down on last week' } };
// 2026-12-09: a stats sheet - each metric with its icon tile, eyebrow column labels, heavy numbers.
const STAT_ICON = { welcome_dms: 'send', killshots: 'crosshair', call_bookings: 'phone' } as const;
function NumbersCard({ m }: { m: Metrics | null }) {
  const rows: [string, 'welcome_dms' | 'killshots' | 'call_bookings'][] = [['Welcome DMs', 'welcome_dms'], ['Killshots', 'killshots'], ['Calls booked', 'call_bookings']];
  const partial = m && (m.yesterday.partial || m.week.partial);
  return (
    <section aria-label="Your numbers" className="anim-rise mb-6" style={{ animationDelay: '150ms' }}>
      <div className="card overflow-hidden">
        <div className="flex items-center gap-2.5 px-4 pt-4 pb-1">
          <span aria-hidden="true" className="w-1.5 h-[18px] rounded-full bg-brand" />
          <h2 className="disp text-[19px] leading-[22px] font-extrabold uppercase tracking-[.02em]">Your numbers</h2>
        </div>
        {m ? (
          <div className="grid grid-cols-[minmax(0,1fr)_auto_auto_30px] items-center px-4 pb-2">
            <span />
            <span className="eyebrow !tracking-[.06em] text-right py-2 pl-2 min-[360px]:pl-3.5 ">Yesterday</span>
            <span className="eyebrow !tracking-[.06em] text-right py-2 pl-2 min-[360px]:pl-3.5 ">This week</span>
            <span />
            {rows.map(([label, k]) => {
              const t = m.lastWeek ? trend(m.week[k], m.lastWeek[k], m.lastWeek.days) : null;
              return (
                <div key={k} className="contents">
                  <span className="flex items-center gap-2.5 min-w-0 py-2 border-t border-line">
                    <span aria-hidden="true" className="hidden min-[400px]:grid w-8 h-8 rounded-[10px] bg-ink text-brand place-items-center shrink-0"><Icon name={STAT_ICON[k]} className="w-4 h-4" /></span>
                    <span className="text-[14px] min-[400px]:text-[15px] font-semibold truncate">{label}</span>
                  </span>
                  <b className="disp text-[26px] leading-none font-extrabold text-right pl-2 min-[360px]:pl-3.5 self-stretch flex items-center justify-end border-t border-line">{m.yesterday.found ? <CountUp value={m.yesterday[k]} /> : '–'}</b>
                  <b className="disp text-[26px] leading-none font-extrabold text-right pl-2 min-[360px]:pl-3.5 self-stretch flex items-center justify-end border-t border-line"><CountUp value={m.week[k]} /></b>
                  <span className="self-stretch flex items-center justify-end border-t border-line">{t && <span role="img" aria-label={TREND[t].say} className={`w-[22px] h-[22px] rounded-full grid place-items-center ${TREND[t].cls}`}><Icon name={TREND[t].icon} className="w-3.5 h-3.5" /></span>}</span>
                </div>
              );
            })}
          </div>
        ) : <p className="px-4 pt-1 pb-4 text-[15px] text-muted">Numbers are not available right now.</p>}
        {partial && <p className="px-4 pb-3 text-[13px] leading-[18px] text-muted">Some of these days were only partly read, so the real numbers may be higher.</p>}
      </div>
      <p className="px-4 pt-2 text-[13px] leading-[18px] text-muted">Week from Monday, compared with last week to the same day. Today counts as people drop off the lists; the full count comes at 7am and at the end of each shift.</p>
    </section>
  );
}
const greeting = () => { const h = +new Date().toLocaleString('en-GB', { hour: 'numeric', hour12: false, timeZone: 'Europe/Dublin' }); return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'; };

// `openHandle` (the /lead/:handle link) opens that person's card on top of Today.
export function TodayPage({ openHandle, name = '' }: { openHandle?: string; name?: string }) {
  const [d, setD] = useState<Today | null>(() => peek<Today>('/api/today') ?? null); // the last answer, at once
  const [err, setErr] = useState('');
  const [open, setOpen] = useState<{ handle: string; context?: string } | null>(openHandle ? { handle: openHandle } : null);
  const [swiped, setSwiped] = useState(''); // the open row's key, with '#r' when it is open on the right
  const sw = (k: string) => ({ open: (swiped === k ? 'l' : swiped === `${k}#r` ? 'r' : false) as SwipeSide, onOpen: (o: SwipeSide) => setSwiped(o === 'l' ? k : o === 'r' ? `${k}#r` : '') });
  const [excluding, setExcluding] = useState<Item | null>(null);
  const [opened, setOpened] = useState<string[]>([]); // New followers whose profile was opened this visit
  // Phone (Edgar 2026-12-11): Welcome opens the chat with her and copies the Welcome DM's first message, her name in it.
  const [welcomeMsg, setWelcomeMsg] = useState(() => peek<{ templates: Template[] }>('/api/templates')?.templates.find((t) => t.kind === 'welcome')?.messages[0] || '');
  useEffect(() => { load<{ templates: Template[] }>('/api/templates').then((x) => setWelcomeMsg(x.templates.find((t) => t.kind === 'welcome')?.messages[0] || '')).catch(() => {}); }, []);
  const toast = useToast();
  const wide = useWide();
  // PC live feel (spec 2026-12-10 §8): rows that arrive with a refresh flash in; a row taken off by a tap folds away
  // (Welcome sent: with a heart) before it goes.
  const [fresh, setFresh] = useState<Set<string>>(() => new Set());
  const [leaving, setLeaving] = useState<Record<string, 'heart' | 'plain'>>({});
  // PC round 2 (Edgar 2026-12-10): one list open at a time beside the list names, with its own search.
  const [pane, setPane] = useState('needs');
  const [find, setFind] = useState('');
  const reloads = useRef(0); // a failed tap reloads the list: a fold-away still running must not drop the row again
  const prevD = useRef<Today | null>(null);
  useEffect(() => {
    const fetchNow = () => load<Today>('/api/today').then(setD).catch((e) => { if (!isStale(e)) setErr(String(e.message)); });
    fetchNow();
    // Edgar 2026-12-07: keep the lists and the card fresh while the page is open - every 30 s, and on coming back to it.
    const refresh = () => { if (document.visibilityState === 'visible') load<Today>('/api/today').then(setD).catch(() => {}); };
    const t = window.setInterval(refresh, 30_000);
    // Edgar 2026-12-09: a DM Coach sends shows here within seconds. Meta's webhook moves a small live number on the
    // server; it is checked every LIVE_MS while the page is visible and the lists and cards reload only when it moves.
    let seq: number | null = null;
    const check = () => {
      if (document.visibilityState !== 'visible') return;
      get<{ seq: number }>('/api/live').then((r) => { if (seq !== null && r.seq !== seq) refresh(); seq = r.seq; }).catch(() => {});
    };
    const l = window.setInterval(check, LIVE_MS);
    check();
    document.addEventListener('visibilitychange', refresh);
    // A tap saved in the background that failed: reload so the row comes back (Actions.tsx useAct).
    const reload = () => { reloads.current++; load<Today>('/api/today').then(setD).catch(() => {}); };
    window.addEventListener(RELOAD_EVENT, reload);
    return () => { window.clearInterval(t); window.clearInterval(l); document.removeEventListener('visibilitychange', refresh); window.removeEventListener(RELOAD_EVENT, reload); };
  }, []);
  // The sidebar's live dot (desktop) shows when these lists were last updated.
  useEffect(() => { if (d) window.dispatchEvent(new CustomEvent('crm:synced-at', { detail: { syncedAt: d.syncedAt, stale: d.stale } })); }, [d]);
  useEffect(() => {
    const before = prevD.current;
    prevD.current = d;
    if (!d || !before || !wide) return; // never on the first load: nothing flashes when the page opens
    const added = new Set<string>();
    for (const sec of ['needs', 'followUps', 'calls', 'outcomes'] as const) for (const k of listDiff(before[sec] || [], d[sec] || [], key).added) added.add(`${sec}:${k}`);
    for (const sec of ['followers', 'engagers'] as const) for (const k of listDiff(before[sec] || [], d[sec] || [], (p: Prospect) => p.handle).added) added.add(`${sec}:${k}`);
    if (!added.size) return;
    setFresh(added);
    const t = window.setTimeout(() => setFresh(new Set()), 1200);
    return () => window.clearTimeout(t);
  }, [d, wide]);
  if (err) return <div className="px-safe pt-safe pt-6"><Banner tone="bad">{err}</Banner></div>;
  if (!d) return <Loading />;

  const outcomes = d.outcomes || [];
  const followers = d.followers || [];
  const engagers = d.engagers || [];
  // Drop a person from the lists a saved tap took them off: Done / No from Needs and Follow-ups, an outcome from
  // What happened?, Exclude from everything.
  const drop = (handle: string, gone: 'list' | 'outcome' | 'all') => setD((cur) => {
    if (!cur) return cur;
    const keep = (sec: Section) => gone === 'all' || (gone === 'list' ? sec !== 'needs' && sec !== 'followUps' : sec !== 'outcomes');
    const f = (sec: Section) => (keep(sec) ? cur[sec] : (cur[sec] as Item[]).filter((x) => x.handle !== handle));
    const p = (xs?: Prospect[]) => (gone === 'all' ? (xs || []).filter((x) => x.handle !== handle) : xs);
    return { ...cur, needs: f('needs'), followUps: f('followUps'), calls: f('calls'), outcomes: f('outcomes'), followers: p(cur.followers), engagers: p(cur.engagers) };
  });
  const leave = (h: string, kind: 'heart' | 'plain', then: () => void) => {
    if (!wide || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { then(); return; }
    setLeaving((l) => ({ ...l, [h]: kind }));
    const at = reloads.current;
    window.setTimeout(() => { if (reloads.current === at) then(); setLeaving((l) => { const n = { ...l }; delete n[h]; return n; }); }, kind === 'heart' ? 560 : 280);
  };
  const rowCls = (k: string, h: string) => (leaving[h] ? 'row-gone' : fresh.has(k) ? 'row-new' : undefined);
  const heart = (h: string) => leaving[h] === 'heart' && <span aria-hidden="true" className="heart-burst"><Icon name="heart" className="w-7 h-7" /></span>;
  // PC post tag on a Post Engager (spec 2026-12-10 §9): the post they engaged with, and a heart / bubble for how.
  const postTag = (i: Prospect) => (
    <span className="inline-flex items-center gap-1 text-[#d62976]" title={i.via === 'both' ? 'Liked and commented' : i.via === 'comment' ? 'Commented' : 'Liked'}>
      <PostThumb shortcode={i.shortcode!} label="The post they engaged with" className="relative w-7 h-7 rounded-[7px]" />
      {i.via !== 'comment' && <Icon name="heart" className="w-3.5 h-3.5 fill-current" />}
      {i.via !== 'like' && i.via && <Icon name="chat" className="w-3.5 h-3.5 text-ink" />}
    </span>
  );
  const firstOf = (h: string) => [...d.needs, ...d.followUps, ...d.calls, ...outcomes, ...followers, ...engagers].find((x) => x.handle === h)?.first || `@${h}`;
  const exclude = async (i: Item) => {
    // At once on screen; saved in the background, and a failure puts the row back (2026-12-09).
    leave(i.handle, 'plain', () => drop(i.handle, 'all')); toast(`Excluded · ${nameOf(i)}`);
    try { await act(i.handle, { kind: 'exclude' }); } catch (e) { toast(`Not saved, so it is back on the list: ${String((e as Error).message)}`, 'bad'); window.dispatchEvent(new Event(RELOAD_EVENT)); }
  };
  // Swipe right on New followers (Edgar 2026-12-09): her Welcome DM already went, so she leaves the list for good;
  // not excluded and not counted.
  const welcomed = async (i: Item) => {
    leave(i.handle, 'heart', () => drop(i.handle, 'all')); toast(`Welcome already sent · ${nameOf(i)}`);
    try { await act(i.handle, { kind: 'welcomed' }); } catch (e) { toast(`Not saved, so it is back on the list: ${String((e as Error).message)}`, 'bad'); window.dispatchEvent(new Event(RELOAD_EVENT)); }
  };
  // The marker on the right of a row (UI 2026-12-05): waiting / days since in a clock pill (red when it is today), a
  // call time in a phone pill.
  const mark = (section: Section, i: Item, text: string) => {
    if (section === 'calls') return <Pill icon="phone" tone={i.when === 'zoom' ? 'red' : i.when === 'today' ? 'yellow' : 'gray'}>{text}</Pill>;
    if (section === 'outcomes') return <Pill icon="help">{text}</Pill>;
    return <Pill icon="clock" tone={section === 'needs' && !i.days ? 'red' : 'gray'}>{text === 'today' ? 'Today' : text}</Pill>;
  };
  const rows = (items: Item[], section: Section, detail: (i: Item) => string) => (items.length
    ? items.map((i) => {
      const k = `${section}:${key(i)}`;
      return (
        <div key={k} className={rowCls(k, i.handle)}>{heart(i.handle)}
        <SwipeRow {...sw(k)} onDelete={() => { setSwiped(''); setExcluding(i); }} label={nameOf(i)}>
          <Row onIntent={() => prefetch(leadPath(i.handle))} onClick={() => { setSwiped(''); setOpen({ handle: i.handle, context: section === 'needs' ? `waiting ${detail(i)}` : section === 'followUps' ? `${detail(i)} since your message` : section === 'outcomes' ? `call ${detail(i)}` : detail(i) }); }} label={`${nameOf(i)}, ${detail(i)}`}
            icon={<Avatar name={i.first || i.handle} seed={i.handle} />} chevron={false}
            title={i.first || `@${i.handle}`} subtitle={i.first ? `@${i.handle}` : undefined} detail={mark(section, i, detail(i))} />
        </SwipeRow>
        </div>
      );
    })
    : <p className="px-4 py-3 text-[15px] text-muted">Nobody right now</p>);
  // Phase 9: name, handle and the next action only; the reason shows on the card. A Killshot that is not due yet is greyed.
  const prospectRows = (items: Prospect[], section: string) => (items.length
    ? items.map((i) => {
      const k = `${section}:${i.handle}`;
      const it = { handle: i.handle, first: i.first, text: '' } as Item;
      return (
        <div key={k} className={rowCls(k, i.handle)}>{heart(i.handle)}
        <SwipeRow {...sw(k)} onDelete={() => { setSwiped(''); setExcluding(it); }} onRight={section === 'followers' ? () => { setSwiped(''); void welcomed(it); } : undefined} label={nameOf(it)}>
          <div className={i.greyed ? 'opacity-60' : ''}>
            {section === 'followers' ? (
              // Edgar 2026-12-09: no card for a new follower - the row opens her profile in Instagram for the Welcome DM;
              // the Meta webhook takes her off the list once the DM is sent. "Viewed" marks the ones already looked at (a tap saves and counts nothing).
              <Row href={`https://www.instagram.com/${i.handle}/`} link={!wide ? dmLink(i.handle) || undefined : undefined}
                onClick={() => {
                  setSwiped(''); setOpened((o) => (o.includes(i.handle) ? o : [...o, i.handle]));
                  if (!wide && welcomeMsg) { void copyText(i.first ? welcomeMsg.replace(/\bNAME\b/g, i.first) : welcomeMsg); toast('Welcome DM copied: press and hold in the chat, then Paste'); }
                }}
                label={`${nameOf(it)}: open on Instagram to send the Welcome DM`} icon={<Avatar name={i.first || i.handle} seed={i.handle} src={i.pic ? picSrc(i.handle) : undefined} ring={opened.includes(i.handle) ? 'seen' : 'new'} />} chevron={false}
                title={i.first || `@${i.handle}`} subtitle={[i.first ? `@${i.handle}` : '', i.followed].filter(Boolean).join(' · ') || undefined}
                detail={opened.includes(i.handle) ? <Pill icon="check" tone="gray">Viewed</Pill> : <Pill icon="send" tone="yellow">Welcome</Pill>} />
            ) : (
            <Row onIntent={() => prefetch(leadPath(i.handle))} onClick={() => { setSwiped(''); setOpen({ handle: i.handle, context: i.label }); }} label={`${nameOf(it)}, ${i.label}`}
              icon={<Avatar name={i.first || i.handle} seed={i.handle} src={i.pic ? picSrc(i.handle) : undefined} ring={i.greyed ? 'seen' : 'new'} />} chevron={false}
              title={i.first || `@${i.handle}`} subtitle={[i.engaged, i.first ? `@${i.handle}` : ''].filter(Boolean).join(' · ') || undefined}
              detail={<span className="inline-flex items-center gap-2">{wide && i.shortcode && postTag(i)}{i.greyed ? <Pill icon="calendarClock">{i.label.replace(/^Killshot from /, '')}</Pill> : <Pill icon={/^welcome/i.test(i.label) ? 'send' : 'crosshair'} tone={/^welcome/i.test(i.label) ? 'yellow' : 'ink'}>{i.label}</Pill>}</span>} />
            )}
          </div>
        </SwipeRow>
        </div>
      );
    })
    : <p className="px-4 py-3 text-[15px] text-muted">Nobody right now</p>);
  const todo = [{ label: 'waiting', n: d.needs.length, icon: 'chat' }, { label: 'follow-ups', n: d.followUps.length, icon: 'reply' }, { label: 'calls', n: d.calls.length, icon: 'phone' }, { label: 'to update', n: outcomes.length, icon: 'help' }];

  // PC: the lists in two columns (spec 2026-12-10); the phone keeps one column in this order.
  const needsSec = (<Collapsible scroll id="needs" isOpen={pane === 'needs'} onToggle={() => setPane((x) => (x === 'needs' ? '' : 'needs'))} icon={{ name: 'chat', tone: 'red' }} title="Needs you today" count={d.needs.length} defaultOpen>
          {rows(d.needs, 'needs', (i) => (i.days ? days(i.days) : 'today'))}
        </Collapsible>);
  const followersSec = (<Collapsible scroll id="followers" isOpen={pane === 'followers'} onToggle={() => setPane((x) => (x === 'followers' ? '' : 'followers'))} icon={{ name: 'userPlus', tone: 'yellow' }} title="New followers" count={followers.length} note="Followed in the last 7 days, no Welcome DM yet. Tap someone: their chat opens and the Welcome DM is copied, ready to paste. ⋮ if it already went.">
          {prospectRows(followers, 'followers')}
        </Collapsible>);
  const engagersSec = (<Collapsible scroll id="engagers" isOpen={pane === 'engagers'} onToggle={() => setPane((x) => (x === 'engagers' ? '' : 'engagers'))} icon={{ name: 'heart', tone: 'ink' }} title="Post Engagers" count={engagers.length} note="Liked or commented on a post in the last 14 days, no Killshot yet. Newest first, with when they last engaged. Tap for why.">
          {prospectRows(engagers, 'engagers')}
        </Collapsible>);
  const followUpsSec = (<Collapsible scroll id="followUps" isOpen={pane === 'followUps'} onToggle={() => setPane((x) => (x === 'followUps' ? '' : 'followUps'))} icon={{ name: 'reply', tone: 'gray' }} title="Follow-ups" count={d.followUps.length} note="Days since your last message.">
          {rows(d.followUps, 'followUps', (i) => (i.days ? days(i.days) : 'today'))}
        </Collapsible>);
  const callsSec = (<Collapsible scroll id="calls" isOpen={pane === 'calls'} onToggle={() => setPane((x) => (x === 'calls' ? '' : 'calls'))} icon={{ name: 'phone', tone: 'green' }} title="Calls" count={d.calls.length}>
          {rows(d.calls, 'calls', (i) => (i.when === 'zoom' ? 'Zoom link owed' : `${i.when === 'today' ? 'Today' : 'Tomorrow'}${i.time ? ' ' + i.time : ''}`))}
        </Collapsible>);
  const outcomesSec = (outcomes.length > 0 && (
          <Collapsible scroll id="outcomes" isOpen={pane === 'outcomes'} onToggle={() => setPane((x) => (x === 'outcomes' ? '' : 'outcomes'))} icon={{ name: 'help', tone: 'gray' }} title="What happened?" count={outcomes.length} note="Calls that have passed with no result recorded.">
            {rows(outcomes, 'outcomes', (i) => niceDate(`${i.when || ''}${i.time ? ' ' + i.time : ''}`))}
          </Collapsible>
        ));
  return (
    // PC round 3 (Edgar 2026-12-11): the page fits the window and does not scroll; only the open list scrolls.
    <div className="pb-28 lg:pb-6 lg:h-[100dvh] lg:min-h-[680px] lg:flex lg:flex-col">
      <header>
        <BrandBar />
        <div className="px-safe pt-5 pb-4 lg:pt-9 lg:pb-6">
          <p className="eyebrow">{greeting()}</p>
          {name && <h1 className="disp title-accent text-[44px] leading-[44px] lg:text-[34px] lg:leading-[36px] font-black mt-1.5">{name.split(' ')[0]}</h1>}
        </div>
      </header>
      <div className="px-safe lg:flex-1 lg:min-h-0 lg:flex lg:flex-col">
        <div className="lg:grid lg:grid-cols-2 lg:gap-6 lg:items-start lg:shrink-0">
          <div><TodayDeck date={todayLabel()} todo={todo} m={d.metrics} /></div>
          <NumbersCard m={d.metrics} />
        </div>
        {!d.followingOk && <Banner tone="bad">The following list is missing, so nobody can be shown safely. Tell Edgar.</Banner>}
        {d.stale && d.followingOk && <Banner tone="warn">These lists may be out of date (last update {d.syncedAt ? niceDate(d.syncedAt) : 'unknown'}). The office PC may be off.</Banner>}
        {wide ? (() => {
          const w = find.trim().toLowerCase().replace(/^@/, '');
          const hit = <T extends { first?: string; handle: string }>(xs: T[]) => (w ? xs.filter((x) => `${x.first || ''} ${x.handle}`.toLowerCase().includes(w)) : xs);
          const dayTxt = (i: Item) => (i.days ? days(i.days) : 'today');
          const panes: { id: string; icon: string; tone: keyof typeof TILE; title: string; n: number; note?: string; body: () => React.ReactNode }[] = [
            { id: 'needs', icon: 'chat', tone: 'red', title: 'Needs you today', n: d.needs.length, body: () => rows(hit(d.needs), 'needs', dayTxt) },
            { id: 'followUps', icon: 'reply', tone: 'gray', title: 'Follow-ups', n: d.followUps.length, note: 'Days since your last message.', body: () => rows(hit(d.followUps), 'followUps', dayTxt) },
            { id: 'calls', icon: 'phone', tone: 'green', title: 'Calls', n: d.calls.length, body: () => rows(hit(d.calls), 'calls', (i) => (i.when === 'zoom' ? 'Zoom link owed' : `${i.when === 'today' ? 'Today' : 'Tomorrow'}${i.time ? ' ' + i.time : ''}`)) },
            { id: 'outcomes', icon: 'help', tone: 'gray', title: 'What happened?', n: outcomes.length, note: 'Calls that have passed with no result recorded.', body: () => rows(hit(outcomes), 'outcomes', (i) => niceDate(`${i.when || ''}${i.time ? ' ' + i.time : ''}`)) },
            { id: 'followers', icon: 'userPlus', tone: 'yellow', title: 'New followers', n: followers.length, note: 'Followed in the last 7 days, no Welcome DM yet. Click to open her profile in Instagram.', body: () => prospectRows(hit(followers), 'followers') },
            { id: 'engagers', icon: 'heart', tone: 'ink', title: 'Post Engagers', n: engagers.length, note: 'Liked or commented on a post in the last 14 days, no Killshot yet. Newest first, with when they last engaged.', body: () => prospectRows(hit(engagers), 'engagers') },
          ];
          const cur = panes.find((p) => p.id === pane) || panes[0];
          return (
            // The open list's name is a tab of the same colour as its card and joins it (Edgar 2026-12-11).
            <div className="flex-1 min-h-0 grid grid-cols-[250px_minmax(0,1fr)] items-start mt-1">
              <nav aria-label="Lists" className="pt-4 relative z-10">
                {panes.map((p) => (
                  <button key={p.id} type="button" aria-pressed={p.id === cur.id} onClick={() => { setPane(p.id); setFind(''); }}
                    className={`pane-tab w-full flex items-center gap-3 h-12 pl-3 pr-4 text-left cursor-pointer ${p.id === cur.id ? 'on' : ''}`}>
                    <span className={`w-8 h-8 rounded-[10px] grid place-items-center shrink-0 ${TILE[p.tone]}`}><Icon name={p.icon} className="w-[18px] h-[18px]" /></span>
                    <span className="flex-1 min-w-0 truncate text-[14.5px] font-semibold">{p.title}</span>
                    <span className={`disp min-w-7 h-6 px-2 rounded-full grid place-items-center text-[14px] font-extrabold ${p.n ? 'bg-brand text-ink' : 'bg-fill text-muted'}`}><CountUp value={p.n} /></span>
                  </button>
                ))}
              </nav>
              <section className="card overflow-hidden h-full min-h-0 flex flex-col" aria-label={cur.title}>
                <div className="px-4 pt-3.5 pb-3 shrink-0">
                  <h2 className="disp text-[18px] leading-[22px] font-extrabold uppercase tracking-[.03em]">{cur.title}</h2>
                  {cur.note && <p className="text-[13px] text-muted mt-0.5">{cur.note}</p>}
                  <label className="search-box mt-3 flex items-center gap-2 h-10 px-3 rounded-[10px] bg-fill">
                    <Icon name="search" className="w-[18px] h-[18px] text-muted" />
                    <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search name or @handle" aria-label={`Search ${cur.title}`}
                      autoComplete="off" spellCheck={false} className="flex-1 min-w-0 bg-transparent outline-none text-[15px] placeholder:text-muted" />
                  </label>
                </div>
                <div key={cur.id} className="anim-fade flex-1 min-h-0 overflow-y-auto overscroll-contain border-t border-line divide-y divide-line">
                  {cur.body()}
                </div>
              </section>
            </div>
          );
        })() : <>{needsSec}{followersSec}{engagersSec}{followUpsSec}{callsSec}{outcomesSec}</>}
        <Group className="mt-8 lg:hidden">
          <Row title="Sign out" href={undefined} onClick={signOut} chevron={false} />
        </Group>
        <p className="eyebrow text-center -mt-3 lg:hidden">Updated {d.syncedAt ? niceDate(d.syncedAt) : 'unknown'} · Dublin time</p>
      </div>
      {open && (
        <LeadCard handle={open.handle} context={open.context} onClose={() => setOpen(null)}
          onSaved={({ label, gone }) => { drop(open.handle, gone); toast(`${label} · ${firstOf(open.handle)}`); setOpen(null); }} />
      )}
      <ExcludeAlert open={!!excluding} who={excluding ? nameOf(excluding) : ''} onClose={() => setExcluding(null)} onConfirm={() => { if (excluding) void exclude(excluding); }} />
    </div>
  );
}
