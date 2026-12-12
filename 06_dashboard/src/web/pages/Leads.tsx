// Leads (6b step 2; Coach and Edgar): everyone on the tracker who passes the exclusion rule, with search (name or
// @handle), Stage and Source filters and a sort. Tapping a person opens the same two-stop card as on Today; there,
// Stage, Add a note and Exclude forever work for anyone, Done / No… only for people on a Today list.
import { useEffect, useMemo, useState } from 'react';
import { load as loadCached, peek, post, prefetch, isStale, leadPath, leadsFromWire, type Leads, type LeadsWire, type LeadItem } from '../api.ts';
import { Avatar, Banner, Group, Icon, LargeTitle, Loading, Pill, Row, Sheet, SheetButton, niceDate, useToast, useWide } from '../ui.tsx';
import { LeadCard } from './LeadCard.tsx';
import { stageLabel } from '../stage.ts';

const PAGE = 60;
type Sort = 'recent' | 'newest' | 'name' | 'priority';
const SORTS: [Sort, string, string][] = [['recent', 'Recent', 'Last message, newest first'], ['newest', 'Newest', 'Newest lead first'], ['name', 'Name', 'Name, A to Z'], ['priority', 'Priority', 'Priority score, highest first']];
const SOURCE_LABEL: Record<string, string> = {
  story_like: 'Story like', poll_vote: 'Poll vote', comment: 'Comment', post_like: 'Post like', dm_in: 'DM to her',
  story_reply: 'Story reply', follow: 'Follow', referral: 'Referral', manual: 'Added by hand',
};
export { stageLabel };
const sourceLabel = (s: string) => SOURCE_LABEL[s] || s || 'Unknown';

const dublinToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Dublin' });
// A Dublin 'yyyy-mm-dd …' stamp -> 'today', 'yesterday', '5 days', '3 wks', else the date.
function ago(stamp: string): string {
  const d = stamp.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return '';
  const days = Math.round((Date.parse(`${dublinToday()}T00:00:00Z`) - Date.parse(`${d}T00:00:00Z`)) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days`;
  if (days < 60) return `${Math.floor(days / 7)} wks`;
  return niceDate(d);
}
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

function Chip({ label, value, on, onClick }: { label: string; value: string; on: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-label={`${label}: ${value}. Change`}
      className={`shrink-0 h-9 px-3.5 rounded-full text-[15px] flex items-center gap-1 pressable cursor-pointer ${on ? 'bg-brand text-ink font-semibold' : 'bg-white text-ink'}`}>
      <span className="text-muted font-normal">{label}</span> {value}
      <Icon name="chevron-down" className="w-4 h-4 text-muted" />
    </button>
  );
}

// The PC table's columns and the sort each header sets (null: not sortable).
// PC round 2 (Edgar 2026-12-10): 25 a page, Gmail style, and a tick box per row for changes to several at once.
const PER: number[] = [25, 50, 100];
const PER_KEY = 'crm.leads.per';
const OUTCOMES: [string, string][] = [['signed', 'Signed'], ['not-now', 'Not now'], ['no-budget', 'No budget'], ['wrong-fit', 'Wrong fit'], ['ghosted', 'Ghosted'], ['declined', 'Declined'], ['time-waster', 'Time waster']];
const Tick = ({ on, mixed, label, onChange }: { on: boolean; mixed?: boolean; label: string; onChange: () => void }) => (
  <input type="checkbox" checked={on} ref={(e) => { if (e) e.indeterminate = !!mixed; }} onChange={onChange} onClick={(e) => e.stopPropagation()} aria-label={label}
    className="w-[18px] h-[18px] accent-[#1a1712] cursor-pointer align-middle" />
);
const COLS: [string, Sort | null][] = [['Name', 'name'], ['Stage', null], ['Source', null], ['Priority', 'priority'], ['Last contact', 'recent'], ['Added', 'newest']];

export function LeadsPage() {
  const [d, setD] = useState<Leads | null>(() => { const w = peek<LeadsWire>('/api/leads'); return w ? leadsFromWire(w) : null; });
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [stage, setStage] = useState('');
  const [source, setSource] = useState('');
  const [sort, setSort] = useState<Sort>('recent');
  const [picker, setPicker] = useState<'' | 'stage' | 'source' | 'sort'>('');
  const [shown, setShown] = useState(PAGE);
  const [open, setOpen] = useState<LeadItem | null>(null);
  const [pg, setPg] = useState(0);
  const [per, setPer] = useState(() => { try { const n = Number(localStorage.getItem(PER_KEY)); return PER.includes(n) ? n : 25; } catch { return 25; } });
  const [sel, setSel] = useState<Set<string>>(() => new Set());
  const [bulkPick, setBulkPick] = useState<'' | 'stage' | 'outcome' | 'note' | 'exclude'>('');
  const [noteText, setNoteText] = useState('');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const wide = useWide();
  const load = () => loadCached<LeadsWire>('/api/leads').then((x) => { setD(leadsFromWire(x)); setErr(''); }).catch((e) => { if (!isStale(e)) setErr(String(e.message)); });
  useEffect(() => { void load(); }, []);
  useEffect(() => { setShown(PAGE); setPg(0); }, [q, stage, source, sort]);
  useEffect(() => { setSel(new Set()); }, [pg, per, q, stage, source, sort]);

  const list = useMemo(() => {
    if (!d) return [];
    const words = fold(q.trim().replace(/^@/, '')).split(/\s+/).filter(Boolean);
    const out = d.leads.filter((l) => (!stage || l.stage === stage) && (!source || l.source === source)
      && words.every((w) => fold(`${l.name} ${l.handle}`).includes(w)));
    const by: Record<Sort, (a: LeadItem, b: LeadItem) => number> = {
      recent: (a, b) => (b.lastAt || '').localeCompare(a.lastAt || ''),
      newest: (a, b) => (b.firstSeen || '').localeCompare(a.firstSeen || ''),
      name: (a, b) => (a.name || a.handle).localeCompare(b.name || b.handle, 'en', { sensitivity: 'base' }),
      priority: (a, b) => (b.priority ?? -1e9) - (a.priority ?? -1e9),
    };
    return out.sort((a, b) => by[sort](a, b) || a.handle.localeCompare(b.handle));
  }, [d, q, stage, source, sort]);

  if (err && !d) return <div className="px-safe pt-safe pt-6"><Banner tone="bad">{err}</Banner></div>;
  if (!d) return <Loading />;
  const count = (k: 'stage' | 'source', v: string) => d.leads.filter((l) => l[k] === v).length;
  const detail = (l: LeadItem) => (sort === 'newest' ? (l.firstSeen ? `added ${ago(l.firstSeen)}` : '') : sort === 'priority' && l.priority !== null ? `${l.priority}` : ago(l.lastAt));
  const filtered = !!(q.trim() || stage || source);
  const pages = Math.max(1, Math.ceil(list.length / per));
  const page = list.slice(pg * per, pg * per + per);
  // Gmail-style page control, above and below the table (Edgar 2026-12-11): ‹ › 1–25 of 312, then Show 25 / 50 / 100.
  const pager = (where: string) => list.length > 0 && (
    <div className="flex items-center gap-1 text-[13px] text-muted py-2" aria-label={`Pages (${where})`} role="group">
      <button type="button" disabled={pg === 0} onClick={() => setPg((n) => n - 1)} aria-label="Newer page" className="w-8 h-8 rounded-full grid place-items-center hover:bg-fill disabled:opacity-30 cursor-pointer disabled:cursor-default"><Icon name="chevron-left" className="w-4 h-4" /></button>
      <button type="button" disabled={pg >= pages - 1} onClick={() => setPg((n) => n + 1)} aria-label="Older page" className="w-8 h-8 rounded-full grid place-items-center hover:bg-fill disabled:opacity-30 cursor-pointer disabled:cursor-default"><Icon name="chevron-right" className="w-4 h-4" /></button>
      <span className="ml-1 tabular-nums"><b className="text-ink font-semibold">{(pg * per + 1).toLocaleString('en-GB')}–{Math.min(list.length, (pg + 1) * per).toLocaleString('en-GB')}</b> of {list.length.toLocaleString('en-GB')}</span>
      <span className="ml-5 mr-1">Show</span>
      {PER.map((n) => (
        <button key={n} type="button" aria-pressed={per === n} onClick={() => { setPer(n); setPg(0); try { localStorage.setItem(PER_KEY, String(n)); } catch { /* private mode */ } }}
          className={`h-7 px-2.5 rounded-full tabular-nums cursor-pointer ${per === n ? 'bg-ink text-brand font-bold' : 'hover:bg-fill'}`}>{n}</button>
      ))}
      {filtered && <button type="button" className="ml-auto underline cursor-pointer" onClick={() => { setQ(''); setStage(''); setSource(''); }}>Clear filters</button>}
    </div>
  );

  const allOn = page.length > 0 && page.every((l) => sel.has(l.handle));
  const flip = (h: string) => setSel((cur) => { const n = new Set(cur); if (n.has(h)) n.delete(h); else n.add(h); return n; });
  // One save for the whole group (Worker /api/leads/bulk); a lead changed meanwhile is skipped and named.
  const bulk = async (kind: string, extra: { value?: string; text?: string }) => {
    const leads = page.filter((l) => sel.has(l.handle)).map((l) => ({ handle: l.handle, stage_seen: l.stage }));
    setBusy(true);
    try {
      const r = await post<{ saved: string[]; skipped: { handle: string; why: string }[] }>('/api/leads/bulk', { kind, leads, ...extra });
      const nameOf = (h: string) => d.leads.find((l) => l.handle === h)?.name || `@${h}`;
      toast(`Saved ${r.saved.length}${r.skipped.length ? ` · not saved: ${r.skipped.map((x) => nameOf(x.handle)).join(', ')} (${r.skipped[0].why})` : ''}`, r.skipped.length ? 'bad' : undefined);
      if (kind === 'exclude') setD((cur) => (cur ? { ...cur, leads: cur.leads.filter((x) => !r.saved.includes(x.handle)) } : cur));
      setSel(new Set()); setBulkPick(''); setNoteText('');
    } catch (e) { toast(`Not saved: ${String((e as Error).message)}`, 'bad'); }
    setBusy(false);
    void load();
  };

  return (
    <div className="pb-28">
      <LargeTitle title="Leads" sub={`${d.leads.length.toLocaleString('en-GB')} people`} />
      <div className="glass sticky z-20 px-safe pt-1 pb-2" style={{ top: 'env(safe-area-inset-top)' }}>
        <label className="search-box flex items-center gap-2 h-10 px-3 rounded-[10px] bg-fill">
          <Icon name="search" className="w-[18px] h-[18px] text-muted" />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or @handle" aria-label="Search leads"
            autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="search"
            className="flex-1 min-w-0 bg-transparent outline-none text-[17px] placeholder:text-muted" />
        </label>
        <div className="flex gap-2 overflow-x-auto pt-2 -mx-1 px-1 [scrollbar-width:none]">
          <Chip label="Stage" value={stage ? stageLabel(stage) : 'All'} on={!!stage} onClick={() => setPicker('stage')} />
          <Chip label="Source" value={source ? sourceLabel(source) : 'All'} on={!!source} onClick={() => setPicker('source')} />
          <Chip label="Sort" value={SORTS.find(([k]) => k === sort)![1]} on={false} onClick={() => setPicker('sort')} />
        </div>
      </div>
      <div className="px-safe pt-2">
        {!d.followingOk && <Banner tone="bad">The following list is missing, so nobody can be shown safely. Tell Edgar.</Banner>}
        <p className="px-4 pb-1.5 min-h-5 text-[13px] text-muted lg:hidden" aria-live="polite">
          {filtered && <>{list.length.toLocaleString('en-GB')} of {d.leads.length.toLocaleString('en-GB')}
            <button type="button" className="ml-2 underline cursor-pointer" onClick={() => { setQ(''); setStage(''); setSource(''); }}>Clear</button></>}
        </p>
        {wide ? (
          // PC (spec 2026-12-10 §6): a table; Name, Priority, Last contact and Added sort like the Sort chip.
          <>
          {pager('top')}
          <div className="card overflow-hidden">
            <table className="w-full text-left text-[14px]">
              <thead>
                {sel.size > 0 ? (
                  <tr className="border-b border-line bg-brand/25">
                    <th colSpan={COLS.length + 1} className="px-4 py-2 text-left">
                      <span className="flex items-center gap-2 text-[14px] font-semibold">
                        <Tick on={allOn} mixed={!allOn} label="Select all on this page" onChange={() => setSel(allOn ? new Set() : new Set(page.map((l) => l.handle)))} />
                        <span className="ml-2 mr-3">{sel.size} selected</span>
                        {([['stage', 'Stage'], ['outcome', 'Outcome'], ['note', 'Add note'], ['exclude', 'Exclude']] as const).map(([k, label]) => (
                          <button key={k} type="button" disabled={busy} onClick={() => setBulkPick(k)} className={`h-8 px-3 rounded-full cursor-pointer ${k === 'exclude' ? 'text-danger hover:bg-white' : 'bg-white hover:bg-fill'}`}>{label}{k === 'stage' || k === 'outcome' ? ' ▾' : ''}</button>
                        ))}
                        <button type="button" onClick={() => setSel(new Set())} className="ml-auto h-8 px-3 rounded-full text-muted hover:bg-white cursor-pointer">Clear</button>
                      </span>
                    </th>
                  </tr>
                ) : (
                <tr className="border-b border-line">
                  <th scope="col" className="pl-4 pr-0 py-3 w-[34px]"><Tick on={false} label="Select all on this page" onChange={() => setSel(new Set(page.map((l) => l.handle)))} /></th>
                  {COLS.map(([label, by]) => (
                    <th key={label} scope="col" aria-sort={by && sort === by ? (by === 'name' ? 'ascending' : 'descending') : undefined} className="eyebrow font-bold px-4 py-3 whitespace-nowrap">
                      {by ? <button type="button" onClick={() => setSort(by)} className={`cursor-pointer inline-flex items-center gap-1 uppercase tracking-[inherit] ${sort === by ? 'text-ink' : ''}`}>{label}{sort === by && <Icon name="chevron-down" className="w-3.5 h-3.5" />}</button> : label}
                    </th>
                  ))}
                </tr>
                )}
              </thead>
              <tbody className="divide-y divide-line">
                {page.map((l) => (
                  <tr key={l.handle} tabIndex={0} onClick={() => setOpen(l)} onKeyDown={(e) => { if (e.key === 'Enter') setOpen(l); }} onMouseEnter={() => prefetch(leadPath(l.handle))}
                    aria-label={`${l.name || '@' + l.handle}, ${stageLabel(l.stage) || 'no stage'}`} className={`tr-hover cursor-pointer h-[52px] ${sel.has(l.handle) ? 'bg-brand/15' : ''}`}>
                    <td className="pl-4 pr-0 py-2 w-[34px]"><Tick on={sel.has(l.handle)} label={`Select ${l.name || '@' + l.handle}`} onChange={() => flip(l.handle)} /></td>
                    <td className="px-4 py-2 max-w-0 w-[34%]">
                      <span className="flex items-center gap-3 min-w-0">
                        <Avatar name={l.name || l.handle} seed={l.handle} size={32} />
                        <span className="min-w-0">
                          <span className="block font-semibold truncate">{l.name || `@${l.handle}`}</span>
                          {l.name && <span className="block text-[12.5px] text-muted truncate">@{l.handle}</span>}
                        </span>
                      </span>
                    </td>
                    <td className="px-4 py-2 whitespace-nowrap">{l.stage ? <Pill tone="gray">{stageLabel(l.stage)}</Pill> : <span className="text-muted">No stage</span>}</td>
                    <td className="px-4 py-2 whitespace-nowrap text-muted">{l.source ? sourceLabel(l.source) : ''}</td>
                    <td className="px-4 py-2 whitespace-nowrap disp font-extrabold text-[16px]">{l.priority ?? ''}</td>
                    <td className="px-4 py-2 whitespace-nowrap text-muted">{ago(l.lastAt)}</td>
                    <td className="px-4 py-2 whitespace-nowrap text-muted">{l.firstSeen ? ago(l.firstSeen) : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!list.length && <p className="px-4 py-3 text-[15px] text-muted">Nobody matches.</p>}
          </div>
          <div className="mb-4">{pager('bottom')}</div>
          </>
        ) : (
        <Group>
          {list.length ? list.slice(0, shown).map((l) => (
            <Row key={l.handle} onIntent={() => prefetch(leadPath(l.handle))} onClick={() => setOpen(l)} label={`${l.name || '@' + l.handle}, ${stageLabel(l.stage) || 'no stage'}`}
              title={l.name || `@${l.handle}`} subtitle={`${l.name ? `@${l.handle} · ` : ''}${stageLabel(l.stage) || 'No stage'}`} detail={detail(l)} />
          )) : <p className="px-4 py-3 text-[15px] text-muted">Nobody matches.</p>}
        </Group>
        )}
        {!wide && list.length > shown && (
          <button type="button" onClick={() => setShown((n) => n + PAGE * 2)} className="w-full min-h-12 -mt-3 mb-6 rounded-[12px] bg-white text-[17px] font-semibold pressable cursor-pointer">
            Show more ({(list.length - shown).toLocaleString('en-GB')} left)
          </button>
        )}
        <p className="text-center text-[13px] text-muted">Updated {d.syncedAt ? niceDate(d.syncedAt) : 'unknown'} · Dublin time</p>
      </div>

      <Sheet open={picker === 'stage'} onClose={() => setPicker('')} title="Show stage">
        <SheetButton tone={stage ? 'default' : 'accent'} onClick={() => { setStage(''); setPicker(''); }}>All stages</SheetButton>
        {d.stages.map((s) => (
          <SheetButton key={s} tone={stage === s ? 'accent' : 'default'} disabled={!count('stage', s)} onClick={() => { setStage(s); setPicker(''); }}>
            {stageLabel(s)} <span className="text-muted font-normal">{count('stage', s)}</span>
          </SheetButton>
        ))}
      </Sheet>
      <Sheet open={picker === 'source'} onClose={() => setPicker('')} title="How they found her">
        <SheetButton tone={source ? 'default' : 'accent'} onClick={() => { setSource(''); setPicker(''); }}>All sources</SheetButton>
        {d.sources.map((s) => (
          <SheetButton key={s} tone={source === s ? 'accent' : 'default'} disabled={!count('source', s)} onClick={() => { setSource(s); setPicker(''); }}>
            {sourceLabel(s)} <span className="text-muted font-normal">{count('source', s)}</span>
          </SheetButton>
        ))}
      </Sheet>
      <Sheet open={picker === 'sort'} onClose={() => setPicker('')} title="Sort by">
        {SORTS.map(([k, , label]) => (
          <SheetButton key={k} tone={sort === k ? 'accent' : 'default'} onClick={() => { setSort(k); setPicker(''); }}>{label}</SheetButton>
        ))}
      </Sheet>

      <Sheet open={bulkPick === 'stage'} onClose={() => setBulkPick('')} title={`Stage for ${sel.size} selected`}>
        {d.stages.map((s) => <SheetButton key={s} disabled={busy} onClick={() => void bulk('stage', { value: s })}>{stageLabel(s)}</SheetButton>)}
      </Sheet>
      <Sheet open={bulkPick === 'outcome'} onClose={() => setBulkPick('')} title={`Outcome for ${sel.size} selected`}>
        {OUTCOMES.map(([v, label]) => <SheetButton key={v} disabled={busy} onClick={() => void bulk('outcome', { value: v })}>{label}</SheetButton>)}
      </Sheet>
      <Sheet open={bulkPick === 'note'} onClose={() => setBulkPick('')} title={`Note for ${sel.size} selected`} message="Added at the top of each one's notes.">
        <div className="px-4 pb-4">
          <textarea value={noteText} onChange={(e) => setNoteText(e.target.value)} maxLength={500} rows={3} autoFocus aria-label="Note"
            className="w-full rounded-[12px] bg-white p-3 text-[16px] outline-none ring-1 ring-line focus:ring-ink" />
          <button type="button" disabled={busy || !noteText.trim()} onClick={() => void bulk('note', { text: noteText })} className="mt-3 w-full min-h-11 rounded-full bg-ink text-white font-bold disabled:opacity-40 cursor-pointer">Add note</button>
        </div>
      </Sheet>
      <Sheet open={bulkPick === 'exclude'} onClose={() => setBulkPick('')} title={`Exclude ${sel.size} forever?`} message="They leave every list for good. Their tickets stay in the Sheet.">
        <SheetButton tone="danger" disabled={busy} onClick={() => void bulk('exclude', {})}>Exclude {sel.size}</SheetButton>
      </Sheet>

      {open && (
        <LeadCard handle={open.handle} context={stageLabel(open.stage) || undefined}
          onClose={() => { setOpen(null); void load(); }}
          onSaved={({ label, gone }) => {
            const who = open.name || `@${open.handle}`;
            if (gone === 'all') setD((cur) => (cur ? { ...cur, leads: cur.leads.filter((x) => x.handle !== open.handle) } : cur));
            toast(`${label} · ${who}`);
            setOpen(null);
            void load();
          }} />
      )}
    </div>
  );
}
