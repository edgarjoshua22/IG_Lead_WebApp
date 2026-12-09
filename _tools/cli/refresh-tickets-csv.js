/**
 * Promotes the freshest downloaded Tickets CSV to the canonical path lookup-thread.js reads.
 *
 * The browser step (navigate a tab to the CSV export URL) must happen first - this script
 * only does the filesystem half: find the newest "IG LEAD Tracker - Tickets*.csv" in
 * Downloads, verify it was actually downloaded just now (not a stale leftover), copy it
 * over the canonical name lookup-thread.js hardcodes.
 *
 * Usage: node _tools/cli/refresh-tickets-csv.js
 * Exits non-zero (and prints why) if it can't find a fresh-enough file - don't let a
 * sweep silently proceed on a stale snapshot.
 */
const fs = require('fs');
const path = require('path');

const P = require('../../_shared/lib/paths');
const DOWNLOADS = P.DOWNLOADS;
const CANONICAL = path.join(DOWNLOADS, 'IG LEAD Tracker - Tickets.csv');
const MAX_AGE_MS = 5 * 60 * 1000; // must have been downloaded in the last 5 minutes

const candidates = fs.readdirSync(DOWNLOADS)
  // Chrome names the export either "... Tickets (3).csv" or, sometimes,
  // "... Tickets - 2026-08-15T144745.737.csv" - accept both, or a real download
  // gets reported as "the export didn't fire".
  .filter(f => /^IG LEAD Tracker - Tickets(\s\(\d+\)|\s-\s[\d\-T.]+)?\.csv$/.test(f))
  .map(f => {
    const p = path.join(DOWNLOADS, f);
    return { f, p, mtime: fs.statSync(p).mtimeMs };
  })
  .sort((a, b) => b.mtime - a.mtime);

if (!candidates.length) {
  console.error('No "IG LEAD Tracker - Tickets*.csv" found in Downloads. Did the export download fire?');
  process.exit(1);
}

const newest = candidates[0];
const ageMs = Date.now() - newest.mtime;
if (ageMs > MAX_AGE_MS) {
  console.error(`Newest candidate (${newest.f}) is ${Math.round(ageMs / 1000)}s old - older than the ${MAX_AGE_MS / 1000}s freshness window. ` +
    `The export download probably didn't fire this run. Refusing to promote a stale file.`);
  process.exit(1);
}

fs.copyFileSync(newest.p, CANONICAL);
console.log(`OK: promoted "${newest.f}" (${Math.round(ageMs / 1000)}s old) -> "${CANONICAL}"`);
