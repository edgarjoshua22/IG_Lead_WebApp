'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { plan, shouldNotice, CAPS } = require('../04_whatsapp/whatsapp/outbox.js');

// Dublin wall clock -> epoch ms. off is Dublin minus UTC in minutes (0 winter, 60 summer).
const at = (d, hh, mm, off = 0) => { const [y, m, dd] = d.split('-').map(Number); return Date.UTC(y, m - 1, dd, hh, mm) - off * 60000; };
const NOW = at('2026-11-30', 10, 0); // winter, UTC+0
const row = (o) => Object.assign({ outbox_id: 'x', created_at: '2026-11-30 09:00', kind: 'outbounds', recipient: 'coach', body: 'b', status: 'approved', approved_by: 'e', approved_at: '', sent_at: '', error: '' }, o);
const types = (a) => a.map((x) => x.type + ':' + (x.outbox_id || x.recipient));
const serialOf = (y, m, d, hh, mm) => (Date.UTC(y, m - 1, d, hh, mm) - Date.UTC(1899, 11, 30)) / 86400000;

test('pending rows are never sent', () => {
  assert.deepEqual(plan({ rows: [row({ outbox_id: 'p', status: 'pending' })], now: NOW }), []);
});

test('startup turns sending into check and never sends it', () => {
  const rows = [row({ outbox_id: 's', status: 'sending' })];
  assert.deepEqual(plan({ rows, now: NOW, startup: true }), [{ type: 'markCheck', outbox_id: 's' }]);
  assert.deepEqual(plan({ rows, now: NOW, startup: false }), []);
});

test('approved failed/check row is sent again, but failed/check itself is not', () => {
  for (const st of ['failed', 'check']) {
    assert.deepEqual(plan({ rows: [row({ outbox_id: 'f', status: st })], now: NOW, startup: true }), [], st + ' not sent');
    assert.deepEqual(types(plan({ rows: [row({ outbox_id: 'f', status: 'approved', error: 'old' })], now: NOW })), ['send:f'], st + ' re-approved sent');
  }
});

test('sent and cancelled rows are ignored even if edited', () => {
  const rows = [row({ outbox_id: 'a', status: 'sent', sent_at: '2026-11-29 10:00', body: 'edited' }), row({ outbox_id: 'b', status: 'cancelled', approved_by: '' })];
  assert.deepEqual(plan({ rows, now: NOW, startup: true }), []);
});

test('blank approved_by emits fillApproval, and the row is still sent', () => {
  const a = plan({ rows: [row({ outbox_id: 'z', approved_by: '' })], now: NOW });
  assert.deepEqual(a, [{ type: 'fillApproval', outbox_id: 'z' }, { type: 'send', outbox_id: 'z' }]);
});

test('one send per tick, oldest first, serial and string created_at both work', () => {
  const rows = [row({ outbox_id: 'new', created_at: '2026-11-30 09:30:00' }), row({ outbox_id: 'old', created_at: serialOf(2026, 11, 30, 8, 0) }), row({ outbox_id: 'mid', created_at: '2026-11-30 09:00' })];
  const a = plan({ rows, now: NOW });
  assert.deepEqual(a.filter((x) => x.type === 'send'), [{ type: 'send', outbox_id: 'old' }]);
  assert.equal(rows[0].outbox_id, 'new', 'rows not reordered');
});

test('inFlight id is never sent twice', () => {
  const rows = [row({ outbox_id: 'a', created_at: '2026-11-30 08:00' }), row({ outbox_id: 'b' })];
  assert.deepEqual(plan({ rows, now: NOW, inFlight: ['a'] }).filter((x) => x.type === 'send'), [{ type: 'send', outbox_id: 'b' }]);
  assert.deepEqual(plan({ rows, now: NOW, inFlight: new Set(['a', 'b']) }), []);
});

test('coach cap 6 holds the 7th and emits capHit; self still sends', () => {
  const sent = Array.from({ length: 6 }, (_, i) => row({ outbox_id: 's' + i, status: 'sent', sent_at: '2026-11-30 0' + (i + 1) + ':00' }));
  const rows = [...sent, row({ outbox_id: 'seventh' }), row({ outbox_id: 'me', recipient: 'self', created_at: '2026-11-30 09:30' })];
  assert.deepEqual(plan({ rows, now: NOW }), [{ type: 'capHit', recipient: 'coach', outbox_ids: ['seventh'] }, { type: 'send', outbox_id: 'me' }]);
  // sent yesterday does not count; passed counters win
  const y = [...sent.map((r) => ({ ...r, sent_at: '2026-11-29 12:00' })), row({ outbox_id: 'seventh' })];
  assert.deepEqual(types(plan({ rows: y, now: NOW })), ['send:seventh']);
  assert.deepEqual(types(plan({ rows: y, now: NOW, counters: { coach: 6, self: 0 } })), ['capHit:coach']);
});

test('caps are pinned: 6 to coach, 30 to self', () => {
  const mk = (rcp, n) => Array.from({ length: n }, (_, i) => row({ outbox_id: rcp + i, recipient: rcp, status: 'sent', sent_at: '2026-11-30 05:00' }));
  assert.equal(CAPS.coach, 6);
  assert.equal(CAPS.self, 30);
  const next = (rcp) => row({ outbox_id: 'next', recipient: rcp });
  assert.deepEqual(types(plan({ rows: [...mk('self', 29), next('self')], now: NOW })), ['send:next']);
  assert.deepEqual(types(plan({ rows: [...mk('self', 30), next('self')], now: NOW })), ['capHit:self']);
  assert.deepEqual(types(plan({ rows: [...mk('coach', 5), next('coach')], now: NOW })), ['send:next']);
});

test('fillApproval comes before send for the same row, even when older rows exist', () => {
  const rows = [row({ outbox_id: 'a', approved_by: '', created_at: '2026-11-30 08:00' }), row({ outbox_id: 'b', created_at: '2026-11-30 09:00' })];
  const a = types(plan({ rows, now: NOW }));
  assert.ok(a.indexOf('fillApproval:a') >= 0 && a.indexOf('fillApproval:a') < a.indexOf('send:a'), a.join());
});

test('sent_at as a Sheets serial counts toward today', () => {
  const sent = Array.from({ length: 6 }, (_, i) => row({ outbox_id: 's' + i, status: 'sent', sent_at: serialOf(2026, 11, 30, 1 + i, 0) }));
  assert.deepEqual(types(plan({ rows: [...sent, row({ outbox_id: 'seventh' })], now: NOW })), ['capHit:coach']);
});

test('brief approved 06:50 is held until 07:00 Dublin', () => {
  const rows = [row({ outbox_id: 'br', kind: 'brief', created_at: '2026-11-30 06:30' })];
  assert.deepEqual(plan({ rows, now: at('2026-11-30', 6, 50) }), []);
  assert.deepEqual(types(plan({ rows, now: at('2026-11-30', 7, 0) })), ['send:br']);
});

test('brief approved 07:20 sends at once', () => {
  const rows = [row({ outbox_id: 'br', kind: 'brief', created_at: '2026-11-30 06:30', approved_at: '2026-11-30 07:20' })];
  assert.deepEqual(types(plan({ rows, now: at('2026-11-30', 7, 21) })), ['send:br']);
});

test('second brief the same day is not sent', () => {
  const rows = [row({ outbox_id: 'b1', kind: 'brief', status: 'sent', sent_at: '2026-11-30 07:05' }), row({ outbox_id: 'b2', kind: 'brief', created_at: '2026-11-30 08:00' })];
  assert.deepEqual(plan({ rows, now: NOW }), []);
});

test('a brief that is sending or in check today (it may have gone) blocks a second approved brief', () => {
  for (const st of ['sending', 'check']) {
    const rows = [row({ outbox_id: 'b1', kind: 'brief', status: st, created_at: '2026-11-30 06:30' }), row({ outbox_id: 'b2', kind: 'brief', created_at: '2026-11-30 08:00' })];
    assert.deepEqual(plan({ rows, now: NOW }), [], st);
  }
  const old = [row({ outbox_id: 'b1', kind: 'brief', status: 'check', created_at: '2026-11-29 06:30' }), row({ outbox_id: 'b2', kind: 'brief', created_at: '2026-11-30 08:00' })];
  assert.deepEqual(types(plan({ rows: old, now: NOW })), ['send:b2'], 'a check row from an earlier day does not block today');
});

test("yesterday's approved brief is cancelled, not sent", () => {
  for (const st of ['approved', 'pending']) {
    const rows = [row({ outbox_id: 'old', kind: 'brief', status: st, created_at: '2026-11-29 06:30' })];
    assert.deepEqual(plan({ rows, now: NOW }), [{ type: 'cancelStaleBrief', outbox_id: 'old' }]);
  }
});

test('stale brief is cancelled and a later outbounds row still sends', () => {
  const rows = [row({ outbox_id: 'old', kind: 'brief', created_at: '2026-11-29 06:30' }), row({ outbox_id: 'o' })];
  assert.deepEqual(types(plan({ rows, now: NOW })), ['cancelStaleBrief:old', 'send:o']);
});

test('07:00 hold on 2027-03-28 and 2026-10-25 uses Dublin wall clock', () => {
  // 2027-03-28: clocks go forward at 01:00 UTC. 06:50 Dublin = 05:50 UTC; 07:00 Dublin = 06:00 UTC.
  const sp = [row({ outbox_id: 'br', kind: 'brief', created_at: '2027-03-28 06:30' })];
  assert.deepEqual(plan({ rows: sp, now: Date.UTC(2027, 2, 28, 5, 50) }), []);
  assert.deepEqual(types(plan({ rows: sp, now: Date.UTC(2027, 2, 28, 6, 0) })), ['send:br']);
  // 2026-10-25: clocks go back at 01:00 UTC, so Dublin is UTC+0 all morning.
  const au = [row({ outbox_id: 'br', kind: 'brief', created_at: '2026-10-25 06:30' })];
  assert.deepEqual(plan({ rows: au, now: Date.UTC(2026, 9, 25, 6, 50) }), []);
  assert.deepEqual(types(plan({ rows: au, now: Date.UTC(2026, 9, 25, 7, 0) })), ['send:br']);
  // a fixed +1 offset would have released it at 06:00 UTC
  assert.deepEqual(plan({ rows: au, now: Date.UTC(2026, 9, 25, 6, 0) }), []);
});

test('plan does not mutate rows', () => {
  const rows = [row({ outbox_id: 'a', approved_by: '' }), row({ outbox_id: 's', status: 'sending' })];
  const snap = JSON.stringify(rows);
  plan({ rows, now: NOW, startup: true });
  assert.equal(JSON.stringify(rows), snap);
});

test('shouldNotice dedupes within 60 min', () => {
  const recent = [{ body: 'hello', sent_at: '2026-11-30 09:30' }, { body: 'other', sent_at: '2026-11-30 08:00' }];
  assert.equal(shouldNotice('hello', recent, NOW), false);
  assert.equal(shouldNotice('other', recent, NOW), true);
  assert.equal(shouldNotice('new', recent, NOW), true);
  assert.equal(shouldNotice('hello', [{ body: 'hello', sent_at: '2026-11-30 08:59' }], NOW), true);
  assert.equal(shouldNotice('hello', [{ body: 'hello', sent_at: '2026-11-30 09:00' }], NOW), true, 'exactly 60 min is allowed');
  assert.equal(shouldNotice('hello', [{ body: 'hello', sent_at: serialOf(2026, 11, 30, 9, 30) }], NOW), false, 'serial form');
  assert.equal(shouldNotice('hello', [], NOW), true);
});
