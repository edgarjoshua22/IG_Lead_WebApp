'use strict';
// Normalisation and NAME-wildcard similarity for outbound-DM template matching.

function normalize(text) {
  return String(text == null ? '' : text)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/[\uFE00-\uFE0F\u200D]/g, '')
    .replace(/[\p{P}\p{S}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function lev(a, b) {
  const row = prefixDistances(a, b);
  return row[b.length];
}

// Levenshtein distance from `a` to every prefix of `b` (index k = prefix length k).
function prefixDistances(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, k) => k);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array(b.length + 1);
    cur[0] = i;
    for (let k = 1; k <= b.length; k++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(k - 1) ? 0 : 1;
      cur[k] = Math.min(prev[k] + 1, cur[k - 1] + 1, prev[k - 1] + cost);
    }
    prev = cur;
  }
  return prev;
}

const rev = (s) => s.split('').reverse().join('');

function plainSimilarity(a, b) {
  const x = normalize(a);
  const y = normalize(b);
  if (!x || !y) return 0;
  return 1 - lev(x, y) / Math.max(x.length, y.length);
}

function similarity(templateMsg, text) {
  const parts = String(templateMsg).split(/\bNAME\b/);
  if (parts.length > 2) throw new Error('more than one NAME');
  if (parts.length === 1) return plainSimilarity(templateMsg, text);

  const P = normalize(parts[0]);
  const Q = normalize(parts[1]);
  const full = normalize(text);
  if (!full) return 0;
  const t = full.split(' ');
  const n = t.length;

  // char offset where token k starts (k = n -> end of string)
  const starts = [];
  let off = 0;
  for (let k = 0; k < n; k++) { starts.push(off); off += t[k].length + 1; }
  starts.push(full.length);

  const preDist = prefixDistances(P, full);              // index = prefix char length
  const sufDist = prefixDistances(rev(Q), rev(full));    // index = suffix char length
  let best = 0;
  for (let i = 0; i <= n; i++) {
    const preLen = i === 0 ? 0 : starts[i] - 1;
    for (let j = 1; j <= 3 && i + j <= n; j++) {
      const sufLen = full.length - starts[i + j];
      const dist = preDist[preLen] + sufDist[sufLen];
      const denom = Math.max(P.length + Q.length, preLen + sufLen, 1);
      best = Math.max(best, 1 - dist / denom);
    }
  }
  return best;
}

function templateSimilarity(a, b) {
  const n = Math.max(a.msgs.length, b.msgs.length);
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    if (i < a.msgs.length && i < b.msgs.length) sum += plainSimilarity(a.msgs[i], b.msgs[i]);
  }
  return sum / n;
}

module.exports = { normalize, plainSimilarity, similarity, templateSimilarity };
