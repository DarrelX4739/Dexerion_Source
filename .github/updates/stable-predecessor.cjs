'use strict';
// Release-operator admission check, not client update selection. Authentic
// expired metadata still supplies the rollback floor to a future publisher.
const fs = require('node:fs/promises');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { FILES, MANIFEST, parseReleaseVersion, readBuildInfo, releaseTag, selectUpdate } =
  require('../../code/code/src/main/update-feed');
const MAX_MANIFEST = 16 * 1024;
const LEGACY = Object.freeze({
  id: 458563878,
  tag: 'v1.0.0',
  assetId: 792869253,
  assetName: 'Main_Exe_Dexerion.exe',
  digest: 'sha256:e49c14960001060befe5cf427d7c603d35667a1e1700cb11c02e2f0ba8e49534',
});
const exactTag = /^dexerion-build-[1-9][0-9]*-[a-f0-9]{12}$/;
const hexHash = /^sha256:[a-f0-9]{64}$/;
function legacy(latest) {
  const list = latest?.assets;
  return latest?.id === LEGACY.id && latest.tag_name === LEGACY.tag &&
    latest.draft === false && latest.prerelease === false &&
    Array.isArray(list) && list.length === 1 && list[0]?.id === LEGACY.assetId &&
    list[0].name === LEGACY.assetName && list[0].digest === LEGACY.digest;
}
function named(latest, name) {
  const matches = Array.isArray(latest.assets) ? latest.assets.filter(a => a?.name === name) : [];
  assert(matches.length === 1, 'Latest release needs exactly one ' + name + '.');
  const asset = matches[0];
  assert(hexHash.test(asset.digest) && Number.isSafeInteger(asset.size) && asset.size > 0,
    'Latest release asset has no verified size and digest: ' + name + '.');
  return asset;
}
function checkManifestAvailability(latest) {
  assert(latest && latest.draft === false && latest.prerelease === false && Number.isSafeInteger(latest.id) &&
    latest.id > 0 && exactTag.test(latest.tag_name), 'Unexpected GitHub Latest release (not the known legacy baseline or a signed stable release).');
  const manifest = named(latest, MANIFEST);
  assert(manifest.size <= MAX_MANIFEST, 'Latest release metadata is too large.');
  return manifest;
}
function verifyPredecessor({ latest, manifest, candidate, bootstrap, priorSignedRelease, now = Date.now() }) {
  const next = readBuildInfo(candidate);
  assert(next && parseReleaseVersion(next.version), 'Invalid stable candidate identity.');
  if (legacy(latest)) {
    assert(bootstrap === true && priorSignedRelease === false,
      'The first signed S1 release needs explicit legacy bootstrap approval and no previously published signed channel.');
    assert(next.version === '1.0.0', 'A legacy bootstrap may only enroll version 1.0.0.');
    return 'Approved first signed S1 release from the pinned legacy baseline.';
  }
  const digest = checkManifestAvailability(latest);
  assert(Buffer.isBuffer(manifest) && manifest.length === digest.size &&
    'sha256:' + createHash('sha256').update(manifest).digest('hex') === digest.digest,
    'Latest metadata bytes did not match the release asset.');
  const envelope = JSON.parse(manifest.toString('utf8'));
  const draft = JSON.parse(Buffer.from(envelope.payload, 'base64').toString('utf8'));
  // Try validity at its own issue time only after bounding that time to the
  // actual present. selectUpdate still validates the signature, issuance,
  // expiry duration, shape and both platform assets using the shipped rules.
  assert(Number.isSafeInteger(draft?.issuedAt) && draft.issuedAt > 0 && draft.issuedAt <= now + 300000,
    'Latest release has an invalid issue time.');
  let previous;
  for (const [platform, filename] of Object.entries(FILES)) {
    const update = selectUpdate(envelope, { key: next.key, build: 0, source: '' }, platform, draft.issuedAt);
    const asset = named(latest, filename);
    assert(update && releaseTag(update.build, update.source) === latest.tag_name,
      'Latest release tag does not match its authenticated metadata.');
    assert(update.size === asset.size && 'sha256:' + update.sha256 === asset.digest,
      'Latest release file does not match its authenticated metadata: ' + filename + '.');
    previous = update;
  }
  assert(parseReleaseVersion(previous.version), 'Latest signed release has no versioned rollback floor.');
  const before = parseReleaseVersion(previous.version);
  const after = parseReleaseVersion(next.version);
  const first = after.findIndex((n, i) => n !== before[i]);
  assert(next.build > previous.build && next.source !== previous.source && first >= 0 && after[first] > before[first],
    'Stable publication must strictly advance the signed build and package version of Latest.');
  return 'Verified authenticated Latest and a strictly newer stable candidate.';
}

async function cli() {
  const [mode, file, candidateFile, manifestFile, signedHistory] = process.argv.slice(2);
  const latest = JSON.parse(await fs.readFile(file, 'utf8'));
  if (mode === 'kind') {
    if (legacy(latest)) console.log('legacy');
    else { checkManifestAvailability(latest); console.log('signed'); }
    return;
  }
  if (mode !== 'check') throw Error('Expected kind or check.');
  const candidate = JSON.parse(await fs.readFile(candidateFile, 'utf8'));
  if (!legacy(latest)) {
    const stat = await fs.stat(manifestFile);
    if (stat.size > MAX_MANIFEST) throw Error('Latest release metadata is too large.');
  }
  console.log(verifyPredecessor({ latest, candidate, manifest: legacy(latest) ? null : await fs.readFile(manifestFile),
    bootstrap: process.env.DEX_ALLOW_S1_LEGACY_BOOTSTRAP === 'true',
    priorSignedRelease: signedHistory === 'false' ? false : true }));
}
if (require.main === module) cli().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { LEGACY, verifyPredecessor };
