const test = require('node:test');
const assert = require('node:assert');
const { planFor } = require('../_tools/cli/deploy.js');

test('deploy plan: only the parts a change touches restart (2026-12-12)', () => {
  assert.deepStrictEqual(planFor(['01_capture/instagram/reader-extension/main.js']),
    { reader: false, ext: true, whatsapp: false, appsScript: false, triggers: false, dashboard: false });
  assert.deepStrictEqual(planFor(['04_whatsapp/whatsapp/text.js']),
    { reader: false, ext: false, whatsapp: true, appsScript: false, triggers: false, dashboard: false });
  const shared = planFor(['03_sheet/sheets/exclusions.js']);
  assert.deepStrictEqual([shared.reader, shared.whatsapp, shared.dashboard], [true, true, true]);
  assert.deepStrictEqual(planFor(['03_sheet/apps-script/00_Setup.js']),
    { reader: false, ext: false, whatsapp: false, appsScript: true, triggers: true, dashboard: false });
  assert.deepStrictEqual(planFor(['_meta/handoff/2026-12.md', 'tests/x.test.js']),
    { reader: false, ext: false, whatsapp: false, appsScript: false, triggers: false, dashboard: false });
});
