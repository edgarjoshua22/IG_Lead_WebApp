/**
 * IG LEAD ENGINE — Menu + convenience actions
 */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('IG Lead Engine')
    .addItem('▶ Run Capture', 'fanOutCapture')
    .addSeparator()
    .addItem('Show daily brief', 'showDailyBrief')
    .addItem('Weekly summary', 'buildWeeklySummary')
    .addSeparator()
    .addItem('Recompute scores', 'recomputeAll')
    .addItem('Build Reply Drivers report', 'buildReplyDriversReport')
    .addSeparator()
    .addSubMenu(SpreadsheetApp.getUi().createMenu('Exclusions')
      .addItem('Import following list', 'importFollowingList')
      .addItem('Flag likely coaches / influencers', 'flagLikelyCoaches')
      .addItem('Sync "she follows now" ticks', 'menuSyncFollows'))
    .addSubMenu(SpreadsheetApp.getUi().createMenu('Logging')
      .addItem('Log a message I sent', 'logTouchDialog')
      .addItem('Mark selected lead as replied', 'markSelectedReplied'))
    .addSeparator()
    .addItem('First-time setup', 'setupSystem')
    .addItem('Run self test (empty system only)', 'runSelfTest')
    .addToUi();
}

function menuSyncFollows() {
  var n = syncFollowsToExclude();
  recomputeAll();
  ui_(n + ' handle(s) moved to Exclude. They will no longer appear in Priority.');
}


/** Logs an outbound message against whichever ticket row is selected. */
function logTouchDialog() {
  var ss = SpreadsheetApp.getActive();
  var sel = ss.getActiveSheet();
  if (sel.getName() !== SH_TICKETS && sel.getName() !== SH_PRIORITY) {
    ui_('Select the lead\'s row on the Tickets or Priority tab first.');
    return;
  }

  var row = sel.getActiveRange().getRow();
  if (row < 2) { ui_('Select a lead row first.'); return; }

  var handle = norm_(sel.getName() === SH_TICKETS
    ? sel.getRange(row, T.handle).getValue()
    : sel.getRange(row, 3).getValue());
  if (!handle) { ui_('No handle in that row.'); return; }

  var ui = SpreadsheetApp.getUi();
  var angleRes = ui.prompt('Log message to @' + handle,
    'Which angle did she use?\n\n' +
    V.angles.map(function (a, i) { return (i + 1) + '. ' + a; }).join('\n') +
    '\n\nEnter a number 1–' + V.angles.length + ':', ui.ButtonSet.OK_CANCEL);
  if (angleRes.getSelectedButton() !== ui.Button.OK) return;

  var idx = parseInt(angleRes.getResponseText(), 10) - 1;
  if (isNaN(idx) || idx < 0 || idx >= V.angles.length) { ui_('Not a valid number.'); return; }
  var angle = V.angles[idx];

  var msgRes = ui.prompt('Message text',
    'Paste what she sent (optional, but it is what makes the angle report useful):',
    ui.ButtonSet.OK_CANCEL);
  if (msgRes.getSelectedButton() !== ui.Button.OK) return;

  var stage = '';
  var tk = ss.getSheetByName(SH_TICKETS);
  var trow = findTicketRow_(tk, handle);
  if (trow) stage = tk.getRange(trow, T.stage).getValue();

  var isReopen = (angle === 'reopen-new-angle') ||
                 (trow && tk.getRange(trow, T.lead_state).getValue() === 'Stalled-Engaged');

  var th = ss.getSheetByName(SH_TOUCHES);
  th.appendRow([new Date(), handle, stage, angle, msgRes.getResponseText(),
                false, '', isReopen]);

  if (trow && (stage === '0-New' || stage === '1-Researched')) {
    tk.getRange(trow, T.stage).setValue('2-Opened');
  }

  recomputeAll();
  ui_('Logged.' + (isReopen ? '\n\nMarked as a re-open — the 7-day cooldown starts now.' : ''));
}


/** Marks the selected lead as having replied: updates Touches and stage. */
function markSelectedReplied() {
  var ss = SpreadsheetApp.getActive();
  var sel = ss.getActiveSheet();
  var row = sel.getActiveRange().getRow();
  if (row < 2) { ui_('Select a lead row first.'); return; }

  var handle = norm_(sel.getName() === SH_TICKETS
    ? sel.getRange(row, T.handle).getValue()
    : sel.getRange(row, 3).getValue());
  if (!handle) { ui_('No handle in that row.'); return; }

  // Close out the most recent unanswered touch
  var th = ss.getSheetByName(SH_TOUCHES);
  var vals = readSheet_(th);
  var target = -1;
  for (var i = vals.length - 1; i >= 0; i--) {
    if (norm_(vals[i][1]) === handle && vals[i][5] !== true) { target = i + 2; break; }
  }
  if (target > 0) {
    th.getRange(target, 6).setValue(true);
    var sentAt = th.getRange(target, 1).getValue();
    if (sentAt instanceof Date) {
      th.getRange(target, 7).setValue(round2_((new Date() - sentAt) / 36e5));
    }
  }

  // Log the inbound so lead_state sees a real reply
  ss.getSheetByName(SH_ENGAGEMENT)
    .appendRow([new Date(), handle, 'dm_in', '', 'replied',
                Session.getActiveUser().getEmail() || '']);

  var tk = ss.getSheetByName(SH_TICKETS);
  var trow = findTicketRow_(tk, handle);
  if (trow) {
    var stage = String(tk.getRange(trow, T.stage).getValue());
    if (['0-New','1-Researched','2-Opened','4s-Stalled','9-Nurture'].indexOf(stage) !== -1) {
      tk.getRange(trow, T.stage).setValue('3-Replied');
    }
  }

  recomputeAll();
  ui_('@' + handle + ' marked as replied. Now on a ' +
      settings_().sla_replied_hours + '-hour clock.');
}


function findTicketRow_(tk, handle) {
  if (tk.getLastRow() < 2) return 0;
  var vals = tk.getRange(2, T.handle, tk.getLastRow() - 1, 1).getValues();
  for (var i = 0; i < vals.length; i++) {
    if (norm_(vals[i][0]) === handle) return i + 2;
  }
  return 0;
}