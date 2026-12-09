// The Sync pill, on the Health page only since 2026-12-09 (Edgar; was in every page header from 2026-12-06): red glow while the office PC syncs, green when it has finished.
import { useSyncExternalStore } from 'react';
import { onSync, startSync, syncPhase } from './sync.ts';
import { Icon } from './ui.tsx';

const LABEL = { idle: 'Sync', syncing: 'Syncing…', done: 'Synced', failed: 'Not synced' } as const;

export function SyncButton() {
  const phase = useSyncExternalStore(onSync, syncPhase);
  return (
    <button type="button" onClick={() => { void startSync(); }} disabled={phase === 'syncing'}
      aria-label={phase === 'idle' ? 'Sync with Instagram now' : LABEL[phase]}
      className={`sync-btn sync-${phase} min-h-11 flex items-center cursor-pointer disabled:cursor-default`}>
      <span className="sync-pill flex items-center gap-1.5 h-9 pl-3 pr-3.5 rounded-full bg-white text-[14px] font-semibold">
        <Icon name={phase === 'done' ? 'check' : 'refresh'} className="sync-icon w-[18px] h-[18px]" />
        <span aria-live="polite">{LABEL[phase]}</span>
      </span>
    </button>
  );
}
