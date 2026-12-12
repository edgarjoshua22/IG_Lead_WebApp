# Installs "CRM Sheet Backup": daily 14:00 (PC clock, PHT; 06:00 Dublin in winter) saves every tab of the live Sheet
# to data/backup/ (30 days kept; 03_sheet/sheets/backup.js). Missed runs start when the PC is next on. No admin needed.
$ErrorActionPreference = 'Stop'
$taskName = 'CRM Sheet Backup'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$nodeExe = (Get-Command node).Source
$logFile = Join-Path $repoRoot 'data\backup\backup.log'
New-Item -ItemType Directory -Force -Path (Split-Path $logFile) | Out-Null

$inner = "& '$nodeExe' '03_sheet\sheets\backup.js' --sheet live *>> '$logFile'; exit `$LASTEXITCODE"
$action    = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -Command `"$inner`"" -WorkingDirectory $repoRoot
$trigger   = New-ScheduledTaskTrigger -Daily -At '14:00'
$principal = New-ScheduledTaskPrincipal -UserId $me -LogonType Interactive -RunLevel Limited
$settings  = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 20) -MultipleInstances IgnoreNew

if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName $taskName -Confirm:$false }
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings | Out-Null
Write-Host "$taskName installed: next run $((Get-ScheduledTaskInfo -TaskName $taskName).NextRunTime)"
