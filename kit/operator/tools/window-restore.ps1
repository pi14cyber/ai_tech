param(
  [ValidateSet('save','restore','install','uninstall','status')]
  [string]$Action = 'status',
  [string]$StateFile = (Join-Path $HOME '.dsh\window-restore\windows.json'),
  [int]$RestoreDelaySec = 15,
  [ValidateSet('all','normal','elevated')]
  [string]$Scope = 'normal',
  [switch]$OnlyRestart,
  [switch]$IgnoreShutdown,
  [switch]$WhatIfOnly
)
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class WindowRestoreNative {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr hProcess, uint flags, StringBuilder name, ref uint size);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr hObject);
  [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr hProcess, uint access, out IntPtr token);
  [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token, int infoClass, out int info, int len, out int retLen);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int max);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder text, int max);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hWnd, int attr, out int value, int size);
  [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int cmd);
  public static void HideConsoleWindow() { IntPtr h = GetConsoleWindow(); if (h != IntPtr.Zero) ShowWindow(h, 0); }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  public class WinInfo { public long Handle; public int Pid; public string Title; public string Class; public int Left, Top, Width, Height; public bool Minimized; }
  public static List<WinInfo> Visible() {
    var result = new List<WinInfo>();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      int len = GetWindowTextLength(h); if (len <= 0) return true;
      int cloaked = 0; try { if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true; } catch {}
      var sb = new StringBuilder(len + 2); GetWindowText(h, sb, sb.Capacity);
      var cn = new StringBuilder(256); GetClassName(h, cn, cn.Capacity);
      uint pid; GetWindowThreadProcessId(h, out pid); RECT r; GetWindowRect(h, out r);
      result.Add(new WinInfo { Handle = h.ToInt64(), Pid = (int)pid, Title = sb.ToString().Trim(), Class = cn.ToString(), Left = r.Left, Top = r.Top, Width = r.Right - r.Left, Height = r.Bottom - r.Top, Minimized = IsIconic(h) });
      return true;
    }, IntPtr.Zero);
    return result;
  }
  public static string ImagePath(int pid) {
    IntPtr h = OpenProcess(0x1000, false, pid);
    if (h == IntPtr.Zero) return "";
    try {
      var sb = new StringBuilder(32768);
      uint sz = (uint)sb.Capacity;
      return QueryFullProcessImageName(h, 0, sb, ref sz) ? sb.ToString() : "";
    } finally { CloseHandle(h); }
  }
  public static bool IsElevated(int pid) {
    IntPtr h = OpenProcess(0x1000, false, pid);
    if (h == IntPtr.Zero) return false;
    try {
      IntPtr t;
      if (!OpenProcessToken(h, 0x0008, out t)) return false;
      try {
        int info, ret;
        if (!GetTokenInformation(t, 20, out info, 4, out ret)) return false;
        return info != 0;
      } finally { CloseHandle(t); }
    } finally { CloseHandle(h); }
  }
}
'@
try {
  $selfProc = Get-CimInstance Win32_Process -Filter "ProcessId=$PID" -ErrorAction SilentlyContinue
  $parentProc = if ($selfProc) { Get-Process -Id $selfProc.ParentProcessId -ErrorAction SilentlyContinue } else { $null }
  $parentName = if ($parentProc) { $parentProc.ProcessName.ToLowerInvariant() } else { '' }
  if ($parentName -and $parentName -notin @('powershell','pwsh','cmd','windowsterminal','explorer','code','wscript')) {
    [WindowRestoreNative]::HideConsoleWindow()
  }
} catch { }
function Get-ProcInfo([int]$ProcessId) {
  try {
    $p = Get-Process -Id $ProcessId -ErrorAction Stop
    $path = ''
    try { $path = [string]$p.Path } catch { }
    if (-not $path) { try { $path = [WindowRestoreNative]::ImagePath($ProcessId) } catch { } }
    $cmd = ''
    try { $cmd = [string](Get-CimInstance Win32_Process -Filter "ProcessId=$ProcessId" -ErrorAction Stop).CommandLine } catch { }
    if (-not $cmd -and $path) { $cmd = '"' + $path + '"' }
    $elevated = $false
    try { $elevated = [WindowRestoreNative]::IsElevated($ProcessId) } catch { }
    return @{ Path = $path; CommandLine = $cmd; Name = [string]$p.ProcessName; Elevated = $elevated }
  } catch { return $null }
}
$skipNames = @('explorer','powershell','pwsh','cmd','conhost','WindowsTerminal','ApplicationFrameHost','SearchHost','StartMenuExperienceHost','ShellExperienceHost','LockApp','OpenWith','SystemSettings','TextInputHost','Widgets','Taskmgr')
function Get-Snapshot {
  $wins = [WindowRestoreNative]::Visible()
  $records = @(); $seen = @{}
  foreach ($w in $wins) {
    if (-not $w.Title) { continue }
    $pi = Get-ProcInfo $w.Pid
    if (-not $pi -or -not $pi.Path) { continue }
    if ($skipNames -contains $pi.Name) { continue }
    $key = "$($pi.Path)|$($pi.CommandLine)"
    # one launch record per process+arguments, geometry kept per window in that record
    if (-not $seen.ContainsKey($key)) {
      $seen[$key] = $true
      $records += [pscustomobject]@{ path=$pi.Path; name=$pi.Name; elevated=[bool]$pi.Elevated; commandLine=$pi.CommandLine; windows=@() }
      $idx = $records.Count - 1
    } else {
      $idx = -1; for ($i=0; $i -lt $records.Count; $i++) { if ($records[$i].path -eq $pi.Path -and $records[$i].commandLine -eq $pi.CommandLine) { $idx=$i; break } }
    }
    if ($idx -ge 0) { $records[$idx].windows += [pscustomobject]@{ title=$w.Title; left=$w.Left; top=$w.Top; width=$w.Width; height=$w.Height; minimized=$w.Minimized } }
  }
  return [pscustomobject]@{ version=1; savedAt=(Get-Date).ToString('o'); user=$env:USERNAME; computer=$env:COMPUTERNAME; apps=@($records) }
}
function Invoke-Save {
  if ($OnlyRestart) {
    try {
      $ev = Get-WinEvent -FilterHashtable @{LogName='System'; Id=1074} -MaxEvents 1 -ErrorAction Stop
      [xml]$x = $ev.ToXml()
      $action = ([string](($x.Event.EventData.Data | Where-Object { $_.Name -eq 'param5' }).'#text')).Trim()
      if ($action -notmatch '(?i)перезап|restart|reboot') {
        Write-Output ("Пропуск сохранения: последнее событие 1074 — не перезапуск ({0})" -f $action)
        return
      }
    } catch {
      Write-Output ("Пропуск сохранения: не удалось проверить тип завершения ({0})" -f $_.Exception.Message)
      return
    }
  }
  $snap = Get-Snapshot
  $dir = Split-Path -Parent $StateFile
  if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  $tmp = "$StateFile.tmp-$PID"
  [IO.File]::WriteAllText($tmp, ($snap | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
  Move-Item -LiteralPath $tmp -Destination $StateFile -Force
  Write-Output ("Сохранено приложений с видимыми окнами: {0}; файл: {1}" -f @($snap.apps).Count, $StateFile)
}
function Test-SkipRestoreAfterShutdown {
  try {
    $last1074 = Get-WinEvent -FilterHashtable @{LogName='System'; Id=1074} -MaxEvents 1 -ErrorAction Stop
    $lastCrash = Get-WinEvent -FilterHashtable @{LogName='System'; Id=41,6008,1001} -MaxEvents 1 -ErrorAction SilentlyContinue
    if ($lastCrash -and $lastCrash.TimeCreated -gt $last1074.TimeCreated) { return $false }
    [xml]$x = $last1074.ToXml()
    $action = ([string](($x.Event.EventData.Data | Where-Object { $_.Name -eq 'param5' }).'#text')).Trim()
    if ($action -match '(?i)перезап|restart|reboot') { return $false }
    return $true
  } catch { return $false }
}
function Invoke-Restore {
  if (-not (Test-Path -LiteralPath $StateFile)) { Write-Output "Снимок не найден: $StateFile"; return }
  if (-not $IgnoreShutdown -and (Test-SkipRestoreAfterShutdown)) {
    Write-Output 'Пропуск восстановления: предыдущее завершение работы было обычным выключением (не перезапуск и не аварийный выход).'
    return
  }
  $snap = Get-Content -LiteralPath $StateFile -Raw -Encoding UTF8 | ConvertFrom-Json
  $running = @{}
  foreach ($p in Get-Process -ErrorAction SilentlyContinue) {
    try { $img = [WindowRestoreNative]::ImagePath($p.Id); if ($img) { $running[$img.ToLowerInvariant()] = $true; continue } } catch {}
    try { if ($p.Path) { $running[$p.Path.ToLowerInvariant()] = $true } } catch {}
  }
  $launched = 0
  foreach ($app in @($snap.apps)) {
    if (-not $app.path -or -not (Test-Path -LiteralPath $app.path)) { continue }
    $isElevated = $app.elevated -eq $true
    if ($Scope -eq 'normal' -and $isElevated) { continue }
    if ($Scope -eq 'elevated' -and -not $isElevated) { continue }
    if ($running.ContainsKey($app.path.ToLowerInvariant())) { continue }
    $line = [string]$app.commandLine
    $exe = [string]$app.path
    $arg = $line.Trim()
    if ($arg.StartsWith('"')) { $end = $arg.IndexOf('"',1); if ($end -gt 0) { $arg = $arg.Substring($end+1).Trim() } else { $arg = '' } } elseif ($arg.IndexOf(' ') -gt 0) { $arg = $arg.Substring($arg.IndexOf(' ') + 1).Trim() } else { $arg = '' }
    if ($app.name -match '^(chrome|msedge)$' -and $arg -notmatch '--restore-last-session') { $arg = ($arg + ' --restore-last-session').Trim() }
    if ($WhatIfOnly) { Write-Output ("БУДЕТ ЗАПУЩЕНО: {0} {1}" -f $exe, $arg); continue }
    try {
      if ($arg) { Start-Process -FilePath $exe -ArgumentList $arg -WorkingDirectory (Split-Path $exe) | Out-Null } else { Start-Process -FilePath $exe -WorkingDirectory (Split-Path $exe) | Out-Null }
      $launched += 1; $running[$exe.ToLowerInvariant()] = $true
    } catch { Write-Warning ("Не удалось восстановить {0}: {1}" -f $exe, $_.Exception.Message) }
  }
  Write-Output ("Восстановление завершено (Scope={0}): запущено приложений {1} из {2}" -f $Scope, $launched, @($snap.apps).Count)
}
$taskName = 'DSH-WindowRestore'
switch ($Action) {
  'save' { Invoke-Save }
  'restore' { if ($RestoreDelaySec -gt 0) { Start-Sleep -Seconds $RestoreDelaySec }; Invoke-Restore }
  'status' { if(Test-Path $StateFile){$s=Get-Content $StateFile -Raw -Encoding UTF8|ConvertFrom-Json; "Снимок: $($s.savedAt); приложений: $(@($s.apps).Count); файл: $StateFile"}else{"Снимка нет: $StateFile"} }
  'install' {
    $ps = (Get-Command powershell.exe).Source; $script = $PSCommandPath
    $wscript = (Get-Command wscript.exe).Source
    $hidden = Join-Path (Split-Path -Parent $script) 'window-restore-hidden.vbs'
    $act = New-ScheduledTaskAction -Execute $wscript -Argument "`"$hidden`" -Action restore -Scope normal -RestoreDelaySec $RestoreDelaySec"
    $logon = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
    $saveAct = New-ScheduledTaskAction -Execute $ps -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$script`" -Action save -OnlyRestart"
    $saveTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddYears(10) # placeholder replaced below by event subscription task
    Register-ScheduledTask -TaskName "$taskName-Logon" -Action $act -Trigger $logon -Description 'Восстановление видимых окон после входа в Windows' -RunLevel Limited -Force | Out-Null
    $elevatedOk = $false; $elevatedErr = ''
    try {
      $actElev = New-ScheduledTaskAction -Execute $wscript -Argument "`"$hidden`" -Action restore -Scope elevated -RestoreDelaySec $RestoreDelaySec"
      $logonElev = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
      Register-ScheduledTask -TaskName "$taskName-Logon-Elevated" -Action $actElev -Trigger $logonElev -Description 'Восстановление окон приложений, запущенных с правами администратора' -RunLevel Highest -Force -ErrorAction Stop | Out-Null
      $elevatedOk = $true
    } catch { $elevatedErr = $_.Exception.Message }
    # отдельная задача сохранения при завершении работы/перезагрузке по событию System 1074
    $xml = @"
<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task"><Triggers><EventTrigger><Enabled>true</Enabled><Subscription>&lt;QueryList&gt;&lt;Query Id="0" Path="System"&gt;&lt;Select Path="System"&gt;*[System[(EventID=1074)]]&lt;/Select&gt;&lt;/Query&gt;&lt;/QueryList&gt;</Subscription></EventTrigger></Triggers><Principals><Principal id="Author"><UserId>$env:USERDOMAIN\$env:USERNAME</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals><Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><Enabled>true</Enabled><Hidden>false</Hidden></Settings><Actions Context="Author"><Exec><Command>$wscript</Command><Arguments>"$hidden" -Action save -OnlyRestart</Arguments></Exec></Actions></Task>
"@
    Register-ScheduledTask -TaskName "$taskName-Save" -Xml $xml -Force | Out-Null
    $perAct = New-ScheduledTaskAction -Execute $wscript -Argument "`"$hidden`" -Action save"
    $perTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 30) -RepetitionDuration (New-TimeSpan -Days 3650)
    Register-ScheduledTask -TaskName "$taskName-Save-Periodic" -Action $perAct -Trigger $perTrigger -Description 'Периодический снимок видимых окон каждые 30 минут' -RunLevel Limited -Force | Out-Null
    if ($elevatedOk) {
      Write-Output "Установлены задачи $taskName-Logon, $taskName-Logon-Elevated, $taskName-Save и $taskName-Save-Periodic"
    } else {
      Write-Output "Установлены задачи $taskName-Logon, $taskName-Save и $taskName-Save-Periodic; задача $taskName-Logon-Elevated не установлена ($elevatedErr). Для восстановления elevated-приложений запустите -Action install из PowerShell с правами администратора."
    }
  }
  'uninstall' { Unregister-ScheduledTask -TaskName "$taskName-Logon" -Confirm:$false -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName "$taskName-Logon-Elevated" -Confirm:$false -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName "$taskName-Save" -Confirm:$false -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName "$taskName-Save-Periodic" -Confirm:$false -ErrorAction SilentlyContinue; Write-Output 'Задачи восстановления окон удалены' }
}
