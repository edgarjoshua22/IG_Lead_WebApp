'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { outboundsText, notice, outboxId, outboxLink } = require('../04_whatsapp/whatsapp/text.js');

test('outboundsText exact string', () => {
  assert.equal(outboundsText({ welcome_dms: 12, killshots: 3, call_bookings: 1, partial: false }),
    'Thank you for today Coach! Here are the Outbounds for today. Welcome DMs: 12, Killshots: 3, Call Bookings: 1');
});

test('outboundsText partial suffix', () => {
  assert.equal(outboundsText({ welcome_dms: 0, killshots: 0, call_bookings: 0, partial: true }),
    "Thank you for today Coach! Here are the Outbounds for today. Welcome DMs: 0, Killshots: 0, Call Bookings: 0 (partial — rest in tomorrow's brief)");
});

test('notice templates are exact', () => {
  assert.equal(notice('approval', { what: 'Outbounds', link: 'L' }), 'Outbounds waiting for approval: L');
  assert.equal(notice('approval', { what: 'Brief', link: 'L' }), 'Brief waiting for approval: L');
  assert.equal(notice('briefReady', { link: 'L' }), 'Brief ready for approval: L');
  assert.equal(notice('failed', { outbox_id: 'o1', kind: 'brief', error: 'boom' }), 'WhatsApp send failed (o1, brief): boom');
  assert.equal(notice('check', { outbox_id: 'o1' }),
    "Outbox o1 may or may not have gone. Look at Coach's chat, then set it to approved to resend, or to sent to close it.");
  assert.equal(notice('check', { outbox_id: 'o1', self: true }),
    'Outbox o1 may or may not have gone. Look at your own chat, then set it to approved to resend, or to sent to close it.');
  assert.equal(notice('loggedOut', { t1: 'a', t2: 'b' }), 'WhatsApp was logged out from a to b');
  assert.equal(notice('tripped', { detail: 'd' }), 'Instagram reader breaker tripped (d). Reading has stopped for today.');
  assert.equal(notice('gateStopped', { job: 'j', reasons: 'r' }), 'j stopped before writing: r. Nothing was applied.');
  assert.equal(notice('applyFailed', { job: 'j', reasons: 'r' }), 'j may be partly written (r). Check SystemLog and the remainder file next to the batch before re-running anything. Do not approve a new row until you have checked the old one.');
  assert.equal(notice('readerDown', {}), 'Reader service not running at end-shift, so counts are marked partial.');
  assert.equal(notice('overran', { stale: true }), "This morning's brief build overran, so the brief uses the last good data.");
  assert.equal(notice('overran', {}), "This morning's brief build overran and was stopped. No new run was started.");
  assert.equal(notice('retryRefused', { time: '07:05' }), "Retry refused: today's brief was already sent at 07:05.");
  assert.equal(notice('retryRefused', { status: 'check' }), "Retry refused: today's brief may already have been sent (check). Look at Coach's chat first.");
  assert.equal(notice('buildFailed', { reason: 'exited with code 1', retrying: true }), "This morning's brief build failed (exited with code 1). Retrying once from the last good data.");
  assert.equal(notice('buildFailed', { reason: 'timed out', retrying: false }), "This morning's brief build failed (timed out). No brief was built: tick retry_brief_requested in Config to try again.");
  assert.equal(notice('staleBrief', {}), "Yesterday's brief was never sent, so it was cancelled.");
  assert.throws(() => notice('nope', {}));
});

test('outboxId uses Dublin time, notices get a 4 hex suffix', () => {
  // 2026-07-01T11:05:09Z is 12:05:09 in Dublin (IST)
  const t = Date.UTC(2026, 6, 1, 11, 5, 9);
  assert.equal(outboxId('brief', t), 'brief-2026-07-01-120509');
  assert.match(outboxId('notice', t), /^notice-2026-07-01-120509-[0-9a-f]{4}$/);
  assert.equal(outboxId('brief', Date.UTC(2026, 0, 15, 11, 5, 9)), 'brief-2026-01-15-110509');
});

test('outboxLink', () => {
  assert.equal(outboxLink('SID', 42), 'https://docs.google.com/spreadsheets/d/SID/edit#gid=42');
});

test('outboxLink: the dashboard Outbox when dashboard_url is an https address, else the Sheet tab', () => {

  assert.strictEqual(outboxLink('SHEET', 42), 'https://docs.google.com/spreadsheets/d/SHEET/edit#gid=42');
  assert.strictEqual(outboxLink('SHEET', 42, ''), 'https://docs.google.com/spreadsheets/d/SHEET/edit#gid=42');
  assert.strictEqual(outboxLink('SHEET', 42, 'https://dash.example.workers.dev/'), 'https://dash.example.workers.dev/admin/outbox');
  assert.strictEqual(outboxLink('SHEET', 42, ' https://dash.example.workers.dev '), 'https://dash.example.workers.dev/admin/outbox');
  for (const bad of ['http://dash.example', 'javascript:alert(1)', 'dash.example', 'https://a b']) {
    assert.strictEqual(outboxLink('SHEET', 42, bad), 'https://docs.google.com/spreadsheets/d/SHEET/edit#gid=42', bad);
  }
});
