/**
 * IG LEAD ENGINE — DM Backfill
 * One-off helper: after pasting historical Engagement rows (from the 3-month
 * DM export), this creates stub Tickets for any handle that doesn't have one
 * yet. Engagement rows only — historical outbound is NOT backfilled into
 * Touches (no angle_used, would corrupt the reply-driver small-sample guard).
 */
function backfillStubTickets() {
  var ss = SpreadsheetApp.getActive();
  var eng = ss.getSheetByName(SH_ENGAGEMENT);
  var tk  = ss.getSheetByName(SH_TICKETS);

  var rows = readSheet_(eng);
  if (!rows.length) { ui_('Engagement is empty — paste the backfill TSV first.'); return; }

  var firstSeen = {};
  rows.forEach(function (r) {
    var ts = r[0], h = norm_(r[1]);
    if (!h || !(ts instanceof Date)) return;
    if (!firstSeen[h] || ts < firstSeen[h]) firstSeen[h] = ts;
  });

  var existing = {};
  if (tk.getLastRow() > 1) {
    tk.getRange(2, T.handle, tk.getLastRow() - 1, 1).getValues()
      .forEach(function (r) { if (r[0]) existing[norm_(r[0])] = true; });
  }

  var excluded = excludeSet_(ss);
  var newRows = [];
  Object.keys(firstSeen).forEach(function (h) {
    if (existing[h] || excluded[h]) return;
    var row = new Array(T_LAST).fill('');
    row[T.handle - 1] = h;
    row[T.source - 1] = 'dm_in';
    row[T.first_seen - 1] = firstSeen[h];
    row[T.stage - 1] = '0-New';
    row[T.zoom_link_sent - 1] = false;
    row[T.dnc - 1] = false;
    row[T.she_follows_now - 1] = false;
    newRows.push(row);
  });

  if (newRows.length) {
    tk.getRange(tk.getLastRow() + 1, 1, newRows.length, T_LAST).setValues(newRows);
  }

  recomputeAll();
  ui_('Backfill stub tickets created: ' + newRows.length + '\n' +
      '(' + (Object.keys(firstSeen).length - newRows.length) +
      ' already had a ticket or are excluded.)\n\n' +
      'Recompute has run — check Priority.');
} 