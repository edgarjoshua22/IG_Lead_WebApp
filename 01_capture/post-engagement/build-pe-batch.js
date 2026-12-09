// Builds a compact, validation-safe Apps Script batch from a post-engagement results.json.
// usage: node 01_capture/post-engagement/build-pe-batch.js <fnName> <postShortcode> <postLabel> <dublinDate> <out.gs>
const fs = require('fs');
const path = require('path');

const [fnName, shortcode, postLabel, dublinDate, outPath] = process.argv.slice(2);
if (!fnName || !shortcode || !postLabel || !dublinDate || !outPath) {
  console.error('usage: build-pe-batch.js <fnName> <shortcode> <postLabel> <YYYY-MM-DD> <out.gs>');
  process.exit(1);
}

const P = require('../../_shared/lib/paths');
const BASE = P.POST_ENGAGEMENT;
const results = JSON.parse(fs.readFileSync(path.join(BASE, 'results.json'), 'utf8'));
const qualified = results.filter(r => r.status === 'QUALIFIED');

// Guard the two validated columns this batch touches against the schema's allowed values.
const OK_SOURCE = ['story_like','poll_vote','comment','post_like','dm_in','story_reply','follow','referral','manual'];
const OK_STAGE  = ['0-New','2-Opened','3-Replied','4-Prequalifying','4s-Stalled','5-Call Agreed','6-Call Booked','7-Call Done','8-Client','9-Nurture'];

const niceDate = new Date(dublinDate + 'T12:00:00Z')
  .toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

function noteFor(q) {
  const commented = (q.engagement_types || '').includes('comment');
  const bits = [];
  bits.push(commented
    ? `Commented on the ${postLabel} (${niceDate}).`
    : `Liked the ${postLabel} (${niceDate}).`);
  const dm = (q.dm_summary || '').trim();
  if (dm && dm !== 'no DM history') bits.push('Earlier DM history: ' + dm + '.');
  else bits.push('No DM thread yet.');
  if (q.mutual_follow) bits.push('She follows them.');
  return bits.join(' ').slice(0, 300);
}

const tickets = qualified.map(q => {
  const source = (q.engagement_types || '').includes('comment') ? 'comment' : 'post_like';
  if (!OK_SOURCE.includes(source)) throw new Error('invalid source ' + source);
  const stage = q.stage || '0-New';
  if (!OK_STAGE.includes(stage)) throw new Error('invalid stage ' + stage);
  return [q.handle, q.display_name || '', source, stage, noteFor(q), (q.source_posts || []).join(', ')];
});

const plRows = results.map(r => ([
  r.handle, r.display_name, r.posts_engaged, r.engagement_types,
  (r.source_posts || []).join(', '), r.gender, r.mutual_follow ? 'yes' : 'no',
  r.has_dm ? 'yes' : 'no', (r.dm_summary || '').slice(0, 200), r.interest,
  r.status, r.exclusion_reason, r.ticket_created ? 'yes' : 'no'
]));

const engRows = qualified.flatMap(q =>
  (q.source_posts || []).flatMap(p =>
    (q.engagement_types || 'like').split('+').map(t => [q.handle, t === 'comment' ? 'comment' : 'post_like', p])));

const J = v => JSON.stringify(v);

let gs = '';
gs += `function ${fnName}() {\n`;
gs += `  var ss = SpreadsheetApp.getActive();\n`;
gs += `  var tk = ss.getSheetByName('Tickets');\n`;
gs += `  var eng = ss.getSheetByName('Engagement');\n`;
gs += `  if (!tk) { Logger.log('ABORT: no Tickets sheet'); return; }\n`;
gs += `  var T_LAST = 40;\n`;
gs += `  var firstSeen = new Date('${dublinDate}T12:00:00');\n\n`;

gs += `  // --- Post Leads tab: the full record of the scan, ticket or not ---\n`;
gs += `  var plHeaders = ['handle','display_name','posts_engaged','engagement_types','source_posts','gender','mutual_follow','has_dm','dm_summary','interest','status','exclusion_reason','ticket_created'];\n`;
gs += `  var pl = ss.getSheetByName('Post Leads');\n`;
gs += `  if (pl) { pl.clear(); } else { pl = ss.insertSheet('Post Leads'); }\n`;
gs += `  pl.getRange(1, 1, 1, plHeaders.length).setValues([plHeaders]).setFontWeight('bold').setBackground('#1f2d3d').setFontColor('#fff');\n`;
gs += `  pl.setFrozenRows(1);\n`;
gs += `  var PL = [\n`;
plRows.forEach((r, i) => { gs += `    ${J(r)}${i < plRows.length - 1 ? ',' : ''}\n`; });
gs += `  ];\n`;
gs += `  pl.getRange(2, 1, PL.length, plHeaders.length).setValues(PL);\n`;
gs += `  var bgs = PL.map(function (r) {\n`;
gs += `    var bg = r[10] === 'QUALIFIED' ? '#d4edda' : r[10] === 'FLAGGED' ? '#fff3cd' : '#f8d7da';\n`;
gs += `    return plHeaders.map(function () { return bg; });\n`;
gs += `  });\n`;
gs += `  pl.getRange(2, 1, bgs.length, plHeaders.length).setBackgrounds(bgs);\n\n`;

gs += `  // --- New tickets, inserted at the top ---\n`;
gs += `  // [handle, display_name, source, stage, notes, content_engaged]\n`;
gs += `  var NEW = [\n`;
tickets.forEach((t, i) => { gs += `    ${J(t)}${i < tickets.length - 1 ? ',' : ''}\n`; });
gs += `  ];\n`;
gs += `  var rows = NEW.map(function (t) {\n`;
gs += `    var r = new Array(T_LAST).fill('');\n`;
gs += `    r[0]  = t[0];                                  // handle\n`;
gs += `    r[1]  = 'https://instagram.com/' + t[0];        // profile_url\n`;
gs += `    r[2]  = t[1];                                  // name\n`;
gs += `    r[10] = t[2];                                  // source\n`;
gs += `    r[11] = firstSeen;                             // first_seen\n`;
gs += `    r[21] = t[3];                                  // stage\n`;
gs += `    r[31] = false;                                 // zoom_link_sent\n`;
gs += `    r[34] = false;                                 // dnc\n`;
gs += `    r[35] = false;                                 // she_follows_now - exclusion switch, never true here\n`;
gs += `    r[36] = t[4];                                  // notes\n`;
gs += `    r[39] = t[5];                                  // content_engaged\n`;
gs += `    return r;\n`;
gs += `  });\n`;
gs += `  if (rows.length) {\n`;
gs += `    tk.insertRowsBefore(2, rows.length);\n`;
gs += `    tk.getRange(2, 1, rows.length, T_LAST).setValues(rows);\n`;
gs += `  }\n\n`;

gs += `  // --- Engagement log ---\n`;
gs += `  var engWritten = 0;\n`;
gs += `  if (eng) {\n`;
gs += `    var stamp = new Date('${dublinDate}T10:00:00');\n`;
gs += `    var user = Session.getActiveUser().getEmail() || 'post_scan';\n`;
gs += `    var E = [\n`;
engRows.forEach((e, i) => { gs += `      ${J(e)}${i < engRows.length - 1 ? ',' : ''}\n`; });
gs += `    ];\n`;
gs += `    var engOut = E.map(function (e) { return [stamp, e[0], e[1], e[2], '', user]; });\n`;
gs += `    eng.getRange(eng.getLastRow() + 1, 1, engOut.length, 6).setValues(engOut);\n`;
gs += `    engWritten = engOut.length;\n`;
gs += `  }\n\n`;

gs += `  Logger.log('${fnName}: ' + rows.length + ' tickets inserted, ' + engWritten + ' engagement rows, ' + PL.length + ' rows on Post Leads');\n`;
gs += `  recomputeAll();\n`;
gs += `  Logger.log('${fnName}: recomputeAll finished');\n`;
gs += `}\n`;

fs.writeFileSync(outPath, gs);
console.log(`WROTE ${outPath}`);
console.log(`  tickets: ${tickets.length}`);
console.log(`  post leads rows: ${plRows.length}`);
console.log(`  engagement rows: ${engRows.length}`);
console.log(`  bytes: ${gs.length}`);
