Unicode True
Name "OmarDM"
OutFile "dist\OmarDM-Setup-2.8.3.exe"
InstallDir "$LOCALAPPDATA\Programs\OmarDM"
RequestExecutionLevel user
SetCompressor lzma
SetCompress force
CRCCheck on
VIProductVersion "2.8.3.0"
VIAddVersionKey "ProductName" "OmarDM"
VIAddVersionKey "FileDescription" "OmarDM Setup - Download Manager"
VIAddVersionKey "CompanyName" "MD Omar Faruque"
VIAddVersionKey "LegalCopyright" "Copyright (c) MD Omar Faruque"
VIAddVersionKey "FileVersion" "2.8.3.0"
Icon "build\icon.ico"
UninstallIcon "build\icon.ico"

Page directory
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

Section "Install"
  ExecWait 'taskkill /F /IM OmarDM.exe'
  Sleep 800
  SetOutPath "$INSTDIR"
  File /r "dist\win-unpacked\*.*"
  File "OmarDM-Extension-2.8.3.zip"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$DESKTOP\OmarDM.lnk" "$INSTDIR\OmarDM.exe" "" "$INSTDIR\OmarDM.exe" 0
  CreateDirectory "$SMPROGRAMS\OmarDM"
  CreateShortcut "$SMPROGRAMS\OmarDM\OmarDM.lnk" "$INSTDIR\OmarDM.exe" "" "$INSTDIR\OmarDM.exe" 0
  CreateShortcut "$SMPROGRAMS\OmarDM\Uninstall.lnk" "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\OmarDM" "DisplayName" "OmarDM"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\OmarDM" "UninstallString" "$\"$INSTDIR\Uninstall.exe$\""
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\OmarDM" "DisplayVersion" "2.8.3"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\OmarDM" "Publisher" "MD Omar Faruque"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\OmarDM" "DisplayIcon" "$INSTDIR\OmarDM.exe"
  Exec '"$INSTDIR\OmarDM.exe"'
SectionEnd

Section "Uninstall"
  ExecWait 'taskkill /F /IM OmarDM.exe'
  Sleep 800
  RMDir /r "$INSTDIR"
  Delete "$DESKTOP\OmarDM.lnk"
  RMDir /r "$SMPROGRAMS\OmarDM"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\OmarDM"
SectionEnd
