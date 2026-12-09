/**
 * IG LEAD ENGINE — Reports
 * Reply Drivers: which content brings in people who actually talk back,
 * and which openers actually earn replies.
 *
 * Ranking is by reply rate and calls booked — never by raw engagement.
 * Rates on tiny samples are suppressed rather than displayed.
 */

var MIN_SAMPLE_FOR_RATE = 5;   // below this, a percentage is noise

function buildReplyDriversReport() {
  var ss  = SpreadsheetApp.getActive();
  var cfg = settings_();
  var sh  = ss.getSheetByName(SH_DRIVERS);
  sh.clear();
  sh.getRange(1, 1, sh.getMaxRows(), sh.getMaxColumns()).clearFormat();

  var content = readSheet_(ss.getSheetByName(SH_CONTENT));
  var touches = readSheet_(ss.getSheetByName(SH_TOUCHES));
  var tickets = readSheet_(ss.getSheetByName(SH_TICKETS));
  var attribution = attributeLeads_(ss, content);

  var r = 1;
  r = h1_(sh, r, 'REPLY DRIVERS');
  sh.getRange(r++, 1).setValue(
    'Generated ' + Utilities.formatDate(new Date(),
      cfg.timezone || 'Europe/Dublin', 'd MMM yyyy'));
  r++;

  // ---- Data sufficiency gate ----
  var enough = touches.length >= cfg.min_touches_for_report &&
               content.length >= cfg.min_content_for_report;
  if (!enough) {
    sh.getRange(r, 1, 1, 6).merge().setValue(
      'NOT ENOUGH DATA YET — treat everything below as a hypothesis, not a finding.\n' +
      'You have ' + touches.length + ' logged messages (need ' +
      cfg.min_touches_for_report + ') and ' + content.length +
      ' tagged posts (need ' + cfg.min_content_for_report + ').\n' +
      'Percentages on small samples look like insight and are usually noise. ' +
      'Rates below a sample of ' + MIN_SAMPLE_FOR_RATE + ' are shown as "—".')
      .setWrap(true).setBackground('#fce8b2').setVerticalAlignment('middle');
    sh.setRowHeight(r, 62);
    r += 2;
  }

  r = contentSection_(sh, r, content, attribution, enough);
  r = pollSection_(sh, r, content, attribution);
  r = angleSection_(sh, r, touches);
  r = funnelSection_(sh, r, tickets, touches);
  r = objectionSection_(sh, r, tickets);
  r = reflectionSection_(sh, r, content, attribution, touches, tickets, enough);

  sh.setColumnWidth(1, 260);
  for (var c = 2; c <= 7; c++) sh.setColumnWidth(c, 105);
  SpreadsheetApp.getActive().setActiveSheet(sh);
}


/** First content a lead engaged with = the thing that brought them in. */
function attributeLeads_(ss, content) {
  var topicById = {}, formatById = {}, rowById = {};
  content.forEach(function (c) {
    var id = String(c[0]).trim();
    if (!id) return;
    topicById[id]  = String(c[3] || 'untagged');
    formatById[id] = String(c[2] || '');
    rowById[id]    = c;
  });

  // Earliest content-linked engagement per handle
  var first = {};
  readSheet_(ss.getSheetByName(SH_ENGAGEMENT)).forEach(function (e) {
    var ts = e[0], h = norm_(e[1]), cid = String(e[3] || '').trim();
    if (!h || !cid || !(ts instanceof Date)) return;
    if (!first[h] || ts < first[h].ts) first[h] = { ts: ts, cid: cid };
  });

  var replied = repliedHandles_(ss);
  var dmed = {};
  readSheet_(ss.getSheetByName(SH_TOUCHES)).forEach(function (t) {
    var h = norm_(t[1]); if (h) dmed[h] = true;
  });

  var called = {};
  var tk = ss.getSheetByName(SH_TICKETS);
  if (tk.getLastRow() > 1) {
    tk.getRange(2, 1, tk.getLastRow() - 1, T_LAST).getValues().forEach(function (row) {
      if (row[T.zoom_link_sent - 1] === true) called[norm_(row[T.handle - 1])] = true;
    });
  }

  return {
    first: first, topicById: topicById, formatById: formatById, rowById: rowById,
    replied: replied, dmed: dmed, called: called
  };
}


function contentSection_(sh, r, content, a, enough) {
  r = h2_(sh, r, '1. WHAT BRINGS IN PEOPLE WHO REPLY');
  sh.getRange(r++, 1).setValue(
    'Ranked by calls booked, then reply rate. NOT by engagement — the post with ' +
    'the most likes is usually not the post that produces clients.')
    .setFontColor('#666').setWrap(true);

  var postsPerTopic = {};
  content.forEach(function (c) {
    var topic = String(c[3] || 'untagged');
    postsPerTopic[topic] = (postsPerTopic[topic] || 0) + 1;
  });

  var byTopic = {};
  Object.keys(a.first).forEach(function (h) {
    var topic = a.topicById[a.first[h].cid];
    if (!topic) return;
    if (!byTopic[topic]) byTopic[topic] = { leads: 0, dmed: 0, replied: 0, called: 0 };
    var b = byTopic[topic];
    b.leads++;
    if (a.dmed[h]) b.dmed++;
    if (a.replied[h]) b.replied++;
    if (a.called[h]) b.called++;
  });

  var rows = Object.keys(byTopic).map(function (topic) {
    var b = byTopic[topic];
    var posts = postsPerTopic[topic] || 0;
    return {
      topic: topic, posts: posts, leads: b.leads,
      perPost: posts ? round2_(b.leads / posts) : '',
      dmed: b.dmed, replied: b.replied, called: b.called,
      rate: b.dmed >= MIN_SAMPLE_FOR_RATE ? b.replied / b.dmed : null
    };
  }).sort(function (x, y) {
    if (y.called !== x.called) return y.called - x.called;
    return (y.rate || 0) - (x.rate || 0);
  });

  r = table_(sh, r,
    ['topic', 'posts', 'leads', 'leads/post', 'DMed', 'replied', 'reply rate', 'calls'],
    rows.map(function (x) {
      return [x.topic, x.posts, x.leads, x.perPost, x.dmed, x.replied,
              x.rate === null ? '—' : pct_(x.rate), x.called];
    }));

  if (!rows.length) {
    sh.getRange(r++, 1).setValue('No content-linked engagement yet.').setFontColor('#999');
  }
  return r + 1;
}


function pollSection_(sh, r, content, a) {
  var polls = content.filter(function (c) {
    return String(c[2]) === 'poll' || String(c[3]) === 'question-poll';
  });
  if (!polls.length) return r;

  r = h2_(sh, r, '2. YOUR POLLS, RANKED BY WHAT THEY ACTUALLY PRODUCED');
  sh.getRange(r++, 1).setValue(
    'Polls are the cheapest lead source you have — one tap, no friction. But a poll ' +
    'that asks a preference identifies nobody. A poll that asks about a struggle ' +
    'pre-sorts every voter and hands you the opener.')
    .setFontColor('#666').setWrap(true);

  var perPoll = {};
  Object.keys(a.first).forEach(function (h) {
    var cid = a.first[h].cid;
    if (!perPoll[cid]) perPoll[cid] = { leads: 0, replied: 0, called: 0 };
    perPoll[cid].leads++;
    if (a.replied[h]) perPoll[cid].replied++;
    if (a.called[h]) perPoll[cid].called++;
  });

  var rows = polls.map(function (c) {
    var id = String(c[0]).trim();
    var p = perPoll[id] || { leads: 0, replied: 0, called: 0 };
    return [String(c[5] || id).substring(0, 70), c[1], p.leads, p.replied, p.called];
  }).sort(function (x, y) {
    if (y[4] !== x[4]) return y[4] - x[4];
    return y[3] - x[3];
  });

  return table_(sh, r, ['poll', 'date', 'leads', 'replied', 'calls'], rows) + 1;
}


function angleSection_(sh, r, touches) {
  r = h2_(sh, r, '3. WHICH OPENERS EARN A REPLY');

  var byAngle = {};
  touches.forEach(function (t) {
    var angle = String(t[3] || 'untagged');
    if (!byAngle[angle]) byAngle[angle] = { sent: 0, replied: 0, gaps: [] };
    var b = byAngle[angle];
    b.sent++;
    if (t[5] === true) {
      b.replied++;
      var g = Number(t[6]);
      if (g > 0) b.gaps.push(g);
    }
  });

  var rows = Object.keys(byAngle).map(function (angle) {
    var b = byAngle[angle];
    var rate = b.sent >= MIN_SAMPLE_FOR_RATE ? b.replied / b.sent : null;
    return {
      angle: angle, sent: b.sent, replied: b.replied, rate: rate,
      median: b.gaps.length ? median_(b.gaps) : ''
    };
  }).sort(function (x, y) { return (y.rate || -1) - (x.rate || -1); });

  r = table_(sh, r, ['opening angle', 'sent', 'replied', 'reply rate', 'median hrs to reply'],
    rows.map(function (x) {
      return [x.angle, x.sent, x.replied, x.rate === null ? '—' : pct_(x.rate), x.median];
    }));

  if (!rows.length) {
    sh.getRange(r++, 1).setValue(
      'No messages logged yet. Log every outbound DM in Touches WITH the angle used — ' +
      'that field is what makes this section work.').setFontColor('#999').setWrap(true);
  }
  return r + 1;
}


function funnelSection_(sh, r, tickets, touches) {
  r = h2_(sh, r, '4. WHERE CONVERSATIONS DIE');

  var count = function (fn) { return tickets.filter(fn).length; };
  var reached = function (stages) {
    return count(function (row) {
      return stages.indexOf(String(row[T.stage - 1])) !== -1;
    });
  };

  var opened  = touches.length;
  var replied = touches.filter(function (t) { return t[5] === true; }).length;
  var prequal = reached(['4-Prequalifying','4s-Stalled','5-Call Agreed',
                         '6-Call Booked','7-Call Done','8-Client']);
  var agreed  = reached(['5-Call Agreed','6-Call Booked','7-Call Done','8-Client']);
  var linked  = count(function (row) { return row[T.zoom_link_sent - 1] === true; });
  var held    = count(function (row) { return String(row[T.call_attended - 1]) === 'attended'; });
  var noshow  = count(function (row) { return String(row[T.call_attended - 1]) === 'no_show'; });
  var signed  = count(function (row) { return String(row[T.outcome - 1]) === 'signed'; });

  var rows = [
    ['Messages sent', opened, ''],
    ['…got a reply', replied, rate_(replied, opened)],
    ['…reached prequalifying', prequal, rate_(prequal, replied)],
    ['…agreed to a call', agreed, rate_(agreed, prequal)],
    ['…Zoom link actually sent', linked, rate_(linked, agreed)],
    ['…call held', held, rate_(held, linked)],
    ['…no-showed', noshow, rate_(noshow, linked)],
    ['…signed', signed, rate_(signed, held)]
  ];

  r = table_(sh, r, ['stage', 'count', 'conversion from previous'], rows);

  if (agreed > linked) {
    sh.getRange(r++, 1, 1, 6).merge().setValue(
      '⚠ ' + (agreed - linked) + ' lead(s) agreed to a call but never got a Zoom link. ' +
      'That is a booking lost to admin, not to objection — the cheapest fix available.')
      .setWrap(true).setBackground('#fce8b2');
  }
  return r + 1;
}


function objectionSection_(sh, r, tickets) {
  r = h2_(sh, r, '5. WHAT STOPS THEM');

  var byBlocker = {};
  tickets.forEach(function (row) {
    var b = String(row[T.objection_blocker - 1] || '').trim();
    if (!b) return;
    byBlocker[b] = (byBlocker[b] || 0) + 1;
  });

  var rows = Object.keys(byBlocker)
    .map(function (b) { return [b, byBlocker[b]]; })
    .sort(function (x, y) { return y[1] - x[1]; });

  if (!rows.length) {
    sh.getRange(r++, 1).setValue(
      'No blockers recorded yet. Fill objection_blocker on Tickets after every ' +
      'conversation that stalls — this becomes her content plan.')
      .setFontColor('#999').setWrap(true);
    return r + 1;
  }
  return table_(sh, r, ['blocker', 'leads'], rows) + 1;
}


/** Questions tied to her actual numbers. Numbers alone don't change behaviour. */
function reflectionSection_(sh, r, content, a, touches, tickets, enough) {
  r = h2_(sh, r, '6. WORTH THINKING ABOUT');

  var prompts = [];

  // Engagement-heavy but reply-poor topics vs the reverse
  var byTopic = {};
  Object.keys(a.first).forEach(function (h) {
    var topic = a.topicById[a.first[h].cid];
    if (!topic) return;
    if (!byTopic[topic]) byTopic[topic] = { leads: 0, dmed: 0, replied: 0, called: 0 };
    byTopic[topic].leads++;
    if (a.dmed[h]) byTopic[topic].dmed++;
    if (a.replied[h]) byTopic[topic].replied++;
    if (a.called[h]) byTopic[topic].called++;
  });

  var ranked = Object.keys(byTopic).filter(function (t) {
    return byTopic[t].dmed >= MIN_SAMPLE_FOR_RATE;
  }).sort(function (x, y) {
    return (byTopic[y].replied / byTopic[y].dmed) - (byTopic[x].replied / byTopic[x].dmed);
  });

  if (ranked.length >= 2) {
    var best = ranked[0], worst = ranked[ranked.length - 1];
    prompts.push('Your "' + best + '" content produces leads who reply ' +
      pct_(byTopic[best].replied / byTopic[best].dmed) + ' of the time. Your "' +
      worst + '" content produces ' + pct_(byTopic[worst].replied / byTopic[worst].dmed) +
      '. What would posting more of the first look like?');
  }

  var byAngle = {};
  touches.forEach(function (t) {
    var ang = String(t[3] || 'untagged');
    if (!byAngle[ang]) byAngle[ang] = { sent: 0, replied: 0 };
    byAngle[ang].sent++;
    if (t[5] === true) byAngle[ang].replied++;
  });
  var angles = Object.keys(byAngle).filter(function (x) {
    return byAngle[x].sent >= MIN_SAMPLE_FOR_RATE;
  }).sort(function (x, y) {
    return (byAngle[y].replied / byAngle[y].sent) - (byAngle[x].replied / byAngle[x].sent);
  });
  if (angles.length >= 2) {
    var bA = angles[0], wA = angles[angles.length - 1];
    prompts.push('Openers using "' + bA + '" get replies ' +
      pct_(byAngle[bA].replied / byAngle[bA].sent) + ' of the time. "' + wA +
      '" gets ' + pct_(byAngle[wA].replied / byAngle[wA].sent) +
      '. Is the better one sustainable at 20 messages a day?');
  }

  var stalled = tickets.filter(function (row) {
    return String(row[T.lead_state - 1]) === 'Stalled-Engaged';
  }).length;
  if (stalled >= 3) {
    prompts.push(stalled + ' people replied once, went quiet, and are STILL watching ' +
      'your stories. They did not lose interest — something in the conversation ' +
      'stalled it. What were you asking at that point?');
  }

  var agreedNoLink = tickets.filter(function (row) {
    return row[T.call_agreed_at - 1] && row[T.zoom_link_sent - 1] !== true;
  }).length;
  if (agreedNoLink > 0) {
    prompts.push(agreedNoLink + ' lead(s) said yes to a call and are still waiting ' +
      'on a Zoom link. What would it take to send it inside the same conversation?');
  }

  var blockers = {};
  tickets.forEach(function (row) {
    var b = String(row[T.objection_blocker - 1] || '').trim();
    if (b) blockers[b] = (blockers[b] || 0) + 1;
  });
  var topBlocker = Object.keys(blockers).sort(function (x, y) {
    return blockers[y] - blockers[x];
  })[0];
  if (topBlocker && blockers[topBlocker] >= 3) {
    prompts.push('"' + topBlocker + '" is the most common thing stopping people (' +
      blockers[topBlocker] + ' leads). Does your content answer that objection ' +
      'before the call, or only during it?');
  }

  if (!prompts.length) {
    prompts.push('Not enough data for meaningful prompts yet. Keep logging every ' +
      'message with its angle, and tag every post — this section fills itself in ' +
      'about a month.');
  }

  prompts.forEach(function (p) {
    sh.getRange(r, 1, 1, 6).merge().setValue('• ' + p)
      .setWrap(true).setVerticalAlignment('top');
    sh.setRowHeight(r, 34);
    r++;
  });

  if (!enough) {
    r++;
    sh.getRange(r, 1, 1, 6).merge().setValue(
      'Reminder: sample sizes are still small. Use these as questions to explore, ' +
      'not conclusions to act on.').setFontColor('#999').setWrap(true);
    r++;
  }
  return r + 1;
}


// ---------------- Weekly summary ----------------

function buildWeeklySummary() {
  var ss = SpreadsheetApp.getActive();
  var cfg = settings_();
  var now = new Date();
  var weekAgo = new Date(now.getTime() - 7 * 864e5);

  var tickets = readSheet_(ss.getSheetByName(SH_TICKETS));
  var touches = readSheet_(ss.getSheetByName(SH_TOUCHES));

  var inWeek = function (d) { return d instanceof Date && d >= weekAgo; };

  var newLeads = tickets.filter(function (r) { return inWeek(r[T.first_seen - 1]); }).length;
  var sent     = touches.filter(function (t) { return inWeek(t[0]); }).length;
  var replies  = touches.filter(function (t) { return inWeek(t[0]) && t[5] === true; }).length;
  var agreed   = tickets.filter(function (r) { return inWeek(r[T.call_agreed_at - 1]); }).length;
  var linked   = tickets.filter(function (r) {
    return inWeek(r[T.call_agreed_at - 1]) && r[T.zoom_link_sent - 1] === true;
  }).length;
  var held     = tickets.filter(function (r) {
    return inWeek(r[T.call_datetime - 1]) && String(r[T.call_attended - 1]) === 'attended';
  }).length;
  var stalled  = tickets.filter(function (r) {
    return String(r[T.lead_state - 1]) === 'Stalled-Engaged';
  }).length;

  var L = [];
  L.push('WEEK TO ' + Utilities.formatDate(now, cfg.timezone || 'Europe/Dublin', 'd MMM'));
  L.push('');
  L.push('New leads found:        ' + newLeads);
  L.push('Messages sent:          ' + sent);
  L.push('Replies:                ' + replies + '  (' + rate_(replies, sent) + ')');
  L.push('Agreed to a call:       ' + agreed);
  L.push('Zoom links sent:        ' + linked + (agreed > linked ?
        '   ⚠ ' + (agreed - linked) + ' still waiting' : ''));
  L.push('Calls held:             ' + held);
  L.push('');
  L.push('Warm but unresponsive:  ' + stalled +
         '  (replied once, still watching your content)');
  L.push('');
  L.push('Full detail in the Priority tab.');

  var html = HtmlService.createHtmlOutput(
    '<div style="font:13px/1.55 -apple-system,Segoe UI,sans-serif;padding:4px">' +
    '<textarea style="width:100%;height:330px;font:12px/1.5 ui-monospace,Menlo,monospace;' +
    'border:1px solid #ccc;border-radius:6px;padding:10px" onclick="this.select()">' +
    L.join('\n') + '</textarea></div>').setWidth(560).setHeight(420);
  SpreadsheetApp.getUi().showModalDialog(html, 'Weekly summary');
}


// ---------------- Formatting helpers ----------------

function h1_(sh, r, text) {
  sh.getRange(r, 1).setValue(text).setFontSize(18).setFontWeight('bold');
  return r + 1;
}

function h2_(sh, r, text) {
  sh.getRange(r, 1, 1, 6).merge().setValue(text)
    .setFontSize(12).setFontWeight('bold')
    .setBackground('#1f2d3d').setFontColor('#ffffff');
  return r + 1;
}

function table_(sh, r, headers, rows) {
  sh.getRange(r, 1, 1, headers.length).setValues([headers])
    .setFontWeight('bold').setBackground('#eceff3');
  r++;
  if (rows.length) {
    sh.getRange(r, 1, rows.length, headers.length).setValues(rows);
    r += rows.length;
  }
  return r;
}

function pct_(x) {
  return Math.round(x * 100) + '%';
}

function rate_(a, b) {
  if (!b || b < MIN_SAMPLE_FOR_RATE) return '—';
  return pct_(a / b);
}

function median_(arr) {
  var s = arr.slice().sort(function (a, b) { return a - b; });
  var m = Math.floor(s.length / 2);
  return round2_(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2);
}