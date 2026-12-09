// Local demo of the dashboard build (npm run demo): made-up people, in-memory saves, port 5182 on the LAN (phone check).
// Posts and Templates come from demo/live-posts.json when present (node demo/read-live.cjs, read-only, git-ignored).
const http = require('http'), fs = require('fs'), path = require('path');
const LIVE_FILE = path.join(__dirname, 'live-posts.json');
const LIVE = fs.existsSync(LIVE_FILE) ? require(LIVE_FILE) : { posts: [[]], tpl: [[]], ps: [[]] };
const DIST = process.argv[2] || path.join(__dirname, '..', 'dist');
const it = (h, f, days, extra = {}) => ({ handle: h, first: f, days, text: '', ...extra });
const days = [...Array(30)].map((_, i) => ({ date: new Date(Date.UTC(2026, 10, 10 + i)).toISOString().slice(0, 10), welcome_dms: (i * 7) % 11, killshots: (i * 5) % 7, call_bookings: i % 4 === 0 ? 1 : 0 }));
const span = (w, k, c, d) => ({ welcome_dms: w, killshots: k, call_bookings: c, partial: false, days: d });
const today = { needs: [it('demo.anna', 'Anna', 0), it('demo.beth', 'Beth', 2), it('demo.cara', '', 4)], followUps: [it('demo.dana', 'Dana', 3)], calls: [it('demo.erin', 'Erin', 0, { when: 'today', time: '14:00' })], outcomes: [],
  followers: [{ handle: 'demo.fay', first: 'Fay', display_name: 'Fay', label: 'Welcome DM', greyed: false, reason: '' }, { handle: 'demo.gina', first: 'Gina', display_name: 'Gina', label: 'Welcome DM', greyed: false, reason: '' }],
  engagers: [{ handle: 'demo.hana', first: 'Hana', display_name: 'Hana', label: 'Killshot', greyed: false, reason: '' }, { handle: 'demo.iris', first: 'Iris', display_name: 'Iris', label: 'Killshot from Fri 12 Dec', greyed: true, reason: '' }],
  metrics: { yesterday: { ...span(12, 5, 1), date: '2026-12-08', found: true }, week: span(31, 14, 2, 3), lastWeek: span(25, 16, 2, 3), days, months: ['2026-07','2026-08','2026-09','2026-10','2026-11','2026-12'].map((m, i) => ({ month: m, call_bookings: 3 + i })) },
  syncedAt: '2026-12-09 10:20', stale: false, followingOk: true };
const names = ['Anna','Beth','Cara','Dana','Erin','Fay','Gina','Hana','Iris','Jo'];
const stages = ['1-New', '2-Replied', '3-Engaged', '4-Call booked', '5-Client'];
const leads = { handle: names.map((n) => 'demo.' + n.toLowerCase()), name: names, stage: names.map((_, i) => stages[i % 5]), source: names.map((_, i) => ['Follower', 'Post', 'DM'][i % 3]),
  priority: names.map((_, i) => (i < 3 ? i + 1 : null)), firstSeen: names.map(() => '2026-11-20'), lastAt: names.map((_, i) => `2026-12-0${(i % 8) + 1} 10:00`) };
const lead = (h) => ({ handle: h, first: h.replace('demo.', '').replace(/^./, (c) => c.toUpperCase()), display_name: 'Demo person', stage: '2-Replied', next_action: 'Reply', next_action_due: '2026-12-09',
  call_datetime: '', notes: 'Made-up demo note.', igUrl: 'https://www.instagram.com/', linkVerified: true, sections: ['needs'], stages,
  excerpt: [{ from: 'lead', at: '2026-12-08 18:10', text: 'Hi! Loved your post about training at home.' }, { from: 'Coach', at: '2026-12-08 19:02', text: 'Thank you! What are you working towards?' }] });
const tpl = (id, kind) => ({ template_id: id, kind, post_id: '', slots: ['a'], messages: ['Hey {first}! Thanks so much for the follow.'], stats: { outbounds: 40, replies: 12, response_rate: 0.3, calls_booked: 2, engaged: 0, qualified: 0, engagement_at: '', reach: null, views: null, saves: null, shares: null, metrics_updated_at: '' } });
const row = (id, kind, status) => ({ outbox_id: id, created_at: '2026-12-09 07:00', kind, recipient: 'Demo', body: 'Good morning! Demo message body.', status, approved_by: '', approved_at: '', sent_at: status === 'sent' ? '2026-12-09 07:01' : '', error: '' });
const log = (job) => ({ ts: '2026-12-09 10:00', job, status: 'ok', detail: 'demo' });
const api = {
  '/api/leads': { leads, stages, sources: ['Follower', 'Post', 'DM'], syncedAt: '2026-12-09 10:20', followingOk: true },
  '/api/templates': { templates: LIVE.tpl.slice(1).map((r) => { const slots = [r[3] || '', r[4] || '', r[5] || '']; return { ...tpl(r[0], r[1]), post_id: String(r[2] || ''), slots, messages: slots.filter(Boolean) }; }) },
  '/api/posts': { posts: LIVE.posts.slice(1).map((r) => { const o = Object.fromEntries(LIVE.posts[0].map((h, i) => [h, r[i] ?? ''])); for (const k of ['reach', 'views', 'likes', 'comments', 'saves', 'shares']) o[k] = o[k] === '' ? null : Number(o[k]); return o; }) },
  '/api/outbox': { rows: [row('o1', 'brief', 'pending'), row('o3', 'outbounds', 'approved'), row('o2', 'brief', 'sent'), row('o4', 'outbounds', 'cancelled')], paused: false, retry: { allowed: true, reason: '' }, refresh: { allowed: true, reason: '', day: '2026-12-08' } },
  '/api/health': { wa: log('wa'), reader: log('reader'), leadStateSyncedAt: '2026-12-09 10:20', followingCount: 512, followingRefreshedAt: '2026-12-09 06:00', waPaused: false, briefLastGoodAt: '2026-12-09 07:00', matches: { waiting: 2, decided: 1 }, meta: log('meta'), problems: [] }, '/api/me': { email: 'demo@example.com', name: 'Demo Coach', role: 'admin' }, '/api/today': today, '/api/live': { seq: 1 } };
http.createServer((q, r) => {
  const u = q.url.split('?')[0];
  if (q.method !== 'GET' && u.startsWith('/api/')) {
    let b = ''; q.on('data', (c) => (b += c)); q.on('end', () => {
      const j = (() => { try { return JSON.parse(b || '{}'); } catch { return {}; } })();
      let m = /^\/api\/templates\/(.+)\/post$/.exec(u);
      if (m) { const t = api['/api/templates'].templates.find((x) => x.template_id === decodeURIComponent(m[1])); if (t) t.post_id = j.post_id; }
      m = /^\/api\/lead\/(.+)\/act$/.exec(u);
      if (m && (j.kind === 'welcomed' || j.kind === 'exclude')) for (const k of ['followers', 'engagers', 'needs', 'followUps', 'calls']) today[k] = today[k].filter((x) => x.handle !== decodeURIComponent(m[1]));
      if (u === '/api/brief/retry') setTimeout(() => { const ob = api['/api/outbox']; ob.rows = [row('o' + Date.now(), 'brief', 'pending'), ...ob.rows.map((x) => (x.outbox_id === 'o1' ? { ...x, status: 'cancelled' } : x))]; }, 12000);
      r.writeHead(200, { 'content-type': 'application/json' }); r.end('{"ok":true}');
    });
    return;
  }
  if (u.startsWith('/api/lead/')) { r.writeHead(200, { 'content-type': 'application/json' }); return r.end(JSON.stringify(lead(decodeURIComponent(u.slice(10))))); }
  if (u.startsWith('/api/')) { r.writeHead(api[u] ? 200 : 404, { 'content-type': 'application/json' }); return r.end(JSON.stringify(api[u] || { error: 'demo' })); }
  let f = path.join(DIST, u); if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, 'index.html');
  const ext = path.extname(f); r.writeHead(200, { 'content-type': { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.html': 'text/html', '.woff2': 'font/woff2', '.png': 'image/png' }[ext] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(r);
}).listen(5182, '0.0.0.0', () => console.log('demo on http://127.0.0.1:5182 (phone: this PC LAN address, port 5182)'));
