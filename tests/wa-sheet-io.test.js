'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSheet } = require('./helpers/fake-sheet');
const S = require('../03_sheet/sheets/schema');
const io = require('../04_whatsapp/whatsapp/sheet-io');

const H = S.NEW_TABS.Outbox;
const orow = (o) => H.map((h) => (o[h] === undefined ? '' : o[h]));
const mk = (rows = [], config = []) => createFakeSheet({
  Outbox: [H.slice(), ...rows.map(orow)],
  Config: [['SETTING', 'VALUE', 'NOTES'], ...config],
});

test('normalizeNumber accepts the three Irish forms', () => {
  for (const f of ['+353 87 123 4567', '00353871234567', '0871234567', 353871234567, 871234567]) {
    assert.equal(io.normalizeNumber(f), '353871234567');
  }
  assert.equal(io.normalizeNumber('+44 7700 900123'), '447700900123');
});

test('normalizeNumber rejects "abc" and too-short numbers', () => {
  assert.equal(io.normalizeNumber('abc'), null);
  assert.equal(io.normalizeNumber('12345'), null);
  assert.equal(io.normalizeNumber(null), null);
  assert.equal(io.normalizeNumber('+1234567890123456'), null);
});

test('mask shows only the last 3 digits', () => {
  assert.equal(io.mask('353871234567'), '…567');
  assert.equal(io.mask('+353 87 123 4567'), '…567');
});

test('setOutbox writes by outbox_id after rows are inserted above', async () => {
  const sheet = mk([{ outbox_id: 'a', status: 'approved' }, { outbox_id: 'b', status: 'approved' }]);
  const before = await io.loadOutbox(sheet.client);
  assert.equal(before.length, 2);
  await sheet.client.batchUpdate([{ insertDimension: { range: { sheetId: 0, dimension: 'ROWS', startIndex: 1, endIndex: 3 } } }]);
  await io.setOutbox(sheet.client, 'b', { status: 'sent', sent_at: '2026-11-29 10:00:00' });
  const rows = await io.loadOutbox(sheet.client);
  assert.equal(rows.find((r) => r.outbox_id === 'b').status, 'sent');
  assert.equal(rows.find((r) => r.outbox_id === 'a').status, 'approved');
});

test('setOutbox throws on duplicate ids and missing ids', async () => {
  const sheet = mk([{ outbox_id: 'a' }, { outbox_id: 'a' }]);
  await assert.rejects(() => io.setOutbox(sheet.client, 'a', { status: 'sent' }), /refusing/);
  await assert.rejects(() => io.setOutbox(sheet.client, 'zzz', { status: 'sent' }), /nothing written/);
});

test('appendNotice row is approved/auto/self', async () => {
  const sheet = mk();
  const now = new Date('2026-11-29T10:00:00Z');
  const id = await io.appendNotice(sheet.client, { text: 'hello', now });
  assert.match(id, /^notice-2026-11-29-\d{6}-[0-9a-f]{4}$/);
  const [r] = await io.loadOutbox(sheet.client);
  assert.equal(r.outbox_id, id);
  assert.equal(r.kind, 'notice');
  assert.equal(r.recipient, 'self');
  assert.equal(r.status, 'approved');
  assert.equal(r.approved_by, 'auto');
  assert.equal(r.body, 'hello');
  assert.equal(require('../04_whatsapp/whatsapp/partial.js').stampOf(r.created_at), '2026-11-29 10:00:00'); // stored as a date serial
});

test('readConfig parses booleans', async () => {
  const sheet = mk([], [
    ['whatsapp_recipient', 353871230000], ['whatsapp_self', '+353 87 000 0000'],
    ['wa_paused', 'TRUE'], ['auto_approve_brief', true], ['auto_approve_outbounds', 'FALSE'],
    ['retry_brief_requested', false], ['brief_last_good_at', '2026-11-28 07:00:00'],
  ]);
  const c = await io.readConfig(sheet.client);
  assert.equal(c.wa_paused, true);
  assert.equal(c.auto_approve_brief, true);
  assert.equal(c.auto_approve_outbounds, false);
  assert.equal(c.retry_brief_requested, false);
  assert.equal(c.whatsapp_recipient, 353871230000);
  assert.equal(c.brief_last_good_at, '2026-11-28 07:00:00');
  const empty = await io.readConfig(mk().client);
  assert.equal(empty.wa_paused, true);
});

test('errors thrown for a bad number never contain the number', () => {
  const raw = '+353 87 000 1';
  try { io.requireNumber(raw, 'whatsapp_self'); assert.fail('no throw'); } catch (e) {
    assert.match(e.message, /…\d{3}/);
    assert.ok(!e.message.includes('000 1') && !e.message.includes('353 87') && !e.message.includes('87 000'));
  }
  try { io.requireNumber('12345678', 'x'); assert.fail('no throw'); } catch (e) {
    assert.ok(!e.message.includes('12345678'));
  }
});

test('outboxGid returns the Outbox sheet id', async () => {
  assert.equal(await io.outboxGid(mk().client), 0);
});

test('normalizeNumber rejects malformed digits and strips (0)', () => {
  assert.equal(io.normalizeNumber('+353 (0)87 123 4567'), '353871234567');
  assert.equal(io.normalizeNumber('+353-87.123.4567'), '353871234567');
  for (const bad of ['+0871234567', '+00353871234567', '08712345678', '2125551234', '0871234', '35387123456', '+353 87 123 456', '087 123 456 78']) {
    assert.equal(io.normalizeNumber(bad), null, bad);
  }
});

test('wa_paused fails closed', async () => {
  const paused = async (cfg) => (await io.readConfig(mk([], cfg).client)).wa_paused;
  assert.equal(await paused([]), true);
  assert.equal(await paused([['wa_paused', 'yes']]), true);
  assert.equal(await paused([['wa_paused', 'PAUSED']]), true);
  assert.equal(await paused([['wa_paused', 1]]), true);
  assert.equal(await paused([['wa_paused', 'TRUE']]), true);
  assert.equal(await paused([['wa_paused', 'FALSE']]), false);
  assert.equal(await paused([['wa_paused', ' false ']]), false);
  assert.equal(await paused([['wa_paused', false]]), false);
  const c = await io.readConfig(mk([], [['auto_approve_brief', 'yes'], ['retry_brief_requested', 1]]).client);
  assert.equal(c.auto_approve_brief, false);
  assert.equal(c.retry_brief_requested, false);
});

test('loadOutbox skips blank outbox_id rows', async () => {
  const rows = await io.loadOutbox(mk([{ outbox_id: 'a' }, { status: 'sent' }]).client);
  assert.deepEqual(rows.map((r) => r.outbox_id), ['a']);
});

test('readConfig reads the Phase 7 end-shift keys', async () => {
  const c = await io.readConfig(mk([], [
    ['auto_end_shift', 'TRUE'], ['shift_ends', 'thu 20:00'], ['end_shift_delay_minutes', 90],
  ]).client);
  assert.equal(c.auto_end_shift, true);
  assert.equal(c.shift_ends, 'thu 20:00');
  assert.equal(c.end_shift_delay_minutes, 90);
  const empty = await io.readConfig(mk().client);
  assert.equal(empty.auto_end_shift, false);
  assert.equal(empty.shift_ends, '');
  assert.equal(empty.end_shift_delay_minutes, 60);
  for (const bad of ['abc', -5, 1.5, '']) {
    assert.equal((await io.readConfig(mk([], [['end_shift_delay_minutes', bad]]).client)).end_shift_delay_minutes, 60, String(bad));
  }
  assert.equal((await io.readConfig(mk([], [['end_shift_delay_minutes', '45']]).client)).end_shift_delay_minutes, 45);
});
