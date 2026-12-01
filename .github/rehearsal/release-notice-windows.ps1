# Native UIA probe for the exact disposable install's Chromium main process.
# Use Windows PowerShell for its built-in .NET Framework UI Automation.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][int]$BrowserId,
    [Parameter(Mandatory)][string]$ExpectedVersion,
    [Parameter(Mandatory)][ValidateSet('show','absent')][string]$Mode
)
$ErrorActionPreference = 'Stop'
& node (Join-Path $PSScriptRoot 'hosted-ref.cjs')
if ($LASTEXITCODE -ne 0) { throw 'Expected a hosted, non-publishing update rehearsal branch.' }
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms
$desktop = [System.Windows.Automation.AutomationElement]::RootElement
$children = [System.Windows.Automation.TreeScope]::Children
$descendants = [System.Windows.Automation.TreeScope]::Descendants
$id = New-Object System.Windows.Automation.PropertyCondition -ArgumentList @(
    [System.Windows.Automation.AutomationElement]::ProcessIdProperty, $BrowserId
)
$title = 'What' + [char]0x2019 + 's New'
$dialogTitle = New-Object System.Windows.Automation.PropertyCondition -ArgumentList @(
    [System.Windows.Automation.AutomationElement]::NameProperty, $title
)
$versionLabel = New-Object System.Windows.Automation.PropertyCondition -ArgumentList @(
    [System.Windows.Automation.AutomationElement]::NameProperty, "$title in Dexerion S$ExpectedVersion"
)
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DexerionNoticeNative {
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
}
'@
$foundDialog = $false
$foundVersion = $false
$limit = if ($Mode -eq 'show') { 60 } else { 15 }
for ($attempt = 0; $attempt -lt $limit; $attempt++) {
    foreach ($top in $desktop.FindAll($children, $id)) {
        $dialog = if ($top.Current.Name -ceq $title) { $top } else { $top.FindFirst($descendants, $dialogTitle) }
        if ($null -eq $dialog -or $dialog.Current.IsOffscreen) { continue }
        $foundDialog = $true
        if ($Mode -eq 'absent') { throw "An already-seen native release dialog reopened for $ExpectedVersion." }
        if ($null -eq $dialog.FindFirst($descendants, $versionLabel)) { continue }
        $foundVersion = $true
        $handle = [IntPtr]$dialog.Current.NativeWindowHandle
        if ($handle -ne [IntPtr]::Zero) {
            [void][DexerionNoticeNative]::SetForegroundWindow($handle)
        }
        $front = [DexerionNoticeNative]::GetForegroundWindow()
        [uint32]$ownerId = 0
        if ($front -eq [IntPtr]::Zero -or
            [DexerionNoticeNative]::GetWindowThreadProcessId($front, [ref]$ownerId) -eq 0 -or
            $ownerId -ne $BrowserId) { continue }
        $frontElement = [System.Windows.Automation.AutomationElement]::FromHandle($front)
        if ($frontElement.Current.Name -cne $title -or
            $null -eq $frontElement.FindFirst($descendants, $versionLabel)) { continue }
        # Match the supported OS keyboard action used by Linux. Its cancelId
        # is the acknowledgement button, without depending on UIA Invoke.
        [System.Windows.Forms.SendKeys]::SendWait('{ESC}')
        Write-Host "Sent Escape to the installed browser's exact native What's New dialog for S$ExpectedVersion."
        exit 0
    }
    Start-Sleep -Milliseconds 300
}
if ($Mode -eq 'show') {
    throw "Native release notice for S$ExpectedVersion could not be dismissed (dialog=$foundDialog, version=$foundVersion, exact foreground required)."
}
