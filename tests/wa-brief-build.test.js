const test = require('node:test');
const assert = require('node:assert/strict');
const { buildBrief } = require('../04_whatsapp/whatsapp/brief-build');

// 2026-11-30 is a Monday; 09:00 UTC is 09:00 Dublin (GMT).
const NOW = new Date('2026-11-30T09:00:00Z');
const day = (ymd) => Date.parse(`${ymd}T12:00:00Z`);
const none = () => ({ excluded: false, reason: '' });
const mk = (h, extra = {}) => ({ handle: h, ...extra });
const run = (o) => buildBrief({ isExcluded: none, now: NOW, staleSince: null, lastMsgs: {}, tickets: [], ...o });
const lines = (s) => s.split('\n');

test('needs-you-today newest first with days waiting', () => {
  const out = run({
    tickets: [mk('lead_a'), mk('lead_b'), mk('lead_c')],
    lastMsgs: {
      lead_a: { sender: 'lead', ts: day('2026-11-29'), display_name: 'Alpha One' },
      lead_b: { sender: 'lead', ts: day('2026-11-27'), display_name: 'Beta' },
      lead_c: { sender: 'lead', ts: day('2026-11-30'), display_name: 'Gamma' },
    },
  });
  assert.match(out, /^Good morning Coach! Here's your brief for Monday\.$/m);
  const l = lines(out);
  const i = l.indexOf('*Needs you today* (3)');
  assert.ok(i >= 0);
  assert.equal(l[i + 1], '• Gamma (@lead_c) - today');
  assert.equal(l[i + 2], '• Alpha (@lead_a) - 1 day ago');
  assert.equal(l[i + 3], '• Beta (@lead_b) - 3 days ago');
});

test('thread sections include a newest message 30 Dublin days old and exclude 31, across the DST change', () => {
  // Now is Tue 2026-04-07 09:00 Dublin (IST). Clocks went forward on 2026-03-29, so the window straddles it.
  const now = new Date('2026-04-07T08:00:00Z');
  const ts = (iso) => Date.parse(iso);
  const out = buildBrief({
    isExcluded: none, now, staleSince: null,
    tickets: [mk('in30'), mk('out31'), mk('f30'), mk('f31')].map((t) => ({ ...t, next_action_due: t.handle.startsWith('f') ? '2026-04-01' : '' })),
    lastMsgs: {
      in30: { sender: 'lead', ts: ts('2026-03-08T00:30:00Z'), display_name: 'In' },     // 30 calendar days back
      out31: { sender: 'lead', ts: ts('2026-03-07T23:30:00Z'), display_name: 'Out' },   // 31 days back
      f30: { sender: 'Coach', ts: ts('2026-03-08T23:59:00Z'), display_name: 'Fa' },
      f31: { sender: 'Coach', ts: ts('2026-03-07T12:00:00Z'), display_name: 'Fb' },
    },
  });
  assert.match(out, /\*Needs you today\* \(1\)\n• In \(@in30\) - 30 days ago/);
  assert.ok(!out.includes('@out31'));
  assert.match(out, /\*Follow-ups\* \(1\)\n• Fa \(@f30\) - 30 days ago/);
  assert.ok(!out.includes('@f31'));
});

test('a follow-up sent today reads "since your last message today"', () => {
  const out = run({ tickets: [mk('lead_a', { next_action_due: '2026-11-30' })], lastMsgs: { lead_a: { sender: 'Coach', ts: day('2026-11-30'), display_name: 'Alpha' } } });
  assert.ok(lines(out).includes('• Alpha (@lead_a) - today'));
});

test('calls are not age-limited and a date-only call_datetime has no time', () => {
  const out = run({
    tickets: [mk('lead_a', { call_datetime: '2026-11-30' }), mk('lead_b', { call_datetime: '2026-12-01' }), mk('lead_c', { call_datetime: '2026-11-30 15:30' })],
    lastMsgs: { lead_a: { sender: 'lead', ts: day('2025-01-01'), display_name: 'Alpha' } },
  });
  const l = lines(out);
  assert.ok(l.includes('• Today - Alpha (@lead_a)'));
  assert.ok(l.includes('• Tomorrow - @lead_b'));
  assert.ok(l.includes('• Today 15:30 - @lead_c'));
  assert.ok(!out.includes('00:00'));
  assert.ok(!out.includes('@lead_a) - waiting'), 'the 2025 thread is too old for Needs you today');
});

test('follow-up by due date and by 3-day silence', () => {
  const out = run({
    tickets: [
      mk('lead_a', { next_action_due: '2026-11-30' }),
      mk('lead_b', { next_action_due: '2026-12-02' }),
      mk('lead_c'),
      mk('lead_d'),
    ],
    lastMsgs: {
      lead_a: { sender: 'Coach', ts: day('2026-11-29'), display_name: 'Alpha' },
      lead_b: { sender: 'Coach', ts: day('2026-11-20'), display_name: 'Beta' },
      lead_c: { sender: 'Coach', ts: day('2026-11-27'), display_name: 'Gamma' },
      lead_d: { sender: 'Coach', ts: day('2026-11-28'), display_name: 'Delta' },
    },
  });
  const l = lines(out);
  const i = l.indexOf('*Follow-ups* (2)');
  assert.ok(i >= 0, out);
  assert.equal(l[i + 1], '• Alpha (@lead_a) - 1 day ago');
  assert.equal(l[i + 2], '• Gamma (@lead_c) - 3 days ago');
  assert.ok(!out.includes('lead_b') && !out.includes('lead_d'));
});

test('excluded and unclear leads never appear', () => {
  const out = run({
    isExcluded: (h) => ({ excluded: h === 'lead_x', reason: 'client' }),
    tickets: [mk('lead_x'), mk('lead_u', { gender: 'unclear' }), mk('lead_ok', { gender: 'F' })],
    lastMsgs: {
      lead_x: { sender: 'lead', ts: day('2026-11-28'), display_name: 'Xray' },
      lead_u: { sender: 'lead', ts: day('2026-11-28'), display_name: 'Uniform' },
      lead_ok: { sender: 'lead', ts: day('2026-11-28'), display_name: 'Okay' },
    },
  });
  assert.ok(!out.includes('lead_x') && !out.includes('lead_u'));
  assert.ok(out.includes('lead_ok'));
  assert.ok(out.includes('*Needs you today* (1)'));
});

test('11 needs gives 10 bullets and "+1 more"', () => {
  const tickets = [];
  const lastMsgs = {};
  for (let i = 1; i <= 11; i++) {
    tickets.push(mk(`lead_${i}`));
    lastMsgs[`lead_${i}`] = { sender: 'lead', ts: day('2026-11-29') - i * 1000, display_name: 'Test' };
  }
  const l = lines(run({ tickets, lastMsgs }));
  const i = l.indexOf('*Needs you today* (11)');
  assert.ok(i >= 0);
  assert.equal(l.slice(i + 1, i + 11).filter((x) => x.startsWith('• ')).length, 10);
  assert.equal(l[i + 11], '... +1 more');
});

test('empty section says None today', () => {
  const l = lines(run({}));
  const i = l.indexOf('*Needs you today* (0)');
  assert.ok(i >= 0);
  assert.equal(l[i + 1], 'None today');
  assert.ok(l.includes('*Follow-ups* (0)'));
  assert.equal(l[l.indexOf('*Calls*') + 1], 'None today');
});

test('calls today/tomorrow and zoom link owed', () => {
  const out = run({
    tickets: [
      mk('lead_a', { call_datetime: '2026-11-30 14:00' }),
      mk('lead_b', { call_datetime: '2026-12-01 09:30:00' }),
      mk('lead_c', { call_datetime: '2026-12-02 10:00' }),
      mk('lead_d', { stage: '5-Call Agreed' }),
      mk('lead_e', { call_agreed_at: '2026-11-25', zoom_link_sent: true }),
      mk('lead_f', { stage: '5-Call Agreed', call_booked_at: '2026-11-26' }),
    ],
    lastMsgs: {
      lead_a: { display_name: 'Alpha' }, lead_b: { display_name: 'Beta' }, lead_d: { display_name: 'Delta' },
    },
  });
  const l = lines(out);
  const i = l.indexOf('*Calls*');
  assert.deepEqual(l.slice(i + 1), [
    '• Today 14:00 - Alpha (@lead_a)',
    '• Tomorrow 09:30 - Beta (@lead_b)',
    '• Zoom link owed - Delta (@lead_d)',
  ]);
});

test('stale first line', () => {
  const out = run({ staleSince: '2026-11-29 23:30:00' });
  assert.equal(lines(out)[0], "Heads up: this morning's update didn't finish, so this is based on 2026-11-29 23:30:00.");
  assert.ok(out.includes('Good morning Coach!'));
  assert.ok(!run({}).includes('Heads up'));
});

test('no handle-less bullet breaks when display_name is emoji only', () => {
  const out = run({
    tickets: [mk('lead_a'), mk('lead_b')],
    lastMsgs: {
      lead_a: { sender: 'lead', ts: day('2026-11-28'), display_name: '😀🔥' },
      lead_b: { sender: 'lead', ts: day('2026-11-28'), display_name: '' },
    },
  });
  assert.ok(out.includes('• @lead_a - 2 days ago'));
  assert.ok(out.includes('• @lead_b - 2 days ago'));
});

test('days counted in Dublin days across the 2026-10-25 DST change', () => {
  // Message 2026-10-24 23:30 Dublin (BST) = 22:30Z; now 2026-10-26 00:30 Dublin (GMT) = 00:30Z. 2 calendar days, ~26h.
  const out = buildBrief({
    isExcluded: none,
    tickets: [mk('lead_a')],
    lastMsgs: { lead_a: { sender: 'lead', ts: Date.parse('2026-10-24T22:30:00Z'), display_name: 'Alpha' } },
    now: new Date('2026-10-26T00:30:00Z'),
    staleSince: null,
  });
  assert.ok(out.includes('• Alpha (@lead_a) - 2 days ago'), out);
  assert.match(out, /brief for Monday\./);
});

test('accepts loadTickets shape {header, rows}', () => {
  const out = run({
    tickets: { header: ['handle', 'stage'], rows: [['lead_a', '5-Call Agreed']] },
    lastMsgs: { lead_a: { display_name: 'Alpha' } },
  });
  assert.ok(out.includes('• Zoom link owed - Alpha (@lead_a)'));
});

test('each lead gets her own last message as one italic line, cleaned and cut at 80 chars (Edgar 2026-12-09)', () => {
  const { quote } = require('../04_whatsapp/whatsapp/brief-build');
  assert.equal(quote('Hi *there*\nis it _online_?'), '   _“Hi there is it online?”_');
  assert.equal(quote('   '), '');
  assert.equal(quote(undefined), '');
  const long = quote('word '.repeat(30));
  assert.ok(long.endsWith('…”_') && long.length <= 80 + 8, long);
  const out = run({
    tickets: [mk('lead_a'), mk('lead_b')],
    lastMsgs: {
      lead_a: { sender: 'lead', ts: day('2026-11-26'), display_name: 'Alpha', said: 'How much is it?' },
      lead_b: { sender: 'lead', ts: day('2026-11-30'), display_name: 'Beta' },
    },
  });
  const l = lines(out);
  const i = l.indexOf('• Alpha (@lead_a) - 4 days ago');
  assert.ok(i > 0, out);
  assert.equal(l[i + 1], '   _“How much is it?”_');
  assert.equal(l[l.indexOf('• Beta (@lead_b) - today') + 1], '• Alpha (@lead_a) - 4 days ago', 'no message text, no italic line');
});
