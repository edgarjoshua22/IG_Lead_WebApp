// CRM IG reader, relay (content script, isolated world, document_idle).
//
// main.js (page world) <-> window.postMessage <-> this file <-> chrome.runtime <-> sw.js.
// Only tagged messages from this window are relayed, and only whitelisted kinds and fields.
// Nothing from the service worker that reaches the page carries the service token.
(function () {
  'use strict';
  const TAG = '__crmReader';
  const UP = { capture: 'capture', result: 'result', vis: 'visible', people: 'people' }; // kind -> the one field relayed
  const COMMANDS = ['status', 'ceiling', 'act'];
  const REPLY_TIMEOUT_MS = 5000;
  const pending = new Map();
  let seq = 0;

  function down(msg) {
    window.postMessage(Object.assign({ [TAG]: 1, dir: 'down' }, msg), location.origin);
  }
  function toSw(msg) {
    try {
      const p = chrome.runtime.sendMessage(msg);
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (e) { /* extension reloaded: this page's bridge is orphaned */ }
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    const d = e.data;
    if (!d || d[TAG] !== 1 || d.dir !== 'up') return;
    if (d.kind === 'reply') {
      const done = pending.get(d.reqId);
      if (done) { pending.delete(d.reqId); done(d.reply); }
      return;
    }
    const field = UP[d.kind];
    if (!field) return;
    toSw({ kind: d.kind, [field]: d[field] });
  });

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!sender || sender.id !== chrome.runtime.id || !msg || !COMMANDS.includes(msg.kind)) return false;
    const reqId = ++seq;
    const timer = setTimeout(() => { if (pending.delete(reqId)) sendResponse({ error: 'timeout' }); }, REPLY_TIMEOUT_MS);
    pending.set(reqId, (reply) => { clearTimeout(timer); sendResponse(reply); });
    const out = { kind: msg.kind, reqId };
    if (msg.kind === 'ceiling') out.value = msg.value;
    if (msg.kind === 'act') {
      out.action = msg.action;
      if (msg.threadId != null) out.threadId = msg.threadId;
      if (msg.readerCap != null) out.readerCap = msg.readerCap;
      if (msg.target != null) out.target = msg.target;
    }
    down(out);
    return true; // answered asynchronously
  });

  toSw({ kind: 'hello' });
  down({ kind: 'ready' });
})();
