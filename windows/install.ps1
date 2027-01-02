if ($PSVersionTable.PSVersion.Major -lt 5 -or ($PSVersionTable.PSVersion.Major -eq 5 -and $PSVersionTable.PSVersion.Minor -lt 1)) {
    Write-Host "OpenCode Zenith requires Windows PowerShell 5.1 or higher." -ForegroundColor Red
    return
}
<#
  OpenCode setup for Windows 10/11.

  Installs (only what is missing): Git, Node.js, Python, ripgrep, fd, OpenCode, OmniRoute.
  Copies the OpenCode rules, agents, commands, skills and plugins, the model
  ranking harness, and registers the background parts:
    - OmniRoute gateway and the model sentinel start hidden at every login
    - the model benchmark runs daily at 04:00 (or as soon as the PC is on after that)
  API keys are typed by you during setup and stored only on this PC, as user
  environment variables. Nothing from the person who built this bundle is included.

  Run it through install.bat. Options:
    -SkipPrograms   do not install missing programs (only copy and configure)
    -NoOmniRoute    skip the OmniRoute part
#>
$SkipPrograms = $false
$NoOmniRoute = $false

if ($env:ZENITH_SKIP_PROGRAMS -eq '1' -or $env:SKIP_PROGRAMS -eq '1') { $SkipPrograms = $true }
if ($env:ZENITH_NO_OMNIROUTE -eq '1' -or $env:NO_OMNIROUTE -eq '1') { $NoOmniRoute = $true }

if ($args) {
    foreach ($arg in $args) {
        if ($arg -match '^[-/]?SkipPrograms$') { $SkipPrograms = $true }
        if ($arg -match '^[-/]?NoOmniRoute$') { $NoOmniRoute = $true }
    }
}

try { Set-ExecutionPolicy -ExecutionPolicy Bypass -Scope Process -Force -ErrorAction SilentlyContinue } catch {}

# Not 'Stop': Windows PowerShell 5.1 turns any stderr line of a redirected native
# program (npm/node/opencode notices) into a fatal error. Steps that must not fail
# use -ErrorAction Stop explicitly and every native call checks $LASTEXITCODE.
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$env:PYTHONIOENCODING = 'utf-8'
$OutputEncoding = [System.Text.Encoding]::UTF8
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}
$Here = if ([string]::IsNullOrWhiteSpace($PSScriptRoot)) { (Get-Location).ProviderPath } else { $PSScriptRoot }
if ([string]::IsNullOrWhiteSpace($Here)) { $Here = $env:TEMP }

$ConfigSrc = Join-Path $Here '..\config'
$TempDownload = $null
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'

if (-not (Test-Path (Join-Path $ConfigSrc 'opencode.json.template'))) {
    Write-Host "    [+] Fetching latest Opencode Zenith release..." -ForegroundColor Cyan
    $TempZip = Join-Path $env:TEMP "opencode-zenith-$Stamp.zip"
    $TempFolder = Join-Path $env:TEMP "opencode-zenith-$Stamp"
    try {
        Invoke-WebRequest -UseBasicParsing -Uri "https://github.com/Mimogu/opencode-zenith/archive/refs/heads/main.zip" -OutFile $TempZip
        Expand-Archive -Path $TempZip -DestinationPath $TempFolder -Force
        Remove-Item -Force $TempZip -ErrorAction SilentlyContinue

        $found = Get-ChildItem -Path $TempFolder -Filter 'opencode.json.template' -Recurse -File -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($found) {
            $ConfigSrc = $found.DirectoryName
        } else {
            $ConfigSrc = Join-Path $TempFolder "opencode-zenith-main\config"
        }
        $TempDownload = $TempFolder
    } catch {
        Write-Host "    FAIL Could not download Opencode Zenith release: $($_.Exception.Message)" -ForegroundColor Red
        if ([string]::IsNullOrWhiteSpace($PSScriptRoot)) {
            throw "Installation failed: $($_.Exception.Message)"
        } else {
            exit 1
        }
    }
}

$OmniRouteVersion = 'latest'
$OmniPort = 20128
$LogFile = Join-Path $env:TEMP "opencode-setup-$Stamp.log"
Start-Transcript -Path $LogFile -Append | Out-Null

function Step($m)  { Write-Host ''; Write-Host "==> $m" -ForegroundColor Cyan }
function Ok($m)    { Write-Host "    OK   $m" -ForegroundColor Green }
function Info($m)  { Write-Host "         $m" }
function Warn($m)  { Write-Host "    WARN $m" -ForegroundColor Yellow }
function Fail($m)  {
    Write-Host "    FAIL $m" -ForegroundColor Red
    Write-Host "    Full log: $LogFile"
    Stop-Transcript -ErrorAction SilentlyContinue | Out-Null
    if ([string]::IsNullOrWhiteSpace($PSScriptRoot)) {
        throw "Setup stopped: $m"
    } else {
        exit 1
    }
}
function Have($cmd) { [bool](Get-Command $cmd -ErrorAction SilentlyContinue) }
function Ask-YesNo([string]$q, [bool]$default = $true) {
    if (-not [Environment]::UserInteractive -or $env:ZENITH_NON_INTERACTIVE -eq '1') { return $default }
    $hint = if ($default) { '[Y/n]' } else { '[y/N]' }
    while ($true) {
        $raw = $null
        try {
            $raw = Read-Host "    $q $hint"
        } catch {
            return $default
        }
        if ($raw -eq $null) { return $default }
        $a = $raw.Trim().ToLower()
        if ($a -eq '') { return $default }
        if ($a -in @('y', 'yes')) { return $true }
        if ($a -in @('n', 'no')) { return $false }
    }
}
function Read-Secret([string]$prompt) {
    if (-not [Environment]::UserInteractive -or $env:ZENITH_NON_INTERACTIVE -eq '1') { return '' }
    try {
        $s = Read-Host -AsSecureString "    $prompt"
        $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
        try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b).Trim() }
        finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
    } catch {
        return ''
    }
}
function Refresh-Path {
    $m = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $u = [Environment]::GetEnvironmentVariable('Path', 'User')
    $env:Path = "$u;$m"
    foreach ($extra in @(
        "$env:LOCALAPPDATA\Microsoft\WinGet\Links",
        "$env:APPDATA\npm",
        "$env:ProgramFiles\nodejs"
    )) {
        if ((Test-Path $extra) -and ($env:Path -notlike "*$extra*")) {
            $env:Path = "$extra;" + $env:Path
        }
    }
}
function npm {
    $c = (Get-Command npm.cmd -ErrorAction SilentlyContinue)
    if (-not $c -and (Test-Path "$env:ProgramFiles\nodejs\npm.cmd")) {
        $c = Get-Item "$env:ProgramFiles\nodejs\npm.cmd"
    }
    if ($c) {
        $exe = if ($c.Source) { $c.Source } else { $c.FullName }
        & $exe @args
    } else {
        & (Get-Command npm -CommandType Application,ExternalScript -ErrorAction SilentlyContinue | Select-Object -First 1) @args
    }
}
function npx {
    $c = (Get-Command npx.cmd -ErrorAction SilentlyContinue)
    if (-not $c -and (Test-Path "$env:ProgramFiles\nodejs\npx.cmd")) {
        $c = Get-Item "$env:ProgramFiles\nodejs\npx.cmd"
    }
    if ($c) {
        $exe = if ($c.Source) { $c.Source } else { $c.FullName }
        & $exe @args
    } else {
        & (Get-Command npx -CommandType Application,ExternalScript -ErrorAction SilentlyContinue | Select-Object -First 1) @args
    }
}
function Get-NpmRoot {
    try {
        $r = (& npm root -g 2>$null | Select-Object -First 1)
        if ($r -and (Test-Path $r.Trim())) { return $r.Trim() }
    } catch {}
    $appData = [Environment]::GetFolderPath('ApplicationData')
    $fallback = Join-Path $appData 'npm\node_modules'
    if (Test-Path $fallback) { return $fallback }
    $progFiles = Join-Path $env:ProgramFiles 'nodejs\node_modules'
    if (Test-Path $progFiles) { return $progFiles }
    return $null
}
function Set-UserEnv([string]$name, [string]$value) {
    [Environment]::SetEnvironmentVariable($name, $value, 'User')
    Set-Item -Path "Env:$name" -Value $value
}
$LegacyZenithEnvDefaults = @{
    'OPENCODE_NO_SKILL_ROUTER' = '1'
    'OPENCODE_NO_PLAYBOOKS'    = '1'
    'OPENCODE_PRUNE_KEEP'      = '6'
    'OPENCODE_PRUNE_CHUNK'     = '6'
    'OPENCODE_SILENT_EVERY'    = '7'
}
function Test-LegacyZenithUserEnv {
    foreach ($reqKey in @('OPENCODE_NO_SKILL_ROUTER', 'OPENCODE_NO_PLAYBOOKS', 'OPENCODE_PRUNE_KEEP', 'OPENCODE_PRUNE_CHUNK')) {
        $curVal = [Environment]::GetEnvironmentVariable($reqKey, 'User')
        if ($null -ne $curVal) { $curVal = $curVal.Trim() }
        if ($curVal -ne $LegacyZenithEnvDefaults[$reqKey]) { return $false }
    }
    $silentVal = [Environment]::GetEnvironmentVariable('OPENCODE_SILENT_EVERY', 'User')
    if ($null -ne $silentVal) { $silentVal = $silentVal.Trim() }
    if (-not [string]::IsNullOrEmpty($silentVal) -and $silentVal -ne $LegacyZenithEnvDefaults['OPENCODE_SILENT_EVERY']) {
        return $false
    }
    return $true
}
function Clear-LegacyZenithUserEnv([bool]$ForceFromFileMigration = $false) {
    if (-not $ForceFromFileMigration -and -not (Test-LegacyZenithUserEnv)) { return }
    $cleared = @()
    foreach ($k in @('OPENCODE_NO_SKILL_ROUTER', 'OPENCODE_NO_PLAYBOOKS', 'OPENCODE_PRUNE_KEEP', 'OPENCODE_PRUNE_CHUNK', 'OPENCODE_SILENT_EVERY')) {
        $expected = $LegacyZenithEnvDefaults[$k]
        $wasCleared = $false
        $uVal = [Environment]::GetEnvironmentVariable($k, 'User')
        if ($null -ne $uVal -and $uVal.Trim() -eq $expected) {
            [Environment]::SetEnvironmentVariable($k, $null, 'User')
            $wasCleared = $true
        }
        $pItem = Get-Item -Path "Env:$k" -ErrorAction SilentlyContinue
        if ($pItem -and $null -ne $pItem.Value -and $pItem.Value.Trim() -eq $expected) {
            Remove-Item -Path "Env:$k" -ErrorAction SilentlyContinue
            $wasCleared = $true
        }
        if ($wasCleared) { $cleared += $k }
    }
    if ($cleared.Count -gt 0) {
        Ok ("cleared legacy Zenith User env overrides: " + ($cleared -join ', '))
    }
}
function Format-EnvVal([string]$val) {
    $clean = ($val -replace "[\r\n]", '').Trim()
    if ($clean -match '[\s#"''`]') {
        $escaped = $clean.Replace('\', '\\').Replace('"', '\"')
        return "`"$escaped`""
    }
    return $clean
}
function Add-UserPath([string]$dir, [switch]$Prepend) {
    if ([string]::IsNullOrWhiteSpace($dir)) { return }
    $normTarget = $dir.Trim().Trim('"').TrimEnd('\', '/')
    if (-not $normTarget) { return }
    $u = [Environment]::GetEnvironmentVariable('Path', 'User')
    $parts = @($u -split ';' | Where-Object { $_ -and ($_.Trim().Trim('"').TrimEnd('\', '/') -ne $normTarget) })
    if ($Prepend) {
        $parts = @($dir) + $parts
    } else {
        $parts = $parts + @($dir)
    }
    [Environment]::SetEnvironmentVariable('Path', ($parts -join ';'), 'User')
    Refresh-Path
}

# ----------------------------------------------------------------- checks
Step 'Checking the bundle'
if (-not (Test-Path $ConfigSrc)) {
    Fail "Configuration bundle could not be found at $ConfigSrc. Extract the whole zip, then run install.bat from the extracted folder."
}
if (Test-Path $ConfigSrc) { Get-ChildItem -Path $ConfigSrc -Recurse -File -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue }
Ok "bundle found at $ConfigSrc"
Info "log file: $LogFile"

# ----------------------------------------------------------------- programs
function Find-Python {
    # the python.org launcher knows the real interpreter; "python" may be the Microsoft Store stub
    if (Have 'py') {
        try {
            $p = (& py -3 -c "import sys; print(sys.executable)" 2>$null | Select-Object -First 1)
            if ($p -and (Test-Path $p)) { return $p }
        } catch {}
    }
    foreach ($c in @(Get-Command python -All -ErrorAction SilentlyContinue)) {
        if ($c.Source -notmatch 'WindowsApps') { return $c.Source }
    }
    return $null
}
function Node-Major {
    if (-not (Have 'node')) { return 0 }
    try { return [int]((& node --version) -replace '^v(\d+).*', '$1') } catch { return 0 }
}
# OmniRoute's own requirement (package.json engines): >=22.22.2 <23 or >=24 <27
function Node-Ok {
    if (-not (Have 'node')) { return $false }
    try {
        $v = [version](((& node --version) -replace '^v', '').Trim())
        return (($v.Major -eq 22 -and $v -ge [version]'22.22.2') -or ($v.Major -ge 24 -and $v.Major -lt 27))
    } catch { return $false }
}

$Programs = @(
    @{ Name = 'Git (includes Git Bash)'; Id = 'Git.Git';                  Test = { Have 'git' } },
    @{ Name = 'Node.js LTS';            Id = 'OpenJS.NodeJS.LTS';        Test = { Node-Ok } },
    @{ Name = 'Python 3';               Id = 'Python.Python.3.13';       Test = { [bool](Find-Python) };
       Override = '/quiet InstallAllUsers=0 PrependPath=1 Include_launcher=1 Include_test=0' },
    @{ Name = 'ripgrep (rg)';           Id = 'BurntSushi.ripgrep.MSVC';  Test = { Have 'rg' }; Optional = $true },
    @{ Name = 'fd';                     Id = 'sharkdp.fd';               Test = { Have 'fd' }; Optional = $true }
)

Step 'Checking required programs'
Refresh-Path
$missing = @($Programs | Where-Object { -not (& $_.Test) })
foreach ($p in $Programs) {
    if ($missing -contains $p) { Warn "$($p.Name): missing" } else { Ok "$($p.Name)" }
}
$missingRequired = @($missing | Where-Object { -not $_.Optional })
if ($missing.Count -gt 0) {
    if ($SkipPrograms) {
        if ($missingRequired.Count -gt 0) { Fail 'Programs are missing and -SkipPrograms was given.' }
        $missing = @()
    }
    # winget ships with Windows 10/11 but on a fresh account it is often not registered yet: register it first
    if ($missing.Count -gt 0 -and -not (Have 'winget')) {
        try {
            Add-AppxPackage -RegisterByFamilyName -MainPackage Microsoft.DesktopAppInstaller_8wekyb3d8bbwe -ErrorAction Stop
            Refresh-Path
        } catch {}
    }
    if ($missing.Count -gt 0 -and -not (Have 'winget')) {
        if ($missingRequired.Count -gt 0) {
            Fail ("winget is not available, so these could not be installed: " + (($missingRequired | ForEach-Object { $_.Name }) -join ', ') + ". Install 'App Installer' from the Microsoft Store (or install them by hand), then run install.bat again.")
        }
        Warn 'winget is not available: skipping the optional tools (ripgrep, fd)'
        $missing = @()
    }
    if ($missing.Count -gt 0 -and -not (Ask-YesNo "Install the missing programs now with winget? (Windows may ask for permission)")) {
        if ($missingRequired.Count -gt 0) { Fail 'The missing programs are required.' }
        $missing = @()
    }
    foreach ($p in $missing) {
        Info "installing $($p.Name) ..."
        $wgArgs = @('install', '--id', $p.Id, '-e', '--silent', '--accept-package-agreements', '--accept-source-agreements')
        if ($p.Override) { $wgArgs += @('--override', $p.Override) }
        & winget @wgArgs
        Refresh-Path
        if (& $p.Test) { Ok "$($p.Name) installed" }
        elseif ($p.Optional) { Warn "$($p.Name) did not install (winget exit $LASTEXITCODE); it is optional, continuing" }
        else { Fail "$($p.Name) did not install correctly (winget exit $LASTEXITCODE). Install it manually and run install.bat again." }
    }
}
$Python = Find-Python
if (-not $Python) { Fail 'Python was installed but cannot be found. Open a new window and run install.bat again.' }
Add-UserPath (Split-Path $Python)
$PythonW = Join-Path (Split-Path $Python) 'pythonw.exe'
if (-not (Test-Path $PythonW)) { $PythonW = $Python }
Ok "Python: $Python"

# Ensure graphify CLI is available for on-demand knowledge graph extraction
if (-not (Have 'graphify')) {
    Info "installing Graphify CLI for on-demand codebase knowledge graphs..."
    try {
        & $Python -m pip install -q --user graphifyy 2>$null
        # pip --user puts graphify.exe in Python's per-user Scripts folder, which is not on PATH (2026-11-26 real
        # Windows test: installed but "graphify" not found). Add that folder to the user PATH.
        $userScripts = (& $Python -c "import sysconfig;print(sysconfig.get_path('scripts', 'nt_user'))" 2>$null | Select-Object -First 1)
        if ($userScripts -and (Test-Path $userScripts.Trim())) { Add-UserPath $userScripts.Trim() }
        Refresh-Path
    } catch {}
}
if (Have 'graphify') { Ok "Graphify CLI ready (on-demand /graphify skill)" }
else { Warn "Graphify CLI not available (optional; install later with: python -m pip install --user graphifyy)" }

# ----------------------------------------------------------------- opencode
Step 'OpenCode'

function Get-OpenCodeVer([string]$cmdPath = 'opencode') {
    try {
        $vStr = (& $cmdPath --version 2>$null | Select-Object -First 1)
        if ($vStr -match 'v?(\d+)\.(\d+)\.(\d+)') {
            return [version]"$($Matches[1]).$($Matches[2]).$($Matches[3])"
        }
    } catch {}
    return $null
}

function Test-ZenithOpenCodeShim([string]$candPath) {
    if ([string]::IsNullOrWhiteSpace($candPath)) { return $false }
    $norm = $candPath.Replace('/', '\')
    if ($norm -match '(?i)\\\.config\\opencode\\bin\\opencode2?\.(cmd|bat)$') { return $true }
    if ($norm -match '(?i)\.(cmd|bat)$' -and (Test-Path -LiteralPath $candPath)) {
        try {
            $head = [IO.File]::ReadAllText($candPath, [System.Text.Encoding]::UTF8)
            if ($head -match 'ZENITH_CFG=|Managed by OpenCode Zenith') { return $true }
        } catch {}
    }
    return $false
}

function Get-ZenithShimTarget([string]$shimPath) {
    if (-not (Test-Path -LiteralPath $shimPath)) { return $null }
    try {
        foreach ($line in [IO.File]::ReadAllLines($shimPath, [System.Text.Encoding]::UTF8)) {
            if ($line -match '^\s*"([^"]+)"\s+%\*\s*$') {
                $target = [Environment]::ExpandEnvironmentVariables($Matches[1].Trim())
                if ($target -and (Test-Path -LiteralPath $target) -and -not (Test-ZenithOpenCodeShim $target)) {
                    return $target
                }
            }
        }
    } catch {}
    return $null
}

function Find-ValidOpenCode {
    $candidates = @()
    $seenPaths = @{}
    $extraTargets = @()
    foreach ($cmdName in @('opencode2', 'opencode')) {
        foreach ($c in @(Get-Command $cmdName -All -ErrorAction SilentlyContinue)) {
            if (-not $c.Source) { continue }
            if (Test-ZenithOpenCodeShim $c.Source) {
                $prevTarget = Get-ZenithShimTarget $c.Source
                if ($prevTarget) { $extraTargets += $prevTarget }
                continue
            }
            $key = $c.Source.ToLowerInvariant()
            if ($seenPaths.ContainsKey($key)) { continue }
            $v = Get-OpenCodeVer $c.Source
            if ($v) {
                $seenPaths[$key] = $true
                $candidates += @{ Name = $cmdName; Path = $c.Source; Version = $v }
            }
        }
    }
    $wellKnown = @(
        "$env:LOCALAPPDATA\Microsoft\WinGet\Links\opencode.exe",
        "$env:LOCALAPPDATA\Microsoft\WinGet\Links\opencode2.exe",
        "$env:APPDATA\npm\opencode.cmd",
        "$env:APPDATA\npm\opencode"
    ) + $extraTargets
    foreach ($p in $wellKnown) {
        if ($p -and (Test-Path -LiteralPath $p) -and -not (Test-ZenithOpenCodeShim $p)) {
            $key = $p.ToLowerInvariant()
            if ($seenPaths.ContainsKey($key)) { continue }
            $v = Get-OpenCodeVer $p
            if ($v) {
                $seenPaths[$key] = $true
                $candidates += @{ Name = 'opencode'; Path = $p; Version = $v }
            }
        }
    }
    $v2 = @($candidates | Where-Object { $_.Version.Major -ge 2 } | Sort-Object { $_.Version } -Descending)
    if ($v2.Count -gt 0) { return $v2[0] }
    if ($candidates.Count -gt 0) { return ($candidates | Sort-Object { $_.Version } -Descending)[0] }
    return $null
}

$oc = Find-ValidOpenCode

# Detect if legacy OpenCode 1.x is present in PATH and attempt cleanup
foreach ($c in @(Get-Command opencode -All -ErrorAction SilentlyContinue)) {
    if (Test-ZenithOpenCodeShim $c.Source) { continue }
    $v = Get-OpenCodeVer $c.Source
    if ($v -and ($v.Major -lt 2)) {
        Warn "Detected legacy OpenCode $($v) at $($c.Source). OpenCode Zenith requires OpenCode 2.x."
        if ($c.Source -like '*chocolatey*') {
            Info 'Removing outdated Chocolatey opencode package...'
            if (Have 'choco') {
                try { & choco uninstall opencode -y 2>$null | Out-Null } catch {}
            }
            if (Test-Path $c.Source) {
                Remove-Item $c.Source -Force -ErrorAction SilentlyContinue
            }
        }
    }
}

# If missing or outdated (e.g. legacy OpenCode 1.x like 1.18.30 from Chocolatey)
if (-not $oc -or ($oc.Version.Major -lt 2)) {
    Info 'Installing/upgrading to OpenCode 2 (@opencode/cli) ...'
    $installed = $false

    if (Have 'winget') {
        try {
            & winget install --id Anomaly.OpenCode -e --silent --accept-package-agreements --accept-source-agreements 2>$null | Out-Null
            Refresh-Path
            $oc = Find-ValidOpenCode
            if ($oc -and ($oc.Version.Major -ge 2)) { $installed = $true }
        } catch {}
    }

    if (-not $installed -and (Have 'npm')) {
        & npm uninstall -g opencode-ai 2>$null | Out-Null
        & npm install -g @opencode/cli@latest
        Refresh-Path
        $npmBin = (& npm prefix -g 2>$null).Trim()
        if ($npmBin) {
            Add-UserPath $npmBin -Prepend
            $env:Path = "$npmBin;" + $env:Path
        }
        $oc = Find-ValidOpenCode
    }
}

if (-not $oc) { Fail 'OpenCode is not on PATH after installing. Open a new window and run install.bat again.' }

# Zenith is tested on this OpenCode version; an older 2.x install is updated (a warning if that fails)
$OcTested = [version]'2.7.0'
if ($oc.Version.Major -ge 2 -and $oc.Version -lt $OcTested) {
    Info "Updating OpenCode $($oc.Version) -> latest (Zenith is tested on $OcTested) ..."
    if (Have 'winget') {
        try { & winget upgrade --id Anomaly.OpenCode -e --silent --accept-package-agreements --accept-source-agreements 2>$null | Out-Null } catch {}
        Refresh-Path
        $oc = Find-ValidOpenCode
    }
    if ($oc -and $oc.Version -lt $OcTested -and (Have 'npm') -and ($oc.Path -match 'npm')) {
        & npm install -g @opencode/cli@latest 2>$null | Out-Null
        Refresh-Path
        $oc = Find-ValidOpenCode
    }
    if ($oc -and $oc.Version -lt $OcTested) {
        Warn "OpenCode $($oc.Version) is older than $OcTested, the version Zenith is tested on: update it with 'winget upgrade Anomaly.OpenCode' or 'npm install -g @opencode/cli@latest'"
    } elseif ($oc) {
        Ok "OpenCode updated to $($oc.Version)"
    }
}
if ($oc.Version.Major -lt 2) {
    Fail "OpenCode 2.x is required for Zenith (found $($oc.Version) at $($oc.Path)). Run 'npm install -g @opencode/cli@latest' to update."
}

$OpenCodeExe = $oc.Path
$ocDir = Split-Path $OpenCodeExe
if ($ocDir) {
    Add-UserPath $ocDir -Prepend
    $env:Path = "$ocDir;" + $env:Path
}

# npm installs a .cmd shim; arguments through cmd.exe get mangled, so the harness
# calls the real entry point (node + the package's bin script) when OpenCode is not a native .exe
$OpenCodeCmd = @($OpenCodeExe)
if ($OpenCodeExe -notmatch '(?i)\.exe$') {
    try {
        $npmRoot = Get-NpmRoot
        if ($npmRoot) {
            $ocPkg = Join-Path $npmRoot '@opencode\cli\package.json'
            if (-not (Test-Path $ocPkg)) {
                $ocPkg = Join-Path $npmRoot 'opencode-ai\package.json'
            }
            if (Test-Path $ocPkg) {
                $pkg = Get-Content -LiteralPath $ocPkg -Raw -Encoding UTF8 | ConvertFrom-Json
                $bin = if ($pkg.bin -is [string]) { $pkg.bin } else { $pkg.bin.opencode }
                $binPath = Join-Path (Split-Path $ocPkg) $bin
                if ($bin -and (Test-Path $binPath)) {
                    if ($binPath -match '\.exe$') { $OpenCodeCmd = @($binPath) }
                    else { $OpenCodeCmd = @((Get-Command node).Source, $binPath) }
                }
            }
        }
    } catch {}
}
Ok "OpenCode $($oc.Version) at $OpenCodeExe"

# where this OpenCode keeps its config and data
$paths = @{}
foreach ($line in (& $OpenCodeExe debug paths 2>$null)) {
    if ($line -match '^\s*(\w+)\s+(.+?)\s*$') { $paths[$Matches[1]] = $Matches[2] }
}
$ConfigDir = if ($paths['config']) { $paths['config'] } else { Join-Path $env:USERPROFILE '.config\opencode' }
$DataDir = if ($paths['data']) { $paths['data'] } else { Join-Path $env:USERPROFILE '.local\share\opencode' }
$LogDir = if ($paths['log']) { $paths['log'] } else { Join-Path $DataDir 'log' }
Ok "config folder: $ConfigDir"

# ----------------------------------------------------------------- config files
Step 'Installing rules, agents, skills and plugins'
$backup = ''
if ((Test-Path $ConfigDir) -and (Get-ChildItem $ConfigDir -Force -ErrorAction SilentlyContinue | Select-Object -First 1)) {
    $backup = "$ConfigDir.backup-$Stamp"
    Copy-Item -Path $ConfigDir -Destination $backup -Recurse -Force -ErrorAction Stop
    Ok "existing config backed up to $backup"
}
try {
    New-Item -ItemType Directory -Force -Path $ConfigDir -ErrorAction Stop | Out-Null
    & $Python (Join-Path $ConfigSrc 'deploy_bundle.py') $ConfigDir
    if ($LASTEXITCODE -ne 0) { throw 'Zenith bundle deployment failed' }
    & $Python (Join-Path $ConfigDir 'vault_sync.py') $ConfigDir (Join-Path $ConfigSrc 'skills') (Join-Path $env:USERPROFILE '.agent-vault')
    if ($LASTEXITCODE -ne 0) { throw 'Zenith vault deployment failed' }
    $routingFile = Join-Path $ConfigDir 'zenith-config.json'
    $freshZenithCfg = -not (Test-Path -LiteralPath $routingFile)
    if ($freshZenithCfg) {
        Copy-Item -LiteralPath (Join-Path $ConfigDir 'zenith-config.example.json') -Destination $routingFile -ErrorAction Stop
    }
    $pycache = Join-Path $ConfigDir '__pycache__'
    if (Test-Path $pycache) { Remove-Item $pycache -Recurse -Force -ErrorAction SilentlyContinue }
    # Skills Zenith removed (config/retired-skills.txt): delete the old copies; a link to the user's own copy stays
    $retiredList = Join-Path $ConfigSrc 'retired-skills.txt'
    $skillsDir = Get-Item -LiteralPath (Join-Path $ConfigDir 'skills') -ErrorAction Stop
    if ((Test-Path $retiredList) -and -not $skillsDir.LinkType) {
        foreach ($line in (Get-Content -LiteralPath $retiredList -Encoding UTF8)) {
            $name = ($line -replace '#.*', '').Trim()
            if ($name -notmatch '^[a-zA-Z0-9_-]+$') { continue }
            $target = Join-Path (Join-Path $ConfigDir 'skills') $name
            $item = Get-Item -LiteralPath $target -ErrorAction SilentlyContinue
            if ($item -and $item.PSIsContainer -and -not $item.LinkType) {
                Remove-Item -LiteralPath $target -Recurse -Force -ErrorAction Stop
                Write-Host "    INFO removed retired skill: $name"
            }
        }
    }
    $binFolder = Get-Item -LiteralPath (Join-Path $ConfigDir 'bin') -ErrorAction Stop
    $oldLoop = Get-Item -LiteralPath (Join-Path $ConfigDir 'bin\opencode-loop') -ErrorAction SilentlyContinue
    if ($oldLoop -and -not $binFolder.LinkType -and -not $oldLoop.LinkType -and -not $oldLoop.PSIsContainer -and
        (Select-String -LiteralPath $oldLoop.FullName -Pattern '^"""opencode-loop: manage recurring and autonomous loop tasks for OpenCode' -Quiet)) {
        Remove-Item -LiteralPath $oldLoop.FullName -Force -ErrorAction Stop
        Info 'Removed retired opencode-loop helper'
    }
    $testPycache = Join-Path $ConfigDir 'tests\__pycache__'
    if (Test-Path $testPycache) { Remove-Item $testPycache -Recurse -Force -ErrorAction SilentlyContinue }
    $targetVbs = Join-Path $ConfigDir 'run-hidden.vbs'
    $vbsCandidates = @(
        (Join-Path $Here 'run-hidden.vbs'),
        (Join-Path $Here 'windows\run-hidden.vbs'),
        (Join-Path (Split-Path $ConfigSrc) 'windows\run-hidden.vbs')
    )
    $foundVbs = $vbsCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
    if ($foundVbs) {
        Copy-Item -Path $foundVbs -Destination $targetVbs -Force -ErrorAction SilentlyContinue
    }
    if (-not (Test-Path $targetVbs)) {
        $vbsCode = @'
' Start a program with no console window (used by the scheduled tasks).
' Usage: wscript.exe run-hidden.vbs <program> [args...]
Set shell = CreateObject("WScript.Shell")
cmd = ""
For i = 0 To WScript.Arguments.Count - 1
    arg = WScript.Arguments(i)
    If Len(arg) = 0 Or InStr(arg, " ") > 0 Or InStr(arg, Chr(9)) > 0 Or InStr(arg, Chr(34)) > 0 Then
        arg = Chr(34) & Replace(arg, Chr(34), Chr(34) & Chr(34)) & Chr(34)
    End If
    cmd = cmd & arg & " "
Next
shell.Run Trim(cmd), 0, False
'@
        [IO.File]::WriteAllText($targetVbs, $vbsCode, (New-Object System.Text.UTF8Encoding $false))
    }
    Info 'Setting up OpenCode Browse (real browser automation)...'
    $localBin = Join-Path $env:USERPROFILE '.local\bin'
    Add-UserPath $localBin -Prepend
    if (-not (Have 'browse')) {
        try {
            & ([scriptblock]::Create((Invoke-RestMethod -UseBasicParsing -Uri 'https://opencode.ai/browse/install.ps1'))) -a opencode --no-wait
            Refresh-Path
        } catch {
            Warn "Could not automatically download browse CLI: $_"
        }
    } else {
        try {
            & browse install -a opencode --no-wait
        } catch {}
    }

    $tpl = Join-Path $ConfigDir 'opencode.json.template'
    if (Test-Path $tpl) {
        $posixConfig = $ConfigDir.Replace('\', '/')
        $targetJson = Join-Path $ConfigDir 'opencode.json'
        $backupJson = if ($backup) { Join-Path $backup 'opencode.json' } else { '' }

        $mergeArgs = @((Join-Path $ConfigDir 'deploy_bundle.py'), '--merge-opencode', $ConfigDir, '--windows')
        if ($backupJson) { $mergeArgs += @('--backup-json', $backupJson) }
        & $Python @mergeArgs
        if ($LASTEXITCODE -ne 0) {
            Warn "could not merge your previous opencode.json; backup is in $backup"
        }

        $targetConfig = Join-Path $ConfigDir 'opencode.json'
        if (-not (Test-Path $targetConfig)) {
            $escapedPosix = ($posixConfig | ConvertTo-Json)
            if ($escapedPosix.Length -ge 2) { $escapedPosix = $escapedPosix.Substring(1, $escapedPosix.Length - 2) }
            $content = Get-Content -LiteralPath $tpl -Raw -Encoding UTF8
            $content = $content.Replace('{{CONFIG_DIR}}', $escapedPosix).Replace('"python3"', '"python"')
            [IO.File]::WriteAllText($targetConfig, $content, (New-Object System.Text.UTF8Encoding $false))
        }
        $browseTimeout = @{ startup = 60000; catalog = 60000; execution = 600000 }
        if (Test-Path $targetConfig) {
            try {
                $ocObj = Get-Content -LiteralPath $targetConfig -Raw -Encoding UTF8 | ConvertFrom-Json
                if ($ocObj -and $ocObj.mcp -and $ocObj.mcp.servers) {
                    $browseProp = $ocObj.mcp.servers.PSObject.Properties['browse']
                    if (-not $browseProp) {
                        $ocObj.mcp.servers | Add-Member -NotePropertyName 'browse' -NotePropertyValue ([PSCustomObject]@{
                            type    = 'local'
                            command = @('browse', 'mcp')
                            enabled = $true
                            timeout = [PSCustomObject]$browseTimeout
                        }) -Force
                        $jsonOut = $ocObj | ConvertTo-Json -Depth 20
                        [IO.File]::WriteAllText($targetConfig, $jsonOut, (New-Object System.Text.UTF8Encoding $false))
                    } elseif ($browseProp.Value -and ($null -eq $browseProp.Value.timeout -or ($browseProp.Value.timeout -is [ValueType]))) {
                        $browseProp.Value | Add-Member -NotePropertyName 'timeout' -NotePropertyValue ([PSCustomObject]$browseTimeout) -Force
                        $jsonOut = $ocObj | ConvertTo-Json -Depth 20
                        [IO.File]::WriteAllText($targetConfig, $jsonOut, (New-Object System.Text.UTF8Encoding $false))
                    }
                }
            } catch {}
        }
    }
    foreach ($uKey in @('NVIDIA_API_KEY', 'OPENROUTER_API_KEY', 'OMNIROUTE_API_KEY', 'EXPLABS_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY')) {
        $uVal = [Environment]::GetEnvironmentVariable($uKey, 'User')
        if ($uVal -and -not (Get-Item "Env:$uKey" -ErrorAction SilentlyContinue)) {
            Set-Item -Path "Env:$uKey" -Value $uVal
        }
    }
    Clear-LegacyZenithUserEnv $false
    $initSyncArgs = @((Join-Path $ConfigDir 'deploy_bundle.py'), '--sync-providers', $ConfigDir, '--align-models')
    if ($freshZenithCfg) { $initSyncArgs += '--fresh-zenith-config' }
    $initSyncOut = @(& $Python @initSyncArgs 2>&1)
    foreach ($sLine in $initSyncOut) { if ($sLine) { Write-Host $sLine } }
    $initMigrated = [bool]($initSyncOut | Where-Object { ([string]$_) -match 'Migrated legacy template flags' })
    Clear-LegacyZenithUserEnv $initMigrated
} catch { Fail "could not copy the config into ${ConfigDir}: $($_.Exception.Message)" }
$pathsJson = @{
    config = $ConfigDir; data = $DataDir; log = $LogDir
    db = (Join-Path $DataDir 'opencode.db'); bin = $OpenCodeExe; cmd = $OpenCodeCmd
} | ConvertTo-Json
# Windows PowerShell's -Encoding UTF8 adds a BOM; write plain UTF-8 instead
[IO.File]::WriteAllText((Join-Path $ConfigDir 'paths.json'), $pathsJson, (New-Object System.Text.UTF8Encoding $false))

# Install opencode, opencode2, config/bin/*, and zenith-* command shims in $ConfigDir\bin
$binDir = Join-Path $ConfigDir 'bin'
New-Item -ItemType Directory -Force -Path $binDir | Out-Null
$utf8NoBom = New-Object System.Text.UTF8Encoding $false
function Convert-ToCmdPath([string]$rawPath) {
    if ([string]::IsNullOrWhiteSpace($rawPath)) { return $rawPath }
    $norm = $rawPath.Replace('/', '\')
    $pf86 = [Environment]::GetFolderPath('ProgramFilesX86')
    $mappings = @(
        @{ Val = $env:LOCALAPPDATA; Token = '%LOCALAPPDATA%' },
        @{ Val = $env:APPDATA;      Token = '%APPDATA%' },
        @{ Val = $env:USERPROFILE;  Token = '%USERPROFILE%' },
        @{ Val = $pf86;             Token = '%ProgramFiles(x86)%' },
        @{ Val = $env:ProgramFiles; Token = '%ProgramFiles%' }
    )
    foreach ($m in $mappings) {
        if ([string]::IsNullOrWhiteSpace($m.Val)) { continue }
        $p = $m.Val.Replace('/', '\').TrimEnd('\')
        if ($p -and $norm.StartsWith("$p\", [System.StringComparison]::OrdinalIgnoreCase)) {
            return $m.Token + $norm.Substring($p.Length)
        }
    }
    return $norm
}
function Write-ZenithCmdShim([string]$destPath, [string]$cmdBody) {
    $outBody = ($cmdBody -replace "`r?`n", "`r`n").TrimEnd() + "`r`n"
    if ($outBody -match '[^\x00-\x7F]') {
        # Custom non-ASCII install path outside standard env roots: switch cmd.exe to UTF-8 before reading Unicode lines
        $lines = @($outBody.TrimEnd() -split "`r`n")
        $wrapped = New-Object System.Collections.Generic.List[string]
        $injected = $false
        foreach ($ln in $lines) {
            if (-not $injected -and $ln -match '^\s*@echo\s+off\s*$') {
                $wrapped.Add($ln)
                $wrapped.Add('set "_ZENITH_OLD_CP="')
                $wrapped.Add('for /f "tokens=2 delims=:." %%C in (''chcp'') do set "_ZENITH_OLD_CP=%%C"')
                $wrapped.Add('>nul chcp 65001')
                $injected = $true
            } elseif ($ln -match '^\s*exit\s+/b\s+%ERRORLEVEL%\s*$') {
                $wrapped.Add('set "_ZENITH_RC=%ERRORLEVEL%"')
                $wrapped.Add('if defined _ZENITH_OLD_CP >nul chcp %_ZENITH_OLD_CP%')
                $wrapped.Add('exit /b %_ZENITH_RC%')
            } else {
                $wrapped.Add($ln)
            }
        }
        if (-not $lines[-1].StartsWith('exit /b', [System.StringComparison]::OrdinalIgnoreCase)) {
            $wrapped.Add('set "_ZENITH_RC=%ERRORLEVEL%"')
            $wrapped.Add('if defined _ZENITH_OLD_CP >nul chcp %_ZENITH_OLD_CP%')
            $wrapped.Add('exit /b %_ZENITH_RC%')
        }
        $outBody = ($wrapped -join "`r`n") + "`r`n"
    }
    [IO.File]::WriteAllText($destPath, $outBody, $utf8NoBom)
}
$CmdPython = Convert-ToCmdPath $Python
$CmdOpenCodeExe = Convert-ToCmdPath $OpenCodeExe
$shimTemplate = @'
@echo off
setlocal EnableExtensions DisableDelayedExpansion
if not exist "%CD%\." cd /d "%USERPROFILE%"
set "ZENITH_CFG=%~dp0.."
set "ZENITH_ENV=%ZENITH_CFG%\free-models.env"
if exist "%ZENITH_ENV%" (
    for /f "usebackq tokens=1,* delims==" %%A in (`""__PYTHON_EXE__" "%ZENITH_CFG%\deploy_bundle.py" --print-env "%ZENITH_CFG%" 2^>nul"`) do (
        set "%%A=%%B"
    )
)
"__OPENCODE_EXE__" %*
exit /b %ERRORLEVEL%
'@
$shimContent = $shimTemplate.Replace('__PYTHON_EXE__', $CmdPython).Replace('__OPENCODE_EXE__', $CmdOpenCodeExe)
Write-ZenithCmdShim (Join-Path $binDir 'opencode.cmd') $shimContent
Write-ZenithCmdShim (Join-Path $binDir 'opencode2.cmd') $shimContent
$zenithShims = @{
    'zenith-dream.cmd'  = 'zenith_dream.py'
    'zenith-loop.cmd'   = 'zenith_loop.py'
    'zenith-race.cmd'   = 'zenith_race.py'
    'zenith-evolve.cmd' = 'zenith_evolve.py'
    'zenith-swarm.cmd'  = 'zenith_swarm.py'
}
foreach ($shimName in $zenithShims.Keys) {
    $relScript = "%~dp0..\scripts\$($zenithShims[$shimName])"
    $pyShim = "@echo off`r`n`"$CmdPython`" `"$relScript`" %*`r`n"
    Write-ZenithCmdShim (Join-Path $binDir $shimName) $pyShim
}
$GitBashExe = $null
if (Have 'git') {
    try {
        $gitRoot = Split-Path (Split-Path (Get-Command git -ErrorAction SilentlyContinue | Select-Object -First 1).Source)
        foreach ($candBash in @((Join-Path $gitRoot 'bin\bash.exe'), (Join-Path $gitRoot 'usr\bin\bash.exe'))) {
            if (Test-Path $candBash) { $GitBashExe = $candBash; break }
        }
    } catch {}
}
if (-not $GitBashExe -and (Test-Path "$env:ProgramFiles\Git\bin\bash.exe")) {
    $GitBashExe = "$env:ProgramFiles\Git\bin\bash.exe"
}
$CmdGitBashExe = if ($GitBashExe) { Convert-ToCmdPath $GitBashExe } else { $null }
foreach ($toolFile in @(Get-ChildItem -Path $binDir -File -ErrorAction SilentlyContinue)) {
    if ($toolFile.Extension -ne '') { continue }
    $firstLine = (Get-Content -LiteralPath $toolFile.FullName -TotalCount 1 -Encoding UTF8 -ErrorAction SilentlyContinue | Out-String).Trim()
    $toolCmdPath = Join-Path $binDir "$($toolFile.Name).cmd"
    $relTool = "%~dp0$($toolFile.Name)"
    if ($firstLine -match '^#!.*python') {
        Write-ZenithCmdShim $toolCmdPath "@echo off`r`n`"$CmdPython`" `"$relTool`" %*`r`n"
    } elseif ($CmdGitBashExe -and ($firstLine -match '^#!.*\b(ba)?sh\b')) {
        Write-ZenithCmdShim $toolCmdPath "@echo off`r`n`"$CmdGitBashExe`" `"$relTool`" %*`r`n"
    }
}
Add-UserPath $binDir -Prepend
$env:Path = "$binDir;" + $env:Path

New-Item -ItemType Directory -Force -Path (Join-Path $ConfigDir 'state') | Out-Null
$skillCount = @(Get-ChildItem (Join-Path $ConfigDir 'skills') -Directory).Count
Ok "installed $skillCount skills, agents, commands and plugins"

$debugOut = @(& $OpenCodeExe debug config --standalone 2>&1)
if ($LASTEXITCODE -ne 0) {
    $debugOut = @(& $OpenCodeExe debug config 2>&1)
}
if ($LASTEXITCODE -ne 0) {
    Write-Host ($debugOut -join "`n") -ForegroundColor Red
    Fail 'OpenCode rejected the installed config (opencode debug config failed).'
}
Ok 'OpenCode accepts the config'

# ----------------------------------------------------------------- omniroute
$OmniMjs = $null
$NodeExe = (Get-Command node -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $NodeExe) { $NodeExe = 'node' }
if (-not $NoOmniRoute) {
    Step "OmniRoute gateway ($OmniRouteVersion)"
    Refresh-Path
    $npmRoot = Get-NpmRoot
    $OmniMjs = if ($npmRoot) { Join-Path $npmRoot 'omniroute\bin\omniroute.mjs' } else { $null }
    if (-not $OmniMjs -or -not (Test-Path $OmniMjs)) {
        Info 'installing OmniRoute (npm) ...'
        & npm install -g "omniroute@$OmniRouteVersion"
        Refresh-Path
        $npmRoot = Get-NpmRoot
        $OmniMjs = if ($npmRoot) { Join-Path $npmRoot 'omniroute\bin\omniroute.mjs' } else { $null }
        if (-not $OmniMjs -or -not (Test-Path $OmniMjs)) { Fail 'OmniRoute did not install (npm install -g omniroute failed).' }
    }
    Ok "OmniRoute at $OmniMjs"

    function Omni { & node $OmniMjs @args }
    function Omni-Up {
        try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 "http://127.0.0.1:$OmniPort/" | Out-Null; return $true }
        catch { return [bool]($_.Exception.Response) }  # any HTTP answer means it is listening
    }
    if (-not (Omni-Up)) {
        $vbs = Join-Path $ConfigDir 'run-hidden.vbs'
        if (Test-Path $vbs) {
            Start-Process -FilePath 'wscript.exe' -ArgumentList @("`"$vbs`"", "`"$NodeExe`"", "`"$OmniMjs`"", 'serve', '--no-open')
        } else {
            Start-Process -FilePath $NodeExe -ArgumentList @("`"$OmniMjs`"", 'serve', '--no-open') -WindowStyle Hidden
        }
        Info 'starting OmniRoute ...'
        $up = $false
        for ($i = 0; $i -lt 30; $i++) { Start-Sleep -Seconds 1; if (Omni-Up) { $up = $true; break } }
        if (-not $up) { Warn 'OmniRoute did not answer within 30 seconds; it will start at the next login. Continuing.' }
    }
    if (Omni-Up) { Ok "OmniRoute is running on http://localhost:$OmniPort" }

    Step 'OmniRoute keys'
    $omniDb = Join-Path $env:USERPROFILE '.omniroute\storage.sqlite'
    if ((Test-Path $omniDb) -or (Omni-Up)) {
        Ok 'Existing OmniRoute setup detected'
        $pw1 = Read-Secret 'OmniRoute admin password (Enter = keep current password)'
        if ($pw1) {
            if ($pw1.Length -lt 8) {
                Warn 'Password must be at least 8 characters. Keeping current password.'
            } else {
                Omni setup --non-interactive --password $pw1
                if ($LASTEXITCODE -eq 0) { Ok 'admin password updated' } else { Warn "could not update password; keeping current" }
            }
        } else {
            Ok 'Current OmniRoute admin password preserved'
        }
        $pw1 = $null
    } else {
        Info 'Choose an admin password for the OmniRoute dashboard (typing is hidden).'
        while ($true) {
            $pw1 = Read-Secret 'OmniRoute admin password (Enter = skip)'
            if (-not $pw1) {
                Info 'Skipped setting admin password (set it in the dashboard anytime).'
                break
            }
            if ($pw1.Length -lt 8) { Warn 'Use at least 8 characters.'; continue }
            $pw2 = Read-Secret 'Repeat the password'
            if ($pw1 -ne $pw2) { Warn 'The passwords do not match.'; continue }
            break
        }
        if ($pw1) {
            Omni setup --non-interactive --password $pw1
            if ($LASTEXITCODE -eq 0) { Ok 'admin password set' } else { Warn "could not set the password (exit $LASTEXITCODE); set it in the dashboard instead" }
        }
        $pw1 = $null; $pw2 = $null
    }
} else {
    Step 'Direct provider API keys (-NoOmniRoute)'
}

function Clear-HiddenReadOnly([string]$filePath) {
    if (Test-Path -LiteralPath $filePath) {
        try {
            $fi = Get-Item -LiteralPath $filePath -Force -ErrorAction SilentlyContinue
            if ($fi -and ($fi.Attributes -band ([IO.FileAttributes]::Hidden -bor [IO.FileAttributes]::ReadOnly))) {
                $fi.Attributes = $fi.Attributes -band (-bnot ([IO.FileAttributes]::Hidden -bor [IO.FileAttributes]::ReadOnly))
            }
        } catch {}
    }
}

# Detect existing keys from free-models.env or user environment (runs with or without OmniRoute)
$envFile = Join-Path $ConfigDir 'free-models.env'
$envExample = Join-Path (Split-Path $ConfigSrc) '.env.example'
if (-not (Test-Path -LiteralPath $envFile) -and (Test-Path -LiteralPath $envExample)) {
    try {
        $tplEnvText = [IO.File]::ReadAllText($envExample, [System.Text.Encoding]::UTF8)
        [IO.File]::WriteAllText($envFile, $tplEnvText, (New-Object System.Text.UTF8Encoding $false))
    } catch {}
}
Clear-HiddenReadOnly $envFile
$envMap = @{}
if (Test-Path -LiteralPath $envFile) {
    foreach ($line in (Get-Content -LiteralPath $envFile -Force -Encoding UTF8)) {
        if ($line -match '^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$') {
            $val = $Matches[2].Trim()
            if ($val -match '^"((?:[^"\\]|\\.)*)"(?:\s+#.*)?$') { $val = $Matches[1] -replace '\\(["\\])', '$1' }
            elseif ($val -match "^'([^']*)'(?:\s+#.*)?$") { $val = $Matches[1] }
            else { $val = ($val -replace '\s+#.*$', '').Trim() }
            if ($val -and -not $val.StartsWith('sk-your-') -and -not $val.StartsWith('nvapi-your-') -and -not $val.StartsWith('omni-your-') -and -not $val.StartsWith('your-') -and -not $val.StartsWith('<')) {
                $envMap[$Matches[1]] = $val
            }
        }
    }
}
$addedProviders = @()

function Mask-Key($k) {
    if (-not $k -or $k.Length -le 8) { return '***' }
    return ($k.Substring(0, [Math]::Min(6, $k.Length)) + '...' + $k.Substring($k.Length - [Math]::Min(4, $k.Length)))
}

$existingNv = [Environment]::GetEnvironmentVariable('NVIDIA_API_KEY', 'User')
if (-not $existingNv -and $envMap.ContainsKey('NVIDIA_API_KEY')) {
    $existingNv = $envMap['NVIDIA_API_KEY']
    Set-UserEnv 'NVIDIA_API_KEY' $existingNv
}
Write-Host ''
if ($existingNv) {
    $m = Mask-Key $existingNv
    Info "Existing NVIDIA_API_KEY detected ($m)."
    $nvKey = Read-Secret 'NVIDIA API key (Enter = keep current key)'
    if ($nvKey) {
        $existingNv = $nvKey
        Set-UserEnv 'NVIDIA_API_KEY' $nvKey
        $env:NVIDIA_API_KEY = $nvKey
        $addedProviders += 'nvidia'
        Ok 'NVIDIA_API_KEY updated for OpenCode'
    } else {
        Ok 'Current NVIDIA_API_KEY preserved'
    }
    $nvKey = $null
} else {
    Info 'NVIDIA NIM powers the flagship Nemotron 3.5 Super VL model (free tier).'
    Info 'Create a free key at https://build.nvidia.com, or press Enter to skip.'
    $nvKey = Read-Secret 'NVIDIA API key (Enter = skip)'
    if ($nvKey) {
        $existingNv = $nvKey
        Set-UserEnv 'NVIDIA_API_KEY' $nvKey
        $env:NVIDIA_API_KEY = $nvKey
        $addedProviders += 'nvidia'
        Ok 'NVIDIA_API_KEY saved for OpenCode'
    } else { Info 'skipped NVIDIA (existing settings preserved)' }
    $nvKey = $null
}
if (-not $NoOmniRoute -and $existingNv) {
    Omni setup --non-interactive --add-provider --provider nvidia --provider-name 'NVIDIA NIM' --api-key $existingNv 2>$null | Out-Null
}

$existingOr = [Environment]::GetEnvironmentVariable('OPENROUTER_API_KEY', 'User')
if (-not $existingOr -and $envMap.ContainsKey('OPENROUTER_API_KEY')) {
    $existingOr = $envMap['OPENROUTER_API_KEY']
    Set-UserEnv 'OPENROUTER_API_KEY' $existingOr
}
Write-Host ''
if ($existingOr) {
    $m = Mask-Key $existingOr
    Info "Existing OPENROUTER_API_KEY detected ($m)."
    $orKey = Read-Secret 'OpenRouter API key (Enter = keep current key)'
    if ($orKey) {
        $existingOr = $orKey
        Set-UserEnv 'OPENROUTER_API_KEY' $orKey
        $env:OPENROUTER_API_KEY = $orKey
        $addedProviders += 'openrouter'
        Ok 'OPENROUTER_API_KEY updated for OpenCode'
    } else {
        Ok 'Current OPENROUTER_API_KEY preserved'
    }
    $orKey = $null
} else {
    Info 'OpenRouter gives free fallback models when the OpenCode free allowance runs out.'
    Info 'Create a free key at https://openrouter.ai/keys, or press Enter to skip.'
    $orKey = Read-Secret 'OpenRouter API key (Enter = skip)'
    if ($orKey) {
        $existingOr = $orKey
        Set-UserEnv 'OPENROUTER_API_KEY' $orKey
        $env:OPENROUTER_API_KEY = $orKey
        $addedProviders += 'openrouter'
        Ok 'OPENROUTER_API_KEY saved for OpenCode'
    } else { Info 'skipped OpenRouter (existing settings preserved)' }
    $orKey = $null
}
if (-not $NoOmniRoute -and $existingOr) {
    Omni setup --non-interactive --add-provider --provider openrouter --provider-name OpenRouter --api-key $existingOr --test-provider
    if ($LASTEXITCODE -eq 0) { Ok 'OpenRouter connected to OmniRoute' } else { Warn 'could not add OpenRouter to OmniRoute; add it in the dashboard' }
}

$existingOmni = $null
if (-not $NoOmniRoute) {
    $existingOmni = [Environment]::GetEnvironmentVariable('OMNIROUTE_API_KEY', 'User')
    if (-not $existingOmni -and $envMap.ContainsKey('OMNIROUTE_API_KEY')) {
        $existingOmni = $envMap['OMNIROUTE_API_KEY']
        Set-UserEnv 'OMNIROUTE_API_KEY' $existingOmni
    }
    Write-Host ''
    if ($existingOmni) {
        $m = Mask-Key $existingOmni
        Info "Existing OMNIROUTE_API_KEY detected ($m)."
        $omniKey = Read-Secret 'OmniRoute API key (Enter = keep current key)'
        if ($omniKey) {
            $existingOmni = $omniKey
            Set-UserEnv 'OMNIROUTE_API_KEY' $omniKey
            $env:OMNIROUTE_API_KEY = $omniKey
            $addedProviders += 'omniroute'
            Ok 'OMNIROUTE_API_KEY updated for OpenCode'
        } else {
            Ok 'Current OMNIROUTE_API_KEY preserved'
        }
        $omniKey = $null
    } else {
        Info "Now the OmniRoute dashboard opens in your browser (http://localhost:$OmniPort)."
        Info '  1. Log in with your admin password.'
        Info '  2. Optional: Providers -> add the AI accounts you want to route through OmniRoute'
        Info '     (for example Antigravity / Google login). The combos below use those models.'
        Info '  3. API Keys -> create a key, copy it, and come back to this window.'
        if ([Environment]::UserInteractive -and $env:ZENITH_NON_INTERACTIVE -ne '1') {
            Start-Process "http://localhost:$OmniPort"
        }
        $omniKey = Read-Secret 'Paste the OmniRoute API key (Enter = skip)'
        if ($omniKey) {
            $existingOmni = $omniKey
            Set-UserEnv 'OMNIROUTE_API_KEY' $omniKey
            $env:OMNIROUTE_API_KEY = $omniKey
            $addedProviders += 'omniroute'
            Ok 'OMNIROUTE_API_KEY saved for OpenCode'
        } else { Warn 'no OmniRoute key: OpenCode can only use OmniRoute after you set OMNIROUTE_API_KEY' }
        $omniKey = $null
    }

    Step 'OmniRoute combos'
    $combosFile = Join-Path $ConfigSrc 'omniroute-combos.json'
    if (Test-Path $combosFile) {
        if ($env:OMNIROUTE_API_KEY) {
            $existing = @()
            try {
                $rawList = (& Omni combo list --output json 2>$null | Out-String).Trim()
                if (-not $rawList) { $rawList = (& Omni combo list --json 2>$null | Out-String).Trim() }
                $parsed = $null
                if ($rawList) {
                    try { $parsed = $rawList | ConvertFrom-Json } catch {}
                    if (-not $parsed) {
                        $jsonLines = @($rawList -split "`r?`n")
                        for ($li = 0; $li -lt $jsonLines.Count; $li++) {
                            if ($jsonLines[$li] -match '^\s*[\[\{]') {
                                $candidate = ($jsonLines[$li..($jsonLines.Count - 1)] -join "`n").Trim()
                                try { $parsed = $candidate | ConvertFrom-Json; break } catch {}
                            }
                        }
                    }
                    if (-not $parsed) {
                        foreach ($marker in @('[{', '{')) {
                            $idx = $rawList.IndexOf($marker)
                            if ($idx -ge 0) {
                                try { $parsed = $rawList.Substring($idx).Trim() | ConvertFrom-Json; break } catch {}
                            }
                        }
                    }
                    if ($parsed -is [Array]) { $existing = @($parsed | ForEach-Object { $_.name }) }
                    elseif ($parsed -and $parsed.combos) { $existing = @($parsed.combos | ForEach-Object { $_.name }) }
                }
            } catch {}
            function Test-RetiredModel([string]$modelId) {
                if ([string]::IsNullOrWhiteSpace($modelId)) { return $false }
                $base = ($modelId.Trim() -split '#', 2)[0].ToLowerInvariant()
                if (-not $base) { return $false }
                if ($base -like '*nemotron-3-ultra-550b-a55b*') { return $true }
                if ($base -like '*step-5-preview*' -or $base -like '*laguna-xs-2.1*') { return $true }
                if ($base -like 'ddgw/*' -or $base -like '*/ddgw/*') { return $true }
                return $false
            }
            foreach ($c in (Get-Content -LiteralPath $combosFile -Raw -Encoding UTF8 | ConvertFrom-Json)) {
                if ($existing -contains $c.name) { Ok "combo $($c.name) already exists"; continue }
                $activeModels = @($c.models | Where-Object { $_ -and -not (Test-RetiredModel ([string]$_)) })
                if ($activeModels.Count -eq 0) { continue }
                $createRes = & Omni combo create $c.name --strategy $c.strategy --models ($activeModels -join ',') 2>&1 | Out-String
                if ($LASTEXITCODE -eq 0 -or $createRes -match 'already exists') {
                    Ok "combo $($c.name) ready"
                } else {
                    Warn "could not create $($c.name); create it in the dashboard (models: $($activeModels -join ', '))"
                }
            }
        } else { Info 'skipped (requires OMNIROUTE_API_KEY)' }
    } else { Info 'skipped (no combos file)' }
}

$envLines = @()
Clear-HiddenReadOnly $envFile
if (Test-Path -LiteralPath $envFile) { $envLines = @(Get-Content -LiteralPath $envFile -Force -Encoding UTF8) }
foreach ($pair in @(
    @{ K = 'NVIDIA_API_KEY'; V = $existingNv },
    @{ K = 'OPENROUTER_API_KEY'; V = $existingOr },
    @{ K = 'OMNIROUTE_API_KEY'; V = $existingOmni }
)) {
    if ($pair.V) {
        $env:Path = $env:Path
        Set-Item -Path "Env:$($pair.K)" -Value $pair.V
        $formattedVal = Format-EnvVal $pair.V
        $found = $false
        for ($i = 0; $i -lt $envLines.Count; $i++) {
            if ($envLines[$i] -match "^\s*(?:export\s+)?$($pair.K)\s*=") {
                $envLines[$i] = "$($pair.K)=$formattedVal"
                $found = $true
                break
            }
        }
        if (-not $found) {
            $envLines += "$($pair.K)=$formattedVal"
        }
    }
}
if ($envLines.Count -gt 0) {
    Clear-HiddenReadOnly $envFile
    [IO.File]::WriteAllText($envFile, ($envLines -join [Environment]::NewLine), (New-Object System.Text.UTF8Encoding $false))
}
$finalSyncArgs = @((Join-Path $ConfigDir 'deploy_bundle.py'), '--sync-providers', $ConfigDir, '--align-models')
if (-not $NoOmniRoute) { $finalSyncArgs += '--reconcile-combos' }
if ($freshZenithCfg) { $finalSyncArgs += '--fresh-zenith-config' }
if ($addedProviders.Count -gt 0) { $finalSyncArgs += @('--added-providers', ($addedProviders -join ',')) }
$finalSyncOut = @(& $Python @finalSyncArgs 2>&1)
foreach ($sLine in $finalSyncOut) { if ($sLine) { Write-Host $sLine } }
$finalMigrated = [bool]($finalSyncOut | Where-Object { ([string]$_) -match 'Migrated legacy template flags' })
Clear-LegacyZenithUserEnv $finalMigrated

# ----------------------------------------------------------------- local embedding
Step 'Checking local embedding AI (Ollama)'
if (Have 'ollama') {
    Ok 'Ollama found'
    $ollamaUp = $false
    try {
        $res = Invoke-WebRequest -Uri 'http://127.0.0.1:11434/api/tags' -TimeoutSec 2 -UseBasicParsing -ErrorAction Stop
        if ($res.StatusCode -eq 200) { $ollamaUp = $true }
    } catch {}

    if (-not $ollamaUp) {
        Info 'Ollama service is not running. Attempting to start Ollama background service...'
        try {
            Start-Process -FilePath 'ollama.exe' -ArgumentList 'serve' -WindowStyle Hidden
            for ($i = 0; $i -lt 4; $i++) {
                Start-Sleep -Seconds 1
                try {
                    $res = Invoke-WebRequest -Uri 'http://127.0.0.1:11434/api/tags' -TimeoutSec 1 -UseBasicParsing -ErrorAction Stop
                    if ($res.StatusCode -eq 200) { $ollamaUp = $true; break }
                } catch {}
            }
        } catch {}
    }

    if ($ollamaUp) {
        $models = @()
        try { $models = @(& ollama list 2>$null) } catch {}
        if ($models -notmatch 'embeddinggemma') {
            if (Ask-YesNo 'Download recommended local embedding model (embeddinggemma, ~620MB)?' $true) {
                Info 'Pulling recommended local embedding model (embeddinggemma, ~620MB)...'
                & ollama pull embeddinggemma
                if ($LASTEXITCODE -eq 0) { Ok 'embeddinggemma pulled successfully' } else { Warn 'could not pull embeddinggemma; you can run "ollama pull embeddinggemma" later' }
            } else {
                Info 'Skipping embeddinggemma download. You can run "ollama pull embeddinggemma" anytime.'
            }
        } else {
            Ok 'embeddinggemma model is ready'
        }
    } else {
        Warn 'Ollama is installed but the background service is not running on http://127.0.0.1:11434.'
        Info 'Zenith will use built-in BM25 keyword matching for skills and memory.'
        Info 'To enable semantic embeddings anytime: start Ollama and run "ollama pull embeddinggemma". Continuing.'
    }
} else {
    Write-Host ''
    if (Ask-YesNo 'Ollama is not installed. Would you like to install Ollama and download embeddinggemma (~620MB) for vector search?' $false) {
        Step 'Installing Ollama via winget'
        & winget install -e --id Ollama.Ollama --accept-source-agreements --accept-package-agreements
        Refresh-Path
        if (Have 'ollama') {
            Ok 'Ollama installed successfully'
            try { Start-Process -FilePath 'ollama.exe' -ArgumentList 'serve' -WindowStyle Hidden } catch {}
            $wingetOllamaUp = $false
            for ($i = 0; $i -lt 5; $i++) {
                Start-Sleep -Seconds 1
                try {
                    $res = Invoke-WebRequest -Uri 'http://127.0.0.1:11434/api/tags' -TimeoutSec 1 -UseBasicParsing -ErrorAction Stop
                    if ($res.StatusCode -eq 200) { $wingetOllamaUp = $true; break }
                } catch {}
            }
            if ($wingetOllamaUp) {
                Info 'Pulling embeddinggemma model...'
                & ollama pull embeddinggemma
                if ($LASTEXITCODE -eq 0) { Ok 'embeddinggemma model is ready' }
            } else {
                Warn 'Ollama service was not ready in time. You can run "ollama pull embeddinggemma" once started.'
            }
        } else {
            Warn 'Ollama was installed; open a new terminal or reboot to use it'
        }
    } else {
        Info 'Skipping Ollama. Zenith will use fast built-in BM25 keyword matching for skills and memory.'
        Info 'To enable semantic vector embeddings anytime: install Ollama and run "ollama pull embeddinggemma"'
    }
}

# ----------------------------------------------------------------- background
Step 'Background: sentinel, OmniRoute at login, daily model benchmark'
$vbs = Join-Path $ConfigDir 'run-hidden.vbs'
$startup = [Environment]::GetFolderPath('Startup')
if ([string]::IsNullOrWhiteSpace($startup)) { $startup = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup' }
$launcher = Join-Path $startup 'OpenCode-background.vbs'
$lines = @(
    "' Started at login by the OpenCode setup. Delete this file to stop it.",
    'Set shell = CreateObject("WScript.Shell")',
    ('shell.Run """' + $PythonW + '"" ""' + (Join-Path $ConfigDir 'sentinel.py') + '""", 0, False')
)
if ($OmniMjs) { $lines += ('shell.Run """' + $NodeExe + '"" ""' + $OmniMjs + '"" serve --no-open", 0, False') }
try {
    New-Item -ItemType Directory -Force -Path $startup -ErrorAction Stop | Out-Null
    [IO.File]::WriteAllText($launcher, (($lines -join "`r`n") + "`r`n"), [System.Text.Encoding]::Unicode)
    Ok "login launcher: $launcher"
} catch {
    Warn "could not write the login launcher ($($_.Exception.Message)); start the background services by running install.bat again later"
}

Get-CimInstance Win32_Process -Filter "Name like 'python%'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match 'sentinel\.py' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
if (Test-Path -LiteralPath $vbs) {
    Start-Process -FilePath 'wscript.exe' -ArgumentList @("`"$vbs`"", "`"$PythonW`"", "`"$(Join-Path $ConfigDir 'sentinel.py')`"") -WorkingDirectory $ConfigDir
} else {
    Start-Process -FilePath $PythonW -ArgumentList @("`"$(Join-Path $ConfigDir 'sentinel.py')`"") -WorkingDirectory $ConfigDir -WindowStyle Hidden
}
Ok 'sentinel started'
# Open OpenCode windows keep the old setup until restarted. Closing them loses replies in progress,
# so ask first (default no; never without asking): the background service is restarted below either way.
$openOc = @(Get-Process -Name 'OpenCode', 'opencode-cli' -ErrorAction SilentlyContinue)
if ($openOc.Count -gt 0) {
    if (Ask-YesNo "OpenCode is running. Close it now so the new setup loads? (replies in progress are lost)" $false) {
        $openOc | Stop-Process -Force -ErrorAction SilentlyContinue
        Ok 'closed the running OpenCode'
    } else {
        Warn 'OpenCode is still running: close and reopen it to load the new setup'
    }
}
try {
    $svcStatus = (& $OpenCodeExe service status 2>$null | Select-Object -First 1)
    if ($svcStatus -and $svcStatus -match '^https?://') {
        & $OpenCodeExe service restart 2>$null | Out-Null
    }
} catch {}

$taskName = 'OpenCode Model Lab'
try {
    $action = New-ScheduledTaskAction -Execute $PythonW -Argument "`"$(Join-Path $ConfigDir 'model_lab.py')`"" -WorkingDirectory $ConfigDir
    $trigger = New-ScheduledTaskTrigger -Daily -At 4am
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 2)
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Description 'Ranks the free AI models for OpenCode (uses about 14 free messages a day).' -Force | Out-Null
    Ok "scheduled task '$taskName' (daily 04:00, catches up if the PC was off)"
} catch {
    & schtasks.exe /Create /F /SC DAILY /ST 04:00 /TN $taskName /TR "`"$PythonW`" `"$(Join-Path $ConfigDir 'model_lab.py')`"" | Out-Null
    if ($LASTEXITCODE -eq 0) { Ok "scheduled task '$taskName' (daily 04:00)" } else { Warn "could not create the daily benchmark task: $($_.Exception.Message)" }
}

$dreamTask = 'OpenCode Dream'
$dreamScript = Join-Path $ConfigDir 'scripts\zenith_dream.py'
try {
    $dreamAction = New-ScheduledTaskAction -Execute $PythonW -Argument "`"$dreamScript`" --consolidate" -WorkingDirectory $ConfigDir
    $dreamTrigger = New-ScheduledTaskTrigger -Once -At 1am -RepetitionInterval (New-TimeSpan -Hours 6)
    $dreamSettings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
    Register-ScheduledTask -TaskName $dreamTask -Action $dreamAction -Trigger $dreamTrigger -Settings $dreamSettings -Description 'Consolidates OpenCode Zenith episodic and semantic memory every 6 hours.' -Force | Out-Null
    Ok "scheduled task '$dreamTask' (every 6h, catches up if the PC was off)"
} catch {
    & schtasks.exe /Create /F /SC HOURLY /MO 6 /TN $dreamTask /TR "`"$PythonW`" `"$dreamScript`" --consolidate" | Out-Null
    if ($LASTEXITCODE -eq 0) { Ok "scheduled task '$dreamTask' (every 6h)" } else { Warn "could not create the dream consolidation task: $($_.Exception.Message)" }
}

$evolveTask = 'OpenCode Evolve'
$evolveScript = Join-Path $ConfigDir 'scripts\zenith_evolve.py'
try {
    $evolveMine = New-ScheduledTaskAction -Execute $PythonW -Argument "`"$evolveScript`" mine" -WorkingDirectory $ConfigDir
    $evolveRun  = New-ScheduledTaskAction -Execute $PythonW -Argument "`"$evolveScript`" run" -WorkingDirectory $ConfigDir
    $evolveTrigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Sunday -At 5am
    $evolveSettings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 1)
    Register-ScheduledTask -TaskName $evolveTask -Action @($evolveMine, $evolveRun) -Trigger $evolveTrigger -Settings $evolveSettings -Description 'Weekly OpenCode Zenith failure mining and GEPA self-evolution report.' -Force | Out-Null
    Ok "scheduled task '$evolveTask' (weekly Sun 05:00, catches up if the PC was off)"
} catch {
    $evolveFallback = "cmd.exe /c `"`"$Python`" `"$evolveScript`" mine && `"$Python`" `"$evolveScript`" run`""
    & schtasks.exe /Create /F /SC WEEKLY /D SUN /ST 05:00 /TN $evolveTask /TR $evolveFallback | Out-Null
    if ($LASTEXITCODE -eq 0) { Ok "scheduled task '$evolveTask' (weekly Sun 05:00)" } else { Warn "could not create the weekly evolve task: $($_.Exception.Message)" }
}

# ----------------------------------------------------------------- verify
Step 'Verifying'
Push-Location $ConfigDir
try {
    & $Python -c "import oclib, model_lab, sentinel, lab_tasks; print('harness imports OK')"
    if ($LASTEXITCODE -ne 0) { Warn 'the Python harness failed to import' } else { Ok 'Python harness' }
    $graderOut = @(& $Python (Join-Path $ConfigDir 'tests\test_lab_tasks.py') 2>&1)
    if ($LASTEXITCODE -eq 0) { Ok 'offline grader tests pass' } else { Info ($graderOut -join "`n"); Warn 'offline grader tests failed (see log)' }
    $cands = @(& $Python model_lab.py --list 2>$null | Where-Object { $_ -match '/' })
    Ok "$($cands.Count) models available for ranking"
} finally { Pop-Location }
$agents = (& $OpenCodeExe debug agents 2>$null | Out-String)
if ($agents -match '"build"') { Ok 'OpenCode loads the agents' } else { Warn 'could not confirm the agents loaded' }

$mcpOut = @(& $OpenCodeExe mcp list 2>&1)
if ($mcpOut.Count -gt 0) {
    Ok "MCP servers ready ($($mcpOut.Count) configured):"
    foreach ($m in $mcpOut) { Info "       $m" }
} else {
    Warn 'No MCP servers listed yet. Run /reload inside OpenCode or restart the terminal.'
}

Write-Host ''
if (Ask-YesNo 'Run a quick model test now? (uses about 3 free messages, takes a few minutes)' $false) {
    Push-Location $ConfigDir
    & $Python model_lab.py --smoke
    Pop-Location
}

Write-Host ''
Write-Host '==========================================================================' -ForegroundColor Cyan
Write-Host '               OpenCode Browser Extension Setup Guide                 ' -ForegroundColor Cyan
Write-Host '==========================================================================' -ForegroundColor Cyan
Write-Host "OpenCode uses the official 'OpenCode Browse' extension to drive your real"
Write-Host 'browser without port conflicts or losing your login sessions.'
Write-Host ''
Write-Host '1. Install the Extension (Chrome Web Store):'
Write-Host '   https://chromewebstore.google.com/detail/mfnicocicmmlkpjnaffgihfjhdgjkdjg' -ForegroundColor Yellow
Write-Host ''
Write-Host '2. Browser Compatibility:'
Write-Host '   * Google Chrome & Chromium : Click "Add to Chrome"'
Write-Host '   * Brave                    : Click "Add to Brave"'
Write-Host '   * Microsoft Edge           : Click "Allow extensions from other stores",'
Write-Host '                                then click "Add to Edge"'
Write-Host '   * Opera / Vivaldi / Arc    : Installs directly from Chrome Web Store'
Write-Host ''
Write-Host '   * Note for Firefox users: Firefox does not support Chromium extensions.'
Write-Host '     Keep a Chromium-based browser (Edge, Chrome, Brave) installed for'
Write-Host '     OpenCode browser automation tasks.'
Write-Host ''
Write-Host '3. Activation:'
Write-Host '   Once installed, click the OpenCode Browse icon in your browser toolbar'
Write-Host '   once to connect it to OpenCode.'
Write-Host ''
Write-Host '4. Recommended Extension Settings:'
Write-Host '   * Right-click the Browse extension icon -> Options:'
Write-Host "     - Set 'Collapse agent groups' to 'Never' to keep tabs expanded and visible"
Write-Host '       in your tab strip (otherwise Chromium folds them into a collapsed dot).'
Write-Host "     - 'Where agents open their tabs': 'Your window' (shared) or 'Own window'."
Write-Host '==========================================================================' -ForegroundColor Cyan
Write-Host ''

if ([Environment]::UserInteractive -and $env:ZENITH_NON_INTERACTIVE -ne '1') {
    if (Ask-YesNo 'Open the extension link in your default browser now?' $true) {
        Start-Process 'https://chromewebstore.google.com/detail/mfnicocicmmlkpjnaffgihfjhdgjkdjg'
    }
}

# ----------------------------------------------------------------- done
Step 'Done'
Info 'Open a NEW terminal window (so the new keys and PATH apply) and run:  opencode'
Info "Config folder:      $ConfigDir"
Info "Model ranking:      runs daily at 04:00 (task '$taskName'); status:  python `"$(Join-Path $ConfigDir 'oc-status.py')`""
Info "Background at login: $launcher"
if ($OmniMjs) { Info "OmniRoute dashboard: http://localhost:$OmniPort" }
Info "Setup log:          $LogFile"
Info 'To remove everything later, run uninstall.bat from this folder.'
if ($TempDownload -and (Test-Path $TempDownload)) {
    Remove-Item -Path $TempDownload -Recurse -Force -ErrorAction SilentlyContinue
}
Stop-Transcript -ErrorAction SilentlyContinue | Out-Null
if (-not [string]::IsNullOrWhiteSpace($PSScriptRoot)) {
    exit 0
}
