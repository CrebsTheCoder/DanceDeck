Unicode true
!include "MUI2.nsh"
!define MUI_ICON "..\assets\icon.ico"
!define MUI_UNICON "..\assets\icon.ico"
Name "Dance Deck"
OutFile "..\releases\Dance Deck Setup.exe"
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
  SetOutPath "$INSTDIR"
  File /r /x "self-test*" /x "*.log" /x "*.xml" /x "*.pdb" "..\build-webview2\*"
  ; Evergreen runtime is shared across apps; Microsoft's signed bootstrapper exits
  ; without replacing a newer installed runtime.
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "MicrosoftEdgeWebview2Setup.exe"
  ExecWait '"$PLUGINSDIR\MicrosoftEdgeWebview2Setup.exe" /silent /install' $0
  SetOutPath "$INSTDIR"
  CreateShortcut "$DESKTOP\Dance Deck.lnk" "$INSTDIR\Dance Deck.exe"
  CreateDirectory "$SMPROGRAMS\Dance Deck"
  CreateShortcut "$SMPROGRAMS\Dance Deck\Dance Deck.lnk" "$INSTDIR\Dance Deck.exe"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DanceDeck-WebView2" "DisplayName" "Dance Deck"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DanceDeck-WebView2" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DanceDeck-WebView2" "DisplayIcon" "$INSTDIR\Dance Deck.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DanceDeck-WebView2" "DisplayVersion" "2.0.0"
  ; Preserve an existing startup choice while pointing it at the new shell.
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Dance Deck"
  StrCmp $0 "" +2 0
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Dance Deck" '$\"$INSTDIR\Dance Deck.exe$\" --startup'
SectionEnd
Function .onInstSuccess
  IfSilent +2 0
  ExecShell "open" "$INSTDIR\Dance Deck.exe"
FunctionEnd
Section "Uninstall"
  SetShellVarContext current
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Dance Deck"
  StrCmp $0 '$\"$INSTDIR\Dance Deck.exe$\" --startup' 0 +2
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Dance Deck"
  Delete "$DESKTOP\Dance Deck.lnk"
  Delete "$SMPROGRAMS\Dance Deck\Dance Deck.lnk"
  RMDir "$SMPROGRAMS\Dance Deck"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DanceDeck-WebView2"
  RMDir /r "$INSTDIR"
SectionEnd
