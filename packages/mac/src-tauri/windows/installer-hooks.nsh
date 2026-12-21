; Beluga's additions to Tauri's NSIS installer (tauri.windows.conf.json installerHooks).
; Tauri includes this file near the top of its template, so the attributes below apply to every page.

; A progress bar and one line of status, not a scrolling list of files.
ShowInstDetails nevershow
ShowUninstDetails nevershow

; The engine ships as one archive (scripts/build-sidecar.mjs): NSIS copying its 14,000 small files one
; by one made the install slow. Windows' own tar (Windows 10 1803 and later) unpacks it here instead.
!macro NSIS_HOOK_POSTINSTALL
  DetailPrint "Unpacking Beluga..."
  ; An older version's engine goes first, so no file it had and this one doesn't is left behind.
  RMDir /r "$INSTDIR\daemon"
  ; The installer is 32-bit: without this, System32 would point at SysWOW64.
  ${DisableX64FSRedirection}
  nsExec::Exec '"$SYSDIR\tar.exe" -xf "$INSTDIR\daemon.tar" -C "$INSTDIR"'
  Pop $0
  ${EnableX64FSRedirection}
  Delete "$INSTDIR\daemon.tar"
  ${If} $0 != 0
    MessageBox MB_ICONSTOP "Beluga couldn't unpack its files (tar: $0). Please close Beluga and run the installer again." /SD IDOK
    Abort
  ${EndIf}
  !insertmacro BELUGA_ADD_COMMAND
!macroend

; Tauri's uninstaller removes only the files it copied: the unpacked engine is ours to remove.
!macro NSIS_HOOK_POSTUNINSTALL
  !insertmacro BELUGA_REMOVE_COMMAND
  RMDir /r "$INSTDIR\daemon"
  RMDir "$INSTDIR"
!macroend

; The `beluga` command (BLG-1400): bin\beluga.cmd runs the bundled Node with the engine's CLI, and
; bin goes on the user's PATH, so `beluga pair --computer` works in a new terminal as on Mac and Linux.
; Only bin goes on PATH, never the folder with Beluga.exe and node.exe.
!define BELUGA_ENV_KEY "Environment"

!macro BELUGA_ADD_COMMAND
  CreateDirectory "$INSTDIR\bin"
  FileOpen $0 "$INSTDIR\bin\beluga.cmd" w
  FileWrite $0 "@echo off$\r$\n"
  FileWrite $0 '"%~dp0..\node.exe" "%~dp0..\daemon\dist\cli.js" %*$\r$\n'
  FileClose $0
  ReadRegStr $1 HKCU "${BELUGA_ENV_KEY}" "Path"
  ; WordAdd adds the folder only when it isn't there (case aside), so a reinstall or update adds nothing.
  ${WordAdd} "$1" ";" "+$INSTDIR\bin" $2
  !insertmacro BELUGA_WRITE_PATH
!macroend

!macro BELUGA_REMOVE_COMMAND
  Delete "$INSTDIR\bin\beluga.cmd"
  RMDir "$INSTDIR\bin"
  ReadRegStr $1 HKCU "${BELUGA_ENV_KEY}" "Path"
  ${WordAdd} "$1" ";" "-$INSTDIR\bin" $2
  !insertmacro BELUGA_WRITE_PATH
!macroend

; Writes $2 as the user's PATH when it differs from $1. NSIS strings hold NSIS_MAX_STRLEN characters:
; a PATH near that may have been cut off when read, and writing it back would lose the rest. Such a
; PATH is left as it is (the command then needs its full path).
!macro BELUGA_WRITE_PATH
  StrLen $3 "$1"
  IntOp $4 ${NSIS_MAX_STRLEN} - 1
  ${If} $2 != $1
  ${AndIf} $3 < $4
    StrLen $3 "$2"
    ${If} $3 < $4
      WriteRegExpandStr HKCU "${BELUGA_ENV_KEY}" "Path" "$2"
      ; WM_SETTINGCHANGE to all windows, so new terminals see the new PATH without a sign-out.
      SendMessage 0xFFFF 0x1A 0 "STR:Environment" /TIMEOUT=5000
    ${EndIf}
  ${EndIf}
!macroend
