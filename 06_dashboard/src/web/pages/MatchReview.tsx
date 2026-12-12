// Match Review (6b step 2b; Edgar only), reached from Health. The partial matches the PC is not sure about: a
// message that looks like a template but is not word for word. Confirm counts it as an outbound, Reject drops it.
// A tap is saved at once (an Actions row); the PC applies it at the next 06:30 brief or /end-shift.
import { igLink } from '../iglink';
import { useEffect, useState } from 'react';
import { get, post, type MatchItem, type MatchReview } from '../api.ts';
import { Banner, Group, Icon, Loading, NavBar, niceDate, useToast } from '../ui.tsx';

const profile = (h: string) => `https://www.instagram.com/${encodeURIComponent(h)}/`;
const KIND: Record<string, string> = { welcome: 'Welcome DM', killshot: 'Killshot' };

export function MatchReviewPage() {
  const [d, setD] = useState<MatchReview | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const toast = useToast();
  const load = () => get<MatchReview>('/api/admin/matches').then(setD).catch((e) => setErr(String(e.message)));
  useEffect(() => { load(); }, []);

  const decide = async (it: MatchItem, decision: 'confirm' | 'reject') => {
    setBusy(it.send_id);
    try {
      await post('/api/admin/matches/' + encodeURIComponent(it.send_id), { decision });
      toast(decision === 'confirm' ? 'Confirmed' : 'Rejected');
      await load();
    } catch (e) {
      toast(String((e as Error).message), 'bad');
    } finally { setBusy(''); }
  };

  const waiting = d ? d.items.filter((i) => !i.decision) : [];
  const decided = d ? d.items.filter((i) => i.decision) : [];
  return (
    <div className="pb-28">
      <NavBar back={{ to: '/admin/health', label: 'Health' }} title="Match Review" />
      <div className="px-safe pt-4 lg:max-w-[760px]">
        {err && <Banner tone="bad">{err}</Banner>}
        {!d && !err && <Loading />}
        {d && !d.ready && <Banner tone="warn">The MatchReview tab is not set up yet. Nothing to review here until the PC publishes it.</Banner>}
        {d && d.ready && (
          <>
            <Group header={`Waiting (${waiting.length})`}
              footer="Coach sent something close to a template, but not word for word. Confirm counts it as an outbound; Reject leaves it out.">
              {waiting.length ? waiting.map((it) => <Item key={it.send_id} it={it} tpl={d.templates[it.template_id]} busy={busy === it.send_id} onDecide={decide} />)
                : <p className="px-4 py-3 text-[15px] text-muted">Nothing waiting. Every partial match has been decided.</p>}
            </Group>
            {decided.length > 0 && (
              <Group header={`Decided, not applied yet (${decided.length})`} footer="Applied at the next 06:30 brief or end of shift. Until then you can change your mind.">
                {decided.map((it) => <Item key={it.send_id} it={it} tpl={d.templates[it.template_id]} busy={busy === it.send_id} onDecide={decide} />)}
              </Group>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Item({ it, tpl, busy, onDecide }: { it: MatchItem; tpl?: string[]; busy: boolean; onDecide: (it: MatchItem, d: 'confirm' | 'reject') => void }) {
  const [open, setOpen] = useState(false);
  const btn = 'flex-1 h-10 rounded-[10px] text-[15px] font-semibold disabled:opacity-40';
  return (
    <div className="px-4 py-3">
      <p className="text-[13px] text-muted">{KIND[it.kind] || it.kind} · {it.template_id} · {niceDate(it.sent_at)}</p>
      <a {...igLink(profile(it.handle))} rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[15px] font-medium underline">
        <Icon name="external" className="w-4 h-4" />@{it.handle}
      </a>
      <p className="mt-1 text-[15px] leading-5 whitespace-pre-line break-words">{it.text}</p>
      {tpl && tpl.length > 0 && (
        <button type="button" onClick={() => setOpen(!open)} className="mt-1 text-[13px] text-muted underline">{open ? 'Hide' : 'Show'} the template</button>
      )}
      {open && tpl && <p className="mt-1 text-[13px] leading-5 text-muted whitespace-pre-line break-words border-l-2 border-[#A6A6A6] pl-2">{tpl.join('\n')}</p>}
      {it.decision && (
        <p className="mt-2 text-[13px] font-semibold">{it.decision === 'confirm' ? 'Confirmed' : 'Rejected'}{it.decided_by ? ` by ${it.decided_by}` : ''}</p>
      )}
      <div className="mt-2 flex gap-2">
        <button type="button" disabled={busy || it.decision === 'confirm'} onClick={() => onDecide(it, 'confirm')} className={`${btn} bg-[#FCDC61] text-black`}>Confirm</button>
        <button type="button" disabled={busy || it.decision === 'reject'} onClick={() => onDecide(it, 'reject')} className={`${btn} bg-fill text-danger`}>Reject</button>
      </div>
    </div>
  );
}
