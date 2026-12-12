'use strict';
// Outbox and Config sheet IO for the WhatsApp service, plus phone-number normalising and masking.
// Writes are keyed by outbox_id (never by row number: rows shift). Numbers never appear in full in errors.
const tabs = require('../../03_sheet/sheets/tabs.js');
const { dublinStamp } = require('../../03_sheet/sheets/time.js');
const { outboxId } = require('./text.js');

const BOOL_KEYS = ['auto_approve_brief', 'auto_approve_outbounds', 'retry_brief_requested', 'auto_end_shift', 'refresh_outbounds_requested'];
const TEXT_KEYS = ['whatsapp_recipient', 'whatsapp_self', 'brief_last_good_at', 'dashboard_url', 'shift_ends'];
const DEFAULT_END_SHIFT_DELAY = 60;
const UNFORMATTED = { valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER' };

// Digits only, or null. Irish forms all become 353 + 9 digits (exactly 12); other +<cc> numbers keep 10-15 digits.
function normalizeNumber(raw) {
  if (raw === null || raw === undefined) return null;
  const isNum = typeof raw === 'number';
  let s = isNum ? (Number.isFinite(raw) ? String(Math.trunc(raw)) : '') : String(raw).trim();
  s = s.replace(/\(0\)/g, '');
  if (!s || /[^\d\s+.()-]/.test(s) || /[()]/.test(s)) return null;
  s = s.replace(/[\s.-]/g, '');
  if (!/^\+?\d+$/.test(s)) return null;
  let d;
  if (s.startsWith('+') || s.startsWith('00')) {
    d = s.startsWith('+') ? s.slice(1) : s.slice(2);
    if (d.startsWith('0')) return null;
    if (d.startsWith('3530')) d = '353' + d.slice(4);
    if (d.startsWith('353')) return d.length === 12 ? d : null;
    return d.length >= 10 && d.length <= 15 ? d : null;
  }
  if (s.startsWith('0')) return s.length === 10 ? '353' + s.slice(1) : null;
  if (s.startsWith('353')) return s.length === 12 ? s : null;
  if (isNum && s.length === 9 && s.startsWith('8')) return '353' + s; // Sheets dropped the leading 0
  return null;
}

function mask(digitsOrRaw) {
  const d = String(digitsOrRaw == null ? '' : digitsOrRaw).replace(/\D/g, '');
  return d.length >= 3 ? '…' + d.slice(-3) : '…';
}

// Normalise or throw an error that carries only the masked tail.
function requireNumber(raw, label) {
  const n = normalizeNumber(raw);
  if (!n) throw new Error(`${label}: not a valid phone number (${mask(raw)})`);
  return n;
}

// Replace anything that looks like a phone number (9+ digits, optional + and single spaces) with its masked form.
function scrub(s) {
  return String(s == null ? '' : s).replace(/\+?\d(?: ?\d){8,}/g, (m) => mask(m));
}

async function loadOutbox(client) {
  const { header, rows } = await tabs.readTab(client, 'Outbox');
  return rows
    .map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] === undefined ? '' : r[i]])))
    .filter((o) => String(o.outbox_id).trim() !== '');
}

async function setOutbox(client, outbox_id, fields) {
  if (!outbox_id) throw new Error('setOutbox: outbox_id required');
  if (fields && Object.prototype.hasOwnProperty.call(fields, 'outbox_id') && fields.outbox_id !== outbox_id) throw new Error('setOutbox: outbox_id cannot be changed');
  return tabs.upsert(client, 'Outbox', ['outbox_id'], { ...fields, outbox_id }, { mustExist: true });
}

async function appendNotice(client, { text, now = new Date() }) {
  const id = outboxId('notice', now);
  await tabs.appendRows(client, 'Outbox', [{
    outbox_id: id, created_at: dublinStamp(now), kind: 'notice', recipient: 'self', body: text,
    status: 'approved', approved_by: 'auto', approved_at: dublinStamp(now),
  }]);
  return id;
}

function parseBool(v) {
  if (v === true) return true;
  if (typeof v === 'string') return v.trim().toUpperCase() === 'TRUE';
  return false;
}

// Kill switch fails closed: paused unless the cell is exactly boolean false or the string FALSE. Missing key = paused.
function parsePaused(v) {
  if (v === false) return false;
  if (typeof v === 'string' && v.trim().toUpperCase() === 'FALSE') return false;
  return true;
}

async function readConfig(client) {
  const g = await client.batchGet(['Config!A:B'], UNFORMATTED);
  const rows = (g.valueRanges[0] && g.valueRanges[0].values) || [];
  const map = new Map();
  for (const r of rows) {
    const k = String(r[0] === undefined ? '' : r[0]).trim();
    if (k && !map.has(k)) map.set(k, r[1] === undefined ? '' : r[1]);
  }
  const out = {};
  for (const k of TEXT_KEYS) out[k] = map.has(k) ? map.get(k) : '';
  for (const k of BOOL_KEYS) out[k] = parseBool(map.get(k));
  out.wa_paused = parsePaused(map.get('wa_paused'));
  out.alerts_enabled = parseBool(map.get('alerts_enabled'));
  out.alert_checked_at = Number(map.get('alert_checked_at')) || 0; // ms, stamped by the Sheet's alertCheck
  const delay = map.get('end_shift_delay_minutes');
  const d = typeof delay === 'number' ? delay : /^\s*\d+\s*$/.test(String(delay == null ? '' : delay)) ? Number(delay) : NaN;
  out.end_shift_delay_minutes = Number.isInteger(d) && d >= 0 ? d : DEFAULT_END_SHIFT_DELAY;
  return out;
}

async function outboxGid(client) {
  return tabs.sheetIdOf(client, 'Outbox');
}

module.exports = { loadOutbox, setOutbox, appendNotice, readConfig, normalizeNumber, requireNumber, mask, scrub, outboxGid };
