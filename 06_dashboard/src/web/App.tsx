// App shell (iOS style) + a tiny path router (no library): /, /lead/:handle, /leads, /templates, /admin/outbox,
// /admin/health, /admin/links, /admin/exclusions, /admin/matches, /workers.
// Bottom tab bar: Today, Leads and Content (the /templates page, renamed 2026-12-09) for everyone, plus Outbox and Health for admin (Edgar).
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { get, prefetch, type Me } from './api.ts';
import { TodayPage } from './pages/Today.tsx';
import { OutboxPage } from './pages/Outbox.tsx';
import { HealthPage } from './pages/Health.tsx';
import { TemplatesPage } from './pages/Templates.tsx';
import { LeadsPage } from './pages/Leads.tsx';
import { LinkReviewPage, ExclusionsPage } from './pages/Review.tsx';
import { MatchReviewPage } from './pages/MatchReview.tsx';
import { WeeklyPage } from './pages/Weekly.tsx';
import { Banner, Group, LargeTitle, Loading, Sidebar, TabBar, ToastProvider, type NavItem } from './ui.tsx';
import { splash } from './splash.ts';

// Tab order, for the page slide: a page further right slides in from the right (UI 2026-12-05).
const TAB_ORDER = ['/leads', '/templates', '/admin/outbox', '/admin/'];
const LEAD_TABS = ['/api/leads', '/api/templates', '/api/posts'];
const ADMIN_TABS = ['/api/outbox', '/api/health'];
const WARM_MS = 90_000;
const tabIndex = (p: string) => { const i = TAB_ORDER.findIndex((t) => p.startsWith(t)); return i + 1; };

export function App() {
  const [path, setPath] = useState(window.location.pathname);
  const last = useRef({ path, dir: '' });
  if (last.current.path !== path) last.current = { path, dir: tabIndex(path) >= tabIndex(last.current.path) ? 'page-l' : 'page-r' };
  const [me, setMe] = useState<Me | null>(null);
  // A finished Sync clears the page cache; remounting the page makes it load the new data (2026-12-06).
  const [synced, setSynced] = useState(0);
  useEffect(() => { const f = () => setSynced((n) => n + 1); window.addEventListener('crm:synced', f); return () => window.removeEventListener('crm:synced', f); }, []);
  const [err, setErr] = useState('');
  // Today reports its last update for the sidebar's live dot (no fetch of its own).
  const [sync, setSync] = useState<{ syncedAt: string; stale: boolean } | null>(null);
  useEffect(() => { const f = (e: Event) => setSync((e as CustomEvent).detail); window.addEventListener('crm:synced-at', f); return () => window.removeEventListener('crm:synced-at', f); }, []);
  useEffect(() => {
    splash.mounted();
    const on = () => setPath(window.location.pathname);
    window.addEventListener('popstate', on);
    get<Me>('/api/me').then((m) => {
      setMe(m);
      // Once the first page is up, load every tab's data in the background, so the first switch to each is instant;
      // then keep it fresh while the app is on screen (Edgar 2026-12-11: other tabs load in the background). prefetch
      // skips anything under a minute old, so this costs one request per tab per WARM_MS at most.
      const all = ['/api/today', ...LEAD_TABS, ...(m.role === 'admin' ? ADMIN_TABS : [])];
      const warm = () => { if (document.visibilityState === 'visible') all.forEach(prefetch); };
      window.setTimeout(warm, 800);
      window.setInterval(warm, WARM_MS);
      document.addEventListener('visibilitychange', warm);
    }).catch((e) => setErr(String(e.message)));
    return () => window.removeEventListener('popstate', on);
  }, []);

  if (err) return <main className="px-safe pt-safe pt-6"><Banner tone="bad">{err}</Banner></main>;
  if (!me) return <main><Loading /></main>;

  const admin = me.role === 'admin';
  let page: ReactNode;
  const lead = /^\/lead\/([^/]+)\/?$/.exec(path);
  if (lead) page = <TodayPage key={lead[1]} openHandle={decodeURIComponent(lead[1])} name={me.name} />;
  else if (path.startsWith('/leads')) page = <LeadsPage />;
  else if (path.startsWith('/templates')) page = <TemplatesPage />;
  else if (path.startsWith('/admin/links') && admin) page = <LinkReviewPage />;
  else if (path.startsWith('/admin/exclusions') && admin) page = <ExclusionsPage />;
  else if (path.startsWith('/admin/matches') && admin) page = <MatchReviewPage />;
  else if (path.startsWith('/admin/weekly') && admin) page = <WeeklyPage />;
  else if (path.startsWith('/admin/outbox') && admin) page = <OutboxPage />;
  else if (path.startsWith('/admin/health') && admin) page = <HealthPage />;
  else if (path.startsWith('/workers')) page = <><LargeTitle title="Workers" /><div className="px-safe"><Group><p className="px-4 py-3 text-[15px] text-muted">Coming soon.</p></Group></div></>;
  else page = <TodayPage name={me.name} />;

  const nav: NavItem[] = [
    { to: '/', label: 'Today', icon: 'home', match: (p) => p === '/' || p.startsWith('/lead/'), prefetch: ['/api/today'] },
    { to: '/leads', label: 'Leads', icon: 'users', match: (p) => p.startsWith('/leads'), prefetch: ['/api/leads'] },
    { to: '/templates', label: 'Content', icon: 'image', match: (p) => p.startsWith('/templates'), prefetch: ['/api/templates', '/api/posts'] },
    ...(admin ? [
      { to: '/admin/outbox', label: 'Outbox', icon: 'inbox', match: (p: string) => p.startsWith('/admin/outbox'), prefetch: ['/api/outbox'] },
      { to: '/admin/health', label: 'Health', icon: 'activity', prefetch: ['/api/health'], match: (p: string) => p.startsWith('/admin/health') || p.startsWith('/admin/links') || p.startsWith('/admin/exclusions') || p.startsWith('/admin/matches') || p.startsWith('/admin/weekly') },
    ] : []),
  ];

  return (
    <ToastProvider>
      {/* Covers the iPhone status bar when the app runs from the home screen (zero height in the browser), so lists
          and the Leads search bar never scroll under the clock. */}
      <div aria-hidden="true" className="fixed top-0 inset-x-0 z-30 pt-safe bg-[#1a1712]" />
      <div className="lg:pl-[232px]"><main className="mx-auto max-w-2xl lg:max-w-[1200px] lg:px-8 overflow-x-clip" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}><div key={`${lead ? '/' : path}#${synced}`} className={last.current.dir}>{page}</div></main></div>
      <TabBar path={path} items={nav} />
      <Sidebar path={path} items={nav} syncedAt={sync?.syncedAt} stale={sync?.stale} />
    </ToastProvider>
  );
}
