'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const P = require('../05_reports/reports/weekly-publish.js');
const { validateBatch } = require('../03_sheet/sheets/batch-schema.js');

const SAMPLE = [
  '# Weekly video script: Fri 27 Nov to Thu 3 Dec 2026',
  '',
  'Notes for Edgar.',
  '',
  '## Script',
  '',
  '**[0:00 — open]**',
  '',
  'Good morning Coach. **Two** prices went out.',
  '',
  '## On screen',
  '',
  '```',
  'PRICE  Anna',
  '```',
  '',
  '## Figures',
  '',
  '| | |',
  '|---|---|',
  '| Welcome DMs | 23 |',
  '',
].join('\n');

test('splitScript returns the three sections', () => {
  const s = P.splitScript(SAMPLE);
  assert.equal(s.script, '**[0:00 — open]**\n\nGood morning Coach. **Two** prices went out.');
  assert.equal(s.on_screen, '```\nPRICE  Anna\n```');
  assert.match(s.figures, /Welcome DMs \| 23/);
});

test('splitScript names a missing heading', () => {
  assert.throws(() => P.splitScript(SAMPLE.replace('## Figures', '## Numbers')), /## Figures/);
  assert.throws(() => P.splitScript('## Figures\nx\n## Script\ny\n## On screen\nz'), /order/);
});

test('toWhatsApp uses single-asterisk bold and drops headings and tables', () => {
  assert.equal(P.toWhatsApp('**Hi** there'), '*Hi* there');
  assert.equal(P.toWhatsApp('# Head\ntext\n| a | b |\n\n\n\nend'), 'text\n\nend');
});

test('buildBatch makes a valid weekly batch for the Fri-Thu week', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wpub-'));
  const file = P.buildBatch({ weekEnd: '2026-12-03', sections: P.splitScript(SAMPLE), now: Date.parse('2026-12-04T06:00:00Z'), batchesDir: dir });
  const b = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(validateBatch(b), []);
  assert.match(b.batch_id, /^batch-20261204-060000-weekly$/);
  assert.equal(b.ops[0].week_start, '2026-11-27');
  assert.equal(b.ops[0].week_end, '2026-12-03');
});

test('buildBatch refuses a week end that is not a Thursday', () => {
  assert.throws(() => P.buildBatch({ weekEnd: '2026-12-04', sections: P.splitScript(SAMPLE), now: 0, batchesDir: os.tmpdir() }), /Thursday/);
});

test('noticeText ends with the dashboard link; no link when dashboard_url is blank or not https', () => {
  const sec = P.splitScript(SAMPLE);
  const t = P.noticeText({ script: sec.script, weekEnd: '2026-12-03', dashboardUrl: 'https://crm.example.dev/' });
  assert.ok(t.startsWith('*[0:00 — open]*'));
  assert.ok(t.endsWith('\n\nFull version: https://crm.example.dev/admin/weekly?week=2026-12-03'));
  assert.ok(!P.noticeText({ script: sec.script, weekEnd: '2026-12-03', dashboardUrl: '' }).includes('Full version'));
  assert.ok(!P.noticeText({ script: sec.script, weekEnd: '2026-12-03', dashboardUrl: 'http://x' }).includes('Full version'));
});
