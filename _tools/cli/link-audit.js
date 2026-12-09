'use strict';
// One-off link audit: node _tools/cli/link-audit.js [--sheet test|live]
// Checks every stored thread_url against archived thread captures (a real username paired with a thread id).
// Read-only against the Sheet always. Without --sheet it reads no Sheet: stored links come from
// data/transcripts/*/meta.json and no batch is written. With --sheet it also reads Tickets, and writes
// _archive/batches/batch-<YYYYMMDD-HHMMSS>-link-audit.json (apply it later with 03_sheet/sheets/apply.js).
// Always writes 05_reports/output/Link Audit/<Dublin date>.md and adds unproven links to the reader's verify queue.
// Exit 0 ok, 2 bad arguments or unusable Sheet access. Never prints message text.
const fs = require('node:fs');
const path = require('node:path');
const paths = require('../../_shared/lib/paths');
const S = require('../../03_sheet/sheets/schema');
const { validateBatch } = require('../../03_sheet/sheets/batch-schema');
const { dublinStamp } = require('../../03_sheet/sheets/time');
const { createStore } = require('../../01_capture/instagram/reader/store');

const USAGE = 'usage: node _tools/cli/link-audit.js [--sheet test|live]';
const CLEAR_WARN = 20; // clearing links on more than this many tickets is stop-and-ask
const URL_ID = /\/direct\/t\/(\d+)/;

function parseArgs(argv) {
  const o = { sheet: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--sheet') {
      o.sheet = argv[++i];
      if (o.sheet !== 'test' && o.sheet !== 'live') throw new Error(`--sheet must be "test" or "live"\n${USAGE}`);
    } else throw new Error(`unknown argument ${a}\n${USAGE}`);
  }
  return o;
}

const idOf = (u) => { const m = URL_ID.exec(String(u == null ? '' : u)); return m ? m[1] : ''; };
const entriesOf = (v) => (Array.isArray(v) ? v : v && Array.isArray(v.cap) ? v.cap : []);

function walk(dir, pick, out = []) {
  let items;
  try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
  for (const it of items) {
    const p = path.join(dir, it.name);
    if (it.isDirectory()) { if (it.name !== 'failed') walk(p, pick, out); } else if (pick(it.name)) out.push(p);
  }
  return out;
}

// URL id of a capture entry: thread_fbid (reader shape), else ids[1] when ids[1] === ids[2]. Never ids[0].
function captureId(c) {
  if (c.thread_fbid) return String(c.thread_fbid);
  if (Array.isArray(c.ids) && c.ids.length >= 3 && c.ids[1] && String(c.ids[1]) === String(c.ids[2])) return String(c.ids[1]);
  return '';
}

function readEvidence(root) {
  const files = walk(path.join(root, 'data', 'convos'), (n) => /^ig_cap_.*\.json$/.test(n))
    .concat(walk(path.join(root, 'data', 'captures'), (n) => n.endsWith('.json')));
  const owners = new Map(); // id -> Set of usernames
  let unusable = 0;
  for (const f of files) {
    let data;
    try { data = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { continue; }
    for (const c of Array.isArray(data) || (data && data.cap) ? entriesOf(data) : [data]) {
      if (!c || typeof c !== 'object' || !(Array.isArray(c.msgs) || c.thread_fbid)) continue; // summary rows are not captures
      const user = S.normHandle(c.username);
      const id = captureId(c);
      if (!user || !id) { unusable++; continue; }
      if (!owners.has(id)) owners.set(id, new Set());
      owners.get(id).add(user);
    }
  }
  const proven = new Map(); // handle -> Set of ids (contested ids excluded)
  const contested = [];
  for (const [id, users] of owners) {
    if (users.size > 1) { contested.push(id); continue; }
    const u = [...users][0];
    if (!proven.has(u)) proven.set(u, new Set());
    proven.get(u).add(id);
  }
  return { owners, proven, contested, unusable };
}

function readTranscriptLinks(root) {
  const links = new Map();
  const dir = path.join(root, 'data', 'transcripts');
  let names = [];
  try { names = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch (e) { /* none */ }
  for (const n of names) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(dir, n, 'meta.json'), 'utf8'));
      if (idOf(m.thread_url)) links.set(S.normHandle(n), String(m.thread_url).trim());
    } catch (e) { /* no meta */ }
  }
  return links;
}

function stampParts(now) {
  const s = dublinStamp(now); // yyyy-MM-dd HH:mm:ss
  return { date: s.slice(0, 10), minute: s.slice(0, 16), file: s.replace(/[-: ]/g, '').replace(/^(\d{8})/, '$1-') };
}

// Classifies one handle. t: {url, verifiedAt} when it has a ticket (sheet mode), else null; metaUrl: transcript link.
function classify(h, t, metaUrl, ev, minute) {
  const stored = (t && String(t.url || '').trim()) || metaUrl || '';
  const sid = idOf(stored);
  const own = ev.proven.get(h) || new Set();
  const ownOnly = own.size === 1 ? [...own][0] : null;
  const set = (id) => ({ thread_url: `https://www.instagram.com/direct/t/${id}/`, link_verified_at: minute });
  if (sid) {
    if (own.has(sid)) {
      const fields = {};
      if (t && !String(t.url || '').trim()) fields.thread_url = stored;
      if (!(t && t.verifiedAt)) fields.link_verified_at = minute;
      return { cat: 'proven-ok', sid, fields: Object.keys(fields).length ? fields : null };
    }
    const owner = ev.owners.get(sid);
    if (owner && owner.size === 1 && !owner.has(h)) {
      // Clear only a link the ticket itself holds (a meta-only link is not on the Sheet, so there is nothing to clear).
      const held = !!t && idOf(t.url) === sid;
      return { cat: 'wrong', sid, fields: ownOnly ? set(ownOnly) : held ? { thread_url: null, link_verified_at: null } : null };
    }
    return { cat: 'unproven', sid, fields: null };
  }
  if (ownOnly) return { cat: 'proven-new', sid: '', fields: set(ownOnly) };
  return null;
}

async function loadSheet(args, env, injected) {
  const client = injected || (() => {
    const { resolveSheetId } = require('../../03_sheet/sheets/probe');
    const auth = require('../../03_sheet/sheets/auth');
    return require('../../03_sheet/sheets/client').createClient({
      sheetId: resolveSheetId(args.sheet, env),
      tokenProvider: (o) => auth.getToken({ keyPath: paths.SA_KEY, ...o }),
    });
  })();
  const T = require('../../03_sheet/sheets/tickets');
  const st = await T.loadTickets(client);
  const tickets = new Map();
  const dup = [];
  for (const [h, rows] of st.index) {
    if (rows.length > 1) { dup.push(h); continue; }
    const r = st.rows[rows[0] - 2];
    tickets.set(h, { url: T.str(r[S.COL.thread_url - 1]), verifiedAt: T.str(r[S.COL.link_verified_at - 1]) });
  }
  return { tickets, dup };
}

async function run(argv, { root = paths.ROOT, now = () => new Date(), out = console.log, err = console.error, env = process.env, client } = {}) {
  let args;
  try { args = parseArgs(argv); } catch (e) { err(e.message); return 2; }
  const when = stampParts(now());

  let sheet = null;
  if (args.sheet) {
    try { sheet = await loadSheet(args, env, client); } catch (e) { err(`cannot read the Sheet: ${e.message}`); return 2; }
  }
  const ev = readEvidence(root);
  const meta = readTranscriptLinks(root);

  const cats = { 'proven-ok': 0, 'proven-new': 0, wrong: 0, unproven: 0 };
  const ops = [];
  const wrong = [];
  const verify = [];
  const handles = new Set([...meta.keys(), ...ev.proven.keys(), ...(sheet ? sheet.tickets.keys() : [])]);
  let noTicket = 0;
  for (const h of [...handles].sort()) {
    if (sheet && !sheet.tickets.has(h)) { if (ev.proven.has(h)) noTicket++; continue; }
    const t = sheet ? sheet.tickets.get(h) : null;
    const res = classify(h, t, meta.get(h), ev, when.minute);
    if (!res) continue;
    cats[res.cat]++;
    if (res.cat === 'wrong') wrong.push(h);
    if (res.cat === 'unproven') verify.push({ threadId: res.sid, handle: h });
    if (sheet && res.fields) ops.push({ op: 'update', handle: h, fields: res.fields, expect: { thread_url: t.url } });
  }

  let batchFile = null;
  let batchJson = null;
  if (sheet && ops.length) {
    const batch_id = `batch-${when.file}-link-audit`;
    const batch = { batch_id, ops };
    const errs = validateBatch(batch);
    if (errs.length) { err('Internal error, batch invalid:\n' + errs.join('\n')); return 2; }
    batchFile = path.join(root, '_archive', 'batches', `${batch_id}.json`);
    batchJson = JSON.stringify(batch, null, 2) + '\n';
  }

  // Verify queue (P2): data/reader/state.json via the store, deduped, lowest priority.
  const store = createStore({ root });
  const state = store.readState();
  const before = (state.verify || []).length;
  const seen = new Set((state.verify || []).map((v) => `${v.handle}:${v.threadId}`));
  state.verify = (state.verify || []).concat(verify.filter((v) => !seen.has(`${v.handle}:${v.threadId}`)));
  store.writeState(state);
  const added = state.verify.length - before;
  if (batchFile) {
    fs.mkdirSync(path.dirname(batchFile), { recursive: true });
    fs.writeFileSync(batchFile, batchJson);
  }


  const clears = ops.filter((o) => o.fields.thread_url === null).length;
  const sets = ops.filter((o) => o.fields.thread_url).length;
  const lines = [
    `# Link audit ${when.date}`, '',
    `Sheet read: ${sheet ? `yes (--sheet ${args.sheet}, read-only)` : 'no (transcripts and captures only, so no batch is written)'}`,
    `Handles checked: ${handles.size}`, '',
    '## Categories',
    `- proven-ok: ${cats['proven-ok']}`,
    `- proven-new: ${cats['proven-new']}`,
    `- wrong: ${cats.wrong}`,
    `- unproven: ${cats.unproven} (queued as verify items, nothing written to the Sheet)`,
    `- no-ticket: ${sheet ? noTicket : 'n/a (Sheet not read)'}`, '',
    '## Evidence',
    `- Contested ids: ${ev.contested.length}`,
    `- Unusable capture entries: ${ev.unusable}`,
    sheet && sheet.dup.length ? `- Handles on more than one ticket row (skipped): ${sheet.dup.length}` : null, '',
    '## Batch',
    `- Update ops: ${ops.length} (set link: ${sets}, clear link: ${clears})`,
    `- Verify queue items added: ${added}`,
    `- Batch file: ${batchFile ? path.relative(root, batchFile).replace(/\\/g, '/') : 'none'}`,
    clears > CLEAR_WARN ? `- WARNING: ${clears} links would be cleared; more than ${CLEAR_WARN} is stop-and-ask` : null, '',
    '## Wrong links (handles only)',
    ...(wrong.length ? wrong.map((h) => `- ${h}`) : ['- none']), '',
  ].filter((l) => l !== null);
  const repDir = path.join(root, '05_reports', 'output', 'Link Audit');
  fs.mkdirSync(repDir, { recursive: true });
  const repFile = path.join(repDir, `${when.date}.md`);
  fs.writeFileSync(repFile, lines.join('\n'));

  out(`Link audit: proven-ok ${cats['proven-ok']}, proven-new ${cats['proven-new']}, wrong ${cats.wrong}, unproven ${cats.unproven}, no-ticket ${sheet ? noTicket : 'n/a'}`);
  out(`Report: ${repFile}`);
  if (batchFile) out(`Batch: ${batchFile} (${ops.length} ops; not applied)`);
  if (clears > CLEAR_WARN) out(`WARNING: ${clears} links would be cleared (more than ${CLEAR_WARN}): stop and ask before applying.`);
  return 0;
}

if (require.main === module) {
  run(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e.message); process.exit(1); });
}

module.exports = { run, parseArgs };
