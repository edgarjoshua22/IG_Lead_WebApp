const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const paths = require('../_shared/lib/paths');
const { ensureDir } = require('../_shared/lib/paths');

const ROOT = path.resolve(__dirname, '..');
const ABSOLUTE_KEYS = ['DOWNLOADS', 'TICKETS_CSV', 'SA_KEY', 'READER_TOKEN', 'HOOK_TOKEN', 'DASHBOARD_URL', 'META_TOKEN', 'WA_PROFILE', 'PLAYWRIGHT', 'PLAYWRIGHT_BROWSERS'];

test('ROOT is the repo root', () => {
  assert.strictEqual(paths.ROOT, ROOT);
});

test('every key except DOWNLOADS and TICKETS_CSV is under ROOT', () => {
  for (const [key, value] of Object.entries(paths)) {
    if (ABSOLUTE_KEYS.includes(key)) continue;
    assert.ok(value.startsWith(ROOT), `${key} does not start with ROOT: ${value}`);
  }
});

test('REPORTS_WEEKLY_LOOM keeps the space in "Loom Script"', () => {
  assert.ok(
    paths.REPORTS_WEEKLY_LOOM.endsWith(path.join('05_reports', 'output', 'Weekly', 'Loom Script')),
    paths.REPORTS_WEEKLY_LOOM
  );
});

test('paths object is frozen', () => {
  assert.strictEqual(Object.isFrozen(paths), true);
});

test('ensureDir creates nested dir and returns it', () => {
  const dir = path.join(os.tmpdir(), 'crm-paths-' + Date.now(), 'a b');
  const returned = ensureDir(dir);
  assert.strictEqual(returned, dir);
  assert.ok(fs.statSync(dir).isDirectory());
});

test('Phase 5 keys exist and are absolute', () => {
  for (const k of ['WHATSAPP', 'WA_PROFILE', 'PLAYWRIGHT', 'PLAYWRIGHT_BROWSERS', 'CALLS']) {
    assert.ok(typeof paths[k] === 'string' && path.isAbsolute(paths[k]), k);
  }
  assert.strictEqual(paths.WHATSAPP, path.join(ROOT, 'data', 'whatsapp'));
  assert.strictEqual(paths.CALLS, path.join(ROOT, 'data', 'calls'));
  if (!process.env.CRM_WA_PROFILE) assert.strictEqual(paths.WA_PROFILE, 'D:/DevCache/wa-profile');
  if (!process.env.CRM_PLAYWRIGHT) assert.strictEqual(paths.PLAYWRIGHT, 'D:/DevCache/npm-global/node_modules/playwright');
  assert.strictEqual(paths.PLAYWRIGHT_BROWSERS, 'D:/DevCache/ms-playwright');
});
