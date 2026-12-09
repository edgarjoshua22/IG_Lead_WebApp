# Stops and removes the CRM WhatsApp Service scheduled task. Leaves the data folder and the browser
# profile alone. Safe to run when the task is absent. Windows PowerShell 5.1.
$ErrorActionPreference = 'Stop'

$taskName = 'CRM WhatsApp Service'

if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    Write-Host "Stopped and removed task: $taskName"
} else {
    Write-Host "Task not found, nothing to remove: $taskName"
}
Write-Host 'The data folder and the WhatsApp browser profile were left in place.'
