// iOS-style building blocks (design 2026-12-02-dashboard-ios-ui): navigation, grouped lists, collapsible sections,
// action sheets, alerts, toasts, the tab bar and a small Lucide-style icon set (2 px stroke, no emoji icons).
import { embedUrl, igLink } from './iglink';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { splash } from './splash.ts';
import { pressIntent } from './intent.ts';
import { prefetch, signOut } from './api.ts';
import { countFrames } from './live.ts';
import { createPortal } from 'react-dom';

// ---- routing ---------------------------------------------------------------------------------------------------
export function navigate(to: string) {
  window.history.pushState({}, '', to);
  window.dispatchEvent(new PopStateEvent('popstate'));
  window.scrollTo(0, 0);
}
export function Link({ to, children, className, label, intent }: { to: string; children: ReactNode; className?: string; label?: string; intent?: () => void }) {
  return <a href={to} aria-label={label} className={className} {...(intent ? pressIntent(intent, 0) : {})} onClick={(e) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); navigate(to); }}>{children}</a>;
}

// ---- icons -----------------------------------------------------------------------------------------------------
const PATHS: Record<string, string[]> = {
  'chevron-right': ['m9 18 6-6-6-6'],
  'chevron-down': ['m6 9 6 6 6-6'],
  'chevron-left': ['m15 18-6-6 6-6'],
  check: ['M20 6 9 17l-5-5'],
  external: ['M15 3h6v6', 'M10 14 21 3', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'],
  home: ['M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8', 'M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
  inbox: ['M22 12h-6l-2 3h-4l-2-3H2', 'M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z'],
  activity: ['M22 12h-4l-3 9L9 3l-3 9H2'],
  circleCheck: ['M21.801 10A10 10 0 1 1 17 3.335', 'm9 11 3 3L22 4'],
  circleX: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'm15 9-6 6', 'm9 9 6 6'],
  user: ['M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2', 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z'],
  phone: ['M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z'],
  message: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'],
  trash: ['M3 6h18', 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6', 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2', 'M10 11v6', 'M14 11v6'],
  pencil: ['M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z'],
  plus: ['M5 12h14', 'M12 5v14'],
  copy: ['M8 4h10a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', 'M4 16V4a2 2 0 0 1 2-2h10'],
  users: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M22 21v-2a4 4 0 0 0-3-3.87', 'M16 3.13a4 4 0 0 1 0 7.75'],
  search: ['m21 21-4.34-4.34', 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z'],
  link: ['M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71', 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71'],
  ban: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'm4.9 4.9 14.2 14.2'],
  'chevron-up': ['m18 15-6-6-6 6'],
  send: ['m22 2-7 20-4-9-9-4Z', 'M22 2 11 13'],
  crosshair: ['M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0', 'M22 12h-4', 'M6 12H2', 'M12 6V2', 'M12 22v-4'],
  clock: ['M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0', 'M12 6v6l4 2'],
  calendarClock: ['M21 7.5V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3.5', 'M16 2v4', 'M8 2v4', 'M3 10h5', 'M17.5 17.5 16 16.3V14', 'M10 16a6 6 0 1 0 12 0a6 6 0 1 0-12 0'],
  userPlus: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M19 8v6', 'M22 11h-6'],
  heart: ['M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z'],
  chat: ['M7.9 20A9 9 0 1 0 4 16.1L2 22Z'],
  reply: ['M20 18v-2a4 4 0 0 0-4-4H4', 'm9 17-5-5 5-5'],
  help: ['M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0', 'M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3', 'M12 17h.01'],
  templates: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z', 'M13 8H7', 'M17 12H7'],
  trendUp: ['M22 7l-8.5 8.5-5-5L2 17', 'M16 7h6v6'],
  trendDown: ['M22 17l-8.5-8.5-5 5L2 7', 'M16 17h6v-6'],
  minus: ['M5 12h14'],
  x: ['M18 6 6 18', 'm6 6 12 12'],
  play: ['M6 3l14 9-14 9z'],
  dots: ['M12 5h.01', 'M12 12h.01', 'M12 19h.01'],
  moon: ['M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z'],
  sun: ['M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z', 'M12 2v2', 'M12 20v2', 'm4.93 4.93 1.41 1.41', 'm17.66 17.66 1.41 1.41', 'M2 12h2', 'M20 12h2', 'm6.34 17.66-1.41 1.41', 'm19.07 4.93-1.41 1.41'],
  image: ['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M9 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4z', 'm21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21'],
  flame: ['M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z'],
  refresh: ['M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8', 'M21 3v5h-5', 'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16', 'M8 16H3v5'],
};
export function Icon({ name, className = 'w-5 h-5', label }: { name: keyof typeof PATHS | string; className?: string; label?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className}
      aria-hidden={label ? undefined : true} role={label ? 'img' : undefined} aria-label={label}>
      {(PATHS[name] || []).map((d, i) => <path key={i} d={d} />)}
    </svg>
  );
}

// ---- page chrome -----------------------------------------------------------------------------------------------
// CRM logo on its gray tile: a vector trace of Coach's logo artwork (public/logo.svg), sharp at any size.
export function Logo({ size = 40 }: { size?: number }) {
  return <img src="/logo.svg" alt="CRM" width={size} height={size} className="shrink-0 rounded-[10px] bg-brand-gray" style={{ width: size, height: size }} />;
}

// The CRM brand band at the top of every page (premium restyle 2026-12-09): her logo mark in yellow and white on warm
// ink, with a soft gold glow. Yellow is only ever a fill or text on ink (it is 1.4:1 on cream).
export function BrandBar({ children }: { children?: ReactNode }) {
  return (
    <div className="brand-bar pt-safe lg:hidden">
      <div className="px-safe flex items-center gap-3.5 pt-5 pb-6">
        <img src="/logo-mark.svg" alt="CRM" width={88} height={48} className="shrink-0 drop-shadow-[0_2px_10px_rgba(252,220,97,.25)]" style={{ width: 88, height: 48 }} />
        <span aria-hidden="true" className="w-px h-8 bg-brand/40" />
        <span className="disp text-[15px] font-extrabold tracking-[.32em] uppercase text-brand">Leads</span>
        {children && <span className="ml-auto min-w-0 text-right">{children}</span>}
        <ThemeIcon />
      </div>
    </div>
  );
}

export function LargeTitle({ title, sub, right }: { title: string; sub?: ReactNode; right?: ReactNode }) {
  return (
    <header>
      <BrandBar />
      <div className="px-safe flex items-end gap-2 pt-5 pb-4 lg:pt-9 lg:pb-5">
        <div className="min-w-0 flex-1">
          <h1 className="disp title-accent text-[44px] leading-[44px] lg:text-[34px] lg:leading-[36px] font-black">{title}</h1>
          {sub && <p className="text-[15px] lg:text-[14px] text-muted mt-2">{sub}</p>}
        </div>
        {right && <span className="shrink-0 flex items-center gap-1 pb-1">{right}</span>}
      </div>
    </header>
  );
}

export function NavBar({ back, title }: { back?: { to: string; label: string }; title: string }) {
  return (
    <header className="glass sticky top-0 z-20 pt-safe border-b border-line">
      <div className="relative h-11 flex items-center justify-center px-safe">
        {back && (
          <Link to={back.to} label={`Back to ${back.label}`} className="absolute left-1 top-0 h-11 min-w-11 pr-2 flex items-center text-ink font-medium pressable rounded-lg">
            <Icon name="chevron-left" className="w-6 h-6" /><span className="text-[17px]">{back.label}</span>
          </Link>
        )}
        <h1 className="text-[17px] font-semibold truncate max-w-[60%]">{title}</h1>
      </div>
    </header>
  );
}

// ---- people and markers (UI 2026-12-05) ----
const AVATAR = ['#fde2b8', '#d9ecdf', '#e6e0f5', '#dceaf7', '#fbd9dc', '#efe4c8'];
// The person's initial on a soft colour that stays the same for them (from the handle, or the name); with src, their
// profile picture over it (an expired picture just leaves the initial).
export const picSrc = (handle: string) => `/api/pic/${encodeURIComponent(handle)}`;
// ring (PC only, spec 2026-12-10 §9): an Instagram story ring - gradient for someone new to act on, grey once seen.
export function Avatar({ name, seed = name, size = 40, src, ring }: { name: string; seed?: string; size?: number; src?: string; ring?: 'new' | 'seen' }) {
  const [broken, setBroken] = useState(false);
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const ch = (name.replace(/^@/, '').match(/\p{L}|\d/u)?.[0] || '?').toUpperCase();
  const face = <span aria-hidden="true" className="disp relative overflow-hidden rounded-full grid place-items-center font-extrabold text-ink shrink-0 ring-2 ring-white shadow-[0_2px_8px_-2px_rgba(26,23,18,.25)]" style={{ width: size, height: size, fontSize: Math.round(size * 0.38), background: AVATAR[h % AVATAR.length] }}>
    {ch}
    {src && !broken && <img src={src} alt="" loading="lazy" onError={() => setBroken(true)} className="absolute inset-0 w-full h-full object-cover" />}
  </span>;
  return ring ? <span className={ring === 'new' ? 'story-ring' : 'story-seen'}>{face}</span> : face;
}
// Sleek status chips (2026-12-09): fixed 28 px height, bold 12 px, the icon a touch smaller so the word leads.
const PILL = { yellow: 'bg-brand text-ink', ink: 'bg-ink text-brand', red: 'bg-[#ffe7e9] text-[#b00012]', gray: 'bg-[#f4ecd8] text-[#4f4839]' };
export function Pill({ icon, tone = 'gray', children }: { icon?: string; tone?: keyof typeof PILL; children: ReactNode }) {
  return <span className={`inline-flex items-center gap-1 max-w-full h-7 px-2.5 rounded-full text-[12px] font-bold tracking-[.01em] whitespace-nowrap ${PILL[tone]}`}>{icon && <Icon name={icon} className="w-[13px] h-[13px] shrink-0" />}<span className="truncate">{children}</span></span>;
}

// ---- grouped lists ---------------------------------------------------------------------------------------------
export function Group({ header, footer, children, className = '' }: { header?: ReactNode; footer?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`mb-6 ${className}`}>
      {header && <h2 className="eyebrow px-4 pb-2">{header}</h2>}
      <div className="card overflow-hidden divide-y divide-line">{children}</div>
      {footer && <p className="px-4 pt-1.5 text-[13px] text-muted">{footer}</p>}
    </section>
  );
}

// onIntent: runs when a finger rests on the row (see intent.ts); used to start loading a card before the tap ends.
type RowProps = { title: ReactNode; subtitle?: ReactNode; detail?: ReactNode; onClick?: () => void; to?: string; href?: string; chevron?: boolean; tone?: 'default' | 'danger' | 'accent'; icon?: ReactNode; disabled?: boolean; label?: string; onIntent?: () => void; link?: { href: string; target?: string } };
export function Row({ title, subtitle, detail, onClick, to, href, chevron, tone = 'default', icon, disabled, label, onIntent, link }: RowProps) {
  const intentFn = useRef(onIntent);
  intentFn.current = onIntent;
  const intent = useRef<ReturnType<typeof pressIntent> | null>(null);
  if (onIntent && !intent.current) intent.current = pressIntent(() => intentFn.current?.());
  const color = tone === 'danger' ? 'text-danger' : 'text-ink';
  const body = (
    <>
      {icon && <span className="shrink-0 text-muted">{icon}</span>}
      <span className="min-w-0 flex-1 text-left">
        <span className={`block text-[16px] leading-[21px] lg:text-[15px] lg:leading-[20px] font-semibold truncate ${color}`}>{title}</span>
        {subtitle && <span className="block text-[13.5px] leading-[18px] lg:text-[13px] mt-px text-muted truncate">{subtitle}</span>}
      </span>
      {detail !== undefined && detail !== '' && <span className="shrink-0 text-[15px] lg:text-[14px] text-muted text-right max-w-[45%] truncate">{detail}</span>}
      {(chevron ?? !!(onClick || to)) && <Icon name="chevron-right" className="w-4 h-4 shrink-0 text-brand-gray" />}
    </>
  );
  const cls = `w-full min-h-[52px] lg:min-h-[46px] flex items-center gap-3.5 px-4 py-3 lg:py-2 ${onClick || to || href ? 'pressable row-hover cursor-pointer' : ''} disabled:opacity-40`;
  if (link || href) return <a {...(link || igLink(href!))} rel="noopener noreferrer" aria-label={label} className={cls} onClick={onClick}>{body}</a>;
  if (to) return <Link to={to} label={label} className={cls}>{body}</Link>;
  if (onClick) return <button type="button" aria-label={label} onClick={onClick} disabled={disabled} className={cls} {...(intent.current || {})}>{body}</button>;
  return <div className={cls}>{body}</div>;
}

// A section that opens and closes; its state is kept per phone (localStorage may be unavailable: then it just
// starts at its default).
function stored(key: string, dflt: boolean): boolean {
  try { const v = window.localStorage.getItem(key); return v === null ? dflt : v === '1'; } catch { return dflt; }
}
// icon: the section's tile (UI 2026-12-05); tone picks its glyph colour. 2026-12-09: every tile is warm ink with a
// coloured glyph (gym-app style), except `ink`, which flips to a yellow tile so two dark tiles never sit alike.
export const TILE = { red: 'bg-ink text-[#ff8a8f]', yellow: 'bg-ink text-brand', ink: 'bg-brand text-ink', green: 'bg-ink text-[#7ddc9b]', gray: 'bg-ink text-[#e3d9bf]' };
// scroll: the list shows about 8 people and scrolls inside the card (phone Today, Edgar 2026-12-11); at its top or bottom
// the swipe carries on to the page (no overscroll-contain, Edgar 2026-12-10).
export function Collapsible({ id, title, count, defaultOpen = false, note, icon, scroll, children, isOpen, onToggle }: { id: string; title: string; count: number; defaultOpen?: boolean; note?: string; icon?: { name: string; tone: keyof typeof TILE }; scroll?: boolean; children: ReactNode; isOpen?: boolean; onToggle?: () => void }) {
  const key = `crm.open.${id}`;
  const [own, setOwn] = useState(() => stored(key, defaultOpen));
  // isOpen + onToggle: the page keeps one list open at a time (Edgar 2026-12-11); otherwise each remembers its own.
  const open = isOpen ?? own;
  const toggle = onToggle ?? (() => { setOwn((o) => { try { window.localStorage.setItem(key, o ? '0' : '1'); } catch { /* private mode */ } return !o; }); });
  const panel = `panel-${id}`;
  return (
    <section className="mb-3.5">
      <div className="card overflow-hidden">
        <button type="button" onClick={toggle} aria-expanded={open} aria-controls={panel} className="w-full min-h-16 lg:min-h-[52px] flex items-center gap-3.5 px-4 py-3 lg:py-2.5 pressable row-hover cursor-pointer">
          {icon && <span className={`w-10 h-10 lg:w-8 lg:h-8 rounded-[13px] lg:rounded-[10px] grid place-items-center shrink-0 shadow-[inset_0_1px_0_rgba(255,255,255,.08)] ${TILE[icon.tone]}`}><Icon name={icon.name} className="w-5 h-5" /></span>}
          <span className="disp flex-1 min-w-0 text-left text-[17px] min-[390px]:text-[19px] lg:text-[16px] leading-[20px] min-[390px]:leading-[22px] lg:leading-[20px] font-extrabold uppercase tracking-[.02em] lg:tracking-[.03em]">{title}</span>
          <span className={`disp min-w-9 h-8 lg:min-w-8 lg:h-7 px-2.5 rounded-full grid place-items-center text-[18px] lg:text-[16px] font-extrabold ${count ? 'bg-brand text-ink' : 'bg-fill text-muted'}`}><CountUp value={count} /></span>
          <Icon name="chevron-up" className={`chev w-5 h-5 shrink-0 text-[#a39877] ${open ? '' : 'rotate-180'}`} />
        </button>
        <div id={panel} className="crm-collapse" data-open={open}>
          <div>
            {note && <p className="px-4 pb-3 -mt-0.5 text-[13px] leading-[18px] text-muted">{note}</p>}
            <div className={`border-t border-line divide-y divide-line ${scroll ? 'max-h-[524px] overflow-y-auto' : ''}`} inert={!open}>{children}</div>
          </div>
        </div>
      </div>
    </section>
  );
}

// ---- action sheet and alert ------------------------------------------------------------------------------------
// Keeps Tab inside an open dialog (accessibility audit 2026-12-13: it walked out to the page behind): past the last
// control back to the first, and Shift+Tab the other way round. Call it from the dialog's keydown handler.
export function trapTab(e: KeyboardEvent, root: HTMLElement | null) {
  if (e.key !== 'Tab' || !root) return;
  const f = [...root.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input, textarea, select, [tabindex]:not([tabindex="-1"])')]
    .filter((el) => el.offsetParent !== null);
  if (!f.length) return;
  const a = document.activeElement;
  const out = !root.contains(a) || a === root;
  if (e.shiftKey ? out || a === f[0] : (out && a !== root) || a === f[f.length - 1]) { e.preventDefault(); (e.shiftKey ? f[f.length - 1] : f[0]).focus(); }
}

function useDialog(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const t = window.setTimeout(() => ref.current?.querySelector<HTMLElement>('button, a, input, textarea')?.focus(), 30);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); else trapTab(e, ref.current); };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.clearTimeout(t); document.removeEventListener('keydown', onKey); document.body.style.overflow = overflow; prev?.focus?.(); };
  }, [open, onClose]);
  return ref;
}

export function Sheet({ open, onClose, title, message, children }: { open: boolean; onClose: () => void; title?: ReactNode; message?: ReactNode; children: ReactNode }) {
  const ref = useDialog(open, onClose);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50">
      <div className="anim-fade absolute inset-0 bg-black/35" onClick={onClose} aria-hidden="true" />
      <div ref={ref} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : 'Actions'} className="anim-sheet absolute inset-x-0 bottom-0 px-2 pb-safe">
        <div className="mx-auto max-w-lg pb-2">
          <div className="bg-white/95 rounded-[14px] overflow-y-auto overscroll-contain max-h-[calc(100dvh-170px)] divide-y divide-line">
            {(title || message) && (
              <div className="px-4 py-3 text-center">
                {title && <p className="text-[13px] font-semibold text-muted">{title}</p>}
                {message && <p className="text-[13px] text-muted mt-0.5">{message}</p>}
              </div>
            )}
            {children}
          </div>
          <button type="button" onClick={onClose} className="mt-2 w-full min-h-14 bg-white rounded-[14px] text-[17px] font-semibold pressable cursor-pointer">Cancel</button>
        </div>
      </div>
    </div>
  );
}
export function SheetButton({ onClick, tone = 'default', disabled, children, href }: { onClick?: () => void; tone?: 'default' | 'danger' | 'accent'; disabled?: boolean; children: ReactNode; href?: string }) {
  const color = tone === 'danger' ? 'text-danger' : 'text-ink';
  const cls = `w-full min-h-14 px-4 flex items-center justify-center gap-2 text-[17px] ${tone === 'accent' ? 'font-semibold' : ''} ${color} pressable cursor-pointer disabled:opacity-40 disabled:cursor-default`;
  if (href) return <a {...igLink(href)} rel="noopener noreferrer" className={cls} onClick={onClick}>{children}</a>;
  return <button type="button" onClick={onClick} disabled={disabled} className={cls}>{children}</button>;
}

export function Alert({ open, title, message, actions, onClose }: { open: boolean; title: string; message?: string; onClose: () => void; actions: { label: string; tone?: 'default' | 'danger' | 'bold'; onClick: () => void }[] }) {
  const ref = useDialog(open, onClose);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center px-10">
      <div className="anim-fade absolute inset-0 bg-black/35" aria-hidden="true" />
      <div ref={ref} role="alertdialog" aria-modal="true" aria-label={title} className="anim-pop relative w-full max-w-[290px] bg-white/95 rounded-[14px] overflow-hidden text-center">
        <div className="px-4 pt-5 pb-4">
          <p className="text-[17px] font-semibold">{title}</p>
          {message && <p className="text-[13px] mt-1">{message}</p>}
        </div>
        <div className={`border-t border-line ${actions.length === 2 ? 'grid grid-cols-2 divide-x divide-line' : 'divide-y divide-line'}`}>
          {actions.map((a) => (
            <button key={a.label} type="button" onClick={a.onClick} className={`min-h-11 px-2 text-[17px] pressable cursor-pointer ${a.tone === 'danger' ? 'text-danger' : 'text-ink'} ${a.tone === 'bold' || a.tone === 'danger' ? 'font-semibold' : ''}`}>{a.label}</button>
          ))}
        </div>
      </div>
    </div>
  );
}

// ---- toast -----------------------------------------------------------------------------------------------------
type ToastAction = { label: string; onClick: () => void };
type ToastT = { text: string; tone: 'ok' | 'bad'; action?: ToastAction } | null;
const ToastCtx = createContext<(text: string, tone?: 'ok' | 'bad', action?: ToastAction) => void>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [t, setT] = useState<ToastT>(null);
  const timer = useRef<number>(0);
  // action: one button on the toast (an Undo, Edgar 2026-12-11), which stays 6 s so there is time to press it.
  const show = useCallback((text: string, tone: 'ok' | 'bad' = 'ok', action?: ToastAction) => {
    setT({ text, tone, action });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setT(null), action ? 6000 : tone === 'bad' ? 5000 : 2600);
  }, []);
  return (
    <ToastCtx.Provider value={show}>
      {children}
      <div aria-live="polite" role="status" className="fixed left-1/2 z-[70] pointer-events-none" style={{ top: 'calc(env(safe-area-inset-top) + 10px)', transform: 'translateX(-50%)' }}>
        {t && (
          <div key={t.text} className={`anim-toast flex items-center gap-2 px-4 py-2.5 rounded-full shadow-lg text-[15px] font-medium max-w-[90vw] ${t.tone === 'ok' ? 'bg-ink text-white' : 'bg-danger text-white'}`}>
            <Icon name={t.tone === 'ok' ? 'check' : 'circleX'} className="w-4 h-4 shrink-0" />
            <span className="truncate">{t.text}</span>
            {t.action && (
              <button type="button" onClick={() => { const a = t.action!; setT(null); a.onClick(); }}
                className="pointer-events-auto shrink-0 -my-1 ml-1 min-h-9 px-3 rounded-full bg-brand text-ink text-[14px] font-bold cursor-pointer">{t.action.label}</button>
            )}
          </div>
        )}
      </div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

// ---- tab bar (admin) -------------------------------------------------------------------------------------------
export type NavItem = { to: string; label: string; icon: string; match: (p: string) => boolean; prefetch?: string[] };
export function TabBar({ items, path }: { items: NavItem[]; path: string }) {
  return (
    <nav aria-label="Pages" className="lg:hidden fixed inset-x-3 z-30 mx-auto max-w-lg rounded-[24px] bg-ink/95 shadow-[0_12px_30px_rgba(0,0,0,.25)]" style={{ bottom: 'calc(env(safe-area-inset-bottom) + 10px)' }}>
      <div className="grid" style={{ gridTemplateColumns: `repeat(${items.length}, 1fr)` }}>
        {items.map((it) => {
          const on = it.match(path);
          return (
            // A finger on a tab starts loading its page (switching tabs never waits, 2026-12-09).
            <Link key={it.to} to={it.to} intent={it.prefetch && (() => it.prefetch!.forEach(prefetch))} className={`tab-item relative h-16 flex flex-col items-center justify-center gap-1 text-[11px] font-semibold ${on ? 'text-brand' : 'text-[#a1a1a6]'}`}>
              <span aria-hidden="true" className={`tab-pill grid place-items-center w-14 h-8 rounded-full ${on ? 'bg-brand text-ink' : ''}`}><Icon name={it.icon} className="w-[21px] h-[21px]" /></span>
              <span aria-current={on ? 'page' : undefined}>{it.label}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

// True on a PC-sized screen (the `lg` breakpoint), for the few layouts that differ in structure, not just style.
const WIDE = '(min-width: 1024px)';
export function useWide(): boolean {
  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches);
  useEffect(() => { const m = window.matchMedia(WIDE); const f = () => setWide(m.matches); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, []);
  return wide;
}

// A number that counts to its new value when it changes (PC only, ~600 ms, one animation frame loop; phones and
// reduced motion just show the new value).
export function CountUp({ value }: { value: number }) {
  const wide = useWide();
  const [shown, setShown] = useState(value);
  const prev = useRef(value);
  useEffect(() => {
    const from = prev.current;
    prev.current = value;
    if (!wide || from === value || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setShown(value); return; }
    const f = countFrames(from, value, 600);
    const t0 = performance.now();
    let id = 0;
    const step = (now: number) => { setShown(Math.round(f(now - t0))); if (now - t0 < 600) id = requestAnimationFrame(step); };
    id = requestAnimationFrame(step);
    return () => cancelAnimationFrame(id);
  }, [value, wide]);
  return <>{wide ? shown : value}</>; // phones: the new number in the same paint, as before
}

// A post's picture (PC, 2026-12-10): the Worker's /api/postpic over a dark tile; a missing or expired picture leaves the
// tile. `children` draws on top (type label, hover numbers).
// className must position it (relative or absolute): the picture fills it.
export function PostThumb({ shortcode, thumb, label, className = 'relative', children }: { shortcode: string; thumb?: boolean; label: string; className?: string; children?: ReactNode }) {
  const [broken, setBroken] = useState(false);
  return (
    <span role="img" aria-label={label} className={`block overflow-hidden bg-ink ${className}`}>
      {thumb !== false && !broken ? <img src={`/api/postpic/${encodeURIComponent(shortcode)}`} alt="" loading="lazy" onError={() => setBroken(true)} className="absolute inset-0 w-full h-full object-cover" />
        // No stored picture (yet): Instagram's own embed, cropped to the picture, instead of a black tile.
        : <iframe src={embedUrl(shortcode)} title="" aria-hidden="true" tabIndex={-1} loading="lazy" scrolling="no" className="absolute inset-x-0 w-full border-0 pointer-events-none" style={{ top: -54, height: 'calc(100% + 374px)' }} />}
      {children}
    </span>
  );
}

// A panel that slides in from the right (PC), over a light scrim; Esc or the scrim closes it.
export function SidePanel({ open, onClose, label, children }: { open: boolean; onClose: () => void; label: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const t = window.setTimeout(() => ref.current?.querySelector<HTMLElement>('button')?.focus(), 30);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); else trapTab(e, ref.current); };
    document.addEventListener('keydown', onKey);
    return () => { window.clearTimeout(t); document.removeEventListener('keydown', onKey); prev?.focus?.(); };
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-40">
      <div className="absolute inset-0 bg-black/10 anim-fade" onClick={onClose} aria-hidden="true" />
      <div ref={ref} role="dialog" aria-modal="true" aria-label={label} className="side-panel absolute inset-y-0 right-0 w-[460px] max-w-full overflow-y-auto bg-page rounded-l-[20px] shadow-2xl p-5">
        <button type="button" onClick={onClose} aria-label="Close" className="absolute top-1.5 right-1.5 z-10 w-11 h-11 rounded-full flex items-center justify-center text-ink pressable cursor-pointer"><Icon name="x" className="w-6 h-6" /></button>
        <div className="pt-10">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

// ---- sidebar (desktop, 2026-12-10) -------------------------------------------------------------------------------
// The PC's navigation (>= 1024 px; the tab bar on smaller screens): the same items, the CRM mark, a live dot by the
// last update and Sign out. A yellow pill slides to the active item.
const NAV_H = 44;
// Dark mode (Edgar 2026-12-11): PC and phone, saved on this device.
const THEME_KEY = 'crm.theme';
try { if (localStorage.getItem(THEME_KEY) === 'dark') document.documentElement.classList.add('dark'); } catch { /* private mode */ }
function useTheme(): [boolean, () => void] {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  const flip = () => { const d = !dark; setDark(d); document.documentElement.classList.toggle('dark', d); try { localStorage.setItem(THEME_KEY, d ? 'dark' : 'light'); } catch { /* private mode */ } };
  return [dark, flip];
}
// Phone (Edgar 2026-12-11): the icon only, in the top bar.
function ThemeIcon() {
  const [dark, flip] = useTheme();
  return (
    <button type="button" onClick={flip} aria-label={dark ? 'Dark mode on. Switch to light mode' : 'Light mode on. Switch to dark mode'}
      className="ml-auto w-11 h-11 -mr-2 rounded-full grid place-items-center text-brand cursor-pointer active:bg-white/10">
      <Icon name={dark ? 'moon' : 'sun'} className="w-[22px] h-[22px]" />
    </button>
  );
}
function ThemeToggle() {
  const [dark, flip] = useTheme();
  return (
    <button type="button" role="switch" aria-checked={dark} onClick={flip} className="nav-item w-full flex items-center gap-3 h-10 px-1 rounded-[10px] text-[13px] font-semibold text-[#cfc6b0] cursor-pointer">
      <Icon name={dark ? 'moon' : 'sun'} className="w-4 h-4 shrink-0" /><span className="flex-1 text-left">{dark ? 'Dark mode' : 'Light mode'}</span>
      <span aria-hidden="true" className={`shrink-0 inline-flex items-center w-9 h-5 p-0.5 rounded-full transition-colors ${dark ? 'bg-brand' : 'bg-white/25'}`}><span className={`block w-4 h-4 rounded-full bg-[#fff] shadow transition-transform ${dark ? 'translate-x-4' : 'translate-x-0'}`} /></span>
    </button>
  );
}
export function Sidebar({ items, path, syncedAt, stale }: { items: NavItem[]; path: string; syncedAt?: string; stale?: boolean }) {
  const at = items.findIndex((it) => it.match(path));
  return (
    <nav aria-label="Pages" className="sidebar hidden lg:flex fixed inset-y-0 left-0 z-30 w-[232px] flex-col px-4 pt-7 pb-5 text-white">
      <div className="flex items-center gap-3 px-2 pb-8">
        <img src="/logo-mark.svg" alt="CRM" width={70} height={38} className="shrink-0 drop-shadow-[0_2px_10px_rgba(252,220,97,.25)]" style={{ width: 70, height: 38 }} />
        <span aria-hidden="true" className="w-px h-6 bg-brand/40" />
        <span className="disp text-[13px] font-extrabold tracking-[.32em] uppercase text-brand">Leads</span>
      </div>
      <div className="relative">
        {at >= 0 && <span aria-hidden="true" className="nav-pill absolute inset-x-0 top-0 rounded-[12px] bg-brand" style={{ height: NAV_H, transform: `translateY(${at * NAV_H}px)` }} />}
        {items.map((it, i) => (
          <Link key={it.to} to={it.to} intent={it.prefetch && (() => it.prefetch!.forEach(prefetch))}
            className={`nav-item relative flex items-center gap-3 px-3 rounded-[12px] text-[14px] font-semibold ${i === at ? 'text-ink' : 'text-[#cfc6b0]'}`}>
            <span className="flex items-center gap-3 w-full" style={{ height: NAV_H }} aria-current={i === at ? 'page' : undefined}
              onMouseEnter={() => it.prefetch?.forEach(prefetch)}>
              <Icon name={it.icon} className="w-[19px] h-[19px] shrink-0" />{it.label}
            </span>
          </Link>
        ))}
      </div>
      <div className="mt-auto space-y-3 px-2">
        {syncedAt !== undefined && (
          <p className="flex items-center gap-2 text-[12px] text-[#b9b09a]">
            <span aria-hidden="true" className={`live-dot w-2 h-2 rounded-full ${stale ? 'bg-brand-gray' : 'bg-[#7ddc9b] on'}`} />
            <span>{stale ? 'Out of date' : 'Live'} · updated {syncedAt ? niceDate(syncedAt) : 'unknown'}</span>
          </p>
        )}
        <ThemeToggle />
        <button type="button" onClick={signOut} className="nav-item w-full flex items-center gap-3 h-10 px-1 rounded-[10px] text-[13px] font-semibold text-[#cfc6b0]">
          <Icon name="chevron-left" className="w-4 h-4" />Sign out
        </button>
      </div>
    </nav>
  );
}

// ---- misc ------------------------------------------------------------------------------------------------------
export function Banner({ tone, children }: { tone: 'warn' | 'bad'; children: ReactNode }) {
  const c = tone === 'bad' ? 'bg-[#fff0f1] text-[#8a000d]' : 'bg-brand-soft text-ink';
  return <div role="status" className={`rounded-[var(--radius-group)] px-4 py-3 text-[15px] mb-4 ${c}`}>{children}</div>;
}
// The small logo loader (design 2026-12-03-dashboard-logo-loading): the logo on its gray tile, breathing; it fades in
// only after 300 ms so quick loads never flicker. Screen readers hear "Loading".
export function MiniLoader({ className = '' }: { className?: string }) {
  return (
    <div role="status" className={`mini-loader flex justify-center ${className}`}>
      <span className="mini-loader-tile"><img src="/logo-mark.svg" alt="" width={56} height={31} /><span className="mini-loader-shine" /></span>
      <span className="sr-only">Loading</span>
    </div>
  );
}
// A page still fetching. While the opening splash is up it is covered, and it is how the splash knows to wait.
export function Loading() {
  useEffect(() => { splash.loaderOn(); return () => splash.loaderOff(); }, []);
  return <div className="px-safe pt-safe min-h-[60vh] flex items-center justify-center"><MiniLoader /></div>;
}

// A list row that swipes left to reveal a red trash button (iOS Mail style), and, when onRight is given, right to
// reveal a green "Sent" button (New followers, 2026-12-09). Horizontal drags over 10 px take over from scrolling;
// past 60 px the row stays open on that side. Tapping the row while open just closes it. One row open at a time (the
// parent passes `open` / `onOpen`).
export type SwipeSide = false | 'l' | 'r';
export function SwipeRow({ children, open, onOpen, onDelete, onRight, label }: { children: ReactNode; open: SwipeSide; onOpen: (o: SwipeSide) => void; onDelete: () => void; onRight?: () => void; label: string }) {
  const W = 84;
  const [dx, setDx] = useState<number | null>(null);
  const [menu, setMenu] = useState(false);
  // The live drag position is kept in the ref too: touch events can arrive faster than React re-renders.
  const st = useRef<{ x: number; y: number; lock: '' | 'x' | 'y'; dx: number | null } | null>(null);
  const base = open === 'l' ? -W : open === 'r' && onRight ? W : 0;
  const onStart = (e: React.TouchEvent) => { st.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, lock: '', dx: null }; };
  const onMove = (e: React.TouchEvent) => {
    const s = st.current; if (!s) return;
    const mx = e.touches[0].clientX - s.x; const my = e.touches[0].clientY - s.y;
    if (!s.lock) { if (Math.abs(mx) > 10 && Math.abs(mx) > Math.abs(my)) s.lock = 'x'; else if (Math.abs(my) > 10) s.lock = 'y'; }
    if (s.lock === 'x') { s.dx = Math.min(onRight ? W + 30 : 0, Math.max(-W - 30, base + mx)); setDx(s.dx); }
  };
  const onEnd = () => {
    const s = st.current;
    if (s && s.lock === 'x' && s.dx !== null) onOpen(s.dx < -60 ? 'l' : s.dx > 60 && onRight ? 'r' : false);
    st.current = null; setDx(null);
  };
  const x = dx ?? base;
  return (
    <div className="swipe-row relative overflow-hidden">
      {onRight && (
        <button type="button" onClick={onRight} aria-label={`Welcome already sent to ${label}`} tabIndex={open === 'r' ? 0 : -1} hidden={x <= 0}
          className="absolute inset-y-0 left-0 flex flex-col items-center justify-center gap-0.5 bg-ok text-white text-[12px] font-semibold cursor-pointer" style={{ width: W }}>
          <Icon name="circleCheck" className="w-5 h-5" />Sent
        </button>
      )}
      <button type="button" onClick={onDelete} aria-label={`Exclude ${label}`} tabIndex={open === 'l' ? 0 : -1} hidden={x >= 0}
        className="absolute inset-y-0 right-0 flex flex-col items-center justify-center gap-0.5 bg-danger text-white text-[12px] font-medium cursor-pointer" style={{ width: W }}>
        <Icon name="trash" className="w-5 h-5" />Exclude
      </button>
      <div className="relative bg-white" style={{ transform: `translateX(${x}px)`, transition: dx === null ? 'transform 220ms ease-out' : 'none' }}
        onTouchStart={onStart} onTouchMove={onMove} onTouchEnd={onEnd} onClickCapture={(e) => { if (open) { e.preventDefault(); e.stopPropagation(); onOpen(false); } }}>
        <div className="pr-9">{children}</div>
        {/* Edgar 2026-12-11: the row's actions behind the three dots, on every row, phone and PC (the swipe stays). */}
        <button type="button" onClick={() => setMenu(true)} aria-label={`More for ${label}`} aria-haspopup="dialog"
          className="absolute right-1 top-1/2 -translate-y-1/2 w-10 h-11 rounded-full grid place-items-center text-muted hover:text-ink hover:bg-fill cursor-pointer">
          <Icon name="dots" className="w-5 h-5 [stroke-width:3]" />
        </button>
      </div>
      <Sheet open={menu} onClose={() => setMenu(false)} title={label}>
        {onRight && <SheetButton onClick={() => { setMenu(false); onRight(); }}><Icon name="circleCheck" className="w-5 h-5 text-ok" />Welcome already sent</SheetButton>}
        <SheetButton tone="danger" onClick={() => { setMenu(false); onDelete(); }}><Icon name="trash" className="w-5 h-5" />Exclude</SheetButton>
      </Sheet>
    </div>
  );
}
// 'yyyy-mm-dd[ hh:mm]' -> 'Mon 30 Nov[, 12:00]' (the date is already Dublin time; formatted with UTC getters).
export function niceDate(s: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}))?/.exec(s || '');
  if (!m) return s || '';
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  const day = d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  return m[4] ? `${day}, ${m[4]}:${m[5]}` : day;
}
