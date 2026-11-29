'use strict';
// The native Windows build collects these observations with Get-AuthenticodeSignature
// from the three exact files checked by ci-build.ps1. The protected publisher
// requires the same observations in the same run's immutable artifact.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const HASH = /^[a-f0-9]{64}$/i;
const SURFACES = { setup: 'artifactSha256', installer: 'stockNsisSha256', browser: 'appExeSha256' };

function verify(provenance, setupHash, publisherPin) {
  assert(typeof publisherPin === 'string' && HASH.test(publisherPin), 'Configure the approved Windows publisher certificate SHA-256.');
  assert(typeof setupHash === 'string' && HASH.test(setupHash) && provenance.artifactSha256 === setupHash.toLowerCase(),
    'Final Windows installer hash does not match provenance.');
  for (const [surface, field] of Object.entries(SURFACES)) {
    const row = provenance.windowsSignatures?.[surface];
    assert(row && row.status === 'Valid' && row.type === 'Authenticode' && row.timestamped === true,
      'Missing or untrusted timestamped Windows signature: ' + surface);
    assert(typeof row.certificateSha256 === 'string' && HASH.test(row.certificateSha256) &&
      row.certificateSha256.toLowerCase() === publisherPin.toLowerCase(), 'Unexpected Windows publisher: ' + surface);
    assert(typeof row.fileSha256 === 'string' && HASH.test(row.fileSha256) &&
      row.fileSha256 === provenance[field], 'Windows signature checked different bytes: ' + surface);
  }
}
if (require.main === module) {
  try {
    const [file, setupHash] = process.argv.slice(2);
    // PowerShell 7 emits plain UTF-8, Windows PowerShell may prefix its UTF-8 JSON with a BOM.
    verify(JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')), setupHash, process.env.DEX_WINDOWS_PUBLISHER_SHA256);
    console.log('Verified expected Windows publisher and exact Setup, NSIS, and browser bytes.');
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = {verify};
