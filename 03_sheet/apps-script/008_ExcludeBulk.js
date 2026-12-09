/**
 * IG LEAD ENGINE — Bulk exclude fill
 * For pasting hundreds/thousands of handles: paste them directly into
 * Exclude!A2:A downward (a normal grid paste, no dialog, no size limit),
 * then run this once to fill in reason + added_on for every blank row.
 */
function tagBlankExcludeReasons() {
  var ss = SpreadsheetApp.getActive();
  var ex = ss.getSheetByName(SH_EXCLUDE);
  if (ex.getLastRow() < 2) { ui_('Exclude has no handles yet. Paste them into column A first.'); return; }

  var n = ex.getLastRow() - 1;
  var rows = ex.getRange(2, 1, n, 3).getValues();
  var today = new Date();
  var filled = 0;

  var colB = new Array(n), colC = new Array(n);
  for (var i = 0; i < n; i++) {
    var handle = String(rows[i][0] || '').trim();
    var reason = String(rows[i][1] || '').trim();
    var existingDate = rows[i][2];

    if (!handle) { colB[i] = [rows[i][1]]; colC[i] = [existingDate]; continue; }

    if (!reason) {
      colB[i] = ['she_follows'];
      colC[i] = [existingDate || today];
      filled++;
    } else {
      colB[i] = [reason];
      colC[i] = [existingDate];
    }
  }

  // Two bulk writes instead of ~2000 individual setValue calls, which was
  // hitting Apps Script's per-execution call quota and failing silently
  // as "An unknown error has occurred".
  ex.getRange(2, 2, n, 1).setValues(colB);
  ex.getRange(2, 3, n, 1).setValues(colC);

  ui_('Filled reason + added_on for ' + filled + ' row(s) out of ' + n + ' total.');
}
