# Stops and removes the CRM Reader Service scheduled task. Leaves the token file, data and the
# extension alone. Safe to run when the task is absent. Windows PowerShell 5.1.
$ErrorActionPreference = 'Stop'

$taskName = 'CRM Reader Service'

if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    Write-Host "Stopped and removed task: $taskName"
} else {
    Write-Host "Task not found, nothing to remove: $taskName"
}
Write-Host 'The token file, data folder and Chrome extension were left in place.'
Write-Host 'Remove the extension from chrome://extensions if you no longer want it.'
