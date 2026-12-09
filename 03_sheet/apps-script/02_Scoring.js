/**
 * IG LEAD ENGINE — Scoring
 * Recomputes every derived column on Tickets, then rebuilds the Priority queue.
 * Everything is read into memory once and written back in single bulk writes.
 */

/**
 * Serialised with checkRecomputeRequest via the script lock, so runs never overlap.
 * Logs a SystemLog recompute ok/warn/error row (runRecomputeLogged_ in 08_Triggers). If the lock stays busy
 * for 120 s it logs warn and returns instead of throwing: the run holding the lock is doing the same work.
 */
function recomputeAll() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(120000)) {
    logSystem_(recomputeLogRow_('busy', 0, 'another recompute held the lock for 120 s'));
    return;
  }
  try { runRecomputeLogged_(); } finally { lock.releaseLock(); }
}

function recomputeAllCore_() {
  var ss = SpreadsheetApp.getActive();
  var t  = ss.getSheetByName(SH_TICKETS);
  if (t.getLastRow() < 2) { buildPriorityQueue_(ss, []); return; }

  syncFollowsToExclude();

  var cfg       = settings_();
  var stageMult = stageMultipliers_();
  var now       = new Date();

  var engIdx    = indexEngagement_(ss, cfg, now);
  var touchIdx  = indexTouches_(ss);
  var excluded  = excludeSet_(ss);

  var n    = t.getLastRow() - 1;
  var vals = t.getRange(2, 1, n, T_LAST).getValues();

  var computed = [];
  var stalledToNurture = []; // row offsets; written after the column-A check below, never mid-loop

  for (var i = 0; i < n; i++) {
    var row    = vals[i];
    var handle = norm_(row[T.handle - 1]);
    var e      = engIdx[handle] || emptyEng_();
    var tc     = touchIdx[handle] || emptyTouch_();
    var stage  = String(row[T.stage - 1] || '0-New');

    var lastEng   = e.lastAt;
    var lastReply = e.lastInboundAt;
    var dmSilent  = lastReply ? daysBetween_(lastReply, now) : '';
    var recentlyEngaging = lastEng
      ? daysBetween_(lastEng, now) <= cfg.recent_engagement_days : false;

    var state = leadState_(lastReply, dmSilent, recentlyEngaging, cfg);

    // Stalled leads that have used up their re-opens drop out of the active queue
    if (stage === '4s-Stalled' && tc.reopens >= cfg.max_reopen_attempts) {
      stage = '9-Nurture';
      row[T.stage - 1] = stage;
      stalledToNurture.push(i);
    }

    var mult = stageMultipliers_lookup_(stageMult, stage);
    // A lead who never replied but is still engaging is a missed opener,
    // not a dead lead — score them above a silent one.
    if (stage === '2-Opened' && state === 'Lurker-Warm') mult = LURKER_WARM_MULT;

    // Cooldown: suppress stalled leads until the re-open window opens again
    var cooling = false;
    if (stage === '4s-Stalled' && tc.lastOutAt) {
      cooling = daysBetween_(tc.lastOutAt, now) < cfg.reopen_cooldown_days;
      if (cooling) mult = 0;
    }

    var consistency = Math.min(cfg.consistency_cap,
      1 + cfg.consistency_step * Math.max(0, e.activeDays30 - 1));
    var score = round2_(e.pressure * consistency * mult);

    if (excluded[handle] || row[T.dnc - 1] === true) score = 0;

    var warmth = Number(row[T.warmth_1_5 - 1]) || 0;

    var hoursWaiting = '';
    if (tc.lastOutAt && (!lastReply || lastReply < tc.lastOutAt)) {
      hoursWaiting = round2_((now - tc.lastOutAt) / 36e5);
    }

    computed.push({
      i: i,
      handle: handle,
      profile: handle ? 'https://instagram.com/' + handle : '',
      lastEng: lastEng || '',
      lastReply: lastReply || '',
      dmSilent: dmSilent,
      activeDays: e.activeDays30,
      total: e.total,
      warmthDisplay: warmth > 0 ? repeat_('🔥', warmth) : '',
      score: score,
      state: state,
      reopens: tc.reopens,
      lastOut: tc.lastOutAt || '',
      hoursWaiting: hoursWaiting,
      stage: stage,
      cooling: cooling,
      excluded: !!excluded[handle] || row[T.dnc - 1] === true,
      name: row[T.name - 1],
      topType: e.topType,
      row: row
    });
  }

  var suggested = suggestedWarmth_(computed);

  // Everything below writes back by row position. A Sheets-API insert at the top (apply.js) or a hand edit
  // while this ran would shift the rows, so re-read column A first and abort if it changed. Nothing is
  // written; runRecomputeLogged_ logs warn and re-requests, and the 5-minute trigger runs it again.
  var nNow = t.getLastRow() - 1;
  var handlesNow = nNow > 0 ? t.getRange(2, T.handle, nNow, 1).getValues().map(function (r) { return r[0]; }) : [];
  var handlesThen = vals.map(function (r) { return r[T.handle - 1]; });
  if (!sameHandleColumn_(handlesThen, handlesNow)) {
    return { aborted: true, reason: 'Tickets column A changed during the recompute (' + n + ' rows read, ' + nNow + ' now)' };
  }
  stalledToNurture.forEach(function (k) { t.getRange(k + 2, T.stage).setValue('9-Nurture'); });

  // Bulk write back, column by column, so manual fields are never touched
  var out = computed.map(function (c, k) {
    return {
      profile: c.profile, lastEng: c.lastEng, lastReply: c.lastReply,
      dmSilent: c.dmSilent, activeDays: c.activeDays, total: c.total,
      warmthDisplay: c.warmthDisplay, suggested: suggested[k],
      score: c.score, state: c.state, reopens: c.reopens,
      lastOut: c.lastOut, hoursWaiting: c.hoursWaiting,
      why: whyNow_(c, cfg), angle: suggestedAngle_(c)
    };
  });

  writeCol_(t, T.profile_url,        out.map(function (o) { return [o.profile]; }));
  writeCol_(t, T.last_engagement,    out.map(function (o) { return [o.lastEng]; }));
  writeCol_(t, T.last_reply_in,      out.map(function (o) { return [o.lastReply]; }));
  writeCol_(t, T.dm_silent_days,     out.map(function (o) { return [o.dmSilent]; }));
  writeCol_(t, T.active_days_30d,    out.map(function (o) { return [o.activeDays]; }));
  writeCol_(t, T.engagement_total,   out.map(function (o) { return [o.total]; }));
  writeCol_(t, T.warmth_display,     out.map(function (o) { return [o.warmthDisplay]; }));
  writeCol_(t, T.suggested_warmth,   out.map(function (o) { return [o.suggested]; }));
  writeCol_(t, T.priority_score,     out.map(function (o) { return [o.score]; }));
  writeCol_(t, T.lead_state,         out.map(function (o) { return [o.state]; }));
  writeCol_(t, T.reopen_attempts,    out.map(function (o) { return [o.reopens]; }));
  writeCol_(t, T.last_touch_out,     out.map(function (o) { return [o.lastOut]; }));
  writeCol_(t, T.hours_awaiting_reply, out.map(function (o) { return [o.hoursWaiting]; }));
  writeCol_(t, T.why_now,            out.map(function (o) { return [o.why]; }));
  writeCol_(t, T.suggested_angle,    out.map(function (o) { return [o.angle]; }));

  t.getRange(2, T.last_engagement, n, 2).setNumberFormat('yyyy-mm-dd hh:mm');
  t.getRange(2, T.last_touch_out, n, 1).setNumberFormat('yyyy-mm-dd hh:mm');

  computed.forEach(function (c, k) { c.why = out[k].why; c.angle = out[k].angle; });
  buildPriorityQueue_(ss, computed);
  rollUpContent_(ss, engIdx);

  // The Dashboard reads Tickets through anchored ranges. New tickets are inserted at
  // the TOP of Tickets, which makes Sheets rewrite those anchors downward - the start row
  // had drifted from 2 to 152 by 2026-08-27, silently hiding the 150 newest leads.
  // Rebuilding here keeps the tab honest after every write, since every batch ends in
  // recomputeAll(). buildDashboard() is idempotent and writes only to the Dashboard sheet.
  buildDashboard();
}


/** The two-axis state matrix: DM responsiveness × content engagement. */
function leadState_(lastReply, dmSilent, recentlyEngaging, cfg) {
  if (!lastReply) return recentlyEngaging ? 'Lurker-Warm' : 'Cold';
  if (dmSilent >= cfg.stalled_dm_silent_days) {
    return recentlyEngaging ? 'Stalled-Engaged' : 'Stalled-Cold';
  }
  return recentlyEngaging ? 'Live' : 'Live-Lapsing';
}


/** Plain-English reason this lead is on the list. The client acts on reasons. */
function whyNow_(c, cfg) {
  var h = c.handle;
  if (c.excluded) return 'Excluded — do not contact.';

  var eng = c.activeDays > 0
    ? 'Engaged ' + c.total + ' time' + (c.total === 1 ? '' : 's') +
      ' across ' + c.activeDays + ' separate day' + (c.activeDays === 1 ? '' : 's') +
      ' this month'
    : 'No recent engagement';

  switch (c.state) {
    case 'Stalled-Engaged':
      if (c.cooling) {
        return 'Replied ' + c.dmSilent + ' days ago then went quiet. ' + eng +
               '. Cooling off — re-open in ' +
               Math.ceil(cfg.reopen_cooldown_days -
                 daysBetween_(c.lastOut, new Date())) + ' day(s).';
      }
      return 'Replied ' + c.dmSilent + ' days ago then went quiet — but ' +
             eng.charAt(0).toLowerCase() + eng.slice(1) +
             '. Re-open on a NEW angle. Do not bump the old thread.';
    case 'Lurker-Warm':
      return eng + ', never replied to a DM. The opener missed — try a different angle.';
    case 'Live':
      return 'Live conversation. ' +
             (c.hoursWaiting ? 'Waiting on you for ' +
               Math.round(c.hoursWaiting) + 'h.' : 'She replied — your move.');
    case 'Live-Lapsing':
      return 'Was talking, now quiet on both DMs and content. One nudge, then reassess.';
    case 'Stalled-Cold':
      return 'Replied once, then went quiet everywhere. Low priority.';
    default:
      return eng + '.';
  }
}


function suggestedAngle_(c) {
  if (c.excluded) return '—';
  switch (c.state) {
    case 'Stalled-Engaged':
      return 'Reference something NEW she engaged with. No mention of the silence. ' +
             'Lower-commitment ask than last time.';
    case 'Lurker-Warm':
      return 'Vary the opener — if the last one was a compliment, try a question ' +
             'about her goal or something she posted.';
    case 'Live':
      return 'Keep it to ONE question. Pick up her exact words.';
    default:
      if (c.topType === 'poll_vote')
        return 'Open on her poll answer — it already tells you her struggle.';
      if (c.topType === 'comment')
        return 'Reference her comment, then ask what prompted it.';
      if (c.topType === 'story_reply' || c.topType === 'dm_in')
        return 'She messaged first. Answer properly, then one question back.';
      return 'Reference something she posted recently, then one genuine question.';
  }
}


/** Quintile bands over active leads, so the column is never blank. */
function suggestedWarmth_(computed) {
  var scores = computed.filter(function (c) { return c.score > 0; })
                       .map(function (c) { return c.score; })
                       .sort(function (a, b) { return a - b; });
  if (!scores.length) return computed.map(function () { return ''; });

  var q = [0.2, 0.4, 0.6, 0.8].map(function (p) {
    return scores[Math.min(scores.length - 1, Math.floor(scores.length * p))];
  });

  return computed.map(function (c) {
    if (c.score <= 0) return 1;
    var w = 1;
    for (var i = 0; i < q.length; i++) if (c.score >= q[i]) w = i + 2;
    return w;
  });
}


/** Heat tier by rank position in the sorted queue - top of the list always reads hottest. */
function heatEmoji_(rank, total) {
  if (total <= 1) return '\uD83D\uDD25\uD83D\uDD25\uD83D\uDD25';
  var pct = rank / total;
  if (pct < 0.2)  return '\uD83D\uDD25\uD83D\uDD25\uD83D\uDD25';
  if (pct < 0.5)  return '\uD83D\uDD25\uD83D\uDD25';
  if (pct < 0.8)  return '\uD83D\uDD25';
  return '\uD83E\uDDCA';
}

/** Read PriorityList into [{rank, handle, cat, why}] by header name. Missing/empty tab -> []. */
function readPriorityList_(ss) {
  var pl = ss.getSheetByName('PriorityList');
  if (!pl || pl.getLastRow() < 2) return [];
  var vals = pl.getRange(1, 1, pl.getLastRow(), pl.getLastColumn()).getValues();
  var head = vals[0].map(function (h) { return String(h).trim().toLowerCase(); });
  var ix = {};
  ['rank', 'handle', 'cat', 'why'].forEach(function (k) { ix[k] = head.indexOf(k); });
  if (ix.handle < 0) return [];
  return vals.slice(1).map(function (r) {
    return { rank: ix.rank < 0 ? '' : r[ix.rank], handle: r[ix.handle],
             cat: ix.cat < 0 ? '' : String(r[ix.cat]).trim(), why: ix.why < 0 ? '' : r[ix.why] };
  });
}

/**
 * Pure. listRows [{rank, handle, cat, why}] + byHandle (norm_ handle -> computed row)
 * -> [{item, c}] sorted by rank ascending (non-numeric ranks last, ties keep sheet order),
 * dropping blank handles, unknown handles and excluded rows.
 */
function priorityRows_(listRows, byHandle) {
  return listRows
    .map(function (item, i) { return { item: item, c: byHandle[norm_(item.handle)], i: i }; })
    .filter(function (x) { return x.c && !x.c.excluded; })
    .sort(function (a, b) {
      var ra = parseFloat(a.item.rank), rb = parseFloat(b.item.rank);
      var na = isNaN(ra) ? Infinity : ra, nb = isNaN(rb) ? Infinity : rb;
      if (na !== nb) return na < nb ? -1 : 1;
      return a.i - b.i;
    })
    .map(function (x) { return { item: x.item, c: x.c }; });
}

/** Sorted, exclusion-filtered client view. Excluded rows are never rendered. */
function buildPriorityQueue_(ss, computed) {
  var sh = ss.getSheetByName(SH_PRIORITY);
  if (sh.getLastRow() > 1) {
    sh.getRange(2, 1, sh.getMaxRows() - 1, 8).clearContent().clearFormat();
  }

  // The curated list lives in the PriorityList tab (rank, handle, cat, why, updated_at),
  // written by the curator via 03_sheet/sheets/apply.js. Read by header name.
  var listRows = readPriorityList_(ss);

  var byHandle = {};
  computed.forEach(function (c) { byHandle[norm_(c.handle)] = c; });

  var catLabel = { booked: 'Close to booking', talks: 'In talks / call-adjacent', stalled_by_us: 'Replied - our last msg needs a real follow-up' };
  var catHeat  = { booked: '\uD83D\uDD25\uD83D\uDD25\uD83D\uDD25', talks: '\uD83D\uDD25\uD83D\uDD25', stalled_by_us: '\uD83D\uDD25' };

  var ordered = priorityRows_(listRows, byHandle);

  if (!listRows.length) {
    sh.getRange('A2').setValue('PriorityList is empty - the curator writes it via 03_sheet/sheets/apply.js.');
    return;
  }
  if (!ordered.length) {
    sh.getRange('A2').setValue('Nothing to show - every PriorityList handle is excluded or not in Tickets.');
    return;
  }

  var rows = ordered.map(function (x, i) {
    var c = x.c;
    return [i + 1, c.name || '', c.handle, (catLabel[x.item.cat] || x.item.cat) + ' (' + c.stage + ')', (catHeat[x.item.cat] || ''),
            x.item.why, c.angle, c.row[T.next_action - 1] || ''];
  });

  sh.getRange(2, 1, rows.length, 8).setValues(rows)
    .setWrap(true).setVerticalAlignment('top');

  var linkFormulas = ordered.map(function (x) {
    return ['=HYPERLINK("https://instagram.com/' + x.c.handle + '","' + x.c.handle + '")'];
  });
  sh.getRange(2, 3, rows.length, 1).setFormulas(linkFormulas);
  sh.getRange(2, 1, rows.length, 8).setBackgrounds(rows.map(function () { return ['#ffffff','#ffffff','#ffffff','#ffffff','#ffffff','#ffffff','#ffffff','#ffffff']; }));
  sh.getRange(2, 5, rows.length, 1).setFontSize(11);
}




/* ===== RECONSTRUCTED 2026-07-31 after accidental deletion (18 functions) =====
 * Rebuilt from confirmed call-site evidence across recomputeAll, fanOutCapture,
 * rollUpContent_, and the live Config sheet. stageMultipliers_ values are the
 * REAL live-sheet numbers (Config!H2:I13), not a placeholder - they matched the
 * 00_Setup.gs defaults exactly, so no business tuning was lost.
 * indexEngagement_ / indexTouches_ / repliedHandles_ / calledHandles_ are
 * best-effort reconstructions of internal logic (external call shape is
 * confirmed exact; internal decay/pressure formula is inferred from cfg fields
 * that were clearly meant for it - decay_rate, consistency_step/cap). Verify
 * priority_score values look sane after this runs.
 */

function settings_() {
  var sh = SpreadsheetApp.getActive().getSheetByName(SH_CONFIG);
  var rows = sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues();
  var cfg = {};
  rows.forEach(function (r) {
    var k = String(r[0] || '').trim();
    if (k) cfg[k] = r[1];
  });
  return cfg;
}

function getSetting_(key) {
  return settings_()[key];
}

function typeWeights_() {
  var sh = SpreadsheetApp.getActive().getSheetByName(SH_CONFIG);
  var rows = sh.getRange(2, 5, sh.getLastRow() - 1, 2).getValues();
  var w = {};
  rows.forEach(function (r) {
    var k = String(r[0] || '').trim();
    if (k) w[k] = r[1];
  });
  return w;
}

function stageMultipliers_() {
  var sh = SpreadsheetApp.getActive().getSheetByName(SH_CONFIG);
  var rows = sh.getRange(2, 8, sh.getLastRow() - 1, 2).getValues();
  var m = {};
  rows.forEach(function (r) {
    var k = String(r[0] || '').trim();
    if (k) m[k] = r[1];
  });
  return m;
}

function stageMultipliers_lookup_(stageMult, stage) {
  return (stageMult && stageMult[stage] != null) ? stageMult[stage] : 1;
}

function readSheet_(sheet) {
  if (!sheet || sheet.getLastRow() < 2) return [];
  return sheet.getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()).getValues();
}

function writeCol_(sheet, col, values) {
  if (!values.length) return;
  sheet.getRange(2, col, values.length, 1).setValues(values);
}

function dayKey_(date) {
  return Utilities.formatDate(date, Session.getScriptTimeZone(), 'yyyy-MM-dd');
}

function repeat_(str, n) {
  return n > 0 ? new Array(n + 1).join(str) : '';
}

function daysBetween_(a, b) {
  return (b - a) / 86400000;
}

function round2_(n) {
  return Math.round(n * 100) / 100;
}

function emptyEng_() {
  return { total: 0, pressure: 0, activeDays30: 0, lastAt: null, lastInboundAt: null, topType: '', raw: [] };
}

function emptyTouch_() {
  return { reopens: 0, lastOutAt: null };
}

function indexEngagement_(ss, cfg, now) {
  var rows = readSheet_(ss.getSheetByName(SH_ENGAGEMENT));
  var weights = typeWeights_();
  var idx = {};
  rows.forEach(function (r) {
    var ts = r[0], h = norm_(r[1]), type = String(r[2] || '').trim(), content = r[3];
    if (!h || !(ts instanceof Date)) return;
    if (!idx[h]) idx[h] = emptyEng_();
    var e = idx[h];
    e.total++;
    e.raw.push({ content: content, type: type, ts: ts });
    var age = Math.max(0, daysBetween_(ts, now));
    e.pressure += (weights[type] || 0) * Math.pow(cfg.decay_rate, age);
    if (!e.lastAt || ts > e.lastAt) e.lastAt = ts;
    if (type === 'dm_in' && (!e.lastInboundAt || ts > e.lastInboundAt)) e.lastInboundAt = ts;
    if (age <= cfg.engagement_window_days) {
      if (!e._days) e._days = {};
      var dk = dayKey_(ts);
      if (!e._days[dk]) { e._days[dk] = true; e.activeDays30++; }
    }
    if (!e._typeCounts) e._typeCounts = {};
    e._typeCounts[type] = (e._typeCounts[type] || 0) + 1;
  });
  Object.keys(idx).forEach(function (h) {
    var e = idx[h];
    var top = '', topN = 0;
    Object.keys(e._typeCounts || {}).forEach(function (t) {
      if (e._typeCounts[t] > topN) { topN = e._typeCounts[t]; top = t; }
    });
    e.topType = top;
    delete e._days;
    delete e._typeCounts;
  });
  return idx;
}

function indexTouches_(ss) {
  var rows = readSheet_(ss.getSheetByName(SH_TOUCHES));
  var idx = {};
  rows.forEach(function (r) {
    var ts = r[0], h = norm_(r[1]), angle = String(r[3] || '').trim();
    if (!h || !(ts instanceof Date)) return;
    if (!idx[h]) idx[h] = emptyTouch_();
    var tc = idx[h];
    if (!tc.lastOutAt || ts > tc.lastOutAt) tc.lastOutAt = ts;
    if (angle === 'reopen-new-angle') tc.reopens++;
  });
  return idx;
}

function repliedHandles_(ss) {
  var rows = readSheet_(ss.getSheetByName(SH_ENGAGEMENT));
  var set = {};
  rows.forEach(function (r) {
    var h = norm_(r[1]), type = String(r[2] || '').trim();
    if (h && type === 'dm_in') set[h] = true;
  });
  return set;
}

function calledHandles_(ss) {
  var rows = readSheet_(ss.getSheetByName(SH_TICKETS));
  var set = {};
  rows.forEach(function (r) {
    var h = norm_(r[T.handle - 1]);
    if (h && r[T.call_datetime - 1]) set[h] = true;
  });
  return set;
}

function rollUpContent_(ss, engIdx) {
  var sh = ss.getSheetByName(SH_CONTENT);
  if (sh.getLastRow() < 2) return;
  var ids = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues().map(function (r) { return String(r[0]).trim(); });
  var byContent = {};
  Object.keys(engIdx).forEach(function (h) {
    engIdx[h].raw.forEach(function (ev) {
      var cid = String(ev.content || '').trim();
      if (!cid) return;
      if (!byContent[cid]) byContent[cid] = { events: 0, handles: {} };
      byContent[cid].events++;
      byContent[cid].handles[h] = true;
    });
  });
  var replyByHandle = repliedHandles_(ss);
  var callByHandle = calledHandles_(ss);
  var out = ids.map(function (id) {
    var b = byContent[id];
    if (!b) return [0, 0, 0, 0];
    var hs = Object.keys(b.handles);
    var replies = hs.filter(function (h) { return replyByHandle[h]; }).length;
    var calls = hs.filter(function (h) { return callByHandle[h]; }).length;
    return [b.events, hs.length, replies, calls];
  });
  sh.getRange(2, 7, out.length, 4).setValues(out);
}

