// The card stack at the top of Today (UI 2026-12-05, approved by Edgar): the Today card in front, then Welcome DMs,
// Killshots (last 30 days, by day) and Calls booked (last 6 months) behind it. Swipe left for the next card, right for
// the one before; the dots and the arrow keys do the same. A tap on a bar shows its day and number.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Metrics } from '../api.ts';
import { bars } from '../charts.ts';
import { Icon } from '../ui.tsx';

const reduced = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// Counts up from 0 on first show only (900 ms, ease-out); a later change (a tap on Done) just shows the new number.
function useCountUp(n: number, delay = 0) {
  const [v, setV] = useState(() => (reduced() ? n : 0));
  const shown = useRef(false);
  useEffect(() => {
    if (reduced() || shown.current) { setV(n); return; }
    shown.current = true;
    let raf = 0; let t0 = 0;
    const step = (t: number) => { t0 ||= t; const p = Math.min(1, (t - t0) / 900); setV(Math.round(n * (1 - (1 - p) ** 3))); if (p < 1) raf = requestAnimationFrame(step); };
    const timer = window.setTimeout(() => { raf = requestAnimationFrame(step); }, delay);
    return () => { window.clearTimeout(timer); cancelAnimationFrame(raf); };
  }, [n, delay]);
  return v;
}

function Tile({ n, label, icon, hot, i }: { n: number; label: string; icon?: string; hot: boolean; i: number }) {
  const v = useCountUp(n, 300 + i * 60);
  return (
    // Narrow phones (under 390 px): a 2x2 grid, icon and number beside the label; wider: four tiles, icon over number.
    <div className={`anim-tile rounded-2xl min-w-0 flex items-center gap-1.5 px-2.5 py-2 min-[390px]:block min-[390px]:px-2.5 min-[390px]:pt-2.5 min-[390px]:pb-2 ring-1 ring-inset ${hot ? 'bg-brand text-ink ring-black/5' : 'bg-[#2b261e] ring-white/[.06]'}`} style={{ animationDelay: `${250 + i * 60}ms` }}>
      {icon && <Icon name={icon} className={`w-4 h-4 shrink-0 min-[390px]:mb-1.5 ${hot ? 'text-ink' : 'text-brand'}`} />}
      <b className="disp block text-[24px] min-[390px]:text-[30px] leading-none font-extrabold">{v}</b>
      <small className={`block text-[12px] min-[390px]:text-[11.5px] font-semibold whitespace-nowrap overflow-hidden text-ellipsis min-[390px]:mt-1 ${hot ? 'text-[#4a3d00]' : 'text-[#cfc5ab]'}`}>{label}</small>
    </div>
  );
}

export type Todo = { label: string; n: number; icon?: string };
function TodayCard({ date, todo }: { date: string; todo: Todo[] }) {
  return (
    <div className="relative h-full px-4 pt-[18px] pb-4 flex flex-col">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11.5px] font-bold uppercase tracking-[.14em] text-brand truncate">{date}</p>
          <h1 className="disp text-[46px] leading-[44px] font-black uppercase mt-1">Today</h1>
        </div>
        <span aria-hidden="true" className="w-11 h-11 rounded-[14px] bg-brand text-ink grid place-items-center shrink-0 shadow-[0_6px_18px_-6px_rgba(252,220,97,.6)]"><Icon name="flame" className="w-6 h-6" /></span>
      </div>
      <div className="mt-auto grid grid-cols-2 min-[390px]:grid-cols-4 gap-1.5">
        {todo.map((t, i) => <Tile key={t.label} n={t.n} label={t.label} icon={t.icon} hot={i === 0 && t.n > 0} i={i} />)}
      </div>
    </div>
  );
}

const dayLabel = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const monthLabel = (ym: string) => new Date(`${ym}-15T12:00:00Z`).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' });

type Point = { label: string; value: number | null };
function ChartCard({ title, sub, total, unit, points, axis, front }: { title: string; sub: string; total: string; unit: string; points: Point[]; axis: string[]; front: boolean }) {
  const [grown, setGrown] = useState(false);
  const [sel, setSel] = useState<number | null>(null);
  useEffect(() => {
    setSel(null);
    if (!front) { setGrown(false); return; }
    const r = requestAnimationFrame(() => requestAnimationFrame(() => setGrown(true)));
    return () => cancelAnimationFrame(r);
  }, [front]);
  const W = 320; const H = 120;
  const gap = points.length > 12 ? 3 : 14;
  const bs = bars(points.map((p) => p.value), W, H, gap);
  const s = sel === null ? null : bs[sel];
  return (
    <div className="relative h-full px-[18px] pt-[18px] pb-3 flex flex-col">
      <div className="flex justify-between items-start">
        <div><h2 className="disp text-[26px] leading-none font-extrabold uppercase tracking-[.01em]">{title}</h2><p className="text-[11.5px] font-bold uppercase tracking-[.12em] text-[#cfc5ab] mt-2">{sub}</p></div>
        <div className="text-right"><b className="disp block text-[40px] leading-[36px] font-black text-brand">{total}</b><small className="text-[11px] font-bold uppercase tracking-[.08em] text-[#cfc5ab]">{unit}</small></div>
      </div>
      <div className="relative mt-auto">
        {s && sel !== null && (
          // Shifted by the same share as its spot, so a bar near either edge keeps its label inside the card.
          <div className="absolute -top-8 bg-white text-ink text-[13px] font-semibold px-2.5 py-1 rounded-[9px] whitespace-nowrap pointer-events-none z-10"
            style={{ left: `${((s.x + s.w / 2) / W) * 100}%`, transform: `translateX(-${((s.x + s.w / 2) / W) * 100}%)` }}>
            {points[sel].label}: {s.counted ? points[sel].value : 'not counted'}
          </div>
        )}
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className={`bars block w-full h-[120px] ${grown ? 'grown' : ''} ${sel !== null ? 'picking' : ''}`} aria-hidden="true">
          <line x1="0" x2={W} y1={H - 0.5} y2={H - 0.5} stroke="#3d372c" />
          {bs.map((b, i) => (
            <g key={i}>
              {b.counted
                ? <rect className={`bar ${sel === i ? 'sel' : ''}`} x={b.x} y={H - b.h} width={b.w} height={b.h} rx={3} style={{ transitionDelay: `${i * 18}ms` }} />
                : <rect x={b.x} y={H - 3} width={b.w} height={3} rx={1} fill="#4a4335" />}
              <rect x={b.x - gap / 2} y={0} width={b.w + gap} height={H} fill="transparent"
                onPointerEnter={(e) => { if (e.pointerType === 'mouse') setSel(i); }} onPointerLeave={(e) => { if (e.pointerType === 'mouse') setSel(null); }}
                onClick={() => setSel(i)} />
            </g>
          ))}
        </svg>
        <div className="flex justify-between text-[11px] font-semibold text-[#a89e85] mt-1.5" aria-hidden="true">{axis.map((a, i) => <span key={i}>{a}</span>)}</div>
        <table className="sr-only">
          <caption>{title}, {sub}</caption>
          <tbody>{points.map((p, i) => <tr key={i}><th scope="row">{p.label}</th><td>{p.value ?? 'not counted'}</td></tr>)}</tbody>
        </table>
      </div>
    </div>
  );
}

export function TodayDeck({ date, todo, m }: { date: string; todo: Todo[]; m: Metrics | null }) {
  const cards: { id: string; label: string; node: (front: boolean) => ReactNode }[] = [{ id: 'today', label: 'Today', node: () => <TodayCard date={date} todo={todo} /> }];
  if (m && m.days?.length) {
    const sum = (k: 'welcome_dms' | 'killshots') => m.days.reduce((a, d) => a + (d[k] ?? 0), 0);
    const daysAxis = [dayLabel(m.days[0].date).replace(/^\w+ /, ''), dayLabel(m.days[14].date).replace(/^\w+ /, ''), 'Today'];
    const pts = (k: 'welcome_dms' | 'killshots') => m.days.map((d) => ({ label: dayLabel(d.date), value: d[k] }));
    cards.push(
      { id: 'w', label: 'Welcome DMs', node: (f) => <ChartCard title="Welcome DMs" sub="Last 30 days, by day" total={String(sum('welcome_dms'))} unit="in 30 days" points={pts('welcome_dms')} axis={daysAxis} front={f} /> },
      { id: 'k', label: 'Killshots', node: (f) => <ChartCard title="Killshots" sub="Last 30 days, by day" total={String(sum('killshots'))} unit="in 30 days" points={pts('killshots')} axis={daysAxis} front={f} /> },
    );
    const last = m.months[m.months.length - 1];
    cards.push({ id: 'c', label: 'Calls booked', node: (f) => <ChartCard title="Calls booked" sub="Last 6 months" total={last?.call_bookings == null ? '–' : String(last.call_bookings)} unit="this month"
      points={m.months.map((x) => ({ label: monthLabel(x.month), value: x.call_bookings }))} axis={m.months.map((x) => monthLabel(x.month))} front={f} /> });
  }
  const n = cards.length;
  const [front, setFront] = useState(0);
  const [fly, setFly] = useState(false);
  const [entering, setEntering] = useState<number | null>(null);
  const [dx, setDx] = useState<number | null>(null);
  const drag = useRef<{ x: number; on: boolean } | null>(null);
  const busy = useRef(false);
  const ms = reduced() ? 0 : 300;
  const next = () => {
    if (busy.current || n < 2) return;
    busy.current = true; setDx(null); setFly(true);
    window.setTimeout(() => { setFly(false); setFront((f) => (f + 1) % n); busy.current = false; }, ms);
  };
  const prev = () => {
    if (busy.current || n < 2) return;
    busy.current = true; setDx(null);
    const p = (front - 1 + n) % n;
    setEntering(p); setFront(p);
    requestAnimationFrame(() => requestAnimationFrame(() => { setEntering(null); window.setTimeout(() => { busy.current = false; }, 350); }));
  };
  const pos = (i: number) => (i - front + n) % n;
  return (
    <section aria-label="Today and your numbers" className="anim-rise mb-2">
      <div className={`deck ${dx !== null ? 'grabbing' : ''}`} tabIndex={n > 1 ? 0 : -1} aria-roledescription="carousel"
        onKeyDown={(e) => { if (e.key === 'ArrowRight') next(); if (e.key === 'ArrowLeft') prev(); }}
        onPointerDown={(e) => { if (n > 1 && !busy.current) drag.current = { x: e.clientX, on: false }; }}
        onPointerMove={(e) => {
          const d = drag.current; if (!d) return;
          const x = e.clientX - d.x;
          if (!d.on) { if (Math.abs(x) < 8) return; d.on = true; e.currentTarget.setPointerCapture(e.pointerId); }
          setDx(x);
        }}
        onPointerUp={(e) => {
          const d = drag.current; drag.current = null; if (!d || !d.on) return;
          const x = e.clientX - d.x;
          if (x < -60) next(); else if (x > 60) prev(); else setDx(null);
        }}
        onPointerCancel={() => { drag.current = null; setDx(null); }}>
        {cards.map((c, i) => {
          const p = pos(i);
          const cls = p === 0 && fly ? 'fly-l' : entering === i ? 'from-l' : p === 0 && dx !== null ? 'drag' : '';
          return (
            <div key={c.id} data-pos={Math.min(p, 3)} className={`deck-card ${cls}`} aria-hidden={p !== 0} inert={p !== 0}
              style={p === 0 && dx !== null && !fly ? { transform: `translateX(${dx}px) rotate(${dx / 40}deg)` } : undefined}>
              {c.node(p === 0)}
            </div>
          );
        })}
      </div>
      {n > 1 && (
        <div className="deck-dots flex justify-center mt-8">
          {cards.map((c, i) => (
            <button key={c.id} type="button" aria-label={`Show ${c.label}`} aria-current={i === front} onClick={() => setFront(i)} className="cursor-pointer px-1 py-3"><span /></button>
          ))}
        </div>
      )}
    </section>
  );
}
