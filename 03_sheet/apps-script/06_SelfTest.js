/**
 * IG LEAD ENGINE — Self test
 * Runs the verification steps from the build plan as real assertions.
 *
 * RUN THIS ON AN EMPTY SYSTEM, BEFORE LOADING REAL DATA.
 * It refuses to run if Tickets already has rows, and clears its own data after.
 */

function runSelfTest() {
  var ss = SpreadsheetApp.getActive();
  var tk = ss.getSheetByName(SH_TICKETS);

  if (tk && tk.getLastRow() > 1) {
    ui_('Self test refuses to run — Tickets already has data.\n\n' +
        'It seeds and deletes rows, so it must only run on an empty system. ' +
        'Run it on a fresh copy of the spreadsheet instead.');
    return;
  }

  var results = [];
  var t = function (name, fn) {
    try {
      var msg = fn();
      results.push({ ok: true, name: name, msg: msg || '' });
    } catch (e) {
      results.push({ ok: false, name: name, msg: e.message });
    }
  };

  var day = 864e5;
  var now = new Date();
  var ago = function (d) { return new Date(now.getTime() - d * day); };

  clearTestData_();

  // ---- 1. Fan-out and same-day dedupe ----
  t('1. Fan-out creates one event and one stub ticket per handle', function () {
    var handles = [];
    for (var i = 1; i <= 20; i++) handles.push('zztest_fan' + i);
    var cap = ss.getSheetByName(SH_CAPTURE);
    cap.getRange('B4').setValue('story_like');
    cap.getRange('B5').setValue('');
    cap.getRange('B6').setValue(now);
    cap.getRange('B8:B60').clearContent();
    cap.getRange(8, 2, handles.length, 1)
       .setValues(handles.map(function (h) { return ['@' + h.toUpperCase()]; }));
    fanOutCapture();

    var events = readSheet_(ss.getSheetByName(SH_ENGAGEMENT))
      .filter(function (r) { return /^zztest_fan/.test(norm_(r[1])); });
    assert_(events.length === 20, 'expected 20 events, got ' + events.length);

    var tickets = readSheet_(ss.getSheetByName(SH_TICKETS))
      .filter(function (r) { return /^zztest_fan/.test(norm_(r[T.handle - 1])); });
    assert_(tickets.length === 20, 'expected 20 stub tickets, got ' + tickets.length);
    assert_(norm_(tickets[0][T.handle - 1]) === 'zztest_fan1',
      'handle not normalised: ' + tickets[0][T.handle - 1]);

    // Re-run identical batch — everything should be rejected as a same-day dupe
    cap.getRange(8, 2, handles.length, 1)
       .setValues(handles.map(function (h) { return [h]; }));
    fanOutCapture();
    var after = readSheet_(ss.getSheetByName(SH_ENGAGEMENT))
      .filter(function (r) { return /^zztest_fan/.test(norm_(r[1])); });
    assert_(after.length === 20,
      'same-day dupes were not rejected: now ' + after.length + ' events');
    return '20 events, 20 tickets, dupes rejected';
  });

  // ---- 2. Counting and scoring maths ----
  t('2. active_days_30d and engagement_total match a hand-computed case', function () {
    seedEvents_('zztest_maths', [
      [ago(1), 'story_like'], [ago(1), 'poll_vote'],
      [ago(3), 'comment'],
      [ago(5), 'story_like'], [ago(5), 'post_like']
    ]);
    recomputeAll();
    var row = ticketRow_('zztest_maths');
    assert_(row[T.engagement_total - 1] === 5,
      'engagement_total expected 5, got ' + row[T.engagement_total - 1]);
    assert_(row[T.active_days_30d - 1] === 3,
      'active_days_30d expected 3, got ' + row[T.active_days_30d - 1]);

    var cfg = settings_(), w = typeWeights_();
    var expected =
      w.story_like * Math.pow(cfg.decay_rate, 1) +
      w.poll_vote  * Math.pow(cfg.decay_rate, 1) +
      w.comment    * Math.pow(cfg.decay_rate, 3) +
      w.story_like * Math.pow(cfg.decay_rate, 5) +
      w.post_like  * Math.pow(cfg.decay_rate, 5);
    var consistency = Math.min(cfg.consistency_cap, 1 + cfg.consistency_step * 2);
    expected = expected * consistency * 1.0; // stage 0-New
    var actual = Number(row[T.priority_score - 1]);
    assert_(Math.abs(actual - expected) < 1.0,
      'priority_score expected ~' + round2_(expected) + ', got ' + actual);
    return 'total=5, activeDays=3, score≈' + round2_(expected);
  });

  // ---- 3. Exclusion filters at the display layer ----
  t('3. Excluded handles never render in Priority', function () {
    seedEvents_('zztest_excluded', [[ago(0), 'dm_in'], [ago(1), 'dm_in']]);
    recomputeAll();
    assert_(inPriority_('zztest_excluded'), 'should be in Priority before exclusion');

    ss.getSheetByName(SH_EXCLUDE).appendRow(['zztest_excluded', 'she_follows', new Date()]);
    recomputeAll();
    assert_(!inPriority_('zztest_excluded'),
      'STILL in Priority after being excluded — display-layer filter is broken');
    return 'present, then absent';
  });

  // ---- 4. Decay ----
  t('4. Old engagement decays out of the score', function () {
    seedEvents_('zztest_old', [[ago(45), 'dm_in'], [ago(50), 'comment']]);
    recomputeAll();
    var row = ticketRow_('zztest_old');
    assert_(Number(row[T.priority_score - 1]) === 0,
      'expected 0 for 45-day-old engagement, got ' + row[T.priority_score - 1]);
    return 'score 0';
  });

  // ---- 6. Stalled-Engaged: the case the first draft got wrong ----
  t('6. Replied-then-quiet-but-still-engaging computes as Stalled-Engaged', function () {
    var evs = [[ago(12), 'dm_in']];
    for (var d = 1; d <= 6; d++) {
      evs.push([ago(d), 'story_like']);
      if (d <= 3) evs.push([ago(d), 'poll_vote']);
    }
    seedEvents_('zztest_stalled', evs);
    setStage_('zztest_stalled', '4s-Stalled');
    recomputeAll();

    var row = ticketRow_('zztest_stalled');
    assert_(row[T.lead_state - 1] === 'Stalled-Engaged',
      'lead_state expected Stalled-Engaged, got ' + row[T.lead_state - 1]);
    assert_(Number(row[T.dm_silent_days - 1]) === 12,
      'dm_silent_days expected 12, got ' + row[T.dm_silent_days - 1]);
    // 6 days of story/poll engagement plus the day she replied = 7 distinct days
    assert_(Number(row[T.active_days_30d - 1]) === 7,
      'active_days_30d expected 7, got ' + row[T.active_days_30d - 1]);

    var why = String(row[T.why_now - 1]).toLowerCase();
    assert_(why.indexOf('new angle') !== -1 && why.indexOf('do not bump') !== -1,
      'why_now must tell her to re-open on a new angle, got: ' + row[T.why_now - 1]);

    // Must outrank a Nurture lead with identical engagement
    seedEvents_('zztest_nurture', evs);
    setStage_('zztest_nurture', '9-Nurture');
    recomputeAll();
    var stalledScore = Number(ticketRow_('zztest_stalled')[T.priority_score - 1]);
    var nurtureScore = Number(ticketRow_('zztest_nurture')[T.priority_score - 1]);
    assert_(stalledScore > nurtureScore * 3,
      'Stalled-Engaged (' + stalledScore + ') should far outrank Nurture (' +
      nurtureScore + ')');
    return 'state ok, silent=12d, active=6d, score ' + stalledScore +
           ' vs nurture ' + nurtureScore;
  });

  // ---- 6b. Re-open cap ----
  t('6b. Three re-opens auto-routes to Nurture', function () {
    for (var i = 0; i < 3; i++) {
      ss.getSheetByName(SH_TOUCHES).appendRow(
        [ago(20 + i * 8), 'zztest_stalled', '4s-Stalled', 'reopen-new-angle', '', false, '', true]);
    }
    recomputeAll();
    var row = ticketRow_('zztest_stalled');
    assert_(Number(row[T.reopen_attempts - 1]) === 3,
      'reopen_attempts expected 3, got ' + row[T.reopen_attempts - 1]);
    assert_(String(row[T.stage - 1]) === '9-Nurture',
      'expected auto-route to 9-Nurture, got ' + row[T.stage - 1]);
    return 'capped and routed';
  });

  // ---- 7. Cooldown suppression ----
  t('7. A re-open today suppresses the lead until the cooldown elapses', function () {
    var evs = [[ago(10), 'dm_in']];
    for (var d = 1; d <= 5; d++) evs.push([ago(d), 'story_like']);
    seedEvents_('zztest_cool', evs);
    setStage_('zztest_cool', '4s-Stalled');
    recomputeAll();
    assert_(inPriority_('zztest_cool'), 'should be visible before the re-open');

    ss.getSheetByName(SH_TOUCHES).appendRow(
      [new Date(), 'zztest_cool', '4s-Stalled', 'reopen-new-angle', '', false, '', true]);
    recomputeAll();
    assert_(!inPriority_('zztest_cool'),
      'should be suppressed during the cooldown but is still in Priority');

    // Backdate the touch past the cooldown — it should return
    var th = ss.getSheetByName(SH_TOUCHES);
    var vals = readSheet_(th);
    for (var i = vals.length - 1; i >= 0; i--) {
      if (norm_(vals[i][1]) === 'zztest_cool') {
        th.getRange(i + 2, 1).setValue(ago(settings_().reopen_cooldown_days + 1));
        break;
      }
    }
    recomputeAll();
    assert_(inPriority_('zztest_cool'), 'should return once the cooldown elapses');
    return 'suppressed then restored';
  });

  // ---- 8. Booking leak ranks top ----
  t('8. Agreed-but-no-Zoom-link outranks everything', function () {
    seedEvents_('zztest_booking', [[ago(2), 'dm_in'], [ago(1), 'story_like']]);
    setStage_('zztest_booking', '5-Call Agreed');
    var row = findTicketRow_(ss.getSheetByName(SH_TICKETS), 'zztest_booking');
    ss.getSheetByName(SH_TICKETS).getRange(row, T.call_agreed_at).setValue(ago(1));
    ss.getSheetByName(SH_TICKETS).getRange(row, T.zoom_link_sent).setValue(false);
    recomputeAll();

    var brief = buildDailyBrief_();
    assert_(brief.indexOf('SEND THESE ZOOM LINKS') !== -1,
      'daily brief is missing the Zoom-link section');
    assert_(brief.indexOf('zztest_booking') !== -1,
      'the leaking booking is not in the brief');
    var linkIdx = brief.indexOf('SEND THESE ZOOM LINKS');
    var listIdx = brief.indexOf("TODAY'S LIST");
    assert_(listIdx === -1 || linkIdx < listIdx,
      'Zoom-link section must come before the general list');
    return 'top of brief';
  });

  // ---- 9. Fire emoji display ----
  t('9. Warmth renders as 1-5 fire emojis', function () {
    var sh = ss.getSheetByName(SH_TICKETS);
    var r1 = findTicketRow_(sh, 'zztest_maths');
    sh.getRange(r1, T.warmth_1_5).setValue(5);
    var r2 = findTicketRow_(sh, 'zztest_old');
    sh.getRange(r2, T.warmth_1_5).setValue(1);
    recomputeAll();
    assert_(ticketRow_('zztest_maths')[T.warmth_display - 1] === '🔥🔥🔥🔥🔥',
      'expected 5 fire emojis, got "' + ticketRow_('zztest_maths')[T.warmth_display - 1] + '"');
    assert_(ticketRow_('zztest_old')[T.warmth_display - 1] === '🔥',
      'expected 1 fire emoji');
    return '🔥 and 🔥🔥🔥🔥🔥';
  });

  // ---- 9b. Priority sorts by score, not by fire ----
  t('9b. Priority sorts by score, not by fire count', function () {
    var sh = ss.getSheetByName(SH_TICKETS);
    // Give a weak lead maximum warmth
    var weak = findTicketRow_(sh, 'zztest_fan3');
    sh.getRange(weak, T.warmth_1_5).setValue(5);
    // And a strong lead minimum warmth
    var strong = findTicketRow_(sh, 'zztest_maths');
    sh.getRange(strong, T.warmth_1_5).setValue(1);
    recomputeAll();

    var pr = readSheet_(ss.getSheetByName(SH_PRIORITY));
    var posWeak = -1, posStrong = -1;
    pr.forEach(function (r, i) {
      var h = String(r[2] || '');
      if (h.indexOf('zztest_fan3') !== -1) posWeak = i;
      if (h.indexOf('zztest_maths') !== -1) posStrong = i;
    });
    assert_(posStrong !== -1 && posWeak !== -1, 'both leads should be in Priority');
    assert_(posStrong < posWeak,
      'gut-feel warmth is driving the sort — the objective score must win');
    return 'score wins over 🔥';
  });

  // ---- 11 + 12. Content attribution and reply-driver ranking ----
  t('11-12. Reply Drivers ranks by replies, not raw engagement', function () {
    var content = ss.getSheetByName(SH_CONTENT);
    content.appendRow(['zzC_loud', ago(10), 'post', 'transformation-result',
                       'before-after', 'TEST loud post', 0, 0, 0, 0]);
    content.appendRow(['zzC_quiet', ago(10), 'post', 'struggle-vulnerability',
                       'personal-story', 'TEST quiet post', 0, 0, 0, 0]);

    // Loud post: lots of engagement, nobody replies
    for (var i = 1; i <= 12; i++) {
      var h = 'zztest_loud' + i;
      seedEvents_(h, [[ago(9), 'post_like']], 'zzC_loud');
      ss.getSheetByName(SH_TOUCHES).appendRow(
        [ago(8), h, '2-Opened', 'observation-compliment', '', false, '', false]);
    }
    // Quiet post: less engagement, most reply
    for (var j = 1; j <= 6; j++) {
      var q = 'zztest_quiet' + j;
      seedEvents_(q, [[ago(9), 'comment']], 'zzC_quiet');
      ss.getSheetByName(SH_TOUCHES).appendRow(
        [ago(8), q, '2-Opened', 'struggle-question', '', j <= 5, 4, false]);
    }
    recomputeAll();
    buildReplyDriversReport();

    var rows = ss.getSheetByName(SH_DRIVERS)
      .getRange(1, 1, ss.getSheetByName(SH_DRIVERS).getLastRow(), 8).getValues();
    var posLoud = -1, posQuiet = -1;
    rows.forEach(function (r, i) {
      if (String(r[0]) === 'transformation-result') posLoud = i;
      if (String(r[0]) === 'struggle-vulnerability') posQuiet = i;
    });
    assert_(posQuiet !== -1 && posLoud !== -1,
      'both topics should appear in the content table');
    assert_(posQuiet < posLoud,
      'the high-engagement/no-reply topic outranked the low-engagement/high-reply one — ' +
      'the report is ranking by vanity metrics');

    // Content rollup should have counted the engagement
    var crows = readSheet_(content);
    var loud = crows.filter(function (c) { return String(c[0]) === 'zzC_loud'; })[0];
    assert_(Number(loud[6]) === 12,
      'content engagements expected 12, got ' + loud[6]);
    return 'reply-poor topic correctly ranked below reply-rich one';
  });

  // ---- 13. Small-sample guard ----
  t('13. Rates on tiny samples are suppressed', function () {
    assert_(rate_(2, 2) === '—',
      'a 2-of-2 sample must not display as 100%, got ' + rate_(2, 2));
    assert_(rate_(5, 10) === '50%', 'a 10-sample rate should display, got ' + rate_(5, 10));
    return 'small samples show "—"';
  });

  clearTestData_();
  recomputeAll();

  // ---- Report ----
  var pass = results.filter(function (r) { return r.ok; }).length;
  var out = ['SELF TEST — ' + pass + '/' + results.length + ' passed', ''];
  results.forEach(function (r) {
    out.push((r.ok ? '  PASS  ' : '  FAIL  ') + r.name);
    if (r.msg) out.push('        ' + r.msg);
  });
  out.push('');
  out.push(pass === results.length
    ? 'All checks passed. Test data has been removed — the system is clean and ready.'
    : 'Some checks failed. Fix before loading real data.');

  var html = HtmlService.createHtmlOutput(
    '<pre style="font:12px/1.6 ui-monospace,Menlo,monospace;white-space:pre-wrap">' +
    out.join('\n').replace(/[&<>]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c];
    }) + '</pre>').setWidth(700).setHeight(560);
  SpreadsheetApp.getUi().showModalDialog(html, 'Self test');
}


// ---------------- test helpers ----------------

function assert_(cond, msg) {
  if (!cond) throw new Error(msg);
}

function seedEvents_(handle, events, contentId) {
  var ss = SpreadsheetApp.getActive();
  var rows = events.map(function (e) {
    return [e[0], handle, e[1], contentId || '', 'selftest', 'selftest'];
  });
  var eng = ss.getSheetByName(SH_ENGAGEMENT);
  eng.getRange(eng.getLastRow() + 1, 1, rows.length, 6).setValues(rows);

  var tk = ss.getSheetByName(SH_TICKETS);
  if (!findTicketRow_(tk, handle)) {
    var row = new Array(T_LAST).fill('');
    row[T.handle - 1] = handle;
    row[T.stage - 1] = '0-New';
    row[T.first_seen - 1] = events[0][0];
    row[T.zoom_link_sent - 1] = false;
    row[T.dnc - 1] = false;
    row[T.she_follows_now - 1] = false;
    tk.getRange(tk.getLastRow() + 1, 1, 1, T_LAST).setValues([row]);
  }
}

function setStage_(handle, stage) {
  var tk = SpreadsheetApp.getActive().getSheetByName(SH_TICKETS);
  var r = findTicketRow_(tk, handle);
  if (r) tk.getRange(r, T.stage).setValue(stage);
}

function ticketRow_(handle) {
  var tk = SpreadsheetApp.getActive().getSheetByName(SH_TICKETS);
  var r = findTicketRow_(tk, handle);
  if (!r) throw new Error('ticket not found: ' + handle);
  return tk.getRange(r, 1, 1, T_LAST).getValues()[0];
}

function inPriority_(handle) {
  var rows = readSheet_(SpreadsheetApp.getActive().getSheetByName(SH_PRIORITY));
  return rows.some(function (r) {
    return String(r[2] || '').indexOf(handle) !== -1;
  });
}

/** Removes every row this test created. Matches on the zztest_ / zzC_ prefixes. */
function clearTestData_() {
  var ss = SpreadsheetApp.getActive();
  var isTest = function (v) { return /^(zztest_|zzc_)/i.test(String(v || '').trim()); };

  [[SH_ENGAGEMENT, 1], [SH_TOUCHES, 1], [SH_TICKETS, T.handle - 1],
   [SH_EXCLUDE, 0], [SH_CONTENT, 0]].forEach(function (spec) {
    var sh = ss.getSheetByName(spec[0]);
    if (!sh || sh.getLastRow() < 2) return;
    var col = spec[1];
    var vals = sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).getValues();
    for (var i = vals.length - 1; i >= 0; i--) {
      if (isTest(vals[i][col])) sh.deleteRow(i + 2);
    }
  });

  var cap = ss.getSheetByName(SH_CAPTURE);
  if (cap) cap.getRange('B8:B60').clearContent();
}
// clasp write-path verification, 2026-09-07.
// First content ever pushed to this project from a local file rather than
// typed into the Monaco editor in a browser. If this comment is visible in
// the Apps Script editor, the local -> Drive path works and batches no
// longer need the injection/wrapper/reload dance. Harmless by construction:
// a comment changes nothing executable.
