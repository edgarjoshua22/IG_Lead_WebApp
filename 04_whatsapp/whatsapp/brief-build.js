// Pure builder for the 07:00 WhatsApp brief (spec 8.2). No fs, no network, no clock: `now` is passed in.
// The list rules live in today-lists.js, shared with the dashboard Today page; this file only formats them.
const { todayLists } = require('./today-lists');

const MAX = 10;
const WEEKDAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Dublin', weekday: 'long' });

// The lead's own last message as one italic line under her bullet (Edgar 2026-12-09). WhatsApp markers and line
// breaks are taken out so the italics hold; longer than QUOTE chars is cut at a word and ends with "…".
const QUOTE = 80;
function quote(said) {
  let t = String(said || '').replace(/[_*~`]/g, '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  if (t.length > QUOTE) t = `${t.slice(0, QUOTE).replace(/\s+\S*$/, '') || t.slice(0, QUOTE)}…`;
  return `   _“${t}”_`;
}

function section(title, withCount, items, lastMsgs) {
  const lines = [withCount ? `*${title}* (${items.length})` : `*${title}*`];
  if (!items.length) lines.push('None today');
  else {
    items.slice(0, MAX).forEach((i) => {
      lines.push(`• ${i.text}`);
      const q = quote(lastMsgs && lastMsgs[i.handle] && lastMsgs[i.handle].said);
      if (q) lines.push(q);
    });
    if (items.length > MAX) lines.push(`... +${items.length - MAX} more`);
  }
  return lines.join('\n');
}

// actions: latestActions of the Actions tab (Phase 6b): leads Coach marked Done / No leave the brief too.
function buildBrief({ tickets, lastMsgs, isExcluded, now, staleSince, actions } = {}) {
  const { needs, followUps, calls } = todayLists({ tickets, lastMsgs, isExcluded, now, actions });
  const out = [];
  if (staleSince) out.push(`Heads up: this morning's update didn't finish, so this is based on ${staleSince}.`, '');
  out.push(`Good morning Coach! Here's your brief for ${WEEKDAY.format(now)}.`, '');
  out.push(section('Needs you today', true, needs, lastMsgs), '');
  out.push(section('Follow-ups', true, followUps, lastMsgs), '');
  out.push(section('Calls', false, calls, lastMsgs));
  return out.join('\n');
}

module.exports = { buildBrief, quote };
