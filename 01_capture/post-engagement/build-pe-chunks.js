// Builds compact, chunked Apps Script functions for a post-engagement push.
// One function writes the Post Leads tab + Engagement rows; the rest insert
// Tickets in chunks small enough to stay well inside the 6-minute ceiling.
const fs = require('fs');
const path = require('path');

const P = require('../../_shared/lib/paths');
const BASE = P.POST_ENGAGEMENT;
const results = JSON.parse(fs.readFileSync(path.join(BASE, 'results.json'), 'utf8'));
const state = JSON.parse(fs.readFileSync(path.join(BASE, 'state.json'), 'utf8'));

const prefix = process.argv[2] || 'postEngagementPush6';
const chunkSize = Number(process.argv[3] || 200);
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin' }).format(new Date());

function noteFor(q) {
  const bits = [];
  const base = (q.notes || q.dm_summary || '').trim();
  if (base) bits.push(base);
  if (q.mutual_follow) bits.push('she follows them');
  if (q.gender_notes) bits.push(q.gender_notes);
  bits.push('from post-engagement scan ' + (q.source_posts || []).join(', '));
  return bits.join(' | ').slice(0, 300);
}

const qualified = results.filter(r => r.status === 'QUALIFIED');
const out = [];

// ── Post Leads tab + Engagement rows ────────────────────────────────────────
let g = `function ${prefix}_leads() {\n`;
g += `  var ss = SpreadsheetApp.getActive();\n`;
g += `  var eng = ss.getSheetByName('Engagement');\n`;
g += `  var pl = ss.getSheetByName('Post Leads');\n`;
g += `  if (pl) { pl.clear(); } else { pl = ss.insertSheet('Post Leads'); }\n`;
g += `  var H = ['handle','display_name','posts_engaged','engagement_types','source_posts','gender','mutual_follow','has_dm','dm_summary','interest','status','exclusion_reason','ticket_created'];\n`;
g += `  pl.getRange(1,1,1,H.length).setValues([H]).setFontWeight('bold').setBackground('#1f2d3d').setFontColor('#fff');\n`;
g += `  pl.setFrozenRows(1);\n`;
g += `  var D = [\n`;
results.forEach((r, i) => {
  const row = [r.handle, r.display_name, r.posts_engaged, r.engagement_types,
    (r.source_posts || []).join(', '), r.gender, r.mutual_follow ? 'yes' : 'no',
    r.has_dm ? 'yes' : 'no', (r.dm_summary || '').slice(0, 200), r.interest,
    r.status, r.exclusion_reason, r.ticket_created ? 'yes' : 'no'];
  g += `  ${JSON.stringify(row)}${i < results.length - 1 ? ',' : ''}\n`;
});
g += `  ];\n`;
g += `  pl.getRange(2,1,D.length,H.length).setValues(D);\n`;
// one setBackgrounds call instead of a per-row loop
g += `  var bg = D.map(function(r){ return new Array(H.length).fill(r[10]==='QUALIFIED'?'#d4edda':r[10]==='FLAGGED'?'#fff3cd':'#f8d7da'); });\n`;
g += `  pl.getRange(2,1,D.length,H.length).setBackgrounds(bg);\n\n`;
g += `  var stamp = new Date('${today}T10:00:00');\n`;
g += `  var user = Session.getActiveUser().getEmail() || 'post_scan';\n`;
g += `  var E = [\n`;
const engRows = [];
qualified.forEach(q => {
  (q.source_posts || []).forEach(postId => {
    q.engagement_types.split('+').forEach(t => {
      engRows.push([q.handle, t === 'comment' ? 'comment' : 'post_like', postId]);
    });
  });
});
engRows.forEach((e, i) => { g += `  ${JSON.stringify(e)}${i < engRows.length - 1 ? ',' : ''}\n`; });
g += `  ];\n`;
g += `  if (E.length) {\n`;
g += `    var er = E.map(function(x){ return [stamp, x[0], x[1], x[2], '', user]; });\n`;
g += `    eng.getRange(eng.getLastRow()+1, 1, er.length, 6).setValues(er);\n`;
g += `  }\n`;
g += `  Logger.log('${prefix}_leads: ' + D.length + ' Post Leads rows, ' + E.length + ' engagement rows');\n`;
g += `}\n`;
out.push(g);

// ── Ticket chunks ───────────────────────────────────────────────────────────
const letters = 'abcdefghijklmnop';
const chunks = [];
for (let i = 0; i < qualified.length; i += chunkSize) chunks.push(qualified.slice(i, i + chunkSize));

chunks.forEach((chunk, ci) => {
  const name = `${prefix}${letters[ci]}`;
  let c = `function ${name}() {\n`;
  c += `  var tk = SpreadsheetApp.getActive().getSheetByName('Tickets');\n`;
  c += `  var T_LAST = 40, d = new Date('${today}');\n`;
  c += `  var D = [\n`;
  chunk.forEach((q, i) => {
    const source = q.engagement_types.includes('comment') ? 'comment' : 'post_like';
    const rec = [q.handle, q.display_name || '', source, q.stage || '0-New',
      noteFor(q), (q.source_posts || []).join(', ')];
    c += `  ${JSON.stringify(rec)}${i < chunk.length - 1 ? ',' : ''}\n`;
  });
  c += `  ];\n`;
  c += `  var newRows = D.map(function(x) {\n`;
  c += `    var r = new Array(T_LAST).fill('');\n`;
  c += `    r[0] = x[0]; r[1] = 'https://instagram.com/' + x[0]; r[2] = x[1];\n`;
  c += `    r[10] = x[2]; r[11] = d; r[21] = x[3];\n`;
  c += `    r[31] = false; r[34] = false;\n`;
  c += `    r[35] = false; // she_follows_now - NEVER set true, it is an exclusion switch\n`;
  c += `    r[36] = x[4]; r[39] = x[5];\n`;
  c += `    return r;\n`;
  c += `  });\n`;
  c += `  tk.insertRowsBefore(2, newRows.length);\n`;
  c += `  tk.getRange(2, 1, newRows.length, T_LAST).setValues(newRows);\n`;
  c += `  Logger.log('${name}: ' + newRows.length + ' tickets inserted, first=' + D[0][0] + ' last=' + D[D.length-1][0]);\n`;
  c += `}\n`;
  out.push(c);
});

const body = out.join('\n');
const outPath = path.join(BASE, 'chunks.gs');
fs.writeFileSync(outPath, body);
console.log(`wrote ${outPath} (${(body.length / 1024).toFixed(0)} KB)`);
console.log(`functions: ${prefix}_leads, ` + chunks.map((c, i) => `${prefix}${letters[i]} (${c.length})`).join(', '));
console.log(`tickets total: ${qualified.length}, post leads rows: ${results.length}, engagement rows: ${engRows.length}`);
