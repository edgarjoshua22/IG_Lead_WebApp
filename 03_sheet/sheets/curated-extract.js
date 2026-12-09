// Pulls the hand-curated Priority list out of the frozen seed _archive/priority-seed/curated-seed-2026-11-27.js (CURATED_ left 02_Scoring.js in Phase 2 Task 6). The why text is full of quotes, so the
// array literal is evaluated in an empty vm context rather than parsed.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const DEFAULT_SRC = path.join(__dirname, '..', '..', '_archive', 'priority-seed', 'curated-seed-2026-11-27.js');

function extractCurated(src) {
  const start = src.indexOf('var CURATED_ = [');
  if (start < 0) throw new Error('var CURATED_ = [ not found in the Apps Script source');
  const open = src.indexOf('[', start);
  const end = src.indexOf('\n  ];', open);
  if (end < 0) throw new Error('end of the CURATED_ array not found');
  const literal = src.slice(open, end + 4);
  const arr = vm.runInNewContext(`(${literal})`, Object.create(null), { timeout: 1000 });
  if (!Array.isArray(arr)) throw new Error('CURATED_ did not evaluate to an array');
  return arr.map((e) => ({ handle: String(e.handle), cat: String(e.cat), why: String(e.why) }));
}

const readCurated = (file = DEFAULT_SRC) => extractCurated(fs.readFileSync(file, 'utf8'));

module.exports = { extractCurated, readCurated, DEFAULT_SRC };
