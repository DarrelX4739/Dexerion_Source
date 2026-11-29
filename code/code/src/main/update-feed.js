'use strict';
// This module is intentionally independent of Electron. Only the main process
// may hand the verified installer to the native setup.
const { createHash, createPublicKey, verify } = require('node:crypto');
const { createWriteStream } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const REPO = 'DarrelX4739/Dexerion_Source';
const RELEASES = 'https://github.com/' + REPO + '/releases';
const MANIFEST = 'dexerion-update.json';
const MAX_MANIFEST = 16 * 1024;
const MAX_INSTALLER = 1024 * 1024 * 1024;
const DAY = 86400 * 1000;
const FILES = Object.freeze({ 'win32-x64': 'Dexerion-Setup-Branded.exe', 'linux-x64': 'Dexerion-Setup-Linux-x64.run' });
const ALLOWED_ASSET_HOSTS = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const int = n => Number.isSafeInteger(n) && n > 0;
const sha = (s, size) => typeof s === 'string' && s.length === size && /^[0-9a-f]+$/.test(s);
const releaseTag = (build, source) => 'dexerion-build-' + build + '-' + source.slice(0, 12);

// Signed release versions are a bounded numeric SemVer core, not a product
// name or OS build identifier. No coercion, suffixes or ambiguous spelling.
function parseReleaseVersion(version) {
  if (typeof version !== 'string' || !/^(?:0|[1-9][0-9]{0,15})(?:\.(?:0|[1-9][0-9]{0,15})){2}$(?![\s\S])/.test(version)) return null;
  const parts = version.split('.').map(Number);
  return parts.every(Number.isSafeInteger) ? parts : null;
}

function readBuildInfo(raw) {
  if (!raw || !int(raw.build) || !sha(raw.source, 40) || typeof raw.publicKey !== 'string' ||
      raw.publicKey.length > 256) return null;
  if (Object.hasOwn(raw, 'version') && !parseReleaseVersion(raw.version)) return null;
  try {
    if (!raw.publicKey.startsWith('-----BEGIN PUBLIC KEY-----')) return null;
    const key = createPublicKey(raw.publicKey);
    if (key.asymmetricKeyType !== 'ed25519') return null;
    return { build: raw.build, source: raw.source, key,
      ...(Object.hasOwn(raw, 'version') ? { version: raw.version } : {}) };
  } catch { return null; }
}

function selectUpdate(envelope, local, platform, now = Date.now()) {
  if (!local || !Object.hasOwn(FILES, platform)) throw Error('Updates are not configured for this build.');
  if (!envelope || typeof envelope.payload !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(envelope.payload) ||
      typeof envelope.signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(envelope.signature)) throw Error('Invalid update metadata.');
  const bytes = Buffer.from(envelope.payload, 'base64');
  if (bytes.length > MAX_MANIFEST || !verify(null, bytes, local.key, Buffer.from(envelope.signature, 'base64'))) {
    throw Error('The update signature did not match Dexerion’s release key.');
  }
  const m = JSON.parse(bytes.toString('utf8'));
  if (!m || m.schema !== 1 || m.channel !== 'stable' || !int(m.build) || !sha(m.source, 40) ||
      m.tag !== releaseTag(m.build, m.source) || !int(m.issuedAt) || !int(m.expiresAt) ||
      m.issuedAt > now + 300000 || m.expiresAt <= now || m.expiresAt <= m.issuedAt ||
      m.expiresAt - m.issuedAt > 90 * DAY) throw Error('The update metadata is invalid or no longer current.');
  const current = Object.hasOwn(local, 'version') ? parseReleaseVersion(local.version) : undefined;
  const candidate = Object.hasOwn(m, 'version') ? parseReleaseVersion(m.version) : undefined;
  if (current === null || candidate === null) throw Error('The update release version is invalid.');
  if (m.build <= local.build || m.source === local.source) return null;
  // Legacy identity/envelope pairs retain their existing behavior. Once a
  // versioned build is installed, a newer build alone is not enough: it must
  // also carry an explicitly signed, strictly newer release version.
  if (current) {
    if (!candidate) throw Error('The signed update is missing its release version.');
    const changed = candidate.findIndex((part, index) => part !== current[index]);
    if (changed === -1 || candidate[changed] < current[changed]) return null;
  }
  const asset = m.assets?.[platform];
  if (!asset || asset.name !== FILES[platform] || !sha(asset.sha256, 64) ||
      !int(asset.size) || asset.size > MAX_INSTALLER) throw Error('There is no valid installer for this platform.');
  return Object.freeze({ build: m.build, source: m.source, sha256: asset.sha256, size: asset.size,
    ...(candidate ? { version: m.version } : {}),
    name: FILES[platform], expiresAt: m.expiresAt, url: RELEASES + '/download/' + m.tag + '/' + FILES[platform] });
}

function trustedLocation(value) {
  const loc = new URL(value);
  return loc.protocol === 'https:' && !loc.username && !loc.password && !loc.port && !loc.hash &&
    (ALLOWED_ASSET_HOSTS.has(loc.hostname) ||
      (loc.hostname === 'github.com' && loc.pathname.startsWith('/' + REPO + '/releases/')));
}

async function releaseResponse(value, { fetchImpl = globalThis.fetch, signal } = {}) {
  for (let i = 0; i < 5; i++) {
    if (!trustedLocation(value)) throw Error('The update server redirected outside GitHub Releases.');
    const response = await fetchImpl(value, { redirect: 'manual', signal, headers: { 'Accept-Encoding': 'identity' } });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      const next = response.headers.get('location');
      if (!next) throw Error('Invalid update redirect.');
      value = new URL(next, value).href;
    } else return response;
  }
  throw Error('Too many update redirects.');
}

async function checkRelease(local, platform, fetchImpl) {
  const res = await releaseResponse(RELEASES + '/latest/download/' + MANIFEST,
    { fetchImpl, signal: AbortSignal.timeout(12000) });
  if (res.status === 404) { await res.body?.cancel(); throw Error('No signed update channel has been published yet.'); }
  if (!res.ok || !res.body) { await res.body?.cancel(); throw Error('Dexerion could not reach the update service.'); }
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > MAX_MANIFEST) throw Error('Update metadata is too large.');
    chunks.push(chunk);
  }
  return selectUpdate(JSON.parse(Buffer.concat(chunks).toString('utf8')), local, platform);
}

async function downloadInstaller(update, tempBase, fetchImpl, { signal, onProgress } = {}) {
  if (Date.now() >= update.expiresAt) throw Error('The update expired. Check for updates again.');
  signal?.throwIfAborted();
  const dir = await fs.mkdtemp(path.join(tempBase, 'dexerion-update-'));
  const file = path.join(dir, update.name);
  try {
    const deadline = AbortSignal.timeout(600000);
    const transfer = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const res = await releaseResponse(update.url, { fetchImpl, signal: transfer });
    if (!res.ok || !res.body) { await res.body?.cancel(); throw Error('Dexerion could not download the update.'); }
    const hash = createHash('sha256');
    let size = 0;
    const verifier = new Transform({
      transform(chunk, _encoding, done) {
        size += chunk.length;
        if (size > update.size) return done(Error('The installer is larger than the signed size.'));
        hash.update(chunk);
        onProgress?.(size / update.size);
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body), verifier,
      createWriteStream(file, { flags: 'wx', mode: 0o700 }), { signal: transfer });
    transfer.throwIfAborted();
    if (Date.now() >= update.expiresAt) throw Error('The signed update expired during download.');
    if (size !== update.size || hash.digest('hex') !== update.sha256) throw Error('The installer did not match the signed update.');
    return { file, dir };
  } catch (err) {
    await fs.rm(dir, { force: true, recursive: true }).catch(() => {});
    throw err;
  }
}

module.exports = { FILES, DAY, MANIFEST, releaseTag, parseReleaseVersion, readBuildInfo, selectUpdate, trustedLocation, checkRelease, downloadInstaller };
