#!/bin/bash
# macOS 启动脚本：在 Finder 里双击运行（第一次如果提示"无法打开"，右键 → 打开）
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  echo "没找到 Node.js。请先到 https://nodejs.org 安装 LTS 版（或 brew install node），装好后再双击这个文件。"
  read -n 1 -s -r -p "按任意键关闭"; exit 1
fi
if [ ! -d node_modules ]; then
  echo "第一次运行，正在安装依赖..."
  npm install || { echo "依赖安装失败，请检查网络后重试。"; read -n 1 -s -r -p "按任意键关闭"; exit 1; }
fi
nohup npx electron . > "${TMPDIR:-/tmp}/xiaoke-pet.log" 2>&1 &
echo "小克已经启动，可以关掉这个窗口了。"
