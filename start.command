#!/bin/bash
# macOS 启动脚本：在 Finder 里双击运行（第一次如果提示"无法打开"，右键 → 打开；
# 提示"没有权限"的话，在终端里运行一次：chmod +x 这个文件）
cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
wait_key() { read -n 1 -s -r -p "按任意键关闭"; echo; }
if ! command -v node >/dev/null 2>&1; then
  echo "没找到 Node.js。请先到 https://nodejs.org 安装 LTS 版（或 brew install node），装好后再双击这个文件。"
  wait_key; exit 1
fi
# 不只看 node_modules 在不在：上次装到一半断了也会留下这个文件夹。看程序本体和必需的库是不是真的装好了
exe() { node -e "const p=require('path'),f=require('fs');const d=p.join('node_modules','electron');const t=f.readFileSync(p.join(d,'path.txt'),'utf8');const x=p.join(d,'dist',t);if(!f.existsSync(x))process.exit(1);console.log(x)" 2>/dev/null; }
EXE="$(exe)"
if [ -z "$EXE" ] || [ ! -f node_modules/koffi/package.json ] || [ ! -f node_modules/pdfjs-dist/package.json ] || [ ! -f node_modules/pixi-live2d-display/package.json ]; then
  echo "正在安装依赖（第一次运行，或者上次没装完）..."
  npm ci --no-audit --no-fund || npm install --no-audit --no-fund
  [ -n "$(exe)" ] || node node_modules/electron/install.js
  EXE="$(exe)"
  if [ -z "$EXE" ] || [ ! -f node_modules/koffi/package.json ] || [ ! -f node_modules/pdfjs-dist/package.json ] || [ ! -f node_modules/pixi-live2d-display/package.json ]; then
    echo
    echo "依赖没装好。常见原因是网络连不上 npm 或 GitHub（Electron 本体要从 GitHub 下载）。"
    echo "可以这样试：1. 检查网络（需要代理的话先开代理），再双击这个文件，会接着装"
    echo "            2. 还不行：删掉这个文件夹里的 node_modules，再双击这个文件"
    wait_key; exit 1
  fi
fi
# 启动日志放在自己的文件夹里，只有自己能读，每次启动覆盖上一次的（里面只有程序的运行信息和报错）
LOGDIR="$HOME/Library/Logs/xiaoke-pet"; mkdir -p "$LOGDIR" && chmod 700 "$LOGDIR"
LOG="$LOGDIR/last-run.log"; : > "$LOG"; chmod 600 "$LOG"
nohup "$EXE" . "$@" > "$LOG" 2>&1 &   # 后面带的参数原样交给程序（start-live.command 传 --open=live）
PID=$!
sleep 4
if kill -0 "$PID" 2>/dev/null; then
  echo "小克已经启动，可以关掉这个窗口了。"
elif wait "$PID"; then
  echo "小克已经开着了（看看屏幕顶部菜单栏的图标），可以关掉这个窗口。"
else
  echo "小克没有启动起来。日志在：$LOG"
  echo "最后几行："; tail -n 15 "$LOG"
  wait_key; exit 1
fi
