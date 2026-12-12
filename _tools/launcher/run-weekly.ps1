# Runs the weekly Loom script unattended (Edgar 2026-12-12: every Friday 08:00 PHT, task "CRM Weekly Script").
# Claude Code headless, the weekly skill, only the commands that skill needs. Log: data\weekly\auto.log.
$ErrorActionPreference = 'Continue'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $repoRoot
$logDir = Join-Path $repoRoot 'data\weekly'
if (-not (Test-Path -LiteralPath $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
$log = Join-Path $logDir 'auto.log'

$prompt = @'
Run the weekly skill (/weekly) for the most recent finished Thursday, unattended: Edgar is not here to answer.
- weekly-facts.js exit 2, or Thursday listed under "not counted", or an apply.js dry-run that is not clean
  (any exit other than 0): publish nothing, queue nothing, and end with one line starting "WEEKLY SKIPPED:" and why.
- Otherwise write the script file exactly as the skill says, run the batch dry-run, then --apply, then notify
  --apply, then git add only the script file, commit it ("reports: weekly script <fri>-<thu>", no co-author or
  session lines) and push. End with one line starting "WEEKLY DONE:" and the week.
- No Instagram, no other Sheet writes, no service restarts.
'@

$tools = @(
  'Skill', 'Read', 'Grep', 'Glob',
  'Write(05_reports/output/Weekly/**)', 'Edit(05_reports/output/Weekly/**)',
  'Bash(node 05_reports/reports/weekly-facts.js:*)', 'Bash(node 05_reports/reports/weekly-publish.js:*)',
  'Bash(node 03_sheet/sheets/apply.js:*)',
  'Bash(git add:*)', 'Bash(git commit:*)', 'Bash(git push:*)', 'Bash(git status:*)'
)

$claude = (Get-Command claude -ErrorAction SilentlyContinue).Source
if (-not $claude) { $claude = Join-Path $env:USERPROFILE '.local\bin\claude.exe' }
"=== $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') PHT start" | Out-File -FilePath $log -Append -Encoding utf8
# project settings only: the local file allows any node command, which an unattended run must not inherit (2026-12-12)
& $claude -p $prompt --allowedTools $tools --setting-sources project --strict-mcp-config 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
"=== $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') PHT exit $LASTEXITCODE" | Out-File -FilePath $log -Append -Encoding utf8
exit $LASTEXITCODE
