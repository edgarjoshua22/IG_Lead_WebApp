'use strict';
// One-command deploy of the PC side (2026-12-12). Dry-run by default: prints what changed since the last deploy and
// what it would do. --apply: tests, then only the restarts/reloads the change needs, then a check that each part came
// back. Records the deployed commit in data/deploy/last.json.
//   node _tools/cli/deploy.js [--since <ref>] [--apply] [--whatsapp] [--dashboard]
// The reader restart and extension reload run under Edgar's standing OK (AGENTS.md). A WhatsApp restart runs only with
// --whatsapp (stop-and-ask); the dashboard deploys only with --dashboard (Edgar's OK). The dashboard is tracked apart
// (last.json `dashboard`), so a deploy by hand can be recorded with --dashboard --record-only.
// No automatic rollback: a failed check names the previous deployed commit and stops.
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const STATE = path.join(ROOT, 'data', 'deploy', 'last.json');
const BUNDLED = ['03_sheet/sheets/exclusions.js', '04_whatsapp/whatsapp/today-lists.js', '02_match/templates/rules.js'];
const SHARED_RX = /^(03_sheet\/sheets|_shared|02_match)\//;

// Pure: changed paths (git, forward slashes) -> what the deploy must do.
function planFor(files) {
  const js = files.filter((f) => /\.(js|cjs|json)$/.test(f));
  const ext = files.some((f) => f.startsWith('01_capture/instagram/reader-extension/'));
  const reader = js.some((f) => (f.startsWith('01_capture/') && !f.startsWith('01_capture/instagram/reader-extension/')) || SHARED_RX.test(f));
  const whatsapp = js.some((f) => f.startsWith('04_whatsapp/') || SHARED_RX.test(f));
  const appsScript = files.some((f) => f.startsWith('03_sheet/apps-script/'));
  const triggers = files.includes('03_sheet/apps-script/00_Setup.js');
  const dashboard = files.some((f) => f.startsWith('06_dashboard/') || BUNDLED.includes(f));
  return { reader, ext, whatsapp, appsScript, triggers, dashboard };
}

const sh = (cmd, args, opts = {}) => cp.execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim();
const run = (label, cmd, args, opts = {}) => {
  console.log(`> ${label}`);
  const r = cp.spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' && cmd === 'npx', ...opts });
  if (r.status !== 0) throw new Error(`${label} failed (exit ${r.status})`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms, step = 5000) { for (const end = Date.now() + ms; Date.now() < end; await wait(step)) { if (fn()) return true; } return fn(); }
const ctl = (file, extra = []) => sh('node', [file, 'status', ...extra]);
const minutesAgo = (text, rx) => { const m = rx.exec(text); return m ? Number(m[1]) : Infinity; };

async function main(argv) {
  const apply = argv.includes('--apply');
  const i = argv.indexOf('--since');
  let last = null;
  try { last = JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch (_) { /* first deploy */ }
  const since = i >= 0 ? argv[i + 1] : last && last.commit;
  if (!since) throw new Error('no deploy recorded yet: pass --since <commit> (the commit that is running now)');
  const head = sh('git', ['rev-parse', '--short', 'HEAD']);
  const dirty = sh('git', ['status', '--porcelain', '--', '01_capture', '02_match', '03_sheet', '04_whatsapp', '06_dashboard', '_shared']);
  if (dirty) throw new Error('uncommitted code changes; commit first:\n' + dirty);
  const files = sh('git', ['diff', '--name-only', `${since}..HEAD`]).split('\n').filter(Boolean);
  const p = planFor(files);
  const dashSince = (i < 0 && last && last.dashboard) || since;
  p.dashboard = planFor(sh('git', ['diff', '--name-only', `${dashSince}..HEAD`]).split('\n').filter(Boolean)).dashboard;
  const dash = argv.includes('--dashboard');
  console.log(`deploy ${since}..${head}: ${files.length} files changed`);
  console.log(`  reader restart: ${p.reader ? 'yes' : 'no'} | extension reload: ${p.ext ? 'yes' : 'no'} | Apps Script push: ${p.appsScript ? 'yes' : 'no'}`);
  console.log(`  WhatsApp restart: ${p.whatsapp ? (argv.includes('--whatsapp') ? 'yes' : 'needed: add --whatsapp (Edgar OK)') : 'no'} | dashboard: ${p.dashboard ? (dash ? 'yes' : 'needed: add --dashboard (Edgar OK)') : 'no'}`);
  if (!apply) { console.log('dry-run: nothing done. Add --apply.'); return; }

  run('tests', 'node', ['--test', ...fs.readdirSync(path.join(ROOT, 'tests')).filter((f) => f.endsWith('.test.js')).map((f) => path.join('tests', f))]);
  const done = [];
  try {
    if (p.appsScript) {
      run('Apps Script push', 'clasp', ['push'], { cwd: path.join(ROOT, '03_sheet', 'apps-script'), shell: true });
      done.push('apps-script');
    }
    if (p.reader || p.ext) {
      run('reader restart', 'node', ['_tools/cli/restart-service.js', 'reader']);
      done.push('reader');
      if (p.ext) {
        run('extension reload', 'node', ['01_capture/instagram/reader/ctl.js', 'reload-ext']);
        if (!(await until(() => !fs.existsSync(path.join(ROOT, 'data', 'reader', 'RELOAD_EXT')), 70 * 60000, 10000))) throw new Error('the extension never took the reload');
        done.push('extension');
      }
      // contact again: the extension polls at least every minute while waiting, and the tab recovery takes ~4 min
      if (!(await until(() => minutesAgo(ctl('01_capture/instagram/reader/ctl.js'), /last contact: (\d+) min ago/) <= 1, 8 * 60000))) {
        throw new Error('the reader has no extension contact 8 min after the deploy');
      }
      console.log('  reader: extension in contact');
    }
    if (p.dashboard && dash && !argv.includes('--record-only')) {
      const cwd = path.join(ROOT, '06_dashboard');
      console.log('  dashboard live before: ' + (sh('npx', ['wrangler', 'deployments', 'list'], { cwd, shell: true }).match(/\(100%\) ([0-9a-f-]{36})/g) || ['?']).pop());
      for (const [label, args] of [['dashboard tests', ['test']], ['dashboard build', ['run', 'build']]]) run(label, 'npm', args, { cwd, shell: true });
      run('dashboard typecheck', 'npx', ['tsc', '--noEmit'], { cwd });
      run('dashboard deploy', 'npx', ['wrangler', 'deploy'], { cwd });
    }
    if (p.dashboard && dash) done.push('dashboard');
    if (p.whatsapp && argv.includes('--whatsapp')) {
      run('WhatsApp restart', 'node', ['_tools/cli/restart-service.js', 'whatsapp']);
      done.push('whatsapp');
      const ok = await until(() => { const s = ctl('04_whatsapp/whatsapp/ctl.js', ['--sheet', 'live']); return /state: ready/.test(s); }, 5 * 60000);
      if (!ok) throw new Error('WhatsApp is not ready 5 min after the restart');
      console.log('  WhatsApp: ready');
    }
  } catch (e) {
    console.error(`DEPLOY FAILED after [${done.join(', ')}]: ${e.message}`);
    console.error(`The last good deploy was ${since}. Check the part that failed; to go back, revert the commits after ${since} and deploy again.`);
    process.exit(3);
  }
  fs.mkdirSync(path.dirname(STATE), { recursive: true });
  const dashboard = !p.dashboard || dash ? head : dashSince;
  fs.writeFileSync(STATE, JSON.stringify({ commit: head, dashboard, at: new Date().toISOString(), done }, null, 2) + '\n');
  if (p.triggers) console.log('NOTE: 00_Setup.js changed: run upgradePhase2 in the Apps Script editor to reinstall the triggers.');
  if (p.whatsapp && !argv.includes('--whatsapp')) console.log('NOTE: WhatsApp code changed: with Edgar\'s OK run deploy again with --whatsapp, or restart-service.js whatsapp.');
  if (p.dashboard && !dash) console.log('NOTE: dashboard changed: with Edgar\'s OK run deploy again with --dashboard.');
  console.log(`deployed ${head}: ${done.join(', ') || 'nothing to restart'}`);
}

if (require.main === module) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
module.exports = { planFor };
