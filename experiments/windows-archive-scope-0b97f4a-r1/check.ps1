$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
function Check([bool]$Ok) { if (!$Ok) { throw 'Inert assertion failed.' } }
function Hash([string]$Item) { (Get-FileHash -LiteralPath $Item -Algorithm SHA256).Hash.ToLowerInvariant() }
function Parse-Source([string]$Content) {
    $tokens = $null; $issues = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseInput($Content,[ref]$tokens,[ref]$issues)
    Check (@($issues).Count -eq 0)
    $ast
}
function Calls($Ast,[string]$Name) {
    $Ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.CommandAst] -and $n.GetCommandName() -ceq $Name }, $true) | Sort-Object { $_.Extent.StartOffset }
}
function EnvValue([string]$Key) { [Environment]::GetEnvironmentVariable($Key,'Process') }
function SameEnv($Snapshot) {
    foreach ($key in $Snapshot.Keys) {
        $actual = EnvValue $key
        Check ($actual -ceq $Snapshot[$key])
        Check (($null -eq $actual) -eq ($null -eq $Snapshot[$key]))
    }
}
$base = '0b97f4ac59fee45e274615641ea576c332c63788'
Check ($IsWindows -and [Environment]::Is64BitProcess -and $PSVersionTable.PSVersion.ToString() -ceq '7.6.10')
$review = Join-Path $PSScriptRoot 'reviewer.ps1.txt'
$workflow = Join-Path $PSScriptRoot 'component-workflow.yml.txt'
$archive = Join-Path $PSScriptRoot 'archive-guard.cjs.txt'
Check ((Hash $review) -ceq '56a4d72b524c703d5a46e30fcb657b9014cfd3e678ee3083d48bd3a3b83fe33a' -and
       (Hash $workflow) -ceq '9b5837c53203f57f53b9073a81f8e7b84ea584e1b41bfc23f28347448895e3d8' -and
       (Hash $archive) -ceq 'a537d56c9ff03244869d94d68729f5df70f4e7d6d3b8ed50cd6dc9f285b18f28')
$reviewAst = Parse-Source ([IO.File]::ReadAllText($review))
$matchesRun = @([regex]::Matches([IO.File]::ReadAllText($workflow),'(?m)^        run: \|\n((?:^          [^\n]*\n|^\n)*)'))
Check ($matchesRun.Count -eq 3)
$runAsts = @($matchesRun | ForEach-Object { Parse-Source ($_.Groups[1].Value -creplace '(?m)^          ','') })
$phase = @($runAsts[1].EndBlock.Statements)
$from = @(for ($i=0;$i -lt $phase.Count;$i++) {
    if ($phase[$i] -is [System.Management.Automation.Language.AssignmentStatementAst] -and
        $phase[$i].Left.VariablePath.UserPath -ceq 'pass') { $i }
})
Check ($from.Count -eq 1 -and $from[0] + 6 -eq $phase.Count -and
       @($phase[($from[0]+1)..($from[0]+3)] | Where-Object { $_ -isnot [System.Management.Automation.Language.IfStatementAst] -and
           $_ -isnot [System.Management.Automation.Language.ForStatementAst] }).Count -eq 0)
$outerValidation = [ScriptBlock]::Create(($phase[($from[0])..($from[0]+3)].Extent.Text -join "`n"))
Check (@(Calls $outerValidation.Ast 'Write-Output').Count -eq 0 -and @(Calls $outerValidation.Ast 'Add-Content').Count -eq 0)

$top = $reviewAst.EndBlock.Statements
$defs = @{}
foreach ($name in @('Need','Sha','AssertArchiveBuildOverridesAbsent','ClearArchiveBuildOverrides','SetArchiveEnv','WithArchiveSlot','VerifyArchiveSlot','BuildSlot')) {
    $hit = @($top | Where-Object { $_ -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $_.Name -ceq $name })
    Check ($hit.Count -eq 1)
    $defs[$name] = $hit[0]
}
$pattern = @($top | Where-Object { $_ -is [System.Management.Automation.Language.AssignmentStatementAst] -and $_.Left.VariablePath.UserPath -ceq 'archiveOverridePattern' })
Check ($pattern.Count -eq 1)
$package = $defs['BuildSlot'].Body
$assertion = @(Calls $package 'AssertArchiveBuildOverridesAbsent'); $wrap = @(Calls $package 'WithArchiveSlot')
Check ($assertion.Count -eq 1 -and $wrap.Count -eq 1 -and $assertion[0].Extent.EndOffset -lt $wrap[0].Extent.StartOffset -and
       $wrap[0].Extent.Text.Contains('code/build/installer/branded/ci-build.ps1'))
$nativeTop = @($top | Where-Object { $_ -is [System.Management.Automation.Language.TryStatementAst] -and @(Calls $_.Body 'BuildSlot').Count -eq 2 })
Check ($nativeTop.Count -eq 1)
$body = $nativeTop[0].Body
$clear = @(Calls $body 'ClearArchiveBuildOverrides'); $build = @(Calls $body 'BuildSlot'); $proof = @(Calls $body 'VerifyArchiveSlot'); $setup = @(Calls $body 'Start-Process')
$pins = @($body.Statements | Where-Object { $_ -is [System.Management.Automation.Language.AssignmentStatementAst] -and $_.Left.VariablePath.UserPath -ceq 'pins' })
$pinRead = @(Calls $body 'GitValue' | Where-Object { $_.Extent.Text.Contains('$p.Key') })
Check ($clear.Count -eq 1 -and $pins.Count -eq 1 -and $pinRead.Count -eq 1 -and $proof.Count -eq 2 -and $setup.Count -ge 1 -and
       $clear[0].Extent.EndOffset -lt $pins[0].Extent.StartOffset -and $pins[0].Extent.EndOffset -lt $pinRead[0].Extent.StartOffset -and
       $pinRead[0].Extent.EndOffset -lt $build[0].Extent.StartOffset -and $build[1].Extent.EndOffset -lt $proof[0].Extent.StartOffset -and
       $proof[1].Extent.EndOffset -lt $setup[0].Extent.StartOffset -and
       $proof[0].CommandElements[-1].Value -ceq 'a' -and $proof[1].CommandElements[-1].Value -ceq 'b')

# Only these exact definitions and assignment are ever evaluated, never the reviewer's top level.
. ([ScriptBlock]::Create($pattern[0].Extent.Text))
foreach ($name in @('Need','Sha','AssertArchiveBuildOverridesAbsent','ClearArchiveBuildOverrides','SetArchiveEnv','WithArchiveSlot','VerifyArchiveSlot')) {
    . ([ScriptBlock]::Create($defs[$name].Extent.Text))
}
$hostTemp = Get-Item -LiteralPath $env:RUNNER_TEMP -Force
Check ($hostTemp.PSIsContainer -and $hostTemp.FullName -cmatch '^[A-Za-z]:\\' -and !($hostTemp.Attributes -band [IO.FileAttributes]::ReparsePoint))
$root = Join-Path $hostTemp.FullName ('Dex inert ' + [Guid]::NewGuid().ToString('N'))
$created = $false
$deny = @('ELECTRON_BUILDER_7ZIP_PATH','NPM_CONFIG_ELECTRON_NIGHTLY_MIRROR')
$keys = @('TEMP','TMP','APPDATA','LOCALAPPDATA','electron_config_cache','ELECTRON_CACHE','ELECTRON_BUILDER_CACHE',
    'DEX_ARCHIVE_SLOT_ROOT','DEX_ARCHIVE_BUILD','DEX_ARCHIVE_SLOT','DEX_ARCHIVE_PWSH','NODE_OPTIONS')
$prior = @{}; $sandbox = @{}
$unexpected = @([Environment]::GetEnvironmentVariables('Process').Keys | Where-Object {
    $_ -imatch $archiveOverridePattern -and $_ -notin $deny
})
Check ($unexpected.Count -eq 0)
foreach ($key in ($keys + $deny + @('npm_config_strict_ssl','DEX_INERT_SENTINEL'))) { $prior[$key] = EnvValue $key }
$oldExit = $global:LASTEXITCODE
$stats = @{ slot=0; verify=0; outer=0; node=0; mode='good'; label='a' }
function MustReject([scriptblock]$Attempt,[string[]]$Expected = @(
    'Gate assertion failed.','Fixture evidence incomplete.','Fixture evidence did not match exact sequence.',
    'Fixture version overlay identity mismatch.','Inert intended action failure.')) {
    $rejected = $false
    try { $null = & $Attempt } catch { $rejected = $_.Exception.Message -cin $Expected }
    Check $rejected
}
# The actual reviewer Verify function resolves this same-scope PowerShell-only node stub.
function node([string]$Guard,[string]$Verb) {
    $stats.node++
    Check ($Guard -ceq $expectedGuard -and $Verb -ceq 'verify-receipt' -and $args.Count -eq 0)
    Check ((EnvValue 'DEX_ARCHIVE_SLOT') -ceq $stats.label.ToUpperInvariant() -and $null -eq (EnvValue 'NODE_OPTIONS'))
    foreach ($key in @('TEMP','TMP','LOCALAPPDATA','APPDATA','electron_config_cache','ELECTRON_CACHE','ELECTRON_BUILDER_CACHE')) {
        Check ((EnvValue $key) -ceq $sandbox[$key])
    }
    $reply = 'DEX_ELECTRON_ARCHIVE_ATTESTED_' + $stats.label.ToUpperInvariant()
    $global:LASTEXITCODE = 0
    switch ($stats.mode) {
        'good' { $reply }
        'wrong' { 'DEX_ELECTRON_ARCHIVE_ATTESTED_C' }
        'duplicate' { $reply; $reply }
        'empty' {}
        'object' { 1 }
        'error' { Write-Error 'Inert stub error' -ErrorAction Continue }
        'mixed' { $reply; Write-Error 'Inert stub error' -ErrorAction Continue }
        'nonzero' { $global:LASTEXITCODE = 9; $reply }
        'throw' { throw 'Inert intended action failure.' }
    }
}
try {
    Check (!(Test-Path -LiteralPath $root))
    $null = [IO.Directory]::CreateDirectory($root); $created = $true
    $Driver = Join-Path $root 'opaque-driver.cjs'
    $expectedGuard = Join-Path $root 'archive-guard.cjs'
    [IO.File]::Copy($archive,$expectedGuard,$false)
    foreach ($key in $keys) { SetArchiveEnv $key $null }
    foreach ($key in @('TEMP','APPDATA','ELECTRON_CACHE','NODE_OPTIONS','DEX_ARCHIVE_SLOT')) {
        SetArchiveEnv $key ('inert-' + $key)
    }
    SetArchiveEnv 'electron_config_cache' ''
    SetArchiveEnv 'DEX_INERT_SENTINEL' 'inert-safe'
    foreach ($key in $keys) { $sandbox[$key] = EnvValue $key }
    foreach ($key in $deny) { SetArchiveEnv $key 'inert-denied' }
    MustReject { AssertArchiveBuildOverridesAbsent }
    ClearArchiveBuildOverrides
    AssertArchiveBuildOverridesAbsent
    Check ($env:npm_config_strict_ssl -ceq 'true' -and $env:DEX_INERT_SENTINEL -ceq 'inert-safe')
    SetArchiveEnv $deny[0] ''
    MustReject { AssertArchiveBuildOverridesAbsent }
    ClearArchiveBuildOverrides

    $action = {
        param($Guard,$Context)
        $stats.slot++
        $slot = Join-Path $root ('stock-electron-' + $Context)
        $cache = Join-Path $slot 'electron-explicit'
        Check ($Guard -ceq $expectedGuard -and $env:DEX_ARCHIVE_SLOT_ROOT -ceq $slot -and
            $env:DEX_ARCHIVE_BUILD -ceq (Join-Path $root 'code/build') -and $env:DEX_ARCHIVE_SLOT -ceq $Context.ToUpperInvariant() -and
            $env:DEX_ARCHIVE_PWSH -ceq (Join-Path $PSHOME 'pwsh.exe') -and
            $env:NODE_OPTIONS -ceq ('--require="' + $expectedGuard.Replace([char]92,[char]47) + '"') -and
            $env:TEMP -ceq (Join-Path $slot 'temp') -and $env:TMP -ceq $env:TEMP -and
            $env:LOCALAPPDATA -ceq (Join-Path $slot 'LocalAppData') -and $env:APPDATA -ceq (Join-Path $slot 'RoamingAppData') -and
            $env:ELECTRON_CACHE -ceq $cache -and $env:electron_config_cache -ceq $cache -and
            $env:ELECTRON_BUILDER_CACHE -ceq (Join-Path $slot 'builder-cache'))
        AssertArchiveBuildOverridesAbsent
        if ($Context -ceq 'b') { throw 'Inert intended action failure.' }
    }
    WithArchiveSlot $root 'a' $true $action 'a'
    SameEnv $sandbox
    MustReject { WithArchiveSlot $root 'b' $true $action 'b' } 'Inert intended action failure.'
    SameEnv $sandbox
    MustReject { WithArchiveSlot $root 'a' $true { throw 'Unexpected repeat action.' } $null } 'Gate assertion failed.'
    Check ($stats.slot -eq 2)
    SameEnv $sandbox

    $nodeBinding = Get-Command -Name node -ErrorAction Stop
    Check ($nodeBinding.CommandType -eq [System.Management.Automation.CommandTypes]::Function -and
        $nodeBinding.ScriptBlock.Ast.Extent.Text.Contains('$stats.node++'))
    foreach ($label in @('a','b')) {
        $stats.label = $label
        $receipt = @(VerifyArchiveSlot $root $label)
        Check ($receipt.Count -eq 1 -and $receipt[0] -ceq ('DEX_ELECTRON_ARCHIVE_ATTESTED_' + $label.ToUpperInvariant()))
        $stats.verify++
        SameEnv $sandbox
    }
    foreach ($mode in @('wrong','duplicate','empty','object','error','mixed','nonzero','throw')) {
        $stats.mode = $mode
        MustReject { VerifyArchiveSlot $root 'b' }
        $stats.verify++
        SameEnv $sandbox
    }
    Check ($stats.node -eq 10)

    $rowsGood = @('DEX_WIN_UPDATE_PASS hosted-clean-current-user-session','DEX_ELECTRON_ARCHIVE_ATTESTED_A','DEX_ELECTRON_ARCHIVE_ATTESTED_B',
        "DEX_WIN_UPDATE_PASS exact-A=$base synthetic-B=$('b'*40) A-asar=$('1'*64) B-asar=$('2'*64) B-setup=$('3'*64)",
        'DEX_WIN_UPDATE_PASS signed-expiry-wrong-key-and-version-rejections','DEX_WIN_UPDATE_PASS signed-wrong-hash-no-native-handoff',
        'DEX_WIN_UPDATE_PASS signed-accepted-real-native-handoff','DEX_WIN_UPDATE_PASS native-B-replacement-automatic-relaunch-profile',
        'DEX_WIN_UPDATE_PASS owned-uninstall-preserved-profile','DEX_WIN_UPDATE_PASS synthetic-transport-component-only')
    foreach ($mode in @('good','missing','duplicate','reversed','same','mixed','nonzero')) {
        $rows = $rowsGood.Clone(); $result = 0
        switch ($mode) {
            'missing' { $rows = $rows[0,2,3,4,5,6,7,8,9] }
            'duplicate' { $rows[2] = $rows[1] }
            'reversed' { $rows[1] = $rowsGood[2]; $rows[2] = $rowsGood[1] }
            'same' { $rows[3] = $rows[3].Replace(('b'*40),$base) }
            'mixed' { $rows[2] = [System.Management.Automation.ErrorRecord]::new([Exception]::new('Inert'),'Inert',[System.Management.Automation.ErrorCategory]::InvalidData,$null) }
            'nonzero' { $result = 1 }
        }
        if ($mode -ceq 'good') { $output = @(& $outerValidation); Check ($output.Count -eq 0) }
        else { MustReject { & $outerValidation } }
        $stats.outer++
    }
    SameEnv $sandbox
    AssertArchiveBuildOverridesAbsent
    Check ($env:DEX_INERT_SENTINEL -ceq 'inert-safe')
} finally {
    $restoreOk = $true
    foreach ($key in $prior.Keys) { try { SetArchiveEnv $key $prior[$key] } catch { $restoreOk = $false } }
    $global:LASTEXITCODE = $oldExit
    try {
        if ($created) { [IO.Directory]::Delete($root,$true); Check (!(Test-Path -LiteralPath $root)) }
        SameEnv $prior
    } finally { Check $restoreOk }
}
Check ($stats.slot -eq 2 -and $stats.verify -eq 10 -and $stats.outer -eq 7)
Write-Output 'DEX_WIN_INERT_SCOPE_LOCAL_OK slot=2 verify=10 outer=7'
