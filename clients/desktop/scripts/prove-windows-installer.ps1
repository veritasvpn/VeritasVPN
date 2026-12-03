# Silent per-machine install, a live service pipe, an in-place reinstall, then a clean uninstall.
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
    Remove-Installed
}

if ($failed) { exit 1 }
