// Her content (Edgar 2026-12-09): every record sits on a picture card. The picture is in the middle; swipe left for the
// post's own numbers, swipe right for the outbound side (its Killshot / the Welcome DM, their numbers and messages).
// The picture is Instagram's public embed page with its 54 px header cropped off and taps passed through, so a swipe
// moves the cards. No token, no API call; an embed loads only near the screen.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { PostCard } from '../api.ts';
import { Icon, niceDate } from '../ui.tsx';
import { embedUrl } from '../iglink.ts';

export const PAGE = 4;
const EMBED_HEADER = 54; // measured 2026-12-09: Instagram's embed header; the picture starts right below it
const v = (x: number | null) => (x === null ? '–' : x >= 10000 ? `${(x / 1000).toFixed(x >= 100000 ? 0 : 1)}k` : String(x));
const TYPE: Record<string, string> = { VIDEO: 'Reel', CAROUSEL_ALBUM: 'Carousel', IMAGE: 'Photo' };
export const typeOf = (p: PostCard) => TYPE[p.media_type] || 'Post';
export const titleOf = (p: PostCard) => (p.caption || '').split('\n')[0].trim() || `${typeOf(p)} from ${niceDate(p.posted_at)}`;

// A row of same-size slides, opening on `start` (Edgar 2026-12-09: smooth, one card per swipe). One handler moves the
// cards: the row follows the finger sideways and settles on the next card on release (a quick flick is enough);
// up-and-down stays the browser's (touch-action: pan-y), so the outbound side still scrolls. No native side-scroll,
// which fought the finger before (the shake, and a swipe that skipped a card). Fingers are read with touch events:
// iPhone Safari cancels pointer events once a swipe starts on the scrolling outbound side, touch events keep coming.
// A swipe outward on an end card (nothing further that way) goes back to the picture.
export function Carousel({ slides, start, labels }: { slides: ReactNode[]; start: number; labels: string[] }) {
  const n = slides.length;
  const [i, setI] = useState(start);
  const [dx, setDx] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; t: number; lock: '' | 'x' | 'y'; dx: number } | null>(null);
  const moved = useRef(false);
  const go = (k: number) => setI(Math.max(0, Math.min(n - 1, k)));
  const at = useRef(i);
  at.current = i;
  const down = (id: number, x: number, y: number) => { drag.current = { id, x, y, t: performance.now(), lock: '', dx: 0 }; moved.current = false; };
  const move = (id: number, x: number, y: number) => {
    const d = drag.current; if (!d || d.id !== id) return;
    const mx = x - d.x; const my = y - d.y;
    if (!d.lock) {
      if (Math.abs(mx) > 8 && Math.abs(mx) > Math.abs(my)) { d.lock = 'x'; d.x = x; d.t = performance.now(); moved.current = true; }
      else if (Math.abs(my) > 8) d.lock = 'y';
      return;
    }
    if (d.lock !== 'x') return;
    const k = at.current;
    const edge = (k === 0 && mx > 0) || (k === n - 1 && mx < 0);
    d.dx = edge ? mx / 3 : mx; // a soft pull at either end
    setDx(d.dx);
  };
  const up = (id: number) => {
    const d = drag.current; if (!d || d.id !== id) return;
    drag.current = null;
    if (d.lock !== 'x') { setDx(null); return; }
    const w = box.current?.clientWidth || 1;
    const k = at.current;
    const fast = Math.abs(d.dx) > 20 && performance.now() - d.t < 250;
    const dir = d.dx < -w * 0.2 || (fast && d.dx < 0) ? 1 : d.dx > w * 0.2 || (fast && d.dx > 0) ? -1 : 0;
    // an end card swiped outward (pulled at a third) goes back to the picture
    const pulled = (k === 0 && d.dx > 20) || (k === n - 1 && d.dx < -20);
    if (pulled && k !== start) go(start);
    else if (dir) go(k + dir);
    setDx(null);
  };
  useEffect(() => {
    const el = box.current; if (!el) return;
    const ts = (e: TouchEvent) => { const t = e.changedTouches[0]; down(t.identifier, t.clientX, t.clientY); };
    const tm = (e: TouchEvent) => { const t = [...e.changedTouches].find((x) => x.identifier === drag.current?.id); if (t) move(t.identifier, t.clientX, t.clientY); };
    const te = (e: TouchEvent) => { const t = [...e.changedTouches].find((x) => x.identifier === drag.current?.id); if (t) up(t.identifier); };
    el.addEventListener('touchstart', ts, { passive: true }); el.addEventListener('touchmove', tm, { passive: true });
    el.addEventListener('touchend', te); el.addEventListener('touchcancel', te);
    return () => { el.removeEventListener('touchstart', ts); el.removeEventListener('touchmove', tm); el.removeEventListener('touchend', te); el.removeEventListener('touchcancel', te); };
  });
  // A mouse (computer) drags the same way.
  const onDown = (e: React.PointerEvent) => { if (e.pointerType === 'mouse' && e.button === 0) { down(-1, e.clientX, e.clientY); box.current?.setPointerCapture(e.pointerId); } };
  const onMove = (e: React.PointerEvent) => { if (e.pointerType === 'mouse') move(-1, e.clientX, e.clientY); };
  const onUp = (e: React.PointerEvent) => { if (e.pointerType === 'mouse') up(-1); };
  return (
    <div className="relative">
      <div ref={box} aria-roledescription="carousel" className="overflow-hidden select-none" style={{ touchAction: 'pan-y' }}
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
        onClickCapture={(e) => { if (moved.current) { e.preventDefault(); e.stopPropagation(); moved.current = false; } }}
        onKeyDown={(e) => { if (e.key === 'ArrowRight') go(i + 1); if (e.key === 'ArrowLeft') go(i - 1); }}>
        <div className="flex will-change-transform" style={{ transform: `translateX(calc(${-i * 100}% + ${dx ?? 0}px))`, transition: dx === null ? 'transform 340ms cubic-bezier(.22, .8, .2, 1)' : 'none' }}>
          {/* Each slide is at least 4:5 (the spacer) and grows with its content; the row takes the tallest, so the outbound
              side never needs a scroll of its own (an inner scroll kept the page from scrolling on iPhone). */}
          {slides.map((s, k) => <div key={k} className="relative shrink-0 w-full grid *:[grid-area:1/1] overflow-hidden" aria-hidden={i !== k} inert={i !== k}><div aria-hidden="true" className="aspect-[4/5]" />{s}</div>)}
        </div>
      </div>
      {i === start && start > 0 && <Chip side="l" onClick={() => go(start - 1)}>{labels[start - 1]}</Chip>}
      {i === start && start < n - 1 && <Chip side="r" onClick={() => go(start + 1)}>{labels[start + 1]}</Chip>}
      {i !== start && <button type="button" onClick={() => go(start)} className="absolute bottom-2.5 right-3 h-7 px-2.5 rounded-full bg-ink/85 text-white text-[12px] font-bold flex items-center gap-1 cursor-pointer"><Icon name="image" className="w-3.5 h-3.5" />Post</button>}
      <div className="absolute bottom-2.5 inset-x-0 flex justify-center gap-1 pointer-events-none">
        {slides.map((_, k) => (
          <button key={k} type="button" onClick={() => go(k)} aria-label={`Show ${labels[k]}`} aria-current={i === k} className="p-1 cursor-pointer pointer-events-auto">
            <span className={`block h-[7px] rounded-full transition-all duration-300 shadow ${i === k ? 'w-5 bg-brand' : 'w-[7px] bg-white/70'}`} />
          </button>
        ))}
      </div>
    </div>
  );
}
function Chip({ side, onClick, children }: { side: 'l' | 'r'; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className={`absolute top-3 ${side === 'l' ? 'left-3 pl-1.5 pr-2.5 bg-ink/85 text-white' : 'right-3 pl-2.5 pr-1.5 bg-brand text-ink'} h-7 rounded-full text-[12px] font-bold flex items-center gap-0.5 cursor-pointer shadow`}>
      {side === 'l' && <Icon name="chevron-left" className="w-3.5 h-3.5" />}{children}{side === 'r' && <Icon name="chevron-right" className="w-3.5 h-3.5" />}
    </button>
  );
}

export function Thumb({ p }: { p: PostCard }) {
  return (
    <div className="absolute inset-0 bg-ink" role="img" aria-label={`${typeOf(p)} from ${niceDate(p.posted_at)}`}>
      <div className="absolute inset-x-0 top-0 aspect-[4/5] overflow-hidden">
      <iframe src={embedUrl(p.shortcode)} title="" aria-hidden="true" tabIndex={-1} loading="lazy" scrolling="no"
        className="absolute inset-x-0 w-full border-0 pointer-events-none" style={{ top: -EMBED_HEADER, height: `calc(100% + ${EMBED_HEADER + 320}px)` }} />
      </div>
      <span className="absolute bottom-2.5 left-3 h-7 px-2.5 rounded-full bg-ink/80 text-white text-[12px] font-bold flex items-center gap-1">
        {p.media_type === 'VIDEO' && <Icon name="play" className="w-3 h-3" />}{typeOf(p)}
      </span>
    </div>
  );
}
// The Welcome DM has no post: her CRM mark stands in for the picture.
export function BrandThumb() {
  return (
    <div className="absolute inset-0">
      <div className="brand-bar !rounded-none h-full grid place-items-center text-center px-6">
      <div>
        <img src="/logo-mark.svg" alt="" width={176} height={96} className="mx-auto drop-shadow-[0_4px_18px_rgba(252,220,97,.3)]" />
        <p className="disp text-[30px] leading-[32px] font-extrabold uppercase text-brand mt-6">Welcome DM</p>
        <p className="text-[14px] text-[#e3d9bf] mt-1">For every new follower</p>
      </div>
      </div>
    </div>
  );
}
export function PostStats({ p }: { p: PostCard }) {
  const tiles: [string, number | null][] = [['Views', p.views], ['Reach', p.reach], ['Likes', p.likes], ['Comments', p.comments], ['Saves', p.saves], ['Shares', p.shares]];
  return (
    <div className="absolute inset-0 bg-ink text-white px-5 pt-5 pb-11 flex flex-col">
      <p className="text-[11.5px] font-bold uppercase tracking-[.14em] text-brand">Post stats</p>
      <h3 className="disp text-[26px] leading-[28px] font-extrabold uppercase mt-1 line-clamp-2">{titleOf(p)}</h3>
      <div className="mt-auto grid grid-cols-2 gap-2">
        {tiles.map(([label, x]) => (
          <div key={label} className="rounded-2xl bg-[#2b261e] ring-1 ring-inset ring-white/[.06] px-3.5 py-3">
            <b className={`disp block text-[30px] leading-none font-extrabold ${x === null ? 'text-[#8a8170]' : 'text-brand'}`}>{v(x)}</b>
            <small className="block mt-1 text-[11px] font-bold uppercase tracking-[.08em] text-[#cfc5ab]">{label}</small>
          </div>
        ))}
      </div>
      <p className="text-[12px] text-[#cfc5ab] mt-3">{p.metrics_updated_at ? `From Instagram, ${niceDate(p.metrics_updated_at)}` : 'Numbers come with the 6am post update.'}</p>
    </div>
  );
}
