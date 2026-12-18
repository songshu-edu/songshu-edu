@echo off
chcp 65001 >nul
cd /d "D:\B_安卓桌面系统\edgeone\server"
if not exist "logs" mkdir "logs"
echo [%date% %time%] starting >> "logs\server.log"
"D:\B_安卓桌面系统\node\node.exe" --no-warnings server.js >> "logs\server.log" 2>&1
echo [%date% %time%] exited code=%errorlevel% >> "logs\server.log"
