// iOS-style building blocks (design 2026-12-02-dashboard-ios-ui): navigation, grouped lists, collapsible sections,
// action sheets, alerts, toasts, the tab bar and a small Lucide-style icon set (2 px stroke, no emoji icons).
import { igLink } from './iglink';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { splash } from './splash.ts';
import { pressIntent } from './intent.ts';
import { prefetch } from './api.ts';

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
    <div className="brand-bar pt-safe">
      <div className="px-safe flex items-center gap-3.5 pt-5 pb-6">
        <img src="/logo-mark.svg" alt="CRM" width={88} height={48} className="shrink-0 drop-shadow-[0_2px_10px_rgba(252,220,97,.25)]" style={{ width: 88, height: 48 }} />
        <span aria-hidden="true" className="w-px h-8 bg-brand/40" />
        <span className="disp text-[15px] font-extrabold tracking-[.32em] uppercase text-brand">Leads</span>
        {children && <span className="ml-auto min-w-0 text-right">{children}</span>}
      </div>
    </div>
  );
}

export function LargeTitle({ title, sub, right }: { title: string; sub?: ReactNode; right?: ReactNode }) {
  return (
    <header>
      <BrandBar />
      <div className="px-safe flex items-end gap-2 pt-5 pb-4">
        <div className="min-w-0 flex-1">
          <h1 className="disp title-accent text-[44px] leading-[44px] font-black">{title}</h1>
          {sub && <p className="text-[15px] text-muted mt-2">{sub}</p>}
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
// The person's initial on a soft colour that stays the same for them (from the handle, or the name).
export function Avatar({ name, seed = name, size = 40 }: { name: string; seed?: string; size?: number }) {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const ch = (name.replace(/^@/, '').match(/\p{L}|\d/u)?.[0] || '?').toUpperCase();
  return <span aria-hidden="true" className="disp rounded-full grid place-items-center font-extrabold text-ink shrink-0 ring-2 ring-white shadow-[0_2px_8px_-2px_rgba(26,23,18,.25)]" style={{ width: size, height: size, fontSize: Math.round(size * 0.38), background: AVATAR[h % AVATAR.length] }}>{ch}</span>;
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
type RowProps = { title: ReactNode; subtitle?: ReactNode; detail?: ReactNode; onClick?: () => void; to?: string; href?: string; chevron?: boolean; tone?: 'default' | 'danger' | 'accent'; icon?: ReactNode; disabled?: boolean; label?: string; onIntent?: () => void };
export function Row({ title, subtitle, detail, onClick, to, href, chevron, tone = 'default', icon, disabled, label, onIntent }: RowProps) {
  const intentFn = useRef(onIntent);
  intentFn.current = onIntent;
  const intent = useRef<ReturnType<typeof pressIntent> | null>(null);
  if (onIntent && !intent.current) intent.current = pressIntent(() => intentFn.current?.());
  const color = tone === 'danger' ? 'text-danger' : 'text-ink';
  const body = (
    <>
      {icon && <span className="shrink-0 text-muted">{icon}</span>}
      <span className="min-w-0 flex-1 text-left">
        <span className={`block text-[16px] leading-[21px] font-semibold truncate ${color}`}>{title}</span>
        {subtitle && <span className="block text-[13.5px] leading-[18px] mt-px text-muted truncate">{subtitle}</span>}
      </span>
      {detail !== undefined && detail !== '' && <span className="shrink-0 text-[15px] text-muted text-right max-w-[45%] truncate">{detail}</span>}
      {(chevron ?? !!(onClick || to)) && <Icon name="chevron-right" className="w-4 h-4 shrink-0 text-brand-gray" />}
    </>
  );
  const cls = `w-full min-h-[52px] flex items-center gap-3.5 px-4 py-3 ${onClick || to || href ? 'pressable cursor-pointer' : ''} disabled:opacity-40`;
  if (href) return <a {...igLink(href)} rel="noopener noreferrer" aria-label={label} className={cls} onClick={onClick}>{body}</a>;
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
const TILE = { red: 'bg-ink text-[#ff8a8f]', yellow: 'bg-ink text-brand', ink: 'bg-brand text-ink', green: 'bg-ink text-[#7ddc9b]', gray: 'bg-ink text-[#e3d9bf]' };
export function Collapsible({ id, title, count, defaultOpen = false, note, icon, children }: { id: string; title: string; count: number; defaultOpen?: boolean; note?: string; icon?: { name: string; tone: keyof typeof TILE }; children: ReactNode }) {
  const key = `crm.open.${id}`;
  const [open, setOpen] = useState(() => stored(key, defaultOpen));
  const toggle = () => { setOpen((o) => { try { window.localStorage.setItem(key, o ? '0' : '1'); } catch { /* private mode */ } return !o; }); };
  const panel = `panel-${id}`;
  return (
    <section className="mb-3.5">
      <div className="card overflow-hidden">
        <button type="button" onClick={toggle} aria-expanded={open} aria-controls={panel} className="w-full min-h-16 flex items-center gap-3.5 px-4 py-3 pressable cursor-pointer">
          {icon && <span className={`w-10 h-10 rounded-[13px] grid place-items-center shrink-0 shadow-[inset_0_1px_0_rgba(255,255,255,.08)] ${TILE[icon.tone]}`}><Icon name={icon.name} className="w-5 h-5" /></span>}
          <span className="disp flex-1 min-w-0 text-left text-[17px] min-[390px]:text-[19px] leading-[20px] min-[390px]:leading-[22px] font-extrabold uppercase tracking-[.02em]">{title}</span>
          <span className={`disp min-w-9 h-8 px-2.5 rounded-full grid place-items-center text-[18px] font-extrabold ${count ? 'bg-brand text-ink' : 'bg-fill text-muted'}`}>{count}</span>
          <Icon name="chevron-up" className={`chev w-5 h-5 shrink-0 text-[#a39877] ${open ? '' : 'rotate-180'}`} />
        </button>
        <div id={panel} className="crm-collapse" data-open={open}>
          <div>
            {note && <p className="px-4 pb-3 -mt-0.5 text-[13px] leading-[18px] text-muted">{note}</p>}
            <div className="border-t border-line divide-y divide-line" inert={!open}>{children}</div>
          </div>
        </div>
      </div>
    </section>
  );
}

// ---- action sheet and alert ------------------------------------------------------------------------------------
function useDialog(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const t = window.setTimeout(() => ref.current?.querySelector<HTMLElement>('button, a, input, textarea')?.focus(), 30);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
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
type ToastT = { text: string; tone: 'ok' | 'bad' } | null;
const ToastCtx = createContext<(text: string, tone?: 'ok' | 'bad') => void>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [t, setT] = useState<ToastT>(null);
  const timer = useRef<number>(0);
  const show = useCallback((text: string, tone: 'ok' | 'bad' = 'ok') => {
    setT({ text, tone });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setT(null), tone === 'bad' ? 5000 : 2600);
  }, []);
  return (
    <ToastCtx.Provider value={show}>
      {children}
      <div aria-live="polite" role="status" className="fixed left-1/2 z-[70] pointer-events-none" style={{ top: 'calc(env(safe-area-inset-top) + 10px)', transform: 'translateX(-50%)' }}>
        {t && (
          <div key={t.text} className={`anim-toast flex items-center gap-2 px-4 py-2.5 rounded-full shadow-lg text-[15px] font-medium max-w-[90vw] ${t.tone === 'ok' ? 'bg-ink text-white' : 'bg-danger text-white'}`}>
            <Icon name={t.tone === 'ok' ? 'check' : 'circleX'} className="w-4 h-4 shrink-0" />
            <span className="truncate">{t.text}</span>
          </div>
        )}
      </div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

// ---- tab bar (admin) -------------------------------------------------------------------------------------------
export function TabBar({ items, path }: { items: { to: string; label: string; icon: string; match: (p: string) => boolean; prefetch?: string[] }[]; path: string }) {
  return (
    <nav aria-label="Pages" className="fixed inset-x-3 z-30 mx-auto max-w-lg rounded-[24px] bg-ink/95 shadow-[0_12px_30px_rgba(0,0,0,.25)]" style={{ bottom: 'calc(env(safe-area-inset-bottom) + 10px)' }}>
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
      <span className="mini-loader-tile"><img src="/logo-mark.svg" alt="" width={56} height={31} /></span>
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
    <div className="relative overflow-hidden">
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
        {children}
      </div>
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
