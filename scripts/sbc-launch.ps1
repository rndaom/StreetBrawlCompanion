# Steam launch auto-updater for Street Brawl Companion (Windows PowerShell 5.1+ / 7+).
# Invoked by scripts\sbc-launch.cmd before launching Deadlock.

param(
  [switch]$Check,
  [switch]$UpdateOnly,
  [string]$GameDir = "",
  [string]$ManifestUrl = ""
)

$ErrorActionPreference = "Stop"

$DefaultUpdateUrl = "https://rndaom.github.io/StreetBrawlCompanion/version.json"
$RepoUrlPrefix = "https://github.com/rndaom/StreetBrawlCompanion/"
$MarkMod = "street-brawl-companion-mod"
$MarkPoc = "street-brawl-companion-poc"

$StateDir = if ($env:SBC_STATE_DIR) { $env:SBC_STATE_DIR } else { Join-Path $env:LOCALAPPDATA "StreetBrawlCompanion" }
$LogFile = Join-Path $StateDir "updater.log"
$StateFile = Join-Path $StateDir "installed.txt"
$UpdateUrl = if ($ManifestUrl) { $ManifestUrl } elseif ($env:SBC_UPDATE_URL) { $env:SBC_UPDATE_URL } else { $DefaultUpdateUrl }
$ManifestTimeout = if ($env:SBC_MANIFEST_TIMEOUT) { [int]$env:SBC_MANIFEST_TIMEOUT } else { 4 }
$DownloadTimeout = if ($env:SBC_DOWNLOAD_TIMEOUT) { [int]$env:SBC_DOWNLOAD_TIMEOUT } else { 15 }

function Write-UpdaterLog([string]$Message) {
  try {
    New-Item -ItemType Directory -Force -Path $StateDir | Out-Null
    if (Test-Path $LogFile) {
      $len = (Get-Item $LogFile).Length
      if ($len -gt 102400) {
        $tail = Get-Content -Path $LogFile -Tail 200 -ErrorAction SilentlyContinue
        Set-Content -Path $LogFile -Value $tail -Encoding UTF8
      }
    }
    $stamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    Add-Content -Path $LogFile -Value "$stamp  $Message" -Encoding UTF8
  } catch {}
}

function Write-Status([string]$Message) {
  if ($Check -or $UpdateOnly) {
    Write-Output $Message
  }
}

function Test-GameDir([string]$Candidate) {
  if ([string]::IsNullOrWhiteSpace($Candidate)) { return $false }
  return Test-Path -LiteralPath (Join-Path $Candidate "game\citadel\pak01_dir.vpk")
}

function Find-DeadlockDir {
  foreach ($cand in @($GameDir, $env:SBC_GAME_DIR)) {
    if (Test-GameDir $cand) { return $cand }
  }
  # Prefer the matching game when the launcher lives in game\citadel\addons.
  $nearby = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot "..\..\.."))
  if (Test-GameDir $nearby) { return $nearby }
  $steamRoots = @(
    "${env:ProgramFiles(x86)}\Steam",
    "$env:ProgramFiles\Steam",
    (Get-ItemProperty -Path "HKCU:\Software\Valve\Steam" -Name SteamPath -ErrorAction SilentlyContinue).SteamPath
  ) | Where-Object { $_ }
  foreach ($sr in $steamRoots) {
    $direct = Join-Path $sr "steamapps\common\Deadlock"
    if (Test-GameDir $direct) { return $direct }
    $vdf = Join-Path $sr "steamapps\libraryfolders.vdf"
    if (Test-Path -LiteralPath $vdf) {
      $lines = Get-Content -LiteralPath $vdf -ErrorAction SilentlyContinue
      foreach ($line in $lines) {
        if ($line -match '"path"\s+"([^"]+)"') {
          $lib = $Matches[1] -replace '\\\\', '\'
          $cand = Join-Path $lib "steamapps\common\Deadlock"
          if (Test-GameDir $cand) { return $cand }
        }
      }
    }
  }
  return $null
}

function Parse-Semver([string]$Version) {
  $clean = ($Version -replace '^\s*[vV]', '') -split '[-+]', 2 | Select-Object -First 1
  $parts = @()
  if ($clean) { $parts = $clean -split '\.' }
  $out = @(0, 0, 0)
  for ($i = 0; $i -lt 3; $i++) {
    $num = 0
    if ($i -lt $parts.Count -and [int]::TryParse($parts[$i], [ref]$num) -and $num -ge 0) {
      $out[$i] = $num
    }
  }
  return ,$out
}

function Test-IsNewer([string]$RemoteVer, [string]$RemoteClient, [string]$LocalVer, [string]$LocalClient) {
  $rv = Parse-Semver $RemoteVer
  $lv = Parse-Semver $LocalVer
  for ($i = 0; $i -lt 3; $i++) {
    if ($rv[$i] -gt $lv[$i]) { return $true }
    if ($rv[$i] -lt $lv[$i]) { return $false }
  }
  $rc = 0; $lc = 0
  if ([int]::TryParse($RemoteClient, [ref]$rc) -and [int]::TryParse($LocalClient, [ref]$lc) -and $rc -gt 0 -and $lc -gt 0) {
    return ($rc -gt $lc)
  }
  return $false
}

function Repair-GameInfo([string]$RootDir, [bool]$DryRun) {
  $gi = Join-Path $RootDir "game\citadel\gameinfo.gi"
  if (-not (Test-Path -LiteralPath $gi)) { return }
  $raw = [System.IO.File]::ReadAllText($gi)
  if ($raw -match '(?m)^[ \t]*Game[ \t]+citadel/addons([ \t\r]*$|[ \t]*//)') { return }
  if ($DryRun) {
    Write-Status "[sbc-launch] gameinfo.gi is missing Game citadel/addons (would repair on launch)."
    return
  }
  $eol = if ($raw.Contains("`r`n")) { "`r`n" } else { "`n" }
  $hasMod = $raw -match '(?m)^[ \t]*Mod[ \t]+'
  $hasWrite = $raw -match '(?m)^[ \t]*Write[ \t]+'
  $lines = @()
  if (-not $hasMod) { $lines += "`t`t`tMod`t`t`t`tcitadel" }
  if (-not $hasWrite) { $lines += "`t`t`tWrite`t`t`t`tcitadel" }
  $lines += "`t`t`tGame`t`t`t`tcitadel/addons"
  $block = ($lines -join $eol) + $eol
  $re = [regex]'(?m)^([ \t]*Game[ \t]+citadel(?:[ \t\r]*$|[ \t]*//))'
  if (-not $re.IsMatch($raw)) { return }
  $updated = $re.Replace($raw, { param($m) $block + $m.Groups[1].Value }, 1)
  $tmpGi = Join-Path (Split-Path $gi -Parent) (".gameinfo." + [System.Guid]::NewGuid().ToString("N") + ".tmp")
  try {
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($tmpGi, $updated, $utf8NoBom)
    Move-Item -Force -LiteralPath $tmpGi -Destination $gi
    Write-UpdaterLog "Repaired gameinfo.gi: added SearchPaths entry for citadel/addons"
    Write-Status "[sbc-launch] Repaired gameinfo.gi (added Game citadel/addons)."
  } finally {
    if (Test-Path -LiteralPath $tmpGi) { Remove-Item -Force -LiteralPath $tmpGi -ErrorAction SilentlyContinue }
  }
}

try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $resolvedGame = Find-DeadlockDir
  if (-not $resolvedGame) {
    Write-UpdaterLog "Deadlock installation not found; skipping update check"
    Write-Status "[sbc-launch] Deadlock installation not found."
    exit 0
  }

  $addonsDir = Join-Path $resolvedGame "game\citadel\addons"
  New-Item -ItemType Directory -Force -Path $addonsDir | Out-Null

  $mineVpk = $null
  $freeVpk = $null
  for ($n = 1; $n -le 99; $n++) {
    $cand = Join-Path $addonsDir ("pak{0:D2}_dir.vpk" -f $n)
    if (-not (Test-Path -LiteralPath $cand)) {
      if (-not $freeVpk) { $freeVpk = $cand }
      continue
    }
    $item = Get-Item -LiteralPath $cand
    if ($item.Length -lt 16777216) {
      $bytes = [System.IO.File]::ReadAllBytes($cand)
      $ascii = [System.Text.Encoding]::ASCII.GetString($bytes)
      if ($ascii.Contains($MarkMod) -or $ascii.Contains($MarkPoc)) {
        $mineVpk = $cand
        break
      }
    }
  }

  $installedVer = "0.0.0"
  $installedClient = "0"
  if ($mineVpk) {
    $ascii = [System.Text.Encoding]::ASCII.GetString([System.IO.File]::ReadAllBytes($mineVpk))
    if ($ascii -match 'addonversion "([^"]+)"') { $installedVer = $Matches[1] }
    if ($ascii -match 'builtforclient "([^"]+)"') { $installedClient = $Matches[1] }
  } elseif (Test-Path $StateFile) {
    foreach ($line in (Get-Content -Path $StateFile -ErrorAction SilentlyContinue)) {
      if ($line -match '^version=(.+)$') { $installedVer = $Matches[1].Trim() }
      if ($line -match '^client=(.+)$') { $installedClient = $Matches[1].Trim() }
    }
  }

  Repair-GameInfo -RootDir $resolvedGame -DryRun ([bool]$Check)

  $sep = if ($UpdateUrl.Contains("?")) { "&" } else { "?" }
  $minute = [int][Math]::Floor(([DateTimeOffset]::UtcNow.ToUnixTimeSeconds()) / 60)
  $fetchUrl = "$UpdateUrl${sep}t=$minute"

  $manifest = Invoke-RestMethod -Uri $fetchUrl -TimeoutSec $ManifestTimeout -Headers @{ "Cache-Control" = "no-cache" }
  if (-not $manifest -or -not $manifest.version -or -not $manifest.downloadUrl) {
    Write-UpdaterLog "Invalid update manifest from $UpdateUrl"
    Write-Status "[sbc-launch] Invalid update manifest."
    exit 0
  }

  $remoteVer = [string]$manifest.version
  $remoteClient = [string]$manifest.clientVersion
  $downloadUrl = [string]$manifest.downloadUrl
  $remoteSha = [string]$manifest.sha256

  $needUpdate = $false
  $reason = ""
  if (-not $mineVpk) {
    $needUpdate = $true
    $reason = "mod VPK missing from addons\"
  } elseif (Test-IsNewer $remoteVer $remoteClient $installedVer $installedClient) {
    $needUpdate = $true
    $reason = "v$installedVer ($installedClient) -> v$remoteVer ($remoteClient)"
  }

  if (-not $needUpdate) {
    Write-Status "[sbc-launch] Up to date: v$installedVer (client $installedClient) at $(Split-Path $mineVpk -Leaf)."
    exit 0
  }

  if ($Check) {
    Write-Status "[sbc-launch] Update available ($reason): $downloadUrl"
    exit 0
  }

  $allowed = $downloadUrl.StartsWith($RepoUrlPrefix) -or ($env:SBC_ALLOW_LOCALHOST -eq "1" -and ($downloadUrl.StartsWith("http://127.0.0.1:") -or $downloadUrl.StartsWith("http://localhost:")))
  if (-not $allowed) {
    Write-UpdaterLog "Rejected untrusted downloadUrl: $downloadUrl"
    Write-Status "[sbc-launch] Rejected untrusted downloadUrl."
    exit 0
  }

  $dstVpk = if ($mineVpk) { $mineVpk } else { $freeVpk }
  if (-not $dstVpk) {
    Write-UpdaterLog "No free pakNN_dir.vpk slot available"
    exit 0
  }

  $tmpVpk = Join-Path $addonsDir (".sbc-update." + [System.Guid]::NewGuid().ToString("N") + ".tmp")
  try {
    # Invoke-WebRequest does not limit the time spent on the body, so a stalled download would hold up the game.
    Add-Type -AssemblyName System.Net.Http
    $http = New-Object System.Net.Http.HttpClient
    try {
      $http.Timeout = [TimeSpan]::FromSeconds($DownloadTimeout)
      [System.IO.File]::WriteAllBytes($tmpVpk, $http.GetByteArrayAsync($downloadUrl).GetAwaiter().GetResult())
    } finally {
      $http.Dispose()
    }
    $minBytes = if ($env:SBC_ALLOW_SMALL_VPK -eq "1") { 64 } else { 65536 }
    $dlBytes = [System.IO.File]::ReadAllBytes($tmpVpk)
    if ($dlBytes.Length -lt $minBytes) {
      Write-UpdaterLog "Downloaded VPK too small ($($dlBytes.Length) bytes)"
      exit 0
    }
    if ($dlBytes[0] -ne 0x34 -or $dlBytes[1] -ne 0x12 -or $dlBytes[2] -ne 0xAA -or $dlBytes[3] -ne 0x55) {
      Write-UpdaterLog "Downloaded file failed VPK v2 magic check"
      exit 0
    }
    $dlAscii = [System.Text.Encoding]::ASCII.GetString($dlBytes)
    if (-not $dlAscii.Contains($MarkMod)) {
      Write-UpdaterLog "Downloaded VPK missing $MarkMod marker"
      exit 0
    }
    if ($remoteSha -notmatch '^[0-9a-fA-F]{64}\z') {
      Write-UpdaterLog "Missing or invalid manifest SHA-256 ($remoteSha)"
      Write-Status "[sbc-launch] Missing or invalid manifest SHA-256; keeping existing mod."
      exit 0
    }
    $gotSha = (Get-FileHash -LiteralPath $tmpVpk -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($gotSha -ne $remoteSha.ToLowerInvariant()) {
      Write-UpdaterLog "SHA-256 mismatch (got $gotSha, expected $remoteSha)"
      Write-Status "[sbc-launch] SHA-256 mismatch; keeping existing mod."
      exit 0
    }
    Move-Item -Force -LiteralPath $tmpVpk -Destination $dstVpk
    New-Item -ItemType Directory -Force -Path $StateDir | Out-Null
    Set-Content -Path $StateFile -Value @("version=$remoteVer", "client=$remoteClient", "path=$dstVpk") -Encoding UTF8
    Write-UpdaterLog "Updated $(Split-Path $dstVpk -Leaf): $reason"
    Write-Status "[sbc-launch] Updated $(Split-Path $dstVpk -Leaf) ($reason)."
  } finally {
    if (Test-Path -LiteralPath $tmpVpk) { Remove-Item -Force -LiteralPath $tmpVpk -ErrorAction SilentlyContinue }
  }
} catch {
  Write-UpdaterLog "Update check failed: $($_.Exception.Message)"
}
exit 0
