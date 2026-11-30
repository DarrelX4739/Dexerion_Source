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
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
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
$accept = New-Object System.Windows.Automation.PropertyCondition -ArgumentList @(
    [System.Windows.Automation.AutomationElement]::NameProperty, 'Got it'
)
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DexerionNoticeNative {
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);
}
'@
$limit = if ($Mode -eq 'show') { 60 } else { 15 }
for ($attempt = 0; $attempt -lt $limit; $attempt++) {
    foreach ($top in $desktop.FindAll($children, $id)) {
        $dialog = if ($top.Current.Name -ceq $title) { $top } else { $top.FindFirst($descendants, $dialogTitle) }
        if ($null -eq $dialog -or $dialog.Current.IsOffscreen) { continue }
        if ($Mode -eq 'absent') { throw "An already-seen native release dialog reopened for $ExpectedVersion." }
        if ($null -eq $dialog.FindFirst($descendants, $versionLabel)) { continue }
        $button = $dialog.FindAll($descendants, $accept) | Where-Object {
            $_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
                $_.Current.IsEnabled -and !$_.Current.IsOffscreen
        } | Select-Object -First 1
        if ($null -eq $button -or !$button.Current.IsEnabled -or $button.Current.IsOffscreen) { continue }
        $pattern = $null
        if ($button.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
            $pattern.Invoke()
        } else {
            # Native Win32 buttons do not always publish InvokePattern.
            # BM_CLICK is sent only to the exact owned, visible button.
            $handle = [IntPtr]$button.Current.NativeWindowHandle
            [uint32]$ownerId = 0
            if ($handle -eq [IntPtr]::Zero -or
                [DexerionNoticeNative]::GetWindowThreadProcessId($handle, [ref]$ownerId) -eq 0 -or
                $ownerId -ne $BrowserId) { continue }
            if (![DexerionNoticeNative]::PostMessage($handle, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)) { continue }
        }
        Write-Host "Used the installed browser's native Got it control for S$ExpectedVersion."
        exit 0
    }
    Start-Sleep -Milliseconds 300
}
if ($Mode -eq 'show') { throw "Could not locate the installed browser's native release dialog and Got it for S$ExpectedVersion." }
