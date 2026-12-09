'use strict';
// Groups the coach's outbound DMs into "sequences": consecutive outbound messages to one lead with no inbound
// between them and at most 10 minutes between members. The matcher classifies each sequence.
const fs = require('fs');
const path = require('path');
const { readMessages } = require('../../_tools/cli/transcript-tool.js');
const { dublinDate } = require('../../03_sheet/sheets/time.js');
const { normalize } = require('./similarity.js');

const GAP_MS = 600000;
const OUTBOUND = 'Coach';

// Instagram's own lowercase bracketed stand-ins, e.g. "[liked a message]". Case-sensitive on purpose: real
// outbound text such as "[Link]" or "[PHOTO 1]" must not be skipped.
function isPlaceholder(text) {
  return /^\[[a-z_\/ ]+\]$/.test(String(text || '').trim());
}

// System notice that a send was refused. Matched on wording, case-insensitively.
function isBlockedNotice(text) {
  return /can.t receive|couldn.t be sent|not delivered|don.t allow new message/i.test(String(text || ''));
}

function buildSequences(handle, messages) {
  const rows = (messages || []).map((m, i) => ({ m, i, ts: Date.parse(m.ts) })).filter((r) => !isNaN(r.ts));
  rows.sort((a, b) => a.ts - b.ts || a.i - b.i);

  const seen = new Set();
  const displayName = ((messages || []).find((m) => m && m.display_name) || {}).display_name || '';
  const seqs = [];
  let cur = null;

  for (const { m, ts } of rows) {
    const norm = normalize(m.text);
    const key = `${m.sender}|${ts}|${norm || m.text}`;
    if (seen.has(key)) continue;
    seen.add(key);

    if (m.sender !== OUTBOUND) { cur = null; continue; }
    if (isBlockedNotice(m.text)) {
      if (cur && ts - cur.endTs <= GAP_MS) cur.blocked = true;
      continue;
    }
    if (isPlaceholder(m.text) || norm === '') continue;

    const member = { text: m.text, ts, post: m.post || '' };
    if (cur && ts - cur.endTs <= GAP_MS) {
      cur.msgs.push(member);
      cur.endTs = ts;
    } else {
      cur = {
        handle, display_name: displayName, startTs: ts, endTs: ts, day: dublinDate(new Date(ts)),
        msgs: [member], blocked: false, label: member.post,
      };
      seqs.push(cur);
    }
  }
  return seqs;
}

function loadSequences({ root, days }) {
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (e) { return []; }
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const msgs = readMessages(e.name, { root });
    if (!msgs.length) continue;
    for (const s of buildSequences(e.name, msgs)) if (days.has(s.day)) out.push(s);
  }
  return out;
}

module.exports = { buildSequences, loadSequences, isPlaceholder, isBlockedNotice };
