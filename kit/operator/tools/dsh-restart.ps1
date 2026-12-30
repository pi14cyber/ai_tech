param(
  [string]$SessionId = $env:DSH_SESSION_ID,
  [switch]$ResolveSessionFromView,
  [string]$AppPath = 'C:\Users\misha\AppData\Local\Programs\DeepSeek Harness\DeepSeek Harness.exe',
  [string]$ProcessName = 'DeepSeek Harness',
  [int]$StopTimeoutSec = 15,
  [int]$WindowTimeoutSec = 90,
  [int]$CheckTimeoutSec = 120,
  [int]$IdleQuietSec = 300,
  [int]$IdleTimeoutSec = 0, # принимается для совместимости; ожидание всегда бессрочное
  [int]$IdlePollSec = 5,
  [switch]$NoWaitIdle,
  [switch]$OwnerConfirmed,
  [switch]$DryRun
)
$ErrorActionPreference = 'Continue'
try {
  [Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
  $OutputEncoding = [Console]::OutputEncoding
} catch { /* console encoding is diagnostic only */ }
$stateDir = Join-Path $HOME '.dsh\voice-operator'
$placementFile = Join-Path $stateDir 'window.json'
$logFile = Join-Path $stateDir 'dsh-restart.log'
$progressFile = Join-Path $stateDir 'restart-progress.json'
$appStdoutLog = Join-Path $stateDir 'dsh-app.stdout.log'
$appStderrLog = Join-Path $stateDir 'dsh-app.stderr.log'
New-Item -ItemType Directory -Path $stateDir -Force | Out-Null

function Log([string]$m) {
  $line = "{0:yyyy-MM-dd HH:mm:ss} {1}" -f (Get-Date), $m
  Add-Content -LiteralPath $logFile -Value $line -Encoding UTF8
  Write-Output $m
}

function Send-TelegramReport([string]$text) {
  if ($DryRun -or [string]::IsNullOrWhiteSpace($text)) { return }
  try {
    $node = (Get-Command node -ErrorAction SilentlyContinue).Source
    if (-not $node) { $candidate = 'C:\Program Files\nodejs\node.exe'; if (Test-Path -LiteralPath $candidate) { $node = $candidate } }
    if (-not $node) { Log 'отчёт в Телеграм не отправлен: node не найден'; return }
    $tool = Join-Path $PSScriptRoot 'dsh-sessions.js'
    $oldNotifyText = $env:DSH_TG_NOTIFY_TEXT
    try {
      $env:DSH_TG_NOTIFY_TEXT = $text
      $out = (& $node $tool '--уведомить-телеграм' 2>&1 | Out-String).Trim()
      $code = $LASTEXITCODE
    } finally {
      if ($null -eq $oldNotifyText) { Remove-Item Env:\DSH_TG_NOTIFY_TEXT -ErrorAction SilentlyContinue }
      else { $env:DSH_TG_NOTIFY_TEXT = $oldNotifyText }
    }
    if ($code -eq 0) { Log ("отчёт в Телеграм отправлен: {0}" -f $text) }
    else { Log ("отчёт в Телеграм не отправлен (код {0}): {1}; {2}" -f $code, $text, $out) }
  } catch {
    Log ("отчёт в Телеграм не отправлен: " + $_.Exception.Message)
  }
}

function Get-DshIdleProbe {
  $node = (Get-Command node -ErrorAction SilentlyContinue).Source
  if (-not $node) { $candidate = 'C:\Program Files\nodejs\node.exe'; if (Test-Path -LiteralPath $candidate) { $node = $candidate } }
  if (-not $node) { return [pscustomobject]@{ ok = $false; idle = $false; detail = 'node не найден'; quietRemainingMs = 0; busyNow = $true; polledAt = 0 } }
  $tool = Join-Path $PSScriptRoot 'dsh-sessions.js'
  $raw = (& $node $tool '--снимок' "--порог-тишины=$IdleQuietSec" '--json' 2>&1 | Out-String).Trim()
  $code = $LASTEXITCODE
  $start = $raw.IndexOf('{')
  if ($start -lt 0) { return [pscustomobject]@{ ok = $false; idle = $false; detail = "нет JSON от dsh-sessions (код $code): $raw"; quietRemainingMs = 0; busyNow = $true; polledAt = 0 } }
  try { $summary = $raw.Substring($start) | ConvertFrom-Json } catch { return [pscustomobject]@{ ok = $false; idle = $false; detail = "не разобрал ответ dsh-sessions: $($_.Exception.Message)"; quietRemainingMs = 0; busyNow = $true; polledAt = 0 } }
  $polledAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $jobIds = @($summary.backgroundJobPids) -join ','
  $detail = "код=$code busy=$($summary.busyCount) idle=$($summary.idle) job=$($summary.jobBusy)[$jobIds] hub=$($summary.hubBusy) журнал=$($summary.logAgeMs)мс инбокс=$($summary.hubActivityAgeMs)мс"
  $quietRemainingMs = if ($null -ne $summary.quietRemainingMs) { [double]$summary.quietRemainingMs } else { 0 }
  // Код 1 от dsh-sessions означает только временную недоступность шины/чата.
  // Если независимый расчёт по журналам, native-status и процессам подтверждает
  // бездействие (idle=true), ждать недоступную шину вечно нельзя.
  return [pscustomobject]@{ ok = ($summary.idle -eq $true); idle = [bool]$summary.idle; detail = $detail; quietRemainingMs = $quietRemainingMs; busyNow = [bool]$summary.busyNow; polledAt = $polledAt }
}

function Write-RestartProgress([string]$phase, $probe) {
  try {
    $request = Get-Content -LiteralPath (Join-Path $stateDir 'restart-request.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if (-not $request.id) { return }
    $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $isIdle = ($phase -eq 'idle' -or $phase -eq 'stopping')
    $busyNow = [bool]$probe.busyNow
    $quietRemaining = [Math]::Max(0.0, [double]$probe.quietRemainingMs)
    $quietUntilAt = 0
    if (-not $isIdle -and -not $busyNow -and $quietRemaining -gt 0 -and [long]$probe.polledAt -gt 0) {
      $quietUntilAt = [long]([double]$probe.polledAt + [Math]::Round($quietRemaining))
    }
    $payload = [ordered]@{
      id = [string]$request.id
      at = $nowMs
      phase = $phase
      idle = $isIdle
      busyNow = $busyNow
      quietSec = $IdleQuietSec
      quietRemainingMs = [long][Math]::Round($quietRemaining)
      quietUntilAt = $quietUntilAt
    }
    $tmp = "$progressFile.tmp-$PID"
    [IO.File]::WriteAllText($tmp, ($payload | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))
    Move-Item -LiteralPath $tmp -Destination $progressFile -Force
  } catch { /* HUD countdown is advisory and must not block restart */ }
}

Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class DshRestartWin32 {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct WINDOWPLACEMENT {
    public int length; public int flags; public int showCmd;
    public POINT ptMinPosition; public POINT ptMaxPosition; public RECT rcNormalPosition;
  }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool GetWindowPlacement(IntPtr hWnd, ref WINDOWPLACEMENT p);
  [DllImport("user32.dll")] public static extern bool SetWindowPlacement(IntPtr hWnd, [In] ref WINDOWPLACEMENT p);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
"@

function Get-MainWin { Get-Process -Name $ProcessName -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1 }
function Get-Rect([IntPtr]$h) { $r = New-Object DshRestartWin32+RECT; [DshRestartWin32]::GetWindowRect($h, [ref]$r) | Out-Null; return $r }
function Get-Wp([IntPtr]$h) { $w = New-Object DshRestartWin32+WINDOWPLACEMENT; $w.length = [Runtime.InteropServices.Marshal]::SizeOf($w); [DshRestartWin32]::GetWindowPlacement($h, [ref]$w) | Out-Null; return $w }

$main = Get-MainWin
$pl = $null
if (-not $main) {
  Log 'окно DSH не найдено — перезапуск отменён, чтобы не запустить второй экземпляр'
  exit 3
}

$windowRestore = Join-Path $PSScriptRoot 'window-restore.ps1'
if (Test-Path -LiteralPath $windowRestore) {
  try {
    & $windowRestore -Action save | Out-Null
    Log 'снимок видимых окон перед перезапуском сохранён'
  } catch {
    Log ("не удалось сохранить снимок окон: " + $_.Exception.Message)
  }
}

if ($main) {
  $h = $main.MainWindowHandle
  $w = Get-Wp $h
  $r = Get-Rect $h
  $normal = $r
  $max = $false
  if ($w.showCmd -eq 3) { $max = $true; $normal = $w.rcNormalPosition }
  elseif ($w.showCmd -eq 2) { $max = $false; $normal = $w.rcNormalPosition }

  $pl = [ordered]@{
    left = $normal.Left; top = $normal.Top
    width = $normal.Right - $normal.Left; height = $normal.Bottom - $normal.Top
    maximized = $max
    normalLeft = $normal.Left; normalTop = $normal.Top; normalRight = $normal.Right; normalBottom = $normal.Bottom
    savedAt = (Get-Date).ToString('o')
  }
  ($pl | ConvertTo-Json) | Set-Content -LiteralPath $placementFile -Encoding UTF8
  Log ("saved placement: normal=({0},{1})-({2},{3}) size={4}x{5} maximized={6}" -f $normal.Left, $normal.Top, $normal.Right, $normal.Bottom, ($normal.Right - $normal.Left), ($normal.Bottom - $normal.Top), $max)
} elseif (Test-Path $placementFile) {
  $pl = Get-Content -LiteralPath $placementFile -Raw -Encoding UTF8 | ConvertFrom-Json
  Log 'saved placement file read (window not found before restart)'
} else {
  Log 'окно DSH не найдено, сохранённого placement нет'
}

if ($DryRun) { Log 'dry run: не перезапускаю DSH'; exit 0 }

if ($NoWaitIdle) {
  Log 'ОТКАЗ: ручной перезапуск без ожидания бездействия запрещён владельцем: штатный idle-перезапуск починен (rep_0011).'
  exit 4
}

if (-not $NoWaitIdle) {
  $lastDetail = ''
  while ($true) {
    $probe = Get-DshIdleProbe
    Write-RestartProgress 'waiting' $probe
    if ($probe.ok) {
      Write-RestartProgress 'idle' $probe
      Log ("бездействие подтверждено: {0}" -f $probe.detail)
      break
    }
    if ($probe.detail -ne $lastDetail) {
      Log ("жду бездействия DSH: {0}" -f $probe.detail)
      $lastDetail = $probe.detail
    }
    Start-Sleep -Seconds ([Math]::Max(1, $IdlePollSec))
  }
}

if ($ResolveSessionFromView -or $SessionId -eq '__current_view__') {
  $viewFile = Join-Path $stateDir 'native-status.json'
  $resolved = ''
  for ($viewTry = 0; $viewTry -lt 12 -and -not $resolved; $viewTry++) {
    try {
      $viewState = Get-Content -LiteralPath $viewFile -Raw -Encoding UTF8 | ConvertFrom-Json
      $ageMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - [long]$viewState.at
      $viewCandidate = [string]$viewState.viewSessionId
      if (-not $viewCandidate) { $viewCandidate = [string]$viewState.autofocusView.nativeView }
      if (-not $viewCandidate) { $viewCandidate = [string]$viewState.autofocusView.visible }
      if ($ageMs -le 5000 -and $viewCandidate) { $resolved = $viewCandidate }
    } catch { /* heartbeat may be mid-replace */ }
    if (-not $resolved) { Start-Sleep -Milliseconds 500 }
  }
  if ($resolved) {
    $SessionId = $resolved
    Log ("целевая сессия взята из текущего вида перед перезапуском: {0}" -f $SessionId)
  } else {
    Log 'не удалось определить выбранную сессию из свежего heartbeat перед перезапуском'
    $SessionId = ''
  }
}

# Независимый сторож через WMI переживает убийство дерева процессов DSH.
# Если основной скрипт оборвётся между закрытием окна и запуском нового,
# сторож поднимет DSH сам; при нормальном рестарте он просто увидит окно.
try {
  $watchdog = Join-Path $PSScriptRoot 'dsh-restart-watchdog.ps1'
  $watchdogLog = Join-Path $stateDir 'dsh-restart-watchdog.log'
  $requestId = if (Test-Path -LiteralPath (Join-Path $stateDir 'restart-request.json')) {
    try { [string](Get-Content -LiteralPath (Join-Path $stateDir 'restart-request.json') -Raw -Encoding UTF8 | ConvertFrom-Json).id } catch { '' }
  } else { '' }
  $hiddenLauncher = Join-Path $PSScriptRoot 'dsh-hidden-run.vbs'
  $wdCommand = 'wscript.exe "{0}" powershell.exe -NoProfile -ExecutionPolicy Bypass -File "{1}" -GraceSec 80 -WaitSec 60 -RetryDelaySec 20 -Attempts 4 -StabilitySec 8 -MonitorSec 420 -AppPath "{2}" -ProcessName "{3}" -WatchdogLog "{4}" -RequestId "{5}"' -f $hiddenLauncher, $watchdog, $AppPath, $ProcessName, $watchdogLog, $requestId
  $wdResult = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $wdCommand; CurrentDirectory = $PSScriptRoot } -ErrorAction Stop
  if ($wdResult.ReturnValue -eq 0) { Log ("сторож перезапуска запущен: pid={0}" -f $wdResult.ProcessId) }
  else { Log ("не удалось запустить сторожа перезапуска: WMI код {0}" -f $wdResult.ReturnValue) }
} catch {
  Log ("не удалось запустить сторожа перезапуска: " + $_.Exception.Message)
}

if ($main) {
  Send-TelegramReport 'DSH: выключаю для перезапуска.'
  Log ("закрываю DSH: pid={0}" -f $main.Id)
  $main.CloseMainWindow() | Out-Null
  $deadline = (Get-Date).AddSeconds($StopTimeoutSec)
  while ((Get-Date) -lt $deadline) {
    if (@(Get-Process -Name $ProcessName -ErrorAction SilentlyContinue).Count -eq 0) { break }
    Start-Sleep -Milliseconds 400
  }
  $left = @(Get-Process -Name $ProcessName -ErrorAction SilentlyContinue)
  if ($left.Count -gt 0) {
    Log ("не закрылся за {0} с — завершаю принудительно" -f $StopTimeoutSec)
    $left | ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 2
  }
}

Log 'запускаю DSH (stdout/stderr → файлы в ~/.dsh/voice-operator, без консольного окна)'
# Redirect output instead of inheriting the console: DSH startup diagnostics and
# its local URL (which contains an access token) belong in owner-only files,
# never in a visible console window. Do not pass -WindowStyle Hidden here: that
# applies to Electron's main application window too, which must stay visible.
Start-Process -FilePath $AppPath -WorkingDirectory (Split-Path -Parent $AppPath) `
  -RedirectStandardOutput $appStdoutLog -RedirectStandardError $appStderrLog -ErrorAction Stop | Out-Null
$newMain = $null
$deadline = (Get-Date).AddSeconds($WindowTimeoutSec)
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 500
  $newMain = Get-MainWin
  if ($newMain) { break }
}
if (-not $newMain) {
  Log ("окно DSH не появилось за {0} с" -f $WindowTimeoutSec)
  Send-TelegramReport ("DSH: не запустился после перезапуска — окно не появилось за {0} с." -f $WindowTimeoutSec)
  exit 1
}
Log ("DSH запущен: pid={0}" -f $newMain.Id)
Send-TelegramReport ("DSH: запустился после перезапуска (PID {0}). Проверяю сессию." -f $newMain.Id)
Start-Sleep -Milliseconds 1500

if ($pl) {
  $target = New-Object DshRestartWin32+RECT
  if ($pl.PSObject.Properties.Name -contains 'normalLeft') {
    $target.Left = [int]$pl.normalLeft; $target.Top = [int]$pl.normalTop
    $target.Right = [int]$pl.normalRight; $target.Bottom = [int]$pl.normalBottom
  } else {
    $target.Left = [int]$pl.left; $target.Top = [int]$pl.top
    $target.Right = [int]$pl.left + [int]$pl.width; $target.Bottom = [int]$pl.top + [int]$pl.height
  }
  $wantMax = [bool]$pl.maximized
  $restored = $false
  for ($attempt = 1; $attempt -le 10; $attempt++) {
    $m = Get-MainWin
    if (-not $m) { Start-Sleep -Milliseconds 500; continue }
    $hh = $m.MainWindowHandle
    $np = New-Object DshRestartWin32+WINDOWPLACEMENT
    $np.length = [Runtime.InteropServices.Marshal]::SizeOf($np)
    $np.flags = 0
    $np.showCmd = if ($wantMax) { 3 } else { 1 }
    $np.rcNormalPosition = $target
    [DshRestartWin32]::SetWindowPlacement($hh, [ref]$np) | Out-Null
    if ($wantMax) { [DshRestartWin32]::ShowWindow($hh, 3) | Out-Null } else { [DshRestartWin32]::ShowWindow($hh, 9) | Out-Null }
    Start-Sleep -Milliseconds 600
    $rr = Get-Rect $hh
    $vv = Get-Wp $hh
    $normOk = ($vv.rcNormalPosition.Left -eq $target.Left -and $vv.rcNormalPosition.Top -eq $target.Top -and $vv.rcNormalPosition.Right -eq $target.Right -and $vv.rcNormalPosition.Bottom -eq $target.Bottom)
    $rectOk = if ($wantMax) { [DshRestartWin32]::IsZoomed($hh) } else { ($rr.Left -eq $target.Left -and $rr.Top -eq $target.Top -and $rr.Right -eq $target.Right -and $rr.Bottom -eq $target.Bottom) }
    $visOk = [DshRestartWin32]::IsWindowVisible($hh)
    Log ("restore attempt {0}: rect=({1},{2})-({3},{4}) showCmd={5} normalOk={6} rectOk={7} visible={8}" -f $attempt, $rr.Left, $rr.Top, $rr.Right, $rr.Bottom, $vv.showCmd, $normOk, $rectOk, $visOk)
    if ($normOk -and $rectOk -and $visOk) { $restored = $true; break }
    Start-Sleep -Milliseconds 800
  }
  if (-not $restored) { Log 'не удалось надёжно восстановить геометрию окна' }
}

$targetSessions = @()
if ($SessionId -and $SessionId -ne '__current_view__') { $targetSessions += [string]$SessionId }
try {
  $activeRequest = Get-Content -LiteralPath (Join-Path $stateDir 'restart-request.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  foreach ($extra in @($activeRequest.additionalSessionIds)) {
    $extraId = [string]$extra
    if ($extraId -and $extraId -ne '__current_view__' -and $targetSessions -notcontains $extraId) { $targetSessions += $extraId }
  }
  try {
    $followers = Get-Content -LiteralPath (Join-Path $stateDir 'restart-followers.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if ([string]$followers.requestId -eq [string]$activeRequest.id) {
      foreach ($extra in @($followers.sessionIds)) {
        $extraId = [string]$extra
        if ($extraId -and $extraId -ne '__current_view__' -and $targetSessions -notcontains $extraId) { $targetSessions += $extraId }
      }
    }
  } catch { /* no separate follower queue */ }
} catch { /* target list may be unavailable */ }
$sessionsOpened = 0
$sessionsFailed = 0
if ($targetSessions.Count -gt 0) {
  $node = (Get-Command node -ErrorAction SilentlyContinue).Source
  if (-not $node) { $node = 'C:\Program Files\nodejs\node.exe' }
  $tool = Join-Path $PSScriptRoot 'dsh-sessions.js'
  $ackFile = Join-Path $stateDir 'open-session-request.json'
  $ackMarker = Join-Path $stateDir 'open-session-ack.json'
  foreach ($targetSession in $targetSessions) {
    $verified = $false
    $out = @()
    $deadline = (Get-Date).AddSeconds($CheckTimeoutSec)
    while ((Get-Date) -lt $deadline) {
      $out = & $node $tool "--проверка-сессии=$targetSession" 2>&1
      $code = $LASTEXITCODE
      if ($code -eq 0) {
        Log ("проверка сессии после перезапуска: OK {0}" -f $targetSession)
        foreach ($l in $out) { Log ("  " + [string]$l) }
        $verified = $true
        break
      }
      Start-Sleep -Seconds 2
    }
    if (-not $verified) {
      $sessionsFailed += 1
      Log ("проверка сессии после перезапуска: ПРОБЛЕМЫ (не дождался OK) {0}" -f $targetSession)
      foreach ($l in $out) { Log ("  " + [string]$l) }
      if ($targetSession -eq $SessionId) {
        Send-TelegramReport 'DSH: рестарт завершён, но сессия-заявитель не прошла проверку.'
        exit 1
      }
      continue
    }
    $focusId = [guid]::NewGuid().ToString()
    try {
      Remove-Item -LiteralPath $ackMarker -Force -ErrorAction SilentlyContinue
      $focus = [ordered]@{
        id = $focusId
        sessionId = [string]$targetSession
        at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        requestedAt = (Get-Date).ToUniversalTime().ToString('o')
      }
      $focusTmp = "$ackFile.tmp-$PID"
      [IO.File]::WriteAllText($focusTmp, ($focus | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))
      Move-Item -LiteralPath $focusTmp -Destination $ackFile -Force
      Log ("запрошено автооткрытие сессии после перезапуска: {0} ({1})" -f $focusId, $targetSession)
    } catch {
      $sessionsFailed += 1
      Log ("не удалось записать автооткрытие сессии: " + $_.Exception.Message)
      continue
    }
    $ack = $false
    $ackDeadline = (Get-Date).AddSeconds(20)
    while ((Get-Date) -lt $ackDeadline) {
      Start-Sleep -Milliseconds 200
      if (-not (Test-Path -LiteralPath $ackFile)) {
        try {
          $ackState = Get-Content -LiteralPath $ackMarker -Raw -Encoding UTF8 | ConvertFrom-Json
          if ([string]$ackState.id -eq $focusId) { $ack = $true; break }
        } catch { /* wait for host acknowledgement */ }
      }
    }
    if (-not $ack) {
      // UI-клиент может быть ещё не готов после рестарта. Запрос автооткрытия
      // оставляем в файле — HUD подхватит его позже; но доставка служебного
      // промпта не должна зависеть от подтверждения интерфейса.
      Log ("сессия не подтвердила открытие за 20 с — отправляю промпт напрямую через /inject: {0}" -f $targetSession)
    } else {
      Log ("открытие сессии подтверждено: {0} ({1})" -f $targetSession, $focusId)
    }
    $injectText = 'Рестарт прошёл.'
    $injectOk = $false
    $injectDetail = ''
    $injectDeadline = (Get-Date).AddSeconds(30)
    $injectAttempt = 0
    while ((Get-Date) -lt $injectDeadline -and -not $injectOk) {
      $injectAttempt += 1
      try {
        $injectJson = @{ sessionId = $targetSession; text = $injectText } | ConvertTo-Json -Compress
        $injectResp = Invoke-RestMethod -Uri 'http://127.0.0.1:8082/inject' -Method Post -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($injectJson)) -TimeoutSec 30
        if ($injectResp -and $injectResp.ok) {
          $injectOk = $true
          $injectDetail = "messageId={0}" -f $injectResp.messageId
          break
        }
        $injectDetail = 'ответ без ok'
      } catch {
        $injectDetail = $_.Exception.Message
      }
      Start-Sleep -Milliseconds 1000
    }
    if ($injectOk) {
      $sessionsOpened += 1
      Log ("в открытую сессию-инициатор отправлен промпт «{0}» ({1}, session={2}, попыток={3})" -f $injectText, $injectDetail, $targetSession, $injectAttempt)
    } else {
      $sessionsFailed += 1
      Log ("не удалось отправить промпт «Рестарт прошёл» в сессию {0} за 30 с: {1}" -f $targetSession, $injectDetail)
    }
  }
} else {
  Log 'SessionId не задан — проверка сессии после перезапуска пропущена'
}
if ($targetSessions.Count -gt 0 -and $sessionsFailed -eq 0) {
  Send-TelegramReport ("DSH: рестарт прошёл. Открыто сессий: {0}." -f $sessionsOpened)
} elseif ($targetSessions.Count -gt 0) {
  Send-TelegramReport ("DSH: рестарт завершён с замечаниями. Открыто: {0}, с ошибками: {1}." -f $sessionsOpened, $sessionsFailed)
} else {
  Send-TelegramReport 'DSH: рестарт завершён.'
}
Log 'готово'
exit 0
