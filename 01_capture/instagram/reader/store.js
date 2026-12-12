'use strict';
// The only module that reads or writes data/reader/state.json, the pause file and capture files.
const fs = require('node:fs');
const { renameSync } = require('../../../_shared/lib/rename.js');
const path = require('node:path');
const paths = require('../../../_shared/lib/paths');
const core = require('./core.js');

const DEFAULT_STATE = () => ({
  date: null, used: 0, tripped: false, history: [], visible: true,
  lastReloadAt: null, scrollsThisCycle: 0, lowestCaptureFresh: false,
  lastCapture: {}, capturesToday: 0, lastContactAt: null,
  flags: { gap: [] }, verify: [], pendingDaily: null,
  // reloadHorizon: {pageAt, date, oldestTs} of the newest reload page's inbox-top captures (I1 unread hold).
  // lossMs / lastTickAt / capAt: today's hidden+stalled time in the window and when the reader share ran out (partial day).
  // sharedCalls: today's shared igt2 count as the extension last reported it (pacing basis with used).
  reloadHorizon: null, lossMs: 0, lastTickAt: null, capAt: null, sharedCalls: 0,
});

// root (optional): a directory holding data/captures and data/reader (tests pass a temp dir).
function createStore({ root } = {}) {
  const capturesDir = root ? path.join(root, 'data', 'captures') : paths.CAPTURES;
  const readerDir = root ? path.join(root, 'data', 'reader') : paths.READER;
  const stateFile = path.join(readerDir, 'state.json');
  const pauseFile = path.join(readerDir, 'PAUSED');
  // ctl.js reload-ext: a flag file, so ctl never writes state.json under the running service.
  const reloadExtFile = path.join(readerDir, 'RELOAD_EXT');
  const askReloadExt = () => { fs.mkdirSync(readerDir, { recursive: true }); fs.writeFileSync(reloadExtFile, ''); };
  const reloadExtAsked = () => fs.existsSync(reloadExtFile);
  // True once per ask: the file is gone after this.
  const takeReloadExt = () => { try { fs.rmSync(reloadExtFile); return true; } catch (_) { return false; } };

  function readState() {
    // Defaults only when the file does not exist. Any other failure throws: silently starting from defaults
    // would un-trip a tripped Dublin day and wipe the ramp history on the next write.
    let raw;
    try { raw = fs.readFileSync(stateFile, 'utf8'); } catch (e) {
      if (e && e.code === 'ENOENT') return DEFAULT_STATE();
      throw new Error('state.json unreadable (' + ((e && e.code) || 'error') + '); refusing to continue');
    }
    let s;
    try { s = JSON.parse(raw); } catch (_) { throw new Error('state.json unreadable (corrupt JSON); refusing to continue'); }
    if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error('state.json unreadable (not an object); refusing to continue');
    return Object.assign(DEFAULT_STATE(), s);
  }
  function writeState(s) {
    fs.mkdirSync(readerDir, { recursive: true });
    const tmp = stateFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n');
    renameSync(tmp, stateFile);
  }
  // The pause file: {"since": ms, "until": ms|null} (until = auto-expiry from `ctl.js pause <minutes>`). Fail closed:
  // any other content (the old "paused" line) or an unreadable file is an indefinite pause from the file's mtime.
  function pauseInfo(nowMs = Date.now()) {
    let st;
    try { st = fs.statSync(pauseFile); } catch (e) {
      if (e && e.code === 'ENOENT') return { paused: false, since: null, until: null };
      return { paused: true, since: null, until: null };
    }
    let p = null;
    try { p = JSON.parse(fs.readFileSync(pauseFile, 'utf8')); } catch (_) { p = null; }
    const since = p && Number.isFinite(p.since) ? p.since : st.mtimeMs;
    const until = p && Number.isFinite(p.until) ? p.until : null;
    return { paused: until == null || nowMs < until, since, until };
  }
  const isPaused = (nowMs = Date.now()) => pauseInfo(nowMs).paused;
  // setPaused(true[, {minutes, nowMs}]) / setPaused(false). minutes (> 0) sets the auto-expiry.
  function setPaused(on, { minutes, nowMs = Date.now() } = {}) {
    if (!on) { fs.rmSync(pauseFile, { force: true }); return; }
    fs.mkdirSync(readerDir, { recursive: true });
    const until = Number.isFinite(minutes) && minutes > 0 ? nowMs + Math.round(minutes * 60000) : null;
    fs.writeFileSync(pauseFile, JSON.stringify({ since: nowMs, until }) + '\n');
  }
  // File name: <captures>/<Dublin date>/<epoch ms>-<thread_fbid>.json. thread_fbid must be validated by the caller.
  function writeCapture(capture, nowMs = Date.now()) {
    const dir = path.join(capturesDir, core.dublinParts(nowMs).date);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${nowMs}-${capture.thread_fbid}.json`);
    fs.writeFileSync(file, JSON.stringify(capture));
    return file;
  }
  // Unprocessed capture files, oldest first (epoch-ms name prefix): [{file, date, name}]. done/ subfolders are skipped.
  function listCaptures() {
    let days;
    try { days = fs.readdirSync(capturesDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); } catch (e) { return []; }
    const out = [];
    for (const date of days) {
      for (const name of fs.readdirSync(path.join(capturesDir, date), { withFileTypes: true })) {
        if (name.isFile() && name.name.endsWith('.json')) out.push({ file: path.join(capturesDir, date, name.name), date, name: name.name });
      }
    }
    const epoch = (n) => Number(/^(\d+)-/.exec(n)?.[1] || 0);
    return out.sort((a, b) => epoch(a.name) - epoch(b.name) || (a.name < b.name ? -1 : 1));
  }
  // An unparseable capture goes to <date>/failed/ so it is kept for a look but never retried.
  function markFailed(file) {
    const dir = path.join(path.dirname(file), 'failed');
    fs.mkdirSync(dir, { recursive: true });
    renameSync(file, path.join(dir, path.basename(file)));
  }
  const readCapture = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
  // Moves a processed capture to <captures>/<date>/done/.
  function markDone(file) {
    const done = path.join(path.dirname(file), 'done');
    fs.mkdirSync(done, { recursive: true });
    renameSync(file, path.join(done, path.basename(file)));
  }

  // Gap flags (written by ingest, read by the queue): flags.gap is the handle list. A flag means "read this thread
  // sooner"; ingest clears it on the next capture of that handle that is not itself a gap.
  function setGap(handle) {
    const st = readState();
    const gap = new Set((st.flags && st.flags.gap) || []);
    gap.add(handle);
    st.flags = Object.assign({}, st.flags, { gap: Array.from(gap) });
    writeState(st);
  }
  function clearGap(handle) {
    const st = readState();
    st.flags = Object.assign({}, st.flags, { gap: ((st.flags && st.flags.gap) || []).filter((h) => h !== handle) });
    writeState(st);
  }
  const hasGap = (handle) => (((readState().flags || {}).gap) || []).includes(handle);

  // Small JSON lists kept beside state.json (link-review.json, new-usernames.json). A missing file is [].
  function readList(name) {
    try { const v = JSON.parse(fs.readFileSync(path.join(readerDir, name), 'utf8')); return Array.isArray(v) ? v : []; } catch (e) { return []; }
  }
  function writeList(name, list) {
    fs.mkdirSync(readerDir, { recursive: true });
    const file = path.join(readerDir, name);
    fs.writeFileSync(file + '.tmp', JSON.stringify(list, null, 2) + '\n');
    renameSync(file + '.tmp', file);
  }
  // Verify items (link-audit) whose thread was captured and ingested: removed from state.json, returned to the caller.
  function removeVerify(threadId) {
    const st = readState();
    const id = String(threadId);
    const gone = (st.verify || []).filter((v) => v && String(v.threadId) === id);
    if (!gone.length) return [];
    st.verify = (st.verify || []).filter((v) => !(v && String(v.threadId) === id));
    writeState(st);
    return gone;
  }
  // True the first time (kind, key) is seen on Dublin date `date`; the record resets with the date.
  function onceOnDate(kind, key, date) {
    const st = readState();
    const o = st.once && st.once.date === date ? st.once : { date, keys: [] };
    const k = kind + ':' + key;
    if (o.keys.includes(k)) return false;
    o.keys.push(k);
    st.once = o;
    writeState(st);
    return true;
  }

  // Exclusive ingest lock (data/reader/ingest.lock, created with 'wx'), shared by ingest.run and transcript-tool save so
  // two writers never append to one transcript at once. A lock older than staleMs is a crashed holder and is taken over.
  // Resolves to a release function, or null when the lock is still held after waitMs.
  const lockFile = path.join(readerDir, 'ingest.lock');
  async function acquireIngestLock({ waitMs = 3000, staleMs = 10 * 60000, pollMs = 100, now = Date.now } = {}) {
    fs.mkdirSync(readerDir, { recursive: true });
    const start = now();
    for (;;) {
      try {
        const fd = fs.openSync(lockFile, 'wx');
        fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: now() }) + '\n');
        fs.closeSync(fd);
        let released = false;
        return () => { if (!released) { released = true; fs.rmSync(lockFile, { force: true }); } };
      } catch (e) {
        if (!e || e.code !== 'EEXIST') throw e;
      }
      let at = null;
      try { at = fs.statSync(lockFile).mtimeMs; } catch (_) { continue; } // released in between: try again
      if (now() - at > staleMs) { fs.rmSync(lockFile, { force: true }); continue; }
      if (now() - start >= waitMs) return null;
      await new Promise((r) => setTimeout(r, pollMs));
    }
  }

  return {
    readState, writeState, askReloadExt, takeReloadExt, reloadExtAsked, isPaused, pauseInfo, setPaused, writeCapture, listCaptures, readCapture, markDone, markFailed,
    setGap, clearGap, hasGap, readList, writeList, removeVerify, onceOnDate, acquireIngestLock, lockFile, capturesDir, readerDir,
  };
}

module.exports = { createStore, DEFAULT_STATE };
