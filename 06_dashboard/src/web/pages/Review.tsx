// Admin review lists (6b step 2; Edgar only), reached from Health. Read-only.
// Link Review: the reader's `link` warnings (a stored chat link that belonged to someone else was cleared; two tickets
// for one handle; two handles on one chat). Exclusions: the Exclude tab, newest first, and the following list's age.
import { igLink } from '../iglink';
import { useEffect, useMemo, useState } from 'react';
import { get, type Exclusions, type LinkItem } from '../api.ts';
import { Banner, Group, Icon, Loading, NavBar, Row, niceDate } from '../ui.tsx';

function useLoad<T>(path: string) {
  const [d, setD] = useState<T | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { get<T>(path).then(setD).catch((e) => setErr(String(e.message))); }, [path]);
  return { d, err };
}
const profile = (h: string) => `https://www.instagram.com/${encodeURIComponent(h)}/`;
const KIND: Record<LinkItem['kind'], string> = {
  cleared: 'Chat link cleared', duplicate: 'Two tickets for one handle', collision: 'Two handles on one chat', other: 'Link warning',
};

export function LinkReviewPage() {
  const { d, err } = useLoad<{ items: LinkItem[] }>('/api/admin/links');
  return (
    <div className="pb-28">
      <NavBar back={{ to: '/admin/health', label: 'Health' }} title="Link Review" />
      <div className="px-safe pt-4 lg:max-w-[760px]">
        {err && <Banner tone="bad">{err}</Banner>}
        {!d && !err && <Loading />}
        {d && (
          <Group header={`Warnings, newest first (${d.items.length})`}
            footer="From the last ~3,000 log rows (about two weeks). A cleared link falls back to the profile until the reader verifies the right chat again.">
            {d.items.length ? d.items.map((it, i) => (
              <div key={i} className="px-4 py-2.5">
                <p className="text-[13px] text-muted">{KIND[it.kind]} · {niceDate(it.ts)}</p>
                <p className="text-[15px] leading-5 break-words">{it.detail}</p>
                {it.handle && (
                  <a {...igLink(profile(it.handle))} rel="noopener noreferrer" className="mt-1 inline-flex items-center gap-1 text-[15px] font-medium underline">
                    <Icon name="external" className="w-4 h-4" />@{it.handle} on Instagram
                  </a>
                )}
              </div>
            )) : <p className="px-4 py-3 text-[15px] text-muted">No link warnings. Every stored chat link matched its lead.</p>}
          </Group>
        )}
      </div>
    </div>
  );
}

const REASON: Record<string, string> = {
  she_follows: 'She follows them', fitness_coach: 'Fitness coach', influencer: 'Influencer', existing_client: 'Client',
  personal_friend: 'Friend', manual: 'Excluded by hand', time_waster: 'Time waster',
};

export function ExclusionsPage() {
  const { d, err } = useLoad<Exclusions>('/api/admin/exclusions');
  const [q, setQ] = useState('');
  const rows = useMemo(() => (d ? d.rows.filter((r) => r.handle.includes(q.trim().toLowerCase().replace(/^@/, ''))) : []), [d, q]);
  const old = d && d.followingAgeDays !== null && d.followingAgeDays > 7;
  return (
    <div className="pb-28">
      <NavBar back={{ to: '/admin/health', label: 'Health' }} title="Exclusions" />
      <div className="px-safe pt-4 lg:max-w-[760px]">
        {err && <Banner tone="bad">{err}</Banner>}
        {!d && !err && <Loading />}
        {d && (
          <>
            {d.followingCount === 0 && <Banner tone="bad">The following list is empty: nobody is shown to Coach until the PC publishes it.</Banner>}
            {old && <Banner tone="warn">The following list was last refreshed {d.followingAgeDays} days ago. People she followed since then may still show as leads.</Banner>}
            <Group header="Following list" footer="Everyone Coach follows is left out of every list.">
              <Row title="People she follows" detail={d.followingCount.toLocaleString('en-GB')} chevron={false} />
              <Row title="Last refreshed" detail={d.followingRefreshedAt ? niceDate(d.followingRefreshedAt.slice(0, 10)) : '—'} chevron={false} />
            </Group>
            <label className="search-box flex items-center gap-2 h-10 px-3 mb-3 rounded-[10px] bg-fill">
              <Icon name="search" className="w-[18px] h-[18px] text-muted" />
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="@handle" aria-label="Search exclusions"
                autoCapitalize="none" autoCorrect="off" spellCheck={false} className="flex-1 min-w-0 bg-transparent outline-none text-[17px] placeholder:text-muted" />
            </label>
            <Group header={`Exclude list, newest first (${rows.length})`} footer="Never shown, never messaged. To undo one, delete its row in the Sheet's Exclude tab.">
              {rows.length ? rows.slice(0, 300).map((r, i) => (
                <Row key={`${r.handle}-${i}`} href={profile(r.handle)} label={`@${r.handle}, ${REASON[r.reason] || r.reason}. Open on Instagram`}
                  title={`@${r.handle}`} subtitle={REASON[r.reason] || r.reason || 'No reason'} detail={r.added ? niceDate(r.added) : ''} chevron={false} />
              )) : <p className="px-4 py-3 text-[15px] text-muted">Nobody matches.</p>}
            </Group>
            {rows.length > 300 && <p className="text-center text-[13px] text-muted -mt-3">Showing the newest 300. Search to find others.</p>}
          </>
        )}
      </div>
    </div>
  );
}
