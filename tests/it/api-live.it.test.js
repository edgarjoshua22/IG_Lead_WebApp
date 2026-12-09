// Live read-only check of the Meta API (Phase 8). Runs only with CRM_IT=1, and only after Edgar has re-issued the
// trimmed token. Counts against the real daily API budget (the real api-state.json); captures go to a temp folder.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const enabled = !!process.env.CRM_IT;

test('Meta API: account id, one paced poll opening one chat, no token anywhere in the output', { skip: !enabled }, async () => {
  const paths = require('../../_shared/lib/paths.js');
  const { createGraph } = require('../../01_capture/instagram/api/graph.js');
  const { pollOnce } = require('../../01_capture/instagram/api/poll.js');
  const graph = createGraph({ tokenFile: paths.META_TOKEN, stateFile: paths.API_STATE, usageFile: paths.API_USAGE });
  assert.match(await graph.igId(), /^\d+$/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-live-'));
  const r = await pollOnce({ graph, capturesDir: dir, readNewestTs: () => 0, maxOpen: 1 });
  assert.strictEqual(r.stopped, null);
  const files = [];
  const walk = (d) => { for (const n of fs.readdirSync(d)) { const p = path.join(d, n); if (fs.statSync(p).isDirectory()) walk(p); else files.push(p); } };
  walk(dir);
  if (r.conversations > 0) {
    assert.ok(files.length >= 1, 'one capture written');
    assert.ok(JSON.parse(fs.readFileSync(files[0], 'utf8')).msgs.length >= 1);
  }
  for (const p of files) assert.ok(!fs.readFileSync(p, 'utf8').includes('EAA'), 'no token in ' + path.basename(p));
});
