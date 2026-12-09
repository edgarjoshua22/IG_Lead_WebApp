// 102_Dashboard.gs — client-facing overview tab
// Entry points: buildDashboard() (idempotent, safe to re-run any time),
// applyDashboardTabLayout() (hides technical/empty tabs, reorders, colors — run once after verifying buildDashboard()).
// Reads live from Tickets / Priority / Objection Library / Warm Ghosts / Content Intelligence — writes ONLY to the Dashboard sheet.
//
// v4 layout rebuild (2026-08-14): the v3.3 dark page exposed four structural defects that a
// light page had been hiding as ordinary whitespace. All four were edge-alignment bugs, not
// color bugs, and all four are fixed here by putting the whole tab on one explicit column grid:
//
//   A = 16px left margin | B:G = 6-col left panel | H = 16px gutter | I:N = 6-col right panel
//
//   1. Ragged KPI strip — 6 cards x 2 cols = 12 cols laid on a 14-col page left M:N bare.
//      Now 3 cards per panel (B:C, D:E, F:G | I:J, K:L, M:N), so the strip ends exactly on
//      the panel edge like everything else.
//   2. Half-painted cards — the needs-attention banding covered only the 3 columns the QUERY
//      spills into (H:J), leaving K:N as raw page fill inside what should read as one tile.
//      Every card now gets an explicit DASH_SURFACE fill across its FULL column span, with
//      banding applied to the same full span; the QUERY's empty trailing columns stay white.
//   3. Floating charts — both charts were 430x300 hardcoded, overflowing their 368px column
//      span and running ~85px past the bottom of the data they sat beside. Chart pixel size is
//      now derived from the grid (4 cols x 92px, N rows x 21px, minus a 4px inset) and the chart
//      background matches the card fill, so chart and card render as a single block.
//   4. Dead voids — the left column stopped at row 18 while the right ran to row 25, and the
//      page fill stopped at row 130 / column N with default white beyond. Panels are now
//      row-balanced (the two stat callouts sit side by side instead of stacked on the right),
//      and the page fill covers the entire sheet so there is no white edge in any direction.
//
// Also in v4: dropped row banding on the two 2-column mini-tables that sit beside a chart —
// grey stripes inside a white card next to a solid chart read as noise, and the chart already
// carries the comparison. Banding stays on the three real multi-column tables.
//
// ---- earlier passes (metrics/formulas unchanged throughout; all visual) ----
// v3 (2026-08-14): flat white cards on a page background (was tinted-fill cards), colored
// left-edge accent stripe instead of a full colored tint, section headers went from heavy dark
// bars to bold label + thin colored rule. Added full-sheet clearDataValidations() (clear() alone
// never removes validation rules) and an explicit limit on the Warm Ghosts QUERY (was unbounded
// and fit its card only by coincidence — the 16th ghost would have spilled into the header below).
// v3.1: client brand palette (yellow/charcoal/white) for all chrome. Status semantics deliberately
// NOT rebranded — Hot stays orange, Needs Action red, Won green, Stalled amber; urgency has to read
// independent of brand color. Objection breakdown moved from an 8-slice pie to a bar chart because
// a 3-color brand palette can't make 8 distinguishable hues.
// v3.2: section-header emoji restored; DASH_WARNING darkened #fab219 -> #c17817 (the original read
// as an off-brand yellow next to DASH_YELLOW).
// v3.3: header band -> DASH_YELLOW with dark text, DASH_PAGE -> charcoal, per explicit request.
// v2 (2026-08-13): fixed two real v1 bugs — table headers that didn't line up with the columns
// their QUERY() actually spilled into, and raw date serials in the overdue "Due" column.

var DASH_NAME = 'Dashboard';

// ---------- Palette ----------
// Client brand (yellow / charcoal / white) for chrome, status hues kept as-is. Ink/grid tints
// are derived from the charcoal at fixed white-mix ratios so contrast stays predictable.
var DASH_INK_PRIMARY   = '#4e504f'; // charcoal — 8.1:1 vs white, 6.1:1 vs yellow
var DASH_INK_SECONDARY = '#717372'; // charcoal @ 20% white — 4.8:1 vs white
var DASH_INK_MUTED     = '#838584'; // charcoal @ 30% white — 3.7:1 vs white
var DASH_SURFACE       = '#ffffff'; // card fill — cards stay white/opaque on the dark page
var DASH_PAGE          = '#4e504f'; // charcoal — main background
var DASH_GRID          = '#e4e5e5'; // charcoal @ 85% white — card border hairline

// Text that sits directly on DASH_PAGE (section headers, captions, footer) — everything else
// lives inside a card, on banding, or on a chart, all of which paint their own light background
// over the page fill and therefore keep the DASH_INK_* set.
var DASH_ON_DARK_PRIMARY = '#ffffff';  // 8.1:1 vs DASH_PAGE
var DASH_ON_DARK_MUTED   = '#b8b9b7';  // 4.1:1 vs DASH_PAGE

var DASH_YELLOW  = '#fddf59'; // brand accent — fills/stripes/bars/header only, never body text (1.3:1 vs white)
var DASH_ORANGE  = '#eb6834'; // status: hot/priority
var DASH_GOOD    = '#0ca30c'; // status: won
var DASH_WARNING = '#c17817'; // status: stalled — darkened from #fab219, which read as off-brand
var DASH_CRITICAL = '#d03b3b'; // status: overdue

// ---------- Grid constants ----------
// Every card edge, chart size and merge range below is derived from these. Change one number
// here rather than hand-editing pixel values in three places — that drift is what produced the
// ragged edges v4 exists to fix.
var G_MARGIN = 16;  // col A (left margin) and col H (centre gutter)
var G_COL    = 92;  // content column width
var G_PANEL  = 6;   // content columns per panel
var G_ROW    = 21;  // standard content row height

// ---------- Date filter (v5) ----------
// N1 = from, N2 = to, both user-editable, either may be left blank.
//
// It filters on Tickets!L (first_seen) because that is the only date column with real
// coverage — 668 of 841 tickets. last_engagement has 489, and every other date column is
// under 50, so none of them can carry a whole-dashboard filter.
//
// Both blank means NO date criteria are applied at all, rather than a wide-open
// ">= 1900" bound. That distinction matters: 173 tickets have no first_seen, and any
// date comparison silently drops them, so a "wide open" filter would show 668 where an
// unfiltered dashboard shows 841. Blank/blank has to reproduce the unfiltered numbers exactly.
var DF_FROM  = '$N$1';
var DF_TO    = '$N$2';
var DF_BLANK = 'AND(' + DF_FROM + '="",' + DF_TO + '="")';
var DF_CRIT  = 'Tickets!$L$2:$L,">="&IF(' + DF_FROM + '="",DATE(1900,1,1),' + DF_FROM + ')'
             + ',Tickets!$L$2:$L,"<="&IF(' + DF_TO + '="",DATE(2100,1,1),' + DF_TO + ')';

// Wraps a metric so it uses the plain (unfiltered) expression when no dates are set and the
// date-scoped one when they are. Every number on this tab that CAN respect the filter goes
// through here; the ones that can't are listed in the footer.
function dateScoped_(plain, scoped) {
  return '=IF(' + DF_BLANK + ',' + plain + ',' + scoped + ')';
}

function buildDashboard() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(DASH_NAME);
  if (!sh) sh = ss.insertSheet(DASH_NAME);

  // wipe: content + formatting + charts + validation (clear() alone leaves charts and rules).
  sh.getCharts().forEach(function(c) { sh.removeChart(c); });
  sh.clear();
  sh.clearConditionalFormatRules();
  // getDataRange() collapses to A1 right after clear(), so this must be an explicit
  // full-sheet range or it clears validation on one cell instead of the tab.
  sh.getRange(1, 1, sh.getMaxRows(), sh.getMaxColumns()).clearDataValidations();
  if (sh.getMaxColumns() < 20) sh.insertColumnsAfter(sh.getMaxColumns(), 20 - sh.getMaxColumns());
  // The layout writes down to row 75. A sheet that has been trimmed below that throws
  // "Those rows are out of bounds" on the first setRowHeight past the end — grow it first
  // rather than assume the default 1000 rows are still there.
  var NEEDED_ROWS = 80;
  Logger.log('Dashboard rows before build: ' + sh.getMaxRows() + ', cols: ' + sh.getMaxColumns());
  if (sh.getMaxRows() < NEEDED_ROWS) sh.insertRowsAfter(sh.getMaxRows(), NEEDED_ROWS - sh.getMaxRows());

  sh.setHiddenGridlines(true);

  // ---------- Column grid ----------
  sh.setColumnWidth(1, G_MARGIN);            // A  left margin
  sh.setColumnWidths(2, G_PANEL, G_COL);     // B:G left panel
  sh.setColumnWidth(8, G_MARGIN);            // H  centre gutter
  sh.setColumnWidths(9, G_PANEL, G_COL);     // I:N right panel
  // O is deliberately wide: it carries the page fill past the right edge of a normal viewport,
  // so the dashboard ends in charcoal rather than in the sheet's out-of-grid white strip.
  sh.setColumnWidth(15, 420);
  sh.setColumnWidths(16, 5, 90);             // P:T hidden helper columns

  // Page fill covers the WHOLE sheet, not a fixed block — v3.3 stopped at N130 and left
  // default-white beyond it, which showed as a hard seam at the right and bottom edges.
  sh.getRange(1, 1, sh.getMaxRows(), sh.getMaxColumns()).setBackground(DASH_PAGE);

  // ---------- Row grid ----------
  // 36/34 rather than 46/24: the date filter puts an input cell on each of these two rows,
  // and two controls of visibly different heights read as a mistake.
  sh.setRowHeight(1, 36);   // title + filter "from"
  sh.setRowHeight(2, 34);   // subtitle + filter "to"
  sh.setRowHeight(3, 12);   // spacer
  sh.setRowHeight(4, 22);   // KPI label
  sh.setRowHeight(5, 42);   // KPI number
  sh.setRowHeight(6, 22);   // KPI sub
  sh.setRowHeight(7, 14);   // spacer
  sh.setRowHeight(8, 26);   // section header
  sh.setRowHeight(9, 18);   // caption
  sh.setRowHeights(10, 12, G_ROW);  // 10:21 funnel / needs-attention panels
  sh.setRowHeight(22, 14);  // spacer
  sh.setRowHeight(23, 20);  // callout label
  sh.setRowHeight(24, 34);  // callout number
  sh.setRowHeight(25, 20);  // callout tail
  sh.setRowHeight(26, 14);  // spacer
  sh.setRowHeight(27, 26);  // section header
  sh.setRowHeight(28, 18);  // caption
  sh.setRowHeights(29, 14, G_ROW);  // 29:42 objections / warm ghosts panels
  sh.setRowHeight(43, 14);  // spacer
  sh.setRowHeight(44, 26);  // section header
  sh.setRowHeight(45, 20);  // queue column headers
  sh.setRowHeights(46, 28, G_ROW);  // 46:73 queue rows
  sh.setRowHeight(74, 14);  // spacer
  sh.setRowHeight(86, 30);  // footer

  // ================= Title band =================
  // Band spans A:N; A stays empty so the title text starts on the same 16px left margin
  // every card below uses.
  sh.getRange('A1:N2').setBackground(DASH_YELLOW);
  // Title/subtitle stop at L so M:N can carry the date filter — a control belongs in the
  // chrome, not in the KPI strip where it would read as a seventh metric tile.
  sh.getRange('D1:L1').merge()
    .setValue('IG Lead Dashboard — the Coach (@coach_)')
    .setFontColor(DASH_INK_PRIMARY).setFontSize(18).setFontWeight('bold')
    .setVerticalAlignment('middle').setHorizontalAlignment('left');
  var subtitleFormula = '="Live view · "&COUNTA(Tickets!$A$2:$A)&" tickets · "'
    + '&IF(' + DF_BLANK + ',"all dates","first seen "'
    + '&IF(' + DF_FROM + '="","earliest",TEXT(' + DF_FROM + ',"d mmm yy"))&" to "'
    + '&IF(' + DF_TO + '="","today",TEXT(' + DF_TO + ',"d mmm yy")))'
    + '&" · viewed "&TEXT(NOW(),"d mmm yyyy, HH:mm")';
  sh.getRange('D2:L2').merge().setFormula(subtitleFormula)
    .setFontColor(DASH_INK_SECONDARY).setFontSize(10).setFontStyle('italic')
    .setVerticalAlignment('middle');
  dateFilterControl_(sh);

  // ================= KPI hero row (rows 4-6) =================
  // 3 cards per panel, 2 columns each — fills B:G and I:N exactly, no trailing bare columns.
  // Subs ending in "· live" are the tiles the date filter deliberately cannot move: two read
  // from other tabs, one means "overdue as of today". Marking them stops the filter looking broken.
  var kpis = [
    { cols: ['B','C'], label: 'TOTAL LEADS TRACKED',
      formula: dateScoped_('COUNTA(Tickets!$A$2:$A)', 'COUNTIFS(' + DF_CRIT + ')'),
      sub: 'rows in the CRM', accent: DASH_YELLOW },
    { cols: ['D','E'], label: 'ACTIVE PIPELINE', formula: dateScoped_(
        'COUNTA(Tickets!$V$2:$V)-COUNTIF(Tickets!$V$2:$V,"0-New")'
        + '-COUNTIF(Tickets!$V$2:$V,"8-Client")-COUNTIF(Tickets!$V$2:$V,"9-Nurture")',
        'COUNTIFS(Tickets!$V$2:$V,"<>",' + DF_CRIT + ')'
        + '-COUNTIFS(Tickets!$V$2:$V,"0-New",' + DF_CRIT + ')'
        + '-COUNTIFS(Tickets!$V$2:$V,"8-Client",' + DF_CRIT + ')'
        + '-COUNTIFS(Tickets!$V$2:$V,"9-Nurture",' + DF_CRIT + ')'),
      sub: 'opened → call booked', accent: DASH_INK_PRIMARY },
    { cols: ['F','G'], label: 'HOT / PRIORITY', formula: '=COUNTA(Priority!C2:C)',
      sub: "today's priority queue · live", accent: DASH_ORANGE },
    { cols: ['I','J'], label: 'NEEDS ACTION', formula:
      '=COUNTIFS(Tickets!AB2:AB,"<"&(TODAY()+1),Tickets!AB2:AB,"<>",Tickets!V2:V,"<>8-Client")',
      sub: 'due today or overdue · live', accent: DASH_CRITICAL },
    { cols: ['K','L'], label: 'CLIENTS WON', formula: dateScoped_(
        'COUNTIF(Tickets!$V$2:$V,"8-Client")',
        'COUNTIFS(Tickets!$V$2:$V,"8-Client",' + DF_CRIT + ')'),
      sub: 'signed clients', accent: DASH_GOOD },
    { cols: ['M','N'], label: 'WARM GHOSTS', formula: "=COUNTA('Warm Ghosts'!A4:A)",
      sub: 'interest, gone quiet · live', accent: DASH_YELLOW }
  ];
  kpis.forEach(function(k) {
    var c0 = k.cols[0], c1 = k.cols[1];
    card_(sh, c0 + '4:' + c1 + '6', k.accent);
    sh.getRange(c0 + '4:' + c1 + '4').merge().setValue(k.label)
      .setFontColor(DASH_INK_MUTED).setFontSize(8).setFontWeight('bold')
      .setVerticalAlignment('bottom').setHorizontalAlignment('left');
    sh.getRange(c0 + '5:' + c1 + '5').merge().setFormula(k.formula)
      .setFontColor(DASH_INK_PRIMARY).setFontSize(28).setFontWeight('bold')
      .setVerticalAlignment('middle').setHorizontalAlignment('left');
    sh.getRange(c0 + '6:' + c1 + '6').merge().setValue(k.sub)
      .setFontColor(DASH_INK_SECONDARY).setFontSize(9)
      .setVerticalAlignment('top').setHorizontalAlignment('left');
  });

  // ================= Pipeline funnel | Needs attention (rows 8-21) =================
  sectionHeader_(sh, 'B8:G8', '📊 PIPELINE FUNNEL', DASH_YELLOW);
  sectionHeader_(sh, 'I8:N8', '⚠️ NEEDS ATTENTION TODAY', DASH_CRITICAL);
  caption_(sh, 'B9:G9', null, dateScoped_(
    '"From first contact to signed client — "&COUNTA(Tickets!$A$2:$A)&" total tickets"',
    '"From first contact to signed client — "&COUNTIFS(' + DF_CRIT + ')&" tickets in the selected range"'));
  caption_(sh, 'I9:N9', 'Due today or overdue — leads only, clients excluded · not date-filtered', null);

  // --- left panel: one card, mini-table in B:C, chart filling D:G ---
  card_(sh, 'B10:G21', DASH_YELLOW);
  var stages = ['0-New','2-Opened','3-Replied','4-Prequalifying','5-Call Agreed','6-Call Booked','7-Call Done','8-Client'];
  sh.getRange('B10:C17').setFontSize(9);
  for (var i = 0; i < stages.length; i++) {
    var r = 10 + i;
    sh.getRange('B' + r).setValue(stages[i]).setFontColor(DASH_INK_SECONDARY);
    sh.getRange('C' + r).setFormula(dateScoped_(
        'COUNTIF(Tickets!$V$2:$V,"' + stages[i] + '")',
        'COUNTIFS(Tickets!$V$2:$V,"' + stages[i] + '",' + DF_CRIT + ')'))
      .setFontColor(DASH_INK_PRIMARY).setFontWeight('bold').setHorizontalAlignment('right');
  }
  // No banding here: grey stripes inside a white card, directly beside a solid chart, read as
  // noise — and the chart already carries the comparison this table is only labelling.
  // Reconciliation has to be scoped too, or it reports a false mismatch the moment a filter is
  // set: C10:C17 would be date-scoped while the stalled/nurture/total terms were not.
  var reconPlain = 'COUNTA(Tickets!$V$2:$V)';
  var reconScoped = 'COUNTIFS(Tickets!$V$2:$V,"<>",' + DF_CRIT + ')';
  sh.getRange('B18:C19').merge().setFormula(dateScoped_(
    'IF(SUM(C10:C17)+COUNTIF(Tickets!$V$2:$V,"4s-Stalled")+COUNTIF(Tickets!$V$2:$V,"9-Nurture")=' + reconPlain + ','
    + '"✓ all "&' + reconPlain + '&" tickets accounted for","⚠ mismatch — check stage literals")',
    'IF(SUM(C10:C17)+COUNTIFS(Tickets!$V$2:$V,"4s-Stalled",' + DF_CRIT + ')'
    + '+COUNTIFS(Tickets!$V$2:$V,"9-Nurture",' + DF_CRIT + ')=' + reconScoped + ','
    + '"✓ all "&' + reconScoped + '&" tickets in range accounted for","⚠ mismatch — check stage literals")')
  ).setFontSize(8).setFontStyle('italic').setFontColor(DASH_INK_MUTED)
   .setWrap(true).setVerticalAlignment('top');
  sh.insertChart(panelChart_(sh, 'B10:C17', 10, 4, 12));

  // --- right panel: one card spanning I:N, banding across the FULL span ---
  // Headers line up 1:1 with the QUERY's spilled columns (I=handle, J=stage, K=due).
  card_(sh, 'I10:N21', DASH_CRITICAL);
  tableHeader_(sh, ['I10','J10','K10'], ['Handle','Stage','Due'], 'I10:N10');
  sh.getRange('I11:N18').setFontSize(9).setFontColor(DASH_INK_PRIMARY)
    .applyRowBanding(SpreadsheetApp.BandingTheme.LIGHT_GREY, false, false);
  sh.getRange('K11:K18').setNumberFormat('mmm d');
  sh.getRange('I11').setFormula(
    '=IFERROR(QUERY(Tickets!A2:AB,"select A,V,AB where AB <= date \'"&TEXT(TODAY(),"yyyy-MM-dd")&"\' and AB is not null and V <> \'8-Client\' order by AB asc limit 8",0),"— none, nice work —")'
  );

  // ================= Stat callouts (row 23-25) =================
  // Side by side, not stacked on the right — stacking is what left rows 22-26 of the left
  // panel as a dead charcoal void in v3.3.
  statCallout_(sh, 'B23:G25', '🕓 STALLED — RE-ENGAGE',
    dateScoped_('COUNTIF(Tickets!$V$2:$V,"4s-Stalled")',
                'COUNTIFS(Tickets!$V$2:$V,"4s-Stalled",' + DF_CRIT + ')'), DASH_WARNING,
    'Went quiet mid-conversation. Not a lost cause — worth a soft re-open message.');
  statCallout_(sh, 'I23:N25', '🌱 LONG-TERM NURTURE',
    dateScoped_('COUNTIF(Tickets!$V$2:$V,"9-Nurture")',
                'COUNTIFS(Tickets!$V$2:$V,"9-Nurture",' + DF_CRIT + ')'), DASH_INK_PRIMARY,
    'Routed to slow-drip content only, not active outreach.');

  // ================= Objection landscape | Warm Ghosts (rows 27-42) =================
  sectionHeader_(sh, 'B27:G27', '💬 OBJECTION LANDSCAPE', DASH_YELLOW);
  sectionHeader_(sh, 'I27:N27', '👻 WARM GHOSTS — RE-ENGAGE LIST', DASH_YELLOW);
  caption_(sh, 'B28:G28', null, dateScoped_(
    '"Sample: "&SUM(C29:C36)&" of "&COUNTA(Tickets!$A$2:$A)&" leads have a tagged objection — thin sample, don\'t over-index"',
    '"Sample: "&SUM(C29:C36)&" of "&COUNTIFS(' + DF_CRIT + ')&" leads in range have a tagged objection — thin sample, don\'t over-index"'));
  caption_(sh, 'I28:N28',
    'Went quiet, no explicit decline (excludes anyone who now follows/replied) · not date-filtered', null);

  card_(sh, 'B29:G42', DASH_YELLOW);
  var objCats = ['price','other','time','tried-before','confidence','location','partner','injury'];
  sh.getRange('B29:C36').setFontSize(9);
  for (var j = 0; j < objCats.length; j++) {
    var rr = 29 + j;
    sh.getRange('B' + rr).setValue(objCats[j]).setFontColor(DASH_INK_SECONDARY);
    sh.getRange('C' + rr).setFormula(dateScoped_(
        'COUNTIF(Tickets!$AC$2:$AC,"' + objCats[j] + '")',
        'COUNTIFS(Tickets!$AC$2:$AC,"' + objCats[j] + '",' + DF_CRIT + ')'))
      .setFontColor(DASH_INK_PRIMARY).setFontWeight('bold').setHorizontalAlignment('right');
  }
  // Bar, not pie: 8 categories need 8 distinguishable hues and a 3-color brand palette can't
  // make that many — a single-hue bar sidesteps it, and matches the funnel chart's style.
  sh.insertChart(panelChart_(sh, 'B29:C36', 29, 4, 14));

  // Warm Ghosts: 12 shown + an overflow line, so ghost #13 reads as "+N more" rather than
  // spilling past the card into the section header below with a #REF!.
  card_(sh, 'I29:N42', DASH_YELLOW);
  tableHeader_(sh, ['I29'], ['Handle (see Warm Ghosts tab for context)'], 'I29:N29');
  sh.getRange('I30:N41').setFontSize(9).setFontColor(DASH_INK_PRIMARY)
    .applyRowBanding(SpreadsheetApp.BandingTheme.LIGHT_GREY, false, false);
  sh.getRange('I30').setFormula(
    "=IFERROR(QUERY('Warm Ghosts'!A4:A,\"select A where A is not null limit 12\",0),\"—\")"
  );
  sh.getRange('I42:N42').merge().setFormula(
    '=IF(COUNTA(\'Warm Ghosts\'!A4:A)>12,"+"&(COUNTA(\'Warm Ghosts\'!A4:A)-12)&" more — see the Warm Ghosts tab","")'
  ).setFontColor(DASH_INK_MUTED).setFontSize(8).setFontStyle('italic').setVerticalAlignment('middle');

  // ================= Today's priority queue (rows 44-73) =================
  // Handle/Heat/Why-now come straight from the QUERY spill (P:T helper). Stage gets trimmed
  // from Priority's "Close to booking (7-Call Done)" down to "7-Call Done" via REGEXEXTRACT —
  // the full label overflowed into the Heat column in v1.
  sectionHeader_(sh, 'B44:N44', "🎯 TODAY'S PRIORITY QUEUE — live from the Priority tab", DASH_ORANGE);
  var firstQueueRow = 46;
  var lastQueueRow = 73;
  card_(sh, 'B45:N' + lastQueueRow, DASH_ORANGE);
  // Column D and H:N are left unwritten on purpose: Handle (C) and Why now (G) are the two
  // free-text columns, and Sheets only overflows text into an EMPTY neighbour. Giving each one
  // a blank column to its right is what stops long handles rendering as "elaine.o.connor.9…".
  tableHeader_(sh, ['B45','C45','E45','F45','G45'], ['#','Handle','Stage','Heat','Why now'], 'B45:N45');

  sh.getRange('P' + firstQueueRow).setFormula(
    '=IFERROR(QUERY(Priority!A2:F,"select A,C,D,E,F where C is not null order by A",0),"")'
  );
  var span = firstQueueRow + ':';
  // Single-cell ARRAYFORMULAs (NOT a range-wide setFormula, which would auto-adjust references
  // per row and collide instead of spilling) — each one spills down its own column.
  var pairs = [['B','P'], ['C','Q'], ['F','S'], ['G','T']];
  pairs.forEach(function(p) {
    sh.getRange(p[0] + firstQueueRow).setFormula(
      '=ARRAYFORMULA(IF(' + p[1] + span + p[1] + lastQueueRow + '="","",' + p[1] + span + p[1] + lastQueueRow + '))'
    );
  });
  sh.getRange('E' + firstQueueRow).setFormula(
    '=ARRAYFORMULA(IF(R' + span + 'R' + lastQueueRow + '="","",IFERROR(REGEXEXTRACT(R' + span + 'R' + lastQueueRow + ',"\\((.*)\\)"),R' + span + 'R' + lastQueueRow + ')))'
  );
  // Banding spans the full card width (B:N), not just the columns the formulas fill, so the
  // overflow columns keep the same stripe as the row they belong to.
  sh.getRange('B' + firstQueueRow + ':N' + lastQueueRow)
    .setFontSize(9).setFontColor(DASH_INK_PRIMARY)
    .applyRowBanding(SpreadsheetApp.BandingTheme.LIGHT_GREY, false, false);
  sh.getRange('B' + firstQueueRow + ':B' + lastQueueRow).setHorizontalAlignment('left');
  sh.hideColumns(16, 5); // P:T helper columns

  // ================= Clients waiting on you (rows 75-84) =================
  // Client-service debt. "Needs attention today" is a LEADS panel - 8-Client rows are
  // filtered out of it - so without this there is nowhere a client who is waiting on a
  // reply actually shows up. Driven off the next_action TEXT, not a due date: client rows
  // deliberately carry no next_action_due (cleared by liveSweepBatch134), because a client
  // is not a dated chase. Column D overflows across E:N, same trick as the priority queue.
  sh.setRowHeight(75, 26);
  sh.setRowHeight(76, 18);
  sh.setRowHeight(85, 14);
  sectionHeader_(sh, 'B75:N75', '🤝 CLIENTS WAITING ON YOU', DASH_CRITICAL);
  caption_(sh, 'B76:N76',
    'Signed clients with something outstanding · answer these before any lead work · not date-filtered', null);
  card_(sh, 'B77:N84', DASH_CRITICAL);
  tableHeader_(sh, ['B77', 'C77', 'D77'], ['Handle', 'Name', 'What is outstanding'], 'B77:N77');
  sh.getRange('B78').setFormula(
    '=IFERROR(QUERY(Tickets!A2:AB,"select A,C,AA where V = \'8-Client\' and AA is not null and AA <> \'\' limit 6",0),"— nothing outstanding, nice work —")'
  );
  sh.getRange('B78:N84').setFontSize(9).setFontColor(DASH_INK_PRIMARY)
    .applyRowBanding(SpreadsheetApp.BandingTheme.LIGHT_GREY, false, false);
  sh.getRange('B78:D84').setHorizontalAlignment('left');

  // ================= Footer =================
  sh.getRange('B86:N86').merge().setValue(
    'Date filter (top right) scopes the cohort KPIs, the funnel, the objection breakdown and the two ' +
    'stat callouts, by first_seen. It does not move anything marked "live": Hot/Priority and Warm Ghosts ' +
    'come from their own tabs, Needs Action means overdue as of today, and the three work lists are ' +
    'current-state views. a chunk of tickets have no first_seen and drop out whenever a date is set — ' +
    'clear both cells to see every ticket again. ' +
    'Hidden tabs (Config, Engagement, Exclude, Content, Touches, Reply Drivers) — restore via View ▸ Hidden sheets. ' +
    'Content Intelligence is a historical baseline, not live; the objection sample above is thin.'
  ).setFontColor(DASH_ON_DARK_MUTED).setFontSize(8).setFontStyle('italic')
   .setWrap(true).setVerticalAlignment('middle');

  sh.setFrozenRows(2);
  ss.setActiveSheet(sh);
  sh.getRange('A1').activate();
}

// ---------- helpers ----------

// One card = one complete filled rectangle across its FULL column span, hairline border all
// round, accent stripe on the left edge. Anything that reads as a tile goes through here so a
// card can never again be painted across only part of its own width.
function card_(sh, a1range, accent) {
  var rng = sh.getRange(a1range);
  rng.setBackground(DASH_SURFACE)
    .setBorder(true, true, true, true, false, false, DASH_GRID, SpreadsheetApp.BorderStyle.SOLID);
  rng.setBorder(null, true, null, null, null, null, accent || DASH_GRID, SpreadsheetApp.BorderStyle.SOLID_THICK);
  return rng;
}

// The two date inputs, top right, on the yellow title band. White cells with a border so they
// read as editable against the flat band; everything else up there is static text. Real date
// validation gives the user Sheets' own date picker and rejects free text, which would silently
// break every COUNTIFS downstream. Blank is explicitly allowed — that is the "no filter" state.
function dateFilterControl_(sh) {
  sh.getRange('M1').setValue('FROM')
    .setFontColor(DASH_INK_PRIMARY).setFontSize(8).setFontWeight('bold')
    .setVerticalAlignment('middle').setHorizontalAlignment('right');
  sh.getRange('M2').setValue('TO')
    .setFontColor(DASH_INK_PRIMARY).setFontSize(8).setFontWeight('bold')
    .setVerticalAlignment('middle').setHorizontalAlignment('right');

  var inputs = sh.getRange('N1:N2');
  inputs.setBackground(DASH_SURFACE)
    .setBorder(true, true, true, true, true, false, DASH_INK_PRIMARY, SpreadsheetApp.BorderStyle.SOLID)
    .setFontColor(DASH_INK_PRIMARY).setFontSize(9)
    .setNumberFormat('d mmm yyyy')
    .setHorizontalAlignment('center').setVerticalAlignment('middle')
    .setDataValidation(SpreadsheetApp.newDataValidation()
      .requireDate()
      .setAllowInvalid(false)
      .setHelpText('Pick a date, or clear both cells to show every ticket. Filters on first_seen.')
      .build());
  // Left blank on build: the dashboard should open showing everything, and a rebuild should
  // never silently re-scope the numbers to some default window.
  inputs.clearContent();
}

// Bold label + thin colored rule underneath, sitting directly on the dark page fill — so it
// takes the on-dark ink, not DASH_INK_PRIMARY (which is tuned for text on white).
function sectionHeader_(sh, a1range, text, accent) {
  var rng = sh.getRange(a1range).merge();
  rng.setValue(text).setFontColor(DASH_ON_DARK_PRIMARY).setFontSize(12).setFontWeight('bold')
    .setVerticalAlignment('bottom').setHorizontalAlignment('left');
  rng.setBorder(false, false, true, false, false, false, accent || DASH_ON_DARK_MUTED, SpreadsheetApp.BorderStyle.SOLID_MEDIUM);
}

// Italic caption under a section header — also bare on the page fill.
function caption_(sh, a1range, text, formula) {
  var rng = sh.getRange(a1range).merge();
  if (formula) { rng.setFormula(formula); } else { rng.setValue(text); }
  rng.setFontColor(DASH_ON_DARK_MUTED).setFontSize(9).setFontStyle('italic')
    .setVerticalAlignment('middle');
}

// Column headers for an in-card table: labels in the given cells, rule across the full card width.
function tableHeader_(sh, cells, labels, ruleRange) {
  for (var i = 0; i < cells.length; i++) {
    sh.getRange(cells[i]).setValue(labels[i])
      .setFontWeight('bold').setFontColor(DASH_INK_MUTED).setFontSize(8)
      .setVerticalAlignment('bottom');
  }
  sh.getRange(ruleRange).setBorder(false, false, true, false, false, false,
    DASH_GRID, SpreadsheetApp.BorderStyle.SOLID);
}

// Chart sized from the grid, not hardcoded. It occupies (G_PANEL - 2) content columns starting
// at anchorCol and "rows" grid rows starting at anchorRow, inset 2px on each side so it can
// never overhang its card onto the dark page. Background matches the card fill, so card and
// chart render as one block rather than a white rectangle floating on another white rectangle.
function panelChart_(sh, dataRange, anchorRow, anchorCol, rows) {
  var cols = G_PANEL - 2;                 // mini-table takes the first 2 columns of the panel
  var w = cols * G_COL - 4;
  var h = rows * G_ROW - 4;
  return sh.newChart()
    .setChartType(Charts.ChartType.BAR)
    .addRange(sh.getRange(dataRange))
    .setPosition(anchorRow, anchorCol, 2, 2)
    .setOption('title', '')
    .setOption('legend', { position: 'none' })
    .setOption('colors', [DASH_YELLOW])
    .setOption('bar', { groupWidth: '70%' })
    .setOption('hAxis', { textStyle: { color: DASH_INK_MUTED, fontSize: 9 }, gridlines: { color: DASH_GRID } })
    .setOption('vAxis', { textStyle: { color: DASH_INK_SECONDARY, fontSize: 9 }, direction: -1 })
    .setOption('backgroundColor', DASH_SURFACE)
    .setOption('width', w)
    .setOption('height', h)
    .build();
}

// Small stat callout (Stalled / Nurture) — same card treatment as the hero KPIs, with the
// number on the left two columns and the explanatory note filling the rest of the card.
function statCallout_(sh, a1range, label, formula, accent, note) {
  var rng = sh.getRange(a1range);
  var row0 = rng.getRow();
  var col0 = rng.getColumn();
  card_(sh, a1range, accent);
  sh.getRange(row0, col0, 1, 2).merge().setValue(label)
    .setFontColor(DASH_INK_MUTED).setFontSize(8).setFontWeight('bold')
    .setVerticalAlignment('bottom');
  sh.getRange(row0 + 1, col0, 1, 2).merge().setFormula(formula)
    .setFontColor(accent).setFontSize(22).setFontWeight('bold')
    .setVerticalAlignment('middle');
  sh.getRange(row0, col0 + 2, 3, rng.getNumColumns() - 2).merge().setValue(note)
    .setFontColor(DASH_INK_SECONDARY).setFontSize(9).setWrap(true)
    .setVerticalAlignment('middle');
}

// Run AFTER buildDashboard() has been verified (see CLAUDE.md editing procedure).
// Hides technical/empty tabs, keeps Capture visible (it's the active manual-entry tool),
// moves Dashboard to the front, and gives it a tab color. Nothing here is destructive —
// hidden sheets are restored via View ▸ Hidden sheets and getSheetByName() still finds them.
function applyDashboardTabLayout() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var dash = ss.getSheetByName(DASH_NAME);
  if (!dash) throw new Error('Run buildDashboard() first.');

  var toHide = ['Config', 'Engagement', 'Exclude', 'Content', 'Touches', 'Reply Drivers'];
  toHide.forEach(function(name) {
    var s = ss.getSheetByName(name);
    if (s && !s.isSheetHidden()) s.hideSheet();
  });

  ss.setActiveSheet(dash);
  ss.moveActiveSheet(1);
  dash.setTabColor('#fddf59');
}
