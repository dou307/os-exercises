# 配置 OS 练习室本机服务为 Windows 登录静默自启，并立即在后台启动。
# 启动后无需再手动运行脚本，直接打开 http://127.0.0.1:8765/ 或线上 GitHub Pages 即可使用 AI 快捷讲解。

param(
    [int]$Port = 8765,
    [switch]$NoBuild
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root

$python = $null
foreach ($candidate in @('python', 'py')) {
    $cmd = Get-Command $candidate -ErrorAction SilentlyContinue
    if ($cmd) { $python = $cmd.Source; break }
}
if (-not $python) {
    throw '未找到 Python，请先安装 Python 3 并加入 PATH。'
}

$pythonwCmd = Get-Command 'pythonw.exe' -ErrorAction SilentlyContinue
$pythonw = if ($pythonwCmd) { $pythonwCmd.Source } else { $python }

if ((-not $NoBuild) -or (-not (Test-Path (Join-Path $root 'dist\index.html')))) {
    Write-Host '正在构建 dist/ ...'
    & $python -X utf8 'scripts/build.py'
    if ($LASTEXITCODE -ne 0) { throw '构建失败，请查看上方输出。' }
}

# 停止本仓库已运行的旧 serve.py 后台进程，确保使用最新代码。
$escapedRoot = [Regex]::Escape($root)
Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
    $_.CommandLine -and
    $_.CommandLine -match 'scripts[\\/]serve\.py' -and
    ($_.CommandLine -match $escapedRoot -or ($_.CommandLine -match '--directory\s+dist' -and $_.CommandLine -match "--port\s+$Port\b"))
} | ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
}

$startupDir = [Environment]::GetFolderPath('Startup')
if (-not (Test-Path $startupDir)) {
    New-Item -ItemType Directory -Path $startupDir -Force | Out-Null
}
$shortcutPath = Join-Path $startupDir 'OS-Exercises-Server.lnk'
$serveScript = Join-Path $root 'scripts\serve.py'
$serveArgs = "-X utf8 `"$serveScript`" --port $Port --bind 127.0.0.1 --directory dist --quiet"

$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $pythonw
$shortcut.Arguments = $serveArgs
$shortcut.WorkingDirectory = $root
$shortcut.WindowStyle = 7
$shortcut.Description = 'OS 练习室本机后台服务与 AI 讲解代理'
$shortcut.Save()

Start-Process -FilePath $pythonw -ArgumentList $serveArgs -WorkingDirectory $root -WindowStyle Hidden

$healthUrl = "http://127.0.0.1:$Port/api/ai/health"
$ready = $false
$deadline = (Get-Date).AddSeconds(8)
while ((Get-Date) -lt $deadline) {
    try {
        $resp = Invoke-RestMethod -Uri $healthUrl -Method Get -TimeoutSec 2
        if ($resp.ok -eq $true) {
            $ready = $true
            break
        }
    } catch {}
    Start-Sleep -Milliseconds 300
}

if (-not $ready) {
    throw "后台服务启动超时，未检测到 $healthUrl 就绪。"
}

Write-Host "已配置开机静默自启并启动后台服务："
Write-Host "  本地直达：http://127.0.0.1:$Port/"
Write-Host "  启动项：$shortcutPath"
Write-Host "  取消自启：.\scripts\uninstall-autostart.ps1"
