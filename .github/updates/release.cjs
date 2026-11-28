'use strict';
// Only the public key enters build jobs. The protected publisher signs after
// BOTH native artifacts pass; no secrets are needed for branch validation.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { FILES, DAY, MANIFEST, releaseTag, readBuildInfo, selectUpdate } =
  require('../../code/code/src/main/update-feed');

function identity(runNumber, matrixIndex, source, publicKey) {
  const run = Number(runNumber), index = Number(matrixIndex);
  if (!Number.isSafeInteger(run) || run < 1 || !Number.isSafeInteger(index) || index < 0 || index >= 256 ||
      !/^[0-9a-f]{40}$/.test(source)) throw Error('Invalid Actions build identity.');
  const build = run * 256 + index;
  if (!Number.isSafeInteger(build)) throw Error('Invalid build number.');
  if (publicKey && (!/^-----BEGIN PUBLIC KEY-----/.test(publicKey) || !readBuildInfo({ build, source, publicKey }))) {
    throw Error('Invalid public update key: expected Ed25519 SubjectPublicKeyInfo PEM.');
  }
  // Missing trust configuration intentionally produces an update-disabled build.
  return { build, source, publicKey: publicKey || null };
}

async function artifact(dir, filename) {
  const file = path.join(dir, filename);
  const stat = await fsp.lstat(file);
  if (!stat.isFile() || stat.size <= 0 || stat.size > 1024 ** 3) throw Error('Invalid installer: ' + filename);
  const hash = crypto.createHash('sha256');
  for await (const bytes of fs.createReadStream(file)) hash.update(bytes);
  return { name: filename, size: stat.size, sha256: hash.digest('hex') };
}

async function signedRelease({ dir, publicKey, privateKey, run, index, source, now = Date.now() }) {
  const info = identity(run, index, source, publicKey);
  const key = crypto.createPrivateKey(privateKey);
  if (!info.publicKey || key.asymmetricKeyType !== 'ed25519' ||
      !crypto.createPublicKey(key).equals(crypto.createPublicKey(publicKey))) {
    throw Error('The signing key must match the key embedded in the installers.');
  }
  const assets = Object.fromEntries(await Promise.all(Object.entries(FILES).map(async ([os, name]) =>
    [os, await artifact(dir, name)])));
  const tag = releaseTag(info.build, source);
  const payload = Buffer.from(JSON.stringify({ schema: 1, channel: 'stable', build: info.build,
    source, tag, issuedAt: now, expiresAt: now + 90 * DAY, assets }));
  const envelope = { payload: payload.toString('base64'), signature: crypto.sign(null, payload, key).toString('base64') };
  // Exercise the production verifier on each artifact before admitting it.
  for (const os of Object.keys(FILES)) {
    const candidate = selectUpdate(envelope, { ...readBuildInfo(info), build: 0, source: '' }, os, now);
    if (!candidate || candidate.sha256 !== assets[os].sha256) throw Error('Release admission failed.');
  }
  return { tag, envelope };
}

async function cli() {
  const [, , command, arg] = process.argv;
  const e = process.env;
  const info = identity(e.GITHUB_RUN_NUMBER, e.DEX_MATRIX_INDEX, e.DEX_SOURCE_SHA, e.DEX_PUBLIC_KEY);
  if (command === 'stamp') {
    await fsp.writeFile(arg, JSON.stringify(info) + '\n', { flag: 'wx' });
    console.log('Stamped build ' + info.build + (info.publicKey ? ' (signed channel)' : ' (no update trust configured)'));
  } else if (command === 'sign') {
    const { tag, envelope } = await signedRelease({ dir: arg, publicKey: info.publicKey, privateKey: e.DEX_PRIVATE_KEY,
      run: e.GITHUB_RUN_NUMBER, index: e.DEX_MATRIX_INDEX, source: e.DEX_SOURCE_SHA });
    await fsp.writeFile(path.join(arg, MANIFEST), JSON.stringify(envelope) + '\n', { flag: 'wx' });
    if (e.GITHUB_OUTPUT) await fsp.appendFile(e.GITHUB_OUTPUT, 'tag=' + tag + '\n');
  } else throw Error('Expected stamp or sign.');
}

if (require.main === module) cli().catch(err => { console.error(err.message); process.exitCode = 1; });
module.exports = { identity, signedRelease };
