@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul || (
  echo 没找到 Node.js。请先到 https://nodejs.org 安装 LTS 版，装好后再双击这个文件。
  pause
  exit /b 1
)
set "EXE=node_modules\electron\dist\electron.exe"
rem 不只看 node_modules 在不在：上次装到一半断了也会留下这个文件夹。看程序本体和必需的库是不是真的装好了
if not exist "%EXE%" goto install
if not exist "node_modules\koffi\package.json" goto install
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
start "" "%EXE%" .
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
