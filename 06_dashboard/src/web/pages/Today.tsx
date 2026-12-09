// Coach's landing page (iOS style): large title, a summary line, then four collapsible sections — Needs you today,
// Follow-ups, Calls (same lists and order as the 07:00 brief, unbounded) and What happened? (passed calls with no
// outcome). Tapping a person floats their card over the blurred list; swiping a row left shows Exclude.
import { useEffect, useState } from 'react';
import { get, load, peek, prefetch, isStale, leadPath, type Today, type Item, type Metrics, type Prospect } from '../api.ts';
import { Avatar, Banner, Collapsible, Group, Icon, Loading, BrandBar, Pill, Row, SwipeRow, niceDate, useToast, type SwipeSide } from '../ui.tsx';
import { trend } from '../charts.ts';
import { TodayDeck } from './TodayDeck.tsx';
import { ExcludeAlert, act, nameOf, RELOAD_EVENT, type Section } from './Actions.tsx';
import { LeadCard } from './LeadCard.tsx';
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
                  <b className="disp text-[26px] leading-none font-extrabold text-right pl-2 min-[360px]:pl-3.5 self-stretch flex items-center justify-end border-t border-line">{m.yesterday.found ? m.yesterday[k] : '–'}</b>
                  <b className="disp text-[26px] leading-none font-extrabold text-right pl-2 min-[360px]:pl-3.5 self-stretch flex items-center justify-end border-t border-line">{m.week[k]}</b>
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
  const toast = useToast();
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
    const reload = () => load<Today>('/api/today').then(setD).catch(() => {});
    window.addEventListener(RELOAD_EVENT, reload);
    return () => { window.clearInterval(t); window.clearInterval(l); document.removeEventListener('visibilitychange', refresh); window.removeEventListener(RELOAD_EVENT, reload); };
  }, []);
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
  const firstOf = (h: string) => [...d.needs, ...d.followUps, ...d.calls, ...outcomes, ...followers, ...engagers].find((x) => x.handle === h)?.first || `@${h}`;
  const exclude = async (i: Item) => {
    // At once on screen; saved in the background, and a failure puts the row back (2026-12-09).
    drop(i.handle, 'all'); toast(`Excluded · ${nameOf(i)}`);
    try { await act(i.handle, { kind: 'exclude' }); } catch (e) { toast(`Not saved, so it is back on the list: ${String((e as Error).message)}`, 'bad'); window.dispatchEvent(new Event(RELOAD_EVENT)); }
  };
  // Swipe right on New followers (Edgar 2026-12-09): her Welcome DM already went, so she leaves the list for good;
  // not excluded and not counted.
  const welcomed = async (i: Item) => {
    drop(i.handle, 'all'); toast(`Welcome already sent · ${nameOf(i)}`);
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
        <SwipeRow key={k} {...sw(k)} onDelete={() => { setSwiped(''); setExcluding(i); }} label={nameOf(i)}>
          <Row onIntent={() => prefetch(leadPath(i.handle))} onClick={() => { setSwiped(''); setOpen({ handle: i.handle, context: section === 'needs' ? `waiting ${detail(i)}` : section === 'followUps' ? `${detail(i)} since your message` : section === 'outcomes' ? `call ${detail(i)}` : detail(i) }); }} label={`${nameOf(i)}, ${detail(i)}`}
            icon={<Avatar name={i.first || i.handle} seed={i.handle} />} chevron={false}
            title={i.first || `@${i.handle}`} subtitle={i.first ? `@${i.handle}` : undefined} detail={mark(section, i, detail(i))} />
        </SwipeRow>
      );
    })
    : <p className="px-4 py-3 text-[15px] text-muted">Nobody right now</p>);
  // Phase 9: name, handle and the next action only; the reason shows on the card. A Killshot that is not due yet is greyed.
  const prospectRows = (items: Prospect[], section: string) => (items.length
    ? items.map((i) => {
      const k = `${section}:${i.handle}`;
      const it = { handle: i.handle, first: i.first, text: '' } as Item;
      return (
        <SwipeRow key={k} {...sw(k)} onDelete={() => { setSwiped(''); setExcluding(it); }} onRight={section === 'followers' ? () => { setSwiped(''); void welcomed(it); } : undefined} label={nameOf(it)}>
          <div className={i.greyed ? 'opacity-60' : ''}>
            {section === 'followers' ? (
              // Edgar 2026-12-09: no card for a new follower - the row opens her profile in Instagram for the Welcome DM;
              // the Meta webhook takes her off the list once the DM is sent. "Viewed" marks the ones already looked at (a tap saves and counts nothing).
              <Row href={`https://www.instagram.com/${i.handle}/`} onClick={() => { setSwiped(''); setOpened((o) => (o.includes(i.handle) ? o : [...o, i.handle])); }}
                label={`${nameOf(it)}: open on Instagram to send the Welcome DM`} icon={<Avatar name={i.first || i.handle} seed={i.handle} />} chevron={false}
                title={i.first || `@${i.handle}`} subtitle={i.first ? `@${i.handle}` : undefined}
                detail={opened.includes(i.handle) ? <Pill icon="check" tone="gray">Viewed</Pill> : <Pill icon="send" tone="yellow">Welcome</Pill>} />
            ) : (
            <Row onIntent={() => prefetch(leadPath(i.handle))} onClick={() => { setSwiped(''); setOpen({ handle: i.handle, context: i.label }); }} label={`${nameOf(it)}, ${i.label}`}
              icon={<Avatar name={i.first || i.handle} seed={i.handle} />} chevron={false}
              title={i.first || `@${i.handle}`} subtitle={i.first ? `@${i.handle}` : undefined}
              detail={i.greyed ? <Pill icon="calendarClock">{i.label.replace(/^Killshot from /, '')}</Pill> : <Pill icon={/^welcome/i.test(i.label) ? 'send' : 'crosshair'} tone={/^welcome/i.test(i.label) ? 'yellow' : 'ink'}>{i.label}</Pill>} />
            )}
          </div>
        </SwipeRow>
      );
    })
    : <p className="px-4 py-3 text-[15px] text-muted">Nobody right now</p>);
  const todo = [{ label: 'waiting', n: d.needs.length, icon: 'chat' }, { label: 'follow-ups', n: d.followUps.length, icon: 'reply' }, { label: 'calls', n: d.calls.length, icon: 'phone' }, { label: 'to update', n: outcomes.length, icon: 'help' }];

  return (
    <div className="pb-28">
      <header>
        <BrandBar />
        <div className="px-safe pt-5 pb-4">
          <p className="eyebrow">{greeting()}</p>
          {name && <h1 className="disp title-accent text-[44px] leading-[44px] font-black mt-1.5">{name.split(' ')[0]}</h1>}
        </div>
      </header>
      <div className="px-safe">
        <TodayDeck date={todayLabel()} todo={todo} m={d.metrics} />
        <NumbersCard m={d.metrics} />
        {!d.followingOk && <Banner tone="bad">The following list is missing, so nobody can be shown safely. Tell Edgar.</Banner>}
        {d.stale && d.followingOk && <Banner tone="warn">These lists may be out of date (last update {d.syncedAt ? niceDate(d.syncedAt) : 'unknown'}). The office PC may be off.</Banner>}
        <Collapsible id="needs" icon={{ name: 'chat', tone: 'red' }} title="Needs you today" count={d.needs.length} defaultOpen>
          {rows(d.needs, 'needs', (i) => (i.days ? days(i.days) : 'today'))}
        </Collapsible>
        <Collapsible id="followers" icon={{ name: 'userPlus', tone: 'yellow' }} title="New followers" count={followers.length} note="Followed in the last 7 days, no Welcome DM yet. Tap to open her profile in Instagram; swipe right if the Welcome already went.">
          {prospectRows(followers, 'followers')}
        </Collapsible>
        <Collapsible id="engagers" icon={{ name: 'heart', tone: 'ink' }} title="Post Engagers" count={engagers.length} note="Liked or commented on a post in the last 14 days, no Killshot yet. Tap for why.">
          {prospectRows(engagers, 'engagers')}
        </Collapsible>
        <Collapsible id="followUps" icon={{ name: 'reply', tone: 'gray' }} title="Follow-ups" count={d.followUps.length} note="Days since your last message.">
          {rows(d.followUps, 'followUps', (i) => (i.days ? days(i.days) : 'today'))}
        </Collapsible>
        <Collapsible id="calls" icon={{ name: 'phone', tone: 'green' }} title="Calls" count={d.calls.length}>
          {rows(d.calls, 'calls', (i) => (i.when === 'zoom' ? 'Zoom link owed' : `${i.when === 'today' ? 'Today' : 'Tomorrow'}${i.time ? ' ' + i.time : ''}`))}
        </Collapsible>
        {outcomes.length > 0 && (
          <Collapsible id="outcomes" icon={{ name: 'help', tone: 'gray' }} title="What happened?" count={outcomes.length} note="Calls that have passed with no result recorded.">
            {rows(outcomes, 'outcomes', (i) => niceDate(`${i.when || ''}${i.time ? ' ' + i.time : ''}`))}
          </Collapsible>
        )}
        <Group className="mt-8">
          <Row title="Sign out" href={undefined} onClick={() => { window.location.href = '/auth/logout'; }} chevron={false} />
        </Group>
        <p className="eyebrow text-center -mt-3">Updated {d.syncedAt ? niceDate(d.syncedAt) : 'unknown'} · Dublin time</p>
      </div>
      {open && (
        <LeadCard handle={open.handle} context={open.context} onClose={() => setOpen(null)}
          onSaved={({ label, gone }) => { drop(open.handle, gone); toast(`${label} · ${firstOf(open.handle)}`); setOpen(null); }} />
      )}
      <ExcludeAlert open={!!excluding} who={excluding ? nameOf(excluding) : ''} onClose={() => setExcluding(null)} onConfirm={() => { if (excluding) void exclude(excluding); }} />
    </div>
  );
}
