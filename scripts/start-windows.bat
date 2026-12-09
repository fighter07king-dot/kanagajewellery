@echo off
title Kanaga Jewellers Billing Server
cd /d "%~dp0..\server"
if not exist ".env" (
  echo server\.env is missing. Copy server\.env.example to server\.env and fill it in.
  pause
  exit /b 1
)
if not exist "dist\main.js" (
  echo Building the server for the first time...
  call npm install || goto :fail
  call npm run build || goto :fail
)
if not exist "..\client\dist\index.html" (
  echo Building the screens for the first time...
  pushd ..\client
  call npm install || goto :fail
  call npm run build || goto :fail
  popd
)
echo Starting Kanaga Jewellers billing on http://localhost:3000
call npm start
goto :eof
:fail
echo Something failed. Read the messages above.
pause
