const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..', '..');

const paths = {
  ROOT,
  TRANSCRIPTS: path.join(ROOT, 'data', 'transcripts'),
  LEDGER: path.join(ROOT, 'data', 'ledger', 'live_sweep_ledger.jsonl'),
  CONVOS: path.join(ROOT, 'data', 'convos'),
  POST_ENGAGEMENT: path.join(ROOT, 'data', 'post-engagement'),
  TEMPLATES_DATA: path.join(ROOT, 'data', 'templates'),
  MATCHING: path.join(ROOT, 'data', 'matching'),
  WEEKLY_DATA: path.join(ROOT, 'data', 'weekly'),
  HOTLIST: path.join(ROOT, 'data', 'hotlist'),
  SNAPSHOTS: path.join(ROOT, 'data', 'snapshots'),
  EXCLUSIONS_DIR: path.join(ROOT, 'data', 'exclusions'),
  FOLLOWING: path.join(ROOT, 'data', 'exclusions', 'following_handles.txt'),
  REPORTS_DAILY: path.join(ROOT, '05_reports', 'output', 'Daily'),
  REPORTS_WEEKLY_LOOM: path.join(ROOT, '05_reports', 'output', 'Weekly', 'Loom Script'),
  REPORTS_WEEKLY_STATS: path.join(ROOT, '05_reports', 'output', 'Weekly', 'Stats'),
  REPORTS_MONTHLY_LOOM: path.join(ROOT, '05_reports', 'output', 'Monthly', 'Loom Script'),
  REPORTS_MONTHLY_STATS: path.join(ROOT, '05_reports', 'output', 'Monthly', 'Stats'),
  REPORTS_MONTHLY_TEMPLATE: path.join(ROOT, '05_reports', 'output', 'Monthly', 'TEMPLATE_monthly_whatsapp.md'),
  REPORTS_POST_ENGAGEMENT: path.join(ROOT, '05_reports', 'output', 'Post Engagement'),
  REPORTS_NOTES: path.join(ROOT, '05_reports', 'output', 'Notes'),
  ARCHIVE_BATCHES: path.join(ROOT, '_archive', 'batches'),
  CAPTURES: path.join(ROOT, 'data', 'captures'),
  READER: path.join(ROOT, 'data', 'reader'),
  // Phase 8 Meta API: trial captures, pacing state, usage log, nightly comparisons (all git-ignored).
  CAPTURES_API: path.join(ROOT, 'data', 'captures-api'),
  API_STATE: path.join(ROOT, 'data', 'reader', 'api-state.json'),
  API_USAGE: path.join(ROOT, 'data', 'reader', 'api-usage.jsonl'),
  RECENT_POSTS: path.join(ROOT, 'data', 'reader', 'recent-posts.json'),
  ENGAGE_STATE: path.join(ROOT, 'data', 'reader', 'engage.json'),
  DM_CHECK: path.join(ROOT, 'data', 'reader', 'dm-check.json'), // Meta API check of who was already messaged (2026-12-06)
  // Meta webhook bridge (2026-12-09): cursor + app-scoped id -> username cache; the Worker that receives the webhooks.
  HOOK_STATE: path.join(ROOT, 'data', 'reader', 'hook.json'),
  DASHBOARD_URL: process.env.CRM_DASHBOARD_URL || 'https://crm-leads.your-subdomain.workers.dev',
  API_COMPARE: path.join(ROOT, 'data', 'reader', 'api-compare'),
  READER_EXTENSION: path.join(ROOT, '01_capture', 'instagram', 'reader-extension'),
  WHATSAPP: path.join(ROOT, 'data', 'whatsapp'),
  CALLS: path.join(ROOT, 'data', 'calls'),
  // Browser profile, Playwright install and browsers live on D: (C: is almost full). Never commit the profile.
  WA_PROFILE: process.env.CRM_WA_PROFILE || 'D:/DevCache/wa-profile',
  PLAYWRIGHT: process.env.CRM_PLAYWRIGHT || 'D:/DevCache/npm-global/node_modules/playwright',
  PLAYWRIGHT_BROWSERS: 'D:/DevCache/ms-playwright',
  APPS_SCRIPT: path.join(ROOT, '03_sheet', 'apps-script'),
  DOWNLOADS: 'D:/Downloads',
  TICKETS_CSV: 'D:/Downloads/IG LEAD Tracker - Tickets.csv',
  // Reader service token lives outside the repo; never print or commit it.
  READER_TOKEN: process.env.CRM_READER_TOKEN || 'D:/DevCache/secrets/reader-token.txt',
  // Shared secret between the PC and the Worker's /hook/pc routes (Worker secret HOOK_TOKEN); never print or commit it.
  HOOK_TOKEN: process.env.CRM_HOOK_TOKEN || 'D:/DevCache/secrets/hook-token.txt',
  // Service-account key lives outside the repo; never print or commit its contents.
  // Meta API token (Instagram sign-in, system user) lives outside the repo; never print, log or commit it.
  META_TOKEN: process.env.CRM_META_TOKEN_FILE || 'D:/DevCache/secrets/meta-ig-token.txt',
  SA_KEY: process.env.CRM_SA_KEY || 'D:/DevCache/secrets/crm-sheets-sa.json',
};

// Non-enumerable so Object.entries(paths) yields path strings only.
Object.defineProperty(paths, 'ensureDir', {
  value: function ensureDir(p) {
    fs.mkdirSync(p, { recursive: true });
    return p;
  },
  enumerable: false,
});

module.exports = Object.freeze(paths);
