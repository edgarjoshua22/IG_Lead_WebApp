// Batch CLI: node 03_sheet/sheets/apply.js <batch.json> [--sheet test|live] [--apply] [--force]
// Default is the test sheet and a dry-run. A live write needs both --sheet live and --apply.
// Exit 0 OK, 2 validation / not provisioned / already applied, 3 conflict, failure or verify mismatch.
// The batch file is never edited. A failed run reports every op as landed, failed verification, partial/unknown,
// or not landed, and writes <batch>.remainder.json next to the batch holding only the not-landed ops.
// --apply refuses a batch_id that already has a SystemLog "apply ok" row unless --force is given.
const fs = require('node:fs');
const paths = require('../../_shared/lib/paths');
const S = require('./schema');
const T = require('./tickets');
const tabs = require('./tabs');
const { validateBatch, sendsFingerprint, WEEKLY_SECTIONS } = require('./batch-schema');
const { dublinStamp } = require('./time');

// Ticket ops are committed first, in one plan; tab ops then run in batch order. A rename writes Tickets in the
// commit and then renames the handle in PriorityList and Exclude in its own place in the tab-op order.
const TICKET_OPS = new Set(['update', 'note', 'insert', 'rename']);
const TAB_OPS = new Set(['exclude', 'exclude_fix', 'priority_list', 'daily_counts', 'sends', 'templates', 'sends_review', 'outbox', 'outbox_cancel', 'rename', 'weekly', 'posts']);
const TABS_FOR_OP = {
  exclude: ['Exclude'], exclude_fix: ['Exclude'], rename: ['PriorityList', 'Exclude'],
  priority_list: ['PriorityList', 'Tickets'], daily_counts: ['DailyCounts'], sends: ['Sends'], templates: ['Templates'], sends_review: ['Sends'],
  outbox: ['Outbox'], outbox_cancel: ['Outbox'], weekly: ['Weekly'],
};
const PLAN_ERRORS = new Set(['HeaderMismatch', 'UnknownHandle', 'DuplicateHandle', 'UnknownColumn', 'ReadOnlyColumn', 'GuardedColumn', 'NotProvisioned', 'InvalidValue', 'TabError']);
const USAGE = 'usage: node 03_sheet/sheets/apply.js <batch.json> [--sheet test|live] [--apply] [--force]';

function parseArgs(argv) {
  const o = { file: null, sheet: 'test', apply: false, force: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') o.apply = true;
    else if (a === '--force') o.force = true;
    else if (a === '--sheet') o.sheet = argv[++i];
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else if (!o.file) o.file = a;
    else throw new Error(`unexpected argument ${a}`);
  }
  if (!o.file) throw new Error(USAGE);
  return o;
}

const rowOf = (a1) => Number(/(\d+)$/.exec(a1)[1]);
const show = (v) => (v === '' || v === undefined || v === null ? '(blank)' : `"${T.str(v)}"`);
const opHandle = (op) => S.normHandle(op.handle || op.from || (op.ticket && op.ticket.handle));
const opFields = (op) => (op.op === 'update' ? Object.keys(op.fields) : op.op === 'rename' ? ['handle'] : ['notes']);
const remainderPath = (file) => file.replace(/\.json$/i, '') + '.remainder.json';

// One spreadsheet meta per run: tab ids and titles do not change while a batch runs. A failed read is not cached.
function withMetaCache(client) {
  const cache = new Map();
  return {
    ...client,
    meta: (fields, ranges) => {
      const k = `${fields}|${(ranges || []).join(',')}`;
      if (!cache.has(k)) cache.set(k, client.meta(fields, ranges).catch((e) => { cache.delete(k); throw e; }));
      return cache.get(k);
    },
  };
}

// Everything that must be true of the sheet before the first write: tabs, Config key, tab headers, unique upsert keys.
async function precheck(client, batch) {
  const meta = await client.meta('sheets(properties(sheetId,title,gridProperties(rowCount)))');
  const titles = new Set((meta.sheets || []).map((s) => s.properties.title));
  const need = new Set(['SystemLog']);
  if (batch.expect_sends) need.add('Sends'); // I2: the staleness check reads Sends even for a counts-only batch
  for (const op of batch.ops) {
    if (TICKET_OPS.has(op.op)) need.add('Tickets');
    for (const t of TABS_FOR_OP[op.op] || []) need.add(t);
  }
  const missing = [...need].filter((t) => !titles.has(t)).map((t) => `tab ${t}`);
  const problems = [];
  if (titles.has('Config')) {
    if (!(await tabs.configKeys(client)).has('recompute_requested')) missing.push('Config key recompute_requested');
  } else missing.push('tab Config');

  const headerOk = new Set();
  const headers = new Map(); // tab -> header row, reused by the appends so they need not re-read it
  const targets = [...need].filter((t) => t !== 'Tickets' && titles.has(t));
  if (targets.length) {
    const g = await client.batchGet(targets.map((t) => `${t}!A1:Z1`));
    targets.forEach((t, i) => {
      const header = ((g.valueRanges[i].values || [])[0] || []).map((v) => String(v));
      const gone = tabs.expectedHeader(t).filter((h) => !header.includes(h));
      if (gone.length) problems.push(`${t} header is missing ${gone.join(', ')}`);
      else { headerOk.add(t); headers.set(t, header); }
    });
  }
  if (headerOk.has('DailyCounts')) {
    for (const op of batch.ops.filter((o) => o.op === 'daily_counts')) {
      const { hits } = await tabs.findKeyRows(client, 'DailyCounts', ['date', 'source'], op);
      if (hits.length > 1) problems.push(`DailyCounts has duplicate rows ${hits.join(' and ')} for ${op.date} ${op.source}`);
    }
  }
  if (headerOk.has('Templates')) {
    for (const op of batch.ops.filter((o) => o.op === 'templates')) {
      for (const r of op.rows) {
        const { hits } = await tabs.findKeyRows(client, 'Templates', ['template_id'], r);
        if (hits.length > 1) problems.push(`Templates has duplicate rows ${hits.join(' and ')} for ${r.template_id}`);
      }
    }
  }
  return { missing, problems, headers, titles };
}

// I9: the SystemLog "apply ok" row of an earlier run of this batch_id (detail is "<batch_id> <n> ops"), or null.
// Reads only the last PRIOR_APPLY_ROWS grid rows (SystemLog is append-only and grows with every heartbeat).
// Fail-safe: unless the window is full (no blank trailing grid rows in it), fall back to the full read,
// so the guard never fails open. The window also reaches back only so far in time: when the batch was created
// (batch-YYYYMMDD-HHMMSS, Dublin) at or before the window's first row, an earlier apply of it could sit above the
// window, so read everything. A batch_id without the full stamp (date-only included), or an unreadable first ts,
// also gets the full read.
const PRIOR_APPLY_ROWS = 2000;
// 'batch-20261127-224141...' -> '20261127224141'. null without a full YYYYMMDD-HHMMSS stamp: a date-only id could
// have been applied at any time that day, so no time can be assumed.
function batchStamp(batchId) {
  const m = /^batch-(\d{8})-(\d{6})(?!\d)/.exec(String(batchId || ''));
  return m ? m[1] + m[2] : null;
}
// A SystemLog ts cell ('2026-11-27 10:00:00', Dublin) -> '20261127100000', or null.
function cellStamp(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(v == null ? '' : v).trim());
  return m ? m[1] + m[2] + m[3] + m[4] + m[5] + (m[6] || '00') : null;
}
async function priorApply(client, batchId) {
  const meta = await client.meta('sheets(properties(sheetId,title,gridProperties(rowCount)))');
  const sh = ((meta && meta.sheets) || []).find((x) => x.properties && x.properties.title === 'SystemLog');
  const rowCount = sh && sh.properties.gridProperties && sh.properties.gridProperties.rowCount;
  let start = 2;
  let g = null;
  if (rowCount && rowCount > PRIOR_APPLY_ROWS + 1) {
    start = rowCount - PRIOR_APPLY_ROWS + 1;
    g = await client.get(`SystemLog!A${start}:D${rowCount}`);
    // Only a full window (data reaches the grid's last row) holds the newest 2000 data rows. Blank trailing grid
    // rows (all or some) mean it is short, and an older hit could sit above it, so read everything.
    const v = g.values || [];
    const last = v[v.length - 1] || [];
    if (v.length < rowCount - start + 1 || !last.some((c) => String(c).trim() !== '')) { g = null; start = 2; }
    else {
      const b = batchStamp(batchId);
      const first = cellStamp((v[0] || [])[0]);
      if (!b || !first || b <= first) { g = null; start = 2; }
    }
  }
  if (!g) g = await client.get('SystemLog!A2:D');
  const rows = g.values || [];
  let hit = null;
  rows.forEach((r, i) => {
    if (String(r[1] || '').trim() === 'apply' && String(r[2] || '').trim() === 'ok' && String(r[3] || '').startsWith(`${batchId} `)) {
      hit = { row: i + start, ts: T.str(r[0]), detail: String(r[3]) };
    }
  });
  return hit;
}

// Cross-op rules a single plan cannot express. Throws InvalidValue / UnknownHandle (exit 2).
function checkHandleClaims(ops) {
  const claimed = new Map(); // handle -> index of the rename / exclude_fix op that moves it
  ops.forEach((op, i) => {
    if (op.op !== 'rename' && op.op !== 'exclude_fix') return;
    for (const h of [S.normHandle(op.from), S.normHandle(op.to)]) {
      if (claimed.has(h)) {
        throw new T.InvalidValue(`ops[${i}] ${op.op} and ops[${claimed.get(h)}] both move handle "${h}"; one rename per handle per batch (no chains)`);
      }
      claimed.set(h, i);
    }
  });
  ops.forEach((op, i) => {
    if (op.op === 'rename' || op.op === 'exclude_fix' || op.op === 'priority_list' || op.op === 'daily_counts' || op.op === 'sends' || op.op === 'templates' || op.op === 'sends_review' || op.op === 'outbox' || op.op === 'outbox_cancel' || op.op === 'weekly' || op.op === 'posts') return;
    const h = opHandle(op);
    if (claimed.has(h)) {
      const j = claimed.get(h);
      throw new T.InvalidValue(`ops[${i}] ${op.op} ${h} touches a handle that ops[${j}] ${ops[j].op} renames (${S.normHandle(ops[j].from)} -> ${S.normHandle(ops[j].to)}); put it in a second batch after this one lands`);
    }
  });
}

async function run(argv, { env = process.env, out = console.log, err = console.error, client: injected, now = () => new Date() } = {}) {
  let args;
  try { args = parseArgs(argv); } catch (e) { err(e.message); return 2; }

  let batch;
  try { batch = JSON.parse(fs.readFileSync(args.file, 'utf8')); } catch (e) { err(`cannot read batch ${args.file}: ${e.message}`); return 2; }
  const verrs = validateBatch(batch);
  if (verrs.length) { err('Batch is invalid:\n' + verrs.map((v) => '  ' + v).join('\n')); return 2; }

  let client = injected;
  let headers = new Map();
  if (!client) {
    try {
      const { resolveSheetId } = require('./probe');
      const auth = require('./auth');
      client = require('./client').createClient({
        sheetId: resolveSheetId(args.sheet, env),
        tokenProvider: (o) => auth.getToken({ keyPath: paths.SA_KEY, ...o }),
      });
    } catch (e) { err(e.message); return 2; }
  }
  client = withMetaCache(client);
  const logOpts = (t) => ({ now: t || now(), header: headers.get('SystemLog') });

  const ops = batch.ops;
  const summary = ops.map((op, i) => (op.op === 'rename' || op.op === 'exclude_fix'
    ? `op ${i} ${op.op} ${S.normHandle(op.from)} -> ${S.normHandle(op.to)}`
    : `op ${i} ${op.op}${op.handle || op.ticket ? ' ' + opHandle(op) : ''}`));
  const lines = new Array(ops.length);
  // s: 'not' | 'landed' | 'partial' | 'unknown' | 'mismatch'
  const st = ops.map(() => ({ s: 'not' }));
  const insertOps = [];
  let ticketPlan = [];
  let insertExpected = [];
  const hasPriorityOp = ops.some((o) => o.op === 'priority_list');
  const renameTabs = hasPriorityOp ? ['Exclude'] : ['PriorityList', 'Exclude']; // a priority_list op owns the list

  // Writes <batch>.remainder.json with the not-landed ops only (same batch_id, so once it lands the ok row also
  // blocks a replay of the original). Partial / unknown / failed-verification ops are named, never included.
  const writeRemainder = () => {
    const keep = ops.filter((_, i) => st[i].s === 'not');
    const manual = ops.map((_, i) => i).filter((i) => st[i].s !== 'not' && st[i].s !== 'landed');
    if (manual.length) err(`Not in the remainder (check these by hand first):\n${manual.map((i) => `  ${summary[i]}`).join('\n')}`);
    if (!keep.length) { err('No remainder file: no op is cleanly not-landed.'); return; }
    const p = remainderPath(args.file);
    try {
      // expect_sends is kept: a match batch's remainder is then refused as stale (recovery: re-run match.js).
      const rem = { batch_id: batch.batch_id, remainder_of: args.file };
      if (batch.expect_sends !== undefined) rem.expect_sends = batch.expect_sends;
      rem.ops = keep;
      fs.writeFileSync(p, JSON.stringify(rem, null, 2) + '\n');
      err(`Remainder (${keep.length} not-landed op${keep.length > 1 ? 's' : ''}) written to ${p}. Dry-run it, then apply it instead of re-running this batch.`);
    } catch (e) { err(`could not write the remainder file ${p}: ${e.message}`); }
  };

  // Plan everything against one read. Nothing is written here.
  try {
    const pre = await precheck(client, batch);
    const { missing, problems, titles } = pre;
    headers = pre.headers;
    if (missing.length || problems.length) {
      const msgs = [];
      if (missing.length) msgs.push(`Sheet is not provisioned (missing: ${missing.join(', ')}); run 03_sheet/sheets/provision.js first`);
      if (problems.length) msgs.push(`Tab layout problems: ${problems.join('; ')}`);
      if (args.apply) { err(msgs.join('\n')); return 2; }
      for (const m of msgs) out(`# WARNING ${m}`);
    }
    if (titles.has('SystemLog')) {
      const prior = await priorApply(client, batch.batch_id);
      if (prior && args.apply && !args.force) {
        err(`Batch ${batch.batch_id} was already applied (SystemLog row ${prior.row}, ${prior.ts}: "${prior.detail}"). Nothing written. ` +
          'Give a new batch a new batch_id; re-apply this one only with --force after checking what it would repeat.');
        return 2;
      }
      if (prior) out(`# WARNING batch ${batch.batch_id} already applied (SystemLog row ${prior.row}, ${prior.ts}); --apply refuses it without --force`);
    }
    checkHandleClaims(ops);

    const has = (o) => ops.some((x) => x.op === o);
    const ticketsUp = titles.has('Tickets');
    const state = ticketsUp && ops.some((o) => TICKET_OPS.has(o.op)) ? await T.loadTickets(client) : null;
    const index = state ? state.index : ticketsUp && hasPriorityOp ? await T.freshIndex(client) : null;
    const tabCache = new Map();
    const tabRows = (tab) => { if (!tabCache.has(tab)) tabCache.set(tab, tabs.readTab(client, tab)); return tabCache.get(tab); };
    // Sends is read once for the duplicate send_id and (handle, template_id) checks, the sends_review checks (a
    // review of a row this batch inserts is refused: it needs the row to exist already) and the I2 staleness check.
    const sendsTab = (has('sends') || has('sends_review') || batch.expect_sends) && titles.has('Sends') ? await tabRows('Sends') : null;
    const outboxTab = (has('outbox') || has('outbox_cancel')) && titles.has('Outbox') ? await tabRows('Outbox') : null;
    const outboxRowsById = (id) => outboxTab.rows.filter((r) => T.str(r[outboxTab.header.indexOf('outbox_id')]).trim() === id);
    const sendCol = (name) => sendsTab.header.indexOf(name);
    const sendRowsById = (id) => sendsTab.rows.filter((r) => T.str(r[sendCol('send_id')]) === id);
    if (batch.expect_sends && sendsTab) {
      // I2: a match.js batch carries the Sends it was planned against; any change since then makes its daily_counts stale.
      const live = sendsTab.rows
        .map((r) => ({ send_id: T.str(r[sendCol('send_id')]).trim(), match: T.str(r[sendCol('match')]), reviewed_by: T.str(r[sendCol('reviewed_by')]) }))
        .filter((r) => r.send_id !== '');
      const want = batch.expect_sends;
      if (live.length !== want.rows || sendsFingerprint(live) !== want.hash) {
        throw new tabs.TabError(`Sends changed since this batch was planned (expected ${want.rows} rows, found ${live.length}); re-run match.js to rebuild it`);
      }
    }
    // C1: one live Sends row per (handle, template_id). A non-rejected row for the pair blocks a new one, whatever its send_id.
    const pairKey = (h, t) => `${S.normHandle(h)}\u0000${T.str(t).trim()}`;
    const livePairs = new Map();
    if (sendsTab) {
      for (const r of sendsTab.rows) {
        const id = T.str(r[sendCol('send_id')]).trim();
        if (!id || T.str(r[sendCol('match')]).trim() === 'rejected') continue;
        const k = pairKey(r[sendCol('handle')], r[sendCol('template_id')]);
        if (!livePairs.has(k)) livePairs.set(k, id);
      }
    }
    const batchPairs = new Set();
    const handleRows = async (tab, h) => {
      const { header, rows } = await tabRows(tab);
      const hi = header.indexOf('handle');
      return rows.map((r, n) => n + 2).filter((n) => S.normHandle(rows[n - 2][hi]) === h);
    };

    const opWrites = ops.map(() => []);
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      switch (op.op) {
        case 'update': {
          const w = T.planUpdate(state, op.handle, op.fields, { expect: op.expect });
          opWrites[i] = w;
          lines[i] = w.map((x) => `UPDATE ${x.handle} ${x.column}: ${show(state.rows[rowOf(x.a1) - 2][S.COL[x.column] - 1])} → ${show(x.value)}`);
          break;
        }
        case 'note':
          opWrites[i] = T.planNote(state, op.handle, op.text);
          lines[i] = [`NOTE ${S.normHandle(op.handle)} +"${op.text}"`];
          break;
        case 'insert':
          insertOps.push(i);
          lines[i] = [`INSERT ${S.normHandle(op.ticket.handle)}`];
          break;
        case 'rename': {
          const [f, t] = [S.normHandle(op.from), S.normHandle(op.to)];
          opWrites[i] = T.planRename(state, f, t, { expect: op.expect });
          lines[i] = [`RENAME ${f} -> ${t}`, `  Tickets row ${rowOf(opWrites[i][0].a1)}: handle "${f}" -> "${t}" (profile_url follows on the next recompute)`];
          for (const tab of renameTabs) {
            if (!titles.has(tab)) continue;
            if ((await handleRows(tab, t)).length) throw new tabs.TabError(`rename ${f} -> ${t}: "${t}" is already in ${tab}; fix ${tab} first`);
            const at = await handleRows(tab, f);
            if (at.length) lines[i].push(`  ${tab} row ${at.join(', ')}: "${f}" -> "${t}"`);
          }
          break;
        }
        case 'exclude_fix': {
          const [f, t] = [S.normHandle(op.from), S.normHandle(op.to)];
          if (titles.has('Exclude')) {
            if ((await handleRows('Exclude', t)).length) throw new tabs.TabError(`exclude_fix ${f} -> ${t}: "${t}" is already in Exclude`);
            const at = await handleRows('Exclude', f);
            if (!at.length) throw new tabs.TabError(`exclude_fix ${f} -> ${t}: "${f}" is not in Exclude`);
            lines[i] = [`EXCLUDE_FIX ${f} -> ${t}`, `  Exclude row ${at.join(', ')}`];
          } else lines[i] = [`EXCLUDE_FIX ${f} -> ${t}`];
          break;
        }
        case 'exclude': lines[i] = [`EXCLUDE ${S.normHandle(op.handle)} ${op.reason}`]; break;
        case 'priority_list': {
          // I7: every handle must be a ticket once this batch's inserts and renames have landed.
          if (index) {
            const present = new Set(index.keys());
            for (const o of ops) {
              if (o.op === 'rename') { present.delete(S.normHandle(o.from)); present.add(S.normHandle(o.to)); }
              if (o.op === 'insert') present.add(S.normHandle(o.ticket.handle));
            }
            const gone = op.rows.map((r) => S.normHandle(r.handle)).filter((h) => !present.has(h));
            if (gone.length) {
              throw new T.UnknownHandle(`ops[${i}] priority_list handle(s) not in Tickets: ${gone.join(', ')} (a PriorityList row with no ticket never renders; an insert or rename in this batch counts)`, { handles: gone });
            }
          }
          lines[i] = [`PRIORITY ${op.rows.length} rows`];
          break;
        }
        case 'daily_counts': lines[i] = [`COUNTS ${op.date} ${op.source}`]; break;
        case 'posts': lines[i] = [`POSTS ${op.rows.length} rows`]; break;
        case 'weekly': lines[i] = [`WEEKLY ${op.week_start} to ${op.week_end}: script ${op.sections.script.length} chars, on_screen ${op.sections.on_screen.length}, figures ${op.sections.figures.length}`]; break;
        case 'sends':
          if (sendsTab) {
            for (const r of op.rows) {
              if (sendRowsById(r.send_id.trim()).length) throw new tabs.TabError(`Sends already has send_id ${r.send_id.trim()}; nothing written`);
            }
          }
          for (const r of op.rows) {
            const [h, t] = [S.normHandle(r.handle), r.template_id.trim()];
            const k = pairKey(h, t);
            if (livePairs.has(k)) throw new tabs.TabError(`Sends already has ${h} / ${t} (send_id ${livePairs.get(k)}); nothing written`);
            if (batchPairs.has(k)) throw new tabs.TabError(`ops[${i}] sends: batch repeats ${h} / ${t}; nothing written`);
            batchPairs.add(k);
          }
          lines[i] = [`SENDS ${op.rows.length}`];
          break;
        case 'sends_review': {
          const id = op.send_id.trim();
          if (sendsTab) {
            const hit = sendRowsById(id);
            if (hit.length !== 1) throw new tabs.TabError(`ops[${i}] sends_review: Sends has ${hit.length} rows with send_id ${id}; need exactly one`);
            const have = T.str(hit[0][sendsTab.header.indexOf('match')]);
            if (have !== 'partial') throw new tabs.TabError(`ops[${i}] sends_review: send_id ${id} has match "${have}"; only a partial match can be reviewed`);
          }
          lines[i] = [`SENDS_REVIEW ${id} ${op.decision}`];
          break;
        }
        case 'templates': lines[i] = [`TEMPLATES ${op.rows.length}`]; break;
        case 'outbox': {
          const id = op.row.outbox_id.trim();
          if (outboxTab && outboxRowsById(id).length) throw new tabs.TabError(`ops[${i}] outbox: Outbox already has outbox_id ${id}; nothing written`);
          lines[i] = [`OUTBOX ${id} ${op.row.kind} ${op.row.status}`];
          break;
        }
        case 'outbox_cancel': {
          const id = op.outbox_id.trim();
          if (outboxTab) {
            const hit = outboxRowsById(id);
            if (hit.length !== 1) throw new tabs.TabError(`ops[${i}] outbox_cancel: Outbox has ${hit.length} rows with outbox_id ${id}; need exactly one`);
            const have = T.str(hit[0][outboxTab.header.indexOf('status')]);
            if (have !== op.expect_status) throw new T.Conflict(`ops[${i}] outbox_cancel: ${id} status is "${have}", expected "${op.expect_status}"; nothing written`, { outbox_id: id, expected: op.expect_status, actual: have });
          }
          lines[i] = [`OUTBOX_CANCEL ${id}`];
          break;
        }
        default:
      }
    }
    if (has('rename')) {
      // A rename's new handle must not collide with a handle this batch inserts (checkHandleClaims covers this too).
      const ins = new Set(insertOps.map((i) => S.normHandle(ops[i].ticket.handle)));
      for (const o of ops) if (o.op === 'rename' && ins.has(S.normHandle(o.to))) throw new T.DuplicateHandle(`rename target "${S.normHandle(o.to)}" is also inserted in this batch`);
    }
    const insertPlan = insertOps.length ? T.planInsert(state, insertOps.map((i) => ops[i].ticket)) : [];
    insertExpected = insertPlan.expected || [];
    ticketPlan = [...insertPlan, ...[].concat(...opWrites)];
  } catch (e) {
    err(`${e.name}: ${e.message}`);
    const code = e.name === 'Conflict' ? 3 : PLAN_ERRORS.has(e.name) ? 2 : 3;
    if (code === 3 && args.apply) {
      err(['Landed (0): (none)', `Not landed (${ops.length}):`, ...summary.map((x) => '  ' + x)].join('\n'));
      try { await tabs.log(client, 'apply', 'error', `${batch.batch_id}: ${e.name}: ${e.message} | landed none`, logOpts()); } catch (e2) { err(`could not write SystemLog error row: ${e2.message}`); }
      writeRemainder();
    }
    return code;
  }

  out(`# ${batch.batch_id}: ${ops.length} ops, sheet=${args.sheet}, ${args.apply ? 'APPLY' : 'DRY-RUN'}`);
  for (const l of lines) for (const x of l) out(x);
  if (!args.apply) { out('# dry-run: nothing written. Add --apply to write.'); return 0; }

  // ---- apply ----
  const tabDescs = [];
  let ticketResult = { written: [] };

  const report = async (code, why, partial = {}) => {
    err(`FAILED (exit ${code}): ${why}`);
    const by = (s) => ops.map((_, i) => i).filter((i) => st[i].s === s);
    const line = (i) => `  ${summary[i]}${st[i].detail ? ': ' + st[i].detail : ''}`;
    const landed = by('landed');
    const mism = by('mismatch');
    const part = [...by('partial'), ...by('unknown')].sort((a, b) => a - b);
    const not = by('not');
    err(`Landed (${landed.length}):\n${landed.map(line).join('\n') || '  (none)'}`);
    if (mism.length) err(`Landed but FAILED VERIFICATION (${mism.length}):\n${mism.map(line).join('\n')}`);
    if (part.length) err(`Partial or unknown outcome (${part.length}):\n${part.map(line).join('\n')}`);
    err(`Not landed (${not.length}):\n${not.map(line).join('\n') || '  (none)'}`);
    if (partial.inserted && partial.inserted.length) err(`Inserted handles: ${partial.inserted.join(', ')}`);
    const ids = (a) => a.join(',') || 'none';
    try {
      await tabs.log(client, 'apply', 'error', `${batch.batch_id}: ${why} | landed ${ids(landed)} | verify-failed ${ids(mism)} | partial-or-unknown ${ids(part)}`, logOpts());
    } catch (e) { err(`could not write SystemLog error row: ${e.message}`); }
    if (landed.length || mism.length || part.length) {
      try { await tabs.setConfig(client, 'recompute_requested', true); } catch (e) { err(`could not set recompute_requested: ${e.message}`); }
    }
    writeRemainder();
    return code;
  };

  // Which ticket ops a failed commit left landed, partly landed (some fields) or unknown.
  const outcomeFromError = (e) => {
    const done = new Set((e.written || []).map((w) => `${w.handle}|${w.column}`));
    const unk = new Set((e.unknownWrites || []).map((w) => `${w.handle}|${w.column}`));
    ops.forEach((op, i) => {
      if (op.op === 'insert') { if (e.structuralApplied) st[i] = { s: 'landed' }; return; }
      if (!TICKET_OPS.has(op.op)) return;
      const h = opHandle(op);
      const fields = opFields(op);
      const L = fields.filter((f) => done.has(`${h}|${f}`));
      const U = fields.filter((f) => !done.has(`${h}|${f}`) && unk.has(`${h}|${f}`));
      if (L.length === fields.length) { st[i] = op.op === 'rename' ? { s: 'partial', detail: 'Tickets renamed; PriorityList/Exclude not renamed' } : { s: 'landed' }; return; }
      if (!L.length && !U.length) return;
      const N = fields.filter((f) => !L.includes(f) && !U.includes(f));
      const parts = [];
      if (L.length) parts.push(`landed: ${L.join(', ')}`);
      if (U.length) parts.push(`outcome unknown: ${U.join(', ')}`);
      if (N.length) parts.push(`not written: ${N.join(', ')}`);
      st[i] = { s: L.length ? 'partial' : 'unknown', detail: parts.join('; ') };
    });
  };
  const insertsUnknown = (detail) => insertOps.forEach((i) => { st[i] = { s: 'unknown', detail }; });

  if (ticketPlan.length) {
    try {
      ticketResult = await T.commit(client, ticketPlan);
    } catch (e) {
      if (e.structuralUnknown) {
        // R17: the insert may or may not have landed. Look, never blindly repeat it.
        const wanted = insertOps.map((i) => S.normHandle(ops[i].ticket.handle));
        let idx;
        try { idx = await T.freshIndex(client); } catch (e2) {
          insertsUnknown('structural call failed and the re-check read failed');
          return report(3, `insert outcome unknown (${e.message}) and re-check failed (${e2.message})`);
        }
        const present = wanted.filter((h) => idx.has(h));
        if (present.length === wanted.length) {
          insertOps.forEach((i) => { st[i] = { s: 'landed' }; });
          try { ticketResult = await T.commit(client, ticketPlan.filter((p) => p.a1)); } catch (e3) {
            outcomeFromError(e3);
            return report(3, `insert landed, later write failed: ${e3.message}`, { inserted: wanted });
          }
          out('# insert had landed despite the error; not repeated');
        } else if (!present.length) {
          try { ticketResult = await T.commit(client, ticketPlan); } catch (e3) {
            if (e3.structuralUnknown) insertsUnknown('retry of the insert also failed after being sent');
            outcomeFromError(e3);
            return report(3, `insert retry failed: ${e3.message}`, { inserted: e3.structuralApplied ? wanted : [] });
          }
          out('# insert had not landed; retried once');
        } else {
          insertOps.forEach((i) => { if (present.includes(S.normHandle(ops[i].ticket.handle))) st[i] = { s: 'landed' }; });
          return report(3, `insert partly landed: ${present.join(', ')} exist, ${wanted.filter((h) => !idx.has(h)).join(', ')} do not; not repeating`, { inserted: present });
        }
      } else {
        outcomeFromError(e);
        return report(3, `${e.name}: ${e.message}`, { inserted: e.inserted });
      }
    }
    // A rename is only landed once its PriorityList/Exclude part has run too (in the tab-op loop below).
    ops.forEach((op, i) => {
      if (!TICKET_OPS.has(op.op)) return;
      st[i] = op.op === 'rename' ? { s: 'partial', detail: 'Tickets renamed; PriorityList/Exclude not renamed (an earlier op failed)' } : { s: 'landed' };
    });
  }

  // Tab ops, in order. The first failure stops the rest. A structural call or values write that failed after
  // being sent has an unknown outcome; a refusal (TabError) or a 4xx did not write.
  const sentUnknown = (e) => e.structuralUnknown || e.writeUnknown;
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (!TAB_OPS.has(op.op)) continue;
    if (op.op === 'rename') {
      const done = [];
      for (const tab of renameTabs) {
        try {
          const r = await tabs.replaceHandle(client, tab, op.from, op.to);
          tabDescs.push(...r.rows.map((d) => ({ ...d, op: i })));
          if (r.changed) done.push(`${tab} renamed`);
        } catch (e) {
          st[i] = { s: 'partial', detail: `Tickets renamed; ${done.length ? done.join('; ') + '; ' : ''}${tab} ${sentUnknown(e) ? 'outcome unknown' : 'not renamed'} (${e.message})` };
          return report(3, `${summary[i]}: ${tab}: ${e.name}: ${e.message}`);
        }
      }
      st[i] = { s: 'landed' };
      continue;
    }
    try {
      let r;
      if (op.op === 'exclude') r = await tabs.addExclusion(client, op.handle, op.reason, { now: now() });
      else if (op.op === 'exclude_fix') r = await tabs.replaceHandle(client, 'Exclude', op.from, op.to, { requireFrom: true });
      else if (op.op === 'priority_list') {
        const stamp = dublinStamp(now());
        r = await tabs.replaceAll(client, 'PriorityList', op.rows.map((x) => ({ rank: x.rank, handle: S.normHandle(x.handle), cat: x.cat, why: x.why, updated_at: stamp })));
      } else if (op.op === 'daily_counts') {
        // partial is written only when the op carries it: an upsert that always sent it would blank an existing value.
        r = await tabs.upsert(client, 'DailyCounts', ['date', 'source'], {
          date: op.date, welcome_dms: op.welcome_dms, killshots: op.killshots, call_bookings: op.call_bookings, source: op.source, computed_at: dublinStamp(now()),
          ...(op.partial ? { partial: op.partial } : {}),
        });
      } else if (op.op === 'posts') {
        // Phase 8: one read of Posts, one write; null clears a metric Meta refused for that media type.
        const rows = op.rows.map((x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, v == null ? '' : v])));
        // thumb (2026-12-10) is a later column: a sheet not provisioned for it still takes the numbers (nothing is written
        // before the header check, so the retry is safe).
        // video (S, 2026-12-10) likewise: the missing later columns are dropped and the rest written.
        try { r = await tabs.upsertMany(client, 'Posts', 'post_id', rows); }
        catch (e) {
          const later = ['thumb', 'video'];
          if (!(e && Array.isArray(e.columns) && e.columns.length && e.columns.every((c) => later.includes(c)))) throw e;
          r = await tabs.upsertMany(client, 'Posts', 'post_id', rows.map((x) => Object.fromEntries(Object.entries(x).filter(([k]) => !e.columns.includes(k)))));
        }
      } else if (op.op === 'weekly') {
        // One row per (week_start, section): a re-run for the same week replaces the text.
        const stamp = dublinStamp(now());
        const descs = [];
        for (const section of WEEKLY_SECTIONS) {
          const u = await tabs.upsert(client, 'Weekly', ['week_start', 'section'], { week_start: op.week_start, week_end: op.week_end, section, body_md: op.sections[section], generated_at: stamp });
          descs.push(...u.rows);
        }
        r = { rows: descs };
      } else if (op.op === 'outbox') {
        const x = op.row;
        r = await tabs.appendRows(client, 'Outbox', [{
          outbox_id: x.outbox_id.trim(), created_at: dublinStamp(now()), kind: x.kind, recipient: x.recipient, body: x.body, status: x.status, approved_by: x.approved_by || '',
        }], { header: headers.get('Outbox') });
      } else if (op.op === 'outbox_cancel') {
        const id = op.outbox_id.trim();
        // Re-read right before the write: the status may have moved since planning (the sender flips rows to sending).
        const cur = await tabs.readTab(client, 'Outbox');
        const hit = cur.rows.filter((x) => T.str(x[cur.header.indexOf('outbox_id')]).trim() === id);
        if (hit.length !== 1) throw new tabs.TabError(`outbox_cancel: Outbox has ${hit.length} rows with outbox_id ${id}; nothing written`);
        const have = T.str(hit[0][cur.header.indexOf('status')]);
        if (have !== op.expect_status) throw new T.Conflict(`outbox_cancel ${id}: status is "${have}", expected "${op.expect_status}"; nothing written`);
        r = await tabs.upsert(client, 'Outbox', ['outbox_id'], { outbox_id: id, status: 'cancelled' }, { mustExist: true });
      } else if (op.op === 'sends_review') {
        r = await tabs.upsert(client, 'Sends', ['send_id'], {
          send_id: op.send_id.trim(), match: op.decision === 'reject' ? 'rejected' : 'partial', reviewed_by: op.by.trim(),
        }, { mustExist: true });
      } else if (op.op === 'templates') {
        const stamp = dublinStamp(now());
        const rs = [];
        const landedIds = [];
        for (const x of op.rows) {
          const obj = { template_id: x.template_id.trim(), kind: x.kind, post_id: x.post_id || '', msg_1: x.msg_1, msg_2: x.msg_2, msg_3: x.msg_3 || '', active: x.active };
          try {
            const { hits } = await tabs.findKeyRows(client, 'Templates', ['template_id'], obj);
            // created_at / created_by belong to the insert; an update leaves both as they are.
            if (!hits.length) { obj.created_at = stamp; obj.created_by = x.created_by.trim(); }
            const u = await tabs.upsert(client, 'Templates', ['template_id'], obj);
            tabDescs.push(...u.rows.map((d) => ({ ...d, op: i })));
            landedIds.push(obj.template_id);
          } catch (e) {
            if (landedIds.length) {
              const left = op.rows.map((y) => y.template_id.trim()).filter((id) => !landedIds.includes(id));
              e.partialDetail = `rows landed: ${landedIds.join(', ')}; ${left.join(', ')} ${sentUnknown(e) ? 'outcome unknown' : 'not written'} (${e.message})`;
            }
            throw e;
          }
        }
        r = { rows: [] };
      } else {
        r = await tabs.appendRows(client, 'Sends', op.rows.map((x) => ({ ...x, handle: S.normHandle(x.handle), sent_at: S.normDate(x.sent_at) })), { header: headers.get('Sends') });
      }
      tabDescs.push(...r.rows.map((d) => ({ ...d, op: i })));
      st[i] = { s: 'landed' };
    } catch (e) {
      if (e.partialDetail) st[i] = { s: 'partial', detail: e.partialDetail };
      else st[i] = sentUnknown(e) ? { s: 'unknown', detail: `write was sent and failed, outcome unknown (${e.message})` } : { s: 'not' };
      return report(3, `${summary[i]}: ${e.name}: ${e.message}`);
    }
  }

  // Verify everything that was written; flag the op that owns each mismatched cell.
  try {
    // Inserts are verified against the values planInsert prepared (typed and normalised), not the raw JSON.
    const expected = [...ticketResult.written, ...insertExpected];
    const v1 = await T.verify(client, expected, { index: ticketResult.index });
    const v2 = await tabs.verifyRows(client, tabDescs);
    if (!v1.ok || !v2.ok) {
      const flag = (i, d) => { st[i] = { s: 'mismatch', detail: st[i].detail ? `${st[i].detail}; ${d}` : d }; };
      const m = [];
      for (const x of v1.mismatches) {
        const d = `${x.handle}.${x.column} expected "${x.expected}" got "${x.actual}"`;
        m.push(d);
        ops.forEach((op, i) => {
          if (!TICKET_OPS.has(op.op) || opHandle(op) !== x.handle) return;
          if (op.op === 'insert' || opFields(op).includes(x.column)) flag(i, d);
        });
      }
      for (const x of v2.mismatches) {
        const d = x.text || `${x.tab}: no row with ${x.expected}`;
        m.push(d);
        flag(x.op, d);
      }
      return report(3, `verify mismatch: ${m.join('; ')}`);
    }
    const t = now();
    await tabs.log(client, 'apply', 'ok', `${batch.batch_id} ${ops.length} ops`, logOpts(t));
    await tabs.setConfig(client, 'recompute_requested', true);
    out(`# SystemLog "apply ok" row written at ${dublinStamp(t)} (Dublin); recompute_requested=TRUE. Wait for a newer "recompute ok" row before reading post-recompute data.`);
  } catch (e) {
    return report(3, `verify/finalise failed: ${e.name}: ${e.message}`);
  }
  out(`# OK: ${ops.length} ops applied and verified`);
  return 0;
}

if (require.main === module) {
  run(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e.message); process.exit(3); });
}

module.exports = { run, precheck, priorApply, batchStamp, parseArgs, remainderPath };
