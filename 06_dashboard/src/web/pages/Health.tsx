// Admin System health (iOS style): the PC's heartbeats, the dashboard data age, the following list, recent problems.
import { useEffect, useState } from 'react';
import { isStale, load, peek, type Health } from '../api.ts';
import { Banner, Group, Icon, LargeTitle, Loading, Row, niceDate } from '../ui.tsx';
import { SyncButton } from '../SyncButton.tsx';
import { readHeartbeat, type Tone } from '../health.ts';

const TONE: Record<Tone, string> = { good: 'text-ok', warn: 'text-[#9a3412]', bad: 'text-danger' };
const State = ({ text, tone }: { text: string; tone: Tone }) => <span className={`font-semibold ${TONE[tone]}`}>{text}</span>;

const matchesDetail = (m: Health['matches']) => (m === null ? 'not set up' : 'error' in m ? 'unreadable' : String(m.waiting));

export function HealthPage() {
  const [h, setH] = useState<Health | null>(() => peek<Health>('/api/health') ?? null);
  const [err, setErr] = useState('');
  useEffect(() => { load<Health>('/api/health').then(setH).catch((e) => { if (!isStale(e)) setErr(String(e.message)); }); }, []);
  if (err && !h) return <div className="px-safe pt-safe pt-6"><Banner tone="bad">{err}</Banner></div>;
  if (!h) return <Loading />;
  const hb = h.reader ? readHeartbeat(h.reader.detail, h.reader.ts, Date.now()) : null;
  return (
    <div className="pb-28">
      <LargeTitle title="Health" sub="Dublin time" right={<SyncButton />} />
      <div className="px-safe">
        {h.meta && <Banner tone="bad">Meta access failed {niceDate(h.meta.ts)}: {h.meta.detail}</Banner>}
        {h.followingCount === 0 && <Banner tone="bad">The Following tab is empty: Coach's lists show nobody until the PC publishes it.</Banner>}
        <Group header="PC services">
          <Row title="WhatsApp" subtitle={h.wa ? h.wa.detail : 'No heartbeat found'} detail={h.wa ? niceDate(h.wa.ts) : '—'} chevron={false} />
          <Row title="WhatsApp sending" detail={h.waPaused ? 'Paused' : 'On'} chevron={false} />
        </Group>
        <Group header="Instagram reader (Chrome extension)" footer={hb?.stale ? 'No report for over 30 min: is the PC on and the reader service running?' : 'Reports every 15 min. Reads new followers and post likes every 30 min.'}>
          <Row title="Status" detail={hb ? <State text={hb.stale ? 'No recent report' : hb.reader.state} tone={hb.stale ? 'bad' : hb.reader.tone} /> : 'No report found'} chevron={false} />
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
