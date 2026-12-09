'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const gate = require('../04_whatsapp/whatsapp/gate.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gate-'));
const upd = (fields) => ({ op: 'update', handle: 'h', fields });
const many = (n, fields) => Array.from({ length: n }, () => upd(fields));

function setup(batch, approved) {
  const dir = tmp();
  const file = path.join(dir, 'b.json');
  fs.writeFileSync(file, JSON.stringify(batch));
  const approvedPath = path.join(dir, 'gate-approved.json');
  if (approved) fs.writeFileSync(approvedPath, JSON.stringify(approved));
  return { file, approvedPath };
}
const spawner = (codes) => { const calls = []; const f = (cmd, args) => { calls.push(args); return { status: codes[calls.length - 1] === undefined ? 0 : codes[calls.length - 1], stdout: '' }; }; f.calls = calls; return f; };

test('checkLimits flags 16 bookings, 401 sends and 51 stage changes', () => {
  assert.deepEqual(gate.checkLimits({ batch_id: 'x', ops: many(16, { call_booked_at: '2026-11-20' }) }, {}), ['more than 15 call bookings']);
  assert.deepEqual(gate.checkLimits({ ops: many(15, { call_booked_at: '2026-11-20' }) }, {}), []);
  assert.deepEqual(gate.checkLimits({ ops: [{ op: 'sends', rows: new Array(300).fill({}) }] }, { sendsToday: 101 }), ['more than 400 Sends']);
  assert.deepEqual(gate.checkLimits({ ops: [{ op: 'sends', rows: new Array(300).fill({}) }] }, { sendsToday: 100 }), []);
  assert.deepEqual(gate.checkLimits({ ops: many(51, { stage: '3-Replied' }) }, {}), ['more than 50 stage changes']);
});

test('checkLimits skips the booking limit for a backfill batch', () => {
  assert.deepEqual(gate.checkLimits({ batch_id: 'batch-20261120-100000-call_booked_backfill', ops: many(40, { call_booked_at: '2026-11-20' }) }, {}), []);
});

test('land stops on dry-run exit 3 without applying', () => {
  const { file, approvedPath } = setup({ ops: [] }, { match: true });
  const spawn = spawner([3]);
  const r = gate.land(file, { sheet: 'test', kind: 'match', spawn, approvedPath });
  assert.equal(r.applied, false);
  assert.equal(r.code, 3);
  assert.equal(spawn.calls.length, 1);
  assert.ok(!spawn.calls[0].includes('--apply'));
});

test('land stops when the kind is not approved', () => {
  const { file, approvedPath } = setup({ ops: [] }, { match: true, call_booked: false });
  const spawn = spawner([0]);
  const r = gate.land(file, { sheet: 'test', kind: 'call_booked', spawn, approvedPath });
  assert.equal(r.applied, false);
  assert.equal(r.code, 3);
  assert.equal(spawn.calls.length, 1);
  assert.match(r.reasons[0], /not approved/);
});

test('land stops when the limits fail', () => {
  const { file, approvedPath } = setup({ ops: many(51, { stage: '3-Replied' }) }, { match: true });
  const spawn = spawner([0]);
  const r = gate.land(file, { sheet: 'test', kind: 'match', spawn, approvedPath });
  assert.equal(r.applied, false);
  assert.deepEqual(r.reasons, ['more than 50 stage changes']);
  assert.equal(spawn.calls.length, 1);
});

test('land applies after a clean dry-run', () => {
  const { file, approvedPath } = setup({ ops: [] }, { match: true });
  const spawn = spawner([0, 0]);
  const r = gate.land(file, { sheet: 'live', kind: 'match', spawn, approvedPath });
  assert.deepEqual(r, { applied: true, code: 0, reasons: [], stage: null, wouldStop: [] });
  assert.equal(spawn.calls.length, 2);
  assert.ok(spawn.calls[1].includes('--apply'));
  assert.deepEqual(spawn.calls[1].slice(-3), ['--sheet', 'live', '--apply']);
});

test('land with a null file is a no-op success', () => {
  const spawn = spawner([]);
  assert.deepEqual(gate.land(null, { sheet: 'test', kind: 'match', spawn }), { applied: false, code: 0, reasons: [], stage: null, wouldStop: [] });
  assert.equal(spawn.calls.length, 0);
});

test('land with apply:false stops after the dry-run', () => {
  const { file, approvedPath } = setup({ ops: [] }, { call_booked: false });
  const spawn = spawner([0]);
  const r = gate.land(file, { sheet: 'test', kind: 'call_booked', spawn, approvedPath, apply: false });
  assert.deepEqual(r, { applied: false, code: 0, reasons: [], stage: null, wouldStop: ['call_booked is not approved yet'] });
  assert.equal(spawn.calls.length, 1);
});

test('gate-approved.json is created with the initial content, and approve sets only that kind', () => {
  const approvedPath = path.join(tmp(), 'sub', 'gate-approved.json');
  assert.equal(gate.isApproved('match', { file: approvedPath }), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(approvedPath, 'utf8')), { match: true, outbox: true, call_booked: false, review: false });
  assert.equal(gate.isApproved('call_booked', { file: approvedPath }), false);
  assert.equal(gate.isApproved('review', { file: approvedPath }), false);
  gate.approve('call_booked', { file: approvedPath });
  assert.deepEqual(JSON.parse(fs.readFileSync(approvedPath, 'utf8')), { match: true, outbox: true, call_booked: true, review: false });
  gate.approve('review', { file: approvedPath });
  assert.equal(gate.isApproved('review', { file: approvedPath }), true);
  assert.throws(() => gate.approve('nope', { file: approvedPath }));
});

test('an unreadable approval file approves nothing', () => {
  const approvedPath = path.join(tmp(), 'g.json');
  fs.writeFileSync(approvedPath, '{not json');
  assert.equal(gate.isApproved('match', { file: approvedPath }), false);
});

test('checkLimits counts bookings already in the Sheet for the day', () => {
  const b = { ops: many(6, { call_booked_at: 'x' }) };
  assert.deepEqual(gate.checkLimits(b, { bookingsToday: 10 }), ['more than 15 call bookings']);
  assert.deepEqual(gate.checkLimits(b, { bookingsToday: 9 }), []);
  assert.deepEqual(gate.checkLimits({ ops: [] }, { bookingsToday: 99 }), []);
  assert.deepEqual(gate.checkLimits({ batch_id: 'batch-x-call_booked_backfill', ops: b.ops }, { bookingsToday: 99 }), []);
});

test('land forwards apply.js stderr and error, names the failing stage, and puts the first stderr line in reasons', () => {
  const { file, approvedPath } = setup({ ops: [] }, { match: true });
  const errs = [];
  let n = 0;
  const spawn = () => (n++ === 0 ? { status: 0, stdout: '', stderr: '' } : { status: 3, stdout: '', stderr: '\nConflict on h\nmore\n', error: new Error('boom') });
  const r = gate.land(file, { sheet: 'test', kind: 'match', spawn, approvedPath, err: (x) => errs.push(x) });
  assert.equal(r.stage, 'apply');
  assert.equal(r.code, 3);
  assert.deepEqual(r.reasons, ['apply.js --apply exited 3: Conflict on h']);
  assert.deepEqual(errs, ['Conflict on h\nmore', 'boom']);
  const d = gate.land(file, { sheet: 'test', kind: 'match', spawn: () => ({ status: 2, stderr: 'Batch is invalid:\n x' }), approvedPath });
  assert.equal(d.stage, 'dry-run');
  assert.deepEqual(d.reasons, ['apply.js dry-run exited 2: Batch is invalid:']);
});

test('I4: approvals are per sheet and the CLI approves the named sheet only', () => {
  assert.match(path.basename(gate.approvedFile('test')), /^gate-approved\.test\.json$/);
  assert.match(path.basename(gate.approvedFile('live')), /^gate-approved\.live\.json$/);
  const dir = tmp();
  const t = path.join(dir, 'gate-approved.test.json');
  const l = path.join(dir, 'gate-approved.live.json');
  gate.approve('call_booked', { file: t });
  assert.equal(gate.isApproved('call_booked', { file: t }), true);
  assert.equal(gate.isApproved('call_booked', { file: l }), false, 'a test approval does not count on live');
  // an old un-suffixed file is ignored, not read and not deleted
  const old = path.join(dir, 'gate-approved.json');
  fs.writeFileSync(old, JSON.stringify({ call_booked: true }));
  assert.equal(gate.isApproved('call_booked', { file: l }), false);
  assert.ok(fs.existsSync(old));
});

test('I4: gate.js approve prints the sheet and rejects a bad one (no files touched)', () => {
  const cp = require('node:child_process');
  const bad = cp.spawnSync(process.execPath, [path.join(__dirname, '..', '04_whatsapp', 'whatsapp', 'gate.js'), 'approve', 'match', '--sheet', 'nope'], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /usage/);
});

test('N0: gate.js approve parses with and without --sheet, flag before or after the kind', () => {
  const cp = require('node:child_process');
  const gjs = path.join(__dirname, '..', '04_whatsapp', 'whatsapp', 'gate.js');
  // an unknown kind proves the arguments were parsed without writing any approval file
  const run = (...a) => cp.spawnSync(process.execPath, [gjs, ...a], { encoding: 'utf8' });
  for (const args of [['approve', 'nokind'], ['approve', 'nokind', '--sheet', 'test'], ['--sheet', 'live', 'approve', 'nokind'], ['approve', '--sheet', 'live', 'nokind']]) {
    const r = run(...args);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /unknown kind "nokind"/, 'parsed approve + kind: ' + args.join(' '));
  }
  assert.match(run('approve').stderr, /usage/);
});
