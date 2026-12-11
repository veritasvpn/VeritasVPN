; Per-machine install hooks. One elevation, from the NSIS per-machine mode.
; Signing is not done here. Cloud signing belongs in bundle.windows.signCommand
; once a real certificate exists. Do not point that at a stand-in.

; Order of an install or reinstall (see the VERITAS edits in installer.nsi):
;   1. PREINSTALL: platform checks, note whether the service runs, ask once
;      (GUI only) before closing the app, then close the app and helper and
;      wait until that process handle is gone.
;   2. VeritasCheckAppFree: the app file must be writable. Nothing else is
;      touched yet, so a failure here leaves the service and session alone.
;   3. VeritasStopServiceForUpgrade: stop the service, check its files, check
;      the app and service files again, and only then clear the saved session.
;      A failure here starts the service again. Files are not marked copied.
;   4. VeritasPreCopyProbe: the same files must still be writable after reset.
;      A failure here starts the service again. The session is already cleared.
;   5. The template copies each file with SetOverwrite try and its own retry.
;      VeritasFilesTouched becomes 1 only after a copy succeeds. A later
;      failure puts the backed-up files back when it can, and does not start
;      the old service over a mix of new files.
; Tauri's stock CheckIfAppIsRunning is not used. It asks Restart Manager who
; holds the app file and treats any holder as "VeritasVPN is running". On a
; Windows 11 PC that holder was the Program Compatibility Assistant service,
; which cannot be shut down, so the installer aborted with "Failed to kill
; VeritasVPN" after this hook had already stopped the service. The stock File
; error dialog is not used either: its silent default skips the locked file
; and continues, which mixes an old app with new service files.

Var VeritasSvcWasRunning
Var VeritasFilesTouched
Var VeritasLogName
Var VeritasBackupOk
Var VeritasCopyWasAbsent
Var VeritasCopyTries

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

; $0 is taskkill's exit code. When a process was killed, wait on its handle.
; $R4 starts as not_needed and keeps the worst result: timeout, then skipped
; (PowerShell missing), then ok.
!macro VeritasNoteProcessWait procname tag
  ${If} $0 == 0
    nsExec::ExecToStack 'powershell.exe -NoProfile -NonInteractive -Command "Wait-Process -Name ${procname} -Timeout 15 -ErrorAction SilentlyContinue"'
    Pop $R7
    Pop $R6
    StrCmp $R7 "error" veritas_pw_skip_${tag}
    StrCmp $R7 "0" veritas_pw_ok_${tag}
    StrCpy $R4 "timeout"
    Goto veritas_pw_done_${tag}
    veritas_pw_skip_${tag}:
      ${If} $R4 != "timeout"
        StrCpy $R4 "skipped"
      ${EndIf}
      Goto veritas_pw_done_${tag}
    veritas_pw_ok_${tag}:
      ${If} $R4 != "timeout"
      ${AndIf} $R4 != "skipped"
        StrCpy $R4 "ok"
      ${EndIf}
    veritas_pw_done_${tag}:
  ${EndIf}
!macroend

!macro StopDesktopAndHelper
  StrCpy $R4 "not_needed"
  ExecWait 'taskkill /F /IM veritasvpn-desktop.exe' $0
  !insertmacro VeritasNoteProcessWait "veritasvpn-desktop" desk
  ExecWait 'taskkill /F /IM wstunnel.exe' $0
  !insertmacro VeritasNoteProcessWait "wstunnel" help
  !insertmacro WaitUntilImageGone "veritasvpn-desktop.exe" desktop 30
  !insertmacro WaitUntilImageGone "wstunnel.exe" helper 10
  !insertmacro VeritasLogRuntime "proc_wait=$R4"
!macroend

; A second pass, after the service stop, in case the app came back.
; Labels differ so this can follow StopDesktopAndHelper in the same section.
!macro StopDesktopAndHelperAgain
  StrCpy $R4 "not_needed"
  ExecWait 'taskkill /F /IM veritasvpn-desktop.exe' $0
  !insertmacro VeritasNoteProcessWait "veritasvpn-desktop" againdesk
  ExecWait 'taskkill /F /IM wstunnel.exe' $0
  !insertmacro VeritasNoteProcessWait "wstunnel" againhelp
  !insertmacro WaitUntilImageGone "veritasvpn-desktop.exe" againdesktop 30
  !insertmacro WaitUntilImageGone "wstunnel.exe" againhelper 10
  ${If} $R4 != "not_needed"
    !insertmacro VeritasLogRuntime "proc_wait=$R4"
  ${EndIf}
!macroend

; Appends one line to a hook log in $TEMP.
!macro VeritasLog file line
  FileOpen $9 "$TEMP\${file}" a
  FileSeek $9 0 END
  FileWrite $9 "${line}$\n"
  FileClose $9
!macroend

; Same, using $VeritasLogName so install and uninstall share one helper.
!macro VeritasLogRuntime line
  FileOpen $9 "$TEMP\$VeritasLogName" a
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

; The app and the three service files. Sets $R2 to 1 when every one is free
; or absent. Logs ${kind}=ok or ${kind}=locked. A locked file stops the rest
; of the wait; a free file is one open and no sleep.
!macro VeritasProbeCriticalFiles kind
  StrCpy $R2 1
  !insertmacro VeritasWaitFileFree "$INSTDIR\${MAINBINARYNAME}.exe" ${kind}app 40
  ${If} $R7 != 1
    StrCpy $R2 0
  ${Else}
    !insertmacro VeritasWaitFileFree "$INSTDIR\service\veritas-service.exe" ${kind}svc 40
    ${If} $R7 != 1
      StrCpy $R2 0
    ${Else}
      !insertmacro VeritasWaitFileFree "$INSTDIR\service\wireguard.dll" ${kind}dll 40
      ${If} $R7 != 1
        StrCpy $R2 0
      ${Else}
        !insertmacro VeritasWaitFileFree "$INSTDIR\service\wstunnel.exe" ${kind}help 40
        ${If} $R7 != 1
          StrCpy $R2 0
        ${EndIf}
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ${If} $R2 == 1
    !insertmacro VeritasLog "veritas-install-hook.txt" "${kind}=ok"
  ${Else}
    !insertmacro VeritasLog "veritas-install-hook.txt" "${kind}=locked"
  ${EndIf}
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

; Shows a plain-language failure, records it, and stops. Silent, passive, and
; /UPDATE installs get no dialog: the sentence is in the hook log, and silent
; installs also print it. $R3 is left alone so the caller can branch on restore.
!macro VeritasFail message
  !insertmacro VeritasLogRuntime "fail=${message}"
  ${If} ${Silent}
    System::Call 'kernel32::AttachConsole(i -1)i.r0'
    ${If} $0 != 0
      System::Call 'kernel32::GetStdHandle(i -11)i.r0'
      FileWrite $0 "${message}$\n"
    ${EndIf}
  ${Else}
    ${If} $PassiveMode == 1
    ${OrIf} $UpdateMode == 1
    ${Else}
      MessageBox MB_ICONSTOP "${message}"
    ${EndIf}
  ${EndIf}
  Abort "${message}"
!macroend

; The session is still on disk. Say so, and say whether the service came back.
!macro VeritasFailNothingChanged
  ${If} $R3 == "failed"
    !insertmacro VeritasFail "Setup could not replace VeritasVPN because another program is still using it. Nothing was changed. Open VeritasVPN and choose Restart VPN service, then close other programs and run setup again."
  ${ElseIf} $VeritasSvcWasRunning == 1
    !insertmacro VeritasFail "Setup could not replace VeritasVPN because another program is still using it. The VPN service was started again and nothing was changed. Close other programs and run setup again."
  ${Else}
    !insertmacro VeritasFail "Setup could not replace VeritasVPN because another program is still using it. Nothing was changed. Close other programs and run setup again."
  ${EndIf}
!macroend

; reset has already cleared the saved session.
!macro VeritasFailConnectionEnded
  ${If} $R3 == "failed"
    !insertmacro VeritasFail "Setup could not replace VeritasVPN because another program is still using it. The VPN connection was ended. Open VeritasVPN and choose Restart VPN service, then close other programs and run setup again."
  ${ElseIf} $VeritasSvcWasRunning == 1
    !insertmacro VeritasFail "Setup could not replace VeritasVPN because another program is still using it. The VPN connection was ended and the VPN service was started again. Close other programs and run setup again."
  ${Else}
    !insertmacro VeritasFail "Setup could not replace VeritasVPN because another program is still using it. The VPN connection was ended. Close other programs and run setup again."
  ${EndIf}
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

; Copies the four files setup is about to replace. A missing file is fine.
; $VeritasBackupOk stays 1 only when every file that existed was copied.
!macro VeritasBackupOne src name tag
  IfFileExists "${src}" 0 veritas_bak_end_${tag}
    System::Call 'kernel32::CopyFileW(w "${src}", w "$TEMP\veritas-install-backup\${name}", i 0) i.R7'
    ${If} $R7 == 0
      StrCpy $VeritasBackupOk 0
    ${EndIf}
  veritas_bak_end_${tag}:
!macroend

!macro VeritasBackupCriticalFiles
  StrCpy $VeritasBackupOk 1
  CreateDirectory "$TEMP\veritas-install-backup"
  !insertmacro VeritasBackupOne "$INSTDIR\${MAINBINARYNAME}.exe" "veritasvpn-desktop.exe" bakapp
  !insertmacro VeritasBackupOne "$INSTDIR\service\veritas-service.exe" "veritas-service.exe" baksvc
  !insertmacro VeritasBackupOne "$INSTDIR\service\wireguard.dll" "wireguard.dll" bakdll
  !insertmacro VeritasBackupOne "$INSTDIR\service\wstunnel.exe" "wstunnel.exe" bakhelp
!macroend

!macro VeritasRestoreOneBackup name dest tag
  IfFileExists "$TEMP\veritas-install-backup\${name}" 0 veritas_rb_new_${tag}
    System::Call 'kernel32::CopyFileW(w "$TEMP\veritas-install-backup\${name}", w "${dest}", i 0) i.R7'
    ${If} $R7 == 0
      StrCpy $VeritasBackupOk 0
    ${EndIf}
    Goto veritas_rb_end_${tag}
  veritas_rb_new_${tag}:
    Delete "${dest}"
    IfFileExists "${dest}" 0 veritas_rb_end_${tag}
      StrCpy $VeritasBackupOk 0
  veritas_rb_end_${tag}:
!macroend

!macro VeritasRollbackCriticalFiles prefix
  !insertmacro VeritasRestoreOneBackup "veritasvpn-desktop.exe" "$INSTDIR\${MAINBINARYNAME}.exe" ${prefix}app
  !insertmacro VeritasRestoreOneBackup "veritas-service.exe" "$INSTDIR\service\veritas-service.exe" ${prefix}svc
  !insertmacro VeritasRestoreOneBackup "wireguard.dll" "$INSTDIR\service\wireguard.dll" ${prefix}dll
  !insertmacro VeritasRestoreOneBackup "wstunnel.exe" "$INSTDIR\service\wstunnel.exe" ${prefix}help
!macroend

!macro VeritasDiscardBackup
  RMDir /r "$TEMP\veritas-install-backup"
  ClearErrors
!macroend

; Called when a copy retry gives up. Nothing already replaced: start the
; service. Some files replaced and the backups restore: put them back and
; start the service. Otherwise leave the service stopped. The tag keeps the
; restore labels unique, because this macro is compiled once per file.
!macro VeritasAbortCopyLocked tag
  ${If} $VeritasFilesTouched != 1
    ${If} $VeritasCopyWasAbsent == 1
      !insertmacro VeritasFail "VeritasVPN could not finish installing. Run setup again. If the VPN service stays stopped, open VeritasVPN and choose Restart VPN service."
    ${EndIf}
    !insertmacro VeritasRestoreService "cf${tag}"
    !insertmacro VeritasFailConnectionEnded
  ${EndIf}
  ${If} $VeritasBackupOk == 1
    !insertmacro VeritasRollbackCriticalFiles "rb${tag}"
    ${If} $VeritasBackupOk == 1
      StrCpy $VeritasFilesTouched 0
      !insertmacro VeritasRestoreService "cr${tag}"
      !insertmacro VeritasFailConnectionEnded
    ${EndIf}
  ${EndIf}
  !insertmacro VeritasFail "VeritasVPN could not finish installing. Run setup again. If the VPN service stays stopped, open VeritasVPN and choose Restart VPN service."
!macroend

!macro NSIS_HOOK_PREINSTALL
  StrCpy $VeritasLogName "veritas-install-hook.txt"
  StrCpy $VeritasFilesTouched 0
  StrCpy $VeritasBackupOk 0
  StrCpy $VeritasCopyWasAbsent 0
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
; its files can be replaced, checks again after the process handle is gone,
; and only then clears the saved session. Any failure here starts the service
; again. This macro does not mark files copied: the copy loop does that
; after a File instruction succeeds.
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
    !insertmacro StopDesktopAndHelperAgain
    !insertmacro VeritasProbeCriticalFiles pre_reset_probe
    ${If} $R2 != 1
      !insertmacro VeritasRestoreService prereset
      !insertmacro VeritasFailNothingChanged
    ${EndIf}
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
!macroend

; Immediately before the File instructions. reset has already run, so a lock
; here ended the connection even though no file was replaced.
!macro VeritasPreCopyProbe
  !insertmacro VeritasProbeCriticalFiles pre_copy_probe
  ${If} $R2 != 1
    !insertmacro VeritasRestoreService precopy
    !insertmacro VeritasFailConnectionEnded
  ${EndIf}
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
; only after VeritasCheckUninstallFree and VeritasPreDeleteProbe, from Section Uninstall.
!macro NSIS_HOOK_PREUNINSTALL
  StrCpy $VeritasLogName "veritas-uninstall-hook.txt"
  StrCpy $VeritasFilesTouched 0
  StrCpy $VeritasSvcWasRunning 0
  ${If} ${FileExists} "$INSTDIR\service\veritas-service.exe"
    !insertmacro VeritasQueryServiceRunning
    StrCpy $VeritasSvcWasRunning $R5
  ${EndIf}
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

; After the early check and before the service is removed. A lock that
; appeared in between leaves the service installed. The brief pause is so a
; program that opens the file as soon as the first check passes is seen here,
; instead of this check passing and the service being removed.
!macro VeritasPreDeleteProbe
  !insertmacro VeritasLogRuntime "pre_delete_probe=begin"
  Sleep 500
  !insertmacro VeritasWaitFileFree "$INSTDIR\${MAINBINARYNAME}.exe" undel 40
  ${If} $R7 == 1
    !insertmacro VeritasLogRuntime "pre_delete_probe=ok"
  ${Else}
    !insertmacro VeritasLogRuntime "pre_delete_probe=locked"
    ${If} $VeritasSvcWasRunning == 1
    ${AndIf} ${FileExists} "$INSTDIR\service\veritas-service.exe"
      nsExec::Exec '"$INSTDIR\service\veritas-service.exe" start'
      Pop $R4
    ${EndIf}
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
