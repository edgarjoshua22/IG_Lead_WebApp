'use strict';
// fs.renameSync that waits out a brief Windows lock (antivirus, indexer or a reader holding the file): EPERM / EBUSY /
// EACCES are retried for up to ~1 s, then thrown. 2026-12-12: one Meta poll failed on EPERM replacing api-state.json.
const fs = require('node:fs');

const RETRY = new Set(['EPERM', 'EBUSY', 'EACCES']);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function renameSync(from, to, { tries = 6, rename = fs.renameSync, wait = pause } = {}) {
  for (let i = 1; ; i++) {
    try { return rename(from, to); } catch (e) {
      if (!RETRY.has(e && e.code) || i >= tries) throw e;
      wait(50 * i);
    }
  }
}

module.exports = { renameSync };
