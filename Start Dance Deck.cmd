@echo off
cd /d "%~dp0"
if exist "build-webview2\Dance Deck.exe" (
  start "" "build-webview2\Dance Deck.exe"
  exit /b 0
)
if not exist node_modules\electron\dist\electron.exe (
  call npm install
  if errorlevel 1 (
    pause
    exit /b 1
  )
)
call npm start
