if ($PSVersionTable.PSVersion.Major -lt 5 -or ($PSVersionTable.PSVersion.Major -eq 5 -and $PSVersionTable.PSVersion.Minor -lt 1)) {
    Write-Host "OpenCode Zenith requires Windows PowerShell 5.1 or higher." -ForegroundColor Red
    return
}
<#
  Removes what install.ps1 set up: the login launcher, the scheduled tasks,
  the running sentinel/OmniRoute processes, and (after confirmation) the OpenCode
  config folder and the saved API keys. Programs installed with winget/npm
  (Git, Node.js, Python, OpenCode, OmniRoute) are left installed.
#>
$ErrorActionPreference = 'Continue'
$AutoYes = ($env:ZENITH_YES -eq '1')
if ($args) {
    foreach ($arg in $args) {
        if ($arg -match '^[-/]?(y|yes)$') { $AutoYes = $true }
    }
}
function Ask-YesNo([string]$q, [bool]$default = $false) {
    if ($AutoYes) { return $true }
    if (-not [Environment]::UserInteractive -or $env:ZENITH_NON_INTERACTIVE -eq '1') { return $default }
    $hint = if ($default) { '[Y/n]' } else { '[y/N]' }
    try {
        $raw = Read-Host "    $q $hint"
    } catch {
        return $default
    }
    if ($null -eq $raw) { return $default }
    $a = $raw.Trim().ToLower()
    if ($a -eq '') { return $default }
    return ($a -in @('y', 'yes'))
}

Write-Host '==> Stopping background parts' -ForegroundColor Cyan
$configDir = $null
$ocBin = $null
$defaultCfg = Join-Path $env:USERPROFILE '.config\opencode'
$pathsJsonFile = Join-Path $defaultCfg 'paths.json'
if (Test-Path -LiteralPath $pathsJsonFile) {
    try {
        $pObj = Get-Content -LiteralPath $pathsJsonFile -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($pObj.config) { $configDir = [string]$pObj.config }
        if ($pObj.bin -and (Test-Path -LiteralPath ([string]$pObj.bin))) { $ocBin = [string]$pObj.bin }
    } catch {}
}
if (-not $configDir -and (Get-Command opencode -ErrorAction SilentlyContinue)) {
    foreach ($line in (& opencode debug paths 2>$null)) { if ($line -match '^\s*config\s+(.+?)\s*$') { $configDir = $Matches[1] } }
}
if (-not $configDir) { $configDir = $defaultCfg }

if (-not $ocBin) {
    $ocCmd = Get-Command opencode -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($ocCmd) { $ocBin = $ocCmd.Source }
}
if ($ocBin) {
    try { & $ocBin service stop 2>$null | Out-Null } catch {}
}

$launcher = Join-Path ([Environment]::GetFolderPath('Startup')) 'OpenCode-background.vbs'
if (Test-Path -LiteralPath $launcher) { Remove-Item -LiteralPath $launcher -Force; Write-Host '    removed login launcher' }
foreach ($tn in @('OpenCode Model Lab', 'OpenCode Dream', 'OpenCode Evolve')) {
    & schtasks.exe /Delete /F /TN $tn 2>$null | Out-Null
}
Write-Host '    removed scheduled tasks (Model Lab, Dream, Evolve; if present)'

$cfgWinRe = [regex]::Escape($configDir.TrimEnd('\', '/'))
$cfgPosixRe = [regex]::Escape($configDir.TrimEnd('\', '/').Replace('\', '/'))
$ancestorPids = @{}
$allProcs = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)
$procById = @{}
foreach ($pr in $allProcs) { $procById[[int]$pr.ProcessId] = $pr }
$walkPid = [int]$PID
for ($hop = 0; $hop -lt 16 -and $walkPid -gt 0; $hop++) {
    $ancestorPids[$walkPid] = $true
    if ($procById.ContainsKey($walkPid)) {
        $nextPid = [int]$procById[$walkPid].ParentProcessId
        if ($nextPid -le 0 -or $ancestorPids.ContainsKey($nextPid)) { break }
        $walkPid = $nextPid
    } else {
        break
    }
}
$daemonPattern = "(?i)(omniroute\.mjs|opencode(?:-cli)?(?:\.exe)?[`"']?\s+serve\s+--service|(?:$cfgWinRe|$cfgPosixRe)[\\/]+sentinel\.py)"
$daemonExeRe = '^(?i)(pythonw?|node|bun|opencode(?:-cli)?)(\.exe)?$'
$allProcs |
    Where-Object {
        -not $ancestorPids.ContainsKey([int]$_.ProcessId) -and
        $_.Name -match $daemonExeRe -and
        $_.CommandLine -and ($_.CommandLine -match $daemonPattern)
    } |
    ForEach-Object {
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
        Write-Host "    stopped $($_.Name) ($($_.ProcessId))"
    }

$binDir = Join-Path $configDir 'bin'
$normBinDir = $binDir.Trim().Trim('"').TrimEnd('\', '/')
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if ($userPath -and $normBinDir) {
    $origParts = @($userPath -split ';' | Where-Object { $_ })
    $cleaned = @($origParts | Where-Object { $_.Trim().Trim('"').TrimEnd('\', '/') -ne $normBinDir })
    if ($cleaned.Count -ne $origParts.Count) {
        [Environment]::SetEnvironmentVariable('Path', ($cleaned -join ';'), 'User')
        Write-Host "    removed $binDir from User PATH"
    }
}

Write-Host 'The shared .agent-vault and its backups are preserved.'

Write-Host ''
$lockRuntimeExeRe = '^(?i)(pythonw?|node|bun|opencode(?:-cli)?|browse|camofox)(\.exe)?$'
$lockPattern = "(?i)($daemonPattern|memory_mcp\.py|$cfgWinRe|$cfgPosixRe)"
if ((Test-Path -LiteralPath $configDir) -and (Ask-YesNo "Delete the OpenCode config folder $configDir ?")) {
    try { Set-Location $env:TEMP } catch {}
    $removed = $false
    $lastErr = $null
    for ($attempt = 0; $attempt -lt 5; $attempt++) {
        try {
            if (Test-Path -LiteralPath $configDir) {
                Remove-Item -LiteralPath $configDir -Recurse -Force -ErrorAction Stop
            }
            if (-not (Test-Path -LiteralPath $configDir)) {
                $removed = $true
                break
            }
        } catch {
            $lastErr = $_
            Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
                Where-Object {
                    -not $ancestorPids.ContainsKey([int]$_.ProcessId) -and
                    $_.Name -match $lockRuntimeExeRe -and
                    $_.CommandLine -and ($_.CommandLine -match $lockPattern)
                } |
                ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
            Start-Sleep -Milliseconds 400
        }
    }
    if ($removed) {
        Write-Host '    deleted'
    } else {
        Write-Host "    FAIL could not delete ${configDir}: $($lastErr.Exception.Message)" -ForegroundColor Red
        exit 1
    }
}
if (Ask-YesNo 'Remove the saved OPENROUTER_API_KEY, NVIDIA_API_KEY, and OMNIROUTE_API_KEY?') {
    foreach ($k in @('OPENROUTER_API_KEY', 'NVIDIA_API_KEY', 'OMNIROUTE_API_KEY')) { [Environment]::SetEnvironmentVariable($k, $null, 'User') }
    $envFile = Join-Path $configDir 'free-models.env'
    if (Test-Path -LiteralPath $envFile) {
        try {
            $fi = Get-Item -LiteralPath $envFile -Force -ErrorAction SilentlyContinue
            if ($fi -and ($fi.Attributes -band ([IO.FileAttributes]::Hidden -bor [IO.FileAttributes]::ReadOnly))) {
                $fi.Attributes = $fi.Attributes -band (-bnot ([IO.FileAttributes]::Hidden -bor [IO.FileAttributes]::ReadOnly))
            }
        } catch {}
        $envLines = @(Get-Content -LiteralPath $envFile -Force -Encoding UTF8)
        for ($i = 0; $i -lt $envLines.Count; $i++) {
            foreach ($k in @('OPENROUTER_API_KEY', 'NVIDIA_API_KEY', 'OMNIROUTE_API_KEY')) {
                if ($envLines[$i] -match "^\s*(?:export\s+)?$k\s*=") { $envLines[$i] = "$k=" }
            }
        }
        [IO.File]::WriteAllText($envFile, ($envLines -join [Environment]::NewLine), (New-Object System.Text.UTF8Encoding $false))
    }
    Write-Host '    removed'
}

if (Get-Command ollama -ErrorAction SilentlyContinue) {
    $hasGemma = (& ollama list 2>$null) -match 'embeddinggemma'
    if ($hasGemma -and (Ask-YesNo 'Remove local embedding model (embeddinggemma, ~620MB) to reclaim disk space?')) {
        & ollama rm embeddinggemma
        Write-Host '    removed embeddinggemma'
    }
}
Write-Host ''
Write-Host 'Done. Git, Node.js, Python, OpenCode, OmniRoute and Ollama are still installed; remove them from'
Write-Host 'Settings > Apps (or "npm uninstall -g @opencode/cli opencode-ai omniroute") if you no longer want them.'
