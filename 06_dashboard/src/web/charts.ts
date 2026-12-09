// Small chart maths for the Today card stack (UI 2026-12-05). Pure, so it is tested in node.

// This week so far against last week up to the same weekday. No counted day last week = no mark at all.
export function trend(now: number, before: number, beforeDays: number): 'up' | 'same' | 'down' | null {
  if (!beforeDays) return null;
  return now > before ? 'up' : now < before ? 'down' : 'same';
}

// One bar per value across a w x h plot, `gap` px apart, scaled to the tallest value (8 px headroom). A null value is
// a day with no count: no bar (`counted` false), never drawn as 0.
export function bars(values: (number | null)[], w: number, h: number, gap: number) {
  const max = Math.max(0, ...values.map((v) => v ?? 0));
  const bw = (w - gap * (values.length - 1)) / values.length;
  return values.map((v, i) => ({ x: i * (bw + gap), w: bw, h: max && v ? (v / max) * (h - 8) : 0, counted: v !== null, value: v }));
}
