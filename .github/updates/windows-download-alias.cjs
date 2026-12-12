'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { FILES } = require('../../code/code/src/main/update-feed');

const canonical = FILES['win32-x64'];
const alias = 'Main_Exe_Dexerion.exe';

function verifyWindowsDownloadAlias(assets, digest, size) {
  assert(Array.isArray(assets), 'Missing GitHub draft asset list.');
  assert(/^sha256:[a-f0-9]{64}$/.test(digest) && Number.isSafeInteger(size) && size > 0,
    'Missing verified local installer identity.');
  for (const name of [canonical, alias]) {
    const matches = assets.filter(a => a?.name === name);
    assert(matches.length === 1, 'Release draft needs exactly one ' + name + '.');
    const [asset] = matches;
    assert(asset.state === 'uploaded' && asset.size === size && asset.digest === digest,
      'Release draft has incorrect Windows download bytes: ' + name + '.');
  }
}

async function main() {
  const [installer, receipt] = process.argv.slice(2);
  const hash = createHash('sha256');
  for await (const bytes of fs.createReadStream(installer)) hash.update(bytes);
  const size = (await fs.promises.stat(installer)).size;
  const assets = JSON.parse(await fs.promises.readFile(receipt, 'utf8'));
  verifyWindowsDownloadAlias(assets, 'sha256:' + hash.digest('hex'), size);
  console.log('Verified both Windows download names point to identical installer bytes.');
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { verifyWindowsDownloadAlias };
