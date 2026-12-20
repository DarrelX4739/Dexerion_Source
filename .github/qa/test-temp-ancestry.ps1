# Exercise just the workflow's directory traversal. No runner emulation or package launch.
$ErrorActionPreference = 'Stop'
$workflow = Join-Path $PSScriptRoot '../workflows/dexerion-qa-preflight.yml'
$lines = Get-Content -LiteralPath $workflow
$start = [array]::IndexOf($lines.Trim(), '$ancestor = Get-Item -LiteralPath $tempParent -ErrorAction Stop')
$end = [array]::IndexOf($lines.Trim(), '$stageName = ''temp-collision''')
if ($start -lt 0 -or $end -le $start) { throw 'Cannot locate the temp ancestry check' }
$probe = [scriptblock]::Create(($lines[$start..($end - 1)] -join "`n"))
$root = Join-Path ([IO.Path]::GetTempPath()) ('dex-ancestry-' + [guid]::NewGuid().ToString('N'))
$nested = Join-Path $root 'ordinary directory'
$file = Join-Path $nested 'fixture.txt'
try {
    [void][IO.Directory]::CreateDirectory($nested)
    [IO.File]::WriteAllText($file, 'fixture')
    foreach ($tempParent in @($nested, $root, [IO.Path]::GetPathRoot($root))) {
        & $probe
    }
    Write-Output 'PASS nested directory, parent and filesystem root'
    $tempParent = $file
    try {
        & $probe
        throw 'File accepted as a directory'
    } catch {
        if ($_.Exception.Message -cne 'TEMP_ANCESTRY') { throw }
    }
    Write-Output 'PASS ordinary file rejected as a directory'
} finally {
    if ([IO.File]::Exists($file)) { [IO.File]::Delete($file) }
    if ([IO.Directory]::Exists($nested)) { [IO.Directory]::Delete($nested) }
    if ([IO.Directory]::Exists($root)) { [IO.Directory]::Delete($root) }
}
