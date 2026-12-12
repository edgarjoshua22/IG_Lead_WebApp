'use strict';
// Phase 8 scheduler, called by the reader service once a tick (every minute). Decides when the API polls (inside the
// reader's active window, irregular 8-20 min gaps at step 1, never two at once, not while the reader is paused), when
// the trial comparison runs (once a day after 23:30 Dublin, trial mode only) and when post numbers refresh (once a day
// after 06:00 Dublin). Also writes the daily usage summary, applies the Monday speed ramp and sends one notice a day
// per stop reason. Mode comes from Config api_reader: off | trial | live.
const P = require('./pace');
const { scrub } = require('./graph');
const { dublinParts, inActiveWindow } = require('../reader/core.js');
const REPOLL_GAP_MS = 5000; // Meta webhook polls (2026-12-09)

const COMPARE_AFTER_MIN = 23 * 60 + 30;
const POSTS_AFTER_MIN = 6 * 60;
const ENGAGE_EVERY_MS = 10 * 60000; // recent posts + commenters + DM check for Post Engagers / New followers; every 10 min (Edgar 2026-12-07)
// Edgar 2026-12-10: new followers are trigger-based: her follower count (one call) every 2 min; a rise reads the list.
const FOLLOWERS_COUNT_EVERY_MS = 2 * 60000;
const NOTICE = {
  tripped: 'Meta API stopped for today (limit warning). Nothing to do.',
  token: 'Meta access failed: the token needs replacing.',
};
const isMonday = (date) => new Date(date + 'T12:00:00Z').getUTCDay() === 1;

// deps: {stateFile, clock, rand, capturesDirFor(mode), poll({capturesDir}), compare(date), posts(), log(status, detail), notice(text)}
function createApiRunner(deps) {
  const { stateFile, clock = Date.now, rand = Math.random } = deps;
  let polling = false;
  let postsRunning = false;
  let nextPollAt = 0;
  let engaging = false;
  let nextEngageAt = 0;
  let counting = false;
  let nextCountAt = 0;

  const load = () => P.loadState(stateFile);
  const save = (s) => P.saveState(stateFile, s);

  async function stopped(reason) {
    if (!NOTICE[reason]) return;
    const today = dublinParts(clock()).date;
    const s = load();
    const noticed = s.noticed || {};
    if (noticed[reason] === today) return;
    save({ ...s, noticed: { ...noticed, [reason]: today } });
    await deps.notice(NOTICE[reason]);
  }

  // Daily summaries for every closed day not yet reported, then the Monday ramp.
  async function housekeeping(now) {
    let s = P.rollDay(load(), now);
    const unreported = s.history.filter((h) => !s.lastSummary || h.date > s.lastSummary);
    for (const h of unreported) {
      await deps.log('ok', `usage ${h.date}: calls ${h.calls.msg + h.calls.post}, peak call ${h.peaks.call}%, cpu ${h.peaks.cpu}%, time ${h.peaks.time}%, step ${s.step}, trips ${h.trips}`);
      s.lastSummary = h.date;
    }
    const today = dublinParts(now).date;
    if (isMonday(today) && s.lastRamp !== today) {
      const next = P.rampDecision(s.history, s.step, now);
      s.lastRamp = today;
      if (next !== s.step) {
        const week = s.history.slice(-7);
        const peak = Math.max(0, ...week.map((h) => Math.max(h.peaks.call, h.peaks.cpu, h.peaks.time)));
        const trips = week.reduce((a, h) => a + (h.trips || 0), 0);
        const prev = s.step;
        s.step = next;
        save(s);
        await deps.log(next > prev ? 'ok' : 'warn', `api step ${prev} -> ${next}`);
        await deps.notice(`API speed now step ${next} (last week: peak ${peak}%, ${trips} trips)`);
        return;
      }
    }
    save(s);
  }

  async function tick({ mode, paused }) {
    if (mode !== 'trial' && mode !== 'live') return;
    const now = clock();
    const { date, minutes } = dublinParts(now);
    await housekeeping(now);

    if (!polling && !paused && inActiveWindow(now) && now >= nextPollAt) {
      polling = true;
      Promise.resolve()
        .then(() => deps.poll({ capturesDir: deps.capturesDirFor(mode) }))
        .then(async (r) => { if (r && r.stopped) await stopped(r.stopped); })
        .catch(async (e) => { await deps.log('warn', scrub(`api poll failed: ${e && e.message}`).slice(0, 200)); })
        .finally(() => { polling = false; lastPollEnd = clock(); nextPollAt = repoll ? lastPollEnd + REPOLL_GAP_MS : lastPollEnd + P.nextPollMs(load().step, rand); repoll = false; });
    }

    if (deps.engage && !engaging && !paused && inActiveWindow(now) && now >= nextEngageAt) {
      engaging = true;
      nextEngageAt = now + ENGAGE_EVERY_MS;
      Promise.resolve()
        .then(() => deps.engage())
        .then(async (r) => { if (r && r.stopped) await stopped(r.stopped); })
        .catch(async (e) => { await deps.log('warn', scrub(`api engage failed: ${e && e.message}`).slice(0, 200)); })
        .finally(() => { engaging = false; });
    }

    if (deps.followers && !counting && !engaging && !paused && inActiveWindow(now) && now >= nextCountAt) {
      counting = true;
      nextCountAt = now + FOLLOWERS_COUNT_EVERY_MS;
      Promise.resolve()
        .then(() => deps.followers())
        .then(async (r) => { if (r && r.stopped) await stopped(r.stopped); })
        .catch(async (e) => { await deps.log('warn', scrub(`api follower count failed: ${e && e.message}`).slice(0, 200)); })
        .finally(() => { counting = false; });
    }

    if (!postsRunning && (minutes >= POSTS_AFTER_MIN || postsKick)) {
      const s = load();
      if (s.lastPosts !== date || postsKick) {
        postsKick = false;
        save({ ...s, lastPosts: date });
        postsRunning = true;
        Promise.resolve()
          .then(() => deps.posts())
          .then(async (r) => { if (r && r.stopped) await stopped(r.stopped); })
          .catch(async (e) => { await deps.log('warn', scrub(`api posts failed: ${e && e.message}`).slice(0, 200)); })
          .finally(() => { postsRunning = false; });
      }
    }

    if (mode === 'trial' && minutes >= COMPARE_AFTER_MIN) {
      const s = load();
      if (s.lastCompare !== date) {
        save({ ...s, lastCompare: date });
        try { await deps.compare(date); } catch (e) { await deps.log('warn', scrub(`api compare failed: ${e && e.message}`).slice(0, 200)); }
      }
    }
  }

  // Sync button (2026-12-06): the next tick polls DMs, reads commenters and refreshes post numbers now.
  let postsKick = false;
  const kick = () => { nextPollAt = 0; nextEngageAt = 0; postsKick = true; };
  // Meta webhook (2026-12-09): the DM poll only, at the next tick; during a poll, one more right after it.
  // At most one webhook poll per REPOLL_GAP_MS after the last one ended, however busy the inbox; pollDue lets the
  // service tick as soon as one is due instead of at the next minute tick.
  let repoll = false;
  let lastPollEnd = -Infinity;
  const pollNow = () => { if (polling) repoll = true; else nextPollAt = Math.min(nextPollAt, lastPollEnd + REPOLL_GAP_MS); };
  const pollDue = () => !polling && clock() >= nextPollAt && inActiveWindow(clock());
  // A new post (Edgar 2026-12-10): post numbers only, at the next tick.
  const postsNow = () => { postsKick = true; };
  return { tick, kick, postsNow, pollNow, pollDue, isPolling: () => polling };
}

module.exports = { createApiRunner, NOTICE };
