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
$launcher = Join-Path ([Environment]::GetFolderPath('Startup')) 'OpenCode-background.vbs'
if (Test-Path $launcher) { Remove-Item $launcher -Force; Write-Host '    removed login launcher' }
foreach ($tn in @('OpenCode Model Lab', 'OpenCode Dream', 'OpenCode Evolve')) {
    & schtasks.exe /Delete /F /TN $tn 2>$null | Out-Null
}
Write-Host '    removed scheduled tasks (Model Lab, Dream, Evolve; if present)'
Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match 'sentinel\.py|omniroute\.mjs' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; Write-Host "    stopped $($_.Name) ($($_.ProcessId))" }

Write-Host 'The shared .agent-vault and its backups are preserved.'
$configDir = $null
if (Get-Command opencode -ErrorAction SilentlyContinue) {
    foreach ($line in (& opencode debug paths 2>$null)) { if ($line -match '^\s*config\s+(.+?)\s*$') { $configDir = $Matches[1] } }
}
if (-not $configDir) { $configDir = Join-Path $env:USERPROFILE '.config\opencode' }

Write-Host ''
if ((Test-Path $configDir) -and (Ask-YesNo "Delete the OpenCode config folder $configDir ?")) {
    $binDir = Join-Path $configDir 'bin'
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if ($userPath) {
        $cleaned = @($userPath -split ';' | Where-Object { $_ -and ($_.TrimEnd('\') -ne $binDir.TrimEnd('\')) })
        [Environment]::SetEnvironmentVariable('Path', ($cleaned -join ';'), 'User')
    }
    Remove-Item $configDir -Recurse -Force
    Write-Host '    deleted'
}
if (Ask-YesNo 'Remove the saved OPENROUTER_API_KEY, NVIDIA_API_KEY, and OMNIROUTE_API_KEY?') {
    foreach ($k in @('OPENROUTER_API_KEY', 'NVIDIA_API_KEY', 'OMNIROUTE_API_KEY')) { [Environment]::SetEnvironmentVariable($k, $null, 'User') }
    $envFile = Join-Path $configDir 'free-models.env'
    if (Test-Path $envFile) {
        $envLines = @(Get-Content $envFile)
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
