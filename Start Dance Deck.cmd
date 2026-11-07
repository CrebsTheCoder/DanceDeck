@echo off
cd /d "%~dp0"
if exist "build-webview2\Dance Deck.exe" (
  start "" "build-webview2\Dance Deck.exe"
  exit /b 0
)
echo Build Dance Deck first with npm run build:desktop.
pause
exit /b 1
