// Shared tap actions (round 3): the "No…" reasons sheet, the "What happened?" outcomes sheet (Time waster behind an
// alert) and the Exclude-forever confirm. Every tap goes to POST /api/lead/:handle/act; the screen changes at once and
// a failed save puts the row back (useAct, 2026-12-09).
import { useState } from 'react';
import { post } from '../api.ts';
import { Alert, Sheet, SheetButton, useToast } from '../ui.tsx';

export const NO_REASONS = ['Not worth it', 'Not my ideal client', 'Already handled'];
export const OUTCOMES: { value: string; label: string }[] = [
  { value: 'signed', label: 'Signed' }, { value: 'not-now', label: 'Not now' }, { value: 'no-budget', label: 'No budget' },
  { value: 'wrong-fit', label: 'Wrong fit' }, { value: 'declined', label: 'Declined' }, { value: 'ghosted', label: 'Ghosted' },
  { value: 'no-show', label: 'No-show' }, { value: 'time-waster', label: 'Time waster' },
];
export type Section = 'needs' | 'followUps' | 'calls' | 'outcomes';

export function act(handle: string, body: Record<string, unknown>) {
  return post<{ ok: true }>(`/api/lead/${encodeURIComponent(handle)}/act`, body);
}
export const nameOf = (i: { first?: string; handle: string }) => i.first || `@${i.handle}`;

// One hook per lead: `run(body, label)` takes the tap at once (onSaved: the card closes, the row goes) and saves it in
// the background (Edgar 2026-12-09: the screen never waits for the Sheet). A failed save shows a red toast and asks
// the open page to reload (RELOAD_EVENT), which puts the row back.
export const RELOAD_EVENT = 'crm:reload';
export function useAct(handle: string, onSaved: (label: string) => void) {
  const toast = useToast();
  const run = async (body: Record<string, unknown>, label: string) => {
    onSaved(label);
    try { await act(handle, body); } catch (e) {
      toast(`Not saved, so it is back on the list: ${String((e as Error).message)}`, 'bad');
      window.dispatchEvent(new Event(RELOAD_EVENT));
    }
  };
  return { busy: false, run };
}

export function NoSheet({ open, who, busy, onClose, run }: { open: boolean; who: string; busy: boolean; onClose: () => void; run: (b: Record<string, unknown>, label: string) => void }) {
  const [other, setOther] = useState(false);
  const [text, setText] = useState('');
  const close = () => { setOther(false); setText(''); onClose(); };
  return (
    <Sheet open={open} onClose={close} title={other ? `Other reason for ${who}` : `Why not ${who}?`}>
      {!other ? (
        <>
          {NO_REASONS.map((r) => (
            <SheetButton key={r} tone={r === 'Not worth it' ? 'danger' : 'default'} disabled={busy} onClick={() => { close(); run({ kind: 'no', reason: r }, r === 'Not worth it' ? 'Moved to Lost' : r); }}>{r}</SheetButton>
          ))}
          <SheetButton disabled={busy} onClick={() => setOther(true)}>Other…</SheetButton>
        </>
      ) : (
        <div className="p-3 flex flex-col gap-2">
          <label className="sr-only" htmlFor="other-reason">Other reason</label>
          <textarea id="other-reason" autoFocus maxLength={500} rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="Why not?"
            className="w-full resize-none rounded-[10px] bg-page px-3 py-2 text-[17px] outline-none focus-visible:ring-2 focus-visible:ring-ink" />
          <button type="button" disabled={busy || !text.trim()} onClick={() => { const t = text; close(); run({ kind: 'no', reason: 'Other', text: t }, 'Taken off the list'); }}
            className="min-h-11 rounded-[10px] bg-brand text-ink font-semibold pressable cursor-pointer disabled:opacity-40">Save</button>
        </div>
      )}
    </Sheet>
  );
}

export function OutcomeSheet({ open, who, busy, onClose, run }: { open: boolean; who: string; busy: boolean; onClose: () => void; run: (b: Record<string, unknown>, label: string) => void }) {
  const [confirm, setConfirm] = useState(false);
  return (
    <>
      <Sheet open={open && !confirm} onClose={onClose} title={who} message="What happened on the call?">
        {OUTCOMES.map((o) => (o.value === 'time-waster'
          ? <SheetButton key={o.value} tone="danger" disabled={busy} onClick={() => setConfirm(true)}>{o.label}</SheetButton>
          : <SheetButton key={o.value} disabled={busy} onClick={() => { onClose(); run({ kind: 'outcome', value: o.value }, o.label); }}>{o.label}</SheetButton>))}
      </Sheet>
      <Alert open={confirm} title="Time waster?" message={`${who} goes on the Exclude list and is never contacted again.`} onClose={() => setConfirm(false)}
        actions={[{ label: 'Cancel', tone: 'bold', onClick: () => setConfirm(false) }, { label: 'Time waster', tone: 'danger', onClick: () => { setConfirm(false); onClose(); run({ kind: 'outcome', value: 'time-waster' }, 'Time waster'); } }]} />
    </>
  );
}

export function ExcludeAlert({ open, who, onClose, onConfirm }: { open: boolean; who: string; onClose: () => void; onConfirm: () => void }) {
  return (
    <Alert open={open} title={`Exclude ${who}?`} message="She leaves every list and the morning brief and is never contacted again. Her history stays in the Sheet." onClose={onClose}
      actions={[{ label: 'Cancel', tone: 'bold', onClick: onClose }, { label: 'Exclude', tone: 'danger', onClick: () => { onClose(); onConfirm(); } }]} />
  );
}
