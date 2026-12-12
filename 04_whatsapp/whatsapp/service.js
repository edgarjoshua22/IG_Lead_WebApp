'use strict';
// CRM WhatsApp Service: one WhatsApp Web window, polling the Sheet's Outbox every 60 s and sending rows Edgar approved.
// Usage: node 04_whatsapp/whatsapp/service.js [--sheet test|live] [--to-self]
//   --to-self  sends 'coach' rows to whatsapp_self instead, body prefixed '[TEST → Coach] ' (smoke tests).
//
// Rules this file enforces on top of outbox.plan (which decides what may go):
//   - nothing is sent while Config wa_paused is not exactly FALSE, or while WhatsApp is not logged in;
//   - 'sending' is written BEFORE wa.send and 'sent' after; a send whose outcome is unknown becomes 'check';
//   - an id wa.send reported ok for is never sent again in this process, even if the 'sent' write failed
//     (the write is retried every tick until it lands);
//   - sends are at least 10 s apart; ticks never overlap;
//   - numbers appear only in memory: logs, errors and state.json carry at most '…' + the last 3 digits.
const fs = require('node:fs');
const { renameSync } = require('../../_shared/lib/rename.js');
const cp = require('node:child_process');
const path = require('node:path');
const core = require('../../01_capture/instagram/reader/core.js');
const tabs = require('../../03_sheet/sheets/tabs.js');
const { dublinStamp } = require('../../03_sheet/sheets/time.js');
const { plan, shouldNotice, CAPS } = require('./outbox.js');
const { notice } = require('./text.js');
const { stampOf } = require('./partial.js');
const io = require('./sheet-io.js');
const { createEndShiftSupervisor } = require('./end-shift-supervisor.js');

const MIN = 60000;
const MIN_SEND_GAP_MS = 10000;
const TEST_PREFIX = '[TEST → Coach] ';
const BUILD_START_MINUTES = 6 * 60 + 30;   // Dublin wall clock
const BUILD_OVERRAN_MINUTES = 7 * 60 + 15;
const BRIEF_JS = path.join(__dirname, 'brief.js');
const BUILD_MAX_RUN_MS = 30 * MIN;         // a build that is not the 06:30 one (Retry, late start, stale re-run) is stopped after this
const EXIT_LOCKED = 4;                     // brief.js: another build holds brief.<sheet>.lock
const START_TIMEOUT_MS = 5 * MIN;          // the page must reach ready (or the QR screen) within this, else the service exits to be restarted

const scrub = io.scrub;

const dateOf = (v) => stampOf(v).slice(0, 10);
const errText = (e) => scrub(e && e.message ? e.message : e).slice(0, 200);

// opts: {client, wa, clock, store, toSelf, log, spawnChild, sheet, lockDir, isAlive, exit, startTimeoutMs}. lockDir = where brief.<sheet>.lock lives; isAlive(pid) -> bool. clock() -> ms. store.save(stateObject).
// exit(code) ends the process so Task Scheduler restarts it (a closed window or a page that never loads); injectable so tests do not kill the runner.
// spawnChild(args) -> Promise<{code, error?}> runs `node brief.js <args>`; without it the 06:30 build supervisor is off.
function createService({ client, wa, clock = Date.now, store = { save() {} }, toSelf = false, log = () => {}, spawnChild, sheet = 'test', lockDir, isAlive = pidAlive, exit = (code) => process.exit(code), startTimeoutMs = START_TIMEOUT_MS }) {
  const say = (m) => { try { log(scrub(m)); } catch (_) { /* logging must never break a tick */ } };
  const sentIds = new Set();     // ids wa.send reported ok for, kept for the life of the process
  const pendingWrites = new Map(); // outbox_id -> fields still to write after a successful send
  const seenTrips = new Set();
  const capLogged = new Set();   // '<date>:<key>' already written to SystemLog this process
  let incident = null;           // {t1} while logged out
  let lastGoodAt = clock();      // the last time the page was ready or showed the QR screen (a human can scan that)
  let lastSendAt = 0;
  let busy = false;
  let build = null;              // the running brief.js child: {kind: 'build'|'retry'|'stale', startedAt, result: null | {code, error}}
  let orphan = null;             // a child from before a restart: {kind, pid, date, startedAt}
  let lastState = null;          // the last status object saved, so brief state can be saved on its own
  const tickBlocked = new Set(); // brief ids that must not be sent this tick (a Retry cancel failed partway)
  let buildDate = '';            // Dublin date an automatic or retry build was started
  let rerunDate = '';            // Dublin date the one automatic stale re-run was used
  let overranDate = '';          // Dublin date the overran notice went
  let retryWaiting = false;      // a Retry was asked for (flag already cleared) and waits for the running child

  const sysLog = (status, detail, now) => tabs.log(client, 'wa', status, scrub(detail), { now: new Date(now) })
    .catch((e) => say('SystemLog write failed: ' + errText(e)));

  // ---- notices ----
  const isSelfToday = (r, today) => r.recipient === 'self' && (r.status === 'sent' ? dateOf(r.sent_at) === today : (r.status === 'approved' || r.status === 'sending') && dateOf(r.created_at) === today);

  async function capLog(key, now, sysRows) {
    const today = core.dublinParts(now).date;
    const k = `${today}:${key}`;
    if (capLogged.has(k)) return;
    capLogged.add(k);
    const detail = key === 'self' ? 'notice cap hit' : `${key} cap hit`;
    if ((sysRows || []).some((x) => x[1] === 'wa' && x[3] === detail && dateOf(x[0]) === today)) return;
    await sysLog('error', detail, now);
  }

  // Appends a notice row for Edgar unless the same text went < 60 min ago or the self cap is reached.
  async function queueNotice(kind, fields, ctx) {
    const { rows, now } = ctx;
    const text = notice(kind, fields);
    const recent = rows.filter((r) => r.kind === 'notice').map((r) => ({ body: r.body, sent_at: r.sent_at || r.created_at }));
    if (!shouldNotice(text, recent, now)) return false;
    const today = core.dublinParts(now).date;
    if (rows.filter((r) => isSelfToday(r, today)).length >= CAPS.self) { await capLog('self', now, await ctx.sys()); return false; }
    const id = await io.appendNotice(client, { text, now: new Date(now) });
    rows.push({ outbox_id: id, kind: 'notice', recipient: 'self', body: text, status: 'approved', created_at: dublinStamp(new Date(now)), sent_at: '' });
    return true;
  }
  const tryNotice = async (kind, fields, ctx) => {
    try { return await queueNotice(kind, fields, ctx); } catch (e) { say(`notice ${kind} failed: ${errText(e)}`); return false; }
  };

  const write = (id, fields) => io.setOutbox(client, id, fields);

  // The check notice names the chat the message went to: Edgar's own in --to-self mode or for a 'self' row.
  const checkFields = (row) => ({ outbox_id: row.outbox_id, self: toSelf || row.recipient === 'self' });

  async function failRow(row, error, ctx, { withNotice = true } = {}) {
    const err = scrub(error).slice(0, 200);
    await write(row.outbox_id, { status: 'failed', error: err });
    row.status = 'failed';
    say(`failed ${row.outbox_id} ${row.kind}: ${err}`);
    await sysLog('error', `${row.outbox_id} ${row.kind} failed`, ctx.now);
    if (withNotice && row.kind !== 'notice') await tryNotice('failed', { outbox_id: row.outbox_id, kind: row.kind, error: err }, ctx);
  }

  const refused = new Set();

  async function doSend(row, ctx) {
    const id = row.outbox_id;
    if (sentIds.has(id)) return;
    if (clock() - lastSendAt < MIN_SEND_GAP_MS) { say('send deferred: 10 s gap'); return; }
    // Re-read the row and Config right before 'sending': Edgar may have edited, un-approved or paused since the tick began.
    const fresh = (await io.loadOutbox(client)).find((x) => x.outbox_id === id);
    const config = await io.readConfig(client);
    if (!fresh || fresh.status !== 'approved' || config.wa_paused) { say(`send of ${id} dropped: no longer approved or paused`); return; }
    if (String(fresh.sent_at == null ? '' : fresh.sent_at).trim() !== '') {
      if (!refused.has(id)) { refused.add(id); say(`refusing ${id}: it already has a sent_at`); }
      return;
    }
    Object.assign(row, fresh);
    if (row.recipient !== 'coach' && row.recipient !== 'self') return failRow(row, 'bad recipient', ctx);
    const label = row.recipient === 'coach' && !toSelf ? 'whatsapp_recipient' : 'whatsapp_self';
    let digits;
    try { digits = io.requireNumber(config[label], label); } catch (e) { return failRow(row, e.message, ctx, { withNotice: label !== 'whatsapp_self' }); }
    const testMode = row.recipient === 'coach' && toSelf;
    const body = testMode ? TEST_PREFIX + row.body : String(row.body == null ? '' : row.body);
    if (!body.trim()) return failRow(row, 'empty body', ctx);

    try { await write(id, { status: 'sending', error: '' }); } catch (e) { say(`could not set sending for ${id}, not sending: ${errText(e)}`); return; }
    // A cancel may have raced the write above: re-read, and type nothing unless the row is still 'sending'.
    let again = null;
    try { again = (await io.loadOutbox(client)).find((x) => x.outbox_id === id) || null; } catch (e) { say(`could not re-read ${id} after sending was set, not sending: ${errText(e)}`); return; }
    if (!again || again.status !== 'sending') {
      if (again) Object.assign(row, again);
      say(`warn: send of ${id} aborted: the row is no longer sending (${again ? again.status : 'gone'})`);
      await sysLog('warn', `${id} ${row.kind} send aborted: status changed`, clock());
      return;
    }
    row.status = 'sending';
    let res;
    try { res = await wa.send(digits, body); } catch (e) { res = { ok: false, unconfirmed: true, error: 'unconfirmed: ' + errText(e) }; }
    const at = clock();
    lastSendAt = at;
    res = res || { ok: false, unconfirmed: true, error: 'unconfirmed: no result' };

    if (res.ok) {
      sentIds.add(id);
      // --to-self test deliveries never read 'sent': a real row for Coach can be recreated afterwards.
      const fields = testMode
        ? { status: 'cancelled', error: 'to-self test delivery' }
        : { status: 'sent', sent_at: dublinStamp(new Date(at)), error: '' };
      try { await write(id, fields); Object.assign(row, fields); } catch (e) {
        pendingWrites.set(id, fields);
        say(`sent ${id} but the status write failed (will retry): ${errText(e)}`);
      }
      await sysLog('ok', `${id} ${row.kind} ${fields.status}`, at);
      say(`sent ${id} ${row.kind} to ${row.recipient}`);
    } else if (res.unconfirmed) {
      const err = scrub(res.error || 'unconfirmed').slice(0, 200);
      await write(id, { status: 'check', error: err });
      row.status = 'check';
      await sysLog('error', `${id} ${row.kind} check`, at);
      // A notice to Edgar that could not be confirmed gets no notice of its own: that one could end in check too and
      // repeat. The SystemLog error row above is its record.
      if (!(row.kind === 'notice' && row.recipient === 'self')) await tryNotice('check', checkFields(row), ctx);
    } else {
      await failRow(row, res.error || 'send failed', ctx);
    }
  }


  // ---- the 06:30 brief build (a child process; its crash never reaches the tick) ----
  const isLiveBrief = (r) => r.status !== 'cancelled' && r.status !== 'failed';

  // What survives a restart: the day a build was started, the day the one stale re-run was used, a pending Retry.
  // running: the child in flight ({kind, pid, date, startedAt}); after a restart it is `orphan` until it is accounted for.
  const runningState = () => (build ? { kind: build.kind, pid: build.pid, date: build.date, startedAt: build.startedAt } : orphan);
  const briefState = () => ({ buildDate, rerunDate, overranDate, retryWaiting, running: runningState() });
  let persisted = '';
  function persistBrief() {
    const j = JSON.stringify(briefState());
    if (j === persisted) return;
    try { store.save({ ...(lastState || {}), brief: briefState(), endShift: endShiftState() }); persisted = j; } catch (e) { say('state save failed: ' + errText(e)); }
  }
  try {
    const b = store.load && store.load();
    if (b && b.brief) {
      buildDate = String(b.brief.buildDate || ''); rerunDate = String(b.brief.rerunDate || '');
      overranDate = String(b.brief.overranDate || ''); retryWaiting = b.brief.retryWaiting === true;
      const r = b.brief.running;
      if (r && Number.isFinite(Number(r.pid)) && Number(r.pid) > 0) orphan = { kind: String(r.kind || 'build'), pid: Number(r.pid), date: String(r.date || ''), startedAt: Number(r.startedAt) || 0 };
    }
  } catch (e) { say('state load failed: ' + errText(e)); }
  persisted = JSON.stringify(briefState());

  // ---- automatic end-shift (Phase 7): a child process after each shift, see end-shift-supervisor.js ----
  let esCtx = null; // the current tick's ctx, for notices
  let esInitial;
  try { const b = store.load && store.load(); esInitial = b && b.endShift; } catch (_) { esInitial = undefined; }
  const endShift = spawnChild ? createEndShiftSupervisor({
    spawnChild, sheet, say, isAlive, initial: esInitial,
    clearRefresh: () => tabs.setConfig(client, 'refresh_outbounds_requested', false).then(() => true, (e) => { say('could not clear refresh_outbounds_requested: ' + errText(e)); return false; }),
    onChange: () => { try { store.save({ ...(lastState || {}), brief: briefState(), endShift: endShift.state() }); } catch (e) { say('state save failed: ' + errText(e)); } },
    loadDailyCounts: async () => require('../../05_reports/reports/week.js').dailyCountsFromTab(await tabs.readTab(client, 'DailyCounts')),
    notify: (kind, fields) => (esCtx ? tryNotice(kind, fields, esCtx) : Promise.resolve(false)),
    sysLog: (status, detail, now) => tabs.log(client, 'end_shift', status, scrub(detail), { now: new Date(now) }).catch((e) => say('SystemLog write failed: ' + errText(e))),
  }) : null;
  const endShiftState = () => (endShift ? endShift.state() : undefined);

  // spawnChild(args) -> Promise<{code, error?}> or {done: Promise, kill()}.
  function startChild(kind, now) {
    const { date, minutes } = core.dublinParts(now);
    const b = { kind, result: null, startedAt: now, date, startedMinutes: minutes, killed: '', kill: () => {} };
    build = b;
    const args = [BRIEF_JS, '--sheet', sheet, '--apply'].concat(kind === 'stale' ? ['--stale'] : []);
    let h;
    try { h = spawnChild(args); } catch (e) { h = Promise.reject(e); }
    const done = h && typeof h.then === 'function' ? h : (h && h.done) || Promise.resolve({ code: 1, error: 'no result' });
    if (h && Number.isFinite(h.pid)) b.pid = h.pid;
    if (h && typeof h.kill === 'function') b.kill = () => { try { h.kill(); } catch (e) { say('kill failed: ' + errText(e)); } };
    Promise.resolve(done).then((r) => { b.result = r && typeof r === 'object' ? r : { code: 1, error: 'no result' }; }, (e) => { b.result = { code: 1, error: errText(e) }; });
    say(`brief build started (${kind})`);
    persistBrief();
  }

  // Retry: refused once the brief is sent (or may have been: sending/check); otherwise unsent rows are cancelled and rebuilt.
  async function runRetry(today, rows, ctx, now) {
    const fresh = (await io.loadOutbox(client)).filter((r) => r.kind === 'brief' && dateOf(r.created_at) === today);
    const gone = fresh.find((r) => r.status === 'sent' || r.status === 'sending' || r.status === 'check');
    if (gone) {
      await tryNotice('retryRefused', gone.status === 'sent' ? { time: stampOf(gone.sent_at || gone.created_at).slice(11, 16) } : { status: gone.status }, ctx);
      retryWaiting = false;
      return;
    }
    try {
      for (const r of fresh) {
        if (r.status !== 'pending' && r.status !== 'approved') continue;
        await write(r.outbox_id, { status: 'cancelled' });
        const mine = rows.find((x) => x.outbox_id === r.outbox_id);
        if (mine) mine.status = 'cancelled';
      }
    } catch (e) {
      // A half-done cancel: nothing of today's brief may go out this tick.
      for (const r of fresh) tickBlocked.add(r.outbox_id);
      throw e;
    }
    buildDate = today;
    retryWaiting = false;
    startChild('retry', now);
  }

  async function clearRetryFlag() {
    try { await tabs.setConfig(client, 'retry_brief_requested', false); return true; } catch (e) { say('could not clear retry_brief_requested: ' + errText(e)); return false; }
  }

  async function superviseBrief(config, rows, ctx, now) {
    if (!spawnChild) return;
    const { date: today, minutes } = core.dublinParts(now);
    const todays = () => rows.filter((r) => r.kind === 'brief' && dateOf(r.created_at) === today);
    const liveToday = () => todays().some(isLiveBrief);

    // 0. a child from before a restart: wait while it (or its lock) is alive; once it is gone with no brief row, it failed
    if (orphan && !build) {
      const o = orphan;
      let held = false;
      try { held = o.date === today && (isAlive(o.pid) || (lockDir ? require('./brief.js').lockHeld(lockDir, { now, isAlive, sheet }) : false)); } catch (e) { held = true; say('orphan check failed: ' + errText(e)); }
      if (held) { persistBrief(); return; }
      orphan = null;
      if (o.date === today && !liveToday()) {
        const retrying = o.kind !== 'stale' && rerunDate !== today;
        await tryNotice('buildFailed', { reason: 'the service restarted and the build did not finish', retrying }, ctx);
        if (retrying) { rerunDate = today; startChild('stale', now); }
      }
    }

    // 1. a child that finished
    if (build && build.result) {
      const { kind, result, killed, staleAfter } = build;
      build = null;
      if (result.code === EXIT_LOCKED) {
        say('brief build: another build holds the lock, so none was started here');
      } else if (killed === 'overran') {
        // The overran notice already went. The stale run uses up the day's one re-run.
        if (staleAfter && rerunDate !== today && !liveToday()) { rerunDate = today; startChild('stale', now); }
      } else if (result.code !== 0) {
        const detail = result.error ? `: ${scrub(result.error).slice(0, 120)}` : '';
        const reason = killed === 'timeout' ? 'it ran for more than 30 minutes and was stopped' : `${kind === 'stale' ? 'the stale re-run ' : ''}exited with code ${result.code == null ? 'unknown' : result.code}${detail}`;
        const retrying = kind !== 'stale' && rerunDate !== today && !liveToday();
        await tryNotice('buildFailed', { reason, retrying }, ctx);
        if (retrying) { rerunDate = today; startChild('stale', now); }
      }
    }

    // 2. Retry. Before 06:30 with no brief yet it waits for the normal build, which satisfies it.
    if (config.retry_brief_requested && !retryWaiting && !(minutes < BUILD_START_MINUTES && todays().length === 0)) {
      // The flag is cleared first: if that write fails nothing else happens, so a Retry can never loop.
      if (await clearRetryFlag()) { retryWaiting = true; persistBrief(); }
    }
    if (retryWaiting && !build) await runRetry(today, rows, ctx, now);

    // 3. the normal 06:30 build, once a day
    if (!build && buildDate !== today && minutes >= BUILD_START_MINUTES && !liveToday()) {
      buildDate = today;
      if (config.retry_brief_requested) await clearRetryFlag();
      startChild('build', now);
    }

    // 4. a running child: overran at 07:15 (first build that started earlier) or the generic 30 min guard
    if (build && !build.result && !build.killed) {
      const first = build.kind === 'build' && build.date === today && build.startedMinutes < BUILD_OVERRAN_MINUTES;
      if (first) {
        if (minutes >= BUILD_OVERRAN_MINUTES && overranDate !== today) {
          overranDate = today;
          build.killed = 'overran';
          // The notice claims "last good data" only when a stale run really follows (decided now, used when the child ends).
          build.staleAfter = rerunDate !== today && !liveToday();
          await tryNotice('overran', { stale: build.staleAfter }, ctx);
          build.kill();
        }
      } else if (now - build.startedAt >= BUILD_MAX_RUN_MS) {
        build.killed = 'timeout';
        build.kill();
      }
    }
    persistBrief();
  }

  // ---- housekeeping ----
  async function flushPending(rows) {
    for (const [id, fields] of Array.from(pendingWrites)) {
      try {
        await write(id, fields);
        pendingWrites.delete(id);
        const r = rows.find((x) => x.outbox_id === id);
        if (r) Object.assign(r, fields);
      } catch (e) { say(`retry of ${id} status write failed: ${errText(e)}`); }
    }
  }

  async function watchTrips(ctx) {
    const { now, rows } = ctx;
    const today = core.dublinParts(now).date;
    const sys = await ctx.sys();
    for (const x of sys) {
      if (x[1] !== 'reader' || x[2] !== 'error' || !String(x[3] || '').startsWith('trip:') || dateOf(x[0]) !== today) continue;
      const key = `${x[0]}|${x[3]}`;
      if (seenTrips.has(key)) continue;
      seenTrips.add(key);
      await tryNotice('tripped', { detail: String(x[3]).slice(0, 160) }, { ...ctx, rows });
    }
  }

  async function trackLogin(ctx) {
    const { now, rows } = ctx;
    const st = wa.state();
    if (st === 'logged-out' && !incident) {
      incident = { t1: dublinStamp(new Date(now)) };
      await sysLog('error', 'WhatsApp logged out', now);
    } else if (st === 'ready' && incident) {
      await tryNotice('loggedOut', { t1: incident.t1, t2: dublinStamp(new Date(now)) }, { ...ctx, rows });
      incident = null;
    }
  }

  // A closed window, or a page that never reaches ready/QR, is an outage no heartbeat reveals: log it, then exit non-zero
  // so Task Scheduler restarts the service. The QR screen (logged-out) is a wait for a human scan, never an exit.
  async function watchWindow(now) {
    const st = wa.state();
    if (st === 'ready' || st === 'logged-out') { lastGoodAt = now; return false; }
    let reason = '';
    if (st === 'closed') reason = 'WhatsApp window closed';
    else if (now - lastGoodAt >= startTimeoutMs) reason = `WhatsApp page not ready after ${Math.round(startTimeoutMs / MIN)} min (state=${st})`;
    if (!reason) return false;
    await sysLog('error', `${reason}, service exiting to restart`, now);
    say(`${reason}, exiting to restart`);
    exit(1);
    return true;
  }

  function counts(rows, now) {
    const today = core.dublinParts(now).date;
    let sent = 0; let self = 0;
    for (const r of rows) {
      if (r.status !== 'sent' || dateOf(r.sent_at) !== today) continue;
      if (r.recipient === 'coach') sent++; else if (r.recipient === 'self') self++;
    }
    return { sent, self };
  }

  const stateLabel = (config) => (wa.state() === 'logged-out' ? 'logged-out' : config.wa_paused ? 'paused' : wa.state());

  function save(config, rows, now) {
    const c = counts(rows, now);
    const m = (v) => (String(v == null ? '' : v).trim() === '' ? '(unset)' : io.mask(v));
    try {
      lastState = {
        state: stateLabel(config), sent_today: c.sent, self_today: c.self, paused: !!config.wa_paused,
        last_tick: dublinStamp(new Date(now)), recipient: m(config.whatsapp_recipient), self: m(config.whatsapp_self), to_self: !!toSelf,
      };
      store.save({ ...lastState, brief: briefState(), endShift: endShiftState() });
      persisted = JSON.stringify(briefState());
    } catch (e) { say('state save failed: ' + errText(e)); }
  }

  function makeCtx(rows, now) {
    let sysP = null;
    return { rows, now, sys: () => (sysP = sysP || tabs.readTab(client, 'SystemLog').then((t) => t.rows).catch((e) => { say('SystemLog read failed: ' + errText(e)); return []; })) };
  }

  // On startup a row seen in 'sending' may or may not have gone: it becomes 'check' and is never resent automatically.
  async function startup() {
    const now = clock();
    const rows = await io.loadOutbox(client);
    const ctx = makeCtx(rows, now);
    for (const a of plan({ rows, now, startup: true })) {
      if (a.type !== 'markCheck') continue;
      try {
        await write(a.outbox_id, { status: 'check' });
        const r = rows.find((x) => x.outbox_id === a.outbox_id);
        if (r) r.status = 'check';
        if (!(r && r.kind === 'notice' && r.recipient === 'self')) await tryNotice('check', checkFields(r || { outbox_id: a.outbox_id }), ctx);
      } catch (e) { say(`markCheck ${a.outbox_id} failed: ${errText(e)}`); }
    }
  }

  async function tickInner() {
    const now = clock();
    const config = await io.readConfig(client);
    const rows = await io.loadOutbox(client);
    const ctx = makeCtx(rows, now);
    tickBlocked.clear();
    if (typeof wa.refresh === 'function') await wa.refresh();
    // Pending 'sent' writes go first: a message that went out must not be left 'sending' (startup would turn it into 'check').
    await flushPending(rows);
    if (await watchWindow(now)) return;

    await trackLogin(ctx);
    await watchTrips(ctx);
    try { await superviseBrief(config, rows, ctx, now); } catch (e) { say('brief supervisor failed: ' + errText(e)); }
    if (endShift) {
      esCtx = ctx;
      try { await endShift.tick({ config, rows, now, briefRunning: !!build || !!orphan }); } catch (e) { say('end-shift supervisor failed: ' + errText(e)); }
    }

    const canSend = !config.wa_paused && wa.state() === 'ready';
    // An approved row that already has a sent_at (re-approved after sending) is never resent, and must not starve others.
    const blocked = new Set([...sentIds, ...tickBlocked]);
    for (const r of rows) {
      if (r.status === 'approved' && String(r.sent_at == null ? '' : r.sent_at).trim() !== '') {
        blocked.add(r.outbox_id);
        if (!refused.has(r.outbox_id)) { refused.add(r.outbox_id); say(`refusing ${r.outbox_id}: it already has a sent_at`); }
      }
    }
    const actions = plan({ rows, now, inFlight: blocked });
    for (const a of actions) {
      const row = rows.find((x) => x.outbox_id === a.outbox_id);
      try {
        if (a.type === 'fillApproval') {
          await write(a.outbox_id, { approved_by: 'sheet', approved_at: dublinStamp(new Date(now)) });
          if (row) row.approved_by = 'sheet';
        } else if (a.type === 'cancelStaleBrief') {
          if (sentIds.has(a.outbox_id) || !row) continue;
          await write(a.outbox_id, { status: 'cancelled' });
          row.status = 'cancelled';
          await tryNotice('staleBrief', {}, ctx);
        } else if (a.type === 'capHit') {
          await capLog(a.recipient, now, await ctx.sys());
          // Spec 4.5: over the Coach cap the row fails (error=cap) instead of waiting for the next Dublin day. Self rows stay held (spec 9).
          if (a.recipient === 'coach') {
            for (const id of a.outbox_ids || []) {
              const held = rows.find((x) => x.outbox_id === id);
              if (held && held.status === 'approved' && !sentIds.has(id)) await failRow(held, 'cap', ctx);
            }
          }
        } else if (a.type === 'send') {
          if (!canSend || !row) continue;
          await doSend(row, ctx);
        }
      } catch (e) { say(`action ${a.type} ${a.outbox_id || a.recipient || ''} failed: ${errText(e)}`); }
    }
    save(config, rows, now);
  }

  async function tick() {
    if (busy) return;
    busy = true;
    try { await tickInner(); } catch (e) { say('tick failed: ' + errText(e)); } finally { busy = false; }
  }

  async function heartbeat() {
    const now = clock();
    try {
      const config = await io.readConfig(client);
      const rows = await io.loadOutbox(client);
      const c = counts(rows, now);
      await tabs.log(client, 'wa', 'heartbeat', `state=${stateLabel(config)} sent_today=${c.sent} self_today=${c.self}`, { now: new Date(now) });
      // Who watches the watcher (2026-12-13): the Sheet's alertCheck stamps Config every 5 min; silence = no alerts.
      if (alertsStopped(config, now)) await tryNotice('alertsStopped', {}, makeCtx(rows, now));
      save(config, rows, now);
    } catch (e) { say('heartbeat failed: ' + errText(e)); }
  }

  return { tick, startup, heartbeat };
}

// Pure. Alerts are on, alertCheck has stamped at least once, and the stamp is over 30 min old.
function alertsStopped(config, now) {
  return !!(config && config.alerts_enabled && config.alert_checked_at > 0 && now - config.alert_checked_at > 30 * 60000);
}

// ---- process wiring (not exercised by tests) ----
function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// One state file per sheet: a test run must never suppress or alter the live service's day (state.<sheet>.json).
function createFileStore(dir, sheet = 'test') {
  const name = `state.${sheet}.json`;
  return {
    load() {
      try { return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); } catch (_) { return null; }
    },
    save(obj) {
      fs.mkdirSync(dir, { recursive: true });
      const f = path.join(dir, name);
      fs.writeFileSync(f + '.tmp', JSON.stringify(obj, null, 2));
      renameSync(f + '.tmp', f);
    },
  };
}

// Runs node with args; returns {done: Promise<{code, error?}> (never rejects), kill()}. stdout and stderr are appended,
// scrubbed, to logFile; only stderr's last line is kept as the error. kill() ends the whole process tree (taskkill /T on
// Windows). runKill(cmd, args) is injectable so tests need not run taskkill.
function createChildSpawner({ cwd, logFile, platform = process.platform, runKill = (cmd, args) => cp.spawnSync(cmd, args, { windowsHide: true, stdio: 'ignore' }) }) {
  const toLog = (d) => {
    if (!logFile) return;
    try { fs.mkdirSync(path.dirname(logFile), { recursive: true }); fs.appendFileSync(logFile, scrub(String(d))); } catch (_) { /* logging must never break the service */ }
  };
  return (args) => {
    let child = null;
    let tail = '';
    const done = new Promise((resolve) => {
      let fin = false;
      const end = (r) => { if (!fin) { fin = true; resolve(r); } };
      try { child = cp.spawn(process.execPath, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); } catch (e) { end({ code: 1, error: errText(e) }); return; }
      toLog(`${dublinStamp(new Date())} start ${args.slice(1).join(' ')}
`);
      child.stdout.on('data', toLog);
      child.stderr.on('data', (d) => { toLog(d); tail = (tail + d).slice(-300); });
      child.on('error', (e) => end({ code: 1, error: errText(e) }));
      child.on('close', (code) => {
        const last = scrub(tail.trim().split(String.fromCharCode(10)).pop() || '').slice(0, 120);
        toLog(`${dublinStamp(new Date())} exit ${code}
`);
        end({ code: code === null ? 1 : code, error: code === 0 || !last ? undefined : last });
      });
    });
    return {
      done,
      get pid() { return child ? child.pid : undefined; },
      kill() {
        if (!child || child.exitCode !== null || child.killed) return;
        if (platform === 'win32') runKill('taskkill', ['/T', '/F', '/PID', String(child.pid)]);
        else child.kill('SIGKILL');
      },
    };
  };
}

// Single-instance lock: a live pid in service.lock refuses; a dead one is taken over. Returns a release function.
function acquireLock(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'service.lock');
  for (let i = 0; i < 2; i++) {
    try {
      fs.writeFileSync(f, String(process.pid), { flag: 'wx' });
      return () => { try { fs.rmSync(f, { force: true }); } catch (_) { /* ignore */ } };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let pid = 0;
      try { pid = Number(fs.readFileSync(f, 'utf8')); } catch (_) { /* gone */ }
      let alive = false;
      if (pid > 0) { try { process.kill(pid, 0); alive = true; } catch (err) { alive = err.code === 'EPERM'; } }
      if (alive) throw new Error(`another WhatsApp service is running (pid ${pid})`);
      fs.rmSync(f, { force: true });
    }
  }
  throw new Error('could not take the service lock');
}

// A restart right after a crash finds the dying process still holding the lock (2026-12-12: the retry 20 s after a
// fatal exit gave up while the old pid was closing its browser). Wait up to waitMs for it to exit.
async function acquireLockWaiting(dir, { waitMs = 90000, stepMs = 2000, take = acquireLock } = {}) {
  for (const end = Date.now() + waitMs; ;) {
    try { return take(dir); } catch (e) {
      if (!/another WhatsApp service is running/.test(String(e && e.message)) || Date.now() >= end) throw e;
      await new Promise((r) => setTimeout(r, stepMs));
    }
  }
}

async function main(argv) {
  const arg = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const which = arg('--sheet') || 'test';
  const toSelf = argv.includes('--to-self');
  const paths = require('../../_shared/lib/paths.js');
  const release = await acquireLockWaiting(paths.WHATSAPP);
  const logFile = path.join(paths.WHATSAPP, 'service.log');
  const log = (line) => {
    const l = `${dublinStamp(new Date())} ${line}`;
    console.log(l);
    try { fs.appendFileSync(logFile, l + '\n'); } catch (_) { /* ignore */ }
  };
  process.env.PLAYWRIGHT_BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH || paths.PLAYWRIGHT_BROWSERS;
  const playwright = require(paths.PLAYWRIGHT);
  const { resolveSheetId } = require('../../03_sheet/sheets/probe.js');
  const { createClient } = require('../../03_sheet/sheets/client.js');
  const auth = require('../../03_sheet/sheets/auth.js');
  const client = createClient({ sheetId: resolveSheetId(which), tokenProvider: (o) => auth.getToken({ keyPath: paths.SA_KEY, ...o }) });
  const { createWa } = require('./wa-web.js');
  const wa = createWa({ profileDir: paths.WA_PROFILE, playwright, log: (l) => log(scrub(l)) });
  const svc = createService({ client, wa, store: createFileStore(paths.WHATSAPP, which), toSelf, log, sheet: which, lockDir: paths.WHATSAPP,
    exit: (code) => { log(`exiting with code ${code} so Task Scheduler restarts the service`); try { release(); } catch (_) { /* ignore */ } process.exit(code); }, spawnChild: createChildSpawner({ cwd: paths.ROOT, logFile: path.join(paths.WHATSAPP, 'brief-build.log') }) });
  log(`WhatsApp service starting (sheet: ${which}${toSelf ? ', to-self' : ''})`);
  await wa.start();
  await svc.startup();
  const timers = [];
  const stop = async () => { timers.forEach(clearInterval); await wa.close(); release(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  const run = () => svc.tick();
  timers.push(setInterval(run, MIN), setInterval(() => svc.heartbeat(), 5 * MIN)); // alertCheck calls 10 min of silence an outage
  await run();
  await svc.heartbeat();
}

// Runs fn; a fatal error is appended, scrubbed, to the service log (the console is not redirected any more), then exit(1).
async function runGuarded(fn, { logFile, exit = (c) => process.exit(c), stderr = (s) => console.error(s) } = {}) {
  try { await fn(); } catch (e) {
    const m = scrub(e && e.message ? e.message : e).slice(0, 300);
    stderr(m);
    try {
      const file = logFile || path.join(require('../../_shared/lib/paths.js').WHATSAPP, 'service.log');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, `${dublinStamp(new Date())} fatal: ${m}\n`);
    } catch (_) { /* logging must never mask the exit */ }
    exit(1);
  }
}

if (require.main === module) {
  runGuarded(() => main(process.argv.slice(2)));
}

module.exports = { alertsStopped, runGuarded, createService, scrub, createFileStore, acquireLock, acquireLockWaiting, createChildSpawner, TEST_PREFIX };
