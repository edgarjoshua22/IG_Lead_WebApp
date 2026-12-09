'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const P = require('../04_whatsapp/whatsapp/partial.js');

const clean = () => ({ date: '2026-11-20', lossMs: 0, tripped: false, flags: { gap: [] } });
const calm = { paused: false };

test('todayPartial is false on a clean state with health ok', () => {
  assert.deepStrictEqual(P.todayPartial({ state: clean(), pauseInfo: calm, healthOk: true }), { partial: false, reasons: [] });
});
test('todayPartial reason: isPartial', () => {
  const s = { ...clean(), lossMs: 61 * 60000 };
  assert.deepStrictEqual(P.todayPartial({ state: s, pauseInfo: calm, healthOk: true }).reasons, ['isPartial']);
});
test('todayPartial reason: tripped', () => {
  const r = P.todayPartial({ state: { ...clean(), tripped: true }, pauseInfo: calm, healthOk: true });
  assert.deepStrictEqual(r, { partial: true, reasons: ['tripped'] });
});
test('todayPartial reason: paused', () => {
  assert.deepStrictEqual(P.todayPartial({ state: clean(), pauseInfo: { paused: true }, healthOk: true }).reasons, ['paused']);
});
test('todayPartial reason: gaps', () => {
  const s = { ...clean(), flags: { gap: ['x'] } };
  assert.deepStrictEqual(P.todayPartial({ state: s, pauseInfo: calm, healthOk: true }).reasons, ['gaps']);
});
test('reader-down when health fails', () => {
  assert.deepStrictEqual(P.todayPartial({ state: clean(), pauseInfo: calm, healthOk: false }).reasons, ['reader-down']);
});

test('readerHealth true on 200/401/403, false on 500, false when nothing listens, false on hang', async () => {
  let mode = 200;
  const srv = http.createServer((req, res) => {
    if (mode === 'hang') return;
    res.statusCode = mode; res.end('{"ok":true}');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  assert.strictEqual(await P.readerHealth({ port }), true);
  // The live reader answers every request without its token (and the extension's Origin) with 401/403: that still
  // proves the service is up, and calling it with the token would count as extension contact and hide a stall.
  mode = 401;
  assert.strictEqual(await P.readerHealth({ port }), true);
  mode = 403;
  assert.strictEqual(await P.readerHealth({ port }), true);
  mode = 500;
  assert.strictEqual(await P.readerHealth({ port }), false);
  mode = 'hang';
  assert.strictEqual(await P.readerHealth({ port, timeoutMs: 100 }), false);
  srv.closeAllConnections();
  await new Promise((r) => srv.close(r));
  assert.strictEqual(await P.readerHealth({ port, timeoutMs: 500 }), false);
});

test('pastDayPartial reads partial=yes for the date and ignores other dates', () => {
  const rows = [
    { ts: '2026-11-20 23:30:00', job: 'reader', status: 'ok', detail: 'day 2026-11-20: used 10, trips 0, captures 3, partial=no' },
    { ts: '2026-11-21 23:31:00', job: 'reader', status: 'ok', detail: 'day 2026-11-20: used 12, trips 0, captures 4, partial=yes' },
    { ts: '2026-11-21 23:32:00', job: 'reader', status: 'ok', detail: 'day 2026-11-21: used 1, trips 0, captures 0, partial=no' },
    { ts: '2026-11-22 01:00:00', job: 'reader', status: 'warn', detail: 'day 2026-11-20: partial=no' },
    { ts: '2026-11-22 01:00:00', job: 'other', status: 'ok', detail: 'day 2026-11-20: partial=no' },
  ];
  assert.strictEqual(P.pastDayPartial(rows, '2026-11-20'), 'yes');
  assert.strictEqual(P.pastDayPartial(rows, '2026-11-21'), 'no');
  assert.strictEqual(P.pastDayPartial(rows, '2026-11-19'), '');
  assert.strictEqual(P.pastDayPartial([], '2026-11-19'), '');
});

test('readerHealth resolves false (never rejects) on an invalid port', async () => {
  assert.strictEqual(await P.readerHealth({ port: -1, timeoutMs: 200 }), false);
  assert.strictEqual(await P.readerHealth({ port: 'nope', timeoutMs: 200 }), false);
});

test('pastDayPartial accepts numeric serial ts; newer row for the same date wins', () => {
  const { serialToStamp } = require('../03_sheet/sheets/time.js');
  const ser = (y, mo, d, h, mi) => (Date.UTC(y, mo - 1, d, h, mi) - Date.UTC(1899, 11, 30)) / 86400000;
  const older = ser(2026, 11, 21, 6, 30);
  assert.strictEqual(serialToStamp(older), '2026-11-21 06:30:00');
  const rows = [
    { ts: ser(2026, 11, 21, 23, 40), job: 'reader', status: 'ok', detail: 'day 2026-11-20: used 12, trips 0, captures 4, partial=no' },
    { ts: older, job: 'reader', status: 'ok', detail: 'day 2026-11-20: used 9, trips 0, captures 2, partial=yes' },
  ];
  assert.strictEqual(P.pastDayPartial(rows, '2026-11-20'), 'no');
  assert.strictEqual(P.pastDayPartial(rows.slice().reverse(), '2026-11-20'), 'no');
  // mixed serial and string ts
  const mixed = [
    { ts: '2026-11-21 23:40', job: 'reader', status: 'ok', detail: 'day 2026-11-20: partial=yes' },
    { ts: ser(2026, 11, 21, 6, 30), job: 'reader', status: 'ok', detail: 'day 2026-11-20: partial=no' },
  ];
  assert.strictEqual(P.pastDayPartial(mixed, '2026-11-20'), 'yes');
  // equal ts: later row wins
  const tie = [
    { ts: older, job: 'reader', status: 'ok', detail: 'day 2026-11-20: partial=yes' },
    { ts: older, job: 'reader', status: 'ok', detail: 'day 2026-11-20: partial=no' },
  ];
  assert.strictEqual(P.pastDayPartial(tie, '2026-11-20'), 'no');
});
