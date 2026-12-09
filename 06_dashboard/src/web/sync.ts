// The Sync button (2026-12-06): asks the office PC to read Instagram and the Meta API now, waits for its answer, then
// clears the page cache so every page reloads with the new data. State lives here so it survives a page switch.
import { clearCache, get, post } from './api.ts';

export type SyncState = { requested: number; done: number; running: boolean };
export type Phase = 'idle' | 'syncing' | 'done' | 'failed';

// null while the PC is still working on it.
export function syncOutcome(s: SyncState, mine: number): 'done' | 'failed' | null {
  if (s.done >= mine) return 'done';
  return s.running ? null : 'failed';
}

const POLL_MS = 10_000;
const SHOW_MS = 4_000; // how long green (or red) stays before the button is plain again
let phase: Phase = 'idle';
const listeners = new Set<() => void>();
const set = (p: Phase) => { phase = p; listeners.forEach((f) => f()); };
export const syncPhase = () => phase;
export const onSync = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };

export async function startSync(): Promise<void> {
  if (phase === 'syncing') return;
  set('syncing');
  let result: 'done' | 'failed' = 'failed';
  try {
    const { requested } = await post<{ requested: number }>('/api/sync');
    for (;;) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      const out = syncOutcome(await get<SyncState>('/api/sync'), requested);
      if (out) { result = out; break; }
    }
  } catch { result = 'failed'; }
  if (result === 'done') { clearCache(); window.dispatchEvent(new Event('crm:synced')); }
  set(result);
  setTimeout(() => { if (phase === result) set('idle'); }, SHOW_MS);
}
