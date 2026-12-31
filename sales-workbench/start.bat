@echo off
setlocal
chcp 65001 >nul
title Sales Workbench
cd /d "%~dp0.." || exit /b 1
set "runtime=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin"
if exist "%runtime%\node.exe" set "PATH=%runtime%;%PATH%"
if exist "D:\pyvenv\python312\Scripts\python.exe" set "PATH=D:\pyvenv\python312\Scripts;%PATH%"
powershell.exe -NoProfile -Command "$port=Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 3081 -State Listen -ErrorAction SilentlyContinue; if (!$port) { exit 0 }; $app=Get-CimInstance Win32_Process -Filter ('ProcessId='+$port.OwningProcess); if ($app.Name -eq 'node.exe' -and $app.CommandLine -like '*sales-workbench/sales.yml*') { exit 10 }; exit 11"
if errorlevel 11 (
  echo 端口 3081 已被其他程序占用。
  pause
  exit /b 1
)
if errorlevel 10 (
  start "" "http://127.0.0.1:3081/"
  exit /b 0
)
if errorlevel 1 goto failed
echo 正在启动销售工作台，浏览器会自动打开。请保留本窗口，按 Ctrl+C 停止服务。
node node_modules/pnpm/bin/pnpm.cjs dsh web --patch sales-workbench/sales.yml --port 3081
if not errorlevel 1 exit /b 0
:failed
echo 启动失败，请查看上方提示。
pause
exit /b 1
