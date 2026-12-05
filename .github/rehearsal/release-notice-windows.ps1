# Observe the owned installed browser for the former startup dialog.
[CmdletBinding()]
param([Parameter(Mandatory)][int]$BrowserId)
$ErrorActionPreference = 'Stop'
& node (Join-Path $PSScriptRoot 'hosted-ref.cjs')
if ($LASTEXITCODE -ne 0) { throw 'Expected a hosted, non-publishing update rehearsal branch.' }
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$element = [System.Windows.Automation.AutomationElement]
$scope = [System.Windows.Automation.TreeScope]
$owner = New-Object System.Windows.Automation.PropertyCondition -ArgumentList @($element::ProcessIdProperty, $BrowserId)
$title = 'What' + [char]0x2019 + 's New'
$name = New-Object System.Windows.Automation.PropertyCondition -ArgumentList @($element::NameProperty, $title)
for ($attempt = 0; $attempt -lt 15; $attempt++) {
    foreach ($top in $element::RootElement.FindAll($scope::Children, $owner)) {
        $dialog = if ($top.Current.Name -ceq $title) { $top } else { $top.FindFirst($scope::Descendants, $name) }
        if ($null -ne $dialog -and !$dialog.Current.IsOffscreen) { throw 'A native release notice appeared at startup.' }
    }
    Start-Sleep -Milliseconds 300
}
Write-Host 'No native release notice appeared in the installed browser.'
