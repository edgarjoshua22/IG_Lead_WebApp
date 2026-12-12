// Her content on Templates (2026-12-09): the Posts tab -> /api/posts, newest first. Synthetic posts only.
import { test } from 'node:test';
import assert from 'node:assert';
import { createApp } from '../src/worker/app.ts';
import { postList } from '../src/worker/data.ts';
import { embedUrl } from '../src/web/iglink.ts';
import { fakeSheets, baseTabs, cookie, SECRET, NOW } from './fake.ts';
import schemaMod from '../../03_sheet/sheets/schema.js';

const HEAD = (schemaMod as { NEW_TABS: Record<string, string[]> }).NEW_TABS.Posts;
const row = (o: Record<string, unknown>) => HEAD.map((h) => (h in o ? o[h] : ''));
const POSTS = [HEAD.slice(),
  row({ post_id: '1', shortcode: 'AbC_123', permalink: 'https://www.instagram.com/reel/AbC_123/', posted_at: '2026-12-01 09:00', media_type: 'VIDEO', caption: 'Fake reel', views: 900, reach: 500, likes: 40, comments: 3, saves: 5, shares: 2, metrics_updated_at: '2026-12-02 06:00' }),
  row({ post_id: '2', shortcode: 'XyZ-987', permalink: 'javascript:alert(1)', posted_at: '2026-12-02 08:00', media_type: 'IMAGE', caption: 'Fake photo', likes: 10 }),
  row({ post_id: '3', shortcode: 'bad code!', posted_at: '2026-12-02 10:00' }),
];

test('postList: newest first, numbers or null, a bad shortcode dropped, only instagram.com links kept', () => {
  const l = postList(POSTS);
  assert.deepStrictEqual(l.map((p) => p.post_id), ['2', '1']);
  assert.strictEqual(l[0].permalink, 'https://www.instagram.com/p/XyZ-987/', 'a non-Instagram link is rebuilt from the shortcode');
  assert.deepStrictEqual([l[0].views, l[0].likes], [null, 10]);
  assert.deepStrictEqual([l[1].views, l[1].shares, l[1].metrics_updated_at], [900, 2, '2026-12-02 06:00:00']);
  assert.deepStrictEqual(postList([['something', 'else']]), []);
});

test('embedUrl: Instagram public embed page for the shortcode', () => {
  assert.strictEqual(embedUrl('AbC_123'), 'https://www.instagram.com/p/AbC_123/embed/');
});

test('/api/posts: signed-in owner gets the list; no session is 401; read on its own, cached', async () => {
  const tabs = baseTabs();
  tabs.Posts = POSTS;
  const sheets = fakeSheets(tabs);
  const app = createApp({ sheets, secrets: { GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 'c', SESSION_SECRET: SECRET }, now: () => NOW });
  assert.strictEqual((await app.request('https://d/api/posts')).status, 401);
  const h = { headers: { cookie: await cookie('owner@example.com') } };
  const r = await app.request('https://d/api/posts', h);
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(((await r.json()) as any).posts.map((p: any) => p.shortcode), ['XyZ-987', 'AbC_123']);
  await app.request('https://d/api/posts', h);
  assert.strictEqual(sheets.calls.filter((c) => c.range.includes('Posts!')).length, 1, 'second load from the 60 s cache');
  assert.ok(!sheets.calls.some((c) => c.range.includes('Posts!') && c.range.includes(',')), 'never part of the shared snapshot');
});

test('link a Killshot to a post: written to Templates.post_id; stale, taken, unknown post or a Welcome refused; "" unlinks', async () => {
  const tabs = baseTabs() as Record<string, unknown[][]>;
  tabs.Posts = POSTS;
  tabs.Templates.push(['Other killshot', 'killshot', '2', 'a', 'b', '', true, '', 'Edgar']);
  const sheets = fakeSheets(tabs as any);
  const app = createApp({ sheets, secrets: { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'csecret', SESSION_SECRET: SECRET }, now: () => NOW });
  const link = async (id: string, body: unknown) => {
    const res = await app.request(`https://dash.example/api/templates/${encodeURIComponent(id)}/post`, { method: 'POST', headers: { cookie: await cookie('owner@example.com'), 'x-crm': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json() as any };
  };
  assert.strictEqual((await link('Test killshot post', { post_id: '9', seen: '' })).status, 404, 'no such post');
  assert.strictEqual((await link('Test killshot post', { post_id: '2', seen: '' })).status, 200, 'a post can have more than one Killshot (Edgar 2026-12-10)');
  assert.strictEqual((await link('Test killshot post', { post_id: '', seen: '2' })).status, 200, 'unlink again');
  assert.strictEqual((await link('Test killshot post', { post_id: '1', seen: 'x' })).status, 409, 'stale');
  assert.strictEqual((await link('Test welcome', { post_id: '1', seen: '' })).status, 400);
  assert.strictEqual((await link('Test killshot post', { post_id: '1', seen: '' })).status, 200);
  const row = () => tabs.Templates.find((r) => r[0] === 'Test killshot post')!;
  assert.strictEqual(row()[2], '1');
  assert.match(String(tabs.SystemLog[tabs.SystemLog.length - 1][3]), /^template Test killshot post linked to post 1/);
  assert.strictEqual((await link('Test killshot post', { post_id: '', seen: '1' })).status, 200);
  assert.strictEqual(row()[2], '');
});

test('post pictures: postList says which posts have one; /api/postpic fetches it from the Posts row only', async () => {
  const CDN = 'https://scontent.cdninstagram.com/v/fake.jpg';
  const tabs = baseTabs();
  tabs.Posts = [HEAD.slice(), row({ post_id: '1', shortcode: 'AbC_123', posted_at: '2026-12-01 09:00', thumb: CDN }), row({ post_id: '2', shortcode: 'XyZ-987', posted_at: '2026-12-02 08:00', thumb: 'https://evil.example/x.jpg' }), row({ post_id: '3', shortcode: 'NoPic01', posted_at: '2026-12-02 07:00' })];
  assert.deepStrictEqual(postList(tabs.Posts).map((p) => [p.shortcode, p.thumb]), [['XyZ-987', false], ['NoPic01', false], ['AbC_123', true]]);
  const asked: string[] = [];
  const mkApp = (fetcher: (u: string) => Promise<Response>) => createApp({ sheets: fakeSheets(tabs), secrets: { GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 'c', SESSION_SECRET: SECRET }, now: () => NOW, fetcher });
  const app = mkApp(async (u) => { asked.push(u); return new Response('img', { headers: { 'content-type': 'image/jpeg' } }); });
  assert.strictEqual((await app.request('https://d/api/postpic/AbC_123')).status, 401, 'needs a session');
  const h = { headers: { cookie: await cookie('owner@example.com') } };
  const ok = await app.request('https://d/api/postpic/AbC_123', h);
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(ok.headers.get('cache-control'), 'private, max-age=86400');
  for (const sc of ['XyZ-987', 'NoPic01', 'Unknown1']) assert.strictEqual((await app.request(`https://d/api/postpic/${sc}`, h)).status, 404, sc);
  assert.deepStrictEqual(asked, [CDN]);
  assert.strictEqual((await mkApp(async () => new Response('<html>', { headers: { 'content-type': 'text/html' } })).request('https://d/api/postpic/AbC_123', h)).status, 404);
  assert.strictEqual((await mkApp(async () => { throw new Error('net'); }).request('https://d/api/postpic/AbC_123', h)).status, 404);
});

test('post videos (Edgar 2026-12-10): postList says which posts have a CDN video; /api/postvideo streams it (Range passed on, no referrer)', async () => {
  const tabs = baseTabs();
  const MP4 = 'https://scontent.cdninstagram.com/v/fake.mp4';
  tabs.Posts = [HEAD.slice(), row({ post_id: '1', shortcode: 'AbC_123', posted_at: '2026-12-01 09:00', media_type: 'VIDEO', video: MP4 }),
    row({ post_id: '2', shortcode: 'XyZ-987', posted_at: '2026-12-02 08:00', media_type: 'VIDEO', video: 'https://evil.example/x.mp4' })];
  assert.deepStrictEqual(postList(tabs.Posts).map((p) => [p.shortcode, p.video]), [['XyZ-987', false], ['AbC_123', true]]);
  const asked: [string, string | null][] = [];
  const app = createApp({ sheets: fakeSheets(tabs), secrets: { GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 'c', SESSION_SECRET: SECRET }, now: () => NOW,
    fetcher: async (u: string, init?: RequestInit) => { asked.push([u, new Headers(init?.headers).get('range')]); return new Response('vid', { status: 206, headers: { 'content-type': 'video/mp4', 'content-range': 'bytes 0-2/99', 'accept-ranges': 'bytes' } }); } });
  assert.strictEqual((await app.request('https://d/api/postvideo/AbC_123')).status, 401, 'needs a session');
  const h = { headers: { cookie: await cookie('owner@example.com'), range: 'bytes=0-' } };
  const ok = await app.request('https://d/api/postvideo/AbC_123', h);
  assert.strictEqual(ok.status, 206);
  assert.strictEqual(ok.headers.get('content-range'), 'bytes 0-2/99');
  assert.strictEqual(ok.headers.get('content-type'), 'video/mp4');
  assert.deepStrictEqual(asked, [[MP4, 'bytes=0-']]);
  assert.strictEqual((await app.request('https://d/api/postvideo/XyZ-987', h)).status, 404);
});
