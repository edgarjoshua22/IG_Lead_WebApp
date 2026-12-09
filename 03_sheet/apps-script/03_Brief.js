/**
 * IG LEAD ENGINE — Daily brief
 * One short list, readable on a phone in under a minute.
 * Order matters: leaks first, then live conversations, then new outreach.
 */

/** Same brief, shown on screen so you can copy it into WhatsApp. */
function showDailyBrief() {
  var text = buildDailyBrief_();
  var html = HtmlService.createHtmlOutput(
    '<div style="font:13px/1.55 -apple-system,Segoe UI,sans-serif;padding:4px">' +
    '<textarea style="width:100%;height:430px;font:12px/1.5 ui-monospace,Menlo,monospace;' +
    'border:1px solid #ccc;border-radius:6px;padding:10px" onclick="this.select()">' +
    text.replace(/[&<>]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c];
    }) +
    '</textarea><p style="color:#666;margin:8px 0 0">Click the text to select all, ' +
    'then copy.</p></div>')
    .setWidth(620).setHeight(520);
  SpreadsheetApp.getUi().showModalDialog(html, 'Daily brief');
}


function buildDailyBrief_() {
  recomputeAll();

  var ss   = SpreadsheetApp.getActive();
  var cfg  = settings_();
  var tz   = cfg.timezone || 'Europe/Dublin';
  var now  = new Date();
  var t    = ss.getSheetByName(SH_TICKETS);

  var L = [];
  L.push('GOOD MORNING — ' + Utilities.formatDate(now, tz, 'EEEE d MMMM'));
  L.push('');

  if (t.getLastRow() < 2) {
    L.push('No leads captured yet.');
    return L.join('\n');
  }

  var rows = t.getRange(2, 1, t.getLastRow() - 1, T_LAST).getValues();
  var excluded = excludeSet_(ss);

  var live = rows.filter(function (r) {
    var h = norm_(r[T.handle - 1]);
    return h && !excluded[h] && r[T.dnc - 1] !== true;
  });

  // --- (a) Agreed to a call but no Zoom link sent. The biggest leak. ---
  var noLink = live.filter(function (r) {
    return r[T.call_agreed_at - 1] && r[T.zoom_link_sent - 1] !== true;
  });
  if (noLink.length) {
    L.push('■ SEND THESE ZOOM LINKS (' + noLink.length + ')');
    L.push('  They said yes and are waiting. This is a booking you already won.');
    noLink.forEach(function (r) {
      var agreed = r[T.call_agreed_at - 1];
      var ago = agreed instanceof Date ? daysBetween_(agreed, now) : '?';
      L.push('  • ' + label_(r) + ' — agreed ' +
             (ago === 0 ? 'today' : ago + ' day(s) ago') +
             (r[T.call_datetime - 1] instanceof Date
               ? ', for ' + Utilities.formatDate(r[T.call_datetime - 1], tz, 'EEE d MMM HH:mm')
               : ', no time agreed yet'));
    });
    L.push('');
  }

  // --- (b) SLA breaches: she replied, we haven't come back ---
  var breached = live.filter(function (r) {
    var hrs = Number(r[T.hours_awaiting_reply - 1]);
    return r[T.stage - 1] === '3-Replied' && hrs > cfg.sla_replied_hours;
  }).sort(function (a, b) {
    return Number(b[T.hours_awaiting_reply - 1]) - Number(a[T.hours_awaiting_reply - 1]);
  });
  if (breached.length) {
    L.push('■ WAITING ON YOU (' + breached.length + ')');
    L.push('  Replies go cold fast. These are the easiest wins today.');
    breached.forEach(function (r) {
      L.push('  • ' + label_(r) + ' — waiting ' +
             Math.round(Number(r[T.hours_awaiting_reply - 1])) + 'h');
    });
    L.push('');
  }

  // --- (c) Calls today ---
  var callsToday = live.filter(function (r) {
    var d = r[T.call_datetime - 1];
    return d instanceof Date && dayKey_(d) === dayKey_(now);
  }).sort(function (a, b) { return a[T.call_datetime - 1] - b[T.call_datetime - 1]; });
  if (callsToday.length) {
    L.push('■ CALLS TODAY (' + callsToday.length + ')');
    callsToday.forEach(function (r) {
      L.push('  • ' + Utilities.formatDate(r[T.call_datetime - 1], tz, 'HH:mm') +
             ' — ' + label_(r));
      var g = r[T.fitness_goal - 1], s = r[T.biggest_struggle - 1];
      if (g) L.push('      goal: ' + g);
      if (s) L.push('      struggle: ' + s);
    });
    L.push('  Send a quick reminder 2h before — cheapest way to cut no-shows.');
    L.push('');
  }

  // --- (d) Stalled but still engaging, cooldown elapsed ---
  var reopen = live.filter(function (r) {
    if (r[T.lead_state - 1] !== 'Stalled-Engaged') return false;
    if (Number(r[T.reopen_attempts - 1]) >= cfg.max_reopen_attempts) return false;
    var lastOut = r[T.last_touch_out - 1];
    if (!(lastOut instanceof Date)) return true;
    return daysBetween_(lastOut, now) >= cfg.reopen_cooldown_days;
  }).sort(function (a, b) {
    return Number(b[T.priority_score - 1]) - Number(a[T.priority_score - 1]);
  }).slice(0, 5);

  if (reopen.length) {
    L.push('■ WORTH RE-OPENING (' + reopen.length + ')');
    L.push('  These went quiet in DMs but are STILL watching your content.');
    L.push('  Do not bump the old thread — open fresh on something new.');
    reopen.forEach(function (r) {
      L.push('  • ' + label_(r) + ' ' + (r[T.warmth_display - 1] || ''));
      L.push('      ' + (r[T.why_now - 1] || ''));
      L.push('      try: ' + (r[T.suggested_angle - 1] || ''));
    });
    L.push('');
  }

  // --- (e) Top priority ---
  var handled = {};
  [].concat(noLink, breached, callsToday, reopen).forEach(function (r) {
    handled[norm_(r[T.handle - 1])] = true;
  });

  var top = live.filter(function (r) {
    return Number(r[T.priority_score - 1]) > 0 && !handled[norm_(r[T.handle - 1])];
  }).sort(function (a, b) {
    return Number(b[T.priority_score - 1]) - Number(a[T.priority_score - 1]);
  }).slice(0, cfg.brief_top_n);

  if (top.length) {
    L.push('■ TODAY\'S LIST (' + top.length + ')');
    top.forEach(function (r, i) {
      L.push('  ' + (i + 1) + '. ' + label_(r) + ' ' + (r[T.warmth_display - 1] || ''));
      L.push('      ' + (r[T.why_now - 1] || ''));
      var hooks = r[T.recent_post_hooks - 1];
      if (hooks) L.push('      talk about: ' + hooks);
      L.push('      try: ' + (r[T.suggested_angle - 1] || ''));
    });
    L.push('');
  }

  if (!noLink.length && !breached.length && !callsToday.length &&
      !reopen.length && !top.length) {
    L.push('Nothing needs you today. Queue is clear.');
    L.push('');
  }

  L.push('—');
  L.push('Cap new conversations at 20–30 a day to keep the account safe.');
  return L.join('\n');
}


function label_(r) {
  var name = r[T.name - 1];
  var h = r[T.handle - 1];
  return (name ? name + ' (@' + h + ')' : '@' + h);
}