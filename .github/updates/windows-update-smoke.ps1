# Exercise the real branded updater on a disposable hosted runner, never on a
# developer's PC. Bootstrap via stock NSIS, then verify the complete ASAR and
# that the custom update wizard started the installed browser automatically.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Setup, [Parameter(Mandatory)][string]$ExpectedAsar)
$ErrorActionPreference = 'Stop'
if ($env:CI -ne 'true' -or $env:GITHUB_ACTIONS -ne 'true' -or !$env:RUNNER_TEMP) { throw 'Use a disposable Actions runner.' }
$dir = Join-Path $env:RUNNER_TEMP ("Dexerion Upgrade " + [guid]::NewGuid() + "\Dexerion")
if (Test-Path -LiteralPath $dir) { throw 'Expected an unused test directory.' }
$exe = Join-Path $dir 'Dexerion.exe'
$asar = Join-Path $dir 'resources/app.asar'
$bootstrap = Start-Process -PassThru -FilePath $Setup -ArgumentList "/S /currentuser /D=$dir"
if (!$bootstrap.WaitForExit(180000) -or $bootstrap.ExitCode -ne 0 -or !(Test-Path -LiteralPath $asar)) { throw 'Could not bootstrap the disposable install.' }
# Some shell policies elect to start the installed application after a silent
# first install. Gracefully close only our own newly installed instance.
$bootstrapApps = @(Get-Process -Name Dexerion -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe -and $_.MainWindowHandle -ne 0 })
foreach ($process in $bootstrapApps) {
    [void]$process.CloseMainWindow()
    if (!$process.WaitForExit(30000)) { throw 'The disposable bootstrap app did not close.' }
}
$hash = (Get-FileHash -LiteralPath $asar).Hash
if ($hash -ne $ExpectedAsar) { throw 'Unexpected installed ASAR.' }
$profileRoot = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Dexerion'
New-Item -ItemType Directory -Force -Path $profileRoot | Out-Null
$sentinel = Join-Path $profileRoot ('update-test-' + [guid]::NewGuid())
Set-Content -LiteralPath $sentinel -Value 'preserve'
# Deliberately stale fixture archive: require the newly installed payload to
# replace it. Only this job's own temporary install is touched.
[IO.File]::WriteAllText($asar, 'old fixture ASAR')
$gone = Start-Process -PassThru -FilePath "$env:WINDIR\System32\cmd.exe" -ArgumentList '/d /c exit 0' -WindowStyle Hidden
$gone.WaitForExit()
$wizard = Start-Process -PassThru -FilePath $Setup -ArgumentList ('--update {0} "{1}"' -f $gone.Id, $exe)
if (!$wizard.WaitForExit(180000) -or $wizard.ExitCode -ne 0) { throw 'Branded update wizard did not complete.' }
if ((Get-FileHash -LiteralPath $asar).Hash -ne $ExpectedAsar) { throw 'Incorrect replacement ASAR.' }
if ((Get-Content -Raw -LiteralPath $sentinel).Trim() -ne 'preserve') { throw 'Test profile changed.' }
$launched = $null
for ($i=0; $i -lt 40 -and !$launched; $i++) {
    $launched = @(Get-Process -Name Dexerion -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe -and $_.MainWindowHandle -ne 0 })
    if (!$launched) { Start-Sleep -Milliseconds 500 }
}
if (!$launched) { throw 'Updated browser did not show a window from the verified installation.' }
Write-Host 'Windows upgrade preserved the disposable profile, verified app.asar and relaunched the browser.'
foreach ($process in $launched) { [void]$process.CloseMainWindow() }
