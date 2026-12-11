# Test-host-only OEM identity from fixed installed server image locations.
function Read-OemImage {
  param([Parameter(Mandatory)][ValidateSet('chrome', 'edge')][string] $Role)
  if ($Role -ceq 'chrome') {
    $relative = 'Google/Chrome/Application/chrome.exe'
    $expectedName = 'Google Chrome'
    $publisher = 'Google LLC'
  } else {
    $relative = 'Microsoft/Edge/Application/msedge.exe'
    $expectedName = 'Microsoft Edge'
    $publisher = 'Microsoft Corporation'
  }
  $roots = @($env:ProgramFiles, ${env:ProgramFiles(x86)}) | Where-Object { $_ }
  $found = @($roots | ForEach-Object { Join-Path $_ $relative } |
    Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -Unique)
  if ($found.Count -ne 1) { throw 'missing_or_ambiguous_image' }
  $f = Get-Item -LiteralPath $found[0] -ErrorAction Stop
  $candidate = $f
  while ($null -ne $candidate) {
    if ($candidate.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'reparse_point_image' }
    if ($candidate -is [IO.FileInfo]) { $candidate = $candidate.Directory }
    else { $candidate = $candidate.Parent }
  }
  $version = $f.VersionInfo.ProductVersion
  if ($f.VersionInfo.ProductName -cne $expectedName -or $version -cnotmatch '^\d{1,6}(\.\d{1,6}){3}$') { throw 'unexpected_product_identity' }
  $sig = Get-AuthenticodeSignature -LiteralPath $f.FullName -ErrorAction Stop
  if ($sig.Status -ne [System.Management.Automation.SignatureStatus]::Valid -or
      $null -eq $sig.SignerCertificate -or
      $sig.SignerCertificate.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false) -cne $publisher) {
    throw 'unverified_publisher'
  }
  return @{ Path = $f.FullName; Version = $version; Sha = (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash.ToLowerInvariant() }
}
