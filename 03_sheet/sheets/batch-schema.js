// Validates a batch JSON object. Returns an array of error strings (empty = valid).
const crypto = require('node:crypto');
const S = require('./schema');
const templateRules = require('../../02_match/templates/rules.js');

const CATS = ['booked', 'talks', 'stalled_by_us'];
const OPS = ['update', 'note', 'insert', 'rename', 'exclude', 'exclude_fix', 'priority_list', 'daily_counts', 'sends', 'templates', 'sends_review', 'outbox', 'outbox_cancel', 'weekly', 'posts'];
// Phase 8 post numbers: the only Posts columns a posts op may write (topic_tag, hook_type, template_id stay human-owned).
const POSTS_COLS = ['post_id', 'shortcode', 'permalink', 'posted_at', 'media_type', 'caption', 'reach', 'views', 'likes', 'comments', 'saves', 'shares', 'follows', 'metrics_updated_at', 'thumb', 'video'];
const POSTS_NUMS = ['reach', 'views', 'likes', 'comments', 'saves', 'shares', 'follows'];
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';
const OUTBOX_CANCELLABLE = ['pending', 'approved', 'failed', 'check'];
const COUNTS = ['welcome_dms', 'killshots', 'call_bookings'];
const WEEKLY_SECTIONS = ['script', 'on_screen', 'figures'];
const WEEKLY_MAX_CHARS = 45000;

// BOOL/NUM/DATE Tickets columns: the same rule tickets.prepareField applies (schema.coerceTyped).
function typedFields(obj, where, e, opts) {
  if (!isObj(obj)) return;
  for (const [k, v] of Object.entries(obj)) {
    const t = S.coerceTyped(k, v, opts);
    if (t.error) e.push(`${where}: ${t.error}`);
  }
}

const optStr = (v) => v === undefined || typeof v === 'string';
const blank = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
const TEMPLATE_COLS = ['template_id', 'kind', 'post_id', 'msg_1', 'msg_2', 'msg_3', 'active', 'created_by'];

function validateOp(op, p, e, seen) {
  const need = (cond, msg) => { if (!cond) e.push(`${p}: ${msg}`); };
  switch (op.op) {
    case 'update':
      need(nonEmpty(op.handle), 'missing handle');
      need(isObj(op.fields) && Object.keys(op.fields).length > 0, 'fields must be a non-empty object');
      need(op.expect === undefined || isObj(op.expect), 'expect must be an object');
      typedFields(op.fields, `${p}.fields`, e);
      typedFields(op.expect, `${p}.expect`, e, { expect: true });
      break;
    case 'note':
      need(nonEmpty(op.handle), 'missing handle');
      need(nonEmpty(op.text), 'text must be a non-empty string');
      break;
    case 'insert':
      need(isObj(op.ticket), 'ticket must be an object');
      if (isObj(op.ticket)) need(nonEmpty(op.ticket.handle), 'ticket.handle is missing');
      typedFields(op.ticket, `${p}.ticket`, e);
      break;
    case 'rename':
    case 'exclude_fix':
      need(nonEmpty(op.from), 'missing from');
      need(nonEmpty(op.to), 'missing to');
      if (nonEmpty(op.from) && nonEmpty(op.to)) need(S.normHandle(op.from) !== S.normHandle(op.to), 'from and to are the same handle');
      if (op.op === 'rename') {
        need(op.expect === undefined || isObj(op.expect), 'expect must be an object');
        typedFields(op.expect, `${p}.expect`, e, { expect: true });
      } else need(op.expect === undefined, 'exclude_fix takes no expect');
      break;
    case 'exclude':
      need(nonEmpty(op.handle), 'missing handle');
      need(S.ALLOWED.exclude_reason.includes(op.reason), `reason "${op.reason}" must be one of ${S.ALLOWED.exclude_reason.join('|')}`);
      break;
    case 'priority_list':
      if (!Array.isArray(op.rows)) { e.push(`${p}: rows must be an array`); break; }
      // The op replaces the whole list, so an empty list would wipe the Priority tab.
      if (!op.rows.length) e.push(`${p}: rows must hold at least one row (an empty list would wipe the Priority tab)`);
      {
        const handles = new Map();
        const ranks = new Map();
        op.rows.forEach((r, i) => {
          if (!isObj(r)) return;
          const h = S.normHandle(r.handle);
          if (h && handles.has(h)) e.push(`${p}.rows[${i}]: duplicate handle "${h}" (also rows[${handles.get(h)}])`);
          else if (h) handles.set(h, i);
          if (typeof r.rank === 'number' && ranks.has(r.rank)) e.push(`${p}.rows[${i}]: duplicate rank ${r.rank} (also rows[${ranks.get(r.rank)}])`);
          else if (typeof r.rank === 'number') ranks.set(r.rank, i);
        });
      }
      op.rows.forEach((r, i) => {
        const q = `${p}.rows[${i}]`;
        if (!isObj(r)) { e.push(`${q}: must be an object`); return; }
        if (!(typeof r.rank === 'number' && Number.isFinite(r.rank))) e.push(`${q}: rank must be a number`);
        if (!nonEmpty(r.handle)) e.push(`${q}: missing handle`);
        if (!CATS.includes(r.cat)) e.push(`${q}: cat "${r.cat}" must be one of ${CATS.join('|')}`);
        if (typeof r.why !== 'string') e.push(`${q}: why must be a string`);
      });
      break;
    case 'daily_counts':
      need(typeof op.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(op.date), 'date must be yyyy-MM-dd');
      need(nonEmpty(op.source), 'missing source');
      for (const c of COUNTS) need(Number.isInteger(op[c]) && op[c] >= 0, `${c} must be a non-negative integer`);
      need(op.partial === undefined || ['yes', 'no', ''].includes(op.partial), `partial "${op.partial}" must be yes, no or blank`);
      break;
    case 'weekly': {
      // The week's Loom script (Phase 7): one row per section in the Weekly tab, replaced on a re-run.
      const ymd = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
      const dow = (v) => new Date(Date.parse(v + 'T12:00:00Z')).getUTCDay();
      const plus6 = (v) => { const d = new Date(Date.parse(v + 'T00:00:00Z')); d.setUTCDate(d.getUTCDate() + 6); return d.toISOString().slice(0, 10); };
      need(ymd(op.week_start) && dow(op.week_start) === 5, 'week_start must be a Friday (yyyy-MM-dd)');
      need(ymd(op.week_start) && op.week_end === plus6(op.week_start), 'week_end must be week_start + 6 days (the Thursday)');
      if (!isObj(op.sections)) { e.push(`${p}: sections must be an object`); break; }
      for (const k of WEEKLY_SECTIONS) {
        const v = op.sections[k];
        need(typeof v === 'string', `sections.${k} must be a string`);
        need(typeof v !== 'string' || v.length <= WEEKLY_MAX_CHARS, `sections.${k} is over 45,000 characters (a Sheet cell holds 50,000)`);
      }
      break;
    }
    case 'posts': {
      if (!Array.isArray(op.rows) || !op.rows.length) { e.push(`${p}: rows must be a non-empty array`); break; }
      const ids = new Set();
      op.rows.forEach((r, i) => {
        const q = `${p}.rows[${i}]`;
        if (!isObj(r)) { e.push(`${q}: must be an object`); return; }
        for (const k of Object.keys(r)) if (!POSTS_COLS.includes(k)) e.push(`${q}: column "${k}" is not written by a posts op`);
        if (typeof r.post_id !== 'string' || !/^\d+$/.test(r.post_id)) e.push(`${q}: post_id must be the numeric media id as a string`);
        else if (ids.has(r.post_id)) e.push(`${q}: post_id ${r.post_id} appears twice`);
        else ids.add(r.post_id);
        for (const k of POSTS_NUMS) if (r[k] !== undefined && r[k] !== null && !(Number.isInteger(r[k]) && r[k] >= 0)) e.push(`${q}: ${k} must be a non-negative integer or null`);
      });
      break;
    }
    case 'sends':
      if (!Array.isArray(op.rows)) { e.push(`${p}: rows must be an array`); break; }
      op.rows.forEach((r, i) => {
        const q = `${p}.rows[${i}]`;
        if (!isObj(r)) { e.push(`${q}: must be an object`); return; }
        for (const k of ['send_id', 'handle', 'template_id', 'source']) if (!nonEmpty(r[k])) e.push(`${q}: missing ${k}`);
        for (const k of ['send_id', 'template_id']) if (nonEmpty(r[k]) && r[k] !== r[k].trim()) e.push(`${q}: ${k} has surrounding whitespace`);
        if (!S.normDate(r.sent_at)) e.push(`${q}: sent_at must be "yyyy-MM-dd" or "yyyy-MM-dd HH:mm[:ss]" (Dublin), not ${JSON.stringify(r.sent_at)}`);
        if (!S.ALLOWED.template_kind.includes(r.kind)) e.push(`${q}: kind "${r.kind}" must be one of ${S.ALLOWED.template_kind.join('|')}`);
        if (!S.ALLOWED.send_match.includes(r.match)) e.push(`${q}: match "${r.match}" must be one of ${S.ALLOWED.send_match.join('|')}`);
        if (nonEmpty(r.source) && !S.ALLOWED.send_source.includes(r.source)) e.push(`${q}: source "${r.source}" must be one of ${S.ALLOWED.send_source.join('|')}`);
        for (const k of ['post_id', 'reviewed_by', 'worker']) if (!optStr(r[k])) e.push(`${q}: ${k} must be a string`);
        if (r.kind === 'welcome' && !blank(r.post_id)) e.push(`${q}: a welcome send must have a blank post_id`);
        const bad = Object.keys(r).filter((k) => !S.NEW_TABS.Sends.includes(k));
        if (bad.length) e.push(`${q}: unknown Sends column(s) ${bad.join(', ')}`);
        if (nonEmpty(r.send_id)) {
          const id = r.send_id.trim();
          if (seen.sends.has(id)) e.push(`${q}: duplicate send_id "${id}" (also ${seen.sends.get(id)})`);
          else seen.sends.set(id, q);
        }
      });
      break;
    case 'templates':
      if (!Array.isArray(op.rows)) { e.push(`${p}: rows must be an array`); break; }
      if (!op.rows.length) e.push(`${p}: rows must hold at least one row`);
      op.rows.forEach((r, i) => {
        const q = `${p}.rows[${i}]`;
        if (!isObj(r)) { e.push(`${q}: must be an object`); return; }
        if (!nonEmpty(r.template_id)) e.push(`${q}: missing template_id`);
        else if (r.template_id !== r.template_id.trim()) e.push(`${q}: template_id has surrounding whitespace`);
        if (!S.ALLOWED.template_kind.includes(r.kind)) e.push(`${q}: kind "${r.kind}" must be one of ${S.ALLOWED.template_kind.join('|')}`);
        if (typeof r.active !== 'boolean') e.push(`${q}: active must be a JSON boolean (true/false)`);
        if (!nonEmpty(r.created_by)) e.push(`${q}: missing created_by`);
        if (!optStr(r.post_id)) e.push(`${q}: post_id must be a string`);
        // Message rules: the one copy in 02_match/templates/rules.js (also used by the dashboard's template editing).
        for (const m of templateRules.messageErrors(r)) e.push(`${q}: ${m}`);
        if (r.kind === 'welcome' && !blank(r.post_id)) e.push(`${q}: a welcome template must have a blank post_id`);
        const bad = Object.keys(r).filter((k) => !TEMPLATE_COLS.includes(k));
        if (bad.length) e.push(`${q}: unknown template column(s) ${bad.join(', ')}${bad.includes('created_at') ? ' (created_at is set by apply)' : ''}`);
        if (nonEmpty(r.template_id)) {
          const id = r.template_id.trim();
          if (seen.templates.has(id)) e.push(`${q}: duplicate template_id "${id}" (also ${seen.templates.get(id)})`);
          else seen.templates.set(id, q);
        }
      });
      break;
    case 'sends_review':
      need(nonEmpty(op.send_id), 'missing send_id');
      if (nonEmpty(op.send_id)) need(op.send_id === op.send_id.trim(), 'send_id has surrounding whitespace');
      need(op.decision === 'confirm' || op.decision === 'reject', `decision "${op.decision}" must be confirm|reject`);
      need(nonEmpty(op.by), 'missing by');
      if (nonEmpty(op.send_id)) {
        const id = op.send_id.trim();
        if (seen.reviews.has(id)) e.push(`${p}: duplicate sends_review for send_id "${id}" (also ${seen.reviews.get(id)})`);
        else seen.reviews.set(id, p);
      }
      break;
    case 'outbox': {
      const r = op.row;
      if (!isObj(r)) { e.push(`${p}: row must be an object`); break; }
      for (const k of ['outbox_id', 'body']) need(nonEmpty(r[k]), `row.${k} must be a non-empty string`);
      if (nonEmpty(r.outbox_id)) need(r.outbox_id === r.outbox_id.trim(), 'row.outbox_id has surrounding whitespace');
      need(S.OUTBOX_KINDS.includes(r.kind), `row.kind "${r.kind}" must be one of ${S.OUTBOX_KINDS.join('|')}`);
      need(S.OUTBOX_RECIPIENTS.includes(r.recipient), `row.recipient "${r.recipient}" must be one of ${S.OUTBOX_RECIPIENTS.join('|')}`);
      need(r.status === 'pending' || r.status === 'approved', `row.status "${r.status}" must be pending or approved`);
      if (r.status === 'approved') need(r.approved_by === 'auto', 'row.approved_by must be "auto" when status is approved');
      else need(r.approved_by === undefined || r.approved_by === '', 'row.approved_by is only for status approved');
      const bad = Object.keys(r).filter((k) => !['outbox_id', 'kind', 'recipient', 'body', 'status', 'approved_by'].includes(k));
      need(!bad.length, `unknown outbox row field(s) ${bad.join(', ')} (created_at is set by apply)`);
      if (nonEmpty(r.outbox_id)) {
        const id = r.outbox_id.trim();
        if (seen.outbox.has(id)) e.push(`${p}: duplicate outbox_id "${id}" (also ${seen.outbox.get(id)})`);
        else seen.outbox.set(id, p);
      }
      break;
    }
    case 'outbox_cancel':
      need(nonEmpty(op.outbox_id), 'missing outbox_id');
      need(OUTBOX_CANCELLABLE.includes(op.expect_status), `expect_status "${op.expect_status}" must be one of ${OUTBOX_CANCELLABLE.join('|')}`);
      break;
    default:
  }
}

// I2: the Sends tab as a match.js batch saw it at plan time, review state included, so a sends_review landing
// between plan and apply also makes the batch stale. rows: [{send_id, match, reviewed_by}] (rows with a blank
// send_id are skipped). sha1 of the sorted "send_id|match|reviewed_by" lines (each value trimmed) joined with a
// newline, first 16 hex. match.js (plan) and apply.js (apply) both call this; apply refuses a batch that differs.
// Booleans are spelled the way Sheets shows them (TRUE/FALSE) so the plan side (String(v)) and the apply side (T.str) agree.
const cellText = (v) => (v == null ? '' : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : String(v).trim());
function sendsFingerprint(rows) {
  const list = rows
    .filter((r) => cellText(r.send_id) !== '')
    .map((r) => `${cellText(r.send_id)}|${cellText(r.match)}|${cellText(r.reviewed_by)}`)
    .sort();
  return crypto.createHash('sha1').update(list.join('\n')).digest('hex').slice(0, 16);
}

function validateBatch(json) {
  const e = [];
  if (!isObj(json)) return ['batch must be a JSON object'];
  if (!nonEmpty(json.batch_id)) e.push('batch_id must be a non-empty string');
  if (json.expect_sends !== undefined) {
    const x = json.expect_sends;
    if (!isObj(x) || !(Number.isInteger(x.rows) && x.rows >= 0) || !(typeof x.hash === 'string' && /^[0-9a-f]{16}$/.test(x.hash))) {
      e.push('expect_sends must be {rows: a non-negative integer, hash: 16 lowercase hex characters}');
    }
  }
  if (!Array.isArray(json.ops) || !json.ops.length) { e.push('ops must be a non-empty array'); return e; }
  const seen = { sends: new Map(), templates: new Map(), reviews: new Map(), outbox: new Map() };
  json.ops.forEach((op, i) => {
    const p = `ops[${i}]`;
    if (!isObj(op)) { e.push(`${p}: must be an object`); return; }
    if (!OPS.includes(op.op)) { e.push(`${p}: unknown op "${op.op}" (allowed: ${OPS.join(', ')})`); return; }
    validateOp(op, p, e, seen);
  });
  return e;
}

module.exports = { validateBatch, sendsFingerprint, OPS, CATS, WEEKLY_SECTIONS, POSTS_COLS };
