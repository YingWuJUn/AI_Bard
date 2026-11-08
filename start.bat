@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul || (
  echo 没找到 Node.js。请先到 https://nodejs.org 安装 LTS 版，装好后再双击这个文件。
  pause
  exit /b 1
)
if not exist node_modules (
  echo 第一次运行，正在安装依赖...
  call npm install || (
    echo 依赖安装失败，请检查网络后重试。
    pause
    exit /b 1
  )
)
start "" /b npx electron .
