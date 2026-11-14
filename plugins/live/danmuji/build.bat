@echo off
rem 编译弹幕姬外挂程式 XiaokeForward.dll，放进「我的文档\弹幕姬\Plugins」。用 Windows 自带的 .NET Framework 4 编译器，不用装别的。
rem 用法：build.bat "弹幕姬程序所在的文件夹"（里面有 BilibiliDM_PluginFramework.dll；不写就自己去找正在运行的弹幕姬）
chcp 65001 >nul
setlocal
set "DM=%~1"
if "%DM%"=="" for /f "usebackq delims=" %%i in (`powershell -NoProfile -Command "$p=Get-Process Bililive_dm -ErrorAction SilentlyContinue | Select -First 1; if ($p) { Split-Path $p.Path }"`) do set "DM=%%i"
if "%DM%"=="" ( echo 找不到弹幕姬：先打开弹幕姬，或者把它的文件夹当参数传进来 & exit /b 1 )
set "CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
set "WPF=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\WPF"
set "OUT=%USERPROFILE%\Documents\弹幕姬\Plugins"
if not exist "%OUT%" mkdir "%OUT%"
"%CSC%" /nologo /target:library /codepage:65001 /out:"%OUT%\XiaokeForward.dll" /r:"%DM%\BilibiliDM_PluginFramework.dll" /r:"%DM%\Newtonsoft.Json.dll" /r:"%WPF%\WindowsBase.dll" /r:System.dll /r:System.Core.dll "%~dp0XiaokeForward.cs"
if errorlevel 1 exit /b 1
echo 编好了：%OUT%\XiaokeForward.dll  重开弹幕姬后在「外掛程式」页启用「小克直播转发」，点「管理」填转发地址。
