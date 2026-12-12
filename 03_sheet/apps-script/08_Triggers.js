/**
 * IG LEAD ENGINE - Phase 2 triggers
 * checkRecomputeRequest: every 5 min, runs recomputeAll when Config!recompute_requested is TRUE
 *   (Sheets-API writes do not fire onEdit, so apply.js raises this flag instead). Every run, here and
 *   from the 4-hourly recomputeAll, logs SystemLog job=recompute status=ok|warn|error; an error or an
 *   aborted write-back sets the flag back to TRUE so the request is retried, not lost.
 * alertCheck: every 5 min, dormant unless Config!alerts_enabled is TRUE.
 */

var ALERT_STALE_MS = 20 * 60 * 1000;
// The WhatsApp service heartbeats every 5 min (2026-12-12), so its silence is an incident after 10.
var ALERT_WA_STALE_MS = 10 * 60 * 1000;
// One subject for every alert email, so Gmail keeps them in one thread (Edgar 2026-12-12).
var ALERT_SUBJECT = 'CRM engine alerts';
var ALERT_STATE_KEY = 'alertState';

/** Row (1-indexed) of a Config setting in column A, or 0 if absent. Never a hardcoded row. */
function configRow_(key) {
  var sh = SpreadsheetApp.getActive().getSheetByName(SH_CONFIG);
  if (!sh || sh.getLastRow() < 2) return 0;
  var keys = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
  for (var i = 0; i < keys.length; i++) {
    if (String(keys[i][0] || '').trim() === key) return i + 2;
  }
  return 0;
}

var RECOMPUTE_INFLIGHT_KEY = 'recomputeInFlight';

/**
 * Pure. What a 5-minute tick should do. requested: Config recompute_requested is TRUE.
 * markerMs: the in-flight marker a recompute sets before it starts and clears when it ends (0 = none).
 * A marker still present when this tick gets the script lock means the last run was killed (for example by
 * the 6-minute execution limit) before it could log or clear it, so its request would otherwise be lost.
 */
function recomputeTickPlan_(requested, markerMs) {
  var stranded = !!markerMs;
  return { run: !!requested || stranded, clearFlag: !!requested, stranded: stranded };
}

/**
 * Pure. The SystemLog row for a recompute outcome.
 * kind: 'ok' | 'aborted' | 'busy' | 'killed' | 'error'.
 * startedMs: when the run STARTED. The row's ts is the start time, not the end, so "a recompute ok row
 * newer than my apply row" means the run read the sheet after that apply (detail holds the duration).
 */
function recomputeLogRow_(kind, ms, message, startedMs) {
  var msg = String(message == null ? '' : message).slice(0, 500);
  var row;
  if (kind === 'ok') row = { job: 'recompute', status: 'ok', detail: Math.round(ms) + ' ms' };
  else if (kind === 'aborted') row = { job: 'recompute', status: 'warn', detail: 'write-back aborted, re-requested: ' + msg };
  else if (kind === 'busy') row = { job: 'recompute', status: 'warn', detail: 'skipped, script lock busy: ' + msg };
  else if (kind === 'killed') row = { job: 'recompute', status: 'error', detail: 'previous run (started ' + msg + ') never finished, probably killed by the 6-minute limit; running again' };
  else row = { job: 'recompute', status: 'error', detail: msg || 'unknown error' };
  if (startedMs) row.ts = new Date(startedMs);
  return row;
}

/**
 * Pure. True when Tickets column A still holds exactly the handles read at the start of the recompute.
 * recomputeAllCore_ writes its computed columns back by position, so any insert, delete or reorder
 * in between would put every value on the wrong row.
 */
function sameHandleColumn_(before, after) {
  if (!before || !after || before.length !== after.length) return false;
  for (var i = 0; i < before.length; i++) {
    if (String(before[i] == null ? '' : before[i]) !== String(after[i] == null ? '' : after[i])) return false;
  }
  return true;
}

/** Best effort: append a SystemLog row by header name. Never throws (a log failure must not mask the real one). */
function logSystem_(row) {
  try {
    var sh = SpreadsheetApp.getActive().getSheetByName('SystemLog');
    if (!sh) return;
    var head = sh.getRange(1, 1, 1, Math.max(1, sh.getLastColumn())).getValues()[0]
      .map(function (h) { return String(h).trim(); });
    var ix = { ts: head.indexOf('ts'), job: head.indexOf('job'), status: head.indexOf('status'), detail: head.indexOf('detail') };
    if (ix.ts < 0 || ix.job < 0 || ix.status < 0 || ix.detail < 0) return;
    var out = head.map(function () { return ''; });
    out[ix.ts] = row.ts || new Date(); out[ix.job] = row.job; out[ix.status] = row.status; out[ix.detail] = row.detail;
    sh.appendRow(out);
    sh.getRange(sh.getLastRow(), ix.ts + 1).setNumberFormat('yyyy-mm-dd hh:mm:ss');
  } catch (e) {
    Logger.log('SystemLog write failed: ' + e);
  }
}

/** Sets Config recompute_requested back to TRUE so the 5-minute trigger retries. Best effort. */
function requestRecompute_() {
  try {
    var row = configRow_('recompute_requested');
    if (row) SpreadsheetApp.getActive().getSheetByName(SH_CONFIG).getRange(row, 2).setValue(true);
  } catch (e) {
    Logger.log('could not set recompute_requested: ' + e);
  }
}

/**
 * Runs recomputeAllCore_ with a completion signal. The caller holds the script lock.
 * Logs SystemLog recompute ok (<ms> ms) / warn (write-back aborted) / error (<message>). On an error or an
 * abort it sets recompute_requested back to TRUE, so the request is retried instead of lost. The in-flight
 * marker covers the one case try/catch cannot: the execution being killed mid-run.
 */
function runRecomputeLogged_() {
  var props = PropertiesService.getScriptProperties();
  var prev = Number(props.getProperty(RECOMPUTE_INFLIGHT_KEY) || 0);
  if (prev) logSystem_(recomputeLogRow_('killed', 0, new Date(prev).toISOString()));
  props.setProperty(RECOMPUTE_INFLIGHT_KEY, String(Date.now()));
  var t0 = Date.now();
  try {
    var r = recomputeAllCore_();
    if (r && r.aborted) {
      requestRecompute_();
      logSystem_(recomputeLogRow_('aborted', Date.now() - t0, r.reason, t0));
    } else {
      logSystem_(recomputeLogRow_('ok', Date.now() - t0, '', t0));
    }
  } catch (e) {
    requestRecompute_();
    logSystem_(recomputeLogRow_('error', Date.now() - t0, (e && e.message) || e, t0));
    throw e;
  } finally {
    props.deleteProperty(RECOMPUTE_INFLIGHT_KEY);
  }
}

function checkRecomputeRequest() {
  var requested = getSetting_('recompute_requested');
  requested = requested === true || String(requested).toUpperCase() === 'TRUE';
  var marker = Number(PropertiesService.getScriptProperties().getProperty(RECOMPUTE_INFLIGHT_KEY) || 0);
  var plan = recomputeTickPlan_(requested, marker);
  if (!plan.run) return;
  var lock = LockService.getScriptLock();
  // If a recompute is running, leave the flag (and its marker) alone; the next 5-minute tick retries.
  if (!lock.tryLock(30000)) return;
  try {
    if (plan.clearFlag) {
      var row = configRow_('recompute_requested');
      if (row) {
        SpreadsheetApp.getActive().getSheetByName(SH_CONFIG).getRange(row, 2).setValue(false);
        SpreadsheetApp.flush();
      }
    }
    runRecomputeLogged_();
  } finally {
    lock.releaseLock();
  }
}

/** Pure. The sub-kind of a reader error row ("trip: ...", "stall: ...", "ingest: ...", "ext: ..."), or ''. */
function readerErrorKind_(detail) {
  var m = /^(trip|stall|ingest|ext):/.exec(String(detail == null ? '' : detail));
  return m ? m[1] : '';
}

/** Pure. The status word of a reader heartbeat detail ("status=active used=..."), or '' when it has none. */
function heartbeatStatus_(detail) {
  var m = /(?:^|\s)status=([a-z-]+)/.exec(String(detail == null ? '' : detail));
  return m ? m[1] : '';
}

/**
 * Pure. Whether row r (newer than the incident) closes open incident key k.
 * hb: r's heartbeat status word, or null when r is not a reader heartbeat. rowDay / sinceDay: Dublin dates.
 */
function incidentCloses_(k, r, hb, rowDay, sinceDay) {
  var active = hb === 'active';
  if (k === 'err:reader:trip' || k.indexOf('jam:') === 0) return r.job === 'reader' && r.status === 'ok' && rowDay > sinceDay;
  if (k === 'err:reader:stall' || k === 'err:reader:ext' || k === 'hidden:reader') return active;
  if (k === 'err:reader:ingest') return hb !== null && /(?:^|\s)ingest=ok(?:\s|$)/.test(r.detail);
  if (k === 'err:reader') return r.job === 'reader' && (r.status === 'ok' || active);
  if (k === 'err:wa') {
    // The wa service writes an ok row only after a send; a ready heartbeat also proves it recovered.
    return r.job === 'wa' && (r.status === 'ok' || (r.status === 'heartbeat' && /(?:^|\s)state=ready(?:\s|$)/.test(r.detail)));
  }
  if (k.indexOf('err:') === 0) return r.job === k.slice(4) && r.status === 'ok';
  return false;
}

/**
 * Pure (no Apps Script globals).
 * logRows: [{ts (Date or ms), job, status, detail}]  nowMs: number
 * state: {lastErrorTs, open: {key: {since, job}}, day, count} or the old {lastErrorTs, stale, incidentAt} or null
 * cfg: {enabled: bool, staleMs?: number, today?: 'yyyy-MM-dd' (Dublin), dailyCap?: number,
 *       dayOf?: fn(ms) -> 'yyyy-MM-dd' (Dublin; alertCheck passes Utilities.formatDate, tests pass Intl)}
 * -> { send: [{subject, body}], state }
 * Incidents are keyed:
 *   err:<job>          a new error row of a non-reader job; closes on a later ok row of that job.
 *   err:reader:<sub>   a new reader error row whose detail starts "<sub>:" (the service's sub-kinds):
 *     trip    closes only on a later reader ok row (the daily row) of a later Dublin day: never within the day;
 *     stall, ext  close on a later reader heartbeat with status=active;
 *     ingest  closes on a later reader heartbeat carrying ingest=ok.
 *   err:reader         a reader error row with no known sub-kind (older rows); closes on ok or status=active.
 *   hidden:reader      two consecutive reader heartbeats with status=hidden at least 15 min apart (the service
 *                      says hidden only inside the active window); closes on status=active. Opens only on a
 *                      heartbeat newer than state.hbTs, so the re-read tail never reopens a closed incident.
 *   stale:reader       newest job=reader heartbeat older than staleMs (only once a reader heartbeat exists).
 *   stale:wa           the same for the newest job=wa heartbeat; tracked apart from the reader's.
 *   err:wa             a job=wa error row (generic err:<job>); closes on a later job=wa ok row or a heartbeat with state=ready.
 *   jam:reader:<kind>  a reader warn row "engage jam <kind>" (the likers / followers list failed twice: Instagram
 *                      likely changed the page); closes like a trip, on the next Dublin day's daily ok row. The
 *                      single "ext: reader action: no likers reply / no likes link" errors before it alert nothing.
 * At most one "opened" email and one "recovered" email per run. Repeat errors of an open key send nothing.
 * At most dailyCap (20) emails per Dublin day; the last one says so. While disabled nothing is sent and the
 * error and heartbeat watermarks move to nowMs, so enabling later never replays rows logged while it was off.
 */
function alertDecision_(logRows, state, nowMs, cfg) {
  var staleMs = (cfg && cfg.staleMs) || 20 * 60 * 1000;
  var cap = (cfg && cfg.dailyCap) || 20;
  var today = (cfg && cfg.today) || '';
  var dayOf = (cfg && cfg.dayOf) || function (ms) { return new Date(ms).toISOString().slice(0, 10); };
  var HIDDEN_MS = 15 * 60 * 1000;
  var st = { lastErrorTs: (state && state.lastErrorTs) || 0, open: {}, day: (state && state.day) || '',
             count: (state && state.count) || 0, hbTs: (state && state.hbTs) || 0 };
  if (state && state.open) {
    Object.keys(state.open).forEach(function (k) { st.open[k] = state.open[k]; });
  } else if (state && state.stale) {
    st.open['stale:reader'] = { since: state.incidentAt || nowMs, job: 'reader' };
  }
  var rows = [];
  (logRows || []).forEach(function (r) {
    var ts = r.ts instanceof Date ? r.ts.getTime() : Number(r.ts);
    if (isNaN(ts)) return;
    rows.push({ ts: ts, job: String(r.job || '').trim().toLowerCase(), status: String(r.status || '').trim().toLowerCase(),
                detail: String(r.detail == null ? '' : r.detail) });
  });
  rows.sort(function (a, b) { return a.ts - b.ts; });
  var isJam = function (r) { return r.job === 'reader' && r.status === 'warn' && /^engage jam [a-z]+/.test(r.detail); };
  var maxErr = rows.reduce(function (m, r) { return r.status === 'error' || isJam(r) ? Math.max(m, r.ts) : m; }, st.lastErrorTs);

  if (!(cfg && cfg.enabled)) {
    st.lastErrorTs = Math.max(maxErr, nowMs);
    st.hbTs = Math.max(st.hbTs, nowMs);
    return { send: [], state: st };
  }

  var opened = [], closed = [], lastHb = 0, lastWaHb = 0, startErr = st.lastErrorTs, startHb = st.hbTs, prevHb = null;
  rows.forEach(function (r) {
    var isReader = r.job === 'reader';
    var hb = isReader && r.status === 'heartbeat' ? heartbeatStatus_(r.detail) : null;
    if (isJam(r)) {
      var jk = 'jam:reader:' + /^engage jam ([a-z]+)/.exec(r.detail)[1];
      if (r.ts > startErr && !st.open[jk]) {
        st.open[jk] = { since: r.ts, job: 'reader' };
        opened.push({ key: jk, text: 'reader: the ' + jk.slice(11) + ' list could not be read twice today; Instagram may have changed the page (lists still fill from the Meta API)' });
      }
    } else if (r.status === 'error' && isReader && /^ext: reader action(?: failed)?: (?:no likers reply|no likes link)/.test(r.detail)) {
      // one failed likers read: the engage jam row covers it once it repeats (2026-12-13, was an alert + recovery each time)
    } else if (r.status === 'error') {
      var sub = isReader ? readerErrorKind_(r.detail) : '';
      var key = isReader && sub ? 'err:reader:' + sub : 'err:' + r.job;
      if (r.ts > startErr && !st.open[key]) {
        st.open[key] = { since: r.ts, job: r.job };
        opened.push({ key: key, text: r.job + ': ' + r.detail.slice(0, 200) });
      }
    } else {
      Object.keys(st.open).forEach(function (k) {
        var o = st.open[k];
        if (!(r.ts > o.since) || !incidentCloses_(k, r, hb, dayOf(r.ts), dayOf(o.since))) return;
        delete st.open[k];
        closed.push(k);
      });
    }
    if (r.job === 'wa' && r.status === 'heartbeat' && r.ts > lastWaHb) lastWaHb = r.ts;
    if (hb !== null) {
      if (hb === 'hidden' && prevHb && prevHb.status === 'hidden' && r.ts - prevHb.ts >= HIDDEN_MS &&
          r.ts > startHb && !st.open['hidden:reader']) {
        st.open['hidden:reader'] = { since: r.ts, job: 'reader' };
        opened.push({ key: 'hidden:reader', text: 'reader: the IG tab has been hidden for 15+ min inside the active window' });
      }
      prevHb = { ts: r.ts, status: hb };
      if (r.ts > lastHb) lastHb = r.ts;
    }
  });
  st.lastErrorTs = maxErr;
  st.hbTs = Math.max(st.hbTs, lastHb);

  if (lastHb) {
    var stale = nowMs - lastHb > staleMs;
    if (stale && !st.open['stale:reader']) {
      st.open['stale:reader'] = { since: nowMs, job: 'reader' };
      opened.push({ key: 'stale:reader', text: 'reader: no heartbeat for over ' + Math.round(staleMs / 60000) +
        ' min (last ' + new Date(lastHb).toISOString() + ' UTC)' });
    } else if (!stale && st.open['stale:reader']) {
      delete st.open['stale:reader'];
      closed.push('stale:reader');
    }
  }

  // The WhatsApp service has its own heartbeat (job=wa), judged apart from the reader's.
  if (lastWaHb) {
    var waStaleMs = (cfg && cfg.waStaleMs) || staleMs;
    var waStale = nowMs - lastWaHb > waStaleMs;
    if (waStale && !st.open['stale:wa']) {
      st.open['stale:wa'] = { since: nowMs, job: 'wa' };
      opened.push({ key: 'stale:wa', text: 'wa: no heartbeat for over ' + Math.round(waStaleMs / 60000) +
        ' min (last ' + new Date(lastWaHb).toISOString() + ' UTC)' });
    } else if (!waStale && st.open['stale:wa']) {
      delete st.open['stale:wa'];
      closed.push('stale:wa');
    }
  }

  var mails = [];
  if (opened.length) {
    mails.push({ subject: 'CRM engine: ' + opened.length + ' new incident' + (opened.length > 1 ? 's' : ''),
                 body: opened.map(function (o) { return o.text; }).join('\n') });
  }
  if (closed.length) {
    mails.push({ subject: 'CRM engine: recovered', body: 'Recovered: ' + closed.join(', ') });
  }
  if (st.day !== today) { st.day = today; st.count = 0; }
  var send = [];
  mails.forEach(function (m) {
    if (st.count >= cap) return;
    st.count++;
    if (st.count === cap) m.body += '\n\nDaily alert cap (' + cap + ') reached; no more emails until tomorrow (Dublin).';
    send.push(m);
  });
  return { send: send, state: st };
}

// Appends an approved WhatsApp notice to Edgar (kind notice, recipient self) in the Outbox, by header name.
function outboxNotice_(ss, text) {
  var sh = ss.getSheetByName('Outbox');
  if (!sh) return;
  var head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim(); });
  var now = new Date();
  var stamp = Utilities.formatDate(now, 'Europe/Dublin', 'yyyy-MM-dd HH:mm:ss');
  var id = 'notice-' + Utilities.formatDate(now, 'Europe/Dublin', 'yyyy-MM-dd-HHmmss') + '-' + Math.floor(Math.random() * 65536).toString(16);
  var v = { outbox_id: id, created_at: stamp, kind: 'notice', recipient: 'self', body: String(text).slice(0, 600),
            status: 'approved', approved_by: 'alert', approved_at: stamp };
  sh.appendRow(head.map(function (h) { return v[h] !== undefined ? v[h] : ''; }));
}

var ALERT_TAIL_ROWS = 500;

/**
 * Pure. Which SystemLog range alertCheck should read. Disabled -> no read at all. Enabled -> only a
 * bounded tail (SystemLog is append-only and grows without limit once heartbeats start).
 */
function alertReadPlan_(enabled, lastRow, tailRows) {
  if (!enabled || lastRow < 2) return { read: false };
  var n = Math.min(lastRow - 1, tailRows || 500);
  return { read: true, startRow: lastRow - n + 1, numRows: n };
}

function alertCheck() {
  // User lock, not the script lock: a long recompute must not make the alert check skip ticks.
  var lock = LockService.getUserLock();
  if (!lock.tryLock(10000)) return;
  try {
    var ss = SpreadsheetApp.getActive();
    var cfg = settings_();
    var enabled = cfg.alerts_enabled === true || String(cfg.alerts_enabled).toUpperCase() === 'TRUE';
    var log = ss.getSheetByName('SystemLog');
    var rows = [];
    var plan = alertReadPlan_(enabled, log ? log.getLastRow() : 0, ALERT_TAIL_ROWS);
    if (plan.read) {
      rows = log.getRange(plan.startRow, 1, plan.numRows, 4).getValues().map(function (r) {
        return { ts: r[0], job: r[1], status: r[2], detail: r[3] };
      });
    }
    var props = PropertiesService.getScriptProperties();
    var state = null;
    try { state = JSON.parse(props.getProperty(ALERT_STATE_KEY) || 'null'); } catch (e) { state = null; }
    var out = alertDecision_(rows, state, Date.now(), { enabled: enabled, staleMs: ALERT_STALE_MS, waStaleMs: ALERT_WA_STALE_MS,
      today: Utilities.formatDate(new Date(), 'Europe/Dublin', 'yyyy-MM-dd'),
      dayOf: function (ms) { return Utilities.formatDate(new Date(ms), 'Europe/Dublin', 'yyyy-MM-dd'); } });
    if (out.send.length) {
      var to = String(cfg.alert_email || '').trim() || Session.getEffectiveUser().getEmail();
      out.send.forEach(function (m) {
        MailApp.sendEmail(to, ALERT_SUBJECT, m.subject + '\n\n' + m.body);
        // Edgar 2026-12-09: the email went unseen (12-09 06:45 stall); each alert is also a WhatsApp notice to him,
        // sent by the PC's WhatsApp service. The email stays as the fallback for when the PC itself is down.
        try { outboxNotice_(ss, m.subject + ': ' + m.body); } catch (e) { console.error('alert notice failed: ' + e); }
      });
    }
    props.setProperty(ALERT_STATE_KEY, JSON.stringify(out.state));
    // The PC's WhatsApp service watches this stamp: no check for 30 min = the alerts themselves stopped (2026-12-13).
    var sh = ss.getSheetByName(SH_CONFIG);
    var at = configRow_('alert_checked_at');
    if (at) sh.getRange(at, 2).setValue(Date.now()); else sh.appendRow(['alert_checked_at', Date.now()]);
  } finally {
    lock.releaseLock();
  }
}
