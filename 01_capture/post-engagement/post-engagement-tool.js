/**
 * Post Engagement Lead Scanner — data operations CLI.
 *
 * Subcommands:
 *   init                                         Create directory structure
 *   add-engagers <post_id> <like|comment> <path>  Store scraped engagers for a post
 *   merge                                        Deduplicate across posts, count cross-post frequency
 *   filter                                       Cross-reference against Tickets/Exclude/following
 *   add-profile <handle> <F|M|unclear> [notes]   Record gender assessment
 *   add-dm <handle> <true|false> <interested|not_interested|neutral|unknown> [summary]
 *   classify                                     Apply all filters, produce final results
 *   has-thread-index                             Build has-thread set from local data (no browser)
 *   status                                       Progress report
 *   export-batch                                 Generate Apps Script for sheet push
 *   verify                                       Check Tickets CSV for every handle the batch claimed to create
 *   reset                                        Clear all data for a fresh run
 */
const fs = require('fs');
const path = require('path');

const P = require('../../_shared/lib/paths');
const BASE = P.POST_ENGAGEMENT;
const RAW = path.join(BASE, 'raw');
const PROFILES = path.join(BASE, 'profiles');
const DM_CHECKS = path.join(BASE, 'dm-checks');
const TRANSCRIPTS_ROOT = P.TRANSCRIPTS;
const LEDGER = P.LEDGER;
const CSV = P.TICKETS_CSV;
const FOLLOWING = P.FOLLOWING;

const norm = (h) => String(h || '').toLowerCase().replace(/^@/, '').replace(/\s+/g, '').trim();

function parseCsvLine(line) {
  const out = []; let cur = ''; let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') inQ = false;
      else cur += c;
    } else {
      if (c === '"') inQ = true;
      else if (c === ',') { out.push(cur); cur = ''; }
      else cur += c;
    }
  }
  out.push(cur);
  return out;
}

function readJson(p) {
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function writeJson(p, data) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(data, null, 2));
}

function stateFile() { return path.join(BASE, 'state.json'); }
function candidatesFile() { return path.join(BASE, 'candidates.json'); }
function resultsFile() { return path.join(BASE, 'results.json'); }
function excludeFile() { return path.join(BASE, 'exclude-snapshot.json'); }
function threadIndexFile() { return path.join(BASE, 'thread-index.json'); }

// ─── INIT ───────────────────────────────────────────────────────────────────
function cmdInit() {
  [BASE, RAW, PROFILES, DM_CHECKS].forEach(d => fs.mkdirSync(d, { recursive: true }));
  if (!fs.existsSync(stateFile())) {
    writeJson(stateFile(), {
      phase: 'INIT',
      posts: [],
      posts_scraped: 0,
      posts_total: 0,
      current_post_index: 0,
      candidates_total: 0,
      profiles_done: 0,
      profiling_batch: 0,
      dm_checks_done: 0,
      dm_checks_total: 0,
      last_updated: new Date().toISOString()
    });
  }
  console.log('INIT_OK directories created at', BASE);
}

// ─── ADD-ENGAGERS ───────────────────────────────────────────────────────────
function cmdAddEngagers() {
  const postId = process.argv[3];
  const type = process.argv[4]; // like | comment
  const jsonPath = process.argv[5];
  if (!postId || !type || !jsonPath) {
    console.error('usage: add-engagers <post_id> <like|comment> <json_path>');
    process.exit(1);
  }
  if (!['like', 'comment'].includes(type)) {
    console.error('type must be "like" or "comment"');
    process.exit(1);
  }
  const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const postDir = path.join(RAW, postId);
  fs.mkdirSync(postDir, { recursive: true });
  const outFile = type === 'like' ? 'likers.json' : 'commenters.json';
  writeJson(path.join(postDir, outFile), data);
  console.log(`SAVED ${data.length} ${type}s for post ${postId}`);
}

// ─── MERGE ──────────────────────────────────────────────────────────────────
function cmdMerge() {
  if (!fs.existsSync(RAW)) { console.error('No raw data. Run scraping first.'); process.exit(1); }
  const posts = fs.readdirSync(RAW).filter(d => fs.statSync(path.join(RAW, d)).isDirectory());
  if (!posts.length) { console.error('No post data found in raw/.'); process.exit(1); }

  // handle -> { display_name, posts_engaged: Set, engagement_types: Set, comments: [] }
  const merged = {};

  posts.forEach(postId => {
    const likersPath = path.join(RAW, postId, 'likers.json');
    const commentersPath = path.join(RAW, postId, 'commenters.json');

    if (fs.existsSync(likersPath)) {
      const likers = JSON.parse(fs.readFileSync(likersPath, 'utf8'));
      likers.forEach(l => {
        const h = norm(l.handle || l.username);
        if (!h) return;
        if (!merged[h]) merged[h] = { display_name: l.display_name || '', posts_engaged: new Set(), engagement_types: new Set(), comments: [] };
        merged[h].posts_engaged.add(postId);
        merged[h].engagement_types.add('like');
        if (l.display_name) merged[h].display_name = l.display_name;
      });
    }

    if (fs.existsSync(commentersPath)) {
      const commenters = JSON.parse(fs.readFileSync(commentersPath, 'utf8'));
      commenters.forEach(c => {
        const h = norm(c.handle || c.username);
        if (!h) return;
        if (!merged[h]) merged[h] = { display_name: c.display_name || '', posts_engaged: new Set(), engagement_types: new Set(), comments: [] };
        merged[h].posts_engaged.add(postId);
        merged[h].engagement_types.add('comment');
        if (c.display_name) merged[h].display_name = c.display_name;
        if (c.comment_text) merged[h].comments.push({ post: postId, text: c.comment_text });
      });
    }
  });

  // Convert sets to arrays for JSON serialization
  const result = Object.entries(merged).map(([handle, data]) => ({
    handle,
    display_name: data.display_name,
    posts_engaged: data.posts_engaged.size,
    engagement_types: [...data.engagement_types].sort().join('+'),
    source_posts: [...data.posts_engaged],
    is_commenter: data.engagement_types.has('comment'),
    comments: data.comments
  })).sort((a, b) => b.posts_engaged - a.posts_engaged || a.handle.localeCompare(b.handle));

  writeJson(path.join(BASE, 'merged.json'), result);
  console.log(`MERGED ${result.length} unique engagers across ${posts.length} posts`);
}

// ─── FILTER ─────────────────────────────────────────────────────────────────
function cmdFilter() {
  const mergedPath = path.join(BASE, 'merged.json');
  if (!fs.existsSync(mergedPath)) { console.error('Run merge first.'); process.exit(1); }
  const merged = JSON.parse(fs.readFileSync(mergedPath, 'utf8'));

  // Build Tickets handle set
  const ticketHandles = new Set();
  if (fs.existsSync(CSV)) {
    const lines = fs.readFileSync(CSV, 'utf8').split('\n').filter(Boolean);
    for (let i = 1; i < lines.length; i++) {
      const row = parseCsvLine(lines[i]);
      const h = norm(row[0]);
      if (h) ticketHandles.add(h);
    }
  }

  // Build Exclude set
  const excludeSet = {};
  const exSnap = readJson(excludeFile());
  if (exSnap && Array.isArray(exSnap)) {
    exSnap.forEach(e => { excludeSet[norm(e.handle)] = e.reason || 'unknown'; });
  }

  // Build following set
  const following = new Set();
  if (fs.existsSync(FOLLOWING)) {
    fs.readFileSync(FOLLOWING, 'utf8').split('\n').map(s => s.trim().toLowerCase()).filter(Boolean)
      .forEach(h => following.add(h));
  }

  // Also exclude coach's own handle
  ticketHandles.add('coach_');
  excludeSet['coach_'] = 'self';

  const candidates = [];
  const excluded = [];
  let existingTicketCount = 0, excludeSheetCount = 0;

  merged.forEach(entry => {
    const h = entry.handle;

    if (ticketHandles.has(h)) {
      excluded.push({ ...entry, exclusion_reason: 'existing_ticket', status: 'EXCLUDED' });
      existingTicketCount++;
      return;
    }

    if (excludeSet[h]) {
      excluded.push({ ...entry, exclusion_reason: excludeSet[h], status: 'EXCLUDED' });
      excludeSheetCount++;
      return;
    }

    candidates.push({
      ...entry,
      mutual_follow: following.has(h),
      status: 'PENDING_PROFILE'
    });
  });

  writeJson(candidatesFile(), candidates);
  writeJson(path.join(BASE, 'excluded.json'), excluded);

  const total = merged.length;
  const pct = total ? Math.round(((existingTicketCount + excludeSheetCount) / total) * 100) : 0;
  console.log(`FILTER RESULTS:`);
  console.log(`  Total engagers: ${total}`);
  console.log(`  Excluded (existing ticket): ${existingTicketCount}`);
  console.log(`  Excluded (Exclude sheet): ${excludeSheetCount}`);
  console.log(`  Candidates remaining: ${candidates.length}`);
  console.log(`  Exclusion rate: ${pct}%`);
  if (pct > 80) {
    console.log(`  ⚠ WARNING: ${pct}% excluded — most are probably she_follows entries. Consider softening the Exclude filter.`);
  }
}

// ─── HAS-THREAD-INDEX ───────────────────────────────────────────────────────
function cmdHasThreadIndex() {
  const threadHandles = new Set();

  // Source 1: local transcript store
  if (fs.existsSync(TRANSCRIPTS_ROOT)) {
    fs.readdirSync(TRANSCRIPTS_ROOT)
      .filter(h => fs.existsSync(path.join(TRANSCRIPTS_ROOT, h, 'meta.json')))
      .forEach(h => threadHandles.add(norm(h)));
  }

  // Source 2: live sweep ledger
  if (fs.existsSync(LEDGER)) {
    fs.readFileSync(LEDGER, 'utf8').split('\n').filter(Boolean).forEach(line => {
      try {
        const entry = JSON.parse(line);
        if (entry.thread && entry.real_handle) threadHandles.add(norm(entry.real_handle));
      } catch (e) { /* skip malformed lines */ }
    });
  }

  // Source 3: Tickets CSV — rows with non-empty last_reply_in
  if (fs.existsSync(CSV)) {
    const lines = fs.readFileSync(CSV, 'utf8').split('\n').filter(Boolean);
    const header = parseCsvLine(lines[0]);
    const replyIdx = header.indexOf('last_reply_in');
    const handleIdx = header.indexOf('handle');
    if (replyIdx >= 0 && handleIdx >= 0) {
      for (let i = 1; i < lines.length; i++) {
        const row = parseCsvLine(lines[i]);
        if (row[replyIdx] && row[replyIdx].trim()) {
          threadHandles.add(norm(row[handleIdx]));
        }
      }
    }
  }

  writeJson(threadIndexFile(), [...threadHandles]);
  console.log(`THREAD_INDEX: ${threadHandles.size} handles with known DM threads`);
}

// ─── ADD-PROFILE ────────────────────────────────────────────────────────────
function cmdAddProfile() {
  const handle = norm(process.argv[3]);
  const gender = process.argv[4];
  const notes = process.argv.slice(5).join(' ') || '';
  if (!handle || !gender) {
    console.error('usage: add-profile <handle> <F|M|unclear> [notes]');
    process.exit(1);
  }
  if (!['F', 'M', 'unclear'].includes(gender)) {
    console.error('gender must be F, M, or unclear');
    process.exit(1);
  }
  writeJson(path.join(PROFILES, `${handle}.json`), {
    handle, gender, notes,
    assessed_at: new Date().toISOString()
  });
  console.log(`PROFILE ${handle}: ${gender}${notes ? ' — ' + notes : ''}`);
}

// ─── ADD-DM ─────────────────────────────────────────────────────────────────
function cmdAddDm() {
  const handle = norm(process.argv[3]);
  const hasThread = process.argv[4];
  const interest = process.argv[5];
  const summary = process.argv.slice(6).join(' ') || '';
  if (!handle || !hasThread || !interest) {
    console.error('usage: add-dm <handle> <true|false> <interested|not_interested|neutral> [summary]');
    process.exit(1);
  }
  if (!['true', 'false'].includes(hasThread)) {
    console.error('has_thread must be true or false');
    process.exit(1);
  }
  if (!['interested', 'not_interested', 'neutral', 'unknown'].includes(interest)) {
    console.error('interest must be interested, not_interested, neutral, or unknown');
    process.exit(1);
  }
  writeJson(path.join(DM_CHECKS, `${handle}.json`), {
    handle,
    has_thread: hasThread === 'true',
    interest,
    summary,
    checked_at: new Date().toISOString()
  });
  console.log(`DM_CHECK ${handle}: thread=${hasThread}, interest=${interest}`);
}

// ─── CLASSIFY ───────────────────────────────────────────────────────────────
function cmdClassify() {
  const candidates = readJson(candidatesFile());
  if (!candidates) { console.error('No candidates.json. Run filter first.'); process.exit(1); }

  const results = candidates.map(c => {
    const profile = readJson(path.join(PROFILES, `${c.handle}.json`));
    const dm = readJson(path.join(DM_CHECKS, `${c.handle}.json`));

    let status = 'QUALIFIED';
    let exclusion_reason = '';
    let ticket_created = false;

    const gender = profile ? profile.gender : 'unknown';

    if (gender === 'M') {
      status = 'EXCLUDED';
      exclusion_reason = 'male';
    } else if (gender === 'unclear' || gender === 'unknown') {
      status = 'FLAGGED';
      exclusion_reason = 'unclear_gender';
    }

    if (status !== 'EXCLUDED' && dm && dm.interest === 'not_interested') {
      status = 'EXCLUDED';
      const summary = (dm.summary || '').toLowerCase();
      if (summary.includes('existing client') || summary.includes('existing_client') || summary.includes('paying client')) {
        exclusion_reason = 'existing_client';
      } else if (summary.includes('fitness coach') || summary.includes('fitness_coach') || summary.includes('gym owner') || summary.includes('trainer') || summary.includes('pt business')) {
        exclusion_reason = 'fitness_coach';
      } else if (summary.includes('personal friend') || summary.includes('close friend') || summary.includes('industry peer')) {
        exclusion_reason = 'personal_friend';
      } else {
        exclusion_reason = 'declined_coaching';
      }
    }

    if (status === 'QUALIFIED') {
      ticket_created = true;
    }

    return {
      handle: c.handle,
      display_name: c.display_name,
      posts_engaged: c.posts_engaged,
      engagement_types: c.engagement_types,
      source_posts: c.source_posts,
      gender,
      gender_notes: profile ? profile.notes : '',
      mutual_follow: c.mutual_follow || false,
      has_dm: dm ? dm.has_thread : false,
      dm_summary: dm ? dm.summary : '',
      interest: dm ? dm.interest : 'unknown',
      status,
      exclusion_reason,
      ticket_created,
      comments: c.comments || []
    };
  });

  // Sort: QUALIFIED first (by posts_engaged desc), then FLAGGED, then EXCLUDED
  const order = { QUALIFIED: 0, FLAGGED: 1, EXCLUDED: 2 };
  results.sort((a, b) => {
    if (order[a.status] !== order[b.status]) return order[a.status] - order[b.status];
    if (b.posts_engaged !== a.posts_engaged) return b.posts_engaged - a.posts_engaged;
    return a.handle.localeCompare(b.handle);
  });

  writeJson(resultsFile(), results);

  const qualified = results.filter(r => r.status === 'QUALIFIED').length;
  const flagged = results.filter(r => r.status === 'FLAGGED').length;
  const excluded = results.filter(r => r.status === 'EXCLUDED').length;
  console.log(`CLASSIFY RESULTS:`);
  console.log(`  QUALIFIED (ticket will be created): ${qualified}`);
  console.log(`  FLAGGED (needs manual review): ${flagged}`);
  console.log(`  EXCLUDED: ${excluded}`);
  if (qualified) {
    console.log(`  Qualified handles: ${results.filter(r => r.status === 'QUALIFIED').map(r => r.handle).join(', ')}`);
  }
}

// ─── STATUS ─────────────────────────────────────────────────────────────────
function cmdStatus() {
  const state = readJson(stateFile());
  console.log('=== Post Engagement Scan Status ===');
  if (!state) { console.log('Not initialized. Run init first.'); return; }
  console.log(`Phase: ${state.phase}`);
  console.log(`Posts: ${state.posts_scraped}/${state.posts_total} scraped`);

  const merged = readJson(path.join(BASE, 'merged.json'));
  if (merged) console.log(`Total unique engagers: ${merged.length}`);

  const candidates = readJson(candidatesFile());
  if (candidates) console.log(`Candidates after filter: ${candidates.length}`);

  const profileCount = fs.existsSync(PROFILES) ? fs.readdirSync(PROFILES).filter(f => f.endsWith('.json')).length : 0;
  if (candidates) console.log(`Profiles assessed: ${profileCount}/${candidates.length}`);

  const dmCount = fs.existsSync(DM_CHECKS) ? fs.readdirSync(DM_CHECKS).filter(f => f.endsWith('.json')).length : 0;
  const threadIndex = readJson(threadIndexFile());
  const dmTarget = threadIndex ? candidates ? candidates.filter(c => threadIndex.includes(c.handle) || c.is_commenter).length : '?' : '?';
  console.log(`DM checks: ${dmCount}/${dmTarget}`);

  const results = readJson(resultsFile());
  if (results) {
    const q = results.filter(r => r.status === 'QUALIFIED').length;
    const f = results.filter(r => r.status === 'FLAGGED').length;
    const e = results.filter(r => r.status === 'EXCLUDED').length;
    console.log(`Results: ${q} qualified, ${f} flagged, ${e} excluded`);
  }
}

// ─── EXPORT-BATCH ───────────────────────────────────────────────────────────
function noteFor(q) {
  var bits = [];
  var base = (q.notes || q.dm_summary || '').trim();
  if (base) bits.push(base);
  if (q.mutual_follow) bits.push('she follows them');
  if (q.gender_notes) bits.push(q.gender_notes);
  bits.push('from post-engagement scan ' + (q.source_posts || []).join(', '));
  return bits.join(' | ').slice(0, 300);
}

function cmdExportBatch() {
  const results = readJson(resultsFile());
  if (!results) { console.error('No results.json. Run classify first.'); process.exit(1); }

  const state = readJson(stateFile());
  const posts = state ? state.posts : [];

  const qualified = results.filter(r => r.status === 'QUALIFIED');
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin' }).format(new Date());

  // Generate the Apps Script function
  let gs = '';
  var fnName = process.argv[3] || 'postEngagementPush';
  gs += `function ${fnName}() {\n`;
  gs += `  var ss = SpreadsheetApp.getActive();\n`;
  gs += `  var tk = ss.getSheetByName('Tickets');\n`;
  gs += `  var eng = ss.getSheetByName('Engagement');\n\n`;

  // Part A: Create/clear "Post Leads" tab
  gs += `  // --- Post Leads tab ---\n`;
  gs += `  var plName = 'Post Leads';\n`;
  gs += `  var pl = ss.getSheetByName(plName);\n`;
  gs += `  if (pl) { pl.clear(); } else { pl = ss.insertSheet(plName); }\n`;
  gs += `  var plHeaders = ['handle','display_name','posts_engaged','engagement_types','source_posts','gender','mutual_follow','has_dm','dm_summary','interest','status','exclusion_reason','ticket_created'];\n`;
  gs += `  pl.getRange(1, 1, 1, plHeaders.length).setValues([plHeaders]).setFontWeight('bold').setBackground('#1f2d3d').setFontColor('#fff');\n`;
  gs += `  pl.setFrozenRows(1);\n\n`;

  // Write all results to Post Leads tab
  if (results.length) {
    gs += `  var plData = [\n`;
    results.forEach((r, i) => {
      const row = [
        r.handle,
        r.display_name,
        r.posts_engaged,
        r.engagement_types,
        (r.source_posts || []).join(', '),
        r.gender,
        r.mutual_follow ? 'yes' : 'no',
        r.has_dm ? 'yes' : 'no',
        (r.dm_summary || '').slice(0, 200),
        r.interest,
        r.status,
        r.exclusion_reason,
        r.ticket_created ? 'yes' : 'no'
      ];
      gs += `    ${JSON.stringify(row)}${i < results.length - 1 ? ',' : ''}\n`;
    });
    gs += `  ];\n`;
    gs += `  pl.getRange(2, 1, plData.length, plHeaders.length).setValues(plData);\n\n`;

    // Color coding
    gs += `  // Color coding: green=QUALIFIED, yellow=FLAGGED, red=EXCLUDED\n`;
    gs += `  for (var i = 0; i < plData.length; i++) {\n`;
    gs += `    var status = plData[i][10];\n`;
    gs += `    var bg = status === 'QUALIFIED' ? '#d4edda' : status === 'FLAGGED' ? '#fff3cd' : '#f8d7da';\n`;
    gs += `    pl.getRange(i + 2, 1, 1, plHeaders.length).setBackground(bg);\n`;
    gs += `  }\n\n`;
  }

  // Part B: Create Ticket stubs for QUALIFIED
  if (qualified.length) {
    gs += `  // --- New Tickets (inserted at top) ---\n`;
    gs += `  var T_LAST = 40;\n`;
    gs += `  var newRows = [];\n`;
    qualified.forEach(q => {
      const source = q.engagement_types.includes('comment') ? 'comment' : 'post_like';
      const contentEngaged = (q.source_posts || []).join(', ');
      gs += `  (function() {\n`;
      gs += `    var r = new Array(T_LAST).fill('');\n`;
      gs += `    r[0] = ${JSON.stringify(q.handle)};\n`;
      gs += `    r[1] = ${JSON.stringify('https://instagram.com/' + q.handle)};\n`;
      gs += `    r[2] = ${JSON.stringify(q.display_name)};\n`;
      gs += `    r[10] = ${JSON.stringify(source)};\n`;
      gs += `    r[11] = new Date('${today}');\n`;
      gs += `    r[21] = ${JSON.stringify(q.stage || '0-New')};\n`;
      gs += `    r[31] = false; // zoom_link_sent\n`;
      gs += `    r[34] = false; // dnc\n`;
      gs += `    r[35] = false; // she_follows_now - NEVER set true, it is an exclusion switch\n`;
      gs += `    r[36] = ${JSON.stringify(noteFor(q))}; // notes\n`;
      gs += `    r[39] = ${JSON.stringify(contentEngaged)}; // content_engaged\n`;
      gs += `    newRows.push(r);\n`;
      gs += `  })();\n`;
    });
    gs += `  if (newRows.length) {\n`;
    gs += `    tk.insertRowsBefore(2, newRows.length);\n`;
    gs += `    tk.getRange(2, 1, newRows.length, T_LAST).setValues(newRows);\n`;
    gs += `  }\n\n`;
  }

  // Part C: Log Engagement rows
  gs += `  // --- Engagement rows ---\n`;
  gs += `  var engRows = [];\n`;
  gs += `  var stamp = new Date('${today}T10:00:00');\n`;
  gs += `  var user = Session.getActiveUser().getEmail() || 'post_scan';\n`;
  results.filter(r => r.status === 'QUALIFIED').forEach(q => {
    (q.source_posts || []).forEach(postId => {
      const types = q.engagement_types.split('+');
      types.forEach(t => {
        const engType = t === 'comment' ? 'comment' : 'post_like';
        gs += `  engRows.push([stamp, ${JSON.stringify(q.handle)}, '${engType}', ${JSON.stringify(postId)}, '', user]);\n`;
      });
    });
  });
  gs += `  if (engRows.length) {\n`;
  gs += `    eng.getRange(eng.getLastRow() + 1, 1, engRows.length, 6).setValues(engRows);\n`;
  gs += `  }\n\n`;

  gs += `  Logger.log('Post Engagement Push complete: ' + ${qualified.length} + ' tickets, ' + engRows.length + ' engagement rows, ' + ${results.length} + ' total in Post Leads tab');\n`;
  gs += `}\n`;

  // Write to file for easy copy
  const outPath = path.join(BASE, 'batch_function.gs');
  fs.writeFileSync(outPath, gs);
  console.log(`BATCH FUNCTION written to ${outPath}`);
  console.log(`  ${qualified.length} new tickets will be created`);
  console.log(`  ${results.length} rows in Post Leads tab`);

  // Also print the function to stdout for direct paste
  console.log('\n--- BEGIN APPS SCRIPT ---');
  console.log(gs);
  console.log('--- END APPS SCRIPT ---');
}

// ─── VERIFY ────────────────────────────────────────────────────────────────
function cmdVerify() {
  const results = readJson(resultsFile());
  if (!results) { console.error('No results.json. Run classify first.'); process.exit(1); }

  if (!fs.existsSync(CSV)) { console.error('Tickets CSV not found. Re-download first.'); process.exit(1); }
  const lines = fs.readFileSync(CSV, 'utf8').split('\n').filter(Boolean);
  const csvHandles = new Set();
  for (let i = 1; i < lines.length; i++) {
    const row = parseCsvLine(lines[i]);
    csvHandles.add(norm(row[0]));
  }

  const expected = results.filter(r => r.ticket_created).map(r => norm(r.handle));
  const missing = [];
  const found = [];

  expected.forEach(h => {
    if (csvHandles.has(h)) { found.push(h); }
    else { missing.push(h); }
  });

  console.log(`VERIFY: ${found.length}/${expected.length} handles confirmed in Tickets CSV`);
  if (missing.length) {
    console.log(`MISSING (${missing.length}):`);
    missing.forEach(h => console.log(`  ${h}`));
  } else if (expected.length) {
    console.log('All handles present.');
  } else {
    console.log('No tickets were expected.');
  }
}

// ─── RESET ──────────────────────────────────────────────────────────────────
function cmdReset() {
  if (fs.existsSync(BASE)) {
    fs.rmSync(BASE, { recursive: true, force: true });
    console.log('RESET: all post-engagement data cleared');
  } else {
    console.log('Nothing to reset');
  }
}

// ─── DISPATCH ───────────────────────────────────────────────────────────────
const cmd = process.argv[2];
const commands = {
  'init': cmdInit,
  'add-engagers': cmdAddEngagers,
  'merge': cmdMerge,
  'filter': cmdFilter,
  'has-thread-index': cmdHasThreadIndex,
  'add-profile': cmdAddProfile,
  'add-dm': cmdAddDm,
  'classify': cmdClassify,
  'status': cmdStatus,
  'export-batch': cmdExportBatch,
  'verify': cmdVerify,
  'reset': cmdReset
};

if (!cmd || !commands[cmd]) {
  console.error('usage: node post-engagement-tool.js <command>');
  console.error('commands: ' + Object.keys(commands).join(', '));
  process.exit(1);
}

commands[cmd]();
