param(
  [int]$GraceSec = 80,
  [int]$WaitSec = 60,
  [int]$RetryDelaySec = 20,
  [int]$Attempts = 4,
  [int]$StabilitySec = 8,
  [int]$MonitorSec = 420,
  [string]$AppPath = 'C:\Users\misha\AppData\Local\Programs\DeepSeek Harness\DeepSeek Harness.exe',
  [string]$ProcessName = 'DeepSeek Harness',
  [string]$WatchdogLog = (Join-Path $HOME '.dsh\voice-operator\dsh-restart-watchdog.log'),
  [string]$RequestId = ''
)
$ErrorActionPreference = 'Continue'
$logDir = Split-Path -Parent $WatchdogLog
if ($logDir) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
$appStdoutLog = Join-Path $logDir 'dsh-app.stdout.log'
$appStderrLog = Join-Path $logDir 'dsh-app.stderr.log'
function Log([string]$m) {
  $line = "{0:yyyy-MM-dd HH:mm:ss} {1}" -f (Get-Date), $m
  Add-Content -LiteralPath $WatchdogLog -Value $line -Encoding UTF8
}
function Get-MainWin {
  Get-Process -Name $ProcessName -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne 0 } |
    Select-Object -First 1
}

Log ("сторож стартовал: request={0}, pid={1}, пауза={2}с, попыток={3}, мониторинг={4}с" -f $RequestId, $PID, $GraceSec, $Attempts, $MonitorSec)
if ($GraceSec -gt 0) { Start-Sleep -Seconds $GraceSec }
$deadline = (Get-Date).AddSeconds([Math]::Max(30, $MonitorSec))
$seenSince = $null
$unhealthySince = $null
$launchCount = 0
$lastLaunchAt = [datetime]::MinValue
while ((Get-Date) -lt $deadline) {
  $main = Get-MainWin
  $healthy = $false
  if ($main) {
    try { $healthy = $main -and (Get-Process -Id $main.Id -ErrorAction Stop).Responding } catch { $healthy = $false }
  }
  if ($healthy) {
    $unhealthySince = $null
    if (-not $seenSince) { $seenSince = Get-Date }
    if (((Get-Date) - $seenSince).TotalSeconds -ge $StabilitySec) {
      Log ("DSH устойчиво работает: pid={0}, окно открыто не менее {1} с; восстановлений={2}" -f $main.Id, $StabilitySec, $launchCount)
      exit 0
    }
  } else {
    $seenSince = $null
    if ($main) {
      if (-not $unhealthySince) { $unhealthySince = Get-Date }
      if (((Get-Date) - $unhealthySince).TotalSeconds -ge 12) {
        Log ("DSH не отвечает более 12 с: pid={0} — завершаю для аварийного перезапуска" -f $main.Id)
        try { Stop-Process -Id $main.Id -Force -ErrorAction Stop } catch { Log ("не удалось завершить неотвечающий DSH: " + $_.Exception.Message) }
        $unhealthySince = $null
        $lastLaunchAt = [datetime]::MinValue
      }
    } else {
      $unhealthySince = $null
    }
    $sinceLaunch = ((Get-Date) - $lastLaunchAt).TotalSeconds
    if ($sinceLaunch -ge [Math]::Max(1, $RetryDelaySec) -and $launchCount -lt $Attempts) {
      $launchCount += 1
      $lastLaunchAt = Get-Date
      Log ("окна DSH нет — аварийный запуск, попытка {0} из {1}" -f $launchCount, $Attempts)
      try {
        # Never inherit a visible console: redirect Electron's stdout/stderr to
        # owner-only log files. Do not hide the main application window itself.
        Start-Process -FilePath $AppPath -WorkingDirectory (Split-Path -Parent $AppPath) `
          -RedirectStandardOutput $appStdoutLog -RedirectStandardError $appStderrLog -ErrorAction Stop | Out-Null
      } catch {
        Log ("ошибка Start-Process: " + $_.Exception.Message)
      }
      if ($WaitSec -gt 0) { Start-Sleep -Seconds ([Math]::Min(2, [Math]::Max(1, [int]($WaitSec / 10)))) }
      continue
    }
    if ($launchCount -ge $Attempts -and $sinceLaunch -ge ([Math]::Max(1, $WaitSec) + [Math]::Max(1, $RetryDelaySec))) {
      Log ("АВАРИЯ: попытки исчерпаны ({0}); жду появления DSH до конца окна мониторинга" -f $Attempts)
      $lastLaunchAt = Get-Date
      $launchCount = 0
    }
  }
  Start-Sleep -Milliseconds 500
}
Log ("АВАРИЯ: DSH не восстановился за {0} с; запрос {1}" -f $MonitorSec, $RequestId)
exit 6
