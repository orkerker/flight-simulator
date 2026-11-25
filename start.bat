@echo off
cd /d "%~dp0"
if not exist node_modules (
  echo Installing dependencies...
  call npm install || (pause & exit /b 1)
)
start "" cmd /c "timeout /t 3 >nul & start http://localhost:3000"
node server.js
pause
