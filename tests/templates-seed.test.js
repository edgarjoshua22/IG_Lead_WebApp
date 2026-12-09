const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const S = require('../03_sheet/sheets/schema');
const { validateBatch } = require('../03_sheet/sheets/batch-schema');
const { createFakeSheet } = require('./helpers/fake-sheet');
const { writeTranscript } = require('./helpers/transcripts');
const { clusterCandidates, buildTemplatesBatch, run } = require('../02_match/templates/seed');

const NAMES = ['Ann B', 'Cara D', 'Dee E', 'Eve F', 'Fay G', 'Gia H', 'Hana J'];
const FIRST = NAMES.map((n) => n.split(' ')[0]);
const LABEL = 'New follower thank-yous';
const welcome = (first) => [`Hi ${first}, welcome to the Fernwood circle, so glad you joined!`, 'Pop any questions about plums or pears my way'];
const KILL = (first) => [`Your sunrise kettlebell reel made my morning ${first}`, 'Fancy trying the Fernwood tempo plan for two weeks?', 'Say the word and I will send details'];

let n = 0;
function seq(name, texts, label, day = '2026-11-20') {
  const startTs = Date.parse(day + 'T10:00:00Z') + (n++) * 60000;
  return {
    handle: name.toLowerCase().replace(/\W/g, '_') + n, display_name: name, startTs, endTs: startTs, day,
    msgs: texts.map((text, i) => ({ text, ts: startTs + i * 1000, post: label })), blocked: false, label,
  };
}
const group = (count, make, label, day) => NAMES.slice(0, count).map((nm) => seq(nm, make(nm.split(' ')[0]), label, day));

test('six leads with the same welcome give one welcome candidate with NAME and no first name left', () => {
  const c = clusterCandidates(group(6, welcome, LABEL));
  assert.equal(c.length, 1);
  const k = c[0];
  assert.equal(k.candidate_id, 'c01');
  assert.equal(k.kind, 'welcome');
  assert.equal(k.leads, 6);
  assert.equal(k.sequences, 6);
  assert.equal(k.template_id, LABEL);
  assert.equal(k.post_id, '');
  assert.match(k.msgs[0], /^Hi NAME, welcome/);
  for (const f of FIRST) for (const m of k.msgs) assert.ok(!new RegExp('\\b' + f + '\\b', 'i').test(m), `${f} left in ${m}`);
  assert.equal(k.name_unresolved, false);
  assert.equal(k.single, false);
  assert.equal(k.long, false);
  assert.deepEqual(k.similar_to, []);
  assert.equal(k.decision, '');
  assert.equal(k.notes, '');
  assert.equal(k.first_day, '2026-11-20');
});

test('a cluster with only 4 leads gives no candidate; repeat sends by one lead count once', () => {
  assert.equal(clusterCandidates(group(4, welcome, LABEL)).length, 0);
  const g = group(4, welcome, LABEL).concat(seq('Ann B', welcome('Ann'), LABEL));
  g[g.length - 1].handle = g[0].handle;
  assert.equal(clusterCandidates(g).length, 0);
  assert.equal(clusterCandidates(group(4, welcome, LABEL), { minLeads: 4 }).length, 1);
});

test('name_unresolved when the medoid recipient shares no word with the greeting', () => {
  const c = clusterCandidates(group(5, () => ['Hi gorgeous, welcome to the Fernwood circle!', 'Pop any questions my way'], LABEL));
  assert.equal(c.length, 1);
  assert.equal(c[0].name_unresolved, true);
  assert.ok(!c[0].msgs[0].includes('NAME'));
});

test('a surviving first name from elsewhere in the cluster flags name_unresolved', () => {
  const c = clusterCandidates(group(6, (f) => [`Hi ${f}, welcome to the Fernwood circle!`, 'Say hi to Cara from me, she is great'], LABEL));
  assert.equal(c[0].name_unresolved, true);
});

// C2 ruling 3 changed this: when every recipient has the same name, that name is in every sequence, so it reads
// as template copy and the substitution is undone and flagged. The folding itself is tested on substituteName below.
test('a name shared by every recipient (accents and case aside) is treated as copy: not substituted, flagged', () => {
  const names = ['Zoë Ní', 'Zoe Ní', 'zoë ni', 'ZOË NÍ', 'Zoë Ní'];
  const g = names.map((nm) => seq(nm, ['Hey @Zoe Ní!! welcome to the Fernwood circle', 'Pop any questions my way'], LABEL));
  const c = clusterCandidates(g);
  assert.equal(c[0].msgs[0], 'Hey @Zoe Ní!! welcome to the Fernwood circle');
  assert.equal(c[0].name_unresolved, true);
});

test('two clusters at >= 0.8 similarity list each other in similar_to', () => {
  const a = group(5, welcome, LABEL);
  const b = group(5, (f) => [`Hi ${f}, welcome to the Fernwood circle, so glad you joined!!`, 'Pop any questions about plums or pears my way'], 'Other label');
  const c = clusterCandidates(a.concat(b));
  assert.equal(c.length, 2);
  assert.deepEqual(c[0].similar_to, [c[1].candidate_id]);
  assert.deepEqual(c[1].similar_to, [c[0].candidate_id]);
});

test('similar_to includes live templates at >= 0.8', () => {
  const live = [{ template_id: 'Welcome DM', msgs: ['Hi NAME, welcome to the Fernwood circle, so glad you joined!', 'Pop any questions about plums or pears my way'] }, { template_id: 'Other', msgs: ['zzz', 'yyy'] }];
  const c = clusterCandidates(group(5, welcome, LABEL), { live });
  assert.deepEqual(c[0].similar_to, ['Welcome DM']);
});

test('kinds, template ids and suffixes', () => {
  const a = group(5, KILL, 'Oreo protein balls post');
  const b = group(5, (f) => [`Totally different opener about ankle mobility ${f}`, 'Here is the drill I use daily'], 'Oreo protein balls post');
  const u = group(5, (f) => [`Unlabelled chatter about rain ${f}`, 'More about umbrellas and boots'], '');
  const w = group(5, welcome, 'Follow thank you');
  const c = clusterCandidates([...a, ...b, ...u, ...w]);
  assert.deepEqual(c.map((x) => x.candidate_id), ['c01', 'c02', 'c03', 'c04']);
  assert.deepEqual(c.map((x) => x.template_id), ['Oreo protein balls post', 'Oreo protein balls post (2)', 'unlabelled c03', 'Follow thank you']);
  assert.deepEqual(c.map((x) => x.kind), ['killshot', 'killshot', 'unknown', 'welcome']);
  assert.equal(c[0].msgs.length, 3);
});

test('a 1-message cluster is single; a 4-message cluster is long; building an accepted one throws', () => {
  const s = clusterCandidates(group(5, (f) => [`Just one line for ${f} about squats`], 'Squat post'));
  assert.equal(s[0].single, true);
  assert.equal(s[0].decision, '');
  s[0].decision = 'accept';
  assert.throws(() => buildTemplatesBatch(s, { by: 'Edgar' }), /single/);
  const l = clusterCandidates(group(5, (f) => ['one a', 'two b', 'three c', `four ${f} d`], 'Long post'));
  assert.equal(l[0].long, true);
  l[0].decision = 'accept';
  assert.throws(() => buildTemplatesBatch(l, { by: 'Edgar' }), /long/);
});

function accepted() {
  return clusterCandidates(group(5, KILL, 'Oreo protein balls post').concat(group(5, welcome, 'Welcome DM')));
}

test('buildTemplatesBatch: accepted only, valid, created_by, active, edits used, unknown refused', () => {
  const c = accepted();
  assert.equal(c.length, 2);
  c[0].decision = 'accept';
  c[0].template_id = 'Edited name';
  c[0].msgs = ['Edited one NAME', 'Edited two'];
  c[0].allow_words = ['edited', 'one', 'two']; // C2: new words need an explicit override
  c[0].post_id = 'DX1';
  c[1].decision = 'reject';
  const { batch, warnings } = buildTemplatesBatch(c, { by: 'Edgar' });
  assert.deepEqual(validateBatch(batch), []);
  assert.deepEqual(warnings, []);
  assert.equal(batch.ops.length, 1);
  assert.deepEqual(batch.ops[0].rows, [{ template_id: 'Edited name', kind: 'killshot', post_id: 'DX1', msg_1: 'Edited one NAME', msg_2: 'Edited two', active: true, created_by: 'Edgar' }]);
  c[1].decision = 'accept';
  const r = buildTemplatesBatch(c, { by: 'Edgar' }).batch.ops[0].rows[1];
  assert.equal(r.kind, 'welcome');
  assert.equal(r.post_id, '');
  const u = clusterCandidates(group(5, KILL, ''))[0];
  u.decision = 'accept';
  assert.throws(() => buildTemplatesBatch([u], { by: 'Edgar' }), /unknown/);
  assert.throws(() => buildTemplatesBatch([{ ...c[0], decision: 'accept', msgs: ['a {name}', 'b'] }], { by: 'Edgar' }), /name/i);
  assert.throws(() => buildTemplatesBatch(c, { by: '' }), /by/);
  assert.throws(() => buildTemplatesBatch([], { by: 'Edgar' }), /accept/);
});

test('buildTemplatesBatch: near-duplicates are warnings; a live id clash is an error', () => {
  const c = clusterCandidates(group(5, welcome, LABEL).concat(group(5, (f) => [`Hi ${f}, welcome to the Fernwood circle, so glad you joined!!`, 'Pop any questions about plums or pears my way'], 'Other')));
  c.forEach((x) => { x.decision = 'accept'; });
  const { warnings } = buildTemplatesBatch(c, { by: 'Edgar' });
  assert.equal(warnings.length, 1);
  const live = [{ template_id: 'X', msgs: c[0].msgs.slice() }];
  assert.equal(buildTemplatesBatch([c[0]], { by: 'Edgar', existing: live }).warnings.length, 1);
  assert.throws(() => buildTemplatesBatch([c[0]], { by: 'Edgar', existing: [{ template_id: c[0].template_id, msgs: ['q', 'r'] }] }), /already/);
});

// ---- CLI ----
const NOW = Date.parse('2026-11-28T09:00:00Z');
function env() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-seed-'));
  return { root: path.join(root, 'tr'), dataDir: path.join(root, 'tpl'), batchesDir: path.join(root, 'batches') };
}
async function go(e, argv, over = {}) {
  const out = []; const err = [];
  const code = await run(argv, { ...e, now: NOW, out: (s) => out.push(s), err: (s) => err.push(s), ...over });
  return { code, out, err };
}
function put(e, handle, name, day, texts, post) {
  const t0 = Date.parse(day + 'T10:00:00Z');
  writeTranscript(e.root, handle, texts.map((text, i) => ({ sender: 'Coach', text, ts: new Date(t0 + i * 20000).toISOString(), post })), { display_name: name });
}

test('CLI candidates: window ends yesterday, old sequences ignored, no text on stdout, files written', async () => {
  const e = env();
  NAMES.slice(0, 6).forEach((nm, i) => put(e, 'h' + i, nm, '2026-11-27', welcome(nm.split(' ')[0]), LABEL));
  NAMES.slice(0, 6).forEach((nm, i) => put(e, 'old' + i, nm, '2026-10-01', KILL(nm.split(' ')[0]), 'Old post'));
  NAMES.slice(0, 6).forEach((nm, i) => put(e, 'today' + i, nm, '2026-11-28', KILL(nm.split(' ')[0]), 'Today post'));
  const r = await go(e, ['candidates']);
  assert.equal(r.code, 0, r.err.join('\n'));
  assert.equal(r.out.length, 1);
  assert.match(r.out[0], /^1 candidates \(1 welcome, 0 killshot, 0 unknown, 0 single\) · .*candidates\.json$/);
  assert.ok(!/Fernwood/.test(r.out.join('')));
  const json = JSON.parse(fs.readFileSync(path.join(e.dataDir, 'candidates.json'), 'utf8'));
  assert.equal(json.length, 1);
  const md = fs.readFileSync(path.join(e.dataDir, 'candidates.md'), 'utf8');
  assert.match(md, /c01/);
  assert.match(md, /Hi NAME, welcome/);
  assert.match(md, /leads: 6/);
  assert.ok(!md.includes('\r'));
  const r2 = await go(e, ['candidates', '--days', '60', '--force']); // M1: an existing file needs --force
  assert.match(r2.out[0], /^2 candidates/);
});

test('CLI candidates: refuses to overwrite a file holding decisions; --sheet is read-only', async () => {
  const e = env();
  NAMES.slice(0, 6).forEach((nm, i) => put(e, 'h' + i, nm, '2026-11-27', welcome(nm.split(' ')[0]), LABEL));
  const f = createFakeSheet({ Templates: [S.NEW_TABS.Templates] });
  f.rows('Templates').push(['Welcome DM', 'welcome', '', 'Hi NAME, welcome to the Fernwood circle, so glad you joined!', 'Pop any questions about plums or pears my way', '', true, '', 'e']);
  const r = await go(e, ['candidates', '--sheet', 'test'], { client: f.client });
  assert.equal(r.code, 0, r.err.join('\n'));
  const file = path.join(e.dataDir, 'candidates.json');
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(j[0].similar_to, ['Welcome DM']);
  j[0].decision = 'accept';
  fs.writeFileSync(file, JSON.stringify(j));
  const r2 = await go(e, ['candidates']);
  assert.equal(r2.code, 1);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8'))[0].decision, 'accept');
});

test('CLI build-batch: writes a valid templates batch, refuses overwrite and bad rows', async () => {
  const e = env();
  fs.mkdirSync(e.dataDir, { recursive: true });
  const c = accepted();
  c[0].decision = 'accept';
  const file = path.join(e.dataDir, 'candidates.json');
  fs.writeFileSync(file, JSON.stringify(c));
  const r = await go(e, ['build-batch', file, '--by', 'Edgar']);
  assert.equal(r.code, 0, r.err.join('\n'));
  const names = fs.readdirSync(e.batchesDir);
  assert.deepEqual(names, ['batch-20261128-090000-templates.json']);
  const b = JSON.parse(fs.readFileSync(path.join(e.batchesDir, names[0]), 'utf8'));
  assert.equal(b.batch_id, 'batch-20261128-090000-templates');
  assert.deepEqual(validateBatch(b), []);
  assert.ok(!/Fernwood|kettlebell/.test(r.out.join('')));
  const again = await go(e, ['build-batch', file, '--by', 'Edgar']);
  assert.equal(again.code, 1);
  assert.equal(fs.readdirSync(e.batchesDir).length, 1);
  const noBy = await go(e, ['build-batch', file]);
  assert.equal(noBy.code, 2);
  c[1].decision = 'accept';
  c[1].msgs = ['only one'];
  fs.writeFileSync(file, JSON.stringify(c));
  const bad = await go(e, ['build-batch', file, '--by', 'Edgar'], { now: NOW + 5000 });
  assert.equal(bad.code, 1);
  assert.equal(fs.readdirSync(e.batchesDir).length, 1);
});

// ---- C2 group: seeding never ships a real first name unflagged ----
const { substituteName } = require('../02_match/templates/seed');
const FIT = [['Fit Mum Life', 'Sarabeth'], ['Fit Gal Daily', 'Lucinda'], ['Fit Over Forty', 'Orlaith'], ['Fit Nurse Diaries', 'Noreen'], ['Fit Bride Prep', 'Ruthanne']];
const fitMsgs = (first) => [`Hey ${first}, thanks so much for the follow! Love your fit journey`, 'Pop any questions my way'];
const fitGroup = () => FIT.map(([dn, first]) => seq(dn, fitMsgs(first), LABEL));

test('C2: candidates store word_freq, the share of member sequences holding each normalised word', () => {
  const c = clusterCandidates(group(6, welcome, LABEL))[0];
  assert.strictEqual(c.word_freq.fernwood, 1);
  assert.strictEqual(c.word_freq.ann, 1 / 6);
  assert.ok(!('NAME' in c.word_freq));
});

test('C2: a NAME substitution on template copy (Fit Mum Life) is undone and flagged; build refuses it either way', () => {
  const c = clusterCandidates(fitGroup());
  assert.strictEqual(c.length, 1);
  const k = c[0];
  assert.strictEqual(k.name_unresolved, true);
  assert.ok(!k.msgs.join(' ').includes('NAME'), k.msgs[0]);
  assert.match(k.msgs[0], /Love your fit journey/);
  k.decision = 'accept';
  assert.throws(() => buildTemplatesBatch([k], { by: 'Edgar' }), /c01: name_unresolved/);
  k.name_unresolved = false; // a human clears it without fixing the first name
  assert.throws(() => buildTemplatesBatch([k], { by: 'Edgar' }), /c01: 1 word\(s\) appear in fewer than half/);
});

test('C2: a clean cluster is accepted by the word check', () => {
  const c = clusterCandidates(group(6, welcome, LABEL));
  c[0].decision = 'accept';
  assert.strictEqual(buildTemplatesBatch(c, { by: 'Edgar' }).batch.ops[0].rows.length, 1);
});

test('C2: fixed text passes; new words need allow_words; a candidate with no word_freq fails closed', () => {
  const k = clusterCandidates(fitGroup())[0];
  k.decision = 'accept';
  k.name_unresolved = false;
  k.msgs = [k.msgs[0].replace(/^Hey \S+,/, 'Hey NAME,'), 'Pop any questions my way, Fernwood fam'];
  assert.throws(() => buildTemplatesBatch([k], { by: 'Edgar' }), /c01: 2 word\(s\)/);
  k.allow_words = ['Fernwood', 'FAM'];
  assert.strictEqual(buildTemplatesBatch([k], { by: 'Edgar' }).batch.ops[0].rows[0].msg_1, 'Hey NAME, thanks so much for the follow! Love your fit journey');
  const old = { ...k, allow_words: undefined, word_freq: undefined };
  assert.throws(() => buildTemplatesBatch([old], { by: 'Edgar' }), /c01: \d+ word\(s\)/);
});

test('C2: name_unresolved true is refused even with clean text', () => {
  const c = clusterCandidates(group(6, welcome, LABEL));
  c[0].decision = 'accept';
  c[0].name_unresolved = true;
  assert.throws(() => buildTemplatesBatch(c, { by: 'Edgar' }), /name_unresolved/);
});

test('C2 (M3): single/long come from the final msgs, so an edit from 1 to 2 messages is accepted', () => {
  const s = clusterCandidates(group(5, (f) => [`Just one line for ${f} about squats`], 'Squat post'));
  assert.strictEqual(s[0].single, true);
  s[0].decision = 'accept';
  s[0].msgs = [s[0].msgs[0], 'About squats, just one line'];
  const { batch } = buildTemplatesBatch(s, { by: 'Edgar' });
  assert.strictEqual(batch.ops[0].rows[0].msg_2, 'About squats, just one line');
});

test('C2: the leak check does not skip a 1-letter first name', () => {
  const names = ['Ann B', 'Cara D', 'Dee E', 'Eve F', 'D Kelly'];
  const g = names.map((nm) => seq(nm, [`Hi ${nm.split(' ')[0]}, welcome to the Fernwood circle!`, 'Say hi to D from me, she is great'], LABEL));
  assert.strictEqual(clusterCandidates(g)[0].name_unresolved, true);
});

test('substituteName: accents and case fold, two-word names collapse to one NAME, punctuation stays', () => {
  assert.deepStrictEqual(substituteName('Hey @Zoe Ní!! welcome to the Fernwood circle', 'zoë ni').text, 'Hey @NAME!! welcome to the Fernwood circle');
  assert.strictEqual(substituteName('Hey gorgeous', 'Zoë Ní').found, false);
});

test('CLI C2: build-batch refuses the Fit Mum Life cluster with exit 1 and never prints the name or copy to stdout', async () => {
  const e = env();
  FIT.forEach(([dn, first], i) => put(e, 'fit' + i, dn, '2026-11-27', fitMsgs(first), LABEL));
  const r = await go(e, ['candidates']);
  assert.strictEqual(r.code, 0, r.err.join('\n'));
  const file = path.join(e.dataDir, 'candidates.json');
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  j[0].decision = 'accept';
  j[0].name_unresolved = false;
  fs.writeFileSync(file, JSON.stringify(j));
  const b = await go(e, ['build-batch', file, '--by', 'Edgar']);
  assert.strictEqual(b.code, 1);
  assert.match(b.err.join('\n'), /c01: 1 word\(s\)/);
  const stdout = r.out.concat(b.out).join('\n');
  for (const w of ['journey', 'follow', ...FIT.map((x) => x[1])]) assert.ok(!stdout.includes(w), w);
  assert.ok(!fs.existsSync(e.batchesDir) || fs.readdirSync(e.batchesDir).length === 0);
});

test('CLI C2 (M1): candidates refuses to overwrite an existing candidates.json unless --force', async () => {
  const e = env();
  NAMES.slice(0, 6).forEach((nm, i) => put(e, 'h' + i, nm, '2026-11-27', welcome(nm.split(' ')[0]), LABEL));
  assert.strictEqual((await go(e, ['candidates'])).code, 0);
  const file = path.join(e.dataDir, 'candidates.json');
  fs.writeFileSync(file, '[]\n');
  const r = await go(e, ['candidates']);
  assert.strictEqual(r.code, 1);
  assert.match(r.err.join('\n'), /--force/);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '[]\n');
  const f = await go(e, ['candidates', '--force']);
  assert.strictEqual(f.code, 0, f.err.join('\n'));
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).length, 1);
});
