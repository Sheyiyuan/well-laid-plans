[CmdletBinding()]
param(
    [string]$Version = $(if ($env:WLP_VERSION) { $env:WLP_VERSION } else { "latest" }),
    [string]$InstallDir = $(if ($env:WLP_INSTALL_DIR) { $env:WLP_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA "Programs\wlp" }),
    [string]$Repo = $(if ($env:WLP_REPO) { $env:WLP_REPO } else { "Sheyiyuan/well-laid-plans" }),
    [string]$GitHubUrl = $(if ($env:WLP_GITHUB_URL) { $env:WLP_GITHUB_URL } else { "https://github.com" }),
    [switch]$SkipCwebp = ($env:WLP_SKIP_CWEBP -eq "1")
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

# Ensure TLS 1.2+ on Windows PowerShell 5.1
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {
    # Ignore on platforms where SecurityProtocol is managed automatically
}

function Get-TargetArch {
    try {
        $osArch = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString().ToUpperInvariant()
        switch ($osArch) {
            "X64" { return "amd64" }
            "ARM64" { return "arm64" }
        }
    } catch {
        # Fall back to environment variables
    }

    $rawArch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    switch ($rawArch.ToUpperInvariant()) {
        "AMD64" { return "amd64" }
        "ARM64" { return "arm64" }
        default {
            throw "Unsupported Windows architecture: $rawArch (supported: amd64, arm64)"
        }
    }
}

function Invoke-DownloadFile {
    param(
        [Parameter(Mandatory = $true)][string]$Uri,
        [Parameter(Mandatory = $true)][string]$OutFile,
        [int]$TimeoutSec = 0
    )
    $params = @{
        Uri     = $Uri
        OutFile = $OutFile
        Headers = @{ "User-Agent" = "wlp-installer" }
    }
    if ($PSVersionTable.PSVersion.Major -lt 6) {
        $params["UseBasicParsing"] = $true
    }
    if ($TimeoutSec -gt 0) {
        $params["TimeoutSec"] = $TimeoutSec
    }
    Invoke-WebRequest @params
}

function Resolve-LatestTag {
    param(
        [Parameter(Mandatory = $true)][string]$RepoName,
        [Parameter(Mandatory = $true)][string]$BaseGitHubUrl
    )

    if ($BaseGitHubUrl -eq "https://github.com") {
        $apiUrl = "https://api.github.com/repos/$RepoName/releases/latest"
        try {
            $release = Invoke-RestMethod -Uri $apiUrl -Headers @{ "User-Agent" = "wlp-installer" }
            if ($release -and $release.tag_name) {
                return [string]$release.tag_name
            }
        } catch {
            # Fall back to releases/latest redirect below
        }
    }

    $latestUrl = "$BaseGitHubUrl/$RepoName/releases/latest"
    $request = [System.Net.HttpWebRequest]::Create($latestUrl)
    $request.AllowAutoRedirect = $false
    $request.UserAgent = "wlp-installer"
    try {
        $response = $request.GetResponse()
    } catch [System.Net.WebException] {
        $response = $_.Exception.Response
        if (-not $response) {
            throw "Failed to resolve latest release from $latestUrl"
        }
    }
    try {
        $location = $response.Headers["Location"]
    } finally {
        $response.Close()
    }

    if (-not $location) {
        throw "No published release found for $RepoName. Set -Version / WLP_VERSION explicitly."
    }
    $tag = ($location.TrimEnd("/") -split "/")[-1]
    if (-not $tag -or $tag -eq "latest" -or $tag -eq "releases") {
        throw "No published release found for $RepoName. Set -Version / WLP_VERSION explicitly."
    }
    return $tag
}

function Add-ToUserPathIfMissing {
    param([Parameter(Mandatory = $true)][string]$Dir)

    $normalizedTarget = $Dir.TrimEnd("\")
    $currentUserPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $entries = @()
    if ($currentUserPath) {
        $entries = $currentUserPath -split ";" | Where-Object { $_ -and $_.Trim() -ne "" }
    }

    $alreadyInUserPath = $false
    foreach ($entry in $entries) {
        if ($entry.Trim().TrimEnd("\").Equals($normalizedTarget, [System.StringComparison]::OrdinalIgnoreCase)) {
            $alreadyInUserPath = $true
            break
        }
    }

    if (-not $alreadyInUserPath) {
        $newUserPath = if ($entries.Count -gt 0) {
            ($entries + $Dir) -join ";"
        } else {
            $Dir
        }
        [Environment]::SetEnvironmentVariable("Path", $newUserPath, "User")
        Write-Host "Added $Dir to User PATH. Open a new terminal if wlp is not immediately recognized."
    }

    $sessionEntries = ($env:Path -split ";") | Where-Object { $_ -and $_.Trim() -ne "" }
    $alreadyInSession = $false
    foreach ($entry in $sessionEntries) {
        if ($entry.Trim().TrimEnd("\").Equals($normalizedTarget, [System.StringComparison]::OrdinalIgnoreCase)) {
            $alreadyInSession = $true
            break
        }
    }
    if (-not $alreadyInSession) {
        $env:Path = "$Dir;$env:Path"
    }
}

function Install-Cwebp {
    $destination = Join-Path $InstallDir "cwebp.exe"
    if ((Test-Path -LiteralPath $destination -PathType Leaf) -or (Get-Command cwebp -CommandType Application -ErrorAction SilentlyContinue)) {
        return
    }

    # The Windows x64 build also runs under emulation on ARM64.
    $archive = "libwebp-1.6.0-windows-x64.zip"
    $archivePath = Join-Path $tempDir $archive
    $expectedHash = "48886f506b21f62e4661f0f4cbfca19800897c385128e8902542d29a950c93f1"
    Write-Host "Downloading optional cwebp from $archive ..."
    Invoke-DownloadFile -Uri "https://storage.googleapis.com/downloads.webmproject.org/releases/webp/$archive" -OutFile $archivePath -TimeoutSec 60
    $actualHash = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualHash -ne $expectedHash) {
        throw "SHA-256 mismatch for $archive"
    }

    $webpDir = Join-Path $tempDir "libwebp"
    Expand-Archive -LiteralPath $archivePath -DestinationPath $webpDir
    $binary = Get-ChildItem -LiteralPath $webpDir -Recurse -File -Filter "cwebp.exe" |
        Where-Object { $_.Directory.Name -eq "bin" } | Select-Object -First 1
    if (-not $binary) {
        throw "Archive does not contain bin\cwebp.exe"
    }
    Copy-Item -LiteralPath $binary.FullName -Destination $destination
    Write-Host "Installed verified cwebp to $destination"
}

$arch = Get-TargetArch
if ($Version -eq "latest") {
    $tag = Resolve-LatestTag -RepoName $Repo -BaseGitHubUrl $GitHubUrl
} else {
    $tag = if ($Version.StartsWith("v")) { $Version } else { "v$Version" }
}
$ver = $tag -replace "^v", ""

$archive = "wlp_${ver}_windows_${arch}.zip"
$downloadBase = "$GitHubUrl/$Repo/releases/download/$tag"

$tempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("wlp-install-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tempDir -Force | Out-Null

try {
    $archivePath = Join-Path $tempDir $archive
    $sumsPath = Join-Path $tempDir "SHA256SUMS.txt"
    $extractDir = Join-Path $tempDir "extract"

    Write-Host "Downloading wlp $tag (windows/$arch) ..."
    Invoke-DownloadFile -Uri "$downloadBase/$archive" -OutFile $archivePath
    Invoke-DownloadFile -Uri "$downloadBase/SHA256SUMS.txt" -OutFile $sumsPath

    $expectedHash = $null
    foreach ($line in Get-Content -Path $sumsPath) {
        $trimmed = $line.Trim()
        if (-not $trimmed) { continue }
        if ($trimmed -match "^([0-9a-fA-F]{64})\s+\*?(.+)$") {
            if ($Matches[2].Trim() -eq $archive) {
                $expectedHash = $Matches[1].ToLowerInvariant()
                break
            }
        }
    }
    if (-not $expectedHash) {
        throw "Checksum entry for $archive not found in SHA256SUMS.txt"
    }

    $actualHash = (Get-FileHash -Path $archivePath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualHash -ne $expectedHash) {
        throw "SHA-256 mismatch for ${archive}: expected $expectedHash, got $actualHash"
    }
    Write-Host "SHA-256 verified: $actualHash"

    Expand-Archive -Path $archivePath -DestinationPath $extractDir -Force
    $extractedExe = Join-Path $extractDir "wlp.exe"
    if (-not (Test-Path -Path $extractedExe -PathType Leaf)) {
        throw "Extracted archive does not contain wlp.exe"
    }

    New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
    $exePath = Join-Path $InstallDir "wlp.exe"
    Copy-Item -Path $extractedExe -Destination $exePath -Force

    Add-ToUserPathIfMissing -Dir $InstallDir

    Write-Host "Installed wlp to $exePath"
    & $exePath version

    if (-not $SkipCwebp) {
        try {
            Install-Cwebp
        } catch {
            Write-Warning "Could not install cwebp. wlp will use built-in image compression. $($_.Exception.Message)"
        }
    }
} finally {
    if (Test-Path -Path $tempDir) {
        Remove-Item -Path $tempDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
