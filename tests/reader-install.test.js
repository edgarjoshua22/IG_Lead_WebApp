// Static checks of the reader install/uninstall scripts. Nothing is executed except an optional
// parse-only check (never runs the scripts, never registers a task).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const paths = require('../_shared/lib/paths');

const LAUNCHER = path.join(paths.ROOT, '_tools', 'launcher');
const FILES = ['install-reader.ps1', 'uninstall-reader.ps1'];
const read = (f) => fs.readFileSync(path.join(LAUNCHER, f), 'utf8');
const TASK = 'CRM Reader Service';
const BS = String.fromCharCode(92);

for (const f of FILES) {
  test(`${f} is ASCII-only with LF endings (PowerShell 5.1 safe)`, () => {
    const buf = fs.readFileSync(path.join(LAUNCHER, f));
    assert.ok(buf.length > 0);
    for (const b of buf) assert.ok(b === 10 || (b >= 32 && b < 127) || b === 9, `non-ASCII or control byte ${b}`);
    assert.ok(!buf.includes(13), 'CR found');
  });
}

test('install-reader.ps1 registers the task with the right paths and settings', () => {
  const s = read('install-reader.ps1');
  assert.ok(s.includes(`'${TASK}'`) || s.includes(`"${TASK}"`));
  assert.ok(s.includes('service.js'));
  assert.ok(s.includes('--sheet live'));
  assert.ok(s.includes(['01_capture','instagram','reader','service.js'].join(BS)));
  assert.ok(s.includes(['data','reader'].join(BS)) && s.includes('service.log'));
  assert.ok(/New-ScheduledTaskTrigger\s+-AtLogOn/.test(s));
  assert.ok(/-LogonType\s+Interactive/.test(s));
  assert.ok(/-RunLevel\s+Limited/.test(s));
  assert.ok(/-RestartCount\s+3/.test(s));
  assert.ok(/-RestartInterval/.test(s));
  assert.ok(/-WindowStyle Hidden/.test(s));
  assert.ok(/Unregister-ScheduledTask/.test(s), 'idempotent re-register');
  assert.ok(/Start-ScheduledTask/.test(s));
  assert.ok(s.includes('your-extension-id'));
});

test('install-reader.ps1 uses the same token path as paths.js', () => {
  const s = read('install-reader.ps1');
  const win = paths.READER_TOKEN.replace(/\//g, BS);
  const defaultPath = 'D:/DevCache/secrets/reader-token.txt';
  assert.ok(s.includes(defaultPath.replace(/\//g, BS)) || s.includes(defaultPath));
  assert.ok(process.env.CRM_READER_TOKEN || win === defaultPath.replace(/\//g, BS));
});

test('install-reader.ps1 never prints or leaks the token and never overwrites it', () => {
  const s = read('install-reader.ps1');
  const lines = s.split('\n').filter((l) => !/^\s*#/.test(l));
  for (const l of lines) {
    if (/Write-Host|Write-Output|Write-Verbose|Write-Warning|\becho\b/.test(l)) {
      assert.ok(!new RegExp("\\"+"$(token|hex|bytes)\\b|Get-Content","i").test(l), `prints token: ${l}`);
    }
  }
  assert.ok(!/Get-Content[^\n]*\$tokenPath/i.test(s), 'must not read the token file');
  assert.ok(!/CRM_READER_TOKEN/.test(s), 'no token in environment');
  assert.ok(!/-Argument[^\n]*\$(token|hex)/i.test(s), 'no token in task args');
  const guard = s.search(/if\s*\(\s*-not\s*\(Test-Path[^\n]*\$tokenPath/i);
  const write = s.search(/WriteAllText|Set-Content|Out-File/);
  assert.ok(guard >= 0, 'Test-Path guard');
  assert.ok(write > guard, 'token written only after the guard');
  assert.ok(/RandomNumberGenerator/.test(s));
  assert.ok(/icacls/.test(s));
});

test('uninstall-reader.ps1 removes the same task and leaves token and data alone', () => {
  const s = read('uninstall-reader.ps1');
  assert.ok(s.includes(TASK));
  assert.ok(/Stop-ScheduledTask/.test(s));
  assert.ok(/Unregister-ScheduledTask[^\n]*-Confirm:\$false/.test(s));
  assert.ok(!/Remove-Item/.test(s));
});

const ps = process.platform === 'win32' ? 'powershell.exe' : null;
for (const f of FILES) {
  test(`${f} parses under Windows PowerShell (parse only)`, (t) => {
    if (!ps) return t.skip('powershell.exe not available');
    const cmd = `$e=$null;$t=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${path.join(LAUNCHER, f)}',[ref]$t,[ref]$e);if($e.Count){$e|%{$_.Message};exit 1}`;
    const r = cp.spawnSync(ps, ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8' });
    if (r.error) return t.skip('powershell.exe not runnable');
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  });
}

test('both install scripts add a 15-min watchdog trigger next to the logon trigger (IgnoreNew keeps one instance)', () => {
  for (const f of ['install-reader.ps1', 'install-wa.ps1']) {
    const s = fs.readFileSync(path.join(__dirname, '..', '_tools', 'launcher', f), 'utf8');
    assert.ok(/New-ScheduledTaskTrigger\s+-AtLogOn/.test(s), f);
    assert.ok(/-RepetitionInterval \(New-TimeSpan -Minutes 15\)/.test(s), f);
    assert.ok(/-MultipleInstances IgnoreNew/.test(s), f);
  }
});
