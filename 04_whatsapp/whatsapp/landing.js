'use strict';
// Shared by end-shift.js and brief.js: land one batch through the automatic gate, and the partial flag for a day.
const gate = require('./gate.js');
const text = require('./text.js');
const partialMod = require('./partial.js');
const tabs = require('../../03_sheet/sheets/tabs.js');

// -> async (job, kind, file) -> true when the batch landed (or there was nothing to write), false when the gate stopped it.
// A stop sends the gateStopped notice (dry-run stage: nothing written) or applyFailed (apply stage: ops may have landed).
// sendsToday / bookingsToday count the Sheet's rows for `day`, because the gate's limits are per Dublin day.
// quiet: apply.js output and failure detail are not echoed (a service log must not carry handles); the notice has the reason.
function makeLandStep({ client, sheet, apply, spawn, approvedPath, out, err, notify, day, quiet = false }) {
  const tio = require('../../02_match/templates/sheet-io.js');
  const sendsToday = async () => (await tio.loadSends(client)).filter((r) => String(r.sent_at).slice(0, 10) === day).length;
  const bookingsToday = async () => (await tio.callBookingsByDate(client)).get(day) || 0;
  return async (job, kind, file) => {
    if (!file) { out(`${job}: nothing to write`); return true; }
    out(`${job}: ${file}`);
    const r = gate.land(file, { sheet, kind, spawn, apply, sendsToday: await sendsToday(), bookingsToday: await bookingsToday(), approvedPath, out: quiet ? () => {} : out, err: quiet ? () => {} : err });
    if (r.reasons.length) {
      const why = r.reasons.join('; ');
      err(quiet ? `${job} stopped (reason is in the notice)` : `${job} stopped: ${why}`);
      // A dry-run stop wrote nothing. An --apply failure may have landed some ops, so it gets its own notice.
      await notify(text.notice(r.stage === 'apply' ? 'applyFailed' : 'gateStopped', { job, reasons: why }));
      return false;
    }
    for (const w of r.wouldStop) out(`${job}: would stop on --apply: ${w}`);
    out(`${job}: ${r.applied ? 'applied' : 'dry-run clean'}`);
    return true;
  };
}

// Partial flag for a day. Reader state is today's: for any other day the flag the reader logged to SystemLog when it
// rolled over (partial=yes|no) is used. No record for that day fails closed to partial.
async function dayPartial(day, { state, pauseInfo, healthOk, client }) {
  if (!state || state.date === day) return partialMod.todayPartial({ state, pauseInfo, healthOk });
  const reasons = [];
  let v = '';
  try {
    const t = await tabs.readTab(client, 'SystemLog');
    v = partialMod.pastDayPartial(t.rows.map((r) => Object.fromEntries(t.header.map((h, i) => [h, r[i] === undefined ? '' : r[i]]))), day);
  } catch (_) { v = ''; }
  if (v !== 'no') reasons.push(v === 'yes' ? 'partial-logged' : 'no-day-record');
  if (!healthOk) reasons.push('reader-down');
  return { partial: reasons.length > 0, reasons };
}

// The admin's Match Review taps from the dashboard (match.js dashboardReviews) as their own `review` batch, landed
// before the match step. Never stops the run: a failure is reported and the taps stay in Actions for the next run.
// Until `review` is approved for automatic writes, --apply builds nothing and says so; a dry-run still previews it.
async function landReviews({ landStep, build, apply, sheet, approvedPath, out, err }) {
  try {
    if (apply && !gate.isApproved('review', { file: approvedPath || gate.approvedFile(sheet) })) {
      out('review: dashboard Match Review decisions are left in Actions until review is approved for automatic writes');
      return false;
    }
    const r = await build();
    return r && r.file ? await landStep('review', 'review', r.file) : true;
  } catch (e) {
    err(`review failed: ${String((e && e.message) || e).slice(0, 200)}`);
    return false;
  }
}

module.exports = { makeLandStep, dayPartial, landReviews };
