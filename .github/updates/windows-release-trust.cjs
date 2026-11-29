'use strict';
// The native Windows build collects these observations with Get-AuthenticodeSignature
// from the three exact files checked by ci-build.ps1. The protected publisher
// requires the same observations in the same run's immutable artifact.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const HASH = /^[a-f0-9]{64}$/i;
const COMMIT = /^[a-f0-9]{40}$/;
const SURFACES = { setup: 'artifactSha256', installer: 'stockNsisSha256', browser: 'appExeSha256' };

function verifyBytes(provenance, setupHash) {
  assert(typeof setupHash === 'string' && HASH.test(setupHash) && provenance.artifactSha256 === setupHash.toLowerCase(),
    'Final Windows installer hash does not match provenance.');
  for (const [surface, field] of Object.entries(SURFACES)) {
    const hash = provenance.windowsSignatures?.[surface]?.fileSha256;
    assert(typeof hash === 'string' && HASH.test(hash) && hash === provenance[field],
      'Windows signature checked different bytes: ' + surface);
  }
}

function verify(provenance, setupHash, publisherPin) {
  assert(typeof publisherPin === 'string' && HASH.test(publisherPin), 'Configure the approved Windows publisher certificate SHA-256.');
  for (const [surface, field] of Object.entries(SURFACES)) {
    const row = provenance.windowsSignatures?.[surface];
    assert(row && row.status === 'Valid' && row.type === 'Authenticode' && row.timestamped === true,
      'Missing or untrusted timestamped Windows signature: ' + surface);
    assert(typeof row.certificateSha256 === 'string' && HASH.test(row.certificateSha256) &&
      row.certificateSha256.toLowerCase() === publisherPin.toLowerCase(), 'Unexpected Windows publisher: ' + surface);
    assert(typeof row.fileSha256 === 'string' && HASH.test(row.fileSha256) &&
      row.fileSha256 === provenance[field], 'Windows signature checked different bytes: ' + surface);
  }
  verifyBytes(provenance, setupHash);
}

// This is artifact admission, not an alternative client trust mechanism:
// the publisher still issues an Ed25519 manifest over these exact bytes.
function admit(provenance, setupHash, { policy = '', publisherPin, source, size, lockHash } = {}) {
  if (policy === '' || policy === 'authenticode') return verify(provenance, setupHash, publisherPin);
  assert(policy === 'dexerion-manifest', 'Unknown Windows release policy.');
  assert(typeof source === 'string' && COMMIT.test(source) &&
    provenance.sourceCommit === source && provenance.toolingCommit === source,
  'Windows installer must be built with source and tooling from the reviewed commit.');
  assert(provenance.schemaVersion === 1 && provenance.platform === 'windows-x64' &&
    provenance.artifact === 'Dexerion-Setup-Branded.exe' &&
    Number.isSafeInteger(size) && size > 0 && provenance.artifactBytes === size,
  'Windows installer receipt has the wrong artifact identity or size.');
  assert(typeof lockHash === 'string' && HASH.test(lockHash) && provenance.lockSha256 === lockHash.toLowerCase(),
    'Windows dependency lock does not match the reviewed commit.');
  verifyBytes(provenance, setupHash);
  for (const surface of Object.keys(SURFACES)) {
    const row = provenance.windowsSignatures[surface];
    assert((row.status === 'NotSigned' && row.timestamped === false && row.certificateSha256 === null) ||
      (row.status === 'Valid' && typeof row.certificateSha256 === 'string' && HASH.test(row.certificateSha256)),
    'Windows reported an untrusted or inconsistent signature receipt: ' + surface);
  }
}
if (require.main === module) {
  try {
    const [file, setupHash, policy, source, size, lockHash] = process.argv.slice(2);
    // PowerShell 7 emits plain UTF-8, Windows PowerShell may prefix its UTF-8 JSON with a BOM.
    admit(JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')), setupHash,
      { policy, source, size: Number(size), lockHash, publisherPin: process.env.DEX_WINDOWS_PUBLISHER_SHA256 });
    console.log(policy === 'dexerion-manifest'
      ? 'Verified exact Setup, NSIS, and browser receipts for Dexerion manifest signing. No Windows publisher identity claimed.'
      : 'Verified expected Windows publisher and exact Setup, NSIS, and browser bytes.');
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = {verify, admit};
