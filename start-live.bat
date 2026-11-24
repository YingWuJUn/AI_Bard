@echo off
rem 只打开「直播」控制台：桌面上的角色先藏着，朗读和她自己的闲聊停着；关掉直播窗口就退出。
rem 小克已经开着的话，只把直播窗口打开，桌宠不动。
call "%~dp0start.bat" --open=live
