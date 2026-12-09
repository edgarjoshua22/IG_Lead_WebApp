/**
 * IG LEAD ENGINE — Setup
 * Builds the entire spreadsheet: all tabs, headers, dropdowns, formatting.
 * Run setupSystem() once on a blank spreadsheet. Safe to re-run (idempotent).
 */

// ---------- Sheet names ----------
var SH_TICKETS    = 'Tickets';
var SH_ENGAGEMENT = 'Engagement';
var SH_CAPTURE    = 'Capture';
var SH_EXCLUDE    = 'Exclude';
var SH_TOUCHES    = 'Touches';
var SH_PRIORITY   = 'Priority';
var SH_CONFIG     = 'Config';
var SH_CONTENT    = 'Content';
var SH_DRIVERS    = 'Reply Drivers';

// ---------- Tickets column map (1-indexed) ----------
var T = {
  handle:1, profile_url:2, name:3, occupation:4, family:5, location:6,
  fitness_goal:7, biggest_struggle:8, hobbies_interests:9, recent_post_hooks:10,
  source:11, first_seen:12,
  last_engagement:13, last_reply_in:14, dm_silent_days:15,
  active_days_30d:16, engagement_total:17,
  warmth_1_5:18, warmth_display:19, suggested_warmth:20,
  priority_score:21, stage:22, lead_state:23, reopen_attempts:24,
  last_touch_out:25, hours_awaiting_reply:26,
  next_action:27, next_action_due:28, objection_blocker:29,
  call_agreed_at:30, call_datetime:31, zoom_link_sent:32, call_attended:33,
  outcome:34, dnc:35, she_follows_now:36, notes:37,
  why_now:38, suggested_angle:39, content_engaged:40,
  gender:41, thread_url:42, last_sender:43, call_booked_at:44, link_verified_at:45
};
var T_LAST = 45;

var TICKET_HEADERS = [
  'handle','profile_url','name','occupation','family','location',
  'fitness_goal','biggest_struggle','hobbies_interests','recent_post_hooks',
  'source','first_seen',
  'last_engagement','last_reply_in','dm_silent_days',
  'active_days_30d','engagement_total',
  'warmth_1_5','🔥','suggested_warmth',
  'priority_score','stage','lead_state','reopen_attempts',
  'last_touch_out','hours_awaiting_reply',
  'next_action','next_action_due','objection_blocker',
  'call_agreed_at','call_datetime','zoom_link_sent','call_attended',
  'outcome','dnc','she_follows_now','notes',
  'why_now','suggested_angle','content_engaged',
  'gender','thread_url','last_sender','call_booked_at','link_verified_at'
];

// Columns the script owns. Never type in these — recompute() overwrites them.
var COMPUTED_COLS = [
  T.profile_url, T.last_engagement, T.last_reply_in, T.dm_silent_days,
  T.active_days_30d, T.engagement_total, T.warmth_display, T.suggested_warmth,
  T.priority_score, T.lead_state, T.reopen_attempts, T.last_touch_out,
  T.hours_awaiting_reply, T.why_now, T.suggested_angle
];

// ---------- Vocabularies ----------
var V = {
  stages: ['0-New','1-Researched','2-Opened','3-Replied','4-Prequalifying',
           '4s-Stalled','5-Call Agreed','6-Call Booked','7-Call Done',
           '8-Client','9-Nurture','10-Lost'],
  types: ['dm_in','story_reply','comment','poll_vote','follow','story_like','post_like'],
  sources: ['story_like','poll_vote','comment','post_like','dm_in','story_reply','follow','referral','manual'],
  topics: ['transformation-result','workout-demo','nutrition-food','mindset-motivation',
           'behind-the-scenes','myth-busting','client-story','struggle-vulnerability',
           'question-poll','humour-relatable','offer-promo'],
  hooks: ['direct-question','bold-claim','personal-story','tip-list','before-after',
          'myth-correction','relatable-complaint','invitation-to-share'],
  angles: ['their-post-reference','their-engagement-reference','shared-interest',
           'goal-question','struggle-question','observation-compliment','reopen-new-angle'],
  formats: ['post','carousel','reel','story','poll','qa-sticker'],
  outcomes: ['','signed','not-now','no-budget','wrong-fit','ghosted','declined','time-waster'],
  excludeReasons: ['she_follows','fitness_coach','influencer','existing_client','personal_friend','manual','time_waster'],
  blockers: ['','time','price','confidence','tried-before','partner','injury','location','other'],
  attended: ['','attended','no_show','rescheduled']
};

// ---------- Default settings ----------
var DEFAULT_SETTINGS = [
  ['decay_rate', 0.93, 'Daily decay on engagement weight. Lower = forgets faster'],
  ['consistency_step', 0.25, 'Bonus per extra distinct active day'],
  ['consistency_cap', 2.5, 'Max consistency multiplier'],
  ['engagement_window_days', 30, 'Lookback for scoring'],
  ['recent_engagement_days', 7, 'Counts as "still engaging" for lead_state'],
  ['stalled_dm_silent_days', 5, 'DM silence before a replier counts as stalled'],
  ['reopen_cooldown_days', 7, 'Minimum gap between re-open attempts'],
  ['max_reopen_attempts', 3, 'After this, auto-route to 9-Nurture'],
  ['sla_replied_hours', 12, 'Reply SLA before red flag'],
  ['sla_call_agreed_hours', 12, 'Time to send the Zoom link'],
  ['brief_top_n', 10, 'How many priority leads in the daily brief'],
  ['min_touches_for_report', 50, 'Reply Drivers stays hidden below this'],
  ['min_content_for_report', 20, 'Reply Drivers stays hidden below this'],
  ['brief_email', '', 'Where the daily brief goes. Blank = spreadsheet owner'],
  ['timezone', 'Europe/Dublin', 'Used for all date formatting']
];

var DEFAULT_TYPE_WEIGHTS = [
  ['dm_in', 10], ['story_reply', 8], ['comment', 6], ['poll_vote', 4],
  ['follow', 3], ['story_like', 2], ['post_like', 1]
];

var DEFAULT_STAGE_MULT = [
  ['0-New', 1.0], ['1-Researched', 1.3], ['2-Opened', 0.4], ['3-Replied', 2.5],
  ['4-Prequalifying', 2.2], ['4s-Stalled', 1.4], ['5-Call Agreed', 2.6],
  ['6-Call Booked', 0.4], ['7-Call Done', 1.5], ['8-Client', 0],
  ['9-Nurture', 0.3], ['10-Lost', 0]
];

// Lurker-Warm overrides 2-Opened when they're still engaging
var LURKER_WARM_MULT = 0.9;


/** MAIN ENTRY POINT — run this once. */
function setupSystem() {
  var ss = SpreadsheetApp.getActive();
  buildConfig_(ss);
  buildTickets_(ss);
  buildEngagement_(ss);
  buildContent_(ss);
  buildCapture_(ss);
  buildExclude_(ss);
  buildTouches_(ss);
  buildPriority_(ss);
  buildDrivers_(ss);
  removeDefaultSheet_(ss);
  installTriggers_();
  ss.setSpreadsheetTimeZone(getSetting_('timezone') || 'Europe/Dublin');
  SpreadsheetApp.getUi().alert(
    'IG Lead Engine ready.\n\n' +
    'Next steps:\n' +
    '1. Config tab — set brief_email to your address\n' +
    '2. Paste her following list into Exclude (reason: she_follows)\n' +
    '3. Log her posts in Content\n' +
    '4. Start daily capture on the Capture tab\n\n' +
    'Menu: "IG Lead Engine" in the toolbar.');
}

function sheet_(ss, name) {
  var sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  return sh;
}

function headerRow_(sh, headers, freezeCols) {
  sh.getRange(1, 1, 1, headers.length).setValues([headers])
    .setFontWeight('bold').setBackground('#1f2d3d').setFontColor('#ffffff')
    .setVerticalAlignment('middle').setWrap(true);
  sh.setFrozenRows(1);
  if (freezeCols) sh.setFrozenColumns(freezeCols);
  if (sh.getMaxColumns() > headers.length) {
    sh.deleteColumns(headers.length + 1, sh.getMaxColumns() - headers.length);
  }
}

/** A new sheet only has 26 columns; Tickets needs 39. Widen before writing. */
function ensureColumns_(sh, needed) {
  if (sh.getMaxColumns() < needed) {
    sh.insertColumnsAfter(sh.getMaxColumns(), needed - sh.getMaxColumns());
  }
}

function dropdown_(sh, col, values, startRow) {
  var rule = SpreadsheetApp.newDataValidation()
    .requireValueInList(values, true).setAllowInvalid(false).build();
  sh.getRange(startRow || 2, col, sh.getMaxRows() - (startRow || 2) + 1, 1)
    .setDataValidation(rule);
}

function checkbox_(sh, col, startRow) {
  sh.getRange(startRow || 2, col, sh.getMaxRows() - (startRow || 2) + 1, 1)
    .insertCheckboxes();
}


// ---------------- CONFIG ----------------
function buildConfig_(ss) {
  var sh = sheet_(ss, SH_CONFIG);
  sh.clear();

  sh.getRange('A1:C1').setValues([['SETTING','VALUE','NOTES']]).setFontWeight('bold');
  sh.getRange(2, 1, DEFAULT_SETTINGS.length, 3).setValues(DEFAULT_SETTINGS);

  sh.getRange('E1:F1').setValues([['ENGAGEMENT TYPE','WEIGHT']]).setFontWeight('bold');
  sh.getRange(2, 5, DEFAULT_TYPE_WEIGHTS.length, 2).setValues(DEFAULT_TYPE_WEIGHTS);

  sh.getRange('H1:I1').setValues([['STAGE','MULTIPLIER']]).setFontWeight('bold');
  sh.getRange(2, 8, DEFAULT_STAGE_MULT.length, 2).setValues(DEFAULT_STAGE_MULT);

  // Vocabulary lists, one per column from K
  var vocab = [
    ['STAGES', V.stages], ['SOURCES', V.sources], ['TOPICS', V.topics],
    ['HOOKS', V.hooks], ['ANGLES', V.angles], ['FORMATS', V.formats],
    ['OUTCOMES', V.outcomes], ['EXCLUDE REASONS', V.excludeReasons],
    ['BLOCKERS', V.blockers], ['ATTENDED', V.attended], ['TYPES', V.types]
  ];
  vocab.forEach(function (v, i) {
    var col = 11 + i; // K = 11
    sh.getRange(1, col).setValue(v[0]).setFontWeight('bold');
    if (v[1].length) {
      sh.getRange(2, col, v[1].length, 1)
        .setValues(v[1].map(function (x) { return [x]; }));
    }
  });

  sh.getRange('A1:C1').setBackground('#1f2d3d').setFontColor('#fff');
  sh.getRange('E1:F1').setBackground('#1f2d3d').setFontColor('#fff');
  sh.getRange('H1:I1').setBackground('#1f2d3d').setFontColor('#fff');
  sh.getRange(1, 11, 1, vocab.length).setBackground('#1f2d3d').setFontColor('#fff');
  sh.setColumnWidth(1, 200); sh.setColumnWidth(3, 320);
  sh.setFrozenRows(1);
}


// ---------------- TICKETS ----------------
function buildTickets_(ss) {
  var sh = sheet_(ss, SH_TICKETS);
  ensureColumns_(sh, TICKET_HEADERS.length);
  headerRow_(sh, TICKET_HEADERS, 3);

  dropdown_(sh, T.source, V.sources);
  dropdown_(sh, T.stage, V.stages);
  dropdown_(sh, T.outcome, V.outcomes);
  dropdown_(sh, T.objection_blocker, V.blockers);
  dropdown_(sh, T.call_attended, V.attended);
  checkbox_(sh, T.zoom_link_sent);
  checkbox_(sh, T.dnc);
  checkbox_(sh, T.she_follows_now);

  var warmthRule = SpreadsheetApp.newDataValidation()
    .requireNumberBetween(1, 5).setAllowInvalid(false)
    .setHelpText('1 to 5').build();
  sh.getRange(2, T.warmth_1_5, sh.getMaxRows() - 1, 1).setDataValidation(warmthRule);

  // Grey out script-owned columns so nobody types in them
  COMPUTED_COLS.forEach(function (c) {
    sh.getRange(2, c, sh.getMaxRows() - 1, 1).setBackground('#f3f3f3');
    sh.getRange(1, c).setBackground('#4a5568');
  });

  sh.setColumnWidth(T.handle, 150);
  [T.biggest_struggle, T.recent_post_hooks, T.notes, T.why_now, T.suggested_angle]
    .forEach(function (c) { sh.setColumnWidth(c, 260); });

  applyTicketFormatting_(sh);
}

function applyTicketFormatting_(sh) {
  var rows = sh.getMaxRows() - 1;
  var rules = [];

  // SLA breach on replied leads.
  // Conditional-format custom formulas cannot reference another sheet, so the
  // threshold is a fixed fallback here (matches the Config default). The real,
  // Config-driven SLA check lives in recomputeAll()/settings_() and the daily
  // brief — this rule is a visual convenience only, not the source of truth.
  rules.push(SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied('=AND($V2="3-Replied",$Z2>12)')
    .setBackground('#f4c7c3')
    .setRanges([sh.getRange(2, 1, rows, T_LAST)]).build());

  // Agreed but no Zoom link — the booking leak (same-sheet columns, fine as-is)
  rules.push(SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied('=AND($AD2<>"",$AF2=FALSE)')
    .setBackground('#fce8b2')
    .setRanges([sh.getRange(2, 1, rows, T_LAST)]).build());

  // DNC — dimmed. The she_follows/coach Exclude-sheet case can't be checked
  // here for the same cross-sheet reason; those rows are correctly hidden from
  // the Priority tab by recomputeAll() regardless, which is the view that matters.
  rules.push(SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied('=$AI2=TRUE')
    .setFontColor('#999999')
    .setRanges([sh.getRange(2, 1, rows, T_LAST)]).build());

  sh.setConditionalFormatRules(rules);
}


// ---------------- ENGAGEMENT ----------------
function buildEngagement_(ss) {
  var sh = sheet_(ss, SH_ENGAGEMENT);
  headerRow_(sh, ['timestamp','handle','type','content_id','detail','logged_by'], 2);
  dropdown_(sh, 3, V.types);
  sh.setColumnWidth(1, 150); sh.setColumnWidth(2, 150); sh.setColumnWidth(5, 300);
  sh.getRange(2, 1, sh.getMaxRows() - 1, 1).setNumberFormat('yyyy-mm-dd hh:mm');
}


// ---------------- CONTENT ----------------
function buildContent_(ss) {
  var sh = sheet_(ss, SH_CONTENT);
  headerRow_(sh, ['content_id','date','format','topic_tag','hook_type',
                  'caption_summary','engagements','new_leads','replies','calls'], 2);
  dropdown_(sh, 3, V.formats);
  dropdown_(sh, 4, V.topics);
  dropdown_(sh, 5, V.hooks);
  sh.getRange(2, 2, sh.getMaxRows() - 1, 1).setNumberFormat('yyyy-mm-dd');
  sh.setColumnWidth(1, 170); sh.setColumnWidth(6, 340);
  [7,8,9,10].forEach(function (c) {
    sh.getRange(2, c, sh.getMaxRows() - 1, 1).setBackground('#f3f3f3');
    sh.getRange(1, c).setBackground('#4a5568');
  });
}


// ---------------- CAPTURE ----------------
function buildCapture_(ss) {
  var sh = sheet_(ss, SH_CAPTURE);
  sh.clear();
  sh.getRange('A1').setValue('DAILY CAPTURE')
    .setFontSize(16).setFontWeight('bold');
  sh.getRange('A2').setValue(
    'Paste handles below, pick the type and which content they came from, then run ' +
    'IG Lead Engine ▸ Run Capture. One line or comma-separated. The @ is optional.')
    .setWrap(true).setFontColor('#666');
  sh.getRange('A2:D2').merge();

  sh.getRange('A4').setValue('Engagement type').setFontWeight('bold');
  sh.getRange('A5').setValue('Which content').setFontWeight('bold');
  sh.getRange('A6').setValue('Date').setFontWeight('bold');
  sh.getRange('A8').setValue('Handles').setFontWeight('bold');

  var inputs = sh.getRange('B4:B6');
  inputs.setBackground('#fff8dc').setBorder(true, true, true, true, false, false);

  var typeRule = SpreadsheetApp.newDataValidation()
    .requireValueInList(V.types, true).setAllowInvalid(false).build();
  sh.getRange('B4').setDataValidation(typeRule).setValue('story_like');

  var contentRule = SpreadsheetApp.newDataValidation()
    .requireValueInRange(ss.getSheetByName(SH_CONTENT).getRange('A2:A1000'), true)
    .setAllowInvalid(true).build();
  sh.getRange('B5').setDataValidation(contentRule);

  sh.getRange('B6').setFormula('=TODAY()').setNumberFormat('yyyy-mm-dd');

  sh.getRange('B8:B60').setBackground('#fff8dc')
    .setBorder(true, true, true, true, false, false);

  sh.getRange('D4').setValue('Last run:').setFontWeight('bold');
  sh.getRange('D5').setValue('Added:').setFontWeight('bold');
  sh.getRange('D6').setValue('Skipped (dupes):').setFontWeight('bold');
  sh.getRange('D7').setValue('Excluded:').setFontWeight('bold');
  sh.getRange('D8').setValue('New tickets:').setFontWeight('bold');

  sh.setColumnWidth(1, 160); sh.setColumnWidth(2, 260);
  sh.setColumnWidth(3, 30);  sh.setColumnWidth(4, 130); sh.setColumnWidth(5, 100);
}


// ---------------- EXCLUDE ----------------
function buildExclude_(ss) {
  var sh = sheet_(ss, SH_EXCLUDE);
  headerRow_(sh, ['handle','reason','added_on'], 1);
  dropdown_(sh, 2, V.excludeReasons);
  sh.setColumnWidth(1, 180); sh.setColumnWidth(2, 160);
  sh.getRange(2, 3, sh.getMaxRows() - 1, 1).setNumberFormat('yyyy-mm-dd');
}


// ---------------- TOUCHES ----------------
function buildTouches_(ss) {
  var sh = sheet_(ss, SH_TOUCHES);
  headerRow_(sh, ['timestamp','handle','stage_at_send','angle_used',
                  'message_sent','got_reply','reply_gap_hours','is_reopen'], 2);
  dropdown_(sh, 3, V.stages);
  dropdown_(sh, 4, V.angles);
  checkbox_(sh, 6);
  checkbox_(sh, 8);
  sh.setColumnWidth(1, 150); sh.setColumnWidth(2, 150); sh.setColumnWidth(5, 420);
  sh.getRange(2, 1, sh.getMaxRows() - 1, 1).setNumberFormat('yyyy-mm-dd hh:mm');
}


// ---------------- PRIORITY ----------------
function buildPriority_(ss) {
  var sh = sheet_(ss, SH_PRIORITY);
  sh.clear();
  headerRow_(sh, ['#','name','handle','stage','heat','why now',
                  'suggested angle','next action'], 0);
  sh.setColumnWidth(1, 40);  sh.setColumnWidth(2, 150); sh.setColumnWidth(3, 160);
  sh.setColumnWidth(4, 130); sh.setColumnWidth(5, 110); sh.setColumnWidth(6, 420);
  sh.setColumnWidth(7, 300); sh.setColumnWidth(8, 220);
  sh.getRange(2, 1, sh.getMaxRows() - 1, 8).setWrap(true).setVerticalAlignment('top');
}


// ---------------- REPLY DRIVERS ----------------
function buildDrivers_(ss) {
  var sh = sheet_(ss, SH_DRIVERS);
  sh.clear();
  sh.getRange('A1').setValue('REPLY DRIVERS').setFontSize(16).setFontWeight('bold');
  sh.getRange('A2').setValue('Run IG Lead Engine ▸ Build Reply Drivers Report')
    .setFontColor('#666');
  sh.setColumnWidth(1, 240); sh.setColumnWidth(2, 110); sh.setColumnWidth(3, 110);
  sh.setColumnWidth(4, 110); sh.setColumnWidth(5, 110); sh.setColumnWidth(6, 110);
}


function removeDefaultSheet_(ss) {
  var d = ss.getSheetByName('Sheet1');
  if (d && ss.getSheets().length > 1 && d.getLastRow() === 0) ss.deleteSheet(d);
}


function installTriggers_() {
  // sendDailyBrief is listed only so a stale trigger from an older install is removed.
  var wanted = { 'recomputeAll': true, 'sendDailyBrief': true,
                 'checkRecomputeRequest': true, 'alertCheck': true };
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (wanted[t.getHandlerFunction()]) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('recomputeAll').timeBased().everyHours(4).create();
  ScriptApp.newTrigger('checkRecomputeRequest').timeBased().everyMinutes(5).create();
  ScriptApp.newTrigger('alertCheck').timeBased().everyMinutes(15).create();
}

/**
 * Phase 2 cut-over. Public (no trailing underscore) so it shows in the editor's Run
 * dropdown. Run once after clasp push: installs the 3 triggers, then recomputes.
 */
function upgradePhase2() {
  installTriggers_();
  recomputeAll();
}
