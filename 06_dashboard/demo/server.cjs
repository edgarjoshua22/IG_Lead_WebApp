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
  followers: [{ handle: 'demo.fay', first: 'Fay', display_name: 'Fay', label: 'Welcome DM', greyed: false, reason: '', pic: true }, { handle: 'demo.gina', first: 'Gina', display_name: 'Gina', label: 'Welcome DM', greyed: false, reason: '' }],
  engagers: [{ handle: 'demo.hana', first: 'Hana', display_name: 'Hana', label: 'Killshot', greyed: false, reason: '', pic: true, shortcode: 'DemoPost1', via: 'both', engaged: '25 min ago' }, { handle: 'demo.iris', first: 'Iris', display_name: 'Iris', label: 'Killshot from Fri 12 Dec', greyed: true, reason: '', shortcode: 'DemoPost2', via: 'like', engaged: '2 days ago' }],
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
// A Post Engager's card: Hana engaged with the post that has a Killshot, Iris with the newest post (2026-12-10).
const engagerCard = (h) => {
  const f = today.followers.find((x) => x.handle === h);
  if (f) return { ...lead(h), stage: '', next_action: '', next_action_due: '', notes: '', excerpt: [], linkVerified: false, sections: ['followers'], stages: [],
    prospect: { label: f.label, greyed: false, reason: 'followed today', shortcode: '', posts: 0, pic: !!f.pic } };
  const e = today.engagers.find((x) => x.handle === h);
  if (!e) return null;
  const posts = api['/api/posts'].posts, linked = api['/api/templates'].templates.find((t) => t.kind === 'killshot' && t.post_id);
  const p = (h === 'demo.hana' && linked && posts.find((x) => x.post_id === linked.post_id)) || posts[0];
  return { ...lead(h), stage: '', next_action: '', next_action_due: '', notes: '', excerpt: [], linkVerified: false, sections: ['engagers'], stages: [],
    prospect: { label: e.label, greyed: e.greyed, reason: 'liked a recent post', shortcode: p ? p.shortcode : '', posts: h === 'demo.hana' ? 3 : 1, pic: !!e.pic } };
};
const row = (id, kind, status) => ({ outbox_id: id, created_at: '2026-12-09 07:00', kind, recipient: 'Demo', body: 'Good morning! Demo message body.', status, approved_by: '', approved_at: '', sent_at: status === 'sent' ? '2026-12-09 07:01' : '', error: '' });
const log = (job) => ({ ts: '2026-12-09 10:00', job, status: 'ok', detail: 'demo' });
const api = {
  '/api/leads': { leads, stages, sources: ['Follower', 'Post', 'DM'], syncedAt: '2026-12-09 10:20', followingOk: true },
  '/api/templates': { templates: LIVE.tpl.slice(1).map((r, i, all) => { if (i === 2) r = [r[0], r[1], all[1][2], ...r.slice(3)]; // demo: the second Killshot shares the first one's post (several per post)
 const slots = [r[3] || '', r[4] || '', r[5] || '']; return { ...tpl(r[0], r[1]), post_id: String(r[2] || ''), slots, messages: slots.filter(Boolean) }; }) },
  '/api/posts': { posts: LIVE.posts.slice(1).map((r, i) => { const o = Object.fromEntries(LIVE.posts[0].map((h, i) => [h, r[i] ?? ''])); for (const k of ['reach', 'views', 'likes', 'comments', 'saves', 'shares']) o[k] = o[k] === '' ? null : Number(o[k]); o.thumb = true; o.video = o.media_type === 'VIDEO' && i % 3 !== 1; return o; }) }, // video: made-up clips (demo/videos); every third reel shows Watch on Instagram
  '/api/outbox': { rows: [row('o1', 'brief', 'pending'), row('o3', 'outbounds', 'approved'), row('o2', 'brief', 'sent'), row('o4', 'outbounds', 'cancelled')], paused: false, retry: { allowed: true, reason: '' }, refresh: { allowed: true, reason: '', day: '2026-12-08' } },
  '/api/health': { wa: log('wa'), reader: log('reader'), leadStateSyncedAt: '2026-12-09 10:20', followingCount: 512, followingRefreshedAt: '2026-12-09 06:00', waPaused: false, briefLastGoodAt: '2026-12-09 07:00', matches: { waiting: 2, decided: 1 }, meta: log('meta'), problems: [] }, '/api/me': { email: 'demo@example.com', name: 'Demo Coach', role: 'admin' }, '/api/today': today, '/api/live': { seq: 1 } };
let demoRead = { target: '', at: 0 };
http.createServer((q, r) => {
  const u = q.url.split('?')[0];
  if (q.method !== 'GET' && u.startsWith('/api/') && u !== '/api/reader/read') {
    let b = ''; q.on('data', (c) => (b += c)); q.on('end', () => {
      const j = (() => { try { return JSON.parse(b || '{}'); } catch { return {}; } })();
      let m = /^\/api\/templates\/(.+)\/post$/.exec(u);
      if (m) { const t = api['/api/templates'].templates.find((x) => x.template_id === decodeURIComponent(m[1])); if (t) t.post_id = j.post_id; }
      m = /^\/api\/lead\/(.+)\/act$/.exec(u);
      if (m && (j.kind === 'welcomed' || j.kind === 'exclude')) for (const k of ['followers', 'engagers', 'needs', 'followUps', 'calls']) today[k] = today[k].filter((x) => x.handle !== decodeURIComponent(m[1]));
      if (u === '/api/leads/bulk') {
        const hs = (j.leads || []).map((x) => x.handle);
        if (j.kind === 'stage') hs.forEach((h) => { const i = leads.handle.indexOf(h); if (i >= 0) leads.stage[i] = j.value; });
        r.writeHead(200, { 'content-type': 'application/json' }); return r.end(JSON.stringify({ ok: true, saved: hs, skipped: [] }));
      }
      // Demo only: a new follower arrives (the live feel on the PC), as a real refresh would bring one.
      if (u === '/api/demo/arrive') { const n = Date.now() % 1000; today.followers = [{ handle: `demo.new${n}`, first: `New${n}`, display_name: `New${n}`, label: 'Welcome DM', greyed: false, reason: '', followed: 'followed today' }, ...today.followers]; api['/api/live'] = { seq: api['/api/live'].seq + 1 }; }
      if (u === '/api/brief/retry') setTimeout(() => { const ob = api['/api/outbox']; ob.rows = [row('o' + Date.now(), 'brief', 'pending'), ...ob.rows.map((x) => (x.outbox_id === 'o1' ? { ...x, status: 'cancelled' } : x))]; }, 12000);
      r.writeHead(200, { 'content-type': 'application/json' }); r.end('{"ok":true}');
    });
    return;
  }
  // Made-up post pictures (a warm gradient with a shape), never a real one.
  if (u.startsWith('/api/postpic/')) {
    const hue = (u.length * 53 + u.charCodeAt(u.length - 1) * 7) % 360;
    r.writeHead(200, { 'content-type': 'image/svg+xml' });
    return r.end(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},55%,62%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360},45%,28%)"/></linearGradient></defs><rect width="100" height="100" fill="url(#g)"/><circle cx="68" cy="34" r="14" fill="rgba(255,255,255,.35)"/><path d="M0 80 L35 50 L60 72 L78 58 L100 78 L100 100 L0 100Z" fill="rgba(0,0,0,.25)"/></svg>`);
  }
  // Made-up videos (abstract clips made with ffmpeg, demo/videos), never a real reel; Range for seeking.
  // Read now (made up): waits ~6 s, reads ~12 s, then done with a made-up count.
  if (u === '/api/reader/read') {
    const say = () => { const t = Date.now() - demoRead.at; return { target: demoRead.target, at: demoRead.at, state: !demoRead.target ? 'none' : t < 6000 ? 'asked' : t < 18000 ? 'reading' : 'done', n: t < 18000 ? null : 17 }; };
    if (q.method === 'POST') { let b = ''; q.on('data', (c) => { b += c; }); q.on('end', () => { try { demoRead = { target: JSON.parse(b).target || 'followers', at: Date.now() }; } catch (_) { /* keep */ } r.writeHead(200, { 'content-type': 'application/json' }); r.end(JSON.stringify({ ok: true, ...say() })); }); return; }
    r.writeHead(200, { 'content-type': 'application/json' }); return r.end(JSON.stringify(say()));
  }
  if (u.startsWith('/api/postvideo/')) {
    const f = path.join(__dirname, 'videos', 'abc'[u.length % 3] + '.mp4');
    const size = fs.statSync(f).size;
    const m = /bytes=(\d*)-(\d*)/.exec(q.headers.range || '');
    if (!m) { r.writeHead(200, { 'content-type': 'video/mp4', 'content-length': size, 'accept-ranges': 'bytes' }); return fs.createReadStream(f).pipe(r); }
    const start = m[1] ? +m[1] : size - +m[2]; const end = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    r.writeHead(206, { 'content-type': 'video/mp4', 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${size}`, 'accept-ranges': 'bytes' });
    return fs.createReadStream(f, { start, end }).pipe(r);
  }
  // Made-up profile pictures (a drawn face), never a real one.
  if (u.startsWith('/api/pic/')) {
    const hue = u.length * 47 % 360;
    r.writeHead(200, { 'content-type': 'image/svg+xml' });
    return r.end(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="hsl(${hue},45%,72%)"/><circle cx="50" cy="40" r="18" fill="hsl(${hue},35%,92%)"/><ellipse cx="50" cy="92" rx="32" ry="26" fill="hsl(${hue},35%,92%)"/></svg>`);
  }
  if (u.startsWith('/api/lead/')) { r.writeHead(200, { 'content-type': 'application/json' }); return r.end(JSON.stringify(engagerCard(decodeURIComponent(u.slice(10))) || lead(decodeURIComponent(u.slice(10))))); }
  if (u.startsWith('/api/')) { r.writeHead(api[u] ? 200 : 404, { 'content-type': 'application/json' }); return r.end(JSON.stringify(api[u] || { error: 'demo' })); }
  let f = path.join(DIST, u); if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, 'index.html');
  const ext = path.extname(f); r.writeHead(200, { 'content-type': { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.html': 'text/html', '.woff2': 'font/woff2', '.png': 'image/png' }[ext] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(r);
}).listen(5182, '0.0.0.0', () => console.log('demo on http://127.0.0.1:5182 (phone: this PC LAN address, port 5182)'));
