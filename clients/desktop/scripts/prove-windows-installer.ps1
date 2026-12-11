# Silent per-machine install, a live service pipe, an in-place reinstall, then a clean uninstall.
# Also: a program that only reads the app file must not block or be closed by
# setup, and a setup or uninstall that cannot replace a file must leave the
# VPN service running. Windows Server runners do not show the Program
# Compatibility Assistant holding the app file the way Windows 11 did, so a
# PowerShell process that holds the file stands in for it.
$ErrorActionPreference = "Stop"

$Desktop = Split-Path -Parent $PSScriptRoot
Set-Location $Desktop
$installDir = Join-Path ${env:ProgramFiles} "VeritasVPN"
$failed = $false

function Invoke-Bounded([string]$File, [string[]]$ArgumentList, [int]$Seconds) {
    $proc = Start-Process -FilePath $File -ArgumentList $ArgumentList -WindowStyle Hidden -PassThru
    if (-not $proc.WaitForExit($Seconds * 1000)) {
        taskkill /F /T /PID $proc.Id | Out-Null
        throw "deadline waiting for $File"
    }
    return $proc.ExitCode
}

function Invoke-Uninstall([int]$Seconds) {
    $un = Join-Path $installDir "uninstall.exe"
    if (-not (Test-Path $un)) { return 0 }
    # The starter copies itself to Temp and returns. The copy does the removal,
    # including this directory, so do not pass _?=.
    $proc = Start-Process -FilePath $un -ArgumentList "/S" -WindowStyle Hidden -PassThru
    if (-not $proc.WaitForExit(20000)) {
        taskkill /F /T /PID $proc.Id | Out-Null
        throw "deadline waiting for uninstall"
    }
    $deadline = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $deadline) {
        $svc = Get-Service -Name VeritasVPN -ErrorAction SilentlyContinue
        if (-not $svc -and -not (Test-Path $installDir)) { return 0 }
        Start-Sleep -Milliseconds 500
    }
    if ((Get-Service -Name VeritasVPN -ErrorAction SilentlyContinue) -or (Test-Path $installDir)) {
        throw "uninstall left the app behind"
    }
    return 0
}

function Read-NsisLog([string]$Path) {
    $bytes = [System.IO.File]::ReadAllBytes($Path)
    $text = ""
    if ($bytes.Length -ge 2 -and $bytes[0] -eq 255 -and $bytes[1] -eq 254) {
        $text = [System.Text.Encoding]::Unicode.GetString($bytes, 2, $bytes.Length - 2)
    } else {
        $utf8 = New-Object System.Text.UTF8Encoding $false
        $asUtf8 = $utf8.GetString($bytes)
        if ($asUtf8.Contains([char]0)) {
            $text = [System.Text.Encoding]::Unicode.GetString($bytes)
        } else {
            $text = $asUtf8
        }
    }
    return @($text -split "\r?\n" | ForEach-Object { $_.Trim([char]0).Trim() } | Where-Object { $_ -ne "" })
}

function Assert-ServiceRunning([int]$Seconds) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $deadline) {
        $svc = Get-Service -Name VeritasVPN -ErrorAction SilentlyContinue
        if ($svc -and $svc.Status -eq "Running") { return }
        Start-Sleep -Milliseconds 500
    }
    throw "service did not reach Running"
}

function Wait-ServiceStopped([int]$Seconds) {
    # A clean stop. Recovery restarts a crash, not this.
    $proc = Start-Process -FilePath "sc.exe" -ArgumentList @("stop", "VeritasVPN") -WindowStyle Hidden -PassThru
    if (-not $proc.WaitForExit(15000)) {
        taskkill /F /PID $proc.Id | Out-Null
        throw "deadline waiting for sc stop"
    }
    $deadline = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $deadline) {
        $svc = Get-Service -Name VeritasVPN -ErrorAction SilentlyContinue
        if ($svc -and $svc.Status -eq "Stopped") { return }
        Start-Sleep -Milliseconds 400
    }
    throw "service did not stay stopped"
}

function Read-ServiceHealth([string]$Ui) {
    $marker = Join-Path $env:TEMP "veritasvpn-service-health.txt"
    if (Test-Path $marker) { Remove-Item $marker -Force }
    $code = Invoke-Bounded $Ui @("--veritas-service-health") 25
    $body = ""
    if (Test-Path $marker) { $body = (Get-Content -Raw $marker).Trim() }
    if ($code -ne 0 -or -not $body) { throw "service health probe failed" }
    return $body
}

function Assert-PipeOk([string]$InstallDir) {
    $ui = Join-Path $InstallDir "veritasvpn-desktop.exe"
    if (-not (Test-Path $ui)) { throw "installed app is missing" }
    $marker = Join-Path $env:TEMP "veritasvpn-pipe-check.txt"
    if (Test-Path $marker) { Remove-Item $marker -Force }
    $code = Invoke-Bounded $ui @("--veritas-pipe-check") 20
    $body = ""
    if (Test-Path $marker) { $body = (Get-Content -Raw $marker).Trim() }
    if ($code -ne 0 -or $body -ne "PIPE_OK") { throw "pipe check failed" }
}

function Assert-UpgradeKept([string]$Why, [string]$RunKey, [string]$Planted, [string]$PlantFile, [string]$InstallDir) {
    $kept = (Get-ItemProperty -Path $RunKey -Name "VeritasVPN" -ErrorAction SilentlyContinue).VeritasVPN
    if ($kept -ne $Planted) { throw "$Why removed the autostart value" }
    if (-not (Test-Path $PlantFile)) { throw "$Why removed the program data file" }
    $body = (Get-Content -Raw $PlantFile).Trim()
    if ($body -ne "keep") { throw "$Why changed the program data file" }
    if (-not (Test-Path (Join-Path $InstallDir "uninstall.exe"))) { throw "$Why removed the uninstaller" }
}

function Invoke-PassiveInPlace([string]$Installer, [string]$PageLog, [string]$ExpectCompare, [string]$Label) {
    if (Test-Path $PageLog) { Remove-Item $PageLog -Force }
    $code = Invoke-Bounded $Installer @("/P") 180
    if ($code -ne 0) { throw "$Label exit $code" }
    if (-not (Test-Path $PageLog)) { throw "$Label did not record the reinstall page" }
    $pageLines = @(Read-NsisLog $PageLog)
    $pageLines | ForEach-Object { Write-Host "$Label $_" }
    if ($pageLines -notcontains "skipped") { throw "$Label did not skip the reinstall page" }
    if ($pageLines -notcontains "compare=$ExpectCompare") { throw "$Label did not take the in-place branch compare=$ExpectCompare" }
}

$script:holders = @()

function Start-FileHolder([string]$Path, [string]$Share) {
    if (-not (Test-Path $Path)) { throw "cannot hold a missing file: $Path" }
    $ready = Join-Path $env:TEMP ("veritas-holder-" + [guid]::NewGuid().ToString("N") + ".txt")
    $body = @"
`$f = `$null
for (`$i = 0; `$i -lt 40 -and -not `$f; `$i++) {
    try { `$f = [System.IO.File]::Open('$Path', 'Open', 'Read', '$Share') } catch { Start-Sleep -Milliseconds 250 }
}
if (-not `$f) { exit 3 }
Set-Content -Path '$ready' -Value 'held'
Start-Sleep -Seconds 900
`$f.Close()
"@
    $holderScript = Join-Path $env:TEMP ("veritas-holder-" + [guid]::NewGuid().ToString("N") + ".ps1")
    Set-Content -Path $holderScript -Value $body -Encoding UTF8
    $proc = Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $holderScript) -WindowStyle Hidden -PassThru
    $script:holders += $proc
    $deadline = (Get-Date).AddSeconds(30)
    while ((Get-Date) -lt $deadline) {
        if (Test-Path $ready) { return $proc }
        if ($proc.HasExited) { break }
        Start-Sleep -Milliseconds 250
    }
    Stop-FileHolder $proc
    throw "could not hold $Path with share $Share"
}

function Stop-FileHolder($Proc) {
    if ($Proc -and -not $Proc.HasExited) {
        taskkill /F /PID $Proc.Id | Out-Null
        [void]$Proc.WaitForExit(10000)
    }
}

function Set-OldStamp([string]$Path) {
    $stamp = [datetime]::new(2001, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)
    (Get-Item -LiteralPath $Path).LastWriteTimeUtc = $stamp
    return (Get-Item -LiteralPath $Path).LastWriteTimeUtc
}

# Locks $Path with share None once $Needle shows up in $HookPath. HoldSeconds
# of 0 holds until the test stops the process. The poll does not sleep, so it
# can lock in the gap after the hook line and before the next file open.
function Start-HookLock([string]$Path, [string]$HookPath, [string]$Needle, [int]$HoldSeconds) {
    $hold = 900
    if ($HoldSeconds -gt 0) { $hold = $HoldSeconds }
    $body = @"
`$needle16 = [System.Text.Encoding]::Unicode.GetBytes('$Needle')
`$needle8 = [System.Text.Encoding]::UTF8.GetBytes('$Needle')
function Find-Bytes([byte[]]`$Hay, [byte[]]`$Pin) {
    if (`$Pin.Length -eq 0 -or `$Hay.Length -lt `$Pin.Length) { return -1 }
    for (`$i = 0; `$i -le `$Hay.Length - `$Pin.Length; `$i++) {
        `$ok = `$true
        for (`$j = 0; `$j -lt `$Pin.Length; `$j++) {
            if (`$Hay[`$i + `$j] -ne `$Pin[`$j]) { `$ok = `$false; break }
        }
        if (`$ok) { return `$i }
    }
    return -1
}
`$deadline = (Get-Date).AddSeconds(180)
`$found = `$false
while ((Get-Date) -lt `$deadline) {
    if (Test-Path -LiteralPath '$HookPath') {
        try {
            `$fs = [System.IO.File]::Open('$HookPath', 'Open', 'Read', 'ReadWrite')
            try {
                `$buf = New-Object byte[] `$fs.Length
                [void]`$fs.Read(`$buf, 0, `$buf.Length)
                if ((Find-Bytes `$buf `$needle16) -ge 0 -or (Find-Bytes `$buf `$needle8) -ge 0) { `$found = `$true }
            } finally { `$fs.Close() }
        } catch {}
        if (`$found) { break }
    }
}
if (-not `$found) { exit 2 }
`$lock = `$null
for (`$n = 0; `$n -lt 50 -and -not `$lock; `$n++) {
    try { `$lock = [System.IO.File]::Open('$Path', 'Open', 'Read', 'None') } catch { Start-Sleep -Milliseconds 20 }
}
if (-not `$lock) { exit 3 }
Start-Sleep -Seconds $hold
`$lock.Close()
"@
    $holderScript = Join-Path $env:TEMP ("veritas-hooklock-" + [guid]::NewGuid().ToString("N") + ".ps1")
    Set-Content -Path $holderScript -Value $body -Encoding UTF8
    $proc = Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", $holderScript) -WindowStyle Hidden -PassThru
    $script:holders += $proc
    # Let the watcher reach its poll loop before setup writes the hook line.
    Start-Sleep -Milliseconds 1500
    if ($proc.HasExited) { throw "hook lock exited before setup started ($($proc.ExitCode))" }
    return $proc
}

function Stop-App {
    $kill = Start-Process -FilePath "taskkill" -ArgumentList @("/F", "/IM", "veritasvpn-desktop.exe") -WindowStyle Hidden -PassThru
    if (-not $kill.WaitForExit(8000)) { taskkill /F /PID $kill.Id | Out-Null }
    $deadline = (Get-Date).AddSeconds(15)
    while ((Get-Date) -lt $deadline) {
        if (-not (Get-Process -Name "veritasvpn-desktop" -ErrorAction SilentlyContinue)) { return }
        Start-Sleep -Milliseconds 300
    }
    throw "the app did not exit"
}

function Start-App([string]$Ui) {
    Start-Process -FilePath $Ui | Out-Null
    $until = (Get-Date).AddSeconds(30)
    while ((Get-Date) -lt $until) {
        if (Get-Process -Name "veritasvpn-desktop" -ErrorAction SilentlyContinue) { Start-Sleep -Seconds 2; return }
        Start-Sleep -Milliseconds 400
    }
    throw "could not start the app"
}

function Read-HookLines([string]$Path, [string]$Label) {
    $lines = @()
    if (Test-Path $Path) { $lines = @(Read-NsisLog $Path) }
    $lines | ForEach-Object { Write-Host "$Label $_" }
    return ,$lines
}

function Assert-Has([string[]]$Lines, [string]$Pattern, [string]$Why) {
    if (-not ($Lines | Where-Object { $_ -like $Pattern })) { throw $Why }
}

function Assert-Lacks([string[]]$Lines, [string]$Pattern, [string]$Why) {
    if ($Lines | Where-Object { $_ -like $Pattern }) { throw $Why }
}

function Assert-ServiceRunningNow([string]$Why) {
    $svc = Get-Service -Name VeritasVPN -ErrorAction SilentlyContinue
    if (-not $svc) { throw "$Why (service is missing)" }
    if ($svc.Status -ne "Running") { throw "$Why (service is $($svc.Status))" }
}

function Remove-Installed {
    try { Invoke-Uninstall 90 | Out-Null } catch { }
    foreach ($image in @("veritasvpn-desktop.exe", "wstunnel.exe")) {
        $kill = Start-Process -FilePath "taskkill" -ArgumentList @("/F", "/IM", $image) -WindowStyle Hidden -PassThru
        if (-not $kill.WaitForExit(8000)) { taskkill /F /PID $kill.Id | Out-Null }
    }
    $svc = Join-Path $Desktop "src-tauri\target\release\veritas-service.exe"
    if (Test-Path $svc) {
        foreach ($cmd in @("repair", "stop", "uninstall")) {
            $proc = Start-Process -FilePath $svc -ArgumentList $cmd -WindowStyle Hidden -PassThru
            if (-not $proc.WaitForExit(20000)) { taskkill /F /PID $proc.Id | Out-Null }
        }
    }
}

try {
    $installerDir = Join-Path $Desktop "src-tauri\target\release\bundle\nsis"
    $installer = Get-ChildItem -Path $installerDir -Filter "*.exe" | Select-Object -First 1
    if (-not $installer) { throw "NSIS installer was not produced" }
    $code = Invoke-Bounded $installer.FullName @("/S") 180
    $hook = Join-Path $env:TEMP "veritas-install-hook.txt"
    if (Test-Path $hook) { Get-Content $hook | ForEach-Object { Write-Host "INSTALL_HOOK $_" } }
    if ($code -ne 0) { throw "installer exit $code" }
    Write-Host "INSTALL_SILENT"

    $running = $false
    $deadline = (Get-Date).AddSeconds(45)
    while ((Get-Date) -lt $deadline) {
        $svc = Get-Service -Name VeritasVPN -ErrorAction SilentlyContinue
        if ($svc -and $svc.Status -eq "Running") { $running = $true; break }
        Start-Sleep -Milliseconds 500
    }
    if (-not $running) { throw "service did not reach Running" }
    Write-Host "INSTALL_SERVICE_RUNNING"

    $ui = Join-Path $installDir "veritasvpn-desktop.exe"
    if (-not (Test-Path $ui)) { throw "installed app is missing" }
    $marker = Join-Path $env:TEMP "veritasvpn-pipe-check.txt"
    if (Test-Path $marker) { Remove-Item $marker -Force }
    $code = Invoke-Bounded $ui @("--veritas-pipe-check") 20
    $text = ""
    if (Test-Path $marker) { $text = (Get-Content -Raw $marker).Trim() }
    if ($code -ne 0 -or $text -ne "PIPE_OK") { throw "pipe check failed" }
    Write-Host "PIPE_OK"

    # Leave the window running so the reinstall has to close it. A hook that
    # only taskkills, without waiting, lost a race with Tauri's
    # CheckIfAppIsRunning ("Failed to kill VeritasVPN").
    Start-Process -FilePath $ui | Out-Null
    $until = (Get-Date).AddSeconds(30)
    $shown = $false
    while ((Get-Date) -lt $until) {
        if (Get-Process -Name "veritasvpn-desktop" -ErrorAction SilentlyContinue) { $shown = $true; break }
        Start-Sleep -Milliseconds 400
    }
    if (-not $shown) { throw "could not start the app for the reinstall test" }
    Start-Sleep -Seconds 2
    Write-Host "REINSTALL_APP_RUNNING"

    # Reinstall over the running install, as Add/Reinstall does. The hooks must
    # stop the service, clear its saved session, wait for the window to exit,
    # and start the service again.
    $hook = Join-Path $env:TEMP "veritas-install-hook.txt"
    if (Test-Path $hook) { Remove-Item $hook -Force }
    $code = Invoke-Bounded $installer.FullName @("/S") 180
    $hookLines = @()
    if (Test-Path $hook) { $hookLines = @(Get-Content $hook) }
    $hookLines | ForEach-Object { Write-Host "REINSTALL_HOOK $_" }
    if ($code -ne 0) { throw "reinstall exit $code" }
    if (-not ($hookLines | Where-Object { $_.Trim() -eq "desktop_gone" })) { throw "reinstall did not wait for the window to exit" }
    if (-not ($hookLines | Where-Object { $_ -like "reset=*" })) { throw "reinstall did not run the reset hook" }
    # The app was left running, so the close must be seen as done. A timeout
    # here means the window was still listed after 15 seconds, which fails the
    # install's next check anyway; a false timeout was the old Wait-Process bug.
    if ($hookLines | Where-Object { $_.Trim() -eq "proc_wait=timeout" }) { throw "reinstall reported that the app did not close in time" }
    if (-not ($hookLines | Where-Object { $_.Trim() -eq "proc_wait=ok" })) { throw "reinstall did not record that the running app was closed" }
    if (-not ($hookLines | Where-Object { $_.Trim() -eq "svc_before=running" })) { throw "reinstall did not see the running service" }
    if (-not ($hookLines | Where-Object { $_.Trim() -eq "lock_probe=ok" })) { throw "reinstall did not check the app file" }
    if (-not ($hookLines | Where-Object { $_.Trim() -eq "svc_stop=ok" })) { throw "reinstall did not stop the service after the check" }
    if (-not ($hookLines | Where-Object { $_.Trim() -eq "postinstall=ok" })) { throw "reinstall did not finish the service install" }
    $running = $false
    $deadline = (Get-Date).AddSeconds(45)
    while ((Get-Date) -lt $deadline) {
        $svc = Get-Service -Name VeritasVPN -ErrorAction SilentlyContinue
        if ($svc -and $svc.Status -eq "Running") { $running = $true; break }
        Start-Sleep -Milliseconds 500
    }
    if (-not $running) { throw "service did not reach Running after the reinstall" }
    if (Test-Path $marker) { Remove-Item $marker -Force }
    $code = Invoke-Bounded $ui @("--veritas-pipe-check") 20
    $text = ""
    if (Test-Path $marker) { $text = (Get-Content -Raw $marker).Trim() }
    if ($code -ne 0 -or $text -ne "PIPE_OK") { throw "pipe check failed after the reinstall" }
    Write-Host "REINSTALL_SILENT"

    # /S never opens the Already Installed page. /P does. Plant autostart and
    # program data, then install again. Skipping the page must leave both in
    # place. A lower DisplayVersion exercises the upgrade branch of that skip.
    $runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
    if (-not (Test-Path $runKey)) { New-Item -Path $runKey -Force | Out-Null }
    $planted = "VERITAS_AUTOSTART_PLANT"
    New-ItemProperty -Path $runKey -Name "VeritasVPN" -Value $planted -PropertyType String -Force | Out-Null
    $dataDir = Join-Path $env:ProgramData "VeritasVPN"
    New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
    $plantFile = Join-Path $dataDir "veritas-upgrade-plant.txt"
    Set-Content -Path $plantFile -Value "keep" -Encoding ascii -NoNewline
    $pageLog = Join-Path $env:TEMP "veritas-reinstall-page.txt"

    Invoke-PassiveInPlace $installer.FullName $pageLog "0" "REINSTALL_PAGE"
    Assert-UpgradeKept "same-version reinstall" $runKey $planted $plantFile $installDir
    Assert-ServiceRunning 45
    Assert-PipeOk $installDir
    Write-Host "REINSTALL_IN_PLACE"

    $uninstKey = "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\VeritasVPN"
    if (-not (Test-Path $uninstKey)) {
        $uninstKey = "HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\VeritasVPN"
    }
    if (-not (Test-Path $uninstKey)) { throw "uninstall registry key is missing" }
    $currentVersion = (Get-ItemProperty -Path $uninstKey -Name "DisplayVersion").DisplayVersion
    if (-not $currentVersion) { throw "installed DisplayVersion is empty" }
    Set-ItemProperty -Path $uninstKey -Name "DisplayVersion" -Value "0.0.1"
    Write-Host "UPGRADE_FROM 0.0.1 toward $currentVersion"
    Invoke-PassiveInPlace $installer.FullName $pageLog "1" "UPGRADE_PAGE"
    Assert-UpgradeKept "upgrade" $runKey $planted $plantFile $installDir
    $after = (Get-ItemProperty -Path $uninstKey -Name "DisplayVersion").DisplayVersion
    if ($after -ne $currentVersion) { throw "upgrade did not restore DisplayVersion" }
    Assert-ServiceRunning 45
    Assert-PipeOk $installDir
    Write-Host "UPGRADE_IN_PLACE"

    # A program that only reads the app file, as the Windows Program
    # Compatibility Assistant did, with the app open. Tauri's stock check
    # listed such a holder and tried to shut it down; setup must neither
    # abort nor close it.
    $hook = Join-Path $env:TEMP "veritas-install-hook.txt"
    Start-App $ui
    $reader = Start-FileHolder $ui "ReadWrite, Delete"
    if (Test-Path $hook) { Remove-Item $hook -Force }
    $code = Invoke-Bounded $installer.FullName @("/S") 240
    $lines = Read-HookLines $hook "READER_HOOK"
    if ($code -ne 0) { throw "setup with a reading program exit $code" }
    Assert-Has $lines "lock_probe=ok" "setup did not find the app file free with a reading program"
    Assert-Has $lines "svc_stop=ok" "setup did not stop the service"
    Assert-Has $lines "desktop_gone" "setup did not close the app"
    Assert-Has $lines "postinstall=ok" "setup did not finish"
    if ($reader.HasExited) { throw "setup closed a program that only read the app file" }
    Assert-ServiceRunning 45
    Assert-PipeOk $installDir
    Stop-FileHolder $reader
    Write-Host "FOREIGN_READER_KEPT"

    # The app file cannot be replaced. Setup must stop before touching the
    # service or the saved session, and say so in plain words.
    Stop-App
    Assert-ServiceRunning 20
    $lock = Start-FileHolder $ui "None"
    if (Test-Path $hook) { Remove-Item $hook -Force }
    $code = Invoke-Bounded $installer.FullName @("/S") 240
    $lines = Read-HookLines $hook "LOCKED_APP_HOOK"
    if ($code -eq 0) { throw "setup reported success with the app file locked" }
    Assert-Has $lines "lock_probe=locked" "setup did not report the locked app file"
    Assert-Lacks $lines "svc_stop=*" "setup stopped the service before the app file was free"
    Assert-Lacks $lines "reset=*" "setup cleared the session although it stopped early"
    Assert-Has $lines "abort_restore=not_needed" "the failed-setup handler did not run"
    Assert-ServiceRunningNow "setup left the service stopped after stopping early"
    Stop-FileHolder $lock
    if (-not (Test-Path (Join-Path $installDir "uninstall.exe"))) { throw "setup removed the uninstaller after stopping early" }
    Assert-PipeOk $installDir
    Write-Host "ABORT_BEFORE_STOP_KEEPS_SERVICE"

    # A service file cannot be replaced after the service was stopped. Setup
    # must start the service again before it stops, with no file copied.
    $helperExe = Join-Path $installDir "service\wstunnel.exe"
    $lock = Start-FileHolder $helperExe "None"
    if (Test-Path $hook) { Remove-Item $hook -Force }
    $code = Invoke-Bounded $installer.FullName @("/S") 240
    $lines = Read-HookLines $hook "LOCKED_SERVICE_HOOK"
    if ($code -eq 0) { throw "setup reported success with a service file locked" }
    Assert-Has $lines "lock_probe=ok" "setup did not pass the app file check"
    Assert-Has $lines "svc_stop=ok" "setup did not stop the service"
    Assert-Has $lines "svc_files=locked" "setup did not report the locked service file"
    Assert-Has $lines "abort_restore=ok" "setup did not start the service again"
    Assert-Lacks $lines "reset=*" "setup cleared the session although it stopped early"
    Assert-ServiceRunningNow "setup left the service stopped after a locked service file"
    Stop-FileHolder $lock
    Assert-PipeOk $installDir
    Write-Host "ABORT_AFTER_STOP_RESTORES_SERVICE"

    # A lock that appears after the service files were free must not show the
    # stock file dialog, must not replace the exe, and must leave the service running.
    $before = Set-OldStamp $ui
    if (Test-Path $hook) { Remove-Item $hook -Force }
    $late = Start-HookLock $ui $hook "svc_files=ok" 0
    $code = Invoke-Bounded $installer.FullName @("/S") 240
    Stop-FileHolder $late
    $lines = Read-HookLines $hook "LATE_LOCK_HOOK"
    if ($code -eq 0) { throw "setup reported success while the app file stayed locked" }
    $sawLate = $lines | Where-Object { $_ -eq "pre_reset_probe=locked" -or $_ -eq "pre_copy_probe=locked" }
    if (-not $sawLate) { throw "setup did not report the lock that appeared before the copy" }
    Assert-Has $lines "abort_restore=ok" "setup did not start the service again"
    Assert-Lacks $lines "postinstall=ok" "setup finished after a locked app file"
    Assert-Lacks $lines "reset=*" "setup reached the postinstall reset after a locked app file"
    Assert-Lacks $lines "files_touched=1" "setup replaced a file that was locked"
    Assert-ServiceRunningNow "setup left the service stopped after a late lock"
    $after = (Get-Item -LiteralPath $ui).LastWriteTimeUtc
    if ($after.Ticks -ne $before.Ticks) { throw "setup replaced veritasvpn-desktop.exe while it was locked" }
    Assert-PipeOk $installDir
    Write-Host "LATE_LOCK_BEFORE_COPY"

    # The same lock, held only briefly, must be waited out. The exe's timestamp
    # changes only when the copy really writes it.
    $before = Set-OldStamp $ui
    if (Test-Path $hook) { Remove-Item $hook -Force }
    $brief = Start-HookLock $ui $hook "desktop_gone" 2
    $code = Invoke-Bounded $installer.FullName @("/S") 240
    if (-not $brief.HasExited) { Stop-FileHolder $brief }
    $lines = Read-HookLines $hook "LATE_LOCK_RELEASE_HOOK"
    if ($code -ne 0) { throw "setup failed after a brief lock (exit $code)" }
    Assert-Has $lines "pre_copy_probe=ok" "setup did not recheck the app file before copying"
    Assert-Has $lines "postinstall=ok" "setup did not finish after the brief lock"
    Assert-ServiceRunning 45
    $after = (Get-Item -LiteralPath $ui).LastWriteTimeUtc
    if ($after.Ticks -eq $before.Ticks) { throw "setup left the old veritasvpn-desktop.exe in place" }
    Assert-PipeOk $installDir
    Write-Host "LATE_LOCK_RELEASES"

    # Uninstall with the app file locked must not remove the service.
    $unHook = Join-Path $env:TEMP "veritas-uninstall-hook.txt"
    if (Test-Path $unHook) { Remove-Item $unHook -Force }
    $lock = Start-FileHolder $ui "None"
    $un = Join-Path $installDir "uninstall.exe"
    $starter = Start-Process -FilePath $un -ArgumentList "/S" -WindowStyle Hidden -PassThru
    if (-not $starter.WaitForExit(20000)) {
        taskkill /F /T /PID $starter.Id | Out-Null
        throw "deadline waiting for the uninstall starter"
    }
    $deadline = (Get-Date).AddSeconds(120)
    $unLines = @()
    while ((Get-Date) -lt $deadline) {
        if (Test-Path $unHook) {
            $unLines = @(Read-NsisLog $unHook)
            if ($unLines | Where-Object { $_ -like "lock_probe=*" }) { break }
        }
        Start-Sleep -Milliseconds 500
    }
    Start-Sleep -Seconds 5
    $unLines = Read-HookLines $unHook "LOCKED_UNINSTALL_HOOK"
    Assert-Has $unLines "lock_probe=locked" "uninstall did not report the locked app file"
    Assert-Lacks $unLines "svc_uninstall=*" "uninstall removed the service with the app file locked"
    Assert-ServiceRunningNow "uninstall left the service stopped or removed"
    if (-not (Test-Path $un)) { throw "uninstall removed files with the app file locked" }
    Stop-FileHolder $lock
    if (-not (Test-Path $ui)) { throw "uninstall removed the app with the app file locked" }
    Assert-PipeOk $installDir
    Write-Host "UNINSTALL_ABORT_KEEPS_SERVICE"

    # A lock that appears after the first uninstall check must still leave the service.
    if (Test-Path $unHook) { Remove-Item $unHook -Force }
    $lateUn = Start-HookLock $ui $unHook "pre_delete_probe=begin" 0
    $starter = Start-Process -FilePath $un -ArgumentList "/S" -WindowStyle Hidden -PassThru
    if (-not $starter.WaitForExit(20000)) {
        taskkill /F /T /PID $starter.Id | Out-Null
        Stop-FileHolder $lateUn
        throw "deadline waiting for the late uninstall starter"
    }
    $deadline = (Get-Date).AddSeconds(120)
    $unLines = @()
    while ((Get-Date) -lt $deadline) {
        if (Test-Path $unHook) {
            $unLines = @(Read-NsisLog $unHook)
            if ($unLines | Where-Object { $_ -like "pre_delete_probe=locked" -or $_ -like "svc_uninstall=*" }) { break }
        }
        Start-Sleep -Milliseconds 500
    }
    Start-Sleep -Seconds 3
    Stop-FileHolder $lateUn
    $unLines = Read-HookLines $unHook "LATE_UNINSTALL_HOOK"
    Assert-Has $unLines "pre_delete_probe=locked" "uninstall did not recheck the app file before removing the service"
    Assert-Lacks $unLines "svc_uninstall=*" "uninstall removed the service after a late lock"
    Assert-ServiceRunningNow "uninstall left the service stopped or removed after a late lock"
    if (-not (Test-Path $ui)) { throw "uninstall removed the app after a late lock" }
    Assert-PipeOk $installDir
    Write-Host "UNINSTALL_LATE_LOCK_KEEPS_SERVICE"

    # Service health, still on the installed app, before uninstall removes it.
    Wait-ServiceStopped 20
    $stopped = Read-ServiceHealth $ui
    if ($stopped -ne "SERVICE_STOPPED") { throw "expected stopped, got $stopped" }
    Write-Host "SERVICE_HEALTH_STOPPED"

    $cfg = Start-Process -FilePath "sc.exe" -ArgumentList @("config", "VeritasVPN", "start=", "disabled") -WindowStyle Hidden -PassThru
    if (-not $cfg.WaitForExit(15000)) {
        taskkill /F /PID $cfg.Id | Out-Null
        throw "deadline waiting for sc config"
    }
    if ($cfg.ExitCode -ne 0) { throw "could not disable the service" }
    $disabled = Read-ServiceHealth $ui
    if ($disabled -ne "SERVICE_DISABLED") { throw "expected disabled, got $disabled" }
    Write-Host "SERVICE_HEALTH_DISABLED"

    $svcExe = Join-Path $installDir "service\veritas-service.exe"
    if (-not (Test-Path $svcExe)) { throw "installed service binary is missing" }
    $code = Invoke-Bounded $svcExe @("ensure-running") 40
    if ($code -ne 0) { throw "ensure-running exit $code" }
    Assert-ServiceRunning 20
    $wmi = Get-CimInstance -ClassName Win32_Service -Filter "Name='VeritasVPN'"
    if ($wmi.StartMode -ne "Auto") { throw "ensure-running left start type $($wmi.StartMode)" }
    Assert-PipeOk $installDir
    Write-Host "SERVICE_HEALTH_RESTORED"

    if (-not (Test-Path (Join-Path $installDir "uninstall.exe"))) { throw "uninstaller is missing" }
    $code = Invoke-Uninstall 120
    if ($code -ne 0) { throw "uninstaller exit $code" }
    Write-Host "UNINSTALL_SILENT"

    $built = Join-Path $Desktop "src-tauri\target\release\veritasvpn-desktop.exe"
    if (-not (Test-Path $built)) { throw "built app is missing for the missing-service check" }
    $missing = Read-ServiceHealth $built
    if ($missing -ne "SERVICE_MISSING") { throw "after uninstall expected missing, got $missing" }
    Write-Host "SERVICE_HEALTH_MISSING"

    $dllPath = Join-Path $Desktop "src-tauri\target\wireguard-nt\dll.path"
    $env:VERITAS_WIREGUARD_DLL = (Get-Content -Raw $dllPath).Trim()
    $probe = Join-Path $Desktop "src-tauri\target\debug\veritas-service.exe"
    if (-not (Test-Path $probe)) {
        $probe = Join-Path $Desktop "src-tauri\target\release\veritas-service.exe"
    }
    $log = Join-Path $env:TEMP "veritas-leftover.txt"
    $proc = Start-Process -FilePath $probe -ArgumentList "leftover" -WindowStyle Hidden -PassThru -RedirectStandardOutput $log -RedirectStandardError (Join-Path $env:TEMP "veritas-leftover.err")
    if (-not $proc.WaitForExit(20000)) {
        taskkill /F /PID $proc.Id | Out-Null
        throw "deadline waiting for leftover"
    }
    $lines = @(Get-Content $log)
    $lines | ForEach-Object { Write-Host $_ }
    foreach ($need in @("LEFTOVER_SERVICE 0", "LEFTOVER_FILTERS 0", "LEFTOVER_ADAPTER 0")) {
        if ($lines -notcontains $need) { throw "missing $need" }
    }
    if (Test-Path $installDir) { throw "install directory remains" }
    Write-Host "INSTALL_GONE_FILES"
    $query = Start-Process -FilePath "sc.exe" -ArgumentList @("query", "VeritasVPN") -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $env:TEMP "veritas-sc.txt") -RedirectStandardError (Join-Path $env:TEMP "veritas-sc.err")
    if (-not $query.WaitForExit(15000)) {
        taskkill /F /PID $query.Id | Out-Null
        throw "deadline waiting for sc"
    }
    if ($query.ExitCode -eq 0) { throw "service still exists" }
    Write-Host "INSTALL_GONE_SERVICE"
} catch {
    Write-Host $_.Exception.Message
    $failed = $true
} finally {
    foreach ($h in $script:holders) { Stop-FileHolder $h }
    Remove-Installed
}

if ($failed) { exit 1 }
