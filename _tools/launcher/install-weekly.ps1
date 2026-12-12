# Installs "CRM Weekly Script": every Friday 08:00 (PC clock, PHT) runs run-weekly.ps1 (the weekly Loom script,
# unattended). Missed runs (PC off) start when the PC is next on. No admin needed. Windows PowerShell 5.1.
$ErrorActionPreference = 'Stop'
$taskName = 'CRM Weekly Script'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$script = Join-Path $PSScriptRoot 'run-weekly.ps1'

$action    = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`"" -WorkingDirectory $repoRoot
$trigger   = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Friday -At '08:00'
$principal = New-ScheduledTaskPrincipal -UserId $me -LogonType Interactive -RunLevel Limited
$settings  = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Hours 1) -MultipleInstances IgnoreNew

if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName $taskName -Confirm:$false }
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings | Out-Null
$t = Get-ScheduledTask -TaskName $taskName
Write-Host "$taskName installed: next run $((Get-ScheduledTaskInfo -TaskName $taskName).NextRunTime)"
