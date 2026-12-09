'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { bubbleMatches, normBubble, isPendingIcon, composerIsEmpty, outgoingBubbles, createWa } = require('../04_whatsapp/whatsapp/wa-web');

test('bubbleMatches ignores CRLF and outer whitespace but not inner text', () => {
  assert.equal(bubbleMatches('a\r\nb', '  a\nb \n'), true);
  assert.equal(bubbleMatches('a b', 'a  b'), true, 'inner whitespace collapses');
  assert.equal(bubbleMatches('hello', 'hellp'), false);
  assert.equal(bubbleMatches('x', ''), false);
});

test('isPendingIcon flags the clock and not the ticks', () => {
  assert.equal(isPendingIcon('msg-time'), true);
  assert.equal(isPendingIcon('Pending'), true);
  assert.equal(isPendingIcon('msg-check'), false);
  assert.equal(isPendingIcon('msg-dblcheck'), false);
  assert.equal(isPendingIcon('Delivered'), false);
  assert.equal(isPendingIcon(undefined), false);
});

test('createWa starts a persistent headed context once and closes it', async () => {
  const calls = [];
  const page = { goto: async (u) => calls.push(['goto', u]) };
  const ctx = { pages: () => [page], newPage: async () => page, close: async () => calls.push(['close']) };
  const playwright = { chromium: { launchPersistentContext: async (dir, o) => { calls.push(['launch', dir, o]); return ctx; } } };
  const wa = createWa({ profileDir: 'X:/p', playwright });
  assert.equal(wa.state(), 'starting');
  await wa.start();
  await wa.start();
  assert.equal(calls.filter((c) => c[0] === 'launch').length, 1);
  assert.deepEqual(calls[0], ['launch', 'X:/p', { headless: false }]);
  assert.deepEqual(await wa.send('353871234567', 'hi'), { ok: false, error: 'not ready (starting)' });
  await wa.close();
  assert.equal(calls.at(-1)[0], 'close');
});

test('composerIsEmpty ignores whitespace and zero-width marks only', () => {
  assert.equal(composerIsEmpty(''), true);
  assert.equal(composerIsEmpty(' \n\u200b'), true);
  assert.equal(composerIsEmpty(null), true);
  assert.equal(composerIsEmpty('left over'), false);
});

test('a closed window reads closed and never ready', async () => {
  const h = {};
  const page = { goto: async () => {}, on: (e, f) => { h['page' + e] = f; }, locator: () => ({ first: () => ({ isVisible: async () => true }) }) };
  const ctx = { pages: () => [page], close: async () => {}, on: (e, f) => { h[e] = f; } };
  const wa = createWa({ profileDir: 'X:/p', playwright: { chromium: { launchPersistentContext: async () => ctx } } });
  await wa.start();
  assert.equal(await wa.refresh(), 'ready');
  h.close();
  assert.equal(wa.state(), 'closed');
  assert.equal(await wa.refresh(), 'closed');
  assert.deepEqual(await wa.send('353871234567', 'hi'), { ok: false, error: 'not ready (closed)' });
});

const BRIEF = [
  "Good morning Coach! Here's your brief for Monday.",
  '',
  '*Needs you today* (2)',
  '• Alpha (@lead_a) - waiting 3 days',
  '• Beta (@lead_b_x) - waiting since today',
  '',
  '*Follow-ups* (1)',
  '• Gamma (@lead_c) - 4 days since your last message',
  '',
  '*Calls*',
  '• Today 09:00 - Delta (@lead_d) \u2014 booked',
].join('\n');
// What WhatsApp Web shows: markers gone, lines as separate spans joined by newlines, extra blank lines.
const RENDERED = BRIEF.replace(/\*/g, '');

test('bubbleMatches confirms a brief-shaped body whose bold markers WhatsApp drops', () => {
  assert.equal(bubbleMatches(BRIEF, RENDERED), true);
  assert.equal(bubbleMatches(BRIEF, RENDERED.replace(/\n\n/g, '\n \n')), true);
  assert.equal(bubbleMatches(BRIEF, RENDERED.replace(/\n/g, '\r\n')), true);
  assert.equal(bubbleMatches(BRIEF, RENDERED.replace('waiting 3 days', 'waiting 4 days')), false);
  assert.equal(normBubble('*a* _b_ ~c~ `d`\n e'), 'a b c d e');
});

test('bubbleMatches accepts a truncated long bubble only from 40 chars, and never a short unrelated one', () => {
  const head = RENDERED.slice(0, 60);
  assert.equal(bubbleMatches(BRIEF, head), true, 'a long enough prefix (Read more)');
  assert.equal(bubbleMatches(BRIEF, RENDERED.slice(0, 39)), false, 'too short to confirm');
  assert.equal(bubbleMatches(BRIEF, 'Good morning Coach!'), false);
  assert.equal(bubbleMatches(BRIEF, head.replace('Coach', 'Coach2')), false);
  assert.equal(bubbleMatches('short body', 'short'), false, 'a short body needs the whole text');
});

test('refresh drops a stale ready or logged-out reading when neither screen shows', async () => {
  let vis = 'ready';
  const loc = (sel) => ({ first: () => ({ isVisible: async () => (vis === 'ready' ? sel === '#pane-side' : vis === 'qr' && sel !== '#pane-side') }) });
  const page = { goto: async () => {}, on: () => {}, locator: loc };
  const ctx = { pages: () => [page], close: async () => {}, on: () => {} };
  const wa = createWa({ profileDir: 'X:/p', playwright: { chromium: { launchPersistentContext: async () => ctx } } });
  await wa.start();
  assert.equal(await wa.refresh(), 'ready');
  vis = 'none';
  assert.equal(await wa.refresh(), 'starting');
  vis = 'qr';
  assert.equal(await wa.refresh(), 'logged-out');
  vis = 'none';
  assert.equal(await wa.refresh(), 'starting');
});

// Shapes seen live on WhatsApp Web 2026-12-02: no .message-out class and no msg-* icons; the meta area carries
// aria-labels ' Sent ' / ' Read '; an incoming bubble has no status label.
test('outgoingBubbles reads the 2026-12 status labels and skips incoming bubbles', () => {
  const raw = [
    { id: 'a', text: 'hello there', labels: ['You:', ' Sent ', 'Forward media'], legacyOut: false, legacyIcon: '' },
    { id: 'b', text: 'their reply', labels: ['React'], legacyOut: false, legacyIcon: '' },
    { id: 'c', text: 'older', labels: [' Read '], legacyOut: false, legacyIcon: '' },
    { id: 'd', text: 'queued', labels: [' Pending '], legacyOut: false, legacyIcon: '' },
  ];
  const out = outgoingBubbles(raw);
  assert.deepEqual(out.map((b) => [b.id, b.icon]), [['a', 'Sent'], ['c', 'Read'], ['d', 'Pending']]);
  assert.equal(isPendingIcon(out[0].icon), false);
  assert.equal(isPendingIcon(out[2].icon), true);
});

test('outgoingBubbles keeps the old .message-out form as a fallback', () => {
  const out = outgoingBubbles([
    { id: 'x', text: 't', labels: [], legacyOut: true, legacyIcon: 'msg-dblcheck' },
    { id: 'y', text: 't', labels: [], legacyOut: false, legacyIcon: 'msg-check' },
  ]);
  assert.deepEqual(out, [{ id: 'x', text: 't', icon: 'msg-dblcheck' }]);
});

test('outgoingBubbles: "Read more" and other longer labels are not a status', () => {
  assert.deepEqual(outgoingBubbles([{ id: 'z', text: 't', labels: ['Read more', 'Sent by you'], legacyOut: false }]), []);
  assert.deepEqual(outgoingBubbles(undefined), []);
});

// Shape seen live 2026-12-02: '• ' lines render as a list (marker dropped from the text) and a long message is cut
// with a trailing '…' before "Read more".
test('bubbleMatches: list bullets dropped by WhatsApp and a truncated "…" tail still match', () => {
  const body = 'Brief for Wednesday.\n\n*Needs you today* (2)\n• Ann (@ann_x) - waiting 1 days\n• Bea (@bea_y) - waiting 2 days\n\n*Calls*\n• Zoom link owed - Cat (@cat_z)';
  const full = 'Brief for Wednesday.\n\n\n\nNeeds you today (2)\n\nAnn (@ann_x) - waiting 1 days\nBea (@bea_y) - waiting 2 days\n\n\n\nCalls\n\nZoom link owed - Cat (@cat_z)';
  assert.equal(bubbleMatches(body, full), true);
  const cut = 'Brief for Wednesday.\n\n\n\nNeeds you today (2)\n\nAnn (@ann_x) - waiting 1 days\nBea (@bea_y) - wa\n…';
  assert.equal(bubbleMatches(body, cut), true);
  assert.equal(bubbleMatches(body, 'Brief for Wednesday.\n\nNeeds you today (2)\n\nAnn (@ann_x) - waiting 9 days\n…'), false);
  assert.equal(bubbleMatches('short body', '…'), false);
});

// A fake ready page for sendNow: `script(n)` says what the n-th poll sees: { composer, dialog } (dialog = its text).
// Once the composer shows, Enter produces one outgoing bubble with the body and a Sent label.
function sendPage(script) {
  let n = 0;
  let sent = '';
  const cur = () => script(n) || {};
  const page = {
    goto: async () => {},
    on: () => {},
    keyboard: { press: async (k) => { if (k === 'Enter') sent = sent || typed; }, insertText: async (t) => { typed += t; } },
    evaluate: async () => (sent ? [{ id: 'b1', text: sent, labels: [' Sent '] }] : []),
    locator: (sel) => ({
      first: () => {
        if (sel === '#pane-side') return { isVisible: async () => true };
        if (sel.startsWith('footer')) return { isVisible: async () => { n++; return !!cur().composer; }, click: async () => {}, innerText: async () => '' };
        return { isVisible: async () => cur().dialog != null, innerText: async () => cur().dialog };
      },
    }),
  };
  let typed = '';
  return page;
}
async function readyWa(page) {
  const ctx = { pages: () => [page], close: async () => {}, on: () => {} };
  const wa = createWa({ profileDir: 'X:/p', playwright: { chromium: { launchPersistentContext: async () => ctx } }, composerMs: 3000, confirmMs: 3000 });
  await wa.start();
  await wa.refresh();
  return wa;
}

test('a "Starting chat" dialog while the page loads is waited out, not read as refused', async () => {
  const wa = await readyWa(sendPage((n) => (n < 3 ? { dialog: 'Starting chat' } : { composer: true })));
  assert.deepEqual(await wa.send('353871234567', 'hello there'), { ok: true });
});

test('the invalid-number dialog is a refusal', async () => {
  const wa = await readyWa(sendPage(() => ({ dialog: 'Phone number shared via url is invalid.\nOK' })));
  assert.deepEqual(await wa.send('353871234567', 'hi'), { ok: false, error: 'chat refused (number not on WhatsApp?)' });
});

test('an unknown dialog that never clears gives "did not open" with its text, numbers masked', async () => {
  const wa = await readyWa(sendPage(() => ({ dialog: 'Something odd\nabout 353871234567' })));
  const r = await wa.send('353871234567', 'hi');
  assert.equal(r.ok, false);
  assert.match(r.error, /^chat did not open \(dialog: Something odd about /);
  assert.doesNotMatch(r.error, /353871234567/);
});

test('no dialog and no composer gives plain "did not open"', async () => {
  const wa = await readyWa(sendPage(() => ({})));
  assert.deepEqual(await wa.send('353871234567', 'hi'), { ok: false, error: 'chat did not open' });
});
