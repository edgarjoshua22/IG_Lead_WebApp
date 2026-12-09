/**
 * IG LEAD ENGINE — Capture
 * Bulk paste of handles fanned out into individual Engagement rows.
 */

/** Reads the Capture tab, fans handles out into Engagement, creates stub Tickets. */
function fanOutCapture() {
  var ss = SpreadsheetApp.getActive();
  var cap = ss.getSheetByName(SH_CAPTURE);

  var type      = String(cap.getRange('B4').getValue()).trim();
  var contentId = String(cap.getRange('B5').getValue()).trim();
  var dateVal   = cap.getRange('B6').getValue();
  var blob      = cap.getRange('B8:B60').getValues()
                     .map(function (r) { return r[0]; }).join('\n');

  if (!type) { ui_('Pick an engagement type in B4 first.'); return; }
  if (V.types.indexOf(type) === -1) { ui_('Unknown type: ' + type); return; }

  var parsed = parseHandles_(blob);
  var handles = parsed.handles;
  if (!handles.length) {
    ui_('No handles found. Paste them into B8 downward.' +
        (parsed.rejected.length
          ? '\n\nIgnored as not-a-handle:\n' + parsed.rejected.slice(0, 20).join(', ')
          : ''));
    return;
  }

  var when = (dateVal instanceof Date) ? dateVal : new Date();
  // Timestamp mid-morning so a date-only entry doesn't land at midnight and
  // read as "yesterday" in a different timezone.
  var stamp = new Date(when.getFullYear(), when.getMonth(), when.getDate(), 10, 0, 0);
  var dayKey = dayKey_(stamp);

  var eng = ss.getSheetByName(SH_ENGAGEMENT);
  var existing = readSheet_(eng);
  var seenSameDay = {};
  existing.forEach(function (r) {
    if (!r[1]) return;
    seenSameDay[norm_(r[1]) + '|' + type + '|' + dayKey_(r[0])] = true;
  });

  var excluded = excludeSet_(ss);
  var tickets = ss.getSheetByName(SH_TICKETS);
  var ticketHandles = {};
  if (tickets.getLastRow() > 1) {
    tickets.getRange(2, T.handle, tickets.getLastRow() - 1, 1).getValues()
      .forEach(function (r, i) { if (r[0]) ticketHandles[norm_(r[0])] = i + 2; });
  }

  var user = Session.getActiveUser().getEmail() || 'unknown';
  var newEvents = [], newTickets = [];
  var added = 0, dupes = 0, excl = 0, created = 0;

  handles.forEach(function (h) {
    if (excluded[h]) { excl++; return; }
    if (seenSameDay[h + '|' + type + '|' + dayKey]) { dupes++; return; }
    seenSameDay[h + '|' + type + '|' + dayKey] = true;

    newEvents.push([stamp, h, type, contentId, '', user]);
    added++;

    if (!ticketHandles[h]) {
      ticketHandles[h] = true;
      created++;
      var row = new Array(T_LAST).fill('');
      row[T.handle - 1] = h;
      row[T.source - 1] = type;
      row[T.first_seen - 1] = stamp;
      row[T.stage - 1] = '0-New';
      row[T.zoom_link_sent - 1] = false;
      row[T.dnc - 1] = false;
      row[T.she_follows_now - 1] = false;
      newTickets.push(row);
    }
  });

  if (newEvents.length) {
    eng.getRange(eng.getLastRow() + 1, 1, newEvents.length, 6).setValues(newEvents);
  }
  if (newTickets.length) {
    tickets.getRange(tickets.getLastRow() + 1, 1, newTickets.length, T_LAST)
           .setValues(newTickets);
  }

  cap.getRange('B8:B60').clearContent();
  cap.getRange('E4').setValue(new Date()).setNumberFormat('yyyy-mm-dd hh:mm');
  cap.getRange('E5').setValue(added);
  cap.getRange('E6').setValue(dupes);
  cap.getRange('E7').setValue(excl);
  cap.getRange('E8').setValue(created);

  recomputeAll();

  ui_('Captured.\n\n' +
      'Added: ' + added + '\n' +
      'Skipped as same-day duplicates: ' + dupes + '\n' +
      'Skipped as excluded (she follows them / coach / DNC): ' + excl + '\n' +
      'New tickets created: ' + created +
      (parsed.rejected.length
        ? '\n\nIgnored as not-a-handle (' + parsed.rejected.length + '):\n' +
          parsed.rejected.slice(0, 20).join(', ') +
          (parsed.rejected.length > 20 ? ' …' : '') +
          '\nIf a real handle is in that list, add it manually on Tickets.'
        : ''));
}


/**
 * Words that turn up when someone pastes a sentence or a chunk of UI text
 * instead of a handle list. Without this, "not a handle" becomes two leads.
 */
var STOPWORDS = {};
('a an and the to of in on at for with from by is it be was were are am been being no not ' +
 'but or so if my me you your yours we us our they them their this that these those she ' +
 'he her his its i do does did done can will would just like likes liked also very than ' +
 'into over under after before while about too still even only where which what who why ' +
 'how when then now here there has have had get got out off back ' +
 'story stories poll polls comment comments reply replied dm dms new all more most view ' +
 'views see seen viewed follow follows follower followers following message messages sent ' +
 'instagram com www http https reel reels post posts share shares tap swipe up down ' +
 'yes yeah ok okay hi hey thanks thank')
  .split(' ').forEach(function (w) { STOPWORDS[w] = true; });

/**
 * Splits a pasted blob into clean, deduped handles.
 * Returns { handles: [...], rejected: [...] } — rejects are surfaced to the user,
 * never silently dropped, because losing a real lead is worse than admitting junk.
 */
function parseHandles_(blob) {
  if (!blob) return { handles: [], rejected: [] };
  var parts = String(blob).split(/[\s,;]+/);
  var out = [], rejected = [], seen = {};

  parts.forEach(function (p) {
    var raw = String(p).trim();
    if (!raw) return;
    var h = norm_(raw);
    if (!h) return;

    // Instagram handles: letters, digits, dots, underscores, max 30
    if (!/^[a-z0-9._]{1,30}$/.test(h)) { rejected.push(raw); return; }
    if (STOPWORDS[h]) { rejected.push(raw); return; }
    // Short pure-alphabetic tokens are almost always stray words, not handles
    if (h.length < 3 && /^[a-z]+$/.test(h)) { rejected.push(raw); return; }

    if (seen[h]) return;
    seen[h] = true;
    out.push(h);
  });

  return { handles: out, rejected: rejected };
}

/** Normalises a handle: lowercase, no @, no URL wrapper, no query string. */
function norm_(s) {
  if (s === null || s === undefined) return '';
  var h = String(s).trim().toLowerCase();
  // Scheme is optional — people paste "instagram.com/sarah" as often as the full URL
  h = h.replace(/^(https?:\/\/)?(www\.)?instagram\.com\//, '');
  h = h.replace(/[\/?#].*$/, '');
  h = h.replace(/^@+/, '');
  return h.trim();
}

/** Set of excluded handles (Exclude tab + dnc flag on Tickets). */
function excludeSet_(ss) {
  var out = {};
  var ex = ss.getSheetByName(SH_EXCLUDE);
  if (ex.getLastRow() > 1) {
    ex.getRange(2, 1, ex.getLastRow() - 1, 1).getValues().forEach(function (r) {
      var h = norm_(r[0]); if (h) out[h] = true;
    });
  }
  var t = ss.getSheetByName(SH_TICKETS);
  if (t.getLastRow() > 1) {
    var vals = t.getRange(2, 1, t.getLastRow() - 1, T_LAST).getValues();
    vals.forEach(function (r) {
      if (r[T.dnc - 1] === true) out[norm_(r[T.handle - 1])] = true;
    });
  }
  return out;
}

/** Moves anyone ticked as she_follows_now onto the Exclude list. */
function syncFollowsToExclude() {
  var ss = SpreadsheetApp.getActive();
  var t = ss.getSheetByName(SH_TICKETS);
  if (t.getLastRow() < 2) return 0;

  var vals = t.getRange(2, 1, t.getLastRow() - 1, T_LAST).getValues();
  var already = excludeSet_(ss);
  var rows = [], moved = 0;

  vals.forEach(function (r) {
    if (r[T.she_follows_now - 1] !== true) return;
    var h = norm_(r[T.handle - 1]);
    if (!h || already[h]) return;
    rows.push([h, 'she_follows', new Date()]);
    already[h] = true;
    moved++;
  });

  if (rows.length) {
    var ex = ss.getSheetByName(SH_EXCLUDE);
    ex.getRange(ex.getLastRow() + 1, 1, rows.length, 3).setValues(rows);
  }
  return moved;
}

/** Bulk-import a pasted following list straight into Exclude. */
function importFollowingList() {
  var ui = SpreadsheetApp.getUi();
  var res = ui.prompt('Import following list',
    'Paste handles (any separator). They will be added to Exclude as "she_follows".',
    ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;

  var ss = SpreadsheetApp.getActive();
  var handles = parseHandles_(res.getResponseText()).handles;
  var already = excludeSet_(ss);
  var rows = [];
  handles.forEach(function (h) {
    if (already[h]) return;
    already[h] = true;
    rows.push([h, 'she_follows', new Date()]);
  });
  if (rows.length) {
    var ex = ss.getSheetByName(SH_EXCLUDE);
    ex.getRange(ex.getLastRow() + 1, 1, rows.length, 3).setValues(rows);
  }
  ui_('Added ' + rows.length + ' handles to Exclude (' +
      (handles.length - rows.length) + ' already there).');
}

/** Flags likely coaches/influencers for manual review. Does not auto-exclude. */
function flagLikelyCoaches() {
  var ss = SpreadsheetApp.getActive();
  var t = ss.getSheetByName(SH_TICKETS);
  if (t.getLastRow() < 2) { ui_('No tickets yet.'); return; }

  var re = /coach|pt\b|personaltrainer|personal_trainer|fitness|nutrition|nutri|gym|wellness|transform|shred|macros|onlinecoach|online_coach|bodybuild|strength|yoga|pilates|dietit/i;
  var vals = t.getRange(2, 1, t.getLastRow() - 1, T_LAST).getValues();
  var excluded = excludeSet_(ss);
  var hits = [];

  vals.forEach(function (r, i) {
    var h = norm_(r[T.handle - 1]);
    if (!h || excluded[h]) return;
    var hay = [h, r[T.occupation - 1], r[T.notes - 1]].join(' ');
    if (re.test(hay)) hits.push([i + 2, h]);
  });

  if (!hits.length) { ui_('No likely coach/influencer handles found.'); return; }
  hits.forEach(function (x) {
    t.getRange(x[0], T.handle).setBackground('#fce8b2');
  });
  ui_(hits.length + ' handles flagged in yellow on Tickets as possible coaches ' +
      'or influencers.\n\nThese are NOT excluded automatically — false positives are ' +
      'common (a lead describing her own goals). Review them, then add the real ' +
      'ones to Exclude.\n\n' +
      hits.slice(0, 25).map(function (x) { return '• ' + x[1]; }).join('\n') +
      (hits.length > 25 ? '\n…and ' + (hits.length - 25) + ' more' : ''));
}

function ui_(msg) {
  try { SpreadsheetApp.getUi().alert(msg); }
  catch (e) { Logger.log(msg); }
}