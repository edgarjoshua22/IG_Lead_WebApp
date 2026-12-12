const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const schema = require('../03_sheet/sheets/schema');

const setup = fs.readFileSync(path.join(__dirname, '..', '03_sheet', 'apps-script', '00_Setup.js'), 'utf8');
// Evaluate just T, TICKET_HEADERS and COMPUTED_COLS from the Apps Script source.
function pick(name) {
  const m = setup.match(new RegExp('var ' + name + ' = [\\s\\S]*?\\n(?:\\};|\\];)'));
  assert.ok(m, name + ' not found in 00_Setup.js');
  return m[0];
}
const ctx = vm.createContext({});
vm.runInContext([pick('T'), pick('TICKET_HEADERS'), pick('COMPUTED_COLS'), 'var out={T:T,H:TICKET_HEADERS,C:COMPUTED_COLS};'].join('\n'), ctx);
const { T, H, C } = ctx.out;

test('TICKET_COLUMNS equals the Apps Script TICKET_HEADERS (45 columns since Task 6)', () => {
  assert.deepStrictEqual(schema.TICKET_COLUMNS, Array.from(H));
  assert.strictEqual(schema.TICKET_COLUMNS.length, 45);
  assert.deepStrictEqual(schema.TICKET_COLUMNS.slice(40), ['gender', 'thread_url', 'last_sender', 'call_booked_at', 'link_verified_at']);
});

test('COL indexes', () => {
  assert.strictEqual(schema.COL.handle, 1);
  assert.strictEqual(schema.COL.warmth_display, 19);
  assert.strictEqual(schema.COL.notes, 37);
  assert.strictEqual(schema.COL.gender, 41);
  assert.strictEqual(schema.COL.link_verified_at, 45);
  for (const [k, v] of Object.entries(T)) assert.strictEqual(schema.COL[k], v, k);
});

test('every COMPUTED_COLS entry is READ_ONLY', () => {
  const byIndex = Object.fromEntries(Object.entries(T).map(([k, v]) => [v, k]));
  for (const idx of C) assert.ok(schema.READ_ONLY.has(byIndex[idx]), byIndex[idx]);
  assert.ok(schema.READ_ONLY.has('lead_state'));
  assert.ok(!schema.READ_ONLY.has('notes'));
});

test('GUARDED and TEXT_COLS', () => {
  assert.deepStrictEqual([...schema.GUARDED], ['she_follows_now']);
  assert.ok(schema.TEXT_COLS.has('notes'));
  for (const c of schema.TEXT_COLS) assert.ok(c in schema.COL, c);
});

test('normHandle', () => {
  assert.strictEqual(schema.normHandle('  @Name '), 'name');
  assert.strictEqual(schema.normHandle(null), '');
});

test('ALLOWED lists match the probe literals', () => {
  const A = schema.ALLOWED;
  assert.strictEqual(A.stage.length, 12);
  assert.strictEqual(A.stage[11], '10-Lost');
  assert.deepStrictEqual(A.outcome, ['', 'signed', 'not-now', 'no-budget', 'wrong-fit', 'ghosted', 'declined', 'time-waster']);
  assert.deepStrictEqual(A.call_attended, ['', 'attended', 'no_show', 'rescheduled']);
  assert.deepStrictEqual(A.objection_blocker, ['', 'time', 'price', 'confidence', 'tried-before', 'partner', 'injury', 'location', 'other']);
  assert.deepStrictEqual(A.source, ['story_like', 'poll_vote', 'comment', 'post_like', 'dm_in', 'story_reply', 'follow', 'referral', 'manual']);
  assert.deepStrictEqual(A.exclude_reason, ['she_follows', 'fitness_coach', 'influencer', 'existing_client', 'personal_friend', 'manual', 'time_waster']);
  assert.deepStrictEqual(A.gender, ['F', 'M', 'unclear']);
  assert.deepStrictEqual(A.last_sender, ['us', 'them']);
});

test('ALLOWED equals the local probe output when present', (t) => {
  const f = path.join(__dirname, '..', 'data', 'tmp', 'probe-test.json');
  if (!fs.existsSync(f)) return t.skip('no probe output');
  const p = JSON.parse(fs.readFileSync(f, 'utf8'));
  for (const k of ['stage', 'source', 'outcome', 'call_attended', 'objection_blocker']) {
    assert.deepStrictEqual(schema.ALLOWED[k], p.validation[k].values, k);
  }
  if (p.excludeReasonRule) assert.deepStrictEqual(schema.ALLOWED.exclude_reason, p.excludeReasonRule.values);
});

test('NEW_TABS and CONFIG_KEYS shapes', () => {
  assert.deepStrictEqual(Object.keys(schema.NEW_TABS), ['Posts', 'Templates', 'Sends', 'Actions', 'DailyCounts', 'Weekly', 'Users', 'SystemLog', 'PriorityList', 'Outbox', 'LeadState', 'Following', 'TodayList', 'PostStats', 'MatchReview', 'Prospects']);
  assert.strictEqual(schema.NEW_TABS.Posts.length, 19);
  assert.strictEqual(schema.CONFIG_KEYS.length, 24); // + alert_checked_at (2026-12-13), + refresh_outbounds_requested (2026-12-09), reader_mode, reader_read (2026-12-11)
  assert.deepStrictEqual(schema.CONFIG_KEYS.find((k) => k[0] === 'api_reader'), ['api_reader', 'off', 'Phase 8 Meta API reader: off | trial | live']);
  for (const k of schema.CONFIG_KEYS) assert.strictEqual(k.length, 3);
});

test('CONFIG_KEYS seeds reader_unread_hold_hours as the number 3', () => {
  const k = schema.CONFIG_KEYS.find((x) => x[0] === 'reader_unread_hold_hours');
  assert.ok(k);
  assert.strictEqual(k[1], 3);
  assert.strictEqual(typeof k[1], 'number');
});

test('DailyCounts header ends with partial (new column at the end)', () => {
  assert.deepStrictEqual(schema.NEW_TABS.DailyCounts, ['date', 'welcome_dms', 'killshots', 'call_bookings', 'source', 'computed_at', 'partial']);
});

test('Outbox enums', () => {
  assert.deepStrictEqual(schema.OUTBOX_STATUS, ['pending', 'approved', 'sending', 'sent', 'failed', 'check', 'cancelled']);
  assert.deepStrictEqual(schema.OUTBOX_KINDS, ['outbounds', 'brief', 'notice']);
  assert.deepStrictEqual(schema.OUTBOX_RECIPIENTS, ['coach', 'self']);
});

test('Phase 5 Config keys and defaults', () => {
  const get = (k) => schema.CONFIG_KEYS.find((x) => x[0] === k);
  assert.deepStrictEqual(get('whatsapp_self'), ['whatsapp_self', '', "WhatsApp number for Edgar's own chat (notices)"]);
  assert.deepStrictEqual(get('wa_paused'), ['wa_paused', false, 'TRUE stops all WhatsApp sending']);
  assert.deepStrictEqual(get('retry_brief_requested'), ['retry_brief_requested', false, "TRUE rebuilds today's brief within 5 min"]);
  assert.deepStrictEqual(get('brief_last_good_at'), ['brief_last_good_at', '', 'Dublin time of the last successful brief data refresh']);
});
