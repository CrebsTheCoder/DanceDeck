@echo off
cd /d "%~dp0"
if exist "build-native\Dance Deck.exe" (
  start "" "build-native\Dance Deck.exe"
  exit /b 0
)
echo Build Dance Deck first with npm run build:desktop.
pause
exit /b 1
