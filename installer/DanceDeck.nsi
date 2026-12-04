Unicode true
!include "MUI2.nsh"
!define MUI_ICON "..\assets\icon.ico"
!define MUI_UNICON "..\assets\icon.ico"
Name "Dance Deck"
VIProductVersion "${APP_VERSION}.0"
VIAddVersionKey "ProductName" "Dance Deck"
VIAddVersionKey "FileDescription" "Dance Deck Setup"
VIAddVersionKey "FileVersion" "${APP_VERSION}"
VIAddVersionKey "ProductVersion" "${APP_VERSION}"
OutFile "..\releases\Dance Deck Setup.exe"
; Keep the install path and uninstall key for in-place upgrades.
InstallDir "$LOCALAPPDATA\Programs\DanceDeck-WebView2"
RequestExecutionLevel user
SetCompressor zlib
Icon "..\assets\icon.ico"
UninstallIcon "..\assets\icon.ico"
!define MUI_ABORTWARNING
Caption "Dance Deck Setup"
BrandingText "Dance Deck"
AutoCloseWindow true
ShowInstDetails nevershow
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_RIGHT
!define MUI_HEADERIMAGE_BITMAP "header.bmp"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
Section "Dance Deck"
  SetShellVarContext current
  Call CloseDanceDeck
  SetOutPath "$INSTDIR"
  Delete "$INSTDIR\Microsoft.Web.WebView2.Core.dll"
  Delete "$INSTDIR\Microsoft.Web.WebView2.WinForms.dll"
  Delete "$INSTDIR\WebView2Loader.dll"
  Delete "$INSTDIR\runtimes\win-x64\native\WebView2Loader.dll"
  Delete "$INSTDIR\runtime\node.exe"
  RMDir "$INSTDIR\runtime"
  Delete "$INSTDIR\app\*.js"
  Delete "$INSTDIR\app\*.cjs"
  Delete "$INSTDIR\app\*.mjs"
  Delete "$INSTDIR\app\edge-matte.dll"
  RMDir /r "$INSTDIR\app\node_modules"
  File /r /x "self-test*" /x "*.log" /x "*.xml" /x "*.pdb" "..\build-native\*"
  CreateShortcut "$DESKTOP\Dance Deck.lnk" "$INSTDIR\Dance Deck.exe"
  CreateDirectory "$SMPROGRAMS\Dance Deck"
  CreateShortcut "$SMPROGRAMS\Dance Deck\Dance Deck.lnk" "$INSTDIR\Dance Deck.exe"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DanceDeck-WebView2" "DisplayName" "Dance Deck"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DanceDeck-WebView2" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DanceDeck-WebView2" "DisplayIcon" "$INSTDIR\Dance Deck.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DanceDeck-WebView2" "DisplayVersion" "${APP_VERSION}"
  ; Preserve an existing startup choice while pointing it at the new shell.
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Dance Deck"
  StrCmp $0 "" +2 0
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Dance Deck" '$\"$INSTDIR\Dance Deck.exe$\" --startup'
  ; Upgrade only an existing enabled startup choice; never enable startup by default.
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\app\startup-task.ps1" -Mode Migrate -Executable "$INSTDIR\Dance Deck.exe"'
  Pop $0
SectionEnd
Function .onInstSuccess
  IfSilent +2 0
  ExecShell "open" "$INSTDIR\Dance Deck.exe"
FunctionEnd
!macro CloseDanceDeck PREFIX
Function ${PREFIX}CloseDanceDeck
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File /oname=close-app.ps1 "close-app.ps1"
close_retry:
  DetailPrint "Closing Dance Deck before replacing files..."
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\close-app.ps1" -InstallDir "$INSTDIR"'
  Pop $0
  StrCmp $0 "0" close_done
  IfSilent close_abort
  MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Dance Deck could not be closed. Close it from the tray, then choose Retry." IDRETRY close_retry
close_abort:
  SetErrorLevel 1
  Abort
close_done:
FunctionEnd
!macroend
!insertmacro CloseDanceDeck ""
!insertmacro CloseDanceDeck "un."
Section "Uninstall"
  SetShellVarContext current
  Call un.CloseDanceDeck
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\app\startup-task.ps1" -Mode Disable -Executable "$INSTDIR\Dance Deck.exe"'
  Pop $0
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Dance Deck"
  StrCmp $0 '$\"$INSTDIR\Dance Deck.exe$\" --startup' 0 +2
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Dance Deck"
  Delete "$DESKTOP\Dance Deck.lnk"
  Delete "$SMPROGRAMS\Dance Deck\Dance Deck.lnk"
  RMDir "$SMPROGRAMS\Dance Deck"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DanceDeck-WebView2"
  RMDir /r "$INSTDIR"
SectionEnd
