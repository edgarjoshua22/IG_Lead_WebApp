# Installs the CRM Reader Service: creates the token file if missing, registers a Task Scheduler
# task that starts the local reader service at logon, and prints the extension install steps.
# Windows PowerShell 5.1. No admin needed. Never prints the token.
$ErrorActionPreference = 'Stop'

$taskName  = 'CRM Reader Service'
$repoRoot  = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$tokenPath = 'D:\DevCache\secrets\reader-token.txt'
$extDir    = Join-Path $repoRoot '01_capture\instagram\reader-extension'
$extId     = 'your-extension-id'
$logDir    = Join-Path $repoRoot 'data\reader'
$logFile   = Join-Path $logDir 'service.log'
$me        = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    Write-Host 'ERROR: node was not found on PATH. Install Node.js, then run this again.'
    exit 1
}
$nodeExe = $nodeCmd.Source

# Token: create only when missing. An existing token is never read, printed or replaced.
if (-not (Test-Path -LiteralPath $tokenPath)) {
    $tokenDir = Split-Path -Parent $tokenPath
    if (-not (Test-Path -LiteralPath $tokenDir)) { New-Item -ItemType Directory -Path $tokenDir -Force | Out-Null }
    $bytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($bytes)
    $rng.Dispose()
    $hex = ($bytes | ForEach-Object { $_.ToString('x2') }) -join ''
    [System.IO.File]::WriteAllText($tokenPath, $hex, (New-Object System.Text.UTF8Encoding($false)))
    $hex = $null
    $bytes = $null
    & icacls.exe $tokenPath /inheritance:r /grant:r "${me}:(R,W)" | Out-Null
    Write-Host "Created a new token file: $tokenPath"
} else {
    Write-Host "Token file already exists, left unchanged: $tokenPath"
}

if (-not (Test-Path -LiteralPath $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }

# Hidden console: the task runs powershell.exe with -WindowStyle Hidden, which then runs node and appends
# its output to service.log. (conhost --headless needs a newer Windows build; this works on 5.1 everywhere.)
$inner = "& '$nodeExe' '01_capture\instagram\reader\service.js' --sheet live *>> '$logFile'; exit `$LASTEXITCODE"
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
    -Description 'Local paced Instagram inbox reader service (127.0.0.1 only)' | Out-Null
Start-ScheduledTask -TaskName $taskName
Write-Host "Registered and started task: $taskName (runs at logon, restarts on failure, 15-min watchdog)"
Write-Host "Service log: $logFile"

Write-Host ''
Write-Host 'Extension install steps:'
Write-Host '  1. Open chrome://extensions in the Chrome profile that is logged in to Instagram.'
Write-Host '  2. Turn on Developer mode, then Load unpacked and choose this folder:'
Write-Host "       $extDir"
Write-Host "     The extension id should be $extId"
Write-Host '  3. Open the extension Details > Extension options, paste the token from this file, click Save:'
Write-Host "       $tokenPath"
Write-Host '  4. Reload the Instagram tab and keep that window open and visible.'
