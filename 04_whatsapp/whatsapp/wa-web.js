'use strict';
// WhatsApp Web driver: one persistent Playwright window (Edgar's linked WhatsApp), kept open, never relaunched per
// message. No stealth: no fake typing, no user-agent changes. Playwright is injected (tests never launch a browser).
//
// SELECTORS (all unverified until the live smoke test; checked against nothing yet, 2026-11-29). They are the only
// part that can rot when WhatsApp Web changes, so they are all here:
//   ready        #pane-side                                   the chat list exists
//   logged-out   canvas[aria-label], div[data-ref]            the QR code on the login screen
//   composer     footer div[contenteditable="true"][role="textbox"], footer div[contenteditable="true"]
//   invalid      div[role="dialog"], [data-animate-modal-popup] whose text says the number is invalid (English:
//                "Phone number shared via url is invalid."). Any other dialog (the "Starting chat" spinner shown while a
//                slow page resolves the number) is waited out: before 2026-12-04 every dialog counted as refused, which
//                failed good sends on slow loads (12-02 07:01, 12-03 21:02).
//   bubbles      [data-id] rows; text = the outermost span.selectable-text elements (WhatsApp nests them in long,
//                formatted messages, so inner ones would repeat the text). Outgoing and its status (checked live
//                2026-12-02): the aria-label inside [data-testid="msg-meta"] reads " Sent " / " Delivered " /
//                " Read " (incoming bubbles have none; .message-out and data-icon msg-* no longer exist). The old
//                .message-out + [data-icon^="msg-"] form (msg-time = clock, msg-check/msg-dblcheck = ticks) is kept as
//                a fallback. The labels are English: WhatsApp Web must stay in English.
const SELECTORS = {
  ready: '#pane-side',
  qr: 'canvas[aria-label], div[data-ref]',
  composer: 'footer div[contenteditable="true"][role="textbox"], footer div[contenteditable="true"]',
  dialog: 'div[role="dialog"], [data-animate-modal-popup="true"]',
};
const URL_BASE = 'https://web.whatsapp.com';
const COMPOSER_WAIT_MS = 75000; // was 45 s after a full load; now counted from DOM ready (2026-12-12)
const INVALID_DIALOG = /invalid/i;
const CONFIRM_WAIT_MS = 60000;
const POLL_MS = 500;

// WhatsApp renders *bold*, _italic_, ~strike~ and `mono` without the markers, shows lines starting '• ' or '- ' as a
// list without the marker, and ends a cut-off long message with '…' (all seen live 2026-12-02). Both sides lose these
// before comparing; all whitespace (newlines too) collapses to one space.
function normBubble(s) {
  return String(s == null ? '' : s)
    .replace(/^[ \t]*[•-][ \t]+/gm, '')
    .replace(/\s*…\s*$/, '')
    .replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim();
}

// Compare a sent body with a bubble's text after normalising both. A long bubble may be shown truncated ("Read more"),
// so a prefix of the body also counts, but only when it is at least 40 chars: a short unrelated bubble cannot confirm.
function bubbleMatches(expected, seen) {
  const e = normBubble(expected);
  const s = normBubble(seen);
  if (!e || !s) return false;
  if (e === s) return true;
  return s.length >= 40 && e.startsWith(s);
}

// True while WhatsApp still shows the clock (not yet sent). Takes an aria-label or a data-icon name.
function isPendingIcon(ariaLabelOrIconName) {
  return /msg-time|pending|clock/i.test(String(ariaLabelOrIconName == null ? '' : ariaLabelOrIconName));
}

// The delivery status a sent bubble shows, read from the aria-labels in its meta area (time + ticks).
const STATUS_LABEL = /^\s*(pending|sent|delivered|read|played)\s*$/i;

// Runs in the page (must stay self-contained): the raw facts for every rendered bubble, in or out.
// [{id, text, legacyOut, legacyIcon, labels}] where labels are the short aria-labels in its meta area.
function readBubbles() {
  const seen = new Map();
  for (const el of document.querySelectorAll('[data-id]')) {
    const id = el.getAttribute('data-id');
    if (seen.has(id)) continue;
    const spans = Array.from(el.querySelectorAll('span.selectable-text'))
      .filter((s) => !(s.parentElement && s.parentElement.closest('span.selectable-text')));
    const text = spans.map((s) => s.innerText).join('\n');
    const ic = el.querySelector('[data-icon^="msg-"]');
    const meta = el.querySelector('[data-testid="msg-meta"]') || el;
    const labels = Array.from(meta.querySelectorAll('[aria-label]'))
      .map((x) => x.getAttribute('aria-label') || '').filter((l) => l.length < 20);
    seen.set(id, {
      id, text, labels,
      legacyOut: !!(el.matches('.message-out') || el.querySelector('.message-out')),
      legacyIcon: ic ? (ic.getAttribute('data-icon') || '') : '',
    });
  }
  return Array.from(seen.values());
}

// Node side: keep the outgoing bubbles as [{id, text, icon}]. A bubble is outgoing when its meta area carries a
// delivery-status label (the current WhatsApp Web) or the old .message-out marker; icon is that status.
function outgoingBubbles(raw) {
  const out = [];
  for (const b of raw || []) {
    const label = (b.labels || []).find((l) => STATUS_LABEL.test(l));
    if (label) out.push({ id: b.id, text: b.text, icon: label.trim() });
    else if (b.legacyOut) out.push({ id: b.id, text: b.text, icon: b.legacyIcon || '' });
  }
  return out;
}

const { scrub } = require('./sheet-io.js');
const msg = (e) => scrub(e && e.message).slice(0, 120);

// True when the composer holds nothing visible (zero-width marks and whitespace ignored).
function composerIsEmpty(text) {
  return String(text == null ? '' : text).replace(/[\s\u200b\u200e\u200f\ufeff]/g, '') === '';
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createWa({ profileDir, playwright, log = () => {}, confirmMs = CONFIRM_WAIT_MS, composerMs = COMPOSER_WAIT_MS } = {}) {
  let ctx = null;
  let page = null;
  let st = 'starting';
  let chain = Promise.resolve();

  async function start() {
    if (ctx) return;
    ctx = await playwright.chromium.launchPersistentContext(profileDir, { headless: false });
    page = ctx.pages()[0] || (await ctx.newPage());
    // A closed window must never read as 'ready': the service sends only while ready.
    const gone = () => { st = 'closed'; log('wa: window closed'); };
    if (typeof ctx.on === 'function') ctx.on('close', gone);
    if (typeof page.on === 'function') page.on('close', gone);
    // WhatsApp Web's full 'load' can take over 30 s (2026-12-12: two starts died on it); refresh() waits for the app.
    await page.goto(URL_BASE, { waitUntil: 'domcontentloaded', timeout: 90000 });
    log('wa: window open');
  }

  // Re-reads the page and updates state(). Keeps the previous state while the page shows neither screen (loading).
  async function refresh() {
    if (!page || st === 'closed') return st;
    try {
      if (await page.locator(SELECTORS.ready).first().isVisible()) st = 'ready';
      else if (await page.locator(SELECTORS.qr).first().isVisible()) st = 'logged-out';
      // Neither screen (an error or update-browser page, a prompt): never keep reading 'ready' or 'logged-out' for it.
      else if (st === 'ready' || st === 'logged-out') st = 'starting';
    } catch (e) { log('wa: refresh failed: ' + msg(e)); }
    return st;
  }

  async function sendNow(digits, body) {
    if (!page) return { ok: false, error: 'window not started' };
    if (st !== 'ready' || !page) return { ok: false, error: `not ready (${st})` };
    // Before Enter is pressed any failure is definitive (nothing went out). After it, failures are 'unconfirmed'.
    let pressed = false;
    try {
      await page.goto(`${URL_BASE}/send?phone=${encodeURIComponent(digits)}`, { waitUntil: 'domcontentloaded', timeout: 90000 }); // the full load now takes 30 s+ (2026-12-12); the chat check below waits for the box
      const composer = page.locator(SELECTORS.composer).first();
      const dialog = page.locator(SELECTORS.dialog).first();
      const deadline = Date.now() + composerMs;
      let ready = false;
      let lastDialog = '';
      while (Date.now() < deadline) {
        if (await composer.isVisible()) { ready = true; break; }
        if (await dialog.isVisible()) {
          const text = await dialog.innerText().catch(() => '');
          if (INVALID_DIALOG.test(text)) return { ok: false, error: 'chat refused (number not on WhatsApp?)' };
          lastDialog = text; // a loading or other dialog: keep waiting for the composer
        }
        await sleep(POLL_MS);
      }
      if (!ready) {
        const seen = scrub(lastDialog).replace(/\s+/g, ' ').trim().slice(0, 80);
        return { ok: false, error: 'chat did not open' + (seen ? ` (dialog: ${seen})` : '') };
      }
      const before = new Set(outgoingBubbles(await page.evaluate(readBubbles)).map((b) => b.id));
      await composer.click();
      // Leftover text (e.g. from an earlier unconfirmed attempt) would go out joined to this body: refuse, never clear.
      if (!composerIsEmpty(await composer.innerText())) return { ok: false, error: 'composer not empty' };
      const lines = String(body).replace(/\r\n/g, '\n').split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (i > 0) await page.keyboard.press('Shift+Enter');
        if (lines[i]) await page.keyboard.insertText(lines[i]);
      }
      pressed = true;
      await page.keyboard.press('Enter');
      const until = Date.now() + confirmMs;
      while (Date.now() < until) {
        await sleep(POLL_MS);
        const now = outgoingBubbles(await page.evaluate(readBubbles));
        const hit = now.find((b) => !before.has(b.id) && bubbleMatches(body, b.text) && b.icon && !isPendingIcon(b.icon));
        if (hit) return { ok: true };
      }
      return { ok: false, unconfirmed: true, error: 'unconfirmed: no sent tick within the wait' };
    } catch (e) {
      if (!pressed) return { ok: false, error: msg(e) };
      return { ok: false, unconfirmed: true, error: 'unconfirmed: ' + msg(e) };
    }
  }

  // Sends are serialised: one chat at a time on the one window.
  function send(digits, body) {
    const run = chain.then(() => sendNow(digits, body));
    chain = run.catch(() => {});
    return run;
  }

  async function close() {
    const c = ctx;
    ctx = null; page = null;
    if (c) await c.close().catch(() => {});
  }

  return { start, refresh, state: () => st, send, close };
}

module.exports = { createWa, bubbleMatches, normBubble, isPendingIcon, composerIsEmpty, outgoingBubbles, SELECTORS };
