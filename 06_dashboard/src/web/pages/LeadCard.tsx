// The lead card (Edgar 2026-12-02): tapping a person slides this card up over the blurred list, iOS-sheet style, in
// two stops. Half way (peek): name, context, Open in Instagram, Done / No… or What happened?, Stage, next action, due,
// call. Swipe up (or tap the grab handle) for the whole card: the last messages, notes with Add a note, Exclude
// forever; it scrolls. Swipe down steps back to half way, then closes. ✕, a tap outside and Escape also close.
// Drags use pointer events (touch and mouse); a drag starts after 8 px so taps on buttons still work.
import { igLink } from '../iglink';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { load as loadCached, peek, isStale, leadPath, type Lead, type PostCard, type Template } from '../api.ts';
import { Carousel, Thumb, titleOf } from './Content.tsx';
import { copyText } from './Templates.tsx';
import { Avatar, picSrc, Group, Icon, Pill, Row, Sheet, SheetButton, niceDate, trapTab, useToast, useWide, MiniLoader } from '../ui.tsx';
import { JOURNEY, dueState, journey, stageLabel } from '../stage.ts';
import { ExcludeAlert, NoSheet, OutcomeSheet, act, useAct } from './Actions.tsx';
import { typedNotes, noteLabel } from '../notes.ts';

type Saved = { label: string; gone: 'list' | 'outcome' | 'all' };

// A Post Engager's post and its Killshot (Edgar 2026-12-09), read live from the Content tab's own lists, so an edit
// there shows here at once. NAME in the messages becomes her first name. Only her latest post; count = posts engaged.
// One outbound message, ready to edit (Edgar 2026-12-10). The send icon copies it and opens her chat in Instagram,
// where it is pasted and sent: Meta's API cannot start a chat and a bot send risks the account, so a person sends it.
// Edits stay on this card; the template itself changes only on the Content tab.
export const chatUrl = (handle: string) => `https://ig.me/m/${encodeURIComponent(handle)}`;
function SendBox({ text, handle, n, of }: { text: string; handle: string; n: number; of: number }) {
  const [v, setV] = useState(text);
  const toast = useToast();
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setV(text), [text]); // a template edited on Content shows here
  // The box grows and shrinks with the text, so the whole message always shows (Edgar 2026-12-10).
  useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    const fit = () => { el.style.height = 'auto'; el.style.height = `${el.scrollHeight + 2}px`; };
    fit();
    const ro = new ResizeObserver(fit); ro.observe(el); // a narrower screen or a font load rewraps it
    return () => ro.disconnect();
  }, [v]);
  return (
    <div className="px-4 py-3">
      {of > 1 && <label htmlFor={`msg-${n}`} className="block text-[13px] text-muted mb-1">Message {n} of {of}</label>}
      <div className="flex items-end gap-2">
        <textarea ref={box} id={`msg-${n}`} aria-label={of > 1 ? undefined : 'Message'} value={v} onChange={(e) => setV(e.target.value)} rows={1}
          className="note-box flex-1 min-w-0 resize-none overflow-hidden bg-brand-soft rounded-[18px] rounded-bl-[6px] px-3.5 py-2 text-[16px] leading-[21px] border border-transparent focus:border-ink" />
        <a href={chatUrl(handle)} target="_blank" rel="noopener noreferrer" aria-label={`Copy message ${n} and open the chat`}
          onClick={() => { void copyText(v).then((ok) => toast(ok ? 'Copied: paste it in the chat' : 'Could not copy: press and hold the text instead', ok ? 'ok' : 'bad')); }}
          className="shrink-0 w-11 h-11 rounded-full bg-brand text-ink grid place-items-center pressable">
          <Icon name="send" className="w-5 h-5" />
        </a>
      </div>
    </div>
  );
}
const fill = (m: string, first: string) => (first ? m.replace(/\bNAME\b/g, first) : m);
function Messages({ t, handle, first }: { t: Template; handle: string; first: string }) {
  return <div className="divide-y divide-line">{t.messages.map((m, i) => <SendBox key={i} text={fill(m, first)} handle={handle} n={i + 1} of={t.messages.length} />)}</div>;
}

// A New follower's Welcome DM, ready to send.
function WelcomeSend({ handle, first }: { handle: string; first: string }) {
  const [tpl, setTpl] = useState(() => peek<{ templates: Template[] }>('/api/templates')?.templates);
  useEffect(() => { loadCached<{ templates: Template[] }>('/api/templates').then((x) => setTpl(x.templates)).catch(() => {}); }, []);
  if (!tpl) return <MiniLoader className="py-6" />;
  const w = tpl.find((t) => t.kind === 'welcome' && t.messages.length);
  return <Group header="Welcome DM">{w ? <Messages t={w} handle={handle} first={first} /> : <p className="px-4 py-3 text-[15px] text-muted">No Welcome DM template yet.</p>}</Group>;
}

function EngagedPost({ shortcode, handle, first, count }: { shortcode: string; handle: string; first: string; count: number }) {
  const [posts, setPosts] = useState(() => peek<{ posts: PostCard[] }>('/api/posts')?.posts);
  const [tpl, setTpl] = useState(() => peek<{ templates: Template[] }>('/api/templates')?.templates);
  useEffect(() => {
    loadCached<{ posts: PostCard[] }>('/api/posts').then((x) => setPosts(x.posts)).catch(() => {});
    loadCached<{ templates: Template[] }>('/api/templates').then((x) => setTpl(x.templates)).catch(() => {});
  }, []);
  const p = posts?.find((x) => x.shortcode === shortcode);
  const ks = p ? (tpl || []).filter((t) => t.kind === 'killshot' && t.post_id === p.post_id) : []; // several per post (Edgar 2026-12-10)
  if (!posts || !tpl) return <MiniLoader className="py-6" />;
  const killshot = (
    <div className="bg-white pb-12">
      {ks.length ? ks.map((k) => (
        <div key={k.template_id}>
          <p className="px-4 pt-3.5 pb-1 text-[14px] font-semibold truncate">{`Killshot · ${k.template_id}`}</p>
          {k.messages.length ? <Messages t={k} handle={handle} first={first} /> : <p className="px-4 py-3 text-[15px] text-muted">No messages in this Killshot yet.</p>}
        </div>
      )) : (
        <>
          <p className="px-4 pt-3.5 pb-1 text-[14px] font-semibold">Killshot</p>
          <p className="px-4 py-3 text-[15px] text-muted">No Killshot for this post yet: choose one on the Content tab.</p>
        </>
      )}
      {count > 0 && <p className="px-4 pt-2 text-[15px] font-semibold">Post Engagements: {count}</p>}
    </div>
  );
  // Swipe the picture left for the Killshot (Edgar 2026-12-10). No picture (post not in the list): the Killshot alone.
  return p ? (
    <Group header="The post she engaged with">
      <Carousel start={0} labels={['Post', 'Killshot']} slides={[<Thumb p={p} />, killshot]} />
      <p className="px-4 py-2.5 text-[14px] truncate">{titleOf(p)}</p>
    </Group>
  ) : <Group>{killshot}</Group>;
}

// Where she is on the way from first message to client: six segments, filled up to her step (UI 2026-12-05).
function Journey({ stage }: { stage: string }) {
  const { step, tag } = journey(stage);
  if (step === null && !tag) return null;
  const at = step === null ? '' : JOURNEY[step];
  return (
    <div className="mt-4" role="img" aria-label={`Journey: ${at || 'off the path'}${tag ? `, ${tag.toLowerCase()}` : ''}`}>
      <div className="grid grid-cols-6 gap-1" aria-hidden="true">
        {JOURNEY.map((j, i) => (
          <span key={j} className="min-w-0">
            <span className={`block h-1.5 rounded-full ${step !== null && i <= step ? (tag ? 'bg-brand-gray' : 'bg-ink') : 'bg-[#e9dfc6]'}`} />
            {/* Under 360 px only her step is named (six names do not fit). */}
            <span className={`mt-1.5 text-center text-[11px] leading-[13px] whitespace-nowrap ${i === step ? 'flex justify-center text-ink font-semibold' : 'hidden min-[360px]:block text-muted truncate'}`}>{j}</span>
          </span>
        ))}
      </div>
      {tag && <p className="mt-2 text-[13px] text-muted">{tag === 'Stalled' ? 'Stalled: the chat went quiet.' : tag === 'Nurture' ? 'Nurture: not now, keep in touch.' : 'Lost: not going ahead.'}</p>}
    </div>
  );
}
const dublinToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Dublin' });
const rowIcon = (name: string) => <span className="w-8 h-8 rounded-[9px] bg-page grid place-items-center text-ink"><Icon name={name} className="w-[18px] h-[18px]" /></span>;

export function LeadCard({ handle, context, onClose, onSaved }: { handle: string; context?: string; onClose: () => void; onSaved: (s: Saved) => void }) {
  const [l, setL] = useState<Lead | null>(() => peek<Lead>(leadPath(handle)) ?? null); // the last answer (or a touch-down load), at once
  const [err, setErr] = useState('');
  const [sheet, setSheet] = useState<'' | 'no' | 'outcome' | 'stage' | 'exclude'>('');
  const [note, setNote] = useState('');
  const [allNotes, setAllNotes] = useState(false);
  const [noteBusy, setNoteBusy] = useState(false);
  const [full, setFull] = useState(false);
  const [shown, setShown] = useState(false); // false = below the screen (entering or leaving)
  const [drag, setDrag] = useState<number | null>(null);
  const [cardH, setCardH] = useState(0);
  const [topH, setTopH] = useState(0);
  const [sumH, setSumH] = useState(0);
  const card = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);     // grab handle + name: always pinned, the drag handle when full
  const summary = useRef<HTMLDivElement>(null); // what shows half way: first part of the scrolling area
  const scroller = useRef<HTMLDivElement>(null);
  const ptr = useRef<{ id: number; y: number; dragging: boolean } | null>(null);
  const swallowClick = useRef(false);
  const closing = useRef(false);
  const toast = useToast();
  const load = () => loadCached<Lead>(leadPath(handle)).then(setL).catch((e) => { if (isStale(e)) return; setL(null); setErr(e.status === 404 ? 'This person is no longer on your lists.' : String(e.message)); });
  useEffect(() => { void load(); }, [handle]);

  // Slide in on the next frame; slide out, then tell the parent.
  useEffect(() => { const r = requestAnimationFrame(() => setShown(true)); return () => cancelAnimationFrame(r); }, []);
  const dismiss = () => {
    if (closing.current) return;
    closing.current = true;
    setShown(false);
    window.setTimeout(onClose, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 200);
  };
  // Measure the card, the pinned top and the summary (half way = top + summary); the summary grows when the lead loads.
  useEffect(() => {
    const measure = () => { setCardH(card.current?.offsetHeight || 0); setTopH(top.current?.offsetHeight || 0); setSumH(summary.current?.offsetHeight || 0); };
    const ro = new ResizeObserver(measure);
    for (const el of [card.current, top.current, summary.current]) if (el) ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);
  useEffect(() => { if (!full && scroller.current) scroller.current.scrollTop = 0; }, [full]);
  // A Post Engager's card opens whole: the post and the Killshot to copy are the point of it.
  const engaged = !!l?.prospect?.shortcode;
  useEffect(() => { if (engaged) setFull(true); }, [engaged]);
  // PC (spec 2026-12-10 §5): a panel on the right with the whole card, no drag; the list stays in view.
  const wide = useWide();
  useEffect(() => { if (wide) setFull(true); }, [wide]);
  useEffect(() => {
    // With an action sheet open, the sheet owns Escape and Tab.
    const onKey = (e: KeyboardEvent) => { if (sheet) return; if (e.key === 'Escape') dismiss(); else trapTab(e, card.current); };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = overflow; };
  }, [sheet]);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null; // focus goes back to the row that opened the card
    const t = window.setTimeout(() => card.current?.focus({ preventScroll: true }), 30);
    return () => { window.clearTimeout(t); prev?.focus?.({ preventScroll: true }); };
  }, []);

  // A saved tap that takes the person off a list closes the card; the parent drops the row and shows the toast.
  const done = (gone: Saved['gone']) => (label: string) => onSaved({ label, gone });
  const list = useAct(handle, done('list'));
  const outcome = useAct(handle, done('outcome'));
  const excl = useAct(handle, done('all'));
  const busy = list.busy || outcome.busy || excl.busy || noteBusy;
  const quiet = async (body: Record<string, unknown>, msg: string) => {
    setNoteBusy(true);
    try { await act(handle, body); toast(msg); setNote(''); await load(); } catch (e) { toast(String((e as Error).message), 'bad'); }
    setNoteBusy(false);
  };

  const name = l ? (l.display_name || l.first || `@${l.handle}`) : `@${handle}`;
  const who = l ? (l.first || `@${l.handle}`) : `@${handle}`;
  const listed = !!l && l.sections.some((s) => s === 'needs' || s === 'followUps');
  const toUpdate = !!l && l.sections.includes('outcomes');
  const notes = l ? typedNotes(l.notes) : []; // typed notes only (who and when); sweep and button logs stay in the Sheet

  // Where the card sits: 0 = whole card shows; peekY = only the top and the summary show.
  const peekY = Math.max(0, cardH - topH - sumH);
  const restY = full ? 0 : peekY;
  const y = drag === null ? restY : Math.min(cardH, Math.max(0, restY + drag));
  const moving = drag !== null;

  // Half way, a drag anywhere on the card moves it; full, only the top part does (the rest scrolls).
  const onPointerDown = (e: React.PointerEvent) => {
    if (wide || (e.pointerType === 'mouse' && e.button !== 0) || sheet || closing.current) return;
    if (full && !top.current?.contains(e.target as Node)) return;
    ptr.current = { id: e.pointerId, y: e.clientY, dragging: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const p = ptr.current;
    if (!p || p.id !== e.pointerId) return;
    const dy = e.clientY - p.y;
    if (!p.dragging) {
      if (Math.abs(dy) < 8) return;
      p.dragging = true;
      try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    }
    setDrag(dy);
  };
  const onPointerEnd = (e: React.PointerEvent) => {
    const p = ptr.current;
    if (!p || p.id !== e.pointerId) return;
    ptr.current = null;
    if (!p.dragging) return;
    swallowClick.current = true; // the click that follows a drag is not a tap
    window.setTimeout(() => { swallowClick.current = false; }, 0);
    const dy = e.type === 'pointercancel' ? 0 : e.clientY - p.y;
    setDrag(null);
    if (!full) { if (dy < -60) setFull(true); else if (dy > 90) dismiss(); }
    else if (dy > 90) setFull(false);
  };
  const onClickCapture = (e: React.MouseEvent) => { if (swallowClick.current) { e.stopPropagation(); e.preventDefault(); swallowClick.current = false; } };

  // Drawn straight into <body>: a sliding page (a transformed ancestor) can never pin the card off-screen.
  return createPortal(
    <div className="fixed inset-0 z-40">
      <div className="absolute inset-0 bg-black/25 backdrop-blur-md lg:bg-black/10 lg:backdrop-blur-none sheet-motion" style={{ opacity: shown ? 1 : 0 }} onClick={dismiss} aria-hidden="true" />
      <div ref={card} role="dialog" aria-modal="true" aria-label={name} tabIndex={-1}
        className={`outline-none absolute inset-x-0 bottom-0 mx-auto max-w-lg h-[92dvh] lg:inset-x-auto lg:right-0 lg:top-0 lg:w-[480px] lg:max-w-none lg:h-full lg:rounded-t-none lg:rounded-l-[20px] flex flex-col bg-page rounded-t-[16px] shadow-2xl ${moving ? 'select-none' : 'sheet-motion'} ${full ? '' : 'select-none'}`}
        style={{ transform: wide ? (shown ? 'none' : 'translateX(100%)') : shown && cardH ? `translateY(${y}px)` : 'translateY(100%)', touchAction: full ? 'auto' : 'none' }}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerEnd} onPointerCancel={onPointerEnd} onClickCapture={onClickCapture}>
        <div ref={top} className="shrink-0 px-4 select-none" style={{ touchAction: 'none' }}>
          <button type="button" onClick={() => setFull(!full)} aria-expanded={full} aria-label={full ? 'Show less' : 'Show the whole card'}
            className="flex lg:invisible mx-auto w-24 h-6 mt-1 items-center justify-center rounded-full cursor-grab outline-none focus-visible:ring-2 focus-visible:ring-ink">
            <span className="block mx-auto w-10 h-1.5 rounded-full bg-brand-gray" aria-hidden="true" />
          </button>
          {/* A plain X in the card's top-right corner, on the card's own colour (Edgar 2026-12-05). */}
          <button type="button" onClick={dismiss} aria-label="Close" className="absolute top-1.5 right-1.5 w-11 h-11 rounded-full flex items-center justify-center text-ink pressable cursor-pointer">
            <Icon name="x" className="w-6 h-6" />
          </button>
          <div className="flex items-center gap-3 mt-2 pr-8">
            <Avatar name={name} size={56} src={l?.prospect?.pic ? picSrc(handle) : undefined} />
            <div className="min-w-0 flex-1">
              {/* The label sits to the right of the name (Edgar 2026-12-10). */}
              <div className="flex items-center gap-2">
                <h2 className="text-[20px] font-bold leading-6 truncate min-w-0">{name}</h2>
                {(l?.stage || context) && <span className="shrink-0 flex"><Pill tone={l && journey(l.stage).tag ? 'gray' : 'yellow'}>{l?.stage ? stageLabel(l.stage) : context}</Pill></span>}
              </div>
              <p className="text-[15px] text-muted truncate">@{handle}</p>
            </div>
          </div>
        </div>

        <div ref={scroller} className={`flex-1 min-h-0 px-4 pb-safe overscroll-contain ${full ? 'overflow-y-auto' : 'overflow-hidden'}`}>
          <div ref={summary} className="flow-root">
          {err && <p className="text-[15px] text-danger py-4">{err}</p>}
          {!l && !err && <MiniLoader className="py-8" />}
          {l && (
            <>
              {!l.prospect && <Journey stage={l.stage} />}
              <a {...igLink(l.igUrl, undefined, l.handle)} rel="noopener noreferrer" draggable={false} className="mt-4 w-full min-h-12 rounded-[12px] bg-brand text-ink text-[17px] font-semibold flex items-center justify-center gap-2 pressable">
                <Icon name="external" className="w-5 h-5" />Open in Instagram
              </a>
              {!l.linkVerified && !l.prospect && <p className="text-[13px] text-muted mt-1.5 text-center">Opens the profile: the chat link is not verified yet.</p>}
              {l.prospect && (
                <Group className="mt-4 mb-2!">
                  <Row title="Next" detail={l.prospect.label} chevron={false} />
                  <div className="px-4 py-3"><p className="text-[13px] leading-4 text-muted">Why she is here</p><p className="mt-1 text-[15px] leading-5 break-words">{l.prospect.reason}</p></div>
                </Group>
              )}

              {(listed || toUpdate) && (
                <div className="grid grid-cols-2 gap-2 mt-3">
                  {listed && <>
                    <button type="button" disabled={busy} onClick={() => list.run({ kind: 'done' }, 'Done')} className="min-h-12 rounded-[12px] bg-white text-ink text-[17px] font-semibold flex items-center justify-center gap-2 pressable cursor-pointer disabled:opacity-40"><Icon name="circleCheck" className="w-5 h-5 text-ok" />Done</button>
                    <button type="button" disabled={busy} onClick={() => setSheet('no')} className="min-h-12 rounded-[12px] bg-white text-ink text-[17px] font-semibold flex items-center justify-center gap-2 pressable cursor-pointer disabled:opacity-40"><Icon name="circleX" className="w-5 h-5 text-muted" />No…</button>
                  </>}
                  {toUpdate && <button type="button" disabled={busy} onClick={() => setSheet('outcome')} className="col-span-2 min-h-12 rounded-[12px] bg-white text-ink text-[17px] font-semibold pressable cursor-pointer disabled:opacity-40">What happened on the call?</button>}
                </div>
              )}

              {!l.prospect && <Group className={`mt-4 ${full ? '' : 'mb-2!'}`}>
                <Row icon={rowIcon('trendUp')} title="Stage" detail={l.stage ? stageLabel(l.stage) : 'Not set'} onClick={() => setSheet('stage')} disabled={busy} label={`Stage: ${l.stage ? stageLabel(l.stage) : 'not set'}. Change`} />
                {l.next_action && <Row icon={rowIcon('crosshair')} title="Next action" subtitle={l.next_action} chevron={false} />}
                {l.next_action_due && (() => {
                  const due = dueState(l.next_action_due, dublinToday());
                  return <Row icon={rowIcon('calendarClock')} title="Due" chevron={false}
                    detail={due ? <Pill tone={due === 'overdue' ? 'red' : 'yellow'}>{due === 'overdue' ? `Overdue · ${niceDate(l.next_action_due)}` : 'Today'}</Pill> : niceDate(l.next_action_due)} />;
                })()}
                {l.call_datetime && <Row icon={rowIcon('phone')} title="Call" detail={niceDate(l.call_datetime)} chevron={false} />}
              </Group>}
            </>
          )}
          {l && !full && (
            <button type="button" onClick={() => setFull(true)} className="block w-full pb-safe cursor-pointer" aria-label="Show the whole card">
              <span className="flex items-center justify-center gap-1 py-2.5 text-[13px] text-muted">
                <Icon name="chevron-down" className="w-4 h-4 rotate-180" />Swipe up for messages and notes
              </span>
            </button>
          )}
          </div>
          {l && (
            <>
              {l.prospect?.shortcode && <EngagedPost shortcode={l.prospect.shortcode} handle={l.handle} first={l.first} count={l.prospect.posts || 0} />}
              {l.prospect && l.sections.includes('followers') && <WelcomeSend handle={l.handle} first={l.first} />}
              {l.excerpt.length > 0 && (
                <Group header="Last messages">
                  <div className="px-3 py-3 flex flex-col gap-2">
                    {[...l.excerpt].reverse().map((m, i) => {
                      const ours = m.from === 'us';
                      return (
                        <div key={i} className={`flex flex-col ${ours ? 'items-end' : 'items-start'}`}>
                          <div className={`max-w-[82%] px-3.5 py-2 rounded-[18px] text-[16px] leading-[21px] whitespace-pre-wrap break-words ${ours ? 'bg-brand rounded-br-[6px]' : 'bg-fill rounded-bl-[6px]'}`}>{m.text}</div>
                          <span className="text-[11px] text-muted mt-0.5 px-1">{ours ? 'You' : who} · {niceDate(m.at)}</span>
                        </div>
                      );
                    })}
                  </div>
                </Group>
              )}

              {!l.prospect && <Group header="Notes">
                {(allNotes ? notes : notes.slice(0, 2)).map((n, i) => (
                  <div key={i} className="px-4 py-3">
                    <p className="text-[13px] leading-4 text-muted">{noteLabel(n)}</p>
                    <p className="mt-1 text-[15px] leading-5 whitespace-pre-wrap break-words">{n.text}</p>
                  </div>
                ))}
                {notes.length > 2 && <Row title={allNotes ? 'Show fewer' : `Show all ${notes.length} notes`} onClick={() => setAllNotes(!allNotes)} chevron={false} tone="accent" />}
                <div className="p-3 flex flex-col gap-2">
                  <label htmlFor="card-note" className="sr-only">Add a note</label>
                  <textarea id="card-note" maxLength={500} rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note"
                    className="note-box w-full resize-none rounded-[10px] bg-transparent border border-line px-3 py-2 text-[17px] placeholder:text-muted focus:border-ink" />
                  {note.trim() && <button type="button" disabled={busy} onClick={() => quiet({ kind: 'note', text: note }, 'Note added')} className="min-h-11 rounded-[10px] bg-brand text-ink font-semibold pressable cursor-pointer disabled:opacity-40">Save note</button>}
                </div>
              </Group>}

              <Group footer="Gone from every list and the morning brief; never contacted again. Her history stays in the Sheet.">
                <Row title="Exclude forever" tone="danger" onClick={() => setSheet('exclude')} chevron={false} disabled={busy} />
              </Group>
            </>
          )}
        </div>
      </div>

      {l && (
        <>
          <NoSheet open={sheet === 'no'} who={who} busy={busy} onClose={() => setSheet('')} run={list.run} />
          <OutcomeSheet open={sheet === 'outcome'} who={who} busy={busy} onClose={() => setSheet('')} run={outcome.run} />
          <ExcludeAlert open={sheet === 'exclude'} who={who} onClose={() => setSheet('')} onConfirm={() => excl.run({ kind: 'exclude' }, 'Excluded')} />
          <Sheet open={sheet === 'stage'} onClose={() => setSheet('')} title="Stage" message={`Now: ${l.stage ? stageLabel(l.stage) : 'not set'}`}>
            <div className="max-h-[55vh] overflow-y-auto divide-y divide-line">
              {l.stages.map((s) => (
                <SheetButton key={s} disabled={busy} onClick={() => { setSheet(''); if (s !== l.stage) void quiet({ kind: 'stage', stage: s, stage_seen: l.stage }, `Stage: ${s}`); }}>
                  <span className="flex-1 text-left">{stageLabel(s)}</span>{s === l.stage && <Icon name="check" className="w-5 h-5" label="current" />}
                </SheetButton>
              ))}
            </div>
          </Sheet>
        </>
      )}
    </div>,
    document.body,
  );
}
