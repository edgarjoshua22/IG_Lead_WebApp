// Leads (6b step 2; Coach and Edgar): everyone on the tracker who passes the exclusion rule, with search (name or
// @handle), Stage and Source filters and a sort. Tapping a person opens the same two-stop card as on Today; there,
// Stage, Add a note and Exclude forever work for anyone, Done / No… only for people on a Today list.
import { useEffect, useMemo, useState } from 'react';
import { load as loadCached, peek, prefetch, isStale, leadPath, leadsFromWire, type Leads, type LeadsWire, type LeadItem } from '../api.ts';
import { Banner, Group, Icon, LargeTitle, Loading, Row, Sheet, SheetButton, niceDate, useToast } from '../ui.tsx';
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
  const toast = useToast();
  const load = () => loadCached<LeadsWire>('/api/leads').then((x) => { setD(leadsFromWire(x)); setErr(''); }).catch((e) => { if (!isStale(e)) setErr(String(e.message)); });
  useEffect(() => { void load(); }, []);
  useEffect(() => { setShown(PAGE); }, [q, stage, source, sort]);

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
        <p className="px-4 pb-1.5 min-h-5 text-[13px] text-muted" aria-live="polite">
          {filtered && <>{list.length.toLocaleString('en-GB')} of {d.leads.length.toLocaleString('en-GB')}
            <button type="button" className="ml-2 underline cursor-pointer" onClick={() => { setQ(''); setStage(''); setSource(''); }}>Clear</button></>}
        </p>
        <Group>
          {list.length ? list.slice(0, shown).map((l) => (
            <Row key={l.handle} onIntent={() => prefetch(leadPath(l.handle))} onClick={() => setOpen(l)} label={`${l.name || '@' + l.handle}, ${stageLabel(l.stage) || 'no stage'}`}
              title={l.name || `@${l.handle}`} subtitle={`${l.name ? `@${l.handle} · ` : ''}${stageLabel(l.stage) || 'No stage'}`} detail={detail(l)} />
          )) : <p className="px-4 py-3 text-[15px] text-muted">Nobody matches.</p>}
        </Group>
        {list.length > shown && (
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
