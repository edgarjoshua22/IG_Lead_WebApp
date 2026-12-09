'use strict';
// WhatsApp service control: node 04_whatsapp/whatsapp/ctl.js status | pause | resume | send-test [--sheet test|live]
// status reads the local state.json the service writes (the service need not be running) and prints masked numbers only.
// pause / resume / send-test write through the Sheet (Config wa_paused, an Outbox notice row).
const fs = require('node:fs');
const path = require('node:path');
const tabs = require('../../03_sheet/sheets/tabs.js');
const { dublinStamp } = require('../../03_sheet/sheets/time.js');
const io = require('./sheet-io.js');

const USAGE = 'usage: ctl.js status | pause | resume | send-test [--sheet test|live]';

// {client, readState, clock, out}. readState() -> object|null.
function parseArgs(argv) {
  const i = argv.indexOf('--sheet');
  const which = i >= 0 ? argv[i + 1] : 'test';
  const rest = i >= 0 ? argv.filter((_, j) => j !== i && j !== i + 1) : argv.slice();
  return { which, rest };
}

async function run(argv, { client, readState, clock = Date.now, out = console.log, sheet = 'test' } = {}) {
  const cmd = argv[0];
  if (cmd === 'status') {
    const st = readState();
    if (!st) { out('no state yet: the service has not run'); return; }
    out([
      `state: ${st.state}`,
      `paused: ${st.paused ? 'yes' : 'no'}`,
      `sent today (Coach): ${st.sent_today}`,
      `sent today (self): ${st.self_today}`,
      `last tick: ${st.last_tick}`,
      `recipient: ${st.recipient}`,
      `self: ${st.self}`,
      `mode: ${st.to_self ? 'to-self (test)' : 'normal'}`,
    ].join('\n'));
    return;
  }
  if (cmd === 'pause' || cmd === 'resume') {
    await tabs.setConfig(client, 'wa_paused', cmd === 'pause');
    out(`WhatsApp sending ${cmd === 'pause' ? 'paused (wa_paused=TRUE)' : 'resumed (wa_paused=FALSE)'} on the ${sheet} sheet`);
    return;
  }
  if (cmd === 'send-test') {
    const now = new Date(clock());
    const text = `CRM WhatsApp Service test ${dublinStamp(now).slice(11, 16)}`;
    const id = await io.appendNotice(client, { text, now });
    out(`queued ${id} on the ${sheet} sheet`);
    return;
  }
  throw new Error(USAGE);
}

if (require.main === module) {
  (async () => {
    const argv = process.argv.slice(2);
    const paths = require('../../_shared/lib/paths.js');
    const { which, rest } = parseArgs(argv);
    let client = null;
    if (rest[0] !== 'status') {
      const { resolveSheetId } = require('../../03_sheet/sheets/probe.js');
      const { createClient } = require('../../03_sheet/sheets/client.js');
      const auth = require('../../03_sheet/sheets/auth.js');
      client = createClient({ sheetId: resolveSheetId(which), tokenProvider: (o) => auth.getToken({ keyPath: paths.SA_KEY, ...o }) });
    }
    const readState = () => { try { return JSON.parse(fs.readFileSync(path.join(paths.WHATSAPP, `state.${which}.json`), 'utf8')); } catch (_) { return null; } };
    await run(rest, { client, readState, sheet: which });
  })().catch((e) => { console.error(io.scrub(e.message)); process.exit(1); });
}

module.exports = { run, parseArgs };
