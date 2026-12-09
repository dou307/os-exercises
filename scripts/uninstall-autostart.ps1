# 取消 OS 练习室开机自启并停止后台服务。

param(
    [int]$Port = 8765
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$startupDir = [Environment]::GetFolderPath('Startup')
$shortcutPath = Join-Path $startupDir 'OS-Exercises-Server.lnk'

if (Test-Path $shortcutPath) {
    Remove-Item -LiteralPath $shortcutPath -Force
    Write-Host "已移除开机启动项：$shortcutPath"
} else {
    Write-Host "未发现开机启动项：$shortcutPath"
}

$escapedRoot = [Regex]::Escape($root)
$stopped = 0
Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
    $_.CommandLine -and
    $_.CommandLine -match 'scripts[\\/]serve\.py' -and
    ($_.CommandLine -match $escapedRoot -or ($_.CommandLine -match '--directory\s+dist' -and $_.CommandLine -match "--port\s+$Port\b"))
} | ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    $stopped++
}

Write-Host "已停止本仓库后台服务进程数量：$stopped"
