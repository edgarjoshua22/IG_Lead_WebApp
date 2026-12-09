// Verify ledger vs Tickets CSV using ONLY the most recent ledger entry per handle.
const fs = require('fs');
const path = require('path');

function parseCsv(s){const r=[];let f="",row=[],q=false;for(let i=0;i<s.length;i++){const c=s[i];if(q){if(c==='"'){if(s[i+1]==='"'){f+='"';i++}else q=false}else f+=c}else{if(c==='"')q=true;else if(c===','){row.push(f);f=""}else if(c==='\n'){row.push(f);r.push(row);row=[];f=""}else if(c!=='\r')f+=c}}row.push(f);r.push(row);return r}

const P = require('../../_shared/lib/paths');
const CSV = P.TICKETS_CSV;
const rows = parseCsv(fs.readFileSync(CSV, 'utf8'));
const hdr = rows[0];
const stageIdx = hdr.indexOf('stage');
const tickets = {};
for (const r of rows.slice(1)) {
  const h = (r[0] || '').trim().toLowerCase();
  if (h) tickets[h] = r[stageIdx];
}

const sweeps = process.argv.slice(2);
const lines = fs.readFileSync(P.LEDGER, 'utf8').trim().split('\n');
const latest = {};
for (const l of lines) {
  let e; try { e = JSON.parse(l); } catch (err) { continue; }
  if (!e.handle) continue;
  if (sweeps.length && !sweeps.includes(e.sweep)) continue;
  latest[e.handle] = e; // file order is chronological, last wins
}

let pass = 0; const fails = [];
for (const [h, e] of Object.entries(latest)) {
  const inSheet = Object.prototype.hasOwnProperty.call(tickets, h);
  const act = e.action;
  if (act === 'none' || act === 'exclude') {
    if (inSheet) fails.push(`${h}: ledger says ${act} but a ticket exists (stage=${tickets[h]})`);
    else pass++;
  } else if (act === 'create' || act === 'update' || act === 'verified_correct' || act === 'rename' || act === 'fix_exclude_handle') {
    if (!inSheet) { fails.push(`${h}: ledger says ${act} but no ticket in the sheet`); continue; }
    if (e.stage && tickets[h] !== e.stage) fails.push(`${h}: ledger stage ${e.stage} but sheet has ${tickets[h]}`);
    else pass++;
  } else {
    pass++;
  }
}

// duplicate handle check
const seen = {}; const dups = [];
for (const r of rows.slice(1)) { const h = (r[0] || '').trim().toLowerCase(); if (!h) continue; if (seen[h]) dups.push(h); seen[h] = 1; }

console.log(`handles checked: ${Object.keys(latest).length}  pass: ${pass}  fail: ${fails.length}`);
fails.forEach(f => console.log('  FAIL ' + f));
console.log(`duplicate handles in Tickets: ${dups.length ? dups.join(', ') : 'none'}`);
