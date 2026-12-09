'use strict';
// Template seeding: clusters the coach's past outbound sequences into candidate templates for a human to
// confirm, and builds the `templates` batch from those decisions. Pure code, no model. READS the sheet only
// for the near-duplicate check (--sheet); writes local files and a batch file, never the sheet.
const fs = require('node:fs');
const path = require('node:path');
const paths = require('../../_shared/lib/paths.js');
const { dublinDate } = require('../../03_sheet/sheets/time.js');
const { validateBatch } = require('../../03_sheet/sheets/batch-schema.js');
const { loadSequences } = require('./sequences.js');
const { normalize, plainSimilarity, templateSimilarity } = require('./similarity.js');
const io = require('./sheet-io.js');
const { writeBatch, addDays } = require('./match.js');

const THRESHOLD = 0.8;
// C2: a word in an accepted template must appear in at least this share of the cluster's member sequences
// (template copy), unless the candidate lists it in allow_words. A recipient's first name never reaches it.
const WORD_SHARE = 0.5;
const BARE_NAME = /(?<![A-Za-z0-9_])NAME(?![A-Za-z0-9_])/g;
const MEDOID_SAMPLE = 50;
const MAX_NAME_TOKENS = 3;
const USAGE = [
  'usage:',
  '  seed.js candidates [--days <n>] [--sheet test|live] [--force]',
  '  seed.js build-batch <candidates.json> --by <name> [--sheet test|live]',
].join('\n');

class Usage extends Error {}

const kindFor = (label) => (!label ? 'unknown' : /follow|welcome/i.test(label) ? 'welcome' : 'killshot');
// normalize plus accent folding, so Zoë matches Zoe.
const fold = (s) => normalize(s).normalize('NFD').replace(/\p{M}/gu, '');
const words = (s) => fold(s).split(' ').filter((w) => w.length >= 2);
// Every normalised token, 1-letter ones included (the word-share and leak checks must not skip them).
const tokens = (s) => fold(s).split(' ').filter(Boolean);

// Replace the first run (max 3 tokens) of tokens matching the recipient's display-name words with NAME,
// keeping every other character, including punctuation attached to the run.
function substituteName(text, displayName) {
  const mine = new Set(words(displayName));
  if (!mine.size) return { text, found: false };
  const toks = [...String(text).matchAll(/\S+/g)].map((m) => ({ start: m.index, end: m.index + m[0].length, hit: mine.has(fold(m[0])) }));
  for (let i = 0; i < toks.length; i++) {
    if (!toks[i].hit) continue;
    let j = i;
    while (j + 1 < toks.length && j - i + 1 < MAX_NAME_TOKENS && toks[j + 1].hit) j++;
    const span = text.slice(toks[i].start, toks[j].end);
    const [, lead, , trail] = /^([^\p{L}\p{N}]*)([\s\S]*?)([^\p{L}\p{N}]*)$/u.exec(span);
    return { text: text.slice(0, toks[i].start) + lead + 'NAME' + trail + text.slice(toks[j].end), found: true, replaced: tokens(span) };
  }
  return { text, found: false };
}

function medoidOf(members) {
  const sample = members.slice(0, MEDOID_SAMPLE).map((s) => ({ msgs: s.msgs.map((m) => m.text) }));
  let best = null;
  let bestScore = -1;
  for (const s of members) {
    const a = { msgs: s.msgs.map((m) => m.text) };
    const score = sample.reduce((t, o) => t + templateSimilarity(a, o), 0) / sample.length;
    if (score > bestScore + 1e-12) { best = s; bestScore = score; }
  }
  return best;
}

// For each normalised word in the members' messages, the share (0..1) of member sequences that contain it.
function wordFreq(members) {
  const count = new Map();
  for (const s of members) for (const w of new Set(s.msgs.flatMap((m) => tokens(m.text)))) count.set(w, (count.get(w) || 0) + 1);
  const out = {};
  for (const w of [...count.keys()].sort()) out[w] = count.get(w) / members.length;
  return out;
}

const leadKey = (s) => String(s.handle || '').trim().toLowerCase().replace(/^@/, '');

function clusterCandidates(sequences, { minLeads = 5, live = [] } = {}) {
  const ordered = sequences.slice().sort((a, b) => a.startTs - b.startTs);
  const byLabel = new Map();
  for (const s of ordered) {
    const label = s.label || '';
    if (!byLabel.has(label)) byLabel.set(label, []);
    byLabel.get(label).push(s);
  }
  const out = [];
  const perLabel = new Map();
  for (const [label, seqs] of byLabel) {
    const clusters = [];
    for (const s of seqs) {
      const home = clusters.find((c) => plainSimilarity(c[0].msgs[0].text, s.msgs[0].text) >= THRESHOLD);
      if (home) home.push(s); else clusters.push([s]);
    }
    for (const members of clusters) {
      const leads = new Set(members.map(leadKey));
      if (leads.size < minLeads) continue;
      const k = (perLabel.get(label) || 0) + 1;
      perLabel.set(label, k);
      const id = 'c' + String(out.length + 1).padStart(2, '0');
      const med = medoidOf(members);
      const texts = med.msgs.map((m) => m.text);
      const word_freq = wordFreq(members);
      let sub = substituteName(texts[0], med.display_name);
      // C2: the replaced token is common to the cluster, so it is template copy, not a name: undo and flag it.
      if (sub.found && sub.replaced.some((w) => (word_freq[w] || 0) >= WORD_SHARE)) sub = { text: texts[0], found: false };
      const msgs = [sub.text, ...texts.slice(1)];
      const left = new Set(msgs.flatMap(tokens));
      const leaked = members.some((s) => { const f = tokens(s.display_name)[0]; return f && f !== 'name' && left.has(f); });
      const days = members.map((s) => s.day).sort();
      out.push({
        candidate_id: id,
        template_id: !label ? `unlabelled ${id}` : k === 1 ? label : `${label} (${k})`,
        kind: kindFor(label),
        post_id: '',
        msgs,
        leads: leads.size,
        sequences: members.length,
        first_day: days[0],
        last_day: days[days.length - 1],
        name_unresolved: !sub.found || leaked,
        single: msgs.length === 1,
        long: msgs.length > 3,
        similar_to: [],
        decision: '',
        notes: '',
        word_freq,
      });
    }
  }
  for (const a of out) {
    for (const b of out) if (a !== b && templateSimilarity(a, b) >= THRESHOLD) a.similar_to.push(b.candidate_id);
    for (const t of live) if (templateSimilarity(a, t) >= THRESHOLD) a.similar_to.push(t.template_id);
  }
  return out;
}

// C2: every word of the final msgs (bare NAME aside) must have word_freq >= WORD_SHARE or be in allow_words.
// A candidate with no word_freq (an older file) fails closed: every word offends.
function offendingWords(c, msgs) {
  const freq = c.word_freq && typeof c.word_freq === 'object' ? c.word_freq : {};
  const allow = new Set((Array.isArray(c.allow_words) ? c.allow_words : []).flatMap((w) => tokens(String(w))));
  const odd = new Set();
  for (const m of msgs) {
    for (const w of tokens(String(m == null ? '' : m).replace(BARE_NAME, ' '))) {
      if (!allow.has(w) && !(Number(freq[w]) >= WORD_SHARE)) odd.add(w);
    }
  }
  return [...odd];
}

function buildTemplatesBatch(candidates, { by, existing = [] } = {}) {
  if (!by || !String(by).trim()) throw new Error('--by <name> is required');
  const picked = candidates.filter((c) => c.decision === 'accept');
  if (!picked.length) throw new Error('no candidate has decision "accept"');
  const errors = [];
  const detail = []; // offending words: local diagnostics, stderr only
  const rows = picked.map((c) => {
    const id = c.candidate_id || c.template_id;
    const msgs = Array.isArray(c.msgs) ? c.msgs : [];
    // M3: single / long come from the final (possibly edited) msgs, not the flags stored at candidates time.
    if (msgs.length === 1) errors.push(`${id}: single (1-message) candidates cannot be templates`);
    if (msgs.length > 3) errors.push(`${id}: long (more than 3 messages) candidates cannot be templates`);
    if (c.name_unresolved === true) errors.push(`${id}: name_unresolved is set; put NAME where the first name goes (or take the name out), then set name_unresolved to false`);
    const odd = offendingWords(c, msgs);
    if (odd.length) {
      errors.push(`${id}: ${odd.length} word(s) appear in fewer than half of the cluster's sequences (a first name, or edited copy); fix the text or list them in allow_words`);
      detail.push(`  ${id} offending words: ${odd.join(', ')}`);
    }
    if (c.kind !== 'welcome' && c.kind !== 'killshot') errors.push(`${id}: kind "${c.kind}" is unknown; set welcome or killshot before accepting`);
    const row = { template_id: c.template_id, kind: c.kind, post_id: c.post_id || '', msg_1: msgs[0], msg_2: msgs[1] };
    if (msgs[2] !== undefined) row.msg_3 = msgs[2];
    row.active = true;
    row.created_by = String(by).trim();
    return row;
  });
  const have = new Set(existing.map((t) => String(t.template_id).trim()));
  for (const r of rows) if (have.has(String(r.template_id).trim())) errors.push(`${r.template_id}: template_id already exists in the Templates tab`);
  const batch = { batch_id: 'batch-templates', ops: [{ op: 'templates', rows }] };
  errors.push(...validateBatch(batch));
  if (errors.length) throw new Error('cannot build the templates batch:\n  ' + errors.join('\n  ') + (detail.length ? '\n' + detail.join('\n') : ''));

  const warnings = [];
  const msgsOf = (r) => [r.msg_1, r.msg_2, r.msg_3].filter((m) => m !== undefined);
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      if (templateSimilarity({ msgs: msgsOf(rows[i]) }, { msgs: msgsOf(rows[j]) }) >= THRESHOLD) warnings.push(`warning: "${rows[i].template_id}" and "${rows[j].template_id}" are >= ${THRESHOLD} similar`);
    }
    for (const t of existing) {
      if (templateSimilarity({ msgs: msgsOf(rows[i]) }, t) >= THRESHOLD) warnings.push(`warning: "${rows[i].template_id}" is >= ${THRESHOLD} similar to live template "${t.template_id}"`);
    }
  }
  return { batch, warnings };
}

function renderMd(cands) {
  const lines = ['# Template candidates', '', 'Real outbound text: keep this file local (data/templates/ is git-ignored).', ''];
  for (const c of cands) {
    const flags = [c.single && 'single', c.long && 'long', c.name_unresolved && 'name_unresolved', c.similar_to.length && `similar_to ${c.similar_to.join(', ')}`].filter(Boolean);
    lines.push(`## ${c.candidate_id}`, `template_id: ${c.template_id}`, `kind: ${c.kind}`, `leads: ${c.leads}`, `sequences: ${c.sequences}`,
      `first_day: ${c.first_day}`, `last_day: ${c.last_day}`, `flags: ${flags.length ? flags.join('; ') : 'none'}`, '');
    c.msgs.forEach((m, i) => lines.push(`msg_${i + 1}: ${m.replace(/\r?\n/g, '\n    ')}`));
    lines.push('');
  }
  return lines.join('\n');
}

function parseArgs(argv) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--force') { opt.force = true; continue; }
    if (a.startsWith('--')) {
      if (!['--sheet', '--days', '--by'].includes(a)) throw new Usage(`unknown option ${a}`);
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) throw new Usage(`${a} needs a value`);
      opt[a.slice(2)] = argv[++i];
    } else pos.push(a);
  }
  return { pos, opt };
}

function readJsonIfAny(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

async function candidatesCmd(d, opt) {
  if (opt.by) throw new Usage('candidates takes only --days and --sheet');
  const n = opt.days === undefined ? 30 : opt.days;
  if (!/^\d+$/.test(String(n)) || Number(n) < 1) throw new Usage('--days must be a positive integer');
  const yesterday = addDays(dublinDate(new Date(d.now)), -1);
  const days = new Set();
  for (let i = 0; i < Number(n); i++) days.add(addDays(yesterday, -i));

  const file = path.join(d.dataDir, 'candidates.json');
  const prior = readJsonIfAny(file);
  // M1: never overwrite a candidates file silently. A file holding decisions or notes is refused even with --force.
  if (prior !== null && !opt.force) throw new Error(`${file} already exists; move it aside or pass --force to overwrite it`);
  if (Array.isArray(prior) && prior.some((c) => (c.decision && c.decision !== '') || (c.notes && c.notes !== ''))) {
    throw new Error(`${file} already holds decisions or notes; move it aside before generating again`);
  }
  const live = opt.sheet ? await io.loadTemplates(d.client) : [];
  const cands = clusterCandidates(loadSequences({ root: d.root, days }), { live });
  fs.mkdirSync(d.dataDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(cands, null, 2) + '\n');
  fs.writeFileSync(path.join(d.dataDir, 'candidates.md'), renderMd(cands));
  const count = (k) => cands.filter((c) => c.kind === k).length;
  d.out(`${cands.length} candidates (${count('welcome')} welcome, ${count('killshot')} killshot, ${count('unknown')} unknown, ${cands.filter((c) => c.single).length} single) · ${file.replace(/\\/g, '/')}`);
  return 0;
}

async function buildCmd(d, pos, opt) {
  if (opt.force) throw new Usage('build-batch takes only --by and --sheet');
  if (pos.length !== 1) throw new Usage('build-batch needs one candidates.json path');
  if (!opt.by || !opt.by.trim()) throw new Usage('build-batch needs --by <name>');
  if (opt.days) throw new Usage('build-batch takes only --by and --sheet');
  const json = readJsonIfAny(pos[0]);
  if (json === null) throw new Error(`cannot read ${pos[0]}`);
  const cands = Array.isArray(json) ? json : json.candidates;
  if (!Array.isArray(cands)) throw new Error('candidates file must be an array of candidates');
  const existing = opt.sheet ? await io.loadTemplates(d.client) : [];
  const { batch, warnings } = buildTemplatesBatch(cands, { by: opt.by, existing });
  const file = writeBatch(d, 'templates', batch.ops);
  for (const w of warnings) d.err(w);
  d.out(`${batch.ops[0].rows.length} templates · batch ${file.replace(/\\/g, '/')}`);
  return 0;
}

async function run(argv, deps) {
  const d = {
    out: (s) => process.stdout.write(s + '\n'),
    err: (s) => process.stderr.write(s + '\n'),
    now: Date.now(),
    ...deps,
  };
  try {
    const { pos, opt } = parseArgs(argv);
    if (pos[0] === 'candidates' && pos.length === 1) return await candidatesCmd(d, opt);
    if (pos[0] === 'build-batch') return await buildCmd(d, pos.slice(1), opt);
    throw new Usage('unknown or missing command');
  } catch (e) {
    if (e instanceof Usage) { d.err(`${e.message}\n${USAGE}`); return 2; }
    d.err(e.message || String(e));
    return 1;
  }
}

async function main(argv) {
  const i = argv.indexOf('--sheet');
  let client = null;
  if (i >= 0) {
    try {
      const { resolveSheetId } = require('../../03_sheet/sheets/probe');
      const { createClient } = require('../../03_sheet/sheets/client');
      const auth = require('../../03_sheet/sheets/auth');
      client = createClient({ sheetId: resolveSheetId(argv[i + 1] || 'test'), tokenProvider: (o) => auth.getToken({ keyPath: paths.SA_KEY, ...o }) });
    } catch (e) {
      console.error(e.message);
      return 1;
    }
  }
  return run(argv, { client, root: paths.TRANSCRIPTS, dataDir: paths.TEMPLATES_DATA, batchesDir: paths.ARCHIVE_BATCHES, now: Date.now() });
}

if (require.main === module) main(process.argv.slice(2)).then((c) => { process.exitCode = c; });

module.exports = { clusterCandidates, buildTemplatesBatch, run, main, substituteName };
