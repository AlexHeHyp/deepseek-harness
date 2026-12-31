@echo off
setlocal
chcp 65001 >nul
title Drama Studio
cd /d "%~dp0.." || goto failed
set "runtime=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin"
if exist "%runtime%\node.exe" set "PATH=%runtime%;%PATH%"
if exist "D:\pyvenv\python312\Scripts\python.exe" set "PATH=D:\pyvenv\python312\Scripts;%PATH%"
powershell.exe -NoProfile -Command "$port=Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 3082 -State Listen -ErrorAction SilentlyContinue; if (!$port) { exit 0 }; $app=Get-CimInstance Win32_Process -Filter ('ProcessId='+$port.OwningProcess); if ($app.Name -eq 'node.exe' -and $app.CommandLine -like '*drama-workbench/drama.yml*') { exit 10 }; exit 11"
if errorlevel 11 (
  echo 端口 3082 已被其他程序占用。
  goto failed
)
if errorlevel 10 (
  start "" "http://127.0.0.1:3082/"
  exit /b 0
)
if errorlevel 1 goto failed
echo 正在启动映序短剧工作台，请保留本窗口。按 Ctrl+C 停止服务。
node node_modules/pnpm/bin/pnpm.cjs dsh web --patch drama-workbench/drama.yml --port 3082
if not errorlevel 1 exit /b 0
:failed
echo 启动失败，请检查上方提示。
pause
exit /b 1
