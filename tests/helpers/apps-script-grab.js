'use strict';
// Pulls top-level `function name(...) {...}` declarations out of an 03_sheet/apps-script/*.js file and evaluates them as
// globals, so offline tests run the exact code that ships. Shared by tests/logic-test.js and the node tests.
// A function ends at the first line that is exactly "}" (column 0), so helpers must keep that layout.
const fs = require('fs');
const paths = require('../../_shared/lib/paths.js');
const dir = paths.APPS_SCRIPT.split('\\').join('/') + '/';

function grab(file, names) {
  const src = fs.readFileSync(dir + file, 'utf8');
  names.forEach((n) => {
    const re = new RegExp('\\nfunction ' + n + '\\s*\\([\\s\\S]*?\\n\\}', 'm');
    const m = src.match(re);
    if (!m) throw new Error('could not extract ' + n + ' from ' + file);
    eval.call(global, 'global.' + n + ' = ' + m[0].trim().replace(/^function /, 'function '));
  });
}

// alertDecision_ and the pure helpers it calls.
const ALERT_FUNCTIONS = ['readerErrorKind_', 'heartbeatStatus_', 'incidentCloses_', 'alertDecision_', 'alertReadPlan_'];

module.exports = { grab, ALERT_FUNCTIONS, APPS_SCRIPT_DIR: dir };
