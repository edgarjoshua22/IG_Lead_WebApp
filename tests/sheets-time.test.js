const { test } = require('node:test');
const assert = require('node:assert');
const { dublinStamp, dublinDate } = require('../03_sheet/sheets/time');

test('dublinStamp: before spring-forward stays GMT', () => {
  assert.strictEqual(dublinStamp(new Date('2026-03-29T00:30:00Z')), '2026-03-29 00:30:00');
});
test('dublinStamp: after spring-forward is IST', () => {
  assert.strictEqual(dublinStamp(new Date('2026-03-29T01:30:00Z')), '2026-03-29 02:30:00');
});
test('dublinStamp: before fall-back is IST', () => {
  assert.strictEqual(dublinStamp(new Date('2026-10-25T00:30:00Z')), '2026-10-25 01:30:00');
});
test('dublinStamp: after fall-back is GMT', () => {
  assert.strictEqual(dublinStamp(new Date('2026-10-25T01:30:00Z')), '2026-10-25 01:30:00');
});
test('dublinDate: winter late evening', () => {
  assert.strictEqual(dublinDate(new Date('2026-11-27T23:30:00Z')), '2026-11-27');
});
test('dublinDate: summer rolls to next day', () => {
  assert.strictEqual(dublinDate(new Date('2026-07-01T23:30:00Z')), '2026-07-02');
});

test('serialToStamp inverts tickets.serial across the DST edges and date-only', () => {
  const { serialToStamp } = require('../03_sheet/sheets/time');
  const { serial } = require('../03_sheet/sheets/tickets');
  assert.strictEqual(serialToStamp(serial('2026-03-29 01:30:00')), '2026-03-29 01:30:00');
  assert.strictEqual(serialToStamp(serial('2026-10-25 23:59:59')), '2026-10-25 23:59:59');
  assert.strictEqual(serialToStamp(serial('2026-11-27 09:07:05')), '2026-11-27 09:07:05');
  assert.strictEqual(serialToStamp(serial('2026-11-27')), '2026-11-27 00:00:00');
});

test('fast Dublin formatting equals Intl every hour from 2000 to 2040, and at each minute around every DST change', () => {
  const { dublinStamp } = require('../03_sheet/sheets/time');
  const intl = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Dublin', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const ref = (d) => { const o = {}; for (const p of intl.formatToParts(d)) o[p.type] = p.value; return `${o.year}-${o.month}-${o.day} ${o.hour}:${o.minute}:${o.second}`; };
  let bad = 0;
  for (let t = Date.UTC(2000, 0, 1); t < Date.UTC(2041, 0, 1); t += 3600000 + 7000) if (dublinStamp(new Date(t)) !== ref(new Date(t))) bad++;
  for (let y = 2000; y <= 2040; y++) {
    for (const m of [2, 9]) {
      const last = new Date(Date.UTC(y, m + 1, 0, 1));
      const at = last.getTime() - last.getUTCDay() * 86400000;
      for (let t = at - 3 * 3600000; t <= at + 3 * 3600000; t += 60000) if (dublinStamp(new Date(t)) !== ref(new Date(t))) bad++;
    }
  }
  assert.strictEqual(bad, 0);
  assert.strictEqual(dublinStamp(new Date(Date.UTC(1990, 5, 1, 12))), ref(new Date(Date.UTC(1990, 5, 1, 12)))); // Intl fallback
});
