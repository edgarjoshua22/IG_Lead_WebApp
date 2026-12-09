const { test } = require('node:test');
const assert = require('node:assert');
const S = require('../03_sheet/sheets/schema');
const T = require('../03_sheet/sheets/tickets');
const { dublinStamp } = require('../03_sheet/sheets/time');
const { createFakeSheet } = require('./helpers/fake-sheet');
const plan = require('../02_match/templates/plan');
const io = require('../02_match/templates/sheet-io');

const T0 = Date.parse('2026-11-27T10:00:00Z');
const tmpl = (id, kind, msgs) => ({ template_id: id, kind, post_id: kind === 'killshot' ? 'p1' : '', msgs, active: true });
const KILL = tmpl('t_kill', 'killshot', ['Hi, loved your reel about squats today', 'Fancy a quick chat about it?', 'Let me know either way']);
const WELC = tmpl('t_wel', 'welcome', ['Welcome to the community, so glad you joined us']);
const seqOf = (handle, startTs, texts) => ({
  handle, display_name: handle, startTs, endTs: startTs + texts.length * 1000, day: dublinStamp(new Date(startTs)).slice(0, 10),
  msgs: texts.map((text, i) => ({ text, ts: startTs + i * 1000, post: '' })), blocked: false, label: '',
});
const killSeq = (h, ts = T0) => seqOf(h, ts, KILL.msgs);
const base = (o) => ({ sequences: [], templates: [KILL, WELC], existingSends: [], source: 'nightly', ...o });

test('sendId stable and startTs sensitive', () => {
  const a = plan.sendId('bea', 't_kill', T0);
  assert.match(a, /^s_[0-9a-f]{16}$/);
  assert.strictEqual(a, plan.sendId('bea', 't_kill', T0));
  assert.notStrictEqual(a, plan.sendId('bea', 't_kill', T0 + 1));
});

test('people not messages: 3 msgs one row, killshots 1', () => {
  const { rows } = plan.planSends(base({ sequences: [killSeq('bea')] }));
  assert.strictEqual(rows.length, 1);
  const r = rows[0];
  assert.deepStrictEqual([r.kind, r.post_id, r.match, r.reviewed_by, r.worker, r.source], ['killshot', 'p1', 'full', '', '', 'nightly']);
  assert.strictEqual(r.sent_at, dublinStamp(new Date(T0)));
  assert.strictEqual(r.template_id, 't_kill');
  const c = plan.countDay({ day: '2026-11-27', sends: rows, callBookings: new Map() });
  assert.deepStrictEqual(c, { date: '2026-11-27', welcome_dms: 0, killshots: 1, call_bookings: 0 });
});

test('dedupe against existing, rejected, and same run', () => {
  const ex = (m, h = 'bea', rb = '') => ({ send_id: 'x', sent_at: '2026-11-20 09:00:00', handle: h, template_id: 't_kill', kind: 'killshot', match: m, reviewed_by: rb });
  const p = (existingSends, sequences = [killSeq('bea')]) => plan.planSends(base({ existingSends, sequences })).rows.length;
  assert.strictEqual(p([ex('full')]), 0);
  assert.strictEqual(p([ex('partial')]), 0);
  assert.strictEqual(p([ex('full', '@Bea')]), 0);
  assert.strictEqual(p([ex('rejected', 'bea', 'edgar')]), 1);
  assert.strictEqual(p([], [killSeq('bea', T0), killSeq('bea', T0 + 3600000)]), 1);
  const first = plan.planSends(base({ sequences: [killSeq('bea', T0 + 3600000), killSeq('bea', T0)] })).rows[0];
  assert.strictEqual(first.sent_at, dublinStamp(new Date(T0)));
});

test('blocked', () => {
  const s = { ...killSeq('bea'), blocked: true };
  const r = plan.planSends(base({ sequences: [s] }));
  assert.strictEqual(r.rows.length, 0);
  assert.deepStrictEqual(r.review, [{ send_id: null, handle: 'bea', day: s.day, template_id: '', alternatives: [], perMsg: [], reason: 'blocked' }]);
  assert.strictEqual(plan.planSends(base({ sequences: [s], countBlocked: true })).rows.length, 1);
});

test('partial gives row and review; ambiguous gives alternatives', () => {
  const partial = seqOf('cat', T0, [KILL.msgs[0], KILL.msgs[1]]);
  const r = plan.planSends(base({ sequences: [partial] }));
  assert.strictEqual(r.rows.length, 1);
  assert.strictEqual(r.rows[0].match, 'partial');
  assert.strictEqual(r.rows[0].reviewed_by, '');
  assert.strictEqual(r.review.length, 1);
  assert.strictEqual(r.review[0].reason, 'partial');
  assert.strictEqual(r.review[0].send_id, r.rows[0].send_id);
  assert.strictEqual(r.review[0].template_id, 't_kill');
  assert.strictEqual(plan.countDay({ day: partial.day, sends: r.rows, callBookings: new Map() }).killshots, 0);

  const A = tmpl('t_a', 'killshot', ['Hello there, how is your week going so far?']);
  const B = tmpl('t_b', 'killshot', ['Hello there, how is your week going so far?']);
  const amb = plan.planSends(base({ templates: [A, B], sequences: [seqOf('dee', T0, A.msgs)] }));
  assert.strictEqual(amb.review.length, 1);
  assert.strictEqual(amb.review[0].reason, 'ambiguous');
  assert.deepStrictEqual(amb.review[0].alternatives, ['t_b']);
  assert.strictEqual(amb.rows.length, 1);
  assert.strictEqual(amb.rows[0].template_id, 't_a');
});

test('two full matches in one burst give two rows', () => {
  const s = seqOf('eve', T0, [...WELC.msgs, ...KILL.msgs]);
  const { rows } = plan.planSends(base({ sequences: [s] }));
  assert.deepStrictEqual(rows.map((r) => r.template_id).sort(), ['t_kill', 't_wel']);
  assert.notStrictEqual(rows[0].send_id, rows[1].send_id);
  const c = plan.countDay({ day: s.day, sends: rows, callBookings: new Map([[s.day, 3]]) });
  assert.deepStrictEqual([c.welcome_dms, c.killshots, c.call_bookings], [1, 1, 3]);
});

test('countDay rules', () => {
  const r = (o) => ({ send_id: 'a', sent_at: '2026-11-27 09:00:00', handle: 'h', template_id: 't', kind: 'killshot', match: 'full', reviewed_by: '', ...o });
  const sends = [
    r({ send_id: '1' }), r({ send_id: '1' }),
    r({ send_id: '2', match: 'partial' }),
    r({ send_id: '3', match: 'partial', reviewed_by: 'edgar' }),
    r({ send_id: '4', match: 'rejected', reviewed_by: 'edgar' }),
    r({ send_id: '5', sent_at: '2026-11-26 23:59:59' }),
    r({ send_id: '6', kind: 'welcome' }),
  ];
  const c = plan.countDay({ day: '2026-11-27', sends, callBookings: new Map() });
  assert.deepStrictEqual(c, { date: '2026-11-27', welcome_dms: 1, killshots: 2, call_bookings: 0 });
  assert.strictEqual(plan.isCounted(r({ match: 'partial' })), false);
});

test('excluded handles still counted (planner takes no ticket filter)', () => {
  const { rows } = plan.planSends(base({ sequences: [killSeq('mr_m')] }));
  assert.strictEqual(rows.length, 1);
});

const mk = (extra) => createFakeSheet({ Sends: [S.NEW_TABS.Sends], Templates: [S.NEW_TABS.Templates], Tickets: [S.TICKET_COLUMNS.slice()], ...extra });

test('sheet-io loadSends: serial sent_at to stamps, blanks', async () => {
  const f = mk();
  f.rows('Sends').push(['s1', T.serial('2026-11-27 09:00:00'), 'bea', 't_kill', 'killshot', '', 'full', '', '', 'nightly']);
  f.rows('Sends').push(['s2', '', 'cat', 't_wel', 'welcome', '', 'partial', 'edgar', '', 'nightly']);
  const out = await io.loadSends(f.client);
  assert.strictEqual(out[0].sent_at, '2026-11-27 09:00:00');
  assert.strictEqual(out[1].sent_at, '');
  assert.strictEqual(out[1].reviewed_by, 'edgar');
  assert.strictEqual(out[0].post_id, '');
});

test('sheet-io loadTemplates: msgs mapping, skips blank id and empty msgs', async () => {
  const f = mk();
  const t = f.rows('Templates');
  t.push(['t_kill', 'killshot', 'p1', 'one', 'two', '', true, '', 'e']);
  t.push(['', 'killshot', '', 'x', '', '', true, '', '']);
  t.push(['t_empty', 'welcome', '', '', '  ', '', true, '', '']);
  t.push([' t_off ', 'welcome', '', 'hi', '', '', false, '', '']);
  const out = await io.loadTemplates(f.client);
  assert.deepStrictEqual(out.map((x) => x.template_id), ['t_kill', 't_off']);
  assert.deepStrictEqual(out[0].msgs, ['one', 'two']);
  assert.strictEqual(out[0].active, true);
  assert.strictEqual(out[1].active, false);
});

test('sheet-io callBookingsByDate counts per Dublin date, ignores blanks', async () => {
  const f = mk();
  const col = S.COL.call_booked_at - 1;
  let n = 0;
  const row = (v) => {
    const r = new Array(S.TICKET_COLUMNS.length).fill('');
    r[0] = 'h' + (n++);
    r[col] = v;
    return r;
  };
  f.rows('Tickets').push(row(T.serial('2026-11-27 09:00:00')), row(T.serial('2026-11-27 17:30:00')), row(''), row('2026-11-28 08:00:00'), row('2026-11-28'));
  const m = await io.callBookingsByDate(f.client);
  assert.strictEqual(m.get('2026-11-27'), 2);
  assert.strictEqual(m.get('2026-11-28'), 2);
  assert.strictEqual(m.size, 2);
});
