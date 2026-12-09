'use strict';
// The one copy of the template message rules (Phase 4 `templates` batch, and the dashboard's Templates editing in
// Phase 6b): messages 1 and 2 required, 3 optional (a Welcome has exactly 2), at most one bare NAME per message and
// never a bracketed {name} / [name] / <name>. Pure: no fs, no network (the dashboard Worker bundles it).

const BRACKETED_NAME = /[{[<]\s*name\s*[}\]>]/i;
const BARE_NAME = /(?<![A-Za-z0-9_])NAME(?![A-Za-z0-9_])/g;
const MSG_KEYS = ['msg_1', 'msg_2', 'msg_3'];
const MAX_MSG = 1000;
const MAX_ID = 80;

const blank = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';

// row: {kind, msg_1, msg_2, msg_3} -> list of problems, each prefixed with the column, e.g. 'msg_2 must be a
// non-empty string'. `maxLen` (the dashboard) also caps each message's length.
function messageErrors(row, { maxLen } = {}) {
  const e = [];
  for (const k of MSG_KEYS) {
    const v = row[k];
    if (k === 'msg_3' ? !(blank(v) || typeof v === 'string') : !nonEmpty(v)) {
      e.push(`${k} ${k === 'msg_3' ? 'must be a string' : 'must be a non-empty string'}`);
      continue;
    }
    if (typeof v !== 'string') continue;
    if (BRACKETED_NAME.test(v)) e.push(`${k} has a bracketed name placeholder; use bare NAME`);
    else if ((v.match(BARE_NAME) || []).length > 1) e.push(`${k} has more than one NAME (at most one per message)`);
    if (maxLen && v.length > maxLen) e.push(`${k} is longer than ${maxLen} characters`);
  }
  if (row.kind === 'welcome' && !blank(row.msg_3)) e.push('a welcome template has exactly msg_1 and msg_2 (msg_3 must be blank)');
  return e;
}

// A template name for a new template: trimmed, 3-80 characters, not already used (case-insensitive).
function idErrors(id, existingIds = []) {
  const e = [];
  if (!nonEmpty(id)) return ['the name is missing'];
  if (id !== id.trim()) e.push('the name has spaces at the start or end');
  if (id.trim().length < 3 || id.trim().length > MAX_ID) e.push(`the name must be 3 to ${MAX_ID} characters`);
  const low = id.trim().toLowerCase();
  if (existingIds.some((x) => String(x || '').trim().toLowerCase() === low)) e.push('a template with this name already exists');
  return e;
}

module.exports = { messageErrors, idErrors, BRACKETED_NAME, BARE_NAME, MSG_KEYS, MAX_MSG, MAX_ID };
