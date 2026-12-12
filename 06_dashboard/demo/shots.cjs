// Screenshots of the demo (npm run demo, port 5182) for the desktop work (plan 2026-12-10).
//   node demo/shots.cjs baseline | compare [url]
// baseline: PNGs to data/tmp/shots/base/. compare: PNGs to data/tmp/shots/now/, exit 1 when a phone (390) shot differs
// from its baseline (the phone UI must not change). Desktop (1440) shots are for looking at, not compared.
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('D:/DevCache/npm-global/node_modules/playwright');

const [mode, url = 'http://127.0.0.1:5182'] = process.argv.slice(2);
if (!['baseline', 'compare'].includes(mode)) { console.error('usage: shots.cjs baseline|compare [url]'); process.exit(2); }
const ROOT = path.join(__dirname, '..', '..', 'data', 'tmp', 'shots');
const out = path.join(ROOT, mode === 'baseline' ? 'base' : 'now');
const PAGES = ['/', '/leads', '/templates', '/admin/outbox', '/admin/health'];
const SIZES = [
  { name: '390', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  { name: '1440', viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
];
const FIXED = new Date('2026-12-09T11:00:00Z'); // a fixed clock: the greeting and dates match between runs

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const b = await chromium.launch({ headless: true });
  const diffs = [];
  for (const s of SIZES) {
    const { name, ...opts } = s;
    const c = await b.newContext({ ...opts, reducedMotion: 'reduce' });
    // Instagram's post embeds load at their own pace: blocked, so two runs of the same code match.
    await c.route(/instagram\.com|cdninstagram|fbcdn/, (r) => r.abort());
    for (const p of PAGES) {
      const page = await c.newPage();
      await page.clock.setFixedTime(FIXED);
      await page.goto(url + p, { waitUntil: 'networkidle' });
      await page.waitForTimeout(1500);
      const file = `${name}${p.replace(/\//g, '_') || '_'}.png`;
      const png = await page.screenshot({ fullPage: true });
      fs.writeFileSync(path.join(out, file), png);
      if (mode === 'compare' && name === '390') {
        const base = path.join(ROOT, 'base', file);
        if (!fs.existsSync(base) || !fs.readFileSync(base).equals(png)) diffs.push(file);
      }
      await page.close();
    }
    await c.close();
  }
  await b.close();
  console.log(`${mode}: ${PAGES.length * SIZES.length} shots in ${out}`);
  if (diffs.length) { console.log(`phone shots changed: ${diffs.join(', ')}`); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(2); });
