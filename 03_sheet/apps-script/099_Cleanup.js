/**
 * One-off: cleans up the content-engagement import and applies hand-read
 * enrichment. Run each function in order from the dropdown:
 *   1. removeNumericJunkFromEngagement
 *   2. removeExcludedTicketRows
 *   3. (then run backfillStubTickets() from 07_backfill.gs manually)
 *   4. applyTicketEnrichmentFromScratch
 */

function removeNumericJunkFromEngagement() {
  var ss = SpreadsheetApp.getActive();
  var eng = ss.getSheetByName(SH_ENGAGEMENT);
  var lastRow = eng.getLastRow();
  var vals = eng.getRange(2, 1, lastRow - 1, 6).getValues();
  var kept = vals.filter(function (r) { return !/^[0-9]+$/.test(String(r[1] || '')); });
  var removed = vals.length - kept.length;
  eng.getRange(2, 1, lastRow - 1, 6).clearContent();
  if (kept.length) eng.getRange(2, 1, kept.length, 6).setValues(kept);
  ui_('Removed ' + removed + ' numeric-placeholder Engagement row(s). ' + kept.length + ' rows remain.');
}

function removeExcludedTicketRows() {
  var ss = SpreadsheetApp.getActive();
  var tk = ss.getSheetByName(SH_TICKETS);
  var handles = ['carlstainthorpe','aliaboland','caoimhe','hayleymarshall','eadaoin',
    'jessicathompson','catherinemoran','carolcanavan','fionn','robbie','oliviamurray',
    'jamie','louisekerrigan','julienoted','kizzy','moirah','fitbyelyse','lead_example11','karendoak'];
  var toRemove = {};
  handles.forEach(function (h) { toRemove[h] = true; });

  var lastRow = tk.getLastRow();
  if (lastRow < 2) { ui_('Tickets has no data.'); return; }
  var all = tk.getRange(2, 1, lastRow - 1, T_LAST).getValues();
  var kept = all.filter(function (r) { return !toRemove[norm_(r[T.handle - 1])]; });
  var removed = all.length - kept.length;

  tk.getRange(2, 1, lastRow - 1, T_LAST).clearContent();
  if (kept.length) tk.getRange(2, 1, kept.length, T_LAST).setValues(kept);
  ui_('Removed ' + removed + ' Ticket row(s) for personal-friend/existing-client/spam handles.');
}

function applyTicketEnrichmentFromScratch() {
  var ss = SpreadsheetApp.getActive();
  var tk = ss.getSheetByName(SH_TICKETS);

  var scratchLastRow = tk.getRange(1, 42, tk.getMaxRows(), 1).getValues()
    .reduce(function (acc, r, i) { return r[0] ? i + 1 : acc; }, 0);
  Logger.log('scratchLastRow=' + scratchLastRow);
  if (scratchLastRow < 2) { ui_('No scratch data found in Tickets!AP1:AY - paste ticket_enrichment.tsv there first (header in row 1).'); return; }

  var data = tk.getRange(2, 42, scratchLastRow - 1, 10).getValues();
  Logger.log('data.length=' + data.length + ' sample0=' + JSON.stringify(data[0]));
  var byHandle = {};
  data.forEach(function (r) {
    var h = norm_(r[0]);
    if (h) byHandle[h] = r;
  });
  Logger.log('byHandle keys count=' + Object.keys(byHandle).length + ' haslead_example8=' + (!!byHandle['lead_example8']));

  var tkLastRow = tk.getLastRow();
  var tkRows = tk.getRange(2, 1, tkLastRow - 1, T_LAST).getValues();
  Logger.log('tkRows.length=' + tkRows.length);
  var updated = 0;
  var sawTarget = false;

  tkRows.forEach(function (row, idx) {
    var h = norm_(row[T.handle - 1]);
    if (h === 'lead_example8') { sawTarget = true; Logger.log('target row idx=' + idx + ' handle=' + h + ' hasMatch=' + (!!byHandle[h])); }
    var e = byHandle[h];
    if (!e) return;
    var changed = false;

    var fg = e[1], bs = e[2], occ = e[3], fam = e[4], loc = e[5], obj = e[6], notes = e[7], stage = e[8], content = e[9];

    if (fg && !row[T.fitness_goal - 1]) { row[T.fitness_goal - 1] = fg; changed = true; }
    if (bs && !row[T.biggest_struggle - 1]) { row[T.biggest_struggle - 1] = bs; changed = true; }
    if (occ && !row[T.occupation - 1]) { row[T.occupation - 1] = occ; changed = true; }
    if (fam && !row[T.family - 1]) { row[T.family - 1] = fam; changed = true; }
    if (loc && !row[T.location - 1]) { row[T.location - 1] = loc; changed = true; }
    if (obj && !row[T.objection_blocker - 1]) { row[T.objection_blocker - 1] = obj; changed = true; }
    if (notes) { row[T.notes - 1] = (row[T.notes - 1] ? row[T.notes - 1] + ' | ' : '') + notes; changed = true; }
    if (stage) { row[T.stage - 1] = stage; changed = true; }
    if (content) { row[T.content_engaged - 1] = content; changed = true; }

    if (changed) updated++;
  });
  Logger.log('sawTarget=' + sawTarget + ' updated=' + updated);

  tk.getRange(2, 1, tkRows.length, T_LAST).setValues(tkRows);
  Logger.log('wrote tkRows back');
  tk.getRange(1, 42, scratchLastRow, 10).clearContent();
  Logger.log('cleared scratch');

  recomputeAll();
  Logger.log('recompute done');
  ui_('Applied enrichment to ' + updated + ' ticket(s). Scratch area cleared. Recompute has run.');
}
function extendTicketsColumns() {
  var ss = SpreadsheetApp.getActive();
  var tk = ss.getSheetByName(SH_TICKETS);
  var maxCol = tk.getMaxColumns();
  if (maxCol < 55) {
    tk.insertColumnsAfter(maxCol, 55 - maxCol);
  }
  ui_('Tickets now has ' + tk.getMaxColumns() + ' columns.');
}


function applyCallBookingFields() {
  var ss = SpreadsheetApp.getActive();
  var tk = ss.getSheetByName(SH_TICKETS);
  var updates = {
    cristinavasile: { call_agreed_at: '2026-04-28', call_datetime: '2026-05-09 10:00', zoom_link_sent: true },
    flaviaelisabrownvaranini: { call_agreed_at: '2026-06-15', call_datetime: '2026-06-27 08:00', zoom_link_sent: true, outcome: 'signed' },
    lead_example12: { call_agreed_at: '2026-05-07', call_datetime: '2026-05-08 10:00', zoom_link_sent: true },
    lead_example10: { call_agreed_at: '2026-06-25', call_datetime: '2026-06-26 17:15', zoom_link_sent: true },
    lead_example14: { call_agreed_at: '2026-05-16', call_datetime: '2026-05-18 11:00', zoom_link_sent: true },
    lead_example13: { call_agreed_at: '2026-05-17', call_datetime: '2026-05-20 14:00', zoom_link_sent: true, outcome: 'signed' }
  };
  var lastRow = tk.getLastRow();
  var rows = tk.getRange(2, 1, lastRow - 1, T_LAST).getValues();
  var updated = 0;
  rows.forEach(function (row) {
    var h = norm_(row[T.handle - 1]);
    var u = updates[h];
    if (!u) return;
    if (u.call_agreed_at) row[T.call_agreed_at - 1] = new Date(u.call_agreed_at);
    if (u.call_datetime) row[T.call_datetime - 1] = new Date(u.call_datetime.replace(' ', 'T') + ':00');
    if (u.zoom_link_sent !== undefined) row[T.zoom_link_sent - 1] = u.zoom_link_sent;
    if (u.outcome) row[T.outcome - 1] = u.outcome;
    updated++;
  });
  tk.getRange(2, 1, rows.length, T_LAST).setValues(rows);
  recomputeAll();
  ui_('Applied call-booking fields to ' + updated + ' ticket(s). Recompute has run.');
}

