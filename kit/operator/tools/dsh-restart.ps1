param(
  [string]$SessionId = $env:DSH_SESSION_ID,
  [string]$AppPath = 'C:\Users\misha\AppData\Local\Programs\DeepSeek Harness\DeepSeek Harness.exe',
  [string]$ProcessName = 'DeepSeek Harness',
  [int]$StopTimeoutSec = 15,
  [int]$WindowTimeoutSec = 90,
  [int]$CheckTimeoutSec = 120,
  [switch]$DryRun
)
$ErrorActionPreference = 'Continue'
$stateDir = Join-Path $HOME '.dsh\voice-operator'
$placementFile = Join-Path $stateDir 'window.json'
$logFile = Join-Path $stateDir 'dsh-restart.log'
New-Item -ItemType Directory -Path $stateDir -Force | Out-Null

function Log([string]$m) {
  $line = "{0:yyyy-MM-dd HH:mm:ss} {1}" -f (Get-Date), $m
  Add-Content -LiteralPath $logFile -Value $line -Encoding UTF8
  Write-Output $m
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

if ($main) {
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

Log 'запускаю DSH'
Start-Process -FilePath $AppPath -WorkingDirectory (Split-Path -Parent $AppPath) | Out-Null
$newMain = $null
$deadline = (Get-Date).AddSeconds($WindowTimeoutSec)
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 500
  $newMain = Get-MainWin
  if ($newMain) { break }
}
if (-not $newMain) { Log ("окно DSH не появилось за {0} с" -f $WindowTimeoutSec); exit 1 }
Log ("DSH запущен: pid={0}" -f $newMain.Id)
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

if ($SessionId) {
  $node = (Get-Command node -ErrorAction SilentlyContinue).Source
  if (-not $node) { $node = 'C:\Program Files\nodejs\node.exe' }
  $tool = Join-Path $PSScriptRoot 'dsh-sessions.js'
  $verified = $false
  $deadline = (Get-Date).AddSeconds($CheckTimeoutSec)
  while ((Get-Date) -lt $deadline) {
    $out = & $node $tool "--проверка-сессии=$SessionId" 2>&1
    $code = $LASTEXITCODE
    if ($code -eq 0) {
      Log 'проверка сессии после перезапуска: OK'
      foreach ($l in $out) { Log ("  " + [string]$l) }
      $verified = $true
      break
    }
    Start-Sleep -Seconds 2
  }
  if (-not $verified) {
    Log 'проверка сессии после перезапуска: ПРОБЛЕМЫ (не дождался OK)'
    foreach ($l in $out) { Log ("  " + [string]$l) }
    exit 1
  }
} else {
  Log 'SessionId не задан — проверка сессии после перезапуска пропущена'
}
Log 'готово'
exit 0