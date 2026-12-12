// The PC's live feel (spec 2026-12-10 §8): which rows came and went between two loads of a list, and the eased
// value of a number counting to its new value. Pure, so the timing and the diff are tested without a browser.

export function listDiff<T>(prev: T[], next: T[], key: (t: T) => string): { added: Set<string>; removed: T[] } {
  const before = new Set(prev.map(key));
  const after = new Set(next.map(key));
  return { added: new Set([...after].filter((k) => !before.has(k))), removed: prev.filter((t) => !after.has(key(t))) };
}

// Ease-out cubic from `from` to `to` over `ms`; exactly `to` at and after the end.
export function countFrames(from: number, to: number, ms: number): (t: number) => number {
  return (t) => (t >= ms ? to : from + (to - from) * (1 - (1 - Math.max(0, t) / ms) ** 3));
}
