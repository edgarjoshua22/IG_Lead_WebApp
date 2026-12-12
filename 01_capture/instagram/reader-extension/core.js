'use strict';
// Reader core: pure policy, ramp and Dublin windows. No Node-only APIs: this file is
// loaded by the Node service (require) and by the Chrome MV3 extension (classic script).
(function (root) {
  const RELOAD_EVERY_MS = 300000; // reload /direct/inbox/ every 5 min
  const MAX_SCROLLS = 6; // list scroll steps per reload cycle
  const CEILING_STEPS = [280, 380, 480]; // Phase 9 (Edgar 2026-12-05): the reader's 200 = 120 inbox + 80 followers/likers
  const GAP_MIN_MS = 30000;
  const GAP_MAX_MS = 60000;
  const WAIT_CAP_MS = 3600000; // longest single wait handed back to the caller
  const RETRY_WAIT_MS = 300000; // poll interval while tripped / ceiling reached
  // Claude's share of the shared daily ceiling (the 23:30 scan and any pasted-IGT session). The reader
  // may act only while the shared igt2 count is below ceiling - CLAUDE_RESERVE (Edgar, 2026-11-28: 120/80 at 200).
  const CLAUDE_RESERVE = 80;
  // Phase 9: the part of the reader's share kept for the followers and likers lists; any rise goes to the inbox.
  const ENGAGE_SHARE = 80;
  // A trip-free history day adds to the ramp streak only if the reader made at least this many actions.
  const MIN_STREAK_ACTIONS = 20;
  // Active windows in Dublin minutes-of-day: 06:30-07:00 and 08:00-23:30.
  const WINDOWS = [[390, 420], [480, 1410]];
  // Fallback priority when a queue item has no numeric priority. Larger = sooner.
  const KIND_PRIORITY = { gap: 30, stale: 30, due: 20, verify: 10 };

  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Dublin', hourCycle: 'h23', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short',
  });

  function dublinParts(ms) {
    const p = {};
    for (const x of fmt.formatToParts(new Date(ms))) p[x.type] = x.value;
    return {
      date: p.year + '-' + p.month + '-' + p.day,
      minutes: Number(p.hour) * 60 + Number(p.minute),
      weekday: p.weekday,
    };
  }

  function inActiveWindow(ms) {
    const m = dublinParts(ms).minutes;
    return WINDOWS.some((w) => m >= w[0] && m < w[1]);
  }

  // Uniform 30-60 s; rand in [0,1).
  function gapMs(rand) {
    const r = Math.min(Math.max(Number(rand) || 0, 0), 0.999999);
    return Math.floor(GAP_MIN_MS + r * (GAP_MAX_MS - GAP_MIN_MS));
  }

  // history: [{date:'yyyy-MM-dd', trips, used}] newest last. Walk oldest->newest (P8):
  // trip day -> one step down (min 200), streak 0; trip-free day with used >= MIN_STREAK_ACTIONS ->
  // streak+1; 7 -> one step up (max 400), streak 0. Absent days, and trip-free days with fewer reader
  // actions (or none recorded), neither count nor break. A trip on todayDate -> 0.
  // Only days before todayDate are walked: today is unfinished, so it can't add to a streak.
  function ceilingFor(history, todayDate) {
    const hist = (history || []).slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    if (hist.some((h) => h.date === todayDate && h.trips > 0)) return 0;
    let level = 0;
    let streak = 0;
    for (const h of hist) {
      if (h.date >= todayDate) continue;
      if (h.trips > 0) {
        level = Math.max(0, level - 1);
        streak = 0;
      } else if (!(Number(h.used) >= MIN_STREAK_ACTIONS)) {
        continue;
      } else if (++streak >= 7) {
        level = Math.min(CEILING_STEPS.length - 1, level + 1);
        streak = 0;
      }
    }
    return CEILING_STEPS[level];
  }

  // ms until the next active window opens, capped at WAIT_CAP_MS. Window edges fall on UTC half hours.
  function untilNextWindow(nowMs) {
    const step = 1800000;
    let t = Math.floor(nowMs / step) * step + step;
    while (t - nowMs < WAIT_CAP_MS && !inActiveWindow(t)) t += step;
    return Math.min(t - nowMs, WAIT_CAP_MS);
  }

  // The reader's own share of a ceiling: everything above Claude's reserve (never negative).
  function readerCapFor(ceiling) {
    const c = Number(ceiling);
    return Number.isFinite(c) ? Math.max(0, Math.floor(c) - CLAUDE_RESERVE) : 0;
  }

  // ms of active window left today (Dublin wall clock) from nowMs, minute precision.
  function inboxCapFor(ceiling) { return Math.max(0, readerCapFor(ceiling) - ENGAGE_SHARE); }

  function remainingActiveMs(nowMs) {
    const m = dublinParts(nowMs).minutes;
    let left = 0;
    for (const w of WINDOWS) left += Math.max(0, w[1] - Math.max(m, w[0]));
    return left * 60000;
  }

  // ms inside the active window between a and b (a <= b), sampled per minute; for loss accounting.
  function activeMsBetween(a, b) {
    if (!(Number.isFinite(a) && Number.isFinite(b)) || b <= a) return 0;
    let ms = 0;
    for (let t = a; t < b; t += 60000) if (inActiveWindow(t)) ms += Math.min(60000, b - t);
    return ms;
  }

  function prioOf(item) {
    if (typeof item.priority === 'number' && !isNaN(item.priority)) return item.priority;
    return KIND_PRIORITY[item.kind] || 0;
  }

  // Start (ms) of the active window that contains nowMs (Dublin wall clock, minute precision), or null.
  function windowStartMs(nowMs) {
    const m = dublinParts(nowMs).minutes;
    for (const w of WINDOWS) if (m >= w[0] && m < w[1]) return nowMs - (nowMs % 60000) - (m - w[0]) * 60000;
    return null;
  }

  // Decision order: paused, tripped, out of window, ceiling or reader cap -> wait. A hidden tab (Chrome minimized or
  // covered) still acts (Edgar 2026-12-06). Then (turn sharing,
  // controller ruling 2026-11-28):
  //   1. the first turn of each active window (06:30, 08:00) is a reload;
  //   2. a reload is due when now - lastReloadAt >= max(RELOAD_EVERY_MS, 3 x pacedGap);
  //   3. otherwise scroll while the lowest capture is fresh and scrolls < MAX, then open the highest-priority
  //      queue item (ties: first in queue);
  //   4. nothing to scroll or open: reload once RELOAD_EVERY_MS has passed, else wait for that.
  // pacedGap is the per-action gap that spreads the reader's remaining budget (readerCap - used) over the rest of
  // today's window; waitMs on reload/scroll/open is max(30-60 s gap, pacedGap), the wait AFTER acting.
  // state.readerCap defaults to readerCapFor(state.ceiling). Randomness: state.rand() if supplied,
  // else Math.random().
  function nextAction(state, nowMs) {
    const rnd = typeof state.rand === 'function' ? state.rand : Math.random;
    const gap = () => gapMs(rnd());
    if (state.paused) return { action: 'wait', waitMs: gap() };
    if (state.tripped) return { action: 'wait', waitMs: RETRY_WAIT_MS };
    // state.force: the dashboard's reader mode On (Edgar 2026-12-11) reads outside the window; nothing else changes.
    if (!state.force && !inActiveWindow(nowMs)) return { action: 'wait', waitMs: untilNextWindow(nowMs) };
    const readerCap = Number.isFinite(state.readerCap) ? state.readerCap : readerCapFor(state.ceiling);
    if (state.used >= state.ceiling || state.used >= readerCap) return { action: 'wait', waitMs: RETRY_WAIT_MS };
    // Phase 9: with state.inboxCap the share splits: inbox work first (up to inboxCap), then state.engage (a
    // followers/likers action, up to ENGAGE_SHARE). Without inboxCap (old callers) nothing changes.
    if (!Number.isFinite(state.inboxCap)) return inboxAction(state, nowMs, readerCap, state.used, gap, true);
    const engageUsed = state.engageUsed || 0;
    const inboxUsed = Number.isFinite(state.inboxUsed) ? state.inboxUsed : state.used - engageUsed;
    const engageOk = !!state.engage && engageUsed < ENGAGE_SHARE;
    const engageAction = () => {
      const pacedE = Math.floor(remainingActiveMs(nowMs) / Math.max(1, ENGAGE_SHARE - engageUsed));
      return Object.assign({}, state.engage, { waitMs: Math.max(gap(), pacedE) });
    };
    // Turns alternate (2026-12-06): the inbox nearly always has a thread to open, so inbox-first starved the
    // followers/likers lists all day. A due list action goes first unless the last action was one; an escroll
    // continues its visit at once (an inbox action would end it).
    if (engageOk && state.engage.action === 'escroll') return engageAction();
    // A lead the Meta API heard from has no thread link yet: one inbox reload captures the top threads with their ids
    // (2026-12-06), even when the inbox is otherwise left to the API (inboxCap 0).
    if (state.linkWanted) return { action: 'reload', waitMs: gap() };
    if (engageOk && !state.lastWasEngage) return engageAction();
    const a = inboxUsed < state.inboxCap ? inboxAction(state, nowMs, state.inboxCap, inboxUsed, gap, state.onInbox !== false) : null;
    if (a && a.action !== 'wait') return a;
    if (engageOk) return engageAction();
    return a || { action: 'wait', waitMs: RETRY_WAIT_MS };
  }

  // The inbox turn (rules above). onInbox false (the tab is on a followers/likers page): a scroll or open becomes a
  // reload, which puts the tab back on the inbox first.
  function inboxAction(state, nowMs, cap, used, gap, onInbox) {
    const pacedGap = Math.floor(remainingActiveMs(nowMs) / Math.max(1, cap - used));
    const paced = () => Math.max(gap(), pacedGap);
    const last = state.lastReloadAt == null ? -Infinity : state.lastReloadAt;
    const start = windowStartMs(nowMs);
    if (start != null && last < start) return { action: 'reload', waitMs: paced() };
    if (nowMs - last >= Math.max(RELOAD_EVERY_MS, 3 * pacedGap)) return { action: 'reload', waitMs: paced() };
    if (state.lowestCaptureFresh && (state.scrollsThisCycle || 0) < MAX_SCROLLS) {
      return { action: onInbox ? 'scroll' : 'reload', waitMs: paced() };
    }
    const q = state.queue || [];
    if (q.length) {
      let best = q[0];
      for (const it of q) if (prioOf(it) > prioOf(best)) best = it;
      return onInbox ? { action: 'open', threadId: best.threadId, waitMs: paced() } : { action: 'reload', waitMs: paced() };
    }
    const dueAt = last + RELOAD_EVERY_MS;
    if (nowMs >= dueAt) return { action: 'reload', waitMs: paced() };
    return { action: 'wait', waitMs: Math.min(WAIT_CAP_MS, Math.max(0, dueAt - nowMs)) };
  }

  // capture.msgs newest-first [{ts (UTC ms), out, type, text}]. True while the newest message
  // is inbound and strictly younger than holdHours.
  function holdsUnread(capture, nowMs, holdHours) {
    const msgs = capture && capture.msgs;
    if (!msgs || !msgs.length) return false;
    const m = msgs[0];
    if (m.out) return false;
    // fail closed: unusable ts or holdHours on an inbound newest message -> hold
    if (!Number.isFinite(m.ts) || !Number.isFinite(holdHours)) return true;
    return nowMs - m.ts < holdHours * 3600000;
  }

  // A day is partial when the reader lost > 60 min (stalled) in the window, or its share
  // ran out before Dublin 20:00.
  const PARTIAL_LOSS_MS = 60 * 60000;
  const PARTIAL_CAP_BEFORE_MIN = 20 * 60;
  function isPartial(st) {
    const capEarly = Number.isFinite(st.capAt) && dublinParts(st.capAt).date === st.date &&
      dublinParts(st.capAt).minutes < PARTIAL_CAP_BEFORE_MIN;
    return (Number(st.lossMs) || 0) > PARTIAL_LOSS_MS || capEarly;
  }

  const api = {
    PARTIAL_LOSS_MS, PARTIAL_CAP_BEFORE_MIN, isPartial,
    RELOAD_EVERY_MS, MAX_SCROLLS, CEILING_STEPS, KIND_PRIORITY, CLAUDE_RESERVE, ENGAGE_SHARE, MIN_STREAK_ACTIONS,
    dublinParts, inActiveWindow, gapMs, ceilingFor, nextAction, holdsUnread,
    readerCapFor, inboxCapFor, remainingActiveMs, activeMsBetween, windowStartMs,
  };
  root.ReaderCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
