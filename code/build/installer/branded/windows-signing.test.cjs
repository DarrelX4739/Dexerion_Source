'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { settings, builderConfig, signArgs, sign } = require('./windows-signing.cjs');

const env = {
  DEX_WINDOWS_SIGNTOOL: 'C:\\Program Files (x86)\\Windows Kits\\10\\bin\\10.0.26100.0\\x64\\signtool.exe',
  DEX_WINDOWS_SIGNING_THUMBPRINT: 'a'.repeat(40),
  DEX_WINDOWS_TIMESTAMP_URL: 'https://timestamp.example.test/rfc3161',
};
test('SDK signing selects one certificate and requests SHA-256 file and timestamp digests', () => {
  const executable = 'C:\\Build Files\\Dexerion-Setup-Branded.exe';
  const config = settings(env);
  assert.equal(config.tool, env.DEX_WINDOWS_SIGNTOOL);
  assert.deepEqual(signArgs(config, executable), [
    'sign', '/s', 'My', '/sha1', env.DEX_WINDOWS_SIGNING_THUMBPRINT, '/fd', 'SHA256',
    '/tr', env.DEX_WINDOWS_TIMESTAMP_URL, '/td', 'SHA256', executable,
  ]);
});

test('missing, implicit, malformed or credential-bearing settings fail closed without touching a key', () => {
  assert.throws(() => settings({}), /Configure/);
  for (const partial of [
    { DEX_WINDOWS_SIGNTOOL: 'signtool.exe' },
    { DEX_WINDOWS_SIGNTOOL: 'C:\\arbitrary\\shell.exe' },
    { DEX_WINDOWS_SIGNING_THUMBPRINT: 'a'.repeat(64) },
    { DEX_WINDOWS_TIMESTAMP_URL: 'file://arbitrary' },
    { DEX_WINDOWS_TIMESTAMP_URL: 'https://user:password@example.test/' },
    { DEX_WINDOWS_TIMESTAMP_URL: 'https://example.test/?key=secret' },
  ]) assert.throws(() => settings({ ...env, ...partial }), /Configure/);
  assert.throws(() => sign({ hash: 'sha1' }), /single SHA-256/);
  assert.throws(() => sign({ hash: 'sha256', isNest: true }), /single SHA-256/);
});

test('release builder requires signing, wires its actual hook to SHA-256 and leaves the standard configuration unchanged', () => {
  const base = require('../../electron-builder.json');
  const snapshot = structuredClone(base);
  const output = 'C:/build output/';
  const release = builderConfig(base, output);
  assert.equal(release.forceCodeSigning, true);
  assert.equal(release.directories.output, output);
  assert.deepEqual(release.win.target, base.win.target);
  assert.equal(require(release.win.signtoolOptions.sign).sign, sign);
  assert.deepEqual(release.win.signtoolOptions.signingHashAlgorithms, ['sha256']);
  assert.deepEqual(base, snapshot);
  assert.throws(() => builderConfig({win:{signExecutable:false}}, output), /requires the Windows SignTool/);
});
