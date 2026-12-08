; Per-machine install hooks. One elevation, from the NSIS per-machine mode.
; Signing is not done here. Cloud signing belongs in bundle.windows.signCommand
; once a real certificate exists. Do not point that at a stand-in.

; Order of an install or reinstall (see the VERITAS edits in installer.nsi):
;   1. PREINSTALL: platform checks, note whether the service runs, ask once
;      (GUI only) before closing the app, then close the app and helper.
;   2. VeritasCheckAppFree: the app file must be writable. Nothing else is
;      touched yet, so a failure here leaves the service and session alone.
;   3. VeritasStopServiceForUpgrade: stop the service, check its files, then
;      clear the saved session. A failure here starts the service again.
;   4. Files are copied. From here on a failure is left to the app's
;      stopped-service card; the old service is not started over new files.
; Tauri's stock CheckIfAppIsRunning is not used. It asks Restart Manager who
; holds the app file and treats any holder as "VeritasVPN is running". On a
; Windows 11 PC that holder was the Program Compatibility Assistant service,
; which cannot be shut down, so the installer aborted with "Failed to kill
; VeritasVPN" after this hook had already stopped the service.

Var VeritasSvcWasRunning
Var VeritasFilesTouched

; After taskkill, wait until the image is really gone. 30 tries of 500 ms
; is 15 seconds. A process that is already gone returns immediately so a
; user-launched app that was closed first is unchanged.
!macro WaitUntilImageGone image tag attempts
  StrCpy $R8 0
  veritas_wait_${tag}:
    nsExec::ExecToStack 'cmd /c tasklist /NH /FI "IMAGENAME eq ${image}" | find /I "${image}"'
    Pop $R7
    Pop $R6
    ; find exits 0 when the image is still listed, 1 (or anything else) when it is gone.
    ${If} $R7 != 0
      Goto veritas_waited_${tag}
    ${EndIf}
    IntOp $R8 $R8 + 1
    ${If} $R8 >= ${attempts}
      Goto veritas_waited_${tag}
    ${EndIf}
    Sleep 500
    Goto veritas_wait_${tag}
  veritas_waited_${tag}:
!macroend

!macro StopDesktopAndHelper
  ExecWait 'taskkill /F /IM veritasvpn-desktop.exe' $0
  ExecWait 'taskkill /F /IM wstunnel.exe' $0
  !insertmacro WaitUntilImageGone "veritasvpn-desktop.exe" desktop 30
  !insertmacro WaitUntilImageGone "wstunnel.exe" helper 10
!macroend

; Appends one line to a hook log in $TEMP.
!macro VeritasLog file line
  FileOpen $9 "$TEMP\${file}" a
  FileSeek $9 0 END
  FileWrite $9 "${line}$\n"
  FileClose $9
!macroend

; Waits until a file can be opened for writing, which is what copying a new
; version over it needs. A program that only reads the file with sharing
; (as Windows services that inspect programs do) does not block this. Each
; retry closes the app and the helper again, in case one restarted. Sets
; $R7 to 1 when the file is free or absent, 0 when it stayed in use.
!macro VeritasWaitFileFree path tag attempts
  StrCpy $R8 0
  StrCpy $R7 1
  IfFileExists "${path}" 0 veritas_free_done_${tag}
  veritas_free_try_${tag}:
    ClearErrors
    FileOpen $R6 "${path}" a
    ${IfNot} ${Errors}
      FileClose $R6
      Goto veritas_free_done_${tag}
    ${EndIf}
    IntOp $R8 $R8 + 1
    ${If} $R8 >= ${attempts}
      StrCpy $R7 0
      Goto veritas_free_done_${tag}
    ${EndIf}
    nsExec::Exec 'taskkill /F /IM veritasvpn-desktop.exe'
    Pop $R6
    nsExec::Exec 'taskkill /F /IM wstunnel.exe'
    Pop $R6
    Sleep 500
    Goto veritas_free_try_${tag}
  veritas_free_done_${tag}:
!macroend

; Sets $R5 to 1 when the VeritasVPN service is running, else 0.
!macro VeritasQueryServiceRunning
  nsExec::ExecToStack 'cmd /c sc.exe query VeritasVPN | find "RUNNING"'
  Pop $R5
  Pop $R4
  ${If} $R5 == 0
    StrCpy $R5 1
  ${Else}
    StrCpy $R5 0
  ${EndIf}
!macroend

; Shows a plain-language failure, prints it for silent installs, and stops.
!macro VeritasFail message
  ${If} ${Silent}
    System::Call 'kernel32::AttachConsole(i -1)i.r0'
    ${If} $0 != 0
      System::Call 'kernel32::GetStdHandle(i -11)i.r0'
      FileWrite $0 "${message}$\n"
    ${EndIf}
  ${Else}
    MessageBox MB_ICONSTOP "${message}"
  ${EndIf}
  Abort "${message}"
!macroend

; Starts the service again after a failed install, but only when it was
; running before and no new file has been copied yet. Sets $R3 to ok,
; failed or not_needed and logs it.
!macro VeritasRestoreService tag
  StrCpy $R3 "not_needed"
  ${If} $VeritasFilesTouched != 1
  ${AndIf} $VeritasSvcWasRunning == 1
  ${AndIf} ${FileExists} "$INSTDIR\service\veritas-service.exe"
    !insertmacro VeritasQueryServiceRunning
    ${If} $R5 != 1
      StrCpy $R3 "failed"
      nsExec::Exec '"$INSTDIR\service\veritas-service.exe" start'
      Pop $R4
      StrCpy $R8 0
      veritas_restore_wait_${tag}:
        !insertmacro VeritasQueryServiceRunning
        ${If} $R5 == 1
          StrCpy $R3 "ok"
          Goto veritas_restore_done_${tag}
        ${EndIf}
        IntOp $R8 $R8 + 1
        ${If} $R8 < 40
          Sleep 500
          Goto veritas_restore_wait_${tag}
        ${EndIf}
      veritas_restore_done_${tag}:
    ${EndIf}
  ${EndIf}
  !insertmacro VeritasLog "veritas-install-hook.txt" "abort_restore=$R3"
!macroend

!macro NSIS_HOOK_PREINSTALL
  StrCpy $VeritasFilesTouched 0
  StrCpy $VeritasSvcWasRunning 0
  FileOpen $9 "$TEMP\veritas-install-hook.txt" w
  FileWrite $9 "preinstall$\n"
  ${If} ${IsNativeARM64}
    FileWrite $9 "arm$\n"
    FileClose $9
    ${IfNot} ${Silent}
      MessageBox MB_ICONSTOP "VeritasVPN for Windows on ARM is not available yet."
    ${EndIf}
    Abort
  ${EndIf}
  ReadRegStr $0 HKLM "SOFTWARE\Microsoft\Windows NT\CurrentVersion" "CurrentBuildNumber"
  FileWrite $9 "build=$0$\n"
  FileClose $9
  ${If} $0 < 19045
    ${IfNot} ${Silent}
      MessageBox MB_ICONSTOP "VeritasVPN needs Windows 10 version 22H2 or Windows 11."
    ${EndIf}
    Abort
  ${EndIf}
  ; The service is only noted here. It is stopped after the app file is
  ; known to be free, in VeritasStopServiceForUpgrade.
  ${If} ${FileExists} "$INSTDIR\service\veritas-service.exe"
    !insertmacro VeritasQueryServiceRunning
    StrCpy $VeritasSvcWasRunning $R5
  ${EndIf}
  ${If} $VeritasSvcWasRunning == 1
    !insertmacro VeritasLog "veritas-install-hook.txt" "svc_before=running"
  ${Else}
    !insertmacro VeritasLog "veritas-install-hook.txt" "svc_before=not_running"
  ${EndIf}
  ; One question before anything closes, in the normal window only. Silent,
  ; passive and /UPDATE installs are unattended and go ahead.
  ${IfNot} ${Silent}
  ${AndIf} $PassiveMode != 1
  ${AndIf} $UpdateMode != 1
    StrCpy $R2 0
    nsExec::ExecToStack 'cmd /c tasklist /NH /FI "IMAGENAME eq veritasvpn-desktop.exe" | find /I "veritasvpn-desktop.exe"'
    Pop $R5
    Pop $R4
    ${If} $R5 == 0
      StrCpy $R2 1
    ${EndIf}
    ReadEnvStr $R4 PROGRAMDATA
    ${If} $VeritasSvcWasRunning == 1
    ${AndIf} ${FileExists} "$R4\VeritasVPN\session.bin"
      StrCpy $R2 1
    ${EndIf}
    ${If} $R2 == 1
      MessageBox MB_OKCANCEL|MB_ICONINFORMATION "VeritasVPN is open or connected. To continue, setup will close VeritasVPN and end the VPN connection. You can connect again when setup finishes.$\n$\nClick OK to continue, or Cancel to leave everything as it is." IDOK veritas_confirmed
      !insertmacro VeritasLog "veritas-install-hook.txt" "prompt=cancel"
      Abort "Setup was cancelled. Nothing was changed."
      veritas_confirmed:
      !insertmacro VeritasLog "veritas-install-hook.txt" "prompt=ok"
    ${EndIf}
  ${EndIf}
  !insertmacro StopDesktopAndHelper
!macroend

; Replaces Tauri's CheckIfAppIsRunning in Section Install. Runs before the
; service is stopped, so failing here changes nothing.
!macro VeritasCheckAppFree
  !insertmacro VeritasWaitFileFree "$INSTDIR\${MAINBINARYNAME}.exe" app 40
  ${If} $R7 == 1
    !insertmacro VeritasLog "veritas-install-hook.txt" "lock_probe=ok"
  ${Else}
    !insertmacro VeritasLog "veritas-install-hook.txt" "lock_probe=locked"
    !insertmacro VeritasFail "Setup could not replace VeritasVPN because another program is still using veritasvpn-desktop.exe. Close that program and run setup again. Nothing was changed."
  ${EndIf}
!macroend

; Stops the old service only after VeritasCheckAppFree passed, checks that
; its files can be replaced, and only then clears the saved session. Any
; failure here starts the service again before stopping.
!macro VeritasStopServiceForUpgrade
  ${If} ${FileExists} "$INSTDIR\service\veritas-service.exe"
    ExecWait '"$INSTDIR\service\veritas-service.exe" stop' $0
    !insertmacro VeritasQueryServiceRunning
    ${If} $R5 == 1
      !insertmacro VeritasLog "veritas-install-hook.txt" "svc_stop=still_running"
      !insertmacro VeritasFail "Setup could not stop the VeritasVPN service, so nothing was changed. Restart the computer and run setup again."
    ${EndIf}
    !insertmacro VeritasLog "veritas-install-hook.txt" "svc_stop=ok"
    StrCpy $R2 1
    !insertmacro VeritasWaitFileFree "$INSTDIR\service\veritas-service.exe" svcexe 20
    ${If} $R7 != 1
      StrCpy $R2 0
    ${EndIf}
    !insertmacro VeritasWaitFileFree "$INSTDIR\service\wireguard.dll" svcdll 20
    ${If} $R7 != 1
      StrCpy $R2 0
    ${EndIf}
    !insertmacro VeritasWaitFileFree "$INSTDIR\service\wstunnel.exe" svchelper 20
    ${If} $R7 != 1
      StrCpy $R2 0
    ${EndIf}
    ${If} $R2 != 1
      !insertmacro VeritasLog "veritas-install-hook.txt" "svc_files=locked"
      !insertmacro VeritasRestoreService prestop
      ${If} $R3 == "failed"
        !insertmacro VeritasFail "Setup could not replace the VeritasVPN service because another program is still using its files. Nothing was changed. Open VeritasVPN and choose Restart VPN service, then close other programs and run setup again."
      ${EndIf}
      !insertmacro VeritasFail "Setup could not replace the VeritasVPN service because another program is still using its files. The VPN service was started again and nothing was changed. Close other programs and run setup again."
    ${EndIf}
    !insertmacro VeritasLog "veritas-install-hook.txt" "svc_files=ok"
    ; Disconnect cleanly before the files are replaced. A service older than
    ; this hook has no reset command; it prints its usage and changes nothing,
    ; and the new service's reset in POSTINSTALL does the work.
    ExecWait '"$INSTDIR\service\veritas-service.exe" reset' $0
  ${EndIf}
  ; Confirm the window is still gone after stop/reset as well, in case a
  ; brief restart raced with the first wait, then tell the hook log.
  !insertmacro WaitUntilImageGone "veritasvpn-desktop.exe" desktop2 10
  ${If} $R7 != 0
    !insertmacro VeritasLog "veritas-install-hook.txt" "desktop_gone"
  ${Else}
    !insertmacro VeritasLog "veritas-install-hook.txt" "desktop_still_running"
  ${EndIf}
  ; From here on files are replaced. A later failure does not start the
  ; old service over new files; the app's stopped-service card covers it.
  StrCpy $VeritasFilesTouched 1
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; A reinstall or upgrade while connected must come up disconnected. Without
  ; this the new service found the old session on disk, resumed the tunnel,
  ; and the new window showed Not connected with every route still in it.
  ; Best effort: a failure here must not stop the install.
  ExecWait '"$INSTDIR\service\veritas-service.exe" reset' $0
  FileOpen $9 "$TEMP\veritas-install-hook.txt" a
  FileSeek $9 0 END
  FileWrite $9 "reset=$0$\n"
  FileClose $9
  ExecWait '"$INSTDIR\service\veritas-service.exe" install --client "$INSTDIR\${MAINBINARYNAME}.exe" --dll "$INSTDIR\service\wireguard.dll" --helper "$INSTDIR\service\wstunnel.exe"' $0
  ${If} $0 <> 0
    !insertmacro VeritasFail "VeritasVPN could not finish installing. Run setup again. If the VPN service stays stopped, open VeritasVPN and choose Restart VPN service."
  ${EndIf}
  ExecWait '"$INSTDIR\service\veritas-service.exe" start' $0
  ${If} $0 <> 0
    !insertmacro VeritasFail "VeritasVPN could not finish installing. Run setup again. If the VPN service stays stopped, open VeritasVPN and choose Restart VPN service."
  ${EndIf}
  !insertmacro VeritasLog "veritas-install-hook.txt" "postinstall=ok"
!macroend

; The uninstaller closes the app and helper first. The service is removed
; only after VeritasCheckUninstallFree, from Section Uninstall.
!macro NSIS_HOOK_PREUNINSTALL
  FileOpen $9 "$TEMP\veritas-uninstall-hook.txt" w
  FileWrite $9 "preuninstall$\n"
  FileClose $9
  !insertmacro StopDesktopAndHelper
!macroend

; Replaces Tauri's CheckIfAppIsRunning in Section Uninstall. Runs before the
; service is removed, so failing here leaves VeritasVPN as it was.
!macro VeritasCheckUninstallFree
  !insertmacro VeritasWaitFileFree "$INSTDIR\${MAINBINARYNAME}.exe" unapp 40
  ${If} $R7 == 1
    !insertmacro VeritasLog "veritas-uninstall-hook.txt" "lock_probe=ok"
  ${Else}
    !insertmacro VeritasLog "veritas-uninstall-hook.txt" "lock_probe=locked"
    !insertmacro VeritasFail "VeritasVPN could not be removed because another program is still using veritasvpn-desktop.exe. Close that program and try again. Nothing was removed."
  ${EndIf}
!macroend

!macro VeritasRemoveService
  ${If} ${FileExists} "$INSTDIR\service\veritas-service.exe"
    ExecWait '"$INSTDIR\service\veritas-service.exe" uninstall' $0
    !insertmacro VeritasLog "veritas-uninstall-hook.txt" "svc_uninstall=$0"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ReadEnvStr $0 PROGRAMDATA
  ${If} $0 != ""
    RMDir /r "$0\VeritasVPN"
  ${EndIf}
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "VeritasVPN"
  ExecWait 'taskkill /F /IM wstunnel.exe' $0
!macroend
