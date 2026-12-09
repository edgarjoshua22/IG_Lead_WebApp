'use strict';
// Shared fail-closed exclusion filter (Phase 3 rule 12a.1). One function for every consumer.
// Rule order, with reasons: exclude_tab, client, dnc, she_follows, following, male.
// Blank gender does NOT exclude. Any unreadable source (null/undefined input) excludes everything.
const { normHandle } = require('./schema');

const truthy = (v) => v === true || /^\s*true\s*$/i.test(String(v == null ? '' : v));

function cellHandle(r) {
  if (Array.isArray(r)) return r[0];
  if (r && typeof r === 'object') return r.handle;
  return r;
}

// tickets: [{handle, stage, dnc, she_follows_now, gender}] (dnc/she_follows_now: boolean or 'TRUE')
// excludeRows: Exclude tab rows ([handle, reason, ...], objects with .handle, or bare strings)
// followingHandles: Iterable of handles
function build({ tickets, excludeRows, followingHandles } = {}) {
  if (!Array.isArray(tickets) || !Array.isArray(excludeRows) || followingHandles == null || typeof followingHandles[Symbol.iterator] !== 'function') {
    return { isExcluded: () => ({ excluded: true, reason: 'unreadable' }) };
  }
  const exclude = new Set(excludeRows.map((r) => normHandle(cellHandle(r))).filter(Boolean));
  const following = new Set(Array.from(followingHandles, normHandle).filter(Boolean));
  const byHandle = new Map();
  for (const t of tickets) {
    const k = normHandle(t && t.handle);
    if (!k) continue;
    if (!byHandle.has(k)) byHandle.set(k, []);
    byHandle.get(k).push(t);
  }
  function isExcluded(handle) {
    const h = normHandle(handle);
    if (!h) return { excluded: true, reason: 'unreadable' };
    if (exclude.has(h)) return { excluded: true, reason: 'exclude_tab' };
    const rows = byHandle.get(h) || [];
    if (rows.some((t) => /^\s*8-client\s*$/i.test(String(t.stage == null ? '' : t.stage)))) return { excluded: true, reason: 'client' };
    if (rows.some((t) => truthy(t.dnc))) return { excluded: true, reason: 'dnc' };
    if (rows.some((t) => truthy(t.she_follows_now))) return { excluded: true, reason: 'she_follows' };
    if (following.has(h)) return { excluded: true, reason: 'following' };
    if (rows.some((t) => /^\s*m\s*$/i.test(String(t.gender == null ? '' : t.gender)))) return { excluded: true, reason: 'male' };
    return { excluded: false, reason: '' };
  }
  return { isExcluded };
}

module.exports = { build };
