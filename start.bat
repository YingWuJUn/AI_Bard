@echo off
chcp 65001 >nul
cd /d "%~dp0"
rem 后面带的参数原样交给程序（比如 start-live.bat 传 --open=live：只开直播窗口）
set "XK_ARGS=%*"
where node >nul 2>nul || (
  echo 没找到 Node.js。请先到 https://nodejs.org 安装 LTS 版，装好后再双击这个文件。
  pause
  exit /b 1
)
set "EXE=node_modules\electron\dist\electron.exe"
rem 不只看 node_modules 在不在：上次装到一半断了也会留下这个文件夹。看程序本体和必需的库是不是真的装好了
if not exist "%EXE%" goto install
if not exist "node_modules\koffi\package.json" goto install
rem 0.1.7 起跑团导入 PDF 模组要用 pdfjs-dist：老的安装里没有，补装一次
if not exist "node_modules\pdfjs-dist\package.json" goto install
rem 直播的 Live2D 要用 pixi-live2d-display：老的安装里没有，补装一次
if not exist "node_modules\pixi-live2d-display\package.json" goto install
goto run

:install
echo 正在安装依赖（第一次运行，或者上次没装完）...
call npm ci --no-audit --no-fund
if errorlevel 1 call npm install --no-audit --no-fund
if errorlevel 1 goto failed
if not exist "%EXE%" call node node_modules\electron\install.js
if not exist "%EXE%" goto failed
goto run

:failed
echo.
echo 依赖没装好。常见原因是网络连不上 npm 或 GitHub（Electron 本体要从 GitHub 下载）。
echo 可以这样试：
echo   1. 检查网络（需要代理的话先开代理），再双击这个文件，会接着装
echo   2. 还不行：删掉这个文件夹里的 node_modules，再双击这个文件
pause
exit /b 1

:run
rem 用 PowerShell 的 Start-Process 启动：electron 不会挂在这个命令行窗口上，窗口跟着就关了（用户 2026-11-11 不要显示命令行）。
rem 要看输出排查问题时，在这个文件夹里打开终端运行 "%EXE%" .
powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command "Start-Process -FilePath (Join-Path (Get-Location) '%EXE%') -ArgumentList (@('.') + @($env:XK_ARGS -split ' ' | Where-Object { $_ })) -WorkingDirectory (Get-Location)"
if errorlevel 1 start "" "%EXE%" . %XK_ARGS%
rem 等几秒看它是不是还开着：马上退出说明启动失败（它自己会弹窗说原因）
timeout /t 4 /nobreak >nul
tasklist /fi "imagename eq electron.exe" 2>nul | find /i "electron.exe" >nul
if errorlevel 1 (
  echo 小克好像没有启动起来。如果刚才弹了出错窗口，按里面说的做；
  echo 没有的话，在这个文件夹里打开终端运行 "%EXE%" . 看报什么错。
  pause
  exit /b 1
)
exit /b 0
