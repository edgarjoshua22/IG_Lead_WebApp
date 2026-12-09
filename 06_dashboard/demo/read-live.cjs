// Read-only: Posts, Templates, PostStats from the live Sheet into demo/live-posts.json (git-ignored), for the demo.
const R = require('path').join(__dirname, '..', '..') + '/';
const paths = require(R + '_shared/lib/paths'); const auth = require(R + '03_sheet/sheets/auth'); const { createClient } = require(R + '03_sheet/sheets/client');
const LIVE = 'YOUR_LIVE_SHEET_ID';
(async () => {
  const c = createClient({ sheetId: LIVE, tokenProvider: (o) => auth.getToken({ keyPath: paths.SA_KEY, ...o }) });
  const vr = (await c.batchGet(['Posts!A1:Q200', 'Templates!A1:G40', 'PostStats!A1:N40'])).valueRanges.map((x) => x.values || []); const [posts, tpl, ps] = vr;
  require('fs').writeFileSync(require('path').join(__dirname, 'live-posts.json'), JSON.stringify({ posts, tpl, ps }));
  console.log('posts rows', posts.length - 1, 'templates', tpl.length - 1, 'stats', ps.length - 1);
})().catch((e) => console.error(String(e.message).slice(0, 200)));
