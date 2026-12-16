param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Programs\TetrUI'),
  [switch]$NoLaunch,
  [switch]$Uninstall,
  [switch]$RemoveData,
  [string]$Repo = '__REPO__'
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$localAppData = $env:LOCALAPPDATA
if (-not $localAppData) { $localAppData = Join-Path $env:USERPROFILE 'AppData\Local' }
$appRoot = Join-Path $localAppData 'TetrUI'
$dataDir = Join-Path $appRoot 'data'
$exeName = 'TetrUI.exe'
$targetExe = Join-Path $InstallDir $exeName

$programsDir = [Environment]::GetFolderPath('Programs')
$shortcutPath = if ($programsDir) { Join-Path $programsDir 'TetrUI.lnk' } else { $null }

function Remove-Shortcut {
  if ($shortcutPath -and (Test-Path -LiteralPath $shortcutPath)) {
    Remove-Item -LiteralPath $shortcutPath -Force -ErrorAction SilentlyContinue
  }
}

function Get-Sha256Hex([string]$FilePath) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $stream = [System.IO.File]::OpenRead($FilePath)
  try {
    $bytes = $sha.ComputeHash($stream)
    return ([System.BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
  } finally {
    $stream.Dispose()
    $sha.Dispose()
  }
}

if ($Uninstall) {
  Remove-Shortcut
  if (Test-Path -LiteralPath $targetExe) {
    try {
      Remove-Item -LiteralPath $targetExe -Force
    } catch {
      throw "Could not remove $targetExe. Close TetrUI and run the uninstall command again."
    }
  }
  if ((Test-Path -LiteralPath $InstallDir) -and -not (Get-ChildItem -LiteralPath $InstallDir -Force | Select-Object -First 1)) {
    Remove-Item -LiteralPath $InstallDir -Force -ErrorAction SilentlyContinue
  }
  if ($RemoveData) {
    if (Test-Path -LiteralPath $appRoot) {
      Remove-Item -LiteralPath $appRoot -Recurse -Force
    }
    Write-Host 'TetrUI removed (including settings, scores and runtime cache).'
  } else {
    Write-Host 'TetrUI removed. Settings, scores and runtime cache were kept:'
    Write-Host "  $appRoot"
  }
  return
}

if (-not [Environment]::Is64BitOperatingSystem) {
  throw 'TetrUI requires 64-bit Windows 10/11.'
}
if (-not $Repo -or $Repo -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$') {
  throw 'Installer repository is not configured. Download install.ps1 from the official TetrUI release.'
}

try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
} catch {
  # Older .NET may already have a suitable default.
}

$baseUrl = "https://github.com/$Repo/releases/latest/download"
$exeUrl = "$baseUrl/$exeName"
$shaUrl = "$baseUrl/$exeName.sha256"

$tempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("TetrUI-install-" + [Guid]::NewGuid().ToString('N'))
$tmpExe = Join-Path $tempRoot $exeName
$tmpSha = Join-Path $tempRoot "$exeName.sha256"

Write-Host "Downloading TetrUI from https://github.com/$Repo ..."
New-Item -ItemType Directory -Path $tempRoot -Force | Out-Null

try {
  Invoke-WebRequest -Uri $exeUrl -OutFile $tmpExe -UseBasicParsing
  Invoke-WebRequest -Uri $shaUrl -OutFile $tmpSha -UseBasicParsing

  $shaText = Get-Content -LiteralPath $tmpSha -Raw
  if ($shaText -match '([0-9a-fA-F]{64})') {
    $expected = $Matches[1].ToLowerInvariant()
  } else {
    throw 'Checksum file is invalid.'
  }
  $actual = Get-Sha256Hex $tmpExe
  if ($actual -ne $expected) {
    throw "SHA-256 mismatch. Expected $expected, got $actual. Download aborted."
  }
  Write-Host "SHA-256 verified: $actual"

  New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
  New-Item -ItemType Directory -Path $dataDir -Force | Out-Null

  try {
    Move-Item -LiteralPath $tmpExe -Destination $targetExe -Force
  } catch {
    throw "Could not replace $targetExe. If TetrUI is running, close it and try again."
  }
} finally {
  if (Test-Path -LiteralPath $tempRoot) {
    Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}

if ($shortcutPath) {
  try {
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($shortcutPath)
    $shortcut.TargetPath = $targetExe
    $shortcut.WorkingDirectory = $InstallDir
    $shortcut.IconLocation = "$targetExe,0"
    $shortcut.Description = 'TetrUI - terminal Tetris with LAN multiplayer'
    $shortcut.Save()
  } catch {
    Write-Host 'Warning: could not create Start Menu shortcut.'
  }
}

Write-Host ''
Write-Host "TetrUI installed: $targetExe"
Write-Host "Settings and scores: $dataDir"
if ($shortcutPath) { Write-Host "Start Menu shortcut: $shortcutPath" }
Write-Host 'If Windows Firewall asks on first launch, allow access on Private networks for LAN multiplayer.'
Write-Host ''

if (-not $NoLaunch) {
  Start-Process -FilePath $targetExe | Out-Null
  Write-Host 'TetrUI started.'
}
