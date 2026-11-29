'use strict';

// Use only the SDK SignTool with a provider-backed key already installed in
// the job user's Windows My store. No loose keys, implicit certificate search,
// or software fallback. This hook is loaded only for an explicit release build.
const { spawnSync } = require('node:child_process');
const { realpathSync, statSync } = require('node:fs');
const path = require('node:path');

function settings(env) {
  const tool = env.DEX_WINDOWS_SIGNTOOL || '';
  const thumbprint = env.DEX_WINDOWS_SIGNING_THUMBPRINT || '';
  const timestamp = env.DEX_WINDOWS_TIMESTAMP_URL || '';
  let parsed;
  try { parsed = new URL(timestamp); } catch {}
  if (!/^[A-Za-z]:[\\/]/.test(tool) || path.win32.basename(tool).toLowerCase() !== 'signtool.exe' ||
      !/^[a-f0-9]{40}$/i.test(thumbprint) || !parsed ||
      !['https:', 'http:'].includes(parsed.protocol) || !parsed.hostname ||
      parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('Configure an absolute SDK SignTool path, signing certificate thumbprint and trusted RFC 3161 timestamp URL.');
  }
  return { tool, thumbprint, timestamp };
}

function builderConfig(base, output) {
  if (base.win.azureSignOptions || base.win.signExecutable === false || base.win.signAndEditExecutable === false) {
    throw new Error('Release signing requires the Windows SignTool build path.');
  }
  return {
    ...base,
    directories: { ...base.directories, output },
    forceCodeSigning: true,
    win: {
      ...base.win,
      signtoolOptions: {
        sign: __filename,
        signingHashAlgorithms: ['sha256'],
      },
    },
  };
}

function signArgs({ thumbprint, timestamp }, file) {
  // /sha1 selects a certificate by its Windows store identifier; both the
  // file digest (/fd) and RFC 3161 timestamp digest (/td) use SHA-256.
  return ['sign', '/s', 'My', '/sha1', thumbprint, '/fd', 'SHA256', '/tr', timestamp, '/td', 'SHA256', file];
}

function signReleaseFile(file) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Release signing requires x64 Windows.');
  const config = settings(process.env);
  const root = realpathSync(process.env.DEX_WINDOWS_SIGN_ROOT);
  const target = realpathSync(file);
  const relative = path.relative(root, target);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) ||
      path.isAbsolute(relative) || path.extname(target).toLowerCase() !== '.exe' || !statSync(target).isFile()) {
    throw new Error('Release signing is limited to executable files in this build output.');
  }
  for (const args of [signArgs(config, target), ['verify', '/pa', '/tw', target]]) {
    const result = spawnSync(config.tool, args, { shell: false, stdio: 'inherit', windowsHide: true });
    if (result.error || result.status !== 0) throw new Error('SignTool ' + args[0] + ' failed for ' + path.basename(target) + '.');
  }
}

function sign(task) {
  if (task.hash !== 'sha256' || task.isNest) throw new Error('Expected a single SHA-256 Authenticode signature.');
  signReleaseFile(task.path);
}

module.exports = { settings, builderConfig, signArgs, sign, signReleaseFile };
