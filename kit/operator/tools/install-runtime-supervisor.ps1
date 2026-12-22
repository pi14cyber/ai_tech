param([switch]$Apply)
$ErrorActionPreference = 'Stop'
$startup = [Environment]::GetFolderPath('Startup')
$launcher = Join-Path $PSScriptRoot 'dsh-runtime-supervisor.vbs'
if (-not (Test-Path -LiteralPath $launcher)) { throw "Нет запускателя: $launcher" }
$newCmd = Join-Path $startup 'dsh-runtime-supervisor.cmd'
$newBody = "@echo off`r`nwscript.exe `"$launcher`"`r`n"
$backupDir = Join-Path $HOME '.dsh\voice-operator\startup-backup'
$legacyNames = @('dsh-tg-bridge.cmd','dsh-tg-module.cmd','dsh-tg-bridge.cmd.bak-runtime-supervisor','dsh-tg-module.cmd.bak-runtime-supervisor')
if (-not $Apply) {
  Write-Output "Будет создан: $newCmd -> $launcher"
  Write-Output "Старые DSH-команды автозагрузки и их .bak будут перенесены из Startup в $backupDir; в Startup останется только dsh-runtime-supervisor.cmd."
  Write-Output 'Повторите с -Apply из обычного PowerShell (не из песочницы DSH).'
  exit 0
}
if (-not (Test-Path -LiteralPath $backupDir)) { New-Item -ItemType Directory -Path $backupDir -Force | Out-Null }
foreach ($name in $legacyNames) {
  $path = Join-Path $startup $name
  if (Test-Path -LiteralPath $path) {
    Move-Item -LiteralPath $path -Destination (Join-Path $backupDir $name) -Force
  }
}
Set-Content -LiteralPath $newCmd -Value $newBody -Encoding ASCII
# Плагин tg-bus сам поднимает supervisor по этому файлу, когда health не отвечает.
# Раньше здесь был старый supervisor-launch.vbs на порту 8084 — он оживал после
# каждого убийства старого процесса. Перенаправляем автоподъём на единый контур.
$busLaunch = Join-Path $HOME '.dsh\bus-module.json'
if (Test-Path -LiteralPath $busLaunch) {
  $busBackup = Join-Path $backupDir 'bus-module.json.legacy'
  if (-not (Test-Path -LiteralPath $busBackup)) { Copy-Item -LiteralPath $busLaunch -Destination $busBackup }
}
$busConfig = [ordered]@{
  command = 'C:\Windows\System32\wscript.exe'
  args = @($launcher)
  healthUrl = 'http://127.0.0.1:8085/health'
  checkIntervalMs = 60000
}
[IO.File]::WriteAllText($busLaunch, ($busConfig | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))
$legacyVbs = Join-Path $HOME 'Documents\deepseek-harness\default-workspace\tg-bridge\supervisor-launch.vbs'
if (Test-Path -LiteralPath $legacyVbs) {
  $vbsBackup = Join-Path $backupDir 'supervisor-launch.vbs.legacy'
  if (-not (Test-Path -LiteralPath $vbsBackup)) { Copy-Item -LiteralPath $legacyVbs -Destination $vbsBackup }
  $stub = "' Migrated: legacy launcher forwards to the single project runtime supervisor.`r`nSet shell = CreateObject(`"WScript.Shell`")`r`nshell.Run `"wscript.exe `"`"$launcher`"`"`", 0, False`r`n"
  [IO.File]::WriteAllText($legacyVbs, $stub, [Text.Encoding]::ASCII)
}
$dshEntries = @(Get-ChildItem -LiteralPath $startup -Force -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^dsh|^DSH' })
Write-Output "Установлен $newCmd"
Write-Output ("DSH-файлов в Startup: {0} ({1})" -f $dshEntries.Count, (($dshEntries | ForEach-Object { $_.Name }) -join ', '))
Write-Output "Резервные копии старых ярлыков: $backupDir"
Write-Output 'Новый единый супервизор слушает 127.0.0.1:8085 и управляет компонентами внутри одного процесса-родителя.'
