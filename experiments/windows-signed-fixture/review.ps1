[CmdletBinding()]
param([Parameter(Mandatory)][string]$Exact,[Parameter(Mandatory)][string]$Driver)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$source = 'f50b53abbf6f155320d96d84828f92c09c50144e'
$tree = 'e35d2011d060108f49e93c0eb587c0544eb76085'
$branch = 'refs/heads/review/windows-signed-fixture-f50b53a'
function Need([bool]$Condition) { if (!$Condition) { throw 'Gate assertion failed.' } }
function GitValue([string]$Dir,[string[]]$GitArgs) {
    $value = & git -C $Dir @GitArgs 2>$null
    Need ($LASTEXITCODE -eq 0)
    return $value
}
function Sha([string]$File) { return (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant() }
function Run-Node([string[]]$ArgsList) {
    & node $Driver @ArgsList
    Need ($LASTEXITCODE -eq 0)
}
function RegLocation([Microsoft.Win32.RegistryHive]$Hive) {
    $view = [Microsoft.Win32.RegistryKey]::OpenBaseKey($Hive, [Microsoft.Win32.RegistryView]::Registry64)
    try {
        $key = $view.OpenSubKey('Software\d12edf57-1cbd-5f26-9cea-919bc05b446f')
        if ($null -eq $key) { return $null }
        try { return [string]$key.GetValue('InstallLocation', '') }
        finally { $key.Dispose() }
    } finally { $view.Dispose() }
}
function OwnerRegistration { Need (($null -eq (RegLocation LocalMachine)) -and ((RegLocation CurrentUser) -ieq $install)) }
function WaitExit($Process,[int]$Seconds) {
    Need ($Process.WaitForExit($Seconds*1000) -and $Process.ExitCode -eq 0)
}
function OwnedLocalFile([string]$File) {
    Need ([IO.Path]::IsPathFullyQualified($File))
    $full = [IO.Path]::GetFullPath($File)
    Need ($full.StartsWith($root + '\',[StringComparison]::OrdinalIgnoreCase))
    $leaf = Get-Item -LiteralPath $full
    Need (!$leaf.PSIsContainer -and !($leaf.Attributes -band [IO.FileAttributes]::ReparsePoint))
    $p = $leaf.Directory
    while ($p -and $p.FullName -ine $root) {
        Need (!($p.Attributes -band [IO.FileAttributes]::ReparsePoint))
        $p = $p.Parent
    }
    Need ($p -and $p.FullName -ieq $root -and !($p.Attributes -band [IO.FileAttributes]::ReparsePoint))
}
function ProcessPath($Process) {
    if ($Process.HasExited) { return }
    try {
        # Pin the process handle before reading identity; no PID-only signaling.
        $null = $Process.Handle
        $file = $Process.Path
        $session = $Process.SessionId
    } catch {
        if ($Process.HasExited) { return }
        throw
    }
    if ($Process.HasExited) { return }
    Need ($file -and $session -eq $ownedSession -and [IO.Path]::IsPathFullyQualified($file))
    return [IO.Path]::GetFullPath($file)
}
function OwnedBrowsers {
    foreach ($process in @(Get-Process -Name Dexerion -ErrorAction SilentlyContinue)) {
        $file = ProcessPath $process
        if (!$file) { continue }
        Need ($file -ieq $exe)
        $process
    }
}
function Browsers { @(OwnedBrowsers | Where-Object { $_.MainWindowHandle -ne 0 }) }
function OwnedSetupProcesses {
    foreach ($process in @(Get-Process -Name 'Dexerion-Setup-Branded' -ErrorAction SilentlyContinue)) {
        $file = ProcessPath $process
        if (!$file) { continue }
        $dir = [IO.Path]::GetDirectoryName($file)
        if ($file -ieq $setupA) {
            $expected = $a.artifactSha256
        } else {
            Need ([IO.Path]::GetFileName($file) -ceq 'Dexerion-Setup-Branded.exe')
            Need ([IO.Path]::GetFileName($dir) -cmatch '^dexerion-update-[A-Za-z0-9]{6}$')
            Need ([IO.Path]::GetDirectoryName($dir) -ieq $updateCache)
            $expected = $b.artifactSha256
        }
        OwnedLocalFile $file
        Need ((Sha $file) -ceq $expected)
        $process
    }
}
function WaitOwnedSetup {
    # Node waited for the native spawn result and has exited. The installer
    # can still be applying files or about to relaunch B. Never close B first.
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        if (@(OwnedSetupProcesses).Count -eq 0) {
            # A still-active named NSIS payload is not a completed WPF handoff.
            Need (@(Get-Process -Name 'Dexerion-NSIS' -ErrorAction SilentlyContinue).Count -eq 0)
            return
        }
        Start-Sleep -Milliseconds 500
    } while ($timer.Elapsed.TotalSeconds -lt 25)
    throw 'Owned Setup did not drain.'
}
function CloseOwnedBrowser {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $closed = [Collections.Generic.HashSet[int]]::new()
    do {
        $owned = @(OwnedBrowsers)
        if ($owned.Count -eq 0) { return }
        foreach ($browser in $owned) {
            if (!$browser.HasExited -and $browser.MainWindowHandle -ne 0 -and $closed.Add($browser.Id)) {
                [void]$browser.CloseMainWindow()
            }
        }
        Start-Sleep -Milliseconds 500
    } while ($timer.Elapsed.TotalSeconds -lt 35)
    throw 'Owned browser processes did not drain.'
}
function InstallIdentity($Receipt,[string]$Version) {
    OwnedLocalFile $exe
    OwnedLocalFile $asar
    Need ((Sha $exe) -ceq $Receipt.appExeSha256 -and (Sha $asar) -ceq $Receipt.appAsarSha256)
    Run-Node @('verify-asar',$Exact,$asar,$Version)
}
function BuildSlot([string]$Checkout,[string]$Commit,[string]$Label,[string]$Version) {
    $out = Join-Path $root $Label
    $buildDir = Join-Path $Checkout 'code/build'
    Push-Location -LiteralPath $buildDir
    try {
        & npm ci --include=dev --no-audit --no-fund *> (Join-Path $root "$Label-npm.log")
        Need ($LASTEXITCODE -eq 0)
    } finally { Pop-Location }
    $packaging = @{ SourceDirectory=$Checkout; SourceCommit=$Commit; ToolingCommit=$Commit; OutputDirectory=$out }
    & (Join-Path $Checkout 'code/build/installer/branded/ci-build.ps1') @packaging *> (Join-Path $root "$Label-build.log")
    $receipt = Get-Content -Raw -LiteralPath (Join-Path $out 'build-provenance.json') | ConvertFrom-Json
    $wrapper = Join-Path $out 'Dexerion-Setup-Branded.exe'
    Need ($receipt.schemaVersion -eq 1 -and $receipt.platform -ceq 'windows-x64' -and $receipt.artifact -ceq 'Dexerion-Setup-Branded.exe')
    Need ($receipt.sourceCommit -ceq $Commit -and $receipt.toolingCommit -ceq $Commit -and $receipt.appVersion -ceq $Version)
    Need ($receipt.node -ceq 'v24.24.0' -and $receipt.electron -ceq '44.11.6' -and $receipt.electronBuilder -ceq '26.15.3')
    Need ((Sha (Join-Path $buildDir 'package-lock.json')) -ceq $receipt.lockSha256)
    Need ((Sha $wrapper) -ceq $receipt.artifactSha256 -and (Get-Item -LiteralPath $wrapper).Length -eq $receipt.artifactBytes)
    Need ($receipt.windowsSignatures.setup.status -ceq 'NotSigned' -and $receipt.windowsSignatures.setup.fileSha256 -ceq $receipt.artifactSha256)
    Need ($receipt.appExeSha256 -cmatch '^[0-9a-f]{64}$' -and $receipt.appAsarSha256 -cmatch '^[0-9a-f]{64}$')
    Need (!$receipt.checkedApplicationFiles.PSObject.Properties['update-build-info.json'])
    $auth = Get-AuthenticodeSignature -LiteralPath $wrapper
    Need ($auth.Status -eq 'NotSigned' -and $null -eq $auth.SignerCertificate)
    return $receipt
}
$stage = 'host'
$mayBeInstalled = $false
$ready = $false
$primaryError = $null
try {
    Need ($env:CI -ceq 'true' -and $env:GITHUB_ACTIONS -ceq 'true' -and $env:RUNNER_ENVIRONMENT -ceq 'github-hosted' -and
        $env:RUNNER_OS -ceq 'Windows' -and $env:RUNNER_ARCH -ceq 'X64' -and [Environment]::Is64BitProcess -and
        $env:GITHUB_REPOSITORY -ceq 'DarrelX4739/Dexerion_Source' -and $env:GITHUB_REF -ceq $branch)
    Need ($env:RUNNER_TEMP -cmatch '^[A-Za-z]:\\' -and $env:RUNNER_TEMP -notmatch '[''"\r\n*?<>|]')
    $ownedSession = (Get-Process -Id $PID).SessionId
    $user = [Security.Principal.WindowsIdentity]::GetCurrent()
    try { Need ($ownedSession -ge 0 -and $user.User -and $user.User.Value -notin @('S-1-5-18','S-1-5-19','S-1-5-20')) }
    finally { $user.Dispose() }
    $runner = Get-Item -LiteralPath $env:RUNNER_TEMP
    Need ($runner.PSIsContainer -and !($runner.Attributes -band [IO.FileAttributes]::ReparsePoint))
    $root = Join-Path $runner.FullName ('dex-win-signed-' + $env:GITHUB_RUN_ID + '-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $root | Out-Null
    $install = Join-Path $root 'Signed Fixture\Dexerion'
    Need ($install -notmatch '[''"\r\n*?<>|]' -and $install.Length -lt 200)
    $exe = Join-Path $install 'Dexerion.exe'
    $asar = Join-Path $install 'resources\app.asar'
    $updateCache = Join-Path $root 'controller-cache\updater-cache'
    $profileParent = [Environment]::GetFolderPath('ApplicationData')
    Need ($profileParent -and $profileParent -ieq $env:APPDATA)
    $profileDir = Join-Path $profileParent 'Dexerion'
    Need (!(Test-Path -LiteralPath $profileDir) -and $null -eq (RegLocation CurrentUser) -and $null -eq (RegLocation LocalMachine))
    Need (@(Get-Process -Name Dexerion,'Dexerion-Setup-Branded' -ErrorAction SilentlyContinue).Count -eq 0)
    Write-Output "DEX_WIN_UPDATE_PASS hosted-clean-current-user-session=$ownedSession"
    $env:npm_config_cache = Join-Path $root 'npm'
    $env:ELECTRON_CACHE = Join-Path $root 'electron'
    $env:ELECTRON_BUILDER_CACHE = Join-Path $root 'builder'
    $env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'
    foreach ($name in @('DEX_PUBLIC_KEY','DEX_WINDOWS_SIGNING_THUMBPRINT','DEX_WINDOWS_PUBLISHER_SHA256',
        'DEX_WINDOWS_SIGNTOOL','CSC_LINK','CSC_KEY_PASSWORD','WIN_CSC_LINK','WIN_CSC_KEY_PASSWORD',
        'ELECTRON_RUN_AS_NODE','ELECTRON_NO_ASAR','NODE_OPTIONS','NODE_PATH','ELECTRON_MIRROR',
        'ELECTRON_CUSTOM_DIR','ELECTRON_CUSTOM_FILENAME','ELECTRON_USE_REMOTE_CHECKSUMS')) {
        Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue
    }
    $stage = 'exact-source'
    Need ((GitValue $Exact @('rev-parse','HEAD')) -ceq $source)
    Need ((GitValue $Exact @('rev-parse','HEAD^{tree}')) -ceq $tree)
    $pins = [ordered]@{
        'code/build/package.json' = 'c25db7527e555b1511ee08a48367397223a99d80'
        'code/build/package-lock.json' = '3f130b1ee21f828ec8dcc33bc22d7527b69b5e27'
        'code/build/electron-builder.json' = 'e41bcdd84f205d4368957a2605b71df3e604bbc8'
        'code/build/installer/branded/ci-build.ps1' = 'd5ba23e0e8dbd7e41bdeda8128cb0adf73906582'
        'code/build/installer/branded/build.cjs' = 'a55b7a6b9cafe89ed34da5c8ca186e4831be6074'
        'code/code/src/main/update-feed.js' = '942c67945ec8d698f85e0ab7c9cdf8e52efe2a16'
        'code/code/src/main/updater.js' = '50a3e882e05e92b51731a98138b87e6280d48c26'
    }
    foreach ($p in $pins.GetEnumerator()) { Need ((GitValue $Exact @('rev-parse',("HEAD:" + $p.Key))) -ceq $p.Value) }
    Need (@(GitValue $Exact @('status','--porcelain','--untracked-files=all')).Count -eq 0)
    Need (!(Test-Path -LiteralPath (Join-Path $Exact 'code/code/update-build-info.json')))
    $next = Join-Path $root 'synthetic-b'
    $null = GitValue $Exact @('worktree','add','--detach',$next,$source)
    Run-Node @('overlay',$next)
    $expectedPaths = @('code/build/package-lock.json','code/build/package.json')
    $paths = @(GitValue $next @('diff','--name-only','HEAD'))
    Need (($paths -join '|') -ceq ($expectedPaths -join '|'))
    $null = GitValue $next (@('add','--') + $expectedPaths)
    $null = GitValue $next @('-c','user.name=Dexerion Fixture','-c','user.email=dex-fixture@example.invalid',
        'commit','--no-gpg-sign','--no-verify','-m','Synthetic Windows update next version; never publish')
    $fresh = GitValue $next @('rev-parse','HEAD')
    Need ($fresh -cmatch '^[0-9a-f]{40}$' -and (GitValue $next @('rev-parse','HEAD^')) -ceq $source)
    $paths = @(GitValue $next @('diff-tree','--no-commit-id','--name-only','-r','HEAD'))
    Need (($paths -join '|') -ceq ($expectedPaths -join '|'))
    Need (!(Test-Path -LiteralPath (Join-Path $next 'code/code/update-build-info.json')))
    $stage = 'exact-A-build'
    $a = BuildSlot $Exact $source 'a' '1.0.0'
    $stage = 'synthetic-version-B-build'
    $b = BuildSlot $next $fresh 'b' '1.0.1'
    Need ($a.artifactSha256 -cne $b.artifactSha256 -and $a.appAsarSha256 -cne $b.appAsarSha256)
    $setupA = Join-Path $root 'a\Dexerion-Setup-Branded.exe'
    $setupB = Join-Path $root 'b\Dexerion-Setup-Branded.exe'
    Write-Output "DEX_WIN_UPDATE_PASS exact-A=$source synthetic-B=$fresh A-asar=$($a.appAsarSha256) B-asar=$($b.appAsarSha256) B-setup=$($b.artifactSha256)"
    $stage = 'owned-bootstrap'
    Run-Node @('seed',$profileDir)
    $mayBeInstalled = $true
    WaitExit (Start-Process -PassThru -FilePath $setupA -ArgumentList "/S /currentuser /D=$install") 180
    WaitOwnedSetup
    OwnerRegistration
    CloseOwnedBrowser
    InstallIdentity $a '1.0.0'
    Run-Node @('verify',$profileDir)
    $stage = 'signed-controller'
    $arguments = @('exercise',$Exact,$setupB,(Join-Path $root 'a\build-provenance.json'),
        (Join-Path $root 'b\build-provenance.json'),$exe,(Join-Path $root 'controller-cache'))
    $raw = @(& node $Driver @arguments 2> (Join-Path $root 'controller.log'))
    $controllerExit = $LASTEXITCODE
    $expected = @('DEX_WIN_UPDATE_PASS signed-expiry-wrong-key-and-version-rejections',
        'DEX_WIN_UPDATE_PASS signed-wrong-hash-no-native-handoff','DEX_WIN_UPDATE_PASS signed-accepted-real-native-handoff')
    foreach ($receipt in $expected) { if ($raw -ccontains $receipt) { Write-Output $receipt } }
    Need ($controllerExit -eq 0 -and ($raw -join '|') -ceq ($expected -join '|'))
    $stage = 'real-native-replacement-relaunch'
    $matched = $false
    for ($s=0;$s -lt 150;$s++) {
        if (@(Browsers).Count -eq 1 -and (Test-Path -LiteralPath $asar -PathType Leaf) -and
            (Sha $asar) -ceq $b.appAsarSha256) { $matched=$true; break }
        Start-Sleep -Seconds 1
    }
    Need $matched
    $stage = 'owned-native-setup-drain'
    WaitOwnedSetup
    OwnerRegistration
    InstallIdentity $b '1.0.1'
    Need (@(Browsers).Count -eq 1)
    Start-Sleep -Seconds 3
    Run-Node @('verify',$profileDir)
    CloseOwnedBrowser
    Run-Node @('verify',$profileDir)
    Write-Output 'DEX_WIN_UPDATE_PASS native-B-replacement-automatic-relaunch-profile'
    $ready = $true
} catch {
    $primaryError = $stage
}
if ($ready -and !$primaryError) {
    try {
        # Success only: partial installs/failed handoffs are left to the
        # disposable VM teardown, not to an unproven cleanup process.
        WaitOwnedSetup
        OwnerRegistration
        InstallIdentity $b '1.0.1'
        Need (@(OwnedBrowsers).Count -eq 0)
        $uninstaller = Join-Path $install 'Uninstall Dexerion.exe'
        OwnedLocalFile $uninstaller
        # The actual owned WPF process and its Browser already exited. There
        # is no adapter retry or another candidate process to launch a Setup.
        OwnerRegistration
        Need (@(OwnedSetupProcesses).Count -eq 0 -and @(OwnedBrowsers).Count -eq 0)
        WaitExit (Start-Process -PassThru -FilePath $uninstaller -ArgumentList '/S /currentuser') 180
        for ($n=0;$n -lt 60 -and (Test-Path -LiteralPath $exe);$n++) { Start-Sleep -Seconds 1 }
        Need (!(Test-Path -LiteralPath $exe) -and $null -eq (RegLocation CurrentUser) -and $null -eq (RegLocation LocalMachine))
        Run-Node @('verify',$profileDir)
        Write-Output 'DEX_WIN_UPDATE_PASS owned-uninstall-preserved-profile'
    } catch { $primaryError = 'owned-cleanup' }
}
if ($primaryError) {
    if ($mayBeInstalled) { Write-Output 'DEX_WIN_UPDATE_NOTE leave-partial-state-to-disposable-vm' }
    Write-Output "DEX_WIN_UPDATE_HOLD $primaryError"
    exit 1
}
Need $ready
Write-Output 'DEX_WIN_UPDATE_PASS synthetic-transport-only'
