# Installs the CRM WhatsApp Service: registers a Task Scheduler task that starts the local WhatsApp
# service at logon. Windows PowerShell 5.1. No admin needed. Never reads or prints phone numbers or tokens.
# The first run needs a one-time QR scan in the browser window the service opens.
$ErrorActionPreference = 'Stop'

$taskName = 'CRM WhatsApp Service'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$logDir   = Join-Path $repoRoot 'data\whatsapp'
$logFile  = Join-Path $logDir 'service.log'
$browsers = 'D:\DevCache\ms-playwright'
$me       = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    Write-Host 'ERROR: node was not found on PATH. Install Node.js, then run this again.'
    exit 1
}
$nodeExe = $nodeCmd.Source

if (-not (Test-Path -LiteralPath $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }

# Hidden console: the task runs powershell.exe with -WindowStyle Hidden, which sets the browsers path, runs
# node. The service writes service.log itself (UTF-8), so the console output is not redirected there too.
$inner = "`$env:PLAYWRIGHT_BROWSERS_PATH = '$browsers'; & '$nodeExe' '04_whatsapp\whatsapp\service.js' --sheet live; exit `$LASTEXITCODE"
$psArgs = "-NoProfile -NonInteractive -WindowStyle Hidden -Command `"$inner`""

$action    = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $psArgs -WorkingDirectory $repoRoot
# Two triggers: at logon, and a 2-min watchdog (2026-12-12; was 15). RestartCount does not catch every death (a console-close
# exit 0xC000013A after the laptop woke from standby, 2026-11-29 and 2026-12-02); with IgnoreNew the watchdog
# only starts the task when it is not already running.
$trigger   = @(
    (New-ScheduledTaskTrigger -AtLogOn -User $me),
    (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 2))
)
$principal = New-ScheduledTaskPrincipal -UserId $me -LogonType Interactive -RunLevel Limited
$settings  = New-ScheduledTaskSettingsSet -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -StartWhenAvailable -MultipleInstances IgnoreNew

if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    Write-Host "Replaced the existing task: $taskName"
}
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
    -Description 'Local WhatsApp Web service: sends approved Outbox rows (runs at logon)' | Out-Null
Start-ScheduledTask -TaskName $taskName
Write-Host "Registered and started task: $taskName (runs at logon, restarts on failure, 15-min watchdog)"
Write-Host "Service log: $logFile"
