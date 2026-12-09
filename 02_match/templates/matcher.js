'use strict';
const { similarity } = require('./similarity.js');

const FULL = 0.9;
const PARTIAL = 0.7;
// Brute force bound: only the first MAX_MEMBERS members of a sequence are considered.
const MAX_MEMBERS = 8;

// Best ordered, one-to-one assignment of template messages to sequence members.
// Order is by ts (non-decreasing in template order; equal ts is allowed either way).
// A pair is only assigned when it scores >= PARTIAL; unassigned template messages score 0.
function classify(seq, t) {
  const members = seq.msgs.slice(0, MAX_MEMBERS);
  const n = t.msgs.length;
  const sc = t.msgs.map(tm => members.map(m => similarity(tm, m.text)));
  const best = { sum: -1, asg: null };
  const bestFull = { sum: -1, asg: null };
  const asg = new Array(n).fill(-1);
  const taken = new Set();

  function rec(i, sum) {
    if (i === n) {
      if (sum > best.sum) { best.sum = sum; best.asg = asg.slice(); }
      if (asg.every((a, k) => a >= 0 && sc[k][a] >= FULL) && sum > bestFull.sum) {
        bestFull.sum = sum; bestFull.asg = asg.slice();
      }
      return;
    }
    for (let m = 0; m < members.length; m++) {
      if (taken.has(m) || sc[i][m] < PARTIAL) continue;
      let ok = true;
      for (let k = 0; k < i; k++) if (asg[k] >= 0 && members[asg[k]].ts > members[m].ts) { ok = false; break; }
      if (!ok) continue;
      asg[i] = m; taken.add(m);
      rec(i + 1, sum + sc[i][m]);
      asg[i] = -1; taken.delete(m);
    }
    rec(i + 1, sum); // leave template message i unassigned
  }
  rec(0, 0);

  const full = bestFull.asg !== null;
  const pick = full ? bestFull : best;
  const perMsg = pick.asg.map((a, i) => (a >= 0 ? sc[i][a] : 0));
  const used = pick.asg.filter(a => a >= 0);
  let match = null;
  if (full) match = 'full';
  else if (used.length > 0) match = 'partial';
  return { match, score: n ? perMsg.reduce((x, y) => x + y, 0) / n : 0, perMsg, used };
}

function byScoreThenId(a, b) {
  return b.score - a.score || (a.template_id < b.template_id ? -1 : a.template_id > b.template_id ? 1 : 0);
}

function toMatch(t, c, extra) {
  return Object.assign({ template_id: t.template_id, kind: t.kind, post_id: t.post_id,
    match: c.match, score: c.score, perMsg: c.perMsg, alternatives: [], reason: c.match }, extra);
}

// Across templates:
// - no full match: the single best partial (ties -> smaller id), reason 'partial'.
// - fulls are grouped into connected components by overlapping `used` member sets.
//   A component of one is a plain full. A component of 2+ is ambiguous: ONE partial Match,
//   template_id = highest score (ties -> smaller id), alternatives = the other ids, sorted.
//   (A and B disjoint but C overlapping both puts all three in one ambiguous group.)
function matchSequence(seq, templates) {
  const res = templates.map(t => ({ t, c: classify(seq, t) })).filter(r => r.c.match);
  const fulls = res.filter(r => r.c.match === 'full').map(r => ({ ...r, score: r.c.score, template_id: r.t.template_id }));
  if (!fulls.length) {
    const parts = res.map(r => ({ ...r, score: r.c.score, template_id: r.t.template_id })).sort(byScoreThenId);
    return parts.length ? [toMatch(parts[0].t, parts[0].c, { reason: 'partial' })] : [];
  }
  const comp = fulls.map((_, i) => i);
  const find = i => (comp[i] === i ? i : (comp[i] = find(comp[i])));
  for (let i = 0; i < fulls.length; i++) {
    for (let j = i + 1; j < fulls.length; j++) {
      if (fulls[i].c.used.some(u => fulls[j].c.used.includes(u))) comp[find(j)] = find(i);
    }
  }
  const groups = new Map();
  fulls.forEach((f, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(f); });
  const out = [];
  for (const g of groups.values()) {
    if (g.length === 1) { out.push(toMatch(g[0].t, g[0].c, { reason: 'full' })); continue; }
    g.sort(byScoreThenId);
    out.push(toMatch(g[0].t, g[0].c, {
      match: 'partial', reason: 'ambiguous',
      alternatives: g.slice(1).map(x => x.template_id).sort(),
    }));
  }
  return out.sort((a, b) => (a.template_id < b.template_id ? -1 : 1));
}

module.exports = { FULL, PARTIAL, classify, matchSequence };
