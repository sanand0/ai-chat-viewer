# Install / update AI Chat Viewer on Plutonium. Run by `just plutonium` over SSH (admin session) after it
# uploads the tracked files to C:\code\ai-chat-viewer.new. Idempotent.
#   - Swaps C:\code\ai-chat-viewer for the new copy (it is a deploy target, not a git checkout)
#   - Installs machine config to ~/.config/ai-chat-viewer/config.json
#   - Runs `acv.py serve` on 127.0.0.1:8768 as a non-admin S4U scheduled task (same pattern as Tailrun)
#   - Exposes it only via Tailscale Serve: https://plutonium.tail87dc61.ts.net:8443/ (tailnet only, no Funnel)
$ErrorActionPreference = 'Stop'
$new = 'C:\code\ai-chat-viewer.new'
$dir = 'C:\code\ai-chat-viewer'
$task = 'AIChatViewer'
$port = 8768
$logDir = "$env:LOCALAPPDATA\ai-chat-viewer"

Write-Host "== config"
$cfgDir = "$env:USERPROFILE\.config\ai-chat-viewer"
New-Item -ItemType Directory -Force $cfgDir, $logDir | Out-Null
Copy-Item "$new\deploy\config.plutonium.json" "$cfgDir\config.json" -Force

Write-Host "== stop"
if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName $task }
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*ai-chat-viewer*acv.py*serve*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Milliseconds 500

Write-Host "== swap code"
if (Test-Path $dir) { Remove-Item -Recurse -Force $dir }
Move-Item $new $dir

Write-Host "== scheduled task"
$action = New-ScheduledTaskAction -Execute "$dir\deploy\serve.cmd" -WorkingDirectory $dir
$trigger = New-ScheduledTaskTrigger -AtStartup
$trigger.Delay = 'PT45S'
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal -UserId 'PLUTONIUM\Anand' -LogonType S4U -RunLevel Limited
if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {
  Set-ScheduledTask -TaskName $task -Action $action -Settings $settings | Out-Null
} else {
  Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Settings $settings -Principal $principal | Out-Null
}
if ((Test-Path "$logDir\serve.log") -and (Get-Item "$logDir\serve.log").Length -gt 5MB) { Clear-Content "$logDir\serve.log" }
Start-ScheduledTask -TaskName $task

Write-Host "== tailscale serve"
tailscale serve --bg --https=8443 "http://127.0.0.1:$port" | Out-Null

Write-Host "== health"
$headers = @{ 'Tailscale-User-Login' = 'root.node@gmail.com' }
for ($i = 0; $i -lt 30; $i++) {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Headers $headers -TimeoutSec 3 `
      -ErrorAction Stop -Uri "http://127.0.0.1:$port/api/health"
    Write-Host $r.Content
    break
  } catch {
    # 403 means it's up (Host header check: loopback requests without the tailnet Host are refused).
    if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 403) { Write-Host 'up (403 on loopback as expected)'; break }
    Start-Sleep -Seconds 1
  }
}
tailscale serve status
if (Test-Path "$logDir\serve.log") { Get-Content "$logDir\serve.log" -Tail 5 }
