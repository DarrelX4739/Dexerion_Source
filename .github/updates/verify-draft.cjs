'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const { FILES, MANIFEST, readBuildInfo, releaseTag, selectUpdate } = require('../../code/code/src/main/update-feed');
const { verifyWindowsDownloadAlias } = require('./windows-download-alias.cjs');

function verifyDraft(assets, bytes, stamp, now = Date.now()) {
  const info = readBuildInfo(stamp);
  assert(info?.version, 'Missing reviewed versioned update identity.');
  assert(Array.isArray(assets) && assets.length === Object.keys(FILES).length + 2,
    'Draft must contain only the two platform installers, the Windows alias and the signed manifest.');
  assert(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 16 * 1024, 'Unexpected manifest size.');
  const envelope = JSON.parse(bytes.toString('utf8'));
  function uploaded(name, size, digest) {
    const matches = assets.filter(row => row?.name === name);
    assert(matches.length === 1 && matches[0].state === 'uploaded' &&
      matches[0].size === size && matches[0].digest === digest, 'Draft upload did not match: ' + name);
  }
  uploaded(MANIFEST, bytes.length, 'sha256:' + createHash('sha256').update(bytes).digest('hex'));
  for (const platform of Object.keys(FILES)) {
    const update = selectUpdate(envelope, { key: info.key, build: 0, source: '' }, platform, now);
    assert(update && update.build === info.build && update.version === info.version && update.source === info.source,
      'Draft manifest does not describe the reviewed build.');
    const digest = 'sha256:' + update.sha256;
    uploaded(update.name, update.size, digest);
    if (platform === 'win32-x64') verifyWindowsDownloadAlias(assets, digest, update.size);
  }
  return releaseTag(info.build, info.source);
}

async function main() {
  const [receipt, manifest, stamp, tag] = process.argv.slice(2);
  const read = async file => JSON.parse(await fs.readFile(file, 'utf8'));
  const [assets, bytes, info] = await Promise.all([read(receipt), fs.readFile(manifest), read(stamp)]);
  assert.equal(verifyDraft(assets, bytes, info), tag, 'Draft tag does not match the reviewed build.');
  console.log('Verified both installers, the compatibility download and signed metadata before promotion.');
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { verifyDraft };
