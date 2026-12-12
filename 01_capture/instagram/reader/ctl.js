'use strict';
// Reader control: node 01_capture/instagram/reader/ctl.js status | pause [minutes] | resume | ceiling | reload-ext
// reload-ext: the Chrome extension reloads itself from disk at its next plan poll (Edgar's OK needed, AGENTS.md).
// pause <minutes> lifts itself after that many minutes; a bare pause lasts until resume.
// Works on the local files only (state.json, pause file) via store.js; the service need not be running.
const fs = require('node:fs');
const core = require('./core.js');
const { createStore } = require('./store.js');

const USAGE = 'usage: ctl.js status | pause [minutes] | resume | ceiling | reload-ext';

// Phase 8: one line on the Meta API reader from its local state file (the mode itself lives in the Sheet's Config).
function apiLine(file, now) {
  const P = require('../api/pace.js');
  if (!fs.existsSync(file)) return 'api: not started';
  const s = P.rollDay(P.loadState(file), now);
  const week = s.history.slice(-7);
  const peak = Math.max(0, ...week.map((h) => Math.max(h.peaks.call, h.peaks.cpu, h.peaks.time)));
  return `api: today ${s.calls.msg + s.calls.post} calls, last hour ${P.inLastHour(s, now)}, tripped ${s.tripped ? 'yes' : 'no'}, last 7 days peak ${peak}%`;
}

function run(argv, { store = createStore(), clock = Date.now, out = console.log, apiStateFile = require('../../../_shared/lib/paths.js').API_STATE } = {}) {
  const cmd = argv[0];
  const now = clock();
  const today = core.dublinParts(now).date;
  const st = store.readState();
  const sameDay = st.date === today;
  const todayRow = st.history.find((h) => h.date === today);
  const tripped = sameDay ? !!st.tripped : !!(todayRow && todayRow.trips > 0);
  const ceiling = core.ceilingFor(st.history, today);
  if (cmd === 'pause') {
    const arg = argv[1];
    let minutes;
    if (arg !== undefined) {
      minutes = Number(arg);
      if (!(Number.isFinite(minutes) && minutes > 0)) throw new Error('pause: minutes must be a positive number; ' + USAGE);
    }
    store.setPaused(true, { minutes, nowMs: now });
    out(minutes ? `reader paused for ${minutes} min (until ${new Date(now + Math.round(minutes * 60000)).toISOString()})` : 'reader paused');
    return;
  }
  if (cmd === 'resume') { store.setPaused(false); out('reader resumed'); return; }
  if (cmd === 'reload-ext') {
    store.askReloadExt();
    out('extension reload asked; it happens at the next plan poll (the Instagram page must be answering)');
    return;
  }
  if (cmd === 'status') {
    const contact = st.lastContactAt ? `${Math.round((now - st.lastContactAt) / 60000)} min ago` : 'never';
    const p = store.pauseInfo(now);
    const paused = !p.paused ? 'no' : p.until != null ? `yes, until ${new Date(p.until).toISOString()}` : 'yes';
    out([
      `paused: ${paused}`,
      `tripped: ${tripped ? 'yes' : 'no'}`,
      `used: ${sameDay ? st.used : 0}`,
      `ceiling: ${ceiling}`,
      `last contact: ${contact}`,
      apiLine(apiStateFile, now),
    ].join('\n'));
    return;
  }
  if (cmd === 'ceiling') {
    const lines = [`ceiling: ${ceiling} (${today})`, 'history (date, trips):'];
    for (const h of st.history) lines.push(`  ${h.date}  trips ${h.trips}`);
    out(lines.join('\n'));
    return;
  }
  throw new Error(USAGE);
}

if (require.main === module) {
  try { run(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(1); }
}

module.exports = { run };
