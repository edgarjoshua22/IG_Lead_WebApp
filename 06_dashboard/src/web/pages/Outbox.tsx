// Admin Outbox (iOS style). Messages still to act on come first, editable while pending / failed / check, with
// Approve & send and Cancel (behind an alert); sent and cancelled ones fold into "Earlier". The PC sends within a minute
// of approval (a brief approved before 07:00 Dublin waits for 07:00).
// Speed (Edgar 2026-12-09): the page starts from the phone's last answer, re-reads every 15 s while visible, and a
// tap changes the screen at once while the save runs in the background (a failed save says so and reloads).
// Refresh (Edgar 2026-12-09): an icon beside the newest brief / report's status. While it refreshes the icon spins, the
// card shimmers and Approve / Cancel are off until the new message arrives (or 5 min), so nothing races the swap.
import { useCallback, useEffect, useState } from 'react';
import { isStale, load, peek, post, type Outbox, type OutboxRow } from '../api.ts';
import { Alert, Banner, Collapsible, Group, Icon, LargeTitle, Loading, Row, niceDate, useToast } from '../ui.tsx';

const PATH = '/api/outbox';
const POLL_MS = 15_000;
const WAIT_MS = 5 * 60_000;
const CHANGEABLE = new Set(['pending', 'failed', 'check']);
const OPEN = new Set([...CHANGEABLE, 'approved', 'sending']);
const tone: Record<string, string> = { pending: 'bg-brand text-ink', approved: 'bg-[#dbeafe] text-[#1e3a8a]', sending: 'bg-[#dbeafe] text-[#1e3a8a]', sent: 'bg-[#dcfce7] text-[#14532d]', check: 'bg-[#ffedd5] text-[#7c2d12]', failed: 'bg-[#fee2e2] text-[#7f1d1d]', cancelled: 'bg-fill text-muted' };
const KIND: Record<string, string> = { brief: 'Morning brief', outbounds: 'End-of-shift report', notice: 'Notice' };
const kindOf = (k: string) => KIND[k] || k;
const Status = ({ s }: { s: string }) => <span className={`shrink-0 px-2 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wide ${tone[s] || 'bg-fill text-muted'}`}>{s}</span>;

type Send = (r: OutboxRow, what: 'approve' | 'cancel', body: string) => void;
type Refresh = { busy: boolean; allowed: boolean; reason: string; run: () => void };
const toWho = (r: OutboxRow) => (r.recipient === 'self' ? 'you' : 'Coach');

function RefreshIcon({ r, kind }: { r: Refresh; kind: string }) {
  const toast = useToast();
  return (
    <button type="button" onClick={() => (r.busy ? undefined : r.allowed ? r.run() : toast(`Refresh is off: ${r.reason}`, 'bad'))} aria-busy={r.busy}
      aria-label={r.busy ? `Refreshing the ${kind}` : `Refresh the ${kind} with the latest data`}
      className={`w-9 h-9 rounded-full grid place-items-center shrink-0 cursor-pointer pressable ${r.busy ? 'bg-brand text-ink' : r.allowed ? 'bg-ink text-brand' : 'bg-fill text-muted'}`}>
      <Icon name="refresh" className={`w-[17px] h-[17px] ${r.busy ? 'spin' : ''}`} />
    </button>
  );
}
// Title on one line ("Morning brief to Coach"); the status and the date and time under it.
const Title = ({ r }: { r: OutboxRow }) => (
  <span className="min-w-0 flex-1 text-left">
    <span className="block text-[16px] leading-[21px] font-bold truncate">{kindOf(r.kind)} to {toWho(r)}</span>
    <span className="flex items-center gap-2 mt-1 text-[13px] leading-[18px] text-muted"><Status s={r.status} />{niceDate(r.sent_at || r.created_at)}</span>
  </span>
);

function Message({ r, send, refresh }: { r: OutboxRow; send: Send; refresh?: Refresh }) {
  const [body, setBody] = useState(r.body);
  const [ask, setAsk] = useState(false);
  const can = CHANGEABLE.has(r.status);
  const busy = !!refresh?.busy;
  const going = r.status === 'approved' || r.status === 'sending';
  return (
    <section className="mb-5">
      <div className={`card overflow-hidden ${busy ? 'busy-sheen' : ''}`}>
        <div className="flex items-center gap-2.5 px-4 pt-3.5 pb-2.5 border-b border-line">
          <Title r={r} />
          {refresh && !going && <RefreshIcon r={refresh} kind={kindOf(r.kind).toLowerCase()} />}
        </div>
        {going && <div className="progress" role="progressbar" aria-label="Sending" />}
        {can ? (
          <>
            <label htmlFor={`b-${r.outbox_id}`} className="sr-only">Message text</label>
            <textarea id={`b-${r.outbox_id}`} value={body} onChange={(e) => setBody(e.target.value)} rows={Math.min(14, Math.max(4, body.split('\n').length + 1))}
              readOnly={busy} className="w-full resize-none px-4 py-3 text-[15px] leading-[21px] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ink" />
          </>
        ) : <p className="px-4 py-3 text-[15px] leading-[21px] whitespace-pre-wrap break-words">{r.body}</p>}
        {r.error && <p className="px-4 pb-2 text-[13px] text-danger">{r.error}</p>}
        {r.status === 'check' && <p className="px-4 pb-2 text-[13px]">It may or may not have gone. Look at the chat first; approve only if it is not there.</p>}
        {busy && <p className="px-4 pb-3 text-[13px] font-semibold">Refreshing with the latest data… the new one replaces this within a few minutes.</p>}
        {going && <p className="px-4 pb-3 text-[13px] text-muted">{r.status === 'sending' ? 'Sending now…' : 'Approved: the PC sends it within a minute.'}</p>}
        {(can || going) && (
          <div className="grid grid-cols-[1fr_2fr] border-t border-line divide-x divide-line">
            <button type="button" disabled={busy || going} onClick={() => setAsk(true)} className="min-h-12 text-[17px] text-danger pressable cursor-pointer disabled:opacity-35 disabled:cursor-default">Cancel</button>
            <button type="button" disabled={busy || going} onClick={() => send(r, 'approve', body)} className="min-h-12 text-[17px] font-semibold bg-brand pressable cursor-pointer disabled:opacity-35 disabled:cursor-default">{going ? 'Sending…' : 'Approve & send'}</button>
          </div>
        )}
      </div>
      <Alert open={ask} title={`Cancel this ${kindOf(r.kind).toLowerCase()}?`} message="It will not be sent." onClose={() => setAsk(false)}
        actions={[{ label: 'Keep', tone: 'bold', onClick: () => setAsk(false) }, { label: 'Cancel it', tone: 'danger', onClick: () => { setAsk(false); send(r, 'cancel', body); } }]} />
    </section>
  );
}

// A sent or cancelled message: one line, tap to read it.
function Earlier({ r, refresh }: { r: OutboxRow; refresh?: Refresh }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <div className="flex items-center pr-4">
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex-1 min-w-0 min-h-14 flex items-center gap-2.5 pl-4 pr-2 py-2.5 pressable cursor-pointer text-left">
          <Title r={r} />
          <Icon name="chevron-up" className={`chev w-4 h-4 shrink-0 text-[#a39877] ${open ? '' : 'rotate-180'}`} />
        </button>
        {refresh && <RefreshIcon r={refresh} kind={kindOf(r.kind).toLowerCase()} />}
      </div>
      {open && <p className="px-4 pb-3 text-[14px] leading-5 text-muted whitespace-pre-wrap break-words">{r.body}</p>}
    </div>
  );
}

type Asked = { at: number; newest: string };
const newestOf = (rows: OutboxRow[], kind: string) => rows.find((r) => r.kind === kind)?.outbox_id || '';

export function OutboxPage() {
  const [d, setD] = useState<Outbox | null>(() => peek<Outbox>(PATH) ?? null);
  const [err, setErr] = useState('');
  const [asked, setAsked] = useState<Record<string, Asked>>({});
  const [, tick] = useState(0);
  const toast = useToast();
  const reload = useCallback(() => {
    load<Outbox>(PATH).then((v) => { setD(v); setErr(''); }).catch((e) => { if (!isStale(e)) setErr(String(e.message)); });
  }, []);
  useEffect(() => {
    reload();
    const poll = () => { if (document.visibilityState === 'visible') { reload(); tick((n) => n + 1); } };
    const t = window.setInterval(poll, POLL_MS);
    document.addEventListener('visibilitychange', poll);
    return () => { window.clearInterval(t); document.removeEventListener('visibilitychange', poll); };
  }, [reload]);
  if (err && !d) return <div className="px-safe pt-safe pt-6"><Banner tone="bad">{err}</Banner></div>;
  if (!d) return <Loading />;

  const failed = (e: unknown) => { toast(`Not saved: ${String((e as Error).message)}`, 'bad'); reload(); };
  const send: Send = (r, what, body) => {
    const status = what === 'approve' ? 'approved' : 'cancelled';
    setD((cur) => cur && { ...cur, rows: cur.rows.map((x) => (x.outbox_id === r.outbox_id ? { ...x, status, body } : x)) });
    toast(what === 'approve' ? 'Approved: it sends within a minute' : 'Cancelled');
    post(`/api/outbox/${encodeURIComponent(r.outbox_id)}/${what}`, { status_seen: r.status, ...(what === 'approve' ? { body } : {}) }).then(reload, failed);
  };
  const waiting = (kind: string) => { const a = asked[kind]; return !!a && Date.now() - a.at < WAIT_MS && newestOf(d.rows, kind) === a.newest; };
  const refresh = (kind: string, path: string, ok: string) => {
    setAsked((a) => ({ ...a, [kind]: { at: Date.now(), newest: newestOf(d.rows, kind) } }));
    toast(ok);
    post(path).then(reload, (e) => { setAsked((a) => { const { [kind]: _, ...rest } = a; return rest; }); failed(e); });
  };
  const pause = () => {
    const to = !d.paused;
    setD({ ...d, paused: to });
    toast(to ? 'Sending paused' : 'Sending resumed');
    post(to ? '/api/wa/pause' : '/api/wa/resume').then(reload, failed);
  };

  const open = d.rows.filter((r) => OPEN.has(r.status));
  const done = d.rows.filter((r) => !OPEN.has(r.status));
  // The refresh icon sits on the newest brief and the newest report, open or in Earlier.
  const refreshes: Record<string, Refresh> = {
    brief: { busy: waiting('brief'), allowed: d.retry.allowed, reason: d.retry.reason, run: () => refresh('brief', '/api/brief/retry', 'Refreshing the morning brief') },
    ...(d.refresh ? { outbounds: { busy: waiting('outbounds'), allowed: d.refresh.allowed, reason: d.refresh.reason, run: () => refresh('outbounds', '/api/outbounds/refresh', 'Refreshing the end-of-shift report') } } : {}),
  };
  const refreshOf = (r: OutboxRow) => (newestOf(d.rows, r.kind) === r.outbox_id ? refreshes[r.kind] : undefined);
  return (
    <div className="pb-28">
      <LargeTitle title="Outbox" right={<button type="button" onClick={reload} aria-label="Reload" className="w-11 h-11 rounded-full flex items-center justify-center pressable cursor-pointer"><Icon name="refresh" className="w-5 h-5" /></button>} />
      <div className="px-safe lg:max-w-[760px]">
        {err && <Banner tone="warn">Could not reload just now ({err}). Showing the last list.</Banner>}
        {d.paused && <Banner tone="warn">WhatsApp sending is paused. Approved messages wait until you resume.</Banner>}
        <Group>
          <Row title={d.paused ? 'Resume sending' : 'Pause sending'} onClick={pause} chevron={false} tone={d.paused ? 'accent' : 'danger'} />
        </Group>
        {open.length ? open.map((r) => <Message key={`${r.outbox_id}-${r.status}`} r={r} send={send} refresh={refreshOf(r)} />) : <p className="text-center text-muted text-[15px] py-6">Nothing waiting.</p>}
        {done.length > 0 && (
          <Collapsible id="outbox-earlier" icon={{ name: 'check', tone: 'gray' }} title="Earlier" count={done.length} note="Sent and cancelled messages. Tap one to read it.">
            {done.map((r) => <Earlier key={`${r.outbox_id}-${r.status}`} r={r} refresh={refreshOf(r)} />)}
          </Collapsible>
        )}
      </div>
    </div>
  );
}
