// Static checks of the WhatsApp service install/uninstall scripts. Nothing is executed except an optional
// parse-only check (never runs the scripts, never registers a task).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const paths = require('../_shared/lib/paths');

const LAUNCHER = path.join(paths.ROOT, '_tools', 'launcher');
const FILES = ['install-wa.ps1', 'uninstall-wa.ps1'];
const read = (f) => fs.readFileSync(path.join(LAUNCHER, f), 'utf8');
const TASK = 'CRM WhatsApp Service';
const BS = String.fromCharCode(92);

for (const f of FILES) {
  test(`${f} is ASCII-only with LF endings (PowerShell 5.1 safe)`, () => {
    const buf = fs.readFileSync(path.join(LAUNCHER, f));
    assert.ok(buf.length > 0);
    for (const b of buf) assert.ok(b === 10 || (b >= 32 && b < 127) || b === 9, `non-ASCII or control byte ${b}`);
    assert.ok(!buf.includes(13), 'CR found');
  });
}

test('install-wa registers "CRM WhatsApp Service" at logon and never prints numbers or tokens', () => {
  const s = read('install-wa.ps1');
  assert.ok(s.includes(`'${TASK}'`) || s.includes(`"${TASK}"`));
  assert.ok(s.includes(['04_whatsapp', 'whatsapp', 'service.js'].join(BS)));
  assert.ok(s.includes('--sheet live'));
  assert.ok(s.includes(['data', 'whatsapp'].join(BS)) && s.includes('service.log'));
  assert.ok(s.includes('PLAYWRIGHT_BROWSERS_PATH'));
  assert.ok(s.includes('D:' + BS + 'DevCache' + BS + 'ms-playwright'));
  assert.ok(/New-ScheduledTaskTrigger\s+-AtLogOn/.test(s));
  assert.ok(/-LogonType\s+Interactive/.test(s));
  assert.ok(/-RunLevel\s+Limited/.test(s));
  assert.ok(/-RestartCount\s+3/.test(s));
  assert.ok(/-RestartInterval/.test(s));
  assert.ok(/-WindowStyle Hidden/.test(s));
  assert.ok(/Unregister-ScheduledTask/.test(s), 'idempotent re-register');
  assert.ok(/Start-ScheduledTask/.test(s));
  const code = s.split('\n').filter((l) => !/^\s*#/.test(l));
  for (const l of code) {
    if (/Write-Host|Write-Output|Write-Verbose|Write-Warning|\becho\b/.test(l)) {
      assert.ok(!/phone|number|token|whatsapp_recipient|whatsapp_self|Get-Content/i.test(l.replace(/CRM WhatsApp Service/g, '')), `prints a sensitive value: ${l}`);
    }
  }
  assert.ok(!/\+?\d{9,}/.test(s), 'no phone-like digits');
  assert.ok(!/Get-Content|reader-token|secrets/i.test(s), 'reads no secrets');
});

test('uninstall-wa removes only that task', () => {
  const s = read('uninstall-wa.ps1');
  assert.ok(s.includes(TASK));
  assert.ok(!s.includes('CRM Reader Service'));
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

test('install-wa does not redirect console output to service.log (the service writes it itself)', () => {
  const s = read('install-wa.ps1');
  assert.ok(!/\*>>|>>\s|\*>\s/.test(s.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n')), 'no redirect');
  assert.ok(s.includes('service.log'), 'the log path is still reported');
});
