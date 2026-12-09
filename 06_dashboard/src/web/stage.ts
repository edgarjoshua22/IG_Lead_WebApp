// Stage helpers for the lead card (UI 2026-12-05). Pure, so they are tested in node.

// '3-Replied' -> 'Replied', '4s-Stalled' -> 'Stalled'.
export const stageLabel = (s: string) => s.replace(/^\d+s?-/, '') || s;

// The journey strip: the six steps a lead walks. Researched counts as New; the three call stages share Call.
export const JOURNEY = ['New', 'Opened', 'Replied', 'Qualifying', 'Call', 'Client'];
const STEP: Record<string, number> = { '0': 0, '1': 0, '2': 1, '3': 2, '4': 3, '4s': 3, '5': 4, '6': 4, '7': 4, '8': 5 };
const TAG: Record<string, string> = { '4s': 'Stalled', '9': 'Nurture', '10': 'Lost' };
export function journey(stage: string): { step: number | null; tag: string | null } {
  const k = /^(\d+s?)-/.exec(stage)?.[1] ?? '';
  return { step: STEP[k] ?? null, tag: TAG[k] ?? null };
}

// 'yyyy-mm-dd[ hh:mm]' against today's Dublin date.
export function dueState(due: string, today: string): 'overdue' | 'today' | null {
  const d = due.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  return d < today ? 'overdue' : d === today ? 'today' : null;
}
