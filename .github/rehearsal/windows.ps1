[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Root,
    [ValidateSet('untrusted-authenticode','manifest-only')][string]$WrapperMode = 'untrusted-authenticode'
)
$ErrorActionPreference = 'Stop'
& node (Join-Path $PSScriptRoot 'hosted-ref.cjs')
if ($LASTEXITCODE -ne 0) { throw 'Not a hosted update rehearsal.' }
$folder = Join-Path $Root 'Windows fixture install\Dexerion'
$exe = Join-Path $folder 'Dexerion.exe'
$asar = Join-Path $folder 'resources\app.asar'
$profile = Join-Path $env:APPDATA 'Dexerion'
$localProfile = Join-Path $Root 'controller-profile'
$older = Join-Path $Root 'a\Dexerion-Setup-Branded.exe'
$newer = Join-Path $Root 'b\Dexerion-Setup-Branded.exe'
$newest = Join-Path $Root 'c\Dexerion-Setup-Branded.exe'
$legacy = Join-Path $Root 'legacy-stock-v1.exe'
$a = Get-Content -Raw (Join-Path $Root 'a\build-provenance.json') | ConvertFrom-Json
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
    $apps = @(Browser-Processes)
    # The native HWND can exist before the in-app session restore has settled.
    # Allow it to finish before a close; verify the persisted profile again.
    if ($apps.Count) { Start-Sleep -Seconds 3 }
    foreach ($item in $apps) {
        if ($item.HasExited) { continue }
        [void]$item.CloseMainWindow()
        if (!$item.WaitForExit(30000)) { throw 'The disposable browser did not close.' }
    }
}
function Assert-Installed([string]$Expected) {
    if (!(Test-Path -LiteralPath $asar) -or (Get-FileHash -LiteralPath $asar).Hash -ne $Expected) { throw 'Installed app does not match the recorded ASAR.' }
}
function Notice-Disk-Version {
    $file = Join-Path $profile 'settings.json'
    if (!(Test-Path -LiteralPath $file)) { return '' }
    $data = Get-Content -Raw -LiteralPath $file | ConvertFrom-Json
    return [string]$data.whatsNewSeenVersion
}
function Wait-Browser {
    $suffix = [string][char]0x2014 + ' Dexerion'
    for ($n=0; $n -lt 30; $n++) {
        $apps = @(Browser-Processes)
        if ($apps.Count -eq 1 -and $apps[0].MainWindowTitle.EndsWith($suffix)) { return $apps[0] }
        Start-Sleep -Seconds 1
    }
    throw 'No unique installed native browser window for the release notice check.'
}
function Verify-NoStartupNotice {
    $browser = Wait-Browser
    & powershell.exe -NoProfile -NonInteractive -File (Join-Path $scriptDir 'release-notice-windows.ps1') -BrowserId $browser.Id
    if ($LASTEXITCODE -ne 0) { throw 'Unexpected startup release dialog.' }
    if (Notice-Disk-Version) { throw 'Startup wrote a release acknowledgement.' }
}
function Install([string]$Setup, [switch]$InspectStartup) {
    $p = Start-Process -PassThru -FilePath $Setup -ArgumentList "/S /currentuser /D=$folder"
    Wait-Completed $p 'Silent current-user Setup'
    if ($InspectStartup) {
        # Silent Setup can finish without foregrounding the browser. A second
        # invocation simply focuses the same isolated instance if already up.
        Start-Process -FilePath $exe
        Verify-NoStartupNotice
    }
    Close-Browser
}
$legacyUrl = 'https://github.com/DarrelX4739/Dexerion_Source/releases/download/v1.0.0/Main_Exe_Dexerion.exe'
Write-Host "Downloading the public legacy installer into the disposable VM."
& curl.exe --fail --silent --show-error --location --max-time 120 --proto '=https' --proto-redir '=https' --output $legacy $legacyUrl
if ($LASTEXITCODE -ne 0) { throw 'Could not fetch the pinned public installer.' }
if ((Get-FileHash -LiteralPath $legacy).Hash -ne 'e49c14960001060befe5cf427d7c603d35667a1e1700cb11c02e2f0ba8e49534') { throw 'Public legacy installer checksum mismatch.' }
Write-Host "Installing the checksum-matched public v1.0.0."
Install $legacy
if (!(Test-Path -LiteralPath $asar)) { throw 'Public legacy installer did not establish the disposable install.' }
Node-Checked @((Join-Path $scriptDir 'profile-fixture.cjs'), 'seed', $profile)
Write-Host "Installing enrolled rehearsal build A."
Install $older -InspectStartup
Assert-Installed $a.appAsarSha256
Node-Checked @((Join-Path $scriptDir 'profile-fixture.cjs'), 'verify', $profile)
Write-Host 'Manual enrollment: preserved the profile when moving from the checksum-matched public legacy installer to build A.'

$pairs = @(@{From='a'; To='b'; Setup=$newer}, @{From='b'; To='c'; Setup=$newest})
$cert = $null
try {
    if ($WrapperMode -eq 'manifest-only') {
        foreach ($pair in $pairs) {
            $setup = $pair.Setup
            $auth = Get-AuthenticodeSignature -LiteralPath $setup
            if ($auth.Status -ne 'NotSigned' -or $null -ne $auth.SignerCertificate) {
                throw "Manifest-only Setup $($pair.To) must have no Authenticode signer."
            }
            $receipt = Get-Content -Raw (Join-Path $Root "$($pair.To)/build-provenance.json") | ConvertFrom-Json
            $hash = (Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash
            if ($hash -ne $receipt.artifactSha256 -or
                $receipt.windowsSignatures.setup.status -ne 'NotSigned' -or
                $hash -ne $receipt.windowsSignatures.setup.fileSha256) {
                throw "Unsigned Setup $($pair.To) differs from the exact build receipt."
            }
            Write-Host "Unsigned wrapper SHA-256 (to be sealed into Ed25519 manifest): $hash"
        }
    } else {
        # Do not import a trusted root. This exercises a signed wrapper without public publisher trust.
        Write-Host 'Creating the disposable Windows signing identity.'
        $cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=Dexerion Rehearsal TEST ONLY' -CertStoreLocation Cert:\CurrentUser\My -NotAfter (Get-Date).AddDays(1)
        foreach ($pair in $pairs) {
            $setup = $pair.Setup
            $original = (Get-FileHash -LiteralPath $setup).Hash
            Write-Host "Signing final staged Windows Setup $($pair.To)."
            $null = Set-AuthenticodeSignature -LiteralPath $setup -Certificate $cert -HashAlgorithm SHA256
            $auth = Get-AuthenticodeSignature -LiteralPath $setup
            # WinVerifyTrust's untrusted-root result is mapped to UnknownError
            # on this Windows image. Accept only that identified failure for
            # our pinned *test* signer, not generic unknown or digest errors.
            $untrustedRoot = ($auth.Status -eq 'UnknownError' -and
                $auth.StatusMessage.TrimEnd('.') -eq 'A certificate chain processed, but terminated in a root certificate which is not trusted by the trust provider')
            if (($auth.Status -notin @('Valid','NotTrusted') -and !$untrustedRoot) -or
                $auth.SignatureType -ne 'Authenticode' -or
                $auth.SignerCertificate.Thumbprint -ne $cert.Thumbprint) {
                throw "Test Authenticode integrity or expected signer failed: $($auth.Status) $($auth.StatusMessage)"
            }
            $newHash = (Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash.ToLowerInvariant()
            if ($newHash -eq $original) { throw 'The expected post-signing bytes did not change.' }
            Write-Host "Post-signing wrapper SHA-256: $newHash (disposable test identity, not production)."
        }
    }
    Node-Checked @((Join-Path $scriptDir 'exercise-update.cjs'), 'seal', (Join-Path $Root 'keys'),
        $newer, (Join-Path $Root 'b/update-build-info.json'), (Join-Path $Root 'b/sealed.json'),
        $newest, (Join-Path $Root 'c/update-build-info.json'), (Join-Path $Root 'c/sealed.json'))
    foreach ($pair in $pairs) {
        $from = $pair.From
        $to = $pair.To
        $expected = Get-Content -Raw (Join-Path $Root "$to/build-provenance.json") | ConvertFrom-Json
        Node-Checked @((Join-Path $scriptDir 'exercise-update.cjs'), 'exercise',
            (Join-Path $Root "$to/sealed.json"), $pair.Setup,
            (Join-Path $Root "$from/update-build-info.json"), (Join-Path $Root "$to/update-build-info.json"), $exe, $localProfile)
        $done = $false
        for ($n=0; $n -lt 100; $n++) {
            if ((Test-Path -LiteralPath $asar) -and @(Browser-Processes).Count) {
                Assert-Installed $expected.appAsarSha256
                $done = $true
                break
            }
            Start-Sleep -Seconds 1
        }
        if (!$done) { throw "Build $to did not relaunch with the verified installed ASAR." }
        Verify-NoStartupNotice
        Start-Sleep -Seconds 2
        Node-Checked @((Join-Path $scriptDir 'profile-fixture.cjs'), 'verify', $profile)
        Close-Browser
        Node-Checked @((Join-Path $scriptDir 'profile-fixture.cjs'), 'verify', $profile)
        Write-Host "Staged Windows update $from to $to relaunched the exact replacement and preserved the profile."
    }
    Start-Process -FilePath $exe
    Verify-NoStartupNotice
    Close-Browser
    Install $older -InspectStartup
    Assert-Installed $a.appAsarSha256
    Node-Checked @((Join-Path $scriptDir 'profile-fixture.cjs'), 'verify', $profile)
    Write-Host 'Manual recovery back to known build A preserved the profile.'
    if ($WrapperMode -eq 'manifest-only' -and $env:GITHUB_REF -cin @('refs/heads/S1', 'refs/heads/beta', 'refs/heads/alpha')) {
        # Verify the installed A browser with a separate temporary profile.
        # The source test disables public update checks in that profile.
        $env:DEX_E2E_PACKAGED_EXECUTABLE = $exe
        $env:E2E_LAUNCH_TIMEOUT_MS = '55000'
        Push-Location -LiteralPath (Join-Path $env:GITHUB_WORKSPACE 'a/code/build')
        try {
            & npm run test:e2e -- e2e/onboarding.spec.js --grep 'disabling the recurring welcome page' --workers=1 --reporter=list
            if ($LASTEXITCODE -ne 0) { throw 'Installed S1 startup preference check failed.' }
            & npm run test:e2e -- e2e/browser-dialogs.spec.js --grep 'About keeps release notes' --workers=1 --reporter=list
            if ($LASTEXITCODE -ne 0) { throw 'Installed About and browser confirmation check failed.' }
            if ($env:GITHUB_REF -ceq 'refs/heads/alpha') {
                if ($a.sourceCommit -cne $env:GITHUB_SHA) { throw 'Registration fixture source SHA mismatch.' }
                $setupSha = (Get-FileHash -LiteralPath $older -Algorithm SHA256).Hash
                if ($setupSha -ne $a.artifactSha256) { throw 'Registration fixture Setup SHA-256 mismatch.' }
                Assert-Installed $a.appAsarSha256
                Write-Host "Installed Alpha registration: source $($a.sourceCommit), Setup SHA-256 $setupSha, app.asar SHA-256 $($a.appAsarSha256)."
                & npm run test:e2e -- e2e/windows-registration.spec.js --workers=1 --reporter=list
                if ($LASTEXITCODE -ne 0) { throw 'Installed Windows UserChoice and first/later link check failed.' }
                Assert-Installed $a.appAsarSha256
            }
        } finally {
            Pop-Location
            Remove-Item Env:\DEX_E2E_PACKAGED_EXECUTABLE,Env:\E2E_LAUNCH_TIMEOUT_MS -ErrorAction SilentlyContinue
        }
        Node-Checked @((Join-Path $scriptDir 'profile-fixture.cjs'), 'verify', $profile)
        Write-Host 'Installed Windows browser opens no automatic setup, keeps Welcome optional and preserves the existing profile.'
    }
    # Extra installed evidence on the exact review push only. The hosted-ref
    # guard above already restricts this ref to the owning repo and push event.
    $reviewCheckError = $null
    if ($WrapperMode -ceq 'manifest-only' -and $env:GITHUB_REF -ceq 'refs/heads/review/dec07-native-qa') {
        $reviewStage = 'candidate identity'
        try {
            if ($env:RUNNER_OS -cne 'Windows' -or $env:RUNNER_ENVIRONMENT -cne 'github-hosted') {
                throw 'Installed review checks require the disposable hosted Windows runner.'
            }
            $source = Join-Path $env:GITHUB_WORKSPACE 'a'
            $head = & git -C $source rev-parse HEAD
            if ($LASTEXITCODE -ne 0 -or $head -cne $env:GITHUB_SHA -or
                $a.sourceCommit -cne $head -or $a.toolingCommit -cne $head) {
                throw 'Installed review fixture source or tooling mismatch.'
            }
            $setupSha = (Get-FileHash -LiteralPath $older -Algorithm SHA256).Hash
            if ($setupSha -ne $a.artifactSha256) { throw 'Installed review fixture Setup checksum mismatch.' }
            $verifyPass = @'
const fs = require('node:fs');
const [report, file, title] = process.argv.slice(2);
const r = JSON.parse(fs.readFileSync(report, 'utf8'));
const [suite] = r.suites, [spec] = suite?.specs || [], [test] = spec?.tests || [];
if (r.stats.expected !== 1 || r.stats.skipped !== 0 || r.stats.unexpected !== 0 || r.stats.flaky !== 0 ||
    r.suites.length !== 1 || suite?.file !== file || suite.specs.length !== 1 || spec?.title !== title ||
    spec.tests.length !== 1 || test?.status !== 'expected' || test.results.length !== 1 ||
    test.results[0].status !== 'passed' || test.results[0].retry !== 0) process.exitCode = 1;
'@
            $checks = @(
                @{ File='onboarding.spec.js'; Title='disabling the recurring welcome page from Settings survives a packaged restart' }
                @{ File='windows-registration.spec.js'; Title='installed registration leaves UserChoice intact and still handles first and later links' }
                @{ File='extension-compat.spec.js'; Title='Extensions can install a mixed-case, wrapped local CRX into the real MV3 runtime' }
            )
            $env:DEX_E2E_PACKAGED_EXECUTABLE = $exe
            $env:E2E_LAUNCH_TIMEOUT_MS = '55000'
            Push-Location -LiteralPath (Join-Path $source 'code/build')
            try {
                foreach ($check in $checks) {
                    $reviewStage = $check.File
                    Assert-Installed $a.appAsarSha256
                    if ((Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash -ne $a.appExeSha256) {
                        throw 'Installed review executable checksum mismatch.'
                    }
                    $report = Join-Path $Root ("installed-review-" + $check.File + ".json")
                    if (Test-Path -LiteralPath $report) { throw 'Refusing a pre-existing installed review test report.' }
                    try {
                        $env:PLAYWRIGHT_JSON_OUTPUT_FILE = $report
                        & npm run test:e2e -- ("e2e/" + $check.File) --grep ($check.Title + '$') --workers=1 --reporter=json
                        if ($LASTEXITCODE -ne 0) { throw "Installed review check failed: $($check.File)." }
                        $verifyPass | & node - $report $check.File $check.Title
                        if ($LASTEXITCODE -ne 0) { throw "Expected one unskipped first-attempt pass: $($check.File)." }
                        Write-Host "Installed review passed: $($check.File)."
                    } finally {
                        Remove-Item -LiteralPath $report -ErrorAction SilentlyContinue
                        Remove-Item Env:\PLAYWRIGHT_JSON_OUTPUT_FILE -ErrorAction SilentlyContinue
                    }
                    Assert-Installed $a.appAsarSha256
                }
            } finally {
                Pop-Location
                Remove-Item Env:\DEX_E2E_PACKAGED_EXECUTABLE,Env:\E2E_LAUNCH_TIMEOUT_MS -ErrorAction SilentlyContinue
                Close-Browser
            }
            $reviewStage = 'final candidate identity'
            if ((Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash -ne $a.appExeSha256) {
                throw 'The installed review checks changed the candidate executable.'
            }
            Write-Host "Installed review identity: source $head, Setup SHA-256 $setupSha, app.exe SHA-256 $($a.appExeSha256), app.asar SHA-256 $($a.appAsarSha256)."
        } catch {
            # Surface the gate failure only after the existing owned uninstall.
            $reviewCheckError = $_
            Write-Warning "Installed review gate failed at $reviewStage. Continuing the owned uninstall."
        }
    }
    $uninstall = Join-Path $folder 'Uninstall Dexerion.exe'
    if (!(Test-Path -LiteralPath $uninstall)) { throw 'Expected the install-owned uninstaller.' }
    Wait-Completed (Start-Process -PassThru -FilePath $uninstall -ArgumentList '/S /currentuser') 'Disposable uninstall'
    # NSIS copies its uninstaller to a temporary executable before continuing,
    # so the original process can exit before the registered installation is gone.
    for ($n=0; $n -lt 60 -and (Test-Path -LiteralPath $exe); $n++) { Start-Sleep -Seconds 1 }
    if (Test-Path -LiteralPath $exe) { throw 'The executable remained after waiting for the native uninstall.' }
    Node-Checked @((Join-Path $scriptDir 'profile-fixture.cjs'), 'verify', $profile)
    Write-Host 'Uninstall removed the installed app but not the profile.'
    if ($null -ne $reviewCheckError) { throw $reviewCheckError }
} finally {
    if ($null -ne $cert) { Remove-Item -LiteralPath "Cert:\CurrentUser\My\$($cert.Thumbprint)" -DeleteKey -ErrorAction SilentlyContinue }
}
