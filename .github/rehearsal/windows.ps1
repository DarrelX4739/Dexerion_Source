[CmdletBinding()]
param([Parameter(Mandatory)][string]$Root)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:GITHUB_REF -ne 'refs/heads/mock') { throw 'Use hosted mock rehearsal only.' }
$folder = Join-Path $Root 'Windows fixture install\Dexerion'
$exe = Join-Path $folder 'Dexerion.exe'
$asar = Join-Path $folder 'resources\app.asar'
$profile = Join-Path $env:APPDATA 'Dexerion'
$localProfile = Join-Path $Root 'controller-profile'
$older = Join-Path $Root 'a\Dexerion-Setup-Branded.exe'
$newer = Join-Path $Root 'b\Dexerion-Setup-Branded.exe'
$legacy = Join-Path $Root 'legacy-stock-v1.exe'
$a = Get-Content -Raw (Join-Path $Root 'a\build-provenance.json') | ConvertFrom-Json
$b = Get-Content -Raw (Join-Path $Root 'b\build-provenance.json') | ConvertFrom-Json
$scriptDir = $PSScriptRoot
function Node-Checked([string[]]$ArgsList) {
    & node @ArgsList
    if ($LASTEXITCODE -ne 0) { throw "Node rehearsal check failed: $LASTEXITCODE" }
}
function Wait-Completed($Process, [string]$Name) {
    if (!$Process.WaitForExit(180000) -or $Process.ExitCode -ne 0) { throw "$Name did not complete successfully." }
}
function Browser-Processes {
    @(Get-Process -Name Dexerion -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe -and $_.MainWindowHandle -ne 0 })
}
function Close-Browser {
    foreach ($item in @(Browser-Processes)) {
        [void]$item.CloseMainWindow()
        if (!$item.WaitForExit(30000)) { throw 'The disposable browser did not close.' }
    }
}
function Assert-Installed([string]$Expected) {
    if (!(Test-Path -LiteralPath $asar) -or (Get-FileHash -LiteralPath $asar).Hash -ne $Expected) { throw 'Installed app does not match the recorded ASAR.' }
}
function Install([string]$Setup) {
    $p = Start-Process -PassThru -FilePath $Setup -ArgumentList "/S /currentuser /D=$folder"
    Wait-Completed $p 'Silent current-user Setup'
    Close-Browser
}
$legacyUrl = 'https://github.com/DarrelX4739/Dexerion_Source/releases/download/v1.0.0/Main_Exe_Dexerion.exe'
Write-Host "Downloading the public legacy installer into the disposable VM."
Invoke-WebRequest -UseBasicParsing -Uri $legacyUrl -OutFile $legacy -TimeoutSec 120
if ((Get-FileHash -LiteralPath $legacy).Hash -ne 'e49c14960001060befe5cf427d7c603d35667a1e1700cb11c02e2f0ba8e49534') { throw 'Public legacy installer checksum mismatch.' }
Write-Host "Installing the checksum-matched public v1.0.0."
Install $legacy
if (!(Test-Path -LiteralPath $asar)) { throw 'Public legacy installer did not establish the disposable install.' }
Node-Checked @((Join-Path $scriptDir 'profile-fixture.cjs'), 'seed', $profile)
Write-Host "Installing enrolled rehearsal build A."
Install $older
Assert-Installed $a.appAsarSha256
Node-Checked @((Join-Path $scriptDir 'profile-fixture.cjs'), 'verify', $profile)
Write-Host 'Manual enrollment: preserved the profile when moving from the authenticated public legacy installer to build A.'

# Sign the final wrapper before hashing it for the staged update. This is
# deliberately a fresh, single-run test identity, not publisher trust.
Write-Host "Creating the disposable Windows signing identity."
$cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=Dexerion Rehearsal TEST ONLY' -CertStoreLocation Cert:\CurrentUser\My -NotAfter (Get-Date).AddDays(1)
$stores = @('Root', 'TrustedPublisher')
try {
    foreach ($name in $stores) {
        $store = [System.Security.Cryptography.X509Certificates.X509Store]::new($name, 'CurrentUser')
        $store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadWrite)
        try { $store.Add($cert) } finally { $store.Close() }
    }
    Write-Host "Signing the final staged Windows Setup."
    $null = Set-AuthenticodeSignature -LiteralPath $newer -Certificate $cert -HashAlgorithm SHA256
    $auth = Get-AuthenticodeSignature -LiteralPath $newer
    if ($auth.Status -ne 'Valid' -or $auth.SignerCertificate.Thumbprint -ne $cert.Thumbprint) { throw "Test Authenticode verification failed: $($auth.Status)" }
    $newHash = (Get-FileHash -LiteralPath $newer).Hash.ToLowerInvariant()
    if ($newHash -eq $b.artifactSha256) { throw 'The expected post-signing bytes did not change.' }
    Write-Host "Post-signing wrapper SHA-256: $newHash (disposable self-signed identity, not production)."
    Node-Checked @((Join-Path $scriptDir 'exercise-update.cjs'), 'exercise', (Join-Path $Root 'keys'), $newer,
        (Join-Path $Root 'a\update-build-info.json'), (Join-Path $Root 'b\update-build-info.json'), $exe, $localProfile)
    $done = $false
    for ($n=0; $n -lt 240; $n++) {
        if ((Test-Path -LiteralPath $asar) -and (Get-FileHash -LiteralPath $asar).Hash -eq $b.appAsarSha256 -and @(Browser-Processes).Count) {
            $done = $true
            break
        }
        Start-Sleep -Seconds 1
    }
    if (!$done) { throw 'Build B did not relaunch with the verified installed ASAR.' }
    Node-Checked @((Join-Path $scriptDir 'profile-fixture.cjs'), 'verify', $profile)
    Close-Browser
    Write-Host 'Staged A-to-B update installed and relaunched the exact build B with the profile intact.'
    Install $older
    Assert-Installed $a.appAsarSha256
    Node-Checked @((Join-Path $scriptDir 'profile-fixture.cjs'), 'verify', $profile)
    Write-Host 'Manual recovery back to known build A preserved the profile.'
    $uninstall = Join-Path $folder 'Uninstall Dexerion.exe'
    if (!(Test-Path -LiteralPath $uninstall)) { throw 'Expected the install-owned uninstaller.' }
    Wait-Completed (Start-Process -PassThru -FilePath $uninstall -ArgumentList '/S /currentuser') 'Disposable uninstall'
    if (Test-Path -LiteralPath $exe) { throw 'The executable remained after uninstall.' }
    Node-Checked @((Join-Path $scriptDir 'profile-fixture.cjs'), 'verify', $profile)
    Write-Host 'Uninstall removed the installed app but not the profile.'
} finally {
    foreach ($name in $stores) {
        $store = [System.Security.Cryptography.X509Certificates.X509Store]::new($name, 'CurrentUser')
        $store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadWrite)
        try { $store.Remove($cert) } finally { $store.Close() }
    }
    Remove-Item -LiteralPath "Cert:\CurrentUser\My\$($cert.Thumbprint)" -DeleteKey -ErrorAction SilentlyContinue
}
