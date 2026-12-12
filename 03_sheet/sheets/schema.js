// Ground truth for the IG LEAD Tracker as seen through the Sheets API.
// Validation lists were read from the live validation rules (see probe.js), not from V in 00_Setup.js.

// Tickets columns 1-40 mirror TICKET_HEADERS in 03_sheet/apps-script/00_Setup.js; 41-45 are new in Phase 2.
const TICKET_COLUMNS = [
  'handle', 'profile_url', 'name', 'occupation', 'family', 'location',
  'fitness_goal', 'biggest_struggle', 'hobbies_interests', 'recent_post_hooks',
  'source', 'first_seen',
  'last_engagement', 'last_reply_in', 'dm_silent_days',
  'active_days_30d', 'engagement_total',
  'warmth_1_5', '🔥', 'suggested_warmth',
  'priority_score', 'stage', 'lead_state', 'reopen_attempts',
  'last_touch_out', 'hours_awaiting_reply',
  'next_action', 'next_action_due', 'objection_blocker',
  'call_agreed_at', 'call_datetime', 'zoom_link_sent', 'call_attended',
  'outcome', 'dnc', 'she_follows_now', 'notes',
  'why_now', 'suggested_angle', 'content_engaged',
  'gender', 'thread_url', 'last_sender', 'call_booked_at', 'link_verified_at',
];

// name -> 1-based column index. Col 19 is keyed warmth_display, as in T.
const COL = {};
TICKET_COLUMNS.forEach((h, i) => { COL[i === 18 ? 'warmth_display' : h] = i + 1; });

// Computed by recomputeAll() (COMPUTED_COLS in 00_Setup.js) plus lead_state. Never written.
const READ_ONLY = new Set([
  'profile_url', 'last_engagement', 'last_reply_in', 'dm_silent_days',
  'active_days_30d', 'engagement_total', 'warmth_display', 'suggested_warmth',
  'priority_score', 'lead_state', 'reopen_attempts', 'last_touch_out',
  'hours_awaiting_reply', 'why_now', 'suggested_angle',
]);

// Written only through an explicit allowExclusionSwitch option.
const GUARDED = new Set(['she_follows_now']);

// Free text, written RAW so a leading = + - never becomes a formula or number.
const TEXT_COLS = new Set([
  'name', 'occupation', 'family', 'location', 'fitness_goal', 'biggest_struggle',
  'hobbies_interests', 'recent_post_hooks', 'next_action', 'notes', 'content_engaged', 'thread_url',
]);

// Typed user columns. Insert and update write these identically: a real boolean, a number, a date serial.
const BOOL_COLS = new Set(['dnc', 'zoom_link_sent', 'she_follows_now']);
const NUM_COLS = new Set(['warmth_1_5']);
const DATE_COLS = new Set(['first_seen', 'next_action_due', 'call_agreed_at', 'call_datetime', 'call_booked_at', 'link_verified_at']);

// 'yyyy-MM-dd', 'yyyy-MM-dd HH:mm' or 'yyyy-MM-dd HH:mm:ss' -> 'yyyy-MM-dd' | 'yyyy-MM-dd HH:mm:ss'; anything else -> null.
function normDate(s) {
  if (typeof s !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
  if (!m) return null;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  const real = new Date(Date.UTC(y, mo - 1, d));
  if (mo < 1 || mo > 12 || real.getUTCDate() !== d || real.getUTCMonth() !== mo - 1) return null;
  if (m[4] === undefined) return `${m[1]}-${m[2]}-${m[3]}`;
  if (+m[4] > 23 || +m[5] > 59 || (m[6] !== undefined && +m[6] > 59)) return null;
  return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6] === undefined ? '00' : m[6]}`;
}

// The one type rule for BOOL/NUM/DATE columns, shared by batch-schema and tickets.prepareField.
// null clears the cell. For an `expect` value, '' (blank) is accepted as well.
// Returns {value} (dates normalised) or {error}. Other columns pass through unchanged.
function coerceTyped(field, value, { expect = false } = {}) {
  const typed = BOOL_COLS.has(field) || NUM_COLS.has(field) || DATE_COLS.has(field);
  if (!typed || value === null || (expect && value === '')) return { value };
  if (BOOL_COLS.has(field)) {
    return typeof value === 'boolean' ? { value } : { error: `${field} must be a JSON boolean (true/false), not ${JSON.stringify(value)}` };
  }
  if (NUM_COLS.has(field)) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 5
      ? { value } : { error: `${field} must be a JSON number from 0 to 5, not ${JSON.stringify(value)}` };
  }
  const d = normDate(value);
  return d ? { value: d } : { error: `${field} must be "yyyy-MM-dd", "yyyy-MM-dd HH:mm" or "yyyy-MM-dd HH:mm:ss" (Dublin), not ${JSON.stringify(value)}` };
}

// probed 2026-11-27 from test copy
const ALLOWED = {
  source: ['story_like', 'poll_vote', 'comment', 'post_like', 'dm_in', 'story_reply', 'follow', 'referral', 'manual'],
  stage: ['0-New', '1-Researched', '2-Opened', '3-Replied', '4-Prequalifying', '4s-Stalled', '5-Call Agreed', '6-Call Booked', '7-Call Done', '8-Client', '9-Nurture', '10-Lost'],
  objection_blocker: ['', 'time', 'price', 'confidence', 'tried-before', 'partner', 'injury', 'location', 'other'],
  call_attended: ['', 'attended', 'no_show', 'rescheduled'],
  // 'time-waster' / 'time_waster': Phase 6b, the dashboard's Time waster button (Edgar 2026-12-02); provision.js
  // appends them to the live dropdowns.
  outcome: ['', 'signed', 'not-now', 'no-budget', 'wrong-fit', 'ghosted', 'declined', 'time-waster'],
  exclude_reason: ['she_follows', 'fitness_coach', 'influencer', 'existing_client', 'personal_friend', 'manual', 'time_waster'],
  // New in Phase 2 (no sheet rule yet).
  gender: ['F', 'M', 'unclear'],
  last_sender: ['us', 'them'],
  // Phase 4 (templates and sends).
  template_kind: ['killshot', 'welcome'],
  send_match: ['full', 'partial', 'rejected'],
  send_source: ['nightly', 'end_shift', 'backfill'],
};

// Phase 5 (WhatsApp outbox).
const OUTBOX_STATUS = ['pending', 'approved', 'sending', 'sent', 'failed', 'check', 'cancelled'];
const OUTBOX_KINDS = ['outbounds', 'brief', 'notice'];
const OUTBOX_RECIPIENTS = ['coach', 'self'];

const NEW_TABS = {
  Posts: ['post_id', 'shortcode', 'permalink', 'posted_at', 'media_type', 'caption', 'topic_tag', 'hook_type', 'template_id', 'reach', 'views', 'likes', 'comments', 'saves', 'shares', 'follows', 'metrics_updated_at', 'thumb', 'video'], // thumb (R) added 2026-12-10, video (S) 2026-12-10
  Templates: ['template_id', 'kind', 'post_id', 'msg_1', 'msg_2', 'msg_3', 'active', 'created_at', 'created_by'],
  Sends: ['send_id', 'sent_at', 'handle', 'template_id', 'kind', 'post_id', 'match', 'reviewed_by', 'worker', 'source'],
  Actions: ['ts', 'handle', 'action', 'reason', 'note', 'by'],
  DailyCounts: ['date', 'welcome_dms', 'killshots', 'call_bookings', 'source', 'computed_at', 'partial'],
  Weekly: ['week_start', 'week_end', 'section', 'body_md', 'generated_at'],
  Users: ['email', 'display_name', 'role', 'active'],
  SystemLog: ['ts', 'job', 'status', 'detail'],
  PriorityList: ['rank', 'handle', 'cat', 'why', 'updated_at'],
  Outbox: ['outbox_id', 'created_at', 'kind', 'recipient', 'body', 'status', 'approved_by', 'approved_at', 'sent_at', 'error'],
  // Phase 6: caches the PC publishes for the dashboard (03_sheet/sheets/lead-state.js); rebuilt whole, never hand-edited.
  LeadState: ['handle', 'last_sender', 'last_msg_at', 'last_in_at', 'last_out_at', 'display_name', 'excerpt_json'],
  Following: ['handle', 'refreshed_at'],
  TodayList: ['section', 'handle', 'first', 'days', 'when', 'time', 'text', 'display_name', 'excerpt_json'],
  // Per-template numbers for the dashboard Templates page, published by the PC (02_match/templates/post-stats.js).
  PostStats: ['template_id', 'kind', 'outbounds', 'replies', 'response_rate', 'calls_booked', 'engaged', 'qualified', 'engagement_at', 'reach', 'views', 'saves', 'shares', 'metrics_updated_at'],
  // 6b step 2b: partial matches still waiting for a decision, for the dashboard's Match Review page (lead-state.js).
  MatchReview: ['send_id', 'sent_at', 'handle', 'template_id', 'kind', 'text', 'decision', 'decided_by', 'decided_at'],
  // shortcode, posts (2026-12-09, later columns): an engager's latest post and how many recent posts they engaged with.
  // pic (2026-12-10, later column): the profile picture link the reader saw (signed Instagram CDN, expires).
  Prospects: ['section', 'handle', 'first', 'display_name', 'action', 'from', 'reason', 'at', 'shortcode', 'posts', 'pic'],
};

// [key, defaultValue, note] for the Config A:C settings block.
const CONFIG_KEYS = [
  ['auto_approve_brief', false, 'TRUE sends the daily brief without approval'],
  ['auto_approve_outbounds', false, 'TRUE sends the outbounds report without approval'],
  ['whatsapp_recipient', '', 'WhatsApp number for Coach'],
  ['alert_email', '', "Blank = the trigger owner's address"],
  ['alerts_enabled', false, 'TRUE turns on alertCheck emails'],
  ['alert_checked_at', '', 'set by alertCheck every 5 min (ms); the WhatsApp service warns when it is 30+ min old'],
  ['recompute_requested', false, 'Set TRUE by apply.js; checkRecomputeRequest clears it and runs recomputeAll'],
  ['reader_unread_hold_hours', 3, 'Hours the reader will not open a thread whose newest message is inbound'],
  ['whatsapp_self', '', "WhatsApp number for Edgar's own chat (notices)"],
  ['wa_paused', false, 'TRUE stops all WhatsApp sending'],
  ['retry_brief_requested', false, "TRUE rebuilds today's brief within 5 min"],
  ['scan_requested', '', 'Set by the dashboard Sync button (epoch ms); the PC reader syncs at once'],
  ['scan_done', '', 'Epoch ms of the last Sync request the PC reader finished'],
  ['reader_mode', 'auto', 'Dashboard Health switch for the Chrome reader: on (also outside its hours) / auto / off'],
  ['reader_read', '', 'Dashboard Health "Read now": followers or a post shortcode, then | and the time asked (epoch ms)'],
  ['brief_last_good_at', '', 'Dublin time of the last successful brief data refresh'],
  ['lead_state_synced_at', '', 'Dublin time the PC last published LeadState/Following for the dashboard'],
  ['dashboard_url', '', 'https address of the dashboard; set it and WhatsApp approval links open the dashboard Outbox'],
  ['actions_seen_rows', '', 'Actions rows the PC had read at its last sync; the dashboard reads only the rows after it'],
  ['auto_end_shift', false, 'TRUE runs end-shift by itself after each shift'],
  ['shift_ends', 'sun 21:00, mon 21:00, tue 20:00, wed 20:00, thu 20:00', 'Dublin shift end times, e.g. sun 21:00, thu 20:00'],
  ['end_shift_delay_minutes', 60, 'Minutes after the shift end before end-shift runs'],
  ['api_reader', 'off', 'Phase 8 Meta API reader: off | trial | live'],
  ['refresh_outbounds_requested', false, 'TRUE (dashboard Refresh) re-runs end-shift for the current shift day within a few minutes'],
];

// Same as Apps Script norm_: trim, lowercase, strip leading @.
function normHandle(s) {
  return String(s == null ? '' : s).trim().toLowerCase().replace(/^@/, '');
}

module.exports = {
  TICKET_COLUMNS, COL, READ_ONLY, GUARDED, TEXT_COLS, BOOL_COLS, NUM_COLS, DATE_COLS, ALLOWED, NEW_TABS, CONFIG_KEYS,
  OUTBOX_STATUS, OUTBOX_KINDS, OUTBOX_RECIPIENTS,
  normHandle, normDate, coerceTyped,
};
