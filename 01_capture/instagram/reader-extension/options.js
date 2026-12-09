'use strict';
// Options page: store the reader token once. The token is never shown back.
const input = document.getElementById('token');
const status = document.getElementById('status');
const health = document.getElementById('health');

chrome.storage.local.get('readerToken').then((o) => {
  status.textContent = o.readerToken ? 'A token is saved.' : 'No token saved yet.';
});

document.getElementById('save').addEventListener('click', async () => {
  const v = input.value.trim();
  if (!v) { status.textContent = 'Nothing to save.'; return; }
  await chrome.storage.local.set({ readerToken: v });
  input.value = '';
  status.textContent = 'saved';
});

document.getElementById('check').addEventListener('click', async () => {
  health.textContent = 'checking...';
  try {
    const r = await chrome.runtime.sendMessage({ kind: 'health' });
    health.textContent = r && r.ok ? 'Service reachable.' : 'Service not reachable (status ' + (r ? r.status : '?') + ').';
  } catch (e) {
    health.textContent = 'Service worker not answering.';
  }
});
