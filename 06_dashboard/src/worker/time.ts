// Dublin time for the Worker. Sheet date cells are Dublin wall-clock serials (days since 1899-12-30), see
// 03_sheet/sheets/time.js. The Worker runs in UTC, so every conversion goes through Intl, never local getters.
import timeMod from '../../../03_sheet/sheets/time.js';

const { dublinStamp, dublinDate, serialToStamp } = timeMod as {
  dublinStamp(d: Date): string; dublinDate(d: Date): string; serialToStamp(n: number): string;
};
export { dublinStamp, dublinDate, serialToStamp };

const SERIAL_EPOCH_MS = Date.UTC(1899, 11, 30);

// 'yyyy-MM-dd HH:mm[:ss]' text or a serial number -> a Dublin stamp, '' when unreadable.
export function cellStamp(v: unknown): string {
  if (typeof v === 'number' && Number.isFinite(v)) return serialToStamp(v);
  const s = v == null ? '' : String(v).trim();
  const m = /^(\d{4}-\d{2}-\d{2})(?: (\d{2}:\d{2})(?::(\d{2}))?)?$/.exec(s);
  if (!m) return '';
  return `${m[1]} ${m[2] || '00:00'}:${m[3] || '00'}`;
}

// A Dublin wall-clock stamp -> UTC ms. Tries both possible offsets (GMT, IST) and keeps the one that formats back
// to the same wall clock; in the repeated autumn hour the earlier (IST) instant wins. NaN when unreadable.
export function dublinToUtcMs(stamp: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(stamp);
  if (!m) return NaN;
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  for (const offsetH of [1, 0]) {
    const t = wall - offsetH * 3600000;
    if (dublinStamp(new Date(t)) === stamp) return t;
  }
  return wall; // the skipped spring hour: no exact instant, treat as GMT
}

// UTC ms -> the Dublin wall-clock serial the PC writes (tabs.cellFor), rounded to the second.
export function toSerial(ms: number): number {
  const s = dublinStamp(new Date(ms));
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(s)!;
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  return (wall - SERIAL_EPOCH_MS) / 86400000;
}
