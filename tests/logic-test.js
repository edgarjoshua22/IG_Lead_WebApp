/**
 * Offline harness: pulls the pure functions out of the .gs files and exercises
 * the logic that the in-sheet self test can't reach without a spreadsheet.
 */
const fs = require('fs');
const paths = require('../_shared/lib/paths.js');
const path = paths.APPS_SCRIPT.split('\\').join('/') + '/';

// Stub the Apps Script globals the extracted functions touch
global.SpreadsheetApp = { getActive: () => ({ getSheetByName: () => null }) };
global.Logger = { log: () => {} };

// The extraction lives in tests/helpers/apps-script-grab.js, shared with the node tests (tests/reader-alerts.test.js).
const { grab, ALERT_FUNCTIONS } = require('./helpers/apps-script-grab.js');

// STOPWORDS is a top-level var, not a function. Evaluate the real declaration from
// source so the harness can never drift from what ships.
(function () {
  const src = fs.readFileSync(path + '01_Capture.js', 'utf8');
  const m = src.match(/var STOPWORDS = \{\};[\s\S]*?\}\);/);
  if (!m) throw new Error('could not extract STOPWORDS');
  eval.call(global, m[0].replace('var STOPWORDS', 'global.STOPWORDS'));
})();

grab('01_Capture.js', ['parseHandles_', 'norm_']);
grab('02_Scoring.js', ['leadState_', 'suggestedWarmth_', 'daysBetween_',
                       'round2_', 'repeat_', 'dayKey_']);
grab('04_Reports.js', ['pct_', 'median_']);
grab('02_Scoring.js', ['priorityRows_']);
grab('08_Triggers.js', ALERT_FUNCTIONS.concat(['recomputeTickPlan_', 'recomputeLogRow_', 'sameHandleColumn_']));

// T_LAST and TICKET_HEADERS: evaluate the real declarations from source.
(function () {
  const src = fs.readFileSync(path + '00_Setup.js', 'utf8');
  const a = src.match(/var T_LAST = \d+;/);
  const b = src.match(/var TICKET_HEADERS = \[[\s\S]*?\];/);
  if (!a || !b) throw new Error('could not extract T_LAST / TICKET_HEADERS');
  eval.call(global, a[0].replace('var T_LAST', 'global.T_LAST'));
  eval.call(global, b[0].replace('var TICKET_HEADERS', 'global.TICKET_HEADERS'));
})();

// MIN_SAMPLE_FOR_RATE + rate_ come from 04_Reports
global.MIN_SAMPLE_FOR_RATE = 5;
grab('04_Reports.js', ['rate_']);

let pass = 0, fail = 0;
function check(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + '\n        expected ' + e + '\n        got      ' + a); }
}

console.log('\n--- handle normalisation ---');
check('strips @ and uppercases', norm_('@SarahFit'), 'sarahfit');
check('strips profile URL', norm_('https://www.instagram.com/sarah.fit/'), 'sarah.fit');
check('strips query string', norm_('instagram.com/sarah?hl=en'), 'sarah');
check('scheme-less URL', norm_('instagram.com/sarah.fit'), 'sarah.fit');
check('strips fragment', norm_('@sarah#top'), 'sarah');
check('handles blank', norm_(null), '');

console.log('\n--- bulk paste parsing ---');
check('splits newlines/commas/spaces',
  parseHandles_('@one_a\ntwo_b, three_c  four_d\n\n@one_a').handles,
  ['one_a','two_b','three_c','four_d']);
check('rejects prose rather than making leads of it',
  parseHandles_('valid_one\nnot a handle!!\nok.two').handles,
  ['valid_one','ok.two']);
check('reports what it rejected',
  parseHandles_('valid_one\nnot a handle!!').rejected.sort(),
  ['a','handle!!','not']);
check('rejects UI text scraped with the list',
  parseHandles_('sarah.fit\nFollowing\nliked your story\nemma_trains').handles,
  ['sarah.fit','emma_trains']);
check('keeps short handles that contain digits', parseHandles_('j1\nab').handles, ['j1']);
check('empty blob', parseHandles_('').handles, []);

console.log('\n--- lead state matrix ---');
const cfg = { stalled_dm_silent_days: 5, recent_engagement_days: 7 };
check('never replied + engaging  = Lurker-Warm',
  leadState_(null, '', true, cfg), 'Lurker-Warm');
check('never replied + quiet     = Cold',
  leadState_(null, '', false, cfg), 'Cold');
check('replied 12d + engaging    = Stalled-Engaged',
  leadState_(new Date(), 12, true, cfg), 'Stalled-Engaged');
check('replied 12d + quiet       = Stalled-Cold',
  leadState_(new Date(), 12, false, cfg), 'Stalled-Cold');
check('replied 1d + engaging     = Live',
  leadState_(new Date(), 1, true, cfg), 'Live');
check('replied 1d + quiet        = Live-Lapsing',
  leadState_(new Date(), 1, false, cfg), 'Live-Lapsing');
check('boundary: exactly 5d silent flips to stalled',
  leadState_(new Date(), 5, true, cfg), 'Stalled-Engaged');
check('boundary: 4d silent still live',
  leadState_(new Date(), 4, true, cfg), 'Live');

console.log('\n--- priority score maths ---');
function score(events, activeDays, stageMult, c) {
  const decay = 0.93;
  const weights = { dm_in:10, story_reply:8, comment:6, poll_vote:4,
                    follow:3, story_like:2, post_like:1 };
  let pressure = 0;
  events.forEach(e => { pressure += weights[e.type] * Math.pow(decay, e.daysAgo); });
  const consistency = Math.min(2.5, 1 + 0.25 * Math.max(0, activeDays - 1));
  return round2_(pressure * consistency * stageMult);
}

// The requirement: consistent engagers must beat one-off bursts.
const burst = score([
  {type:'story_like',daysAgo:1},{type:'story_like',daysAgo:1},
  {type:'story_like',daysAgo:1},{type:'story_like',daysAgo:1},
  {type:'story_like',daysAgo:1},{type:'story_like',daysAgo:1}], 1, 1.0);
const spread = score([
  {type:'story_like',daysAgo:1},{type:'story_like',daysAgo:2},
  {type:'story_like',daysAgo:3},{type:'story_like',daysAgo:4},
  {type:'story_like',daysAgo:5},{type:'story_like',daysAgo:6}], 6, 1.0);
console.log('  6 likes in one day : ' + burst);
console.log('  6 likes over 6 days: ' + spread);
check('consistent engager outranks a one-day burst', spread > burst, true);

// Stalled-Engaged must sit well above Nurture on identical engagement
const evs = [{type:'story_like',daysAgo:1},{type:'poll_vote',daysAgo:2},
             {type:'story_like',daysAgo:3},{type:'poll_vote',daysAgo:4},
             {type:'story_like',daysAgo:5},{type:'comment',daysAgo:6}];
const stalled = score(evs, 6, 1.4);
const nurture = score(evs, 6, 0.3);
const freshOneOff = score([{type:'story_like',daysAgo:1}], 1, 1.0);
console.log('  Stalled-Engaged    : ' + stalled);
console.log('  Nurture            : ' + nurture);
console.log('  brand-new one-off  : ' + freshOneOff);
check('Stalled-Engaged >> Nurture', stalled > nurture * 4, true);
check('Stalled-Engaged beats a new one-off liker', stalled > freshOneOff, true);

// Decay must zero out old engagement (window filter does this in the real code)
check('30d decay factor is small', round2_(Math.pow(0.93, 30)) < 0.12, true);

console.log('\n--- suggested warmth banding ---');
const scores = [0.5,1,2,3,4,5,6,7,8,20].map(s => ({ score: s }));
const bands = suggestedWarmth_(scores);
console.log('  scores ' + scores.map(s=>s.score).join(',') );
console.log('  bands  ' + bands.join(','));
check('bands stay within 1-5', bands.every(b => b >= 1 && b <= 5), true);
check('top score gets 5', bands[bands.length-1], 5);
check('bottom score gets 1', bands[0], 1);
check('monotonic', bands.every((b,i) => i === 0 || b >= bands[i-1]), true);
check('zero-score leads get 1', suggestedWarmth_([{score:0},{score:9}])[0], 1);

console.log('\n--- small-sample guard ---');
check('2 of 2 is suppressed', rate_(2,2), '—');
check('4 of 4 is suppressed', rate_(4,4), '—');
check('5 of 5 displays', rate_(5,5), '100%');
check('5 of 10 displays', rate_(5,10), '50%');
check('zero denominator suppressed', rate_(0,0), '—');

console.log('\n--- fire emoji ---');
check('5 warmth', repeat_('🔥',5), '🔥🔥🔥🔥🔥');
check('1 warmth', repeat_('🔥',1), '🔥');
check('0 warmth', repeat_('🔥',0), '');

console.log('\n--- priorityRows_ ---');
(function () {
  const byHandle = { a: { handle: 'a' }, b: { handle: 'B' }, c: { handle: 'c', excluded: true }, d: { handle: 'd' } };
  const list = [
    { rank: 3, handle: 'd', cat: 'talks' }, { rank: 1, handle: '@A', cat: 'booked' },
    { rank: 2, handle: 'c', cat: 'talks' }, { rank: 2.5, handle: 'ghost', cat: 'talks' },
    { rank: 2, handle: 'b', cat: 'stalled_by_us' }
  ];
  const out = priorityRows_(list, byHandle);
  check('rank order, drops excluded and unknown', out.map(x => x.item.handle), ['@A', 'b', 'd']);
  check('carries the computed row', out[1].c.handle, 'B');
  check('numeric not lexical rank sort',
    priorityRows_([{ rank: 10, handle: 'a' }, { rank: 9, handle: 'b' }], byHandle).map(x => x.item.handle), ['b', 'a']);
  check('empty list', priorityRows_([], byHandle), []);
})();

console.log('\n--- alertDecision_ ---');
(function () {
  const M = 60000, now = Date.UTC(2026, 10, 27, 12, 0, 0);
  const on = { enabled: true, staleMs: 20 * M, today: '2026-11-27' };
  const err = { ts: now - 2 * M, job: 'recompute', status: 'error', detail: 'boom' };
  check('disabled sends nothing', alertDecision_([err], null, now, { enabled: false }).send.length, 0);
  const r1 = alertDecision_([err], null, now, on);
  check('new error sends one email', r1.send.length, 1);
  const r2 = alertDecision_([err], r1.state, now + 5 * M, on);
  check('same error next run sends nothing', r2.send.length, 0);
  check('no heartbeat rows: no staleness alert',
    alertDecision_([{ ts: now - 99 * M, job: 'x', status: 'ok', detail: '' }], null, now, on).send.length, 0);
  const hb = [{ ts: now - 21 * M, job: 'reader', status: 'heartbeat', detail: 'status=active' }];
  const s1 = alertDecision_(hb, null, now, on);
  check('21 min stale: one alert', s1.send.length, 1);
  const s2 = alertDecision_(hb, s1.state, now + 5 * M, on);
  check('still stale next run: none', s2.send.length, 0);
  const fresh = hb.concat([{ ts: now + 6 * M, job: 'reader', status: 'heartbeat', detail: 'status=active' }]);
  const s3 = alertDecision_(fresh, s2.state, now + 7 * M, on);
  check('fresh heartbeat after incident: one recovered email',
    [s3.send.length, /recovered/.test(s3.send[0].subject)], [1, true]);
  check('recovery is sent only once', alertDecision_(fresh, s3.state, now + 8 * M, on).send.length, 0);
  const off = alertDecision_([], null, now, { enabled: false });
  check('disabled moves the watermark to now', off.state.lastErrorTs, now);
  check('enabling later does not replay errors logged while disabled',
    alertDecision_([err], off.state, now + 15 * M, on).send.length, 0);
  check('an error after enabling still alerts',
    alertDecision_([{ ts: now + 20 * M, job: 'j', status: 'error', detail: 'd' }], off.state, now + 21 * M, on).send.length, 1);
  // --- incidents, recovery, cap (Task 6) ---
  const e = (t, job, d) => ({ ts: now + t * M, job, status: 'error', detail: d || 'x' });
  const okr = (t, job) => ({ ts: now + t * M, job, status: 'ok', detail: '' });
  const rhb = (t, d) => ({ ts: now + t * M, job: 'reader', status: 'heartbeat', detail: d || 'status=active used=1 ceiling=200 captures=1' });
  check('19 min old reader heartbeat is not stale', alertDecision_([rhb(-19)], null, now, on).send.length, 0);
  check('non-reader heartbeat does not drive staleness', alertDecision_([{ ts: now - 60 * M, job: 'w', status: 'heartbeat', detail: '' }], null, now, on).send.length, 0);
  const i1 = alertDecision_([e(-3, 'apply'), e(-2, 'apply'), e(-1, 'recompute')], null, now, on);
  check('two jobs in one run: one opened email listing both',
    [i1.send.length, /apply/.test(i1.send[0].body), /recompute/.test(i1.send[0].body)], [1, true, true]);
  const long = alertDecision_([e(-1, 'apply', 'z'.repeat(500))], null, now, on);
  check('detail truncated to 200', long.send[0].body.length < 260, true);
  const i2 = alertDecision_([e(-3, 'apply'), e(5, 'apply')], i1.state, now + 6 * M, on);
  check('repeat error of an open job sends nothing', i2.send.length, 0);
  check('watermark advances on a silent repeat', i2.state.lastErrorTs, now + 5 * M);
  const i3 = alertDecision_([e(-3, 'apply'), e(5, 'apply'), okr(8, 'apply')], i2.state, now + 9 * M, on);
  check('ok of the same job: one recovered email', [i3.send.length, /recovered/.test(i3.send[0].subject), /err:apply/.test(i3.send[0].body)], [1, true, true]);
  check('ok of another job does not close', alertDecision_([e(-3, 'apply'), okr(8, 'link')], i1.state, now + 9 * M, on).send.length, 0);
  const i4 = alertDecision_([e(10, 'apply')], i3.state, now + 11 * M, on);
  check('a new error after recovery opens a new incident', i4.send.length, 1);
  const t1 = alertDecision_([e(0, 'reader', 'tripped')], null, now + M, on);
  check('reader trip opens', t1.send.length, 1);
  check('tripped heartbeat keeps it open', alertDecision_([e(0, 'reader'), rhb(5, 'status=tripped used=1')], t1.state, now + 6 * M, on).send.length, 0);
  const t2 = alertDecision_([e(0, 'reader'), rhb(5, 'status=active used=1')], t1.state, now + 6 * M, on);
  check('reader active heartbeat closes a reader error', [t2.send.length, /recovered/.test(t2.send[0].subject)], [1, true]);
  const old = { lastErrorTs: now - 5 * M, stale: true, incidentAt: now - 30 * M };
  const o1 = alertDecision_([rhb(1)], old, now + 2 * M, on);
  check('old-shape state with stale loads and recovers', [o1.send.length, /recovered/.test(o1.send[0].subject)], [1, true]);
  check('old-shape null-ish state loads', alertDecision_([], { lastErrorTs: 0, stale: false, incidentAt: 0 }, now, on).send.length, 0);
  // stale incident: opens once, then recovers once
  const so = alertDecision_([rhb(-25)], null, now, on);
  check('stale opens', [so.send.length, /heartbeat/.test(so.send[0].body)], [1, true]);
  check('stale plus a new error in one run: one opened email', alertDecision_([rhb(-25), e(-1, 'apply')], null, now, on).send.length, 1);
  // cap
  let cs = null, sent = 0, lastBody = '';
  for (let k = 0; k < 25; k++) {
    const r = alertDecision_([e(k * 2, 'j' + k)], cs, now + k * 2 * M + M, on);
    cs = r.state; sent += r.send.length; if (r.send.length) lastBody = r.send[0].body;
  }
  check('cap: 20 emails per day', sent, 20);
  check("cap: last email says so", lastBody.indexOf("Daily alert cap (20) reached; no more emails until tomorrow (Dublin).") >= 0, true);
  check('cap: incidents still tracked after the cap', Object.keys(cs.open).length, 25);
  const nd = alertDecision_([e(100, 'next')], cs, now + 101 * M, Object.assign({}, on, { today: '2026-11-28' }));
  check('cap resets on a new Dublin day', nd.send.length, 1);
  check('disabled: no SystemLog read', alertReadPlan_(false, 5000, 500), { read: false });
  check('enabled, empty log: no read', alertReadPlan_(true, 1, 500), { read: false });
  check('enabled reads a bounded tail', alertReadPlan_(true, 5000, 500), { read: true, startRow: 4501, numRows: 500 });
  check('enabled, small log reads all data rows', alertReadPlan_(true, 11, 500), { read: true, startRow: 2, numRows: 10 });
})();

console.log('\n--- recompute signal (I6) and column-A guard (M1) ---');
(function () {
  check('tick: flag FALSE, no marker: nothing to do', recomputeTickPlan_(false, 0), { run: false, clearFlag: false, stranded: false });
  check('tick: flag TRUE: run and clear the flag', recomputeTickPlan_(true, 0), { run: true, clearFlag: true, stranded: false });
  check('tick: a marker left by a killed run re-runs even with the flag FALSE', recomputeTickPlan_(false, 1764240000000), { run: true, clearFlag: false, stranded: true });
  check('log row ok carries ms', recomputeLogRow_('ok', 41234.4), { job: 'recompute', status: 'ok', detail: '41234 ms' });
  check('log row error carries the message', recomputeLogRow_('error', 5, 'Exceeded maximum execution time'), { job: 'recompute', status: 'error', detail: 'Exceeded maximum execution time' });
  check('log row error is never blank', recomputeLogRow_('error', 0, '').detail, 'unknown error');
  check('log row aborted is warn', recomputeLogRow_('aborted', 9, 'x').status, 'warn');
  check('log row busy is warn, not a throw', recomputeLogRow_('busy', 0, 'y').status, 'warn');
  check('log row killed is error', recomputeLogRow_('killed', 0, '2026-11-28T10:00:00.000Z').status, 'error');
  check('log detail is capped', recomputeLogRow_('error', 0, 'e'.repeat(900)).detail.length, 500);
  check('log row ts is the run START, so newer-than-apply means it read after the apply', recomputeLogRow_('ok', 90000, '', 1764324000000).ts.getTime(), 1764324000000);
  check('no start given: no ts (logSystem_ stamps now)', 'ts' in recomputeLogRow_('busy', 0, 'y'), false);
  check('column A unchanged', sameHandleColumn_(['a', 'b', ''], ['a', 'b', '']), true);
  check('row inserted at the top', sameHandleColumn_(['a', 'b'], ['new', 'a', 'b']), false);
  check('same length, shifted', sameHandleColumn_(['a', 'b'], ['b', 'a']), false);
  check('handle renamed by hand', sameHandleColumn_(['a', 'b'], ['a', 'b2']), false);
  check('row deleted', sameHandleColumn_(['a', 'b'], ['a']), false);
})();

console.log('\n--- Tickets width ---');
check('T_LAST is 45', T_LAST, 45);
check('TICKET_HEADERS has 45 columns', TICKET_HEADERS.length, 45);

console.log('\n--- misc ---');
check('daysBetween floors', daysBetween_(new Date(2026,0,1), new Date(2026,0,13)), 12);
check('median even', median_([1,2,3,4]), 2.5);
check('median odd', median_([5,1,3]), 3);

console.log('\n' + (fail === 0 ? 'ALL ' + pass + ' PASSED' : pass + ' passed, ' + fail + ' FAILED'));
process.exit(fail === 0 ? 0 : 1);
