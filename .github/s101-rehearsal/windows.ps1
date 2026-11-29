# Run only in this workflow's fresh, hosted Windows runner. Drive the custom
# window, not the stock /S passthrough, to exercise the real branded installer.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:CI -cne 'true' -or
    $env:GITHUB_EVENT_NAME -cne 'push' -or $env:GITHUB_REF -cne 'refs/heads/S1.0.1' -or
    $env:REHEARSAL_SOURCE -cnotmatch '^[a-f0-9]{40}$' -or
    $env:REHEARSAL_SOURCE -cne $env:GITHUB_SHA -or !$env:RUNNER_TEMP -or !$env:GITHUB_WORKSPACE) {
    throw 'Hosted S1.0.1 rehearsal only.'
}
Set-Location -LiteralPath $env:GITHUB_WORKSPACE
if ((git rev-parse HEAD) -cne $env:REHEARSAL_SOURCE -or $LASTEXITCODE -ne 0) { throw 'Wrong source commit.' }
$env:DEX_AI_TEST = '1'
$stage = Join-Path $env:RUNNER_TEMP 's101-windows-package'
$evidence = Join-Path $env:RUNNER_TEMP 's101-packaging-evidence'
$setup = Join-Path $stage 'Dexerion-Setup-Branded.exe'
$receipt = Get-Content -LiteralPath (Join-Path $stage 'build-provenance.json') -Raw | ConvertFrom-Json
if ((Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash -ne $receipt.artifactSha256) { throw 'Installer integrity mismatch.' }
$target = Join-Path $env:RUNNER_TEMP ('S1.0.1 fresh install ' + [guid]::NewGuid().ToString('N') + '\Dexerion')
$exe = Join-Path $target 'Dexerion.exe'
$asar = Join-Path $target 'resources\app.asar'
$profile = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Dexerion'
if ((Test-Path -LiteralPath $profile) -or (Test-Path -LiteralPath $target) -or
    (Get-Process -Name Dexerion -ErrorAction SilentlyContinue)) {
    throw 'The host and disposable profile must be clean before installation.'
}
New-Item -Path $profile -ItemType Directory | Out-Null
Set-Content -LiteralPath (Join-Path $profile 'settings.json') -Encoding ascii -Value '{"autoUpdate":false,"restoreSession":true,"welcomeDaily":false}'

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing, WindowsBase
$auto = [System.Windows.Automation.AutomationElement]
$button = [System.Windows.Automation.ControlType]::Button
$edit = [System.Windows.Automation.ControlType]::Edit
$wizard = $null
$script:CaptureProblems = @()
# UI Automation's rectangle is not reliable before the host's desktop
# composition has painted the HWND. Use the exact native window geometry;
# never guess dimensions, capture other apps, or let a capture error hide an
# otherwise useful installer walk-through.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class S101WindowCapture {
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll", SetLastError=true)] public static extern bool GetWindowRect(IntPtr window, out RECT rect);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
}
'@

function Wait-SetupWindow {
    $until = [DateTime]::UtcNow.AddSeconds(60)
    while ([DateTime]::UtcNow -lt $until) {
        $wizard.Refresh()
        if ($wizard.HasExited) { throw "Setup exited before showing its custom window with code $($wizard.ExitCode)." }
        if ($wizard.MainWindowHandle -ne [IntPtr]::Zero -and $wizard.MainWindowTitle -ceq 'Dexerion Setup') {
            return $auto::FromHandle($wizard.MainWindowHandle)
        }
        Start-Sleep -Milliseconds 250
    }
    throw 'The branded WPF Setup did not open on the hosted desktop.'
}
function Wait-Element([string]$Name, $Type, [int]$Seconds = 30) {
    $until = [DateTime]::UtcNow.AddSeconds($Seconds)
    $condition = [System.Windows.Automation.PropertyCondition]::new($auto::ControlTypeProperty, $Type)
    while ([DateTime]::UtcNow -lt $until) {
        $wizard.Refresh()
        if ($wizard.HasExited) { throw "Setup exited before reaching $Name with code $($wizard.ExitCode)." }
        try {
            $window = $auto::FromHandle($wizard.MainWindowHandle)
            foreach ($item in $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)) {
                $state = $item.Current
                if ($state.Name.Replace('_', '').Trim() -ceq $Name -and $state.IsEnabled -and !$state.IsOffscreen) {
                    return $item
                }
            }
        } catch [System.Windows.Automation.ElementNotAvailableException] {}
        Start-Sleep -Milliseconds 250
    }
    throw "Could not find the accessible '$Name' control on the custom Setup."
}
function Press-SetupButton($Item) {
    $pattern = $Item.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
    $pattern.Invoke()
}
function Save-WindowCapture([IntPtr]$Handle, [string]$Filename) {
    $last = 'No visible bounds'
    for ($attempt = 0; $attempt -lt 6; $attempt++) {
        $rect = [S101WindowCapture+RECT]::new()
        if ([S101WindowCapture]::IsWindowVisible($Handle) -and [S101WindowCapture]::GetWindowRect($Handle, [ref]$rect)) {
            $width = [int]($rect.Right - $rect.Left)
            $height = [int]($rect.Bottom - $rect.Top)
            if ($width -ge 120 -and $width -le 8192 -and $height -ge 120 -and $height -le 8192) {
                try {
                    $image = [Drawing.Bitmap]::new([int]$width, [int]$height, [Drawing.Imaging.PixelFormat]::Format32bppRgb)
                    try {
                        $context = [Drawing.Graphics]::FromImage($image)
                        try {
                            $context.CopyFromScreen($rect.Left, $rect.Top, 0, 0, [Drawing.Size]::new($width, $height))
                            $path = Join-Path $evidence $Filename
                            $image.Save($path, [Drawing.Imaging.ImageFormat]::Png)
                            if ((Get-Item -LiteralPath $path).Length -lt 4000) { throw 'Too little image detail.' }
                            return
                        } finally { $context.Dispose() }
                    } finally { $image.Dispose() }
                } catch { $last = $_.Exception.Message }
            } else { $last = "Unexpected native dimensions ${width}x${height}" }
        }
        Start-Sleep -Milliseconds 500
    }
    $script:CaptureProblems += "${Filename}: $last"
    Write-Warning "${Filename}: $last"
}

try {
    $wizard = Start-Process -FilePath $setup -PassThru
    [void](Wait-SetupWindow)
    $continue = Wait-Element 'Continue' $button
    Save-WindowCapture $wizard.MainWindowHandle 'setup-welcome.png'
    Press-SetupButton $continue
    $folder = Wait-Element 'Installation folder' $edit
    $value = $folder.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    $value.SetValue($target)
    if ($value.Current.Value -cne $target) { throw 'The custom WPF destination did not accept the disposable path.' }
    $install = Wait-Element 'Install Dexerion' $button
    Save-WindowCapture $wizard.MainWindowHandle 'setup-options.png'
    Press-SetupButton $install
    $finish = Wait-Element 'Finish' $button 180
    if (!(Test-Path -LiteralPath $exe -PathType Leaf) -or !(Test-Path -LiteralPath $asar -PathType Leaf)) {
        throw 'Setup reported completion without the installed app.'
    }
    if ((Get-FileHash -LiteralPath $exe).Hash -ne $receipt.appExeSha256 -or
        (Get-FileHash -LiteralPath $asar).Hash -ne $receipt.appAsarSha256) {
        throw 'The installed binary or ASAR differs from the pinned package.'
    }
    Save-WindowCapture $wizard.MainWindowHandle 'setup-ready.png'
    Press-SetupButton $finish
    if (!$wizard.WaitForExit(30000) -or $wizard.ExitCode -ne 0) { throw 'Branded Setup did not finish successfully.' }

    $browser = $null
    for ($i = 0; $i -lt 90 -and !$browser; $i++) {
        $browser = Get-Process -Name Dexerion -ErrorAction SilentlyContinue |
            Where-Object { $_.Path -eq $exe -and $_.MainWindowHandle -ne [IntPtr]::Zero } |
            Select-Object -First 1
        if (!$browser) { Start-Sleep -Seconds 1 }
    }
    if (!$browser) { throw 'The branded Finish action did not open the installed browser.' }
    Save-WindowCapture $browser.MainWindowHandle 'setup-finish-browser.png'
    [void]$browser.CloseMainWindow()
    if (!$browser.WaitForExit(30000)) { throw 'The disposable browser did not close for restart.' }
    & node .github/s101-rehearsal/installed-app.cjs $exe $profile $receipt.appAsarSha256 |
        Tee-Object -FilePath (Join-Path $evidence 'browser-smoke.log')
    if ($LASTEXITCODE -ne 0) { throw 'The installed browser boot/restart test failed.' }
    if ($script:CaptureProblems.Count) { throw ('Required hosted capture failed: ' + ($script:CaptureProblems -join '; ')) }
} finally {
    # Exact process only; hosted VM disposal handles its install and profile.
    if ($wizard -and !$wizard.HasExited) {
        [void]$wizard.CloseMainWindow()
    }
}
