'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeSheet } = require('./helpers/fake-sheet');
const S = require('../03_sheet/sheets/schema');
const io = require('../04_whatsapp/whatsapp/sheet-io');
const tabs = require('../03_sheet/sheets/tabs');
const { createService, scrub } = require('../04_whatsapp/whatsapp/service');

const OH = S.NEW_TABS.Outbox;
const SH = S.NEW_TABS.SystemLog;
const COACH = '+353 87 111 2222';
const SELF = '+353 86 333 4444';
const T0 = Date.UTC(2026, 10, 29, 12, 0, 0); // Dublin = UTC in November
const orow = (o) => OH.map((h) => (o[h] === undefined ? '' : o[h]));
const srow = (o) => SH.map((h) => (o[h] === undefined ? '' : o[h]));

function setup({ rows = [], sys = [], paused = false, recipient = COACH, self = SELF, toSelf = false, waState = 'ready', extraConfig = [], spawnChild, store, exit, startTimeoutMs, extraTabs = {} } = {}) {
  const sheet = createFakeSheet({
    ...extraTabs,
    Outbox: [OH.slice(), ...rows.map(orow)],
    SystemLog: [SH.slice(), ...sys.map(srow)],
    Config: [['SETTING', 'VALUE', 'NOTES'], ['wa_paused', paused], ['whatsapp_recipient', recipient], ['whatsapp_self', self], ...extraConfig],
  });
  const sent = [];
  const wa = {
    st: waState, result: null,
    state() { return this.st; },
    async refresh() {},
    async send(digits, body) { sent.push({ digits, body }); return this.result || { ok: true }; },
  };
  const logs = [];
  const state = { now: T0 };
  const saved = [];
  const svc = createService({ client: sheet.client, wa, clock: () => state.now, store: store || { save: (s) => saved.push(s) }, toSelf, log: (l) => logs.push(l), spawnChild, sheet: 'live', ...(exit ? { exit } : {}), ...(startTimeoutMs ? { startTimeoutMs } : {}) });
  return { sheet, wa, sent, logs, state, svc, saved };
}
const approved = (id, extra = {}) => ({ outbox_id: id, created_at: '2026-11-29 09:00:00', kind: 'outbounds', recipient: 'coach', body: 'Body ' + id, status: 'approved', approved_by: 'sheet', ...extra });
const outbox = (sheet) => io.loadOutbox(sheet.client);
const sysLog = async (sheet) => (await tabs.readTab(sheet.client, 'SystemLog')).rows;

test('tick sends an approved row and marks it sent', async () => {
  const c = setup({ rows: [approved('o1')] });
  await c.svc.tick();
  assert.deepEqual(c.sent, [{ digits: '353871112222', body: 'Body o1' }]);
  const [r] = await outbox(c.sheet);
  assert.equal(r.status, 'sent');
  assert.ok(r.sent_at);
  const log = await sysLog(c.sheet);
  assert.ok(log.some((x) => x[1] === 'wa' && x[2] === 'ok' && /o1 outbounds sent/.test(x[3])));
});

test('failed send marks failed with error and queues a failed notice', async () => {
  const c = setup({ rows: [approved('o1')] });
  c.wa.result = { ok: false, error: 'chat did not open' };
  await c.svc.tick();
  const rows = await outbox(c.sheet);
  const r = rows.find((x) => x.outbox_id === 'o1');
  assert.equal(r.status, 'failed');
  assert.equal(r.error, 'chat did not open');
  const n = rows.filter((x) => x.kind === 'notice');
  assert.equal(n.length, 1);
  assert.match(n[0].body, /WhatsApp send failed \(o1, outbounds\): chat did not open/);
});

test('an unconfirmed send is marked check, not failed, and is never resent', async () => {
  const c = setup({ rows: [approved('o1')] });
  c.wa.result = { ok: false, unconfirmed: true, error: 'unconfirmed: timeout' };
  await c.svc.tick();
  c.state.now += 61000;
  await c.svc.tick();
  assert.equal(c.sent.filter((s) => s.body === 'Body o1').length, 1);
  const rows = await outbox(c.sheet);
  assert.equal(rows.find((x) => x.outbox_id === 'o1').status, 'check');
  assert.ok(rows.some((x) => x.kind === 'notice' && /may or may not have gone/.test(x.body)));
});

test('an unconfirmed notice to Edgar is marked check and creates no further notice', async () => {
  const c = setup({ rows: [approved('n1', { kind: 'notice', recipient: 'self', approved_by: 'auto' })] });
  c.wa.result = { ok: false, unconfirmed: true, error: 'unconfirmed: timeout' };
  for (let i = 0; i < 4; i++) { await c.svc.tick(); c.state.now += 61000; }
  const rows = await outbox(c.sheet);
  assert.equal(rows.find((x) => x.outbox_id === 'n1').status, 'check');
  assert.equal(rows.length, 1, 'no new notice rows');
  assert.equal(c.sent.length, 1);
  assert.ok((await sysLog(c.sheet)).some((x) => x[1] === 'wa' && x[2] === 'error' && /n1 notice check/.test(x[3])));
});

test('in to-self mode the check notice points at the own chat', async () => {
  const c = setup({ rows: [approved('o1')], toSelf: true });
  c.wa.result = { ok: false, unconfirmed: true, error: 'unconfirmed: timeout' };
  await c.svc.tick();
  const n = (await outbox(c.sheet)).filter((x) => x.kind === 'notice');
  assert.equal(n.length, 1);
  assert.match(n[0].body, /Outbox o1 may or may not have gone\. Look at your own chat/);
});

test('startup: a notice to Edgar left sending becomes check without a new notice', async () => {
  const c = setup({ rows: [approved('n1', { kind: 'notice', recipient: 'self', approved_by: 'auto', status: 'sending' })] });
  await c.svc.startup();
  const rows = await outbox(c.sheet);
  assert.equal(rows.find((x) => x.outbox_id === 'n1').status, 'check');
  assert.equal(rows.length, 1);
});

test('a sheet write failure after a successful send never resends in the same process', async () => {
  const c = setup({ rows: [approved('o1')] });
  let armed = false;
  let failed = 0;
  const realSend = c.wa.send.bind(c.wa);
  c.wa.send = async (d, b) => { const r = await realSend(d, b); armed = true; return r; };
  // upsert writes through batchUpdate (structural), so fail the one 'sent' write there, once.
  c.sheet.hooks.beforeStructural = (reqs) => {
    if (armed && JSON.stringify(reqs).includes('"sent"')) { armed = false; failed++; throw Object.assign(new Error('boom'), { status: 400 }); }
  };
  await c.svc.tick();
  assert.equal(failed, 1);
  assert.equal(c.sent.length, 1);
  assert.equal((await outbox(c.sheet))[0].status, 'sending');
  assert.ok(c.logs.some((l) => /status write failed \(will retry\)/.test(l)));
  c.state.now += 61000;
  await c.svc.tick();
  c.state.now += 61000;
  await c.svc.tick();
  assert.equal(c.sent.length, 1);
  assert.equal((await outbox(c.sheet))[0].status, 'sent'); // the retried write landed
});

test('a re-approved sent row is never sent again and does not block newer rows', async () => {
  const c = setup({ rows: [approved('o1', { status: 'sent', sent_at: '2026-11-29 08:00:00' }), approved('o2', { created_at: '2026-11-29 09:05:00' })] });
  c.sheet.setCell('Outbox', 2, OH.indexOf('status') + 1, 'approved'); // Edgar re-approves the sent row
  await c.svc.tick();
  c.state.now += 61000;
  await c.svc.tick();
  assert.deepEqual(c.sent.map((x) => x.body), ['Body o2']);
  assert.equal(c.logs.filter((l) => /refusing o1/.test(l)).length, 1);
});

test('a sent id stays blocked for the process even if the sheet later says approved', async () => {
  const c = setup({ rows: [approved('o1')] });
  await c.svc.tick();
  c.sheet.setCell('Outbox', 2, OH.indexOf('status') + 1, 'approved');
  c.sheet.setCell('Outbox', 2, OH.indexOf('sent_at') + 1, '');
  c.state.now += 61000;
  await c.svc.tick();
  assert.equal(c.sent.length, 1);
});

test('a re-approved check row (blank sent_at) is resent', async () => {
  const c = setup({ rows: [approved('o1')] });
  c.wa.result = { ok: false, unconfirmed: true, error: 'unconfirmed: x' };
  await c.svc.tick();
  assert.equal((await outbox(c.sheet)).find((x) => x.outbox_id === 'o1').status, 'check');
  c.wa.result = null;
  c.sheet.setCell('Outbox', 2, OH.indexOf('status') + 1, 'approved');
  c.state.now += 61000;
  await c.svc.tick();
  assert.equal(c.sent.filter((x) => x.body === 'Body o1').length, 2);
  assert.equal((await outbox(c.sheet)).find((x) => x.outbox_id === 'o1').status, 'sent');
});

test('approval is re-checked at send time: un-approved, edited body, paused', async () => {
  const col = (n) => OH.indexOf(n) + 1;
  let c = setup({ rows: [approved('o1')] });
  c.wa.refresh = async () => c.sheet.setCell('Outbox', 2, col('status'), 'pending');
  await c.svc.tick();
  assert.equal(c.sent.length, 0);
  assert.equal((await outbox(c.sheet))[0].status, 'pending');

  c = setup({ rows: [approved('o1')] });
  c.wa.refresh = async () => c.sheet.setCell('Outbox', 2, col('body'), 'Edited body');
  await c.svc.tick();
  assert.deepEqual(c.sent.map((x) => x.body), ['Edited body']);

  c = setup({ rows: [approved('o1')] });
  c.wa.refresh = async () => c.sheet.setCell('Config', 2, 2, true);
  await c.svc.tick();
  assert.equal(c.sent.length, 0);
  assert.equal((await outbox(c.sheet))[0].status, 'approved');
});

test('the send gap and sent_at use the clock at send time', async () => {
  const c = setup({ rows: [approved('o1')] });
  const realSend = c.wa.send.bind(c.wa);
  c.wa.send = async (d, b) => { const r = await realSend(d, b); c.state.now += 90000; return r; };
  await c.svc.tick();
  const { stampOf } = require('../04_whatsapp/whatsapp/partial');
  assert.equal(stampOf((await outbox(c.sheet))[0].sent_at), '2026-11-29 12:01:30');
});

test('startup check notice for a sending row', async () => {
  const c = setup({ rows: [approved('o1', { status: 'sending' })] });
  await c.svc.startup();
  const rows = await outbox(c.sheet);
  assert.equal(rows.find((x) => x.outbox_id === 'o1').status, 'check');
  assert.ok(rows.some((x) => x.kind === 'notice' && /Outbox o1 may or may not have gone/.test(x.body)));
  assert.equal(c.sent.length, 0);
});

test('wa_paused sends nothing but still heartbeats', async () => {
  const c = setup({ rows: [approved('o1')], paused: true });
  await c.svc.tick();
  await c.svc.heartbeat();
  assert.equal(c.sent.length, 0);
  const log = await sysLog(c.sheet);
  const hb = log.find((x) => x[1] === 'wa' && x[2] === 'heartbeat');
  assert.equal(hb[3], 'state=paused sent_today=0 self_today=0');
});

test('a missing wa_paused key fails closed too', async () => {
  const c = setup({ rows: [approved('o1')] });
  c.sheet.rows('Config').splice(1, 1);
  await c.svc.tick();
  assert.equal(c.sent.length, 0);
});

test('to-self routes coach rows to self with prefix', async () => {
  const c = setup({ rows: [approved('o1')], toSelf: true });
  await c.svc.tick();
  assert.deepEqual(c.sent, [{ digits: '353863334444', body: '[TEST → Coach] Body o1' }]);
  const [r] = await outbox(c.sheet);
  assert.equal(r.status, 'cancelled'); // never 'sent': a real row can be recreated afterwards
  assert.equal(r.error, 'to-self test delivery');
  assert.equal(r.sent_at, '');
});

test('a bad recipient is failed and never sent', async () => {
  const c = setup({ rows: [approved('o1', { recipient: 'bob' })] });
  await c.svc.tick();
  const r = (await outbox(c.sheet)).find((x) => x.outbox_id === 'o1');
  assert.equal(r.status, 'failed');
  assert.equal(r.error, 'bad recipient');
  assert.equal(c.sent.length, 0);
});

test('an unusable number fails the row with a masked error', async () => {
  const c = setup({ rows: [approved('o1')], recipient: '087 12' });
  await c.svc.tick();
  const r = (await outbox(c.sheet)).find((x) => x.outbox_id === 'o1');
  assert.equal(r.status, 'failed');
  assert.match(r.error, /whatsapp_recipient.*…/);
  assert.equal(c.sent.length, 0);
});

test('logged-out incident logs one error and one loggedOut notice when back', async () => {
  const c = setup({ rows: [approved('o1')], waState: 'logged-out' });
  await c.svc.tick();
  c.state.now += 61000;
  await c.svc.tick();
  const log = await sysLog(c.sheet);
  assert.equal(log.filter((x) => x[1] === 'wa' && x[2] === 'error').length, 1);
  assert.equal(c.sent.length, 0);
  c.wa.st = 'ready';
  c.state.now += 61000;
  await c.svc.tick();
  c.state.now += 61000;
  await c.svc.tick();
  const rows = await outbox(c.sheet);
  assert.equal(rows.filter((x) => x.kind === 'notice' && /WhatsApp was logged out from/.test(x.body)).length, 1);
  assert.equal(c.sent.some((s) => s.body === 'Body o1'), true);
});

test('reader trip row gives one tripped notice', async () => {
  const c = setup({ sys: [{ ts: '2026-11-29 11:30:00', job: 'reader', status: 'error', detail: 'trip: api 429' }] });
  await c.svc.tick();
  c.state.now += 61000;
  await c.svc.tick();
  const n = (await outbox(c.sheet)).filter((x) => x.kind === 'notice' && /breaker tripped/.test(x.body));
  assert.equal(n.length, 1);
  assert.match(n[0].body, /trip: api 429/);
});

test('notice cap writes one SystemLog error and stops notices', async () => {
  const rows = [];
  for (let i = 0; i < 30; i++) rows.push({ outbox_id: 'n' + i, created_at: '2026-11-29 08:00:00', kind: 'notice', recipient: 'self', body: 'x' + i, status: 'sent', sent_at: '2026-11-29 08:30:00' });
  const c = setup({ rows, sys: [{ ts: '2026-11-29 11:30:00', job: 'reader', status: 'error', detail: 'trip: dom' }] });
  await c.svc.tick();
  c.state.now += 61000;
  await c.svc.tick();
  assert.equal((await outbox(c.sheet)).length, 30);
  const log = await sysLog(c.sheet);
  assert.equal(log.filter((x) => x[1] === 'wa' && x[2] === 'error' && x[3] === 'notice cap hit').length, 1);
});

test('log lines never contain a full number', async () => {
  const c = setup({ rows: [approved('o1'), approved('o2', { recipient: 'self', created_at: '2026-11-29 09:01:00' })], toSelf: true });
  c.wa.result = { ok: false, error: 'rejected 353871112222 and +353 86 333 4444' };
  await c.svc.tick();
  await c.svc.heartbeat();
  const all = c.logs.join('\n') + JSON.stringify(c.saved);
  assert.ok(c.logs.length > 0);
  assert.doesNotMatch(all, /\d{7,}/);
  assert.doesNotMatch(all, /353\s?8\d/);
  assert.equal(scrub('call 353871112222 now'), 'call …222 now');
  assert.doesNotMatch(JSON.stringify(await outbox(c.sheet)), /\d{9,}/);
  assert.doesNotMatch(JSON.stringify(await sysLog(c.sheet)), /\d{9,}/);
});

test('sends are at least 10 s apart and one per tick', async () => {
  const c = setup({ rows: [approved('o1'), approved('o2', { created_at: '2026-11-29 09:01:00' })] });
  await c.svc.tick();
  assert.equal(c.sent.length, 1);
  c.state.now += 5000;
  await c.svc.tick();
  assert.equal(c.sent.length, 1);
  c.state.now += 61000;
  await c.svc.tick();
  assert.equal(c.sent.length, 2);
});

test('ctl pause/resume write wa_paused, send-test queues a notice, status prints masked state only', async () => {
  const ctl = require('../04_whatsapp/whatsapp/ctl');
  const c = setup();
  const out = [];
  const o = (l) => out.push(l);
  await ctl.run(['pause'], { client: c.sheet.client, out: o });
  assert.equal((await io.readConfig(c.sheet.client)).wa_paused, true);
  await ctl.run(['resume'], { client: c.sheet.client, out: o });
  assert.equal((await io.readConfig(c.sheet.client)).wa_paused, false);
  await ctl.run(['send-test'], { client: c.sheet.client, out: o, clock: () => T0 });
  const rows = await outbox(c.sheet);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].body, 'CRM WhatsApp Service test 12:00');
  await c.svc.tick();
  await ctl.run(['status'], { readState: () => c.saved.at(-1), out: o });
  const text = out.join('\n');
  assert.match(text, /recipient: …222/);
  assert.doesNotMatch(text, /\d{7,}/);
  await assert.rejects(() => ctl.run(['nope'], { out: o }), /usage/);
});

test('ctl parseArgs keeps the command with and without --sheet', () => {
  const ctl = require('../04_whatsapp/whatsapp/ctl');
  assert.deepEqual(ctl.parseArgs(['status']), { which: 'test', rest: ['status'] });
  assert.deepEqual(ctl.parseArgs(['pause', '--sheet', 'live']), { which: 'live', rest: ['pause'] });
  assert.deepEqual(ctl.parseArgs(['--sheet', 'live', 'send-test']), { which: 'live', rest: ['send-test'] });
});

test('ctl output names the sheet it wrote to', async () => {
  const ctl = require('../04_whatsapp/whatsapp/ctl');
  const c = setup();
  const out = [];
  await ctl.run(['pause'], { client: c.sheet.client, out: (l) => out.push(l), sheet: 'live' });
  assert.match(out[0], /live sheet/);
});

// ---- 06:30 brief build supervisor ----
const at = (iso) => Date.parse(iso);
const briefRow = (status, extra = {}) => ({ outbox_id: 'brief-2026-11-29-063100', created_at: '2026-11-29 06:31:00', kind: 'brief', recipient: 'coach', body: 'Brief body', status, approved_by: 'auto', ...extra });
const MORNING = at('2026-11-29T06:31:00Z');

// A fake child spawner: every call records its args and returns {done, kill}; the test settles done by hand.
function fakeChild({ throwOn = [] } = {}) {
  const calls = [];
  const pending = [];
  const kills = [];
  return {
    calls,
    kills,
    spawnChild(args) {
      calls.push(args);
      if (throwOn.includes(calls.length)) throw new Error('spawn failed');
      const i = pending.length;
      const done = new Promise((resolve) => pending.push(resolve));
      return { done, pid: 4242, kill() { kills.push(i); pending[i]({ code: 1, error: 'killed' }); } };
    },
    async finish(result, i = pending.length - 1) { pending[i](result); await new Promise((r) => setImmediate(r)); },
  };
}
const notices = async (sheet) => (await outbox(sheet)).filter((x) => x.kind === 'notice').map((x) => x.body);
const buildSetup = (o = {}) => { const ch = fakeChild(o.child); const c = setup({ ...o, spawnChild: ch.spawnChild, store: o.store }); c.state.now = o.now || MORNING; return { ...c, ch }; };
const retryFlag = async (c) => (await io.readConfig(c.sheet.client)).retry_brief_requested;

test('service spawns the build once after 06:30 Dublin, with its own --sheet and --apply', async () => {
  const c = buildSetup({ now: at('2026-11-29T06:29:00Z') });
  await c.svc.tick();
  assert.equal(c.ch.calls.length, 0);
  c.state.now = at('2026-11-29T06:30:00Z');
  await c.svc.tick();
  c.state.now += 61000;
  await c.svc.tick();
  assert.equal(c.ch.calls.length, 1);
  assert.match(c.ch.calls[0][0].replace(/\\/g, '/'), /04_whatsapp\/whatsapp\/brief\.js$/);
  assert.deepEqual(c.ch.calls[0].slice(1), ['--sheet', 'live', '--apply']);
});

test('no spawner configured: the supervisor is off', async () => {
  const c = setup();
  c.state.now = MORNING;
  await c.svc.tick();
  assert.deepEqual(await notices(c.sheet), []);
});

test('no second build when the brief row for today exists in any live state; a cancelled or failed one does not count', async () => {
  for (const status of ['pending', 'approved', 'sending', 'check', 'sent']) {
    const c = buildSetup({ rows: [briefRow(status, status === 'sent' ? { sent_at: '2026-11-29 07:00:05' } : {})] });
    await c.svc.tick();
    assert.equal(c.ch.calls.length, 0, status);
  }
  for (const status of ['cancelled', 'failed']) {
    const c = buildSetup({ rows: [briefRow(status)] });
    await c.svc.tick();
    assert.equal(c.ch.calls.length, 1, status);
  }
  const y = buildSetup({ rows: [briefRow('sent', { created_at: '2026-11-28 06:31:00', sent_at: '2026-11-28 07:00:00' })] });
  await y.svc.tick();
  assert.equal(y.ch.calls.length, 1, 'yesterday\'s row says nothing about today');
});

test('06:30 on 2027-03-28 and 2026-10-25 by Dublin wall clock', async () => {
  for (const [before, after] of [['2027-03-28T05:29:00Z', '2027-03-28T05:30:00Z'], ['2026-10-25T06:29:00Z', '2026-10-25T06:30:00Z']]) {
    const c = buildSetup({ now: at(before) });
    await c.svc.tick();
    assert.equal(c.ch.calls.length, 0, before);
    c.state.now = at(after);
    await c.svc.tick();
    assert.equal(c.ch.calls.length, 1, after);
  }
  // 05:30Z is 05:30 GMT on 2026-10-25: a fixed +1 offset would start early
  const g = buildSetup({ now: at('2026-10-25T05:30:00Z') });
  await g.svc.tick();
  assert.equal(g.ch.calls.length, 0);
});

test('a finished build is not started again while its row is still missing', async () => {
  const c = buildSetup();
  await c.svc.tick();
  await c.ch.finish({ code: 0 });
  c.state.now += 61000;
  await c.svc.tick();
  c.state.now += 61000;
  await c.svc.tick();
  assert.equal(c.ch.calls.length, 1);
});

test('overran at 07:15: notice once, the child is killed and the stale run starts', async () => {
  const c = buildSetup();
  await c.svc.tick();
  c.state.now = at('2026-11-29T07:14:00Z');
  await c.svc.tick();
  assert.deepEqual((await notices(c.sheet)).filter((n) => /overran/.test(n)), []);
  assert.deepEqual(c.ch.kills, []);
  c.state.now = at('2026-11-29T07:15:00Z');
  await c.svc.tick();
  assert.deepEqual(c.ch.kills, [0]);
  await new Promise((r) => setImmediate(r));
  for (const t of ['2026-11-29T07:16:00Z', '2026-11-29T08:31:00Z']) { c.state.now = at(t); await c.svc.tick(); }
  const ns = await notices(c.sheet);
  assert.equal(ns.filter((x) => /overran/.test(x)).length, 1);
  assert.ok(!ns.some((x) => /build failed/.test(x)), 'the kill is not reported as a failure');
  assert.equal(c.ch.calls.length, 2);
  assert.deepEqual(c.ch.calls[1].slice(1), ['--sheet', 'live', '--apply', '--stale']);
});

test('a child started at or after 07:15 gets no overran notice; it is stopped after 30 minutes and takes the failure path', async () => {
  const c = buildSetup({ now: at('2026-11-29T07:20:00Z') });
  await c.svc.tick();
  c.state.now = at('2026-11-29T07:21:00Z');
  await c.svc.tick();
  assert.deepEqual(await notices(c.sheet), []);
  assert.deepEqual(c.ch.kills, []);
  c.state.now = at('2026-11-29T07:50:00Z');
  await c.svc.tick();
  assert.deepEqual(c.ch.kills, [0]);
  await new Promise((r) => setImmediate(r));
  c.state.now = at('2026-11-29T07:51:00Z');
  await c.svc.tick();
  assert.deepEqual(await notices(c.sheet), ["This morning's brief build failed (it ran for more than 30 minutes and was stopped). Retrying once from the last good data."]);
  assert.deepEqual(c.ch.calls[1].slice(1), ['--sheet', 'live', '--apply', '--stale']);
});

test('no overran notice when the child finished in time', async () => {
  const c = buildSetup();
  await c.svc.tick();
  await c.ch.finish({ code: 0 });
  c.state.now = at('2026-11-29T07:20:00Z');
  await c.svc.tick();
  assert.deepEqual(await notices(c.sheet), []);
});

test('a failed child sends the failed notice and re-runs once with --stale', async () => {
  const c = buildSetup();
  await c.svc.tick();
  await c.ch.finish({ code: 1 });
  c.state.now += 61000;
  await c.svc.tick();
  assert.equal(c.ch.calls.length, 2);
  assert.deepEqual(c.ch.calls[1].slice(1), ['--sheet', 'live', '--apply', '--stale']);
  assert.deepEqual(await notices(c.sheet), ["This morning's brief build failed (exited with code 1). Retrying once from the last good data."]);
  await c.ch.finish({ code: 1 });
  c.state.now += 61000;
  await c.svc.tick();
  c.state.now += 61000;
  await c.svc.tick();
  assert.equal(c.ch.calls.length, 2, 'only one automatic re-run per day');
  assert.ok((await notices(c.sheet)).includes("This morning's brief build failed (the stale re-run exited with code 1). No brief was built: tick retry_brief_requested in Config to try again."));
});

test('a child that cannot spawn or rejects never throws out of the tick', async () => {
  const c = buildSetup({ child: { throwOn: [1, 2] } });
  await c.svc.tick();
  c.state.now += 61000;
  await c.svc.tick();
  c.state.now += 61000;
  await c.svc.tick();
  assert.equal(c.ch.calls.length, 2);
  const r = setup({ spawnChild: () => Promise.reject(new Error('boom')) });
  r.state.now = MORNING;
  await r.svc.tick();
  await new Promise((x) => setImmediate(x));
  r.state.now += 61000;
  await r.svc.tick();
  assert.ok((await notices(r.sheet)).some((n) => /brief build failed/.test(n)));
});

test('a pending build does not hold up sending', async () => {
  const c = buildSetup({ rows: [approved('o1', { created_at: '2026-11-29 05:00:00' })] });
  await c.svc.tick();
  assert.equal(c.ch.calls.length, 1);
  assert.equal(c.sent.length, 1);
});

test('retry clears the flag, cancels the unsent brief and rebuilds', async () => {
  for (const status of ['pending', 'approved']) {
    const c = buildSetup({ now: at('2026-11-29T08:00:00Z'), rows: [briefRow(status)], extraConfig: [['retry_brief_requested', true]] });
    await c.svc.tick();
    assert.equal(await retryFlag(c), false);
    assert.equal((await outbox(c.sheet)).find((x) => x.outbox_id === 'brief-2026-11-29-063100').status, 'cancelled');
    assert.equal(c.ch.calls.length, 1, status);
    assert.deepEqual(c.ch.calls[0].slice(1), ['--sheet', 'live', '--apply']);
    assert.equal(c.sent.filter((s) => s.body === 'Brief body').length, 0, 'the cancelled brief is never sent');
    assert.deepEqual(await notices(c.sheet), [], 'a Retry started after 07:15 is not an overrun');
  }
});

test('a retry flagged before 06:30 waits for the normal build, which clears the flag', async () => {
  const c = buildSetup({ now: at('2026-11-29T05:00:00Z'), extraConfig: [['retry_brief_requested', true]] });
  await c.svc.tick();
  assert.equal(c.ch.calls.length, 0);
  assert.equal(await retryFlag(c), true);
  c.state.now = at('2026-11-29T06:30:00Z');
  await c.svc.tick();
  assert.equal(c.ch.calls.length, 1);
  assert.equal(await retryFlag(c), false);
  await c.ch.finish({ code: 0 });
  c.state.now += 61000;
  await c.svc.tick();
  assert.equal(c.ch.calls.length, 1, 'one build satisfied both');
});

test('retry after a sent brief is refused with a notice', async () => {
  for (const status of ['sent', 'sending', 'check']) {
    const c = buildSetup({ rows: [briefRow(status, status === 'sent' ? { sent_at: '2026-11-29 07:00:05' } : {})], extraConfig: [['retry_brief_requested', true]] });
    await c.svc.tick();
    assert.equal(c.ch.calls.length, 0, status);
    assert.equal(await retryFlag(c), false);
    assert.equal((await outbox(c.sheet)).find((x) => x.outbox_id === 'brief-2026-11-29-063100').status, status);
    const n = await notices(c.sheet);
    assert.equal(n.length, 1);
    assert.equal(n[0], status === 'sent' ? "Retry refused: today's brief was already sent at 07:00." : `Retry refused: today's brief may already have been sent (${status}). Look at Coach's chat first.`);
  }
});

test('retry while a build is running waits for it, then rebuilds', async () => {
  const c = buildSetup({ extraConfig: [['retry_brief_requested', false]] });
  await c.svc.tick();
  await tabs.setConfig(c.sheet.client, 'retry_brief_requested', true);
  c.state.now += 61000;
  await c.svc.tick();
  assert.equal(await retryFlag(c), false);
  assert.equal(c.ch.calls.length, 1, 'no second child beside the running one');
  await c.ch.finish({ code: 0 });
  c.state.now += 61000;
  await c.svc.tick();
  assert.equal(c.ch.calls.length, 2);
});

test('a retry whose flag cannot be cleared does nothing', async () => {
  const c = buildSetup({ rows: [briefRow('pending')], extraConfig: [['retry_brief_requested', true]] });
  const real = c.sheet.client.batchUpdateValues.bind(c.sheet.client);
  c.sheet.client.batchUpdateValues = async (...a) => { if (JSON.stringify(a).includes('retry') || /Config!B/.test(JSON.stringify(a))) throw new Error('write failed'); return real(...a); };
  await c.svc.tick();
  assert.equal(c.ch.calls.length, 0);
  assert.equal((await outbox(c.sheet)).find((x) => x.outbox_id === 'brief-2026-11-29-063100').status, 'pending');
});

test('exit 4 (another build holds the lock) is neither a failure nor a re-run trigger', async () => {
  const c = buildSetup();
  await c.svc.tick();
  await c.ch.finish({ code: 4 });
  c.state.now += 61000;
  await c.svc.tick();
  c.state.now += 61000;
  await c.svc.tick();
  assert.equal(c.ch.calls.length, 1);
  assert.deepEqual(await notices(c.sheet), []);
});

const memStore = () => ({ saved: null, save(s) { this.saved = JSON.parse(JSON.stringify(s)); }, load() { return this.saved; } });
const reborn = (c, store, ch, extra = {}) => createService({ client: c.sheet.client, wa: c.wa, clock: () => c.state.now, store, log: () => {}, spawnChild: ch.spawnChild, sheet: 'live', ...extra });

test('a restart the same day does not start another build', async () => {
  const store = memStore();
  const c = buildSetup({ store });
  await c.svc.tick();
  assert.equal(c.ch.calls.length, 1);
  const ch2 = fakeChild();
  const svc2 = reborn(c, store, ch2, { isAlive: () => true });
  c.state.now += 5 * 60000;
  await svc2.tick();
  assert.equal(ch2.calls.length, 0);
  // a new Dublin day builds again
  c.state.now = at('2026-11-30T06:31:00Z');
  await svc2.tick();
  assert.equal(ch2.calls.length, 1);
});

test('a pending Retry survives a restart', async () => {
  const store = memStore();
  const c = buildSetup({ store, extraConfig: [['retry_brief_requested', false]] });
  await c.svc.tick();
  await tabs.setConfig(c.sheet.client, 'retry_brief_requested', true);
  c.state.now += 61000;
  await c.svc.tick();
  assert.equal(c.ch.calls.length, 1, 'waits for the running child');
  assert.equal(store.saved.brief.retryWaiting, true);
  const ch2 = fakeChild();
  await tabs.appendRows(c.sheet.client, 'Outbox', [briefRow('pending')]); // what the orphan wrote
  const svc2 = reborn(c, store, ch2, { isAlive: () => false });
  c.state.now += 61000;
  await svc2.tick();
  assert.equal(ch2.calls.length, 1, 'the restarted service runs the Retry');
  assert.deepEqual(ch2.calls[0].slice(1), ['--sheet', 'live', '--apply']);
  assert.equal(await retryFlag(c), false);
});

test('a Retry whose cancel fails partway blocks today\'s brief from sending that tick, then completes', async () => {
  const c = buildSetup({ now: at('2026-11-29T08:00:00Z'), rows: [briefRow('approved')], extraConfig: [['retry_brief_requested', true]] });
  let fail = true;
  c.sheet.hooks.beforeStructural = (reqs) => { if (fail && JSON.stringify(reqs).includes('"cancelled"')) throw Object.assign(new Error('boom'), { status: 400 }); };
  await c.svc.tick();
  assert.equal(c.sent.filter((s) => s.body === 'Brief body').length, 0);
  assert.equal(c.ch.calls.length, 0);
  fail = false;
  c.state.now += 61000;
  await c.svc.tick();
  assert.equal(c.ch.calls.length, 1);
  assert.equal(c.sent.filter((s) => s.body === 'Brief body').length, 0);
  assert.equal((await outbox(c.sheet)).find((x) => x.outbox_id === 'brief-2026-11-29-063100').status, 'cancelled');
});

// ---- the real child spawner, with tiny temp node scripts only (never brief.js) ----
const fs = require('node:fs');
const os = require('node:os');
const pathMod = require('node:path');
const { createChildSpawner } = require('../04_whatsapp/whatsapp/service');

test('createChildSpawner: a failing child resolves its exit code and last stderr line, and is logged scrubbed', async () => {
  const dir = fs.mkdtempSync(pathMod.join(os.tmpdir(), 'sp-'));
  const script = pathMod.join(dir, 'fail.js');
  fs.writeFileSync(script, "console.log('out +353 87 111 2222'); console.error('first'); console.error('boom'); process.exit(1);");
  const logFile = pathMod.join(dir, 'log', 'brief-build.log');
  const h = createChildSpawner({ cwd: dir, logFile })([script]);
  const r = await h.done;
  assert.deepEqual(r, { code: 1, error: 'boom' });
  const log = fs.readFileSync(logFile, 'utf8');
  assert.ok(log.includes('boom') && log.includes('exit 1'));
  assert.ok(!log.includes('1112222') && !log.includes('111 2222'), 'numbers are scrubbed');
});

test('createChildSpawner: a hung child is killed and resolves', async () => {
  const dir = fs.mkdtempSync(pathMod.join(os.tmpdir(), 'sp-'));
  const script = pathMod.join(dir, 'hang.js');
  fs.writeFileSync(script, 'setInterval(() => {}, 1000);');
  const h = createChildSpawner({ cwd: dir })([script]);
  await new Promise((r) => setTimeout(r, 300));
  h.kill();
  const r = await Promise.race([h.done, new Promise((x) => setTimeout(() => x('hung'), 10000))]);
  assert.notEqual(r, 'hung');
  assert.notEqual(r.code, 0);
});

test('createChildSpawner: on win32 the whole tree is killed with taskkill /T /F', async () => {
  const dir = fs.mkdtempSync(pathMod.join(os.tmpdir(), 'sp-'));
  const script = pathMod.join(dir, 'hang.js');
  fs.writeFileSync(script, 'setInterval(() => {}, 1000);');
  const calls = [];
  let pid = 0;
  const h = createChildSpawner({ cwd: dir, platform: 'win32', runKill: (cmd, args) => { calls.push([cmd, args]); pid = Number(args[3]); process.kill(pid); } })([script]);
  await new Promise((r) => setTimeout(r, 300));
  h.kill();
  await Promise.race([h.done, new Promise((x) => setTimeout(x, 10000))]);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][1].slice(0, 3), ['/T', '/F', '/PID']);
  assert.ok(pid > 0);
});

test('a spawner that fails to start resolves a failure instead of throwing', async () => {
  const h = createChildSpawner({ cwd: pathMod.join(os.tmpdir(), 'no-such-dir-xyz') })(['x.js']);
  const r = await h.done;
  assert.notEqual(r.code, 0);
});

test('after a restart an orphaned build whose process is dead and left no brief is a failed build: notice and the one stale re-run', async () => {
  const lockDir = fs.mkdtempSync(pathMod.join(os.tmpdir(), 'lk-'));
  const store = memStore();
  const c = buildSetup({ store });
  await c.svc.tick();
  assert.equal(store.saved.brief.running.pid, 4242);
  const ch2 = fakeChild();
  const svc2 = reborn(c, store, ch2, { isAlive: () => false, lockDir });
  c.state.now += 5 * 60000;
  await svc2.tick();
  assert.deepEqual(await notices(c.sheet), ["This morning's brief build failed (the service restarted and the build did not finish). Retrying once from the last good data."]);
  assert.equal(ch2.calls.length, 1);
  assert.deepEqual(ch2.calls[0].slice(1), ['--sheet', 'live', '--apply', '--stale']);
  // the same orphan is not accounted for twice
  const ch3 = fakeChild();
  const svc3 = reborn(c, store, ch3, { isAlive: () => false, lockDir });
  c.state.now += 61000;
  await svc3.tick();
  assert.equal(ch3.calls.length, 0);
});

test('after a restart a live orphan, or a held brief.lock, is waited for; a brief row it left settles it quietly', async () => {
  const lockDir = fs.mkdtempSync(pathMod.join(os.tmpdir(), 'lk-'));
  const store = memStore();
  const c = buildSetup({ store });
  await c.svc.tick();
  const ch2 = fakeChild();
  const alive = reborn(c, store, ch2, { isAlive: (p) => p === 4242, lockDir });
  c.state.now += 5 * 60000;
  await alive.tick();
  await alive.tick();
  assert.equal(ch2.calls.length, 0);
  assert.deepEqual(await notices(c.sheet), []);
  // process gone, but a fresh lock held by another live pid
  fs.writeFileSync(pathMod.join(lockDir, 'brief.live.lock'), JSON.stringify({ pid: 999, started: c.state.now }));
  const ch3 = fakeChild();
  const locked = reborn(c, store, ch3, { isAlive: (p) => p === 999, lockDir });
  await locked.tick();
  assert.equal(ch3.calls.length, 0);
  assert.deepEqual(await notices(c.sheet), []);
  // dead orphan, but the brief row it wrote exists: nothing to do
  fs.rmSync(pathMod.join(lockDir, 'brief.live.lock'));
  await tabs.appendRows(c.sheet.client, 'Outbox', [briefRow('pending')]);
  const ch4 = fakeChild();
  const settled = reborn(c, store, ch4, { isAlive: () => false, lockDir });
  await settled.tick();
  assert.equal(ch4.calls.length, 0);
  assert.deepEqual(await notices(c.sheet), []);
});

// ---- final-review fixes ----
const rowStatus = async (c, id) => (await outbox(c.sheet)).find((x) => x.outbox_id === id).status;

test('I2: a closed window logs a SystemLog error, exits non-zero and sends nothing', async () => {
  const exits = [];
  const c = setup({ rows: [approved('o1')], waState: 'closed', exit: (code) => exits.push(code) });
  await c.svc.tick();
  assert.deepEqual(exits, [1]);
  assert.deepEqual(c.sent, []);
  const log = await sysLog(c.sheet);
  assert.ok(log.some((x) => x[1] === 'wa' && x[2] === 'error' && /window closed/.test(x[3])));
});

test('I2: a page that never reaches ready exits after the start timeout, but not before', async () => {
  const exits = [];
  const c = setup({ waState: 'starting', exit: (code) => exits.push(code), startTimeoutMs: 5 * 60000 });
  c.state.now += 4 * 60000;
  await c.svc.tick();
  assert.deepEqual(exits, []);
  c.state.now += 61000;
  await c.svc.tick();
  assert.deepEqual(exits, [1]);
  const log = await sysLog(c.sheet);
  assert.ok(log.some((x) => x[1] === 'wa' && x[2] === 'error' && /not ready after 5 min \(state=starting\)/.test(x[3])));
});

test('I2: waiting at the QR screen (logged-out) is never an error exit, and ready resets the timer', async () => {
  const exits = [];
  const c = setup({ waState: 'logged-out', exit: (code) => exits.push(code), startTimeoutMs: 5 * 60000 });
  c.state.now += 60 * 60000;
  await c.svc.tick();
  assert.deepEqual(exits, []);
  c.wa.st = 'starting';
  c.state.now += 4 * 60000;
  await c.svc.tick();
  assert.deepEqual(exits, [], 'the clock restarts from the last ready/QR reading');
  c.state.now += 2 * 60000;
  await c.svc.tick();
  assert.deepEqual(exits, [1]);
});

test('I3: over the Coach cap the held rows fail with error=cap, a SystemLog error is written and nothing is sent', async () => {
  const rows = [];
  for (let i = 0; i < 6; i++) rows.push({ outbox_id: 's' + i, created_at: '2026-11-29 08:00:00', kind: 'outbounds', recipient: 'coach', body: 'x' + i, status: 'sent', sent_at: '2026-11-29 08:30:00', approved_by: 'sheet' });
  rows.push(approved('h1'), approved('h2', { created_at: '2026-11-29 09:05:00' }));
  const c = setup({ rows });
  await c.svc.tick();
  const toCoach = () => c.sent.filter((s) => s.digits === '353871112222');
  assert.deepEqual(toCoach(), []);
  const all = await outbox(c.sheet);
  for (const id of ['h1', 'h2']) {
    const r = all.find((x) => x.outbox_id === id);
    assert.equal(r.status, 'failed');
    assert.equal(r.error, 'cap');
  }
  const log = await sysLog(c.sheet);
  assert.ok(log.some((x) => x[1] === 'wa' && x[2] === 'error' && x[3] === 'coach cap hit'));
  assert.ok(all.some((x) => x.kind === 'notice' && /WhatsApp send failed \(h1, outbounds\): cap/.test(x.body)), 'the self notice');
  // after Dublin midnight nothing goes out: the rows are failed, not held
  c.state.now = Date.UTC(2026, 10, 30, 0, 5, 0);
  await c.svc.tick();
  assert.deepEqual(toCoach(), []);
});

test('I3: the self notice cap still holds the row (spec 9) with one SystemLog error', async () => {
  const rows = [];
  for (let i = 0; i < 30; i++) rows.push({ outbox_id: 'n' + i, created_at: '2026-11-29 08:00:00', kind: 'notice', recipient: 'self', body: 'x' + i, status: 'sent', sent_at: '2026-11-29 08:30:00', approved_by: 'sheet' });
  rows.push(approved('held', { recipient: 'self', kind: 'notice' }));
  const c = setup({ rows });
  await c.svc.tick();
  assert.equal(await rowStatus(c, 'held'), 'approved');
  assert.deepEqual(c.sent, []);
  const log = await sysLog(c.sheet);
  assert.equal(log.filter((x) => x[1] === 'wa' && x[2] === 'error' && x[3] === 'notice cap hit').length, 1);
});

test('M1: a cancel that lands after the sending write aborts the send before anything is typed', async () => {
  const c = setup({ rows: [approved('o1')] });
  c.sheet.hooks.afterStructural = () => {
    c.sheet.hooks.afterStructural = null;
    c.sheet.setCell('Outbox', 2, OH.indexOf('status') + 1, 'cancelled');
  };
  await c.svc.tick();
  assert.deepEqual(c.sent, []);
  assert.equal(await rowStatus(c, 'o1'), 'cancelled');
  assert.ok(c.logs.some((l) => /send of o1 aborted/.test(l)));
  const log = await sysLog(c.sheet);
  assert.ok(log.some((x) => x[1] === 'wa' && x[2] === 'warn' && /o1 .* send aborted/.test(x[3])));
});

test('M13: the overran notice does not claim last good data when no stale run starts', async () => {
  const c = buildSetup();
  await c.svc.tick();
  // a live brief row already exists for today, so no stale run will follow
  await tabs.appendRows(c.sheet.client, 'Outbox', [briefRow('pending')]);
  c.state.now = at('2026-11-29T07:15:00Z');
  await c.svc.tick();
  await new Promise((r) => setImmediate(r));
  c.state.now = at('2026-11-29T07:16:00Z');
  await c.svc.tick();
  const ns = (await notices(c.sheet)).filter((x) => /overran/.test(x));
  assert.equal(ns.length, 1);
  assert.ok(!/last good data/.test(ns[0]), ns[0]);
  assert.equal(c.ch.calls.length, 1, 'no stale run');
});

test('I4: the state file is per sheet and an old state.json is ignored', () => {
  const { createFileStore } = require('../04_whatsapp/whatsapp/service');
  const fs2 = require('node:fs');
  const dir = fs2.mkdtempSync(pathMod.join(os.tmpdir(), 'st-'));
  fs2.writeFileSync(pathMod.join(dir, 'state.json'), JSON.stringify({ brief: { buildDate: '2026-11-29' } }));
  const live = createFileStore(dir, 'live');
  assert.equal(live.load(), null);
  live.save({ a: 1 });
  assert.ok(fs2.existsSync(pathMod.join(dir, 'state.live.json')));
  assert.equal(createFileStore(dir, 'test').load(), null);
  assert.deepEqual(live.load(), { a: 1 });
  assert.ok(fs2.existsSync(pathMod.join(dir, 'state.json')), 'old file not deleted');
});

test('N2: pending sent writes are flushed before a window-closed exit, so the row ends sent, not check', async () => {
  const exits = [];
  const c = setup({ rows: [approved('o1')], exit: (code) => exits.push(code) });
  let armed = false;
  let failed = 0;
  const realSend = c.wa.send.bind(c.wa);
  c.wa.send = async (d, b) => { const r = await realSend(d, b); armed = true; return r; };
  c.sheet.hooks.beforeStructural = (reqs) => {
    if (armed && JSON.stringify(reqs).includes('"sent"')) { armed = false; failed++; throw Object.assign(new Error('boom'), { status: 400 }); }
  };
  await c.svc.tick();
  assert.equal(failed, 1);
  assert.equal(await rowStatus(c, 'o1'), 'sending');
  c.wa.st = 'closed';
  c.state.now += 61000;
  await c.svc.tick();
  assert.deepEqual(exits, [1]);
  assert.equal(await rowStatus(c, 'o1'), 'sent');
  assert.equal(c.sent.length, 1);
});

test('N5: a fatal startup error is appended, scrubbed, to the service log and exits non-zero', async () => {
  const { runGuarded } = require('../04_whatsapp/whatsapp/service');
  const fs2 = require('node:fs');
  const dir = fs2.mkdtempSync(pathMod.join(os.tmpdir(), 'fl-'));
  const logFile = pathMod.join(dir, 'sub', 'service.log');
  const exits = [];
  const errs = [];
  await runGuarded(async () => { throw new Error('launch failed for 353871112222'); }, { logFile, exit: (c) => exits.push(c), stderr: (s) => errs.push(s) });
  assert.deepEqual(exits, [1]);
  const txt = fs2.readFileSync(logFile, 'utf8');
  assert.match(txt, /fatal: launch failed/);
  assert.ok(!txt.includes('353871112222'), 'number scrubbed');
  assert.ok(!errs.join('').includes('353871112222'));
  await runGuarded(async () => {}, { logFile, exit: (c) => exits.push(c) });
  assert.deepEqual(exits, [1], 'no exit on success');
});

test('Phase 7: with auto_end_shift on, the service starts end-shift for the shift day and saves its state', async () => {
  const thuRun = Date.parse('2026-12-03T21:00:00Z');
  const brief = { outbox_id: 'brief-2026-12-03-063000', created_at: '2026-12-03 06:30:00', kind: 'brief', recipient: 'coach', body: 'B', status: 'sent', approved_by: 'sheet', sent_at: '2026-12-03 07:00:05' };
  const c = buildSetup({ now: thuRun, rows: [brief], extraConfig: [['auto_end_shift', true], ['shift_ends', 'thu 20:00'], ['end_shift_delay_minutes', 60]] });
  await c.svc.tick();
  const es = c.ch.calls.filter((a) => /end-shift\.js$/.test(a[0]));
  assert.equal(es.length, 1);
  assert.deepEqual(es[0].slice(1), ['--sheet', 'live', '--apply', '--date', '2026-12-03']);
  const last = c.saved[c.saved.length - 1];
  assert.equal(last.endShift.running.day, '2026-12-03');
});

test('Phase 7: with auto_end_shift off, the service never starts end-shift', async () => {
  const c = buildSetup({ now: Date.parse('2026-12-03T21:00:00Z'), extraConfig: [['shift_ends', 'thu 20:00']] });
  await c.svc.tick();
  assert.equal(c.ch.calls.filter((a) => /end-shift\.js$/.test(a[0])).length, 0);
});

test('Phase 7: on Friday morning the service sends the weekly ready notice from DailyCounts', async () => {
  const brief = { outbox_id: 'brief-2026-12-04-063000', created_at: '2026-12-04 06:30:00', kind: 'brief', recipient: 'coach', body: 'B', status: 'sent', approved_by: 'sheet', sent_at: '2026-12-04 07:00:05' };
  const DailyCounts = [['date', 'welcome_dms', 'killshots', 'call_bookings', 'source', 'computed_at', 'partial'], ['2026-12-03', 3, 1, 0, 'nightly', '', 'no']];
  const c = buildSetup({ now: Date.parse('2026-12-04T07:10:00Z'), rows: [brief], extraTabs: { DailyCounts } });
  await c.svc.tick();
  const n = await notices(c.sheet);
  assert.ok(n.includes('Week Fri 27 Nov – Thu 3 Dec is counted. The script comes Friday 08:00 PHT (or type /weekly).'), JSON.stringify(n));
});

test('acquireLockWaiting: waits while the old process still holds the lock, then takes it; other errors throw at once', async () => {
  const { acquireLockWaiting } = require('../04_whatsapp/whatsapp/service.js');
  let n = 0;
  const take = () => { n++; if (n < 3) throw new Error('another WhatsApp service is running (pid 1)'); return 'release'; };
  assert.strictEqual(await acquireLockWaiting('x', { take, stepMs: 1 }), 'release');
  assert.strictEqual(n, 3);
  await assert.rejects(acquireLockWaiting('x', { take: () => { throw new Error('another WhatsApp service is running (pid 2)'); }, waitMs: 5, stepMs: 1 }), /pid 2/);
  await assert.rejects(acquireLockWaiting('x', { take: () => { throw new Error('EACCES'); }, stepMs: 1 }), /EACCES/);
});

test('alertsStopped: only with alerts on and a stamp older than 30 min (2026-12-13)', () => {
  const { alertsStopped } = require('../04_whatsapp/whatsapp/service.js');
  const now = Date.UTC(2026, 11, 13, 12, 0);
  assert.strictEqual(alertsStopped({ alerts_enabled: true, alert_checked_at: now - 31 * 60000 }, now), true);
  assert.strictEqual(alertsStopped({ alerts_enabled: true, alert_checked_at: now - 10 * 60000 }, now), false);
  assert.strictEqual(alertsStopped({ alerts_enabled: true, alert_checked_at: 0 }, now), false, 'never stamped yet');
  assert.strictEqual(alertsStopped({ alerts_enabled: false, alert_checked_at: now - 99 * 60000 }, now), false);
});
