'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const { execFileSync } = require('node:child_process');

const REPOSITORY = path.resolve(__dirname, '../../..');
const SHELL_FILE = 'code/code/src/renderer/shell.js';
const PACKAGED_SHELL = 'src/renderer/shell.html';
const PACKAGED_JS = 'src/renderer/shell.js';
const ORIGINAL = '265b498dbe7a2a1c154e532ab2d7f6eb5539ea62';
const PATCHED = '8984295b3e065ba2664bb1706452ccf0de610a91';
const ARM_NAMES = ['baseline', 'candidate'];
function payload() {
  // JSON stores checked lines so blank unified-diff context stays intact
  // without tracking trailing whitespace or depending on checkout EOL.
  const { version, lines } = JSON.parse(fs.readFileSync(path.join(__dirname, 'rail-title-shell.patch.json'), 'utf8'));
  assert(version === 1 && Array.isArray(lines) && lines.length <= 250 &&
    lines.every(line => typeof line === 'string' && !/[\r\n]/.test(line)), 'invalid shell payload encoding');
  return lines.join('\n') + '\n';
}
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const gitBlob = bytes => createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
const git = (cwd, args, input) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'core.eol=lf', ...args],
  { cwd, input, encoding: 'utf8', timeout: 120000, windowsHide: true }).trim();
const checkout = (root, arm) => path.join(root, arm);

function validatePayload(text) {
  const files = text.split(/\r?\n/).filter(line => line.startsWith('diff --git '));
  assert.deepEqual(files, ['diff --git a/' + SHELL_FILE + ' b/' + SHELL_FILE], 'payload touches a non-shell path');
  assert(text.split(/\r?\n/).includes('index ' + ORIGINAL + '..' + PATCHED + ' 100644'),
    'payload is not the reviewed before/after shell');
}
function checkOwnedRoot(dir, temp = process.env.RUNNER_TEMP) {
  assert(temp && path.isAbsolute(temp) && path.isAbsolute(dir) &&
    path.relative(path.resolve(temp), path.resolve(dir)) === 'dex-title-rail-ab',
  'measurement worktrees must be under the dedicated hosted runner temp path');
}
function verifySources({ repository = REPOSITORY, root, sourceSha }) {
  assert(/^[a-f0-9]{40}$/.test(sourceSha), 'exact checkout SHA missing');
  assert.equal(git(repository, ['rev-parse', 'HEAD']), sourceSha, 'dispatch checkout mismatch');
  assert.equal(git(repository, ['rev-parse', sourceSha + ':' + SHELL_FILE]), ORIGINAL,
    'dispatch shell differs from the reviewed prototype base');
  validatePayload(payload());
  for (const arm of ARM_NAMES) {
    const dir = checkout(root, arm);
    const expected = arm === 'baseline' ? '' : SHELL_FILE;
    assert.equal(git(dir, ['rev-parse', 'HEAD']), sourceSha, arm + ' is not exact dispatch HEAD');
    assert.equal(git(dir, ['diff', '--name-only', '--no-renames', 'HEAD', '--']), expected, arm + ' has unrelated source changes');
    assert.equal(git(dir, ['diff', '--name-only', '--cached', '--no-renames', '--']), expected, arm + ' has unrelated staged changes');
    assert.equal(git(dir, ['diff', '--name-only', '--']), '', arm + ' has unstaged changes');
    assert.equal(gitBlob(fs.readFileSync(path.join(dir, SHELL_FILE))), arm === 'baseline' ? ORIGINAL : PATCHED,
      arm + ' shell bytes are not exact');
  }
  return { sourceSha, baselineShellBlob: ORIGINAL, candidateShellBlob: PATCHED,
    payloadSha256: digest(payload()) };
}
function prepareWorktrees({ repository = REPOSITORY, root, sourceSha }) {
  assert(/^[a-f0-9]{40}$/.test(sourceSha), 'exact checkout SHA missing');
  assert.equal(git(repository, ['rev-parse', 'HEAD']), sourceSha, 'dispatch checkout mismatch');
  assert.equal(git(repository, ['rev-parse', sourceSha + ':' + SHELL_FILE]), ORIGINAL,
    'dispatch shell differs from the reviewed prototype base');
  validatePayload(payload());
  // Must not overwrite or delete any pre-existing directory, even on failure.
  fs.mkdirSync(root);
  for (const arm of ARM_NAMES) git(repository, ['worktree', 'add', '--detach', checkout(root, arm), sourceSha]);
  const target = checkout(root, 'candidate');
  git(target, ['apply', '--index', '--check', '-'], payload());
  git(target, ['apply', '--index', '-'], payload());
  git(target, ['diff', '--cached', '--check']);
  return verifySources({ repository, root, sourceSha });
}
function pathsFor(root, arm) {
  assert(ARM_NAMES.includes(arm), 'unknown app arm');
  const dir = path.join(root, 'dist-' + arm, 'win-unpacked');
  const archive = path.join(dir, 'resources', 'app.asar');
  return { dir, archive, exe: path.join(dir, 'Dexerion.exe'), shell: path.join(archive, PACKAGED_SHELL) };
}

function archiveRows(asar, archive) {
  const rows = new Map();
  for (const entry of asar.listPackage(archive)) {
    const portable = entry.replace(/\\/g, '/').replace(/^\/+/, '');
    assert(portable && portable.split('/').every(part => part && part !== '..' && part !== '.') && !rows.has(portable),
      'archive entry is ambiguous');
    const key = portable.split('/').join(path.sep);
    const info = asar.statFile(archive, key, false);
    rows.set(portable, info.files ? { type: 'dir' } : info.link ? { type: 'link', to: info.link }
      : { type: 'file', sha256: digest(asar.extractFile(archive, key)), unpacked: Boolean(info.unpacked),
        executable: Boolean(info.executable), integrity: info.integrity ?? null });
  }
  return rows;
}
function compareArchiveRows(a, b) {
  const diagnostic = /(?:^|\/)(?:title-rail-app-ab|rail-title-shell\.patch\.json|measure-app-ram\.cjs|test-app-ram\.cjs)(?:\/|$)/;
  assert(![...a.keys(), ...b.keys()].some(name => diagnostic.test(name)), 'diagnostic fixture appeared in the packaged app');
  assert.deepEqual([...a.keys()].sort(), [...b.keys()].sort(), 'packaged app file sets differ');
  for (const [file, row] of a) {
    const after = b.get(file);
    if (file === PACKAGED_JS) {
      assert(row.type === 'file' && after.type === 'file' &&
        row.unpacked === after.unpacked && row.executable === after.executable && row.sha256 !== after.sha256,
      'packaged shell payload is absent, unchanged, or has incompatible metadata');
    } else {
      assert.deepEqual(after, row, 'unrelated packaged app entry changed: ' + file);
    }
  }
  assert(a.has(PACKAGED_JS) && a.has(PACKAGED_SHELL), 'packaged shell missing');
}
// Electron Builder embeds the ASAR header hash in the PE INTEGRITY
// resource. Compare an in-memory digest with only that verified hash and
// the derived PE checksum normalized. Never modify or launch a rewritten exe.
function comparableWindowsExe(bytes, headerString, tools) {
  assert(typeof headerString === 'string' && headerString.length, 'invalid ASAR header bytes');
  const { NtExecutable, NtExecutableResource, calculateCheckSumForPE } = tools;
  const file = NtExecutable.from(bytes);
  const data = Buffer.from(bytes);
  const entries = NtExecutableResource.from(file).entries.filter(r => r.type === 'INTEGRITY' && r.id === 'ELECTRONASAR');
  assert.equal(entries.length, 1, 'expected one PE ASAR integrity resource');
  const resource = Buffer.from(entries[0].bin);
  const hash = digest(headerString);
  assert.deepEqual(JSON.parse(resource.toString()), [{ file: 'resources\\app.asar', alg: 'SHA256', value: hash }],
    'PE integrity resource disagrees with its own ASAR header');
  const where = data.indexOf(resource), second = data.indexOf(resource, where + 1);
  assert(where >= 0 && second < 0, 'PE integrity byte range is ambiguous');
  const hashOffset = resource.indexOf(hash);
  assert(hashOffset >= 0 && resource.indexOf(hash, hashOffset + 1) < 0, 'PE hash byte range is ambiguous');
  data.fill(0, where + hashOffset, where + hashOffset + hash.length);
  const checksumOffset = file.dosHeader.newHeaderAddress + 88;
  assert(checksumOffset > 0 && checksumOffset + 4 <= data.length && checksumOffset < where, 'invalid PE checksum field');
  const checksum = data.readUInt32LE(checksumOffset);
  if (checksum) {
    const originalBytes = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    assert.equal(calculateCheckSumForPE(originalBytes, false), checksum, 'original PE checksum is invalid');
    data.writeUInt32LE(0, checksumOffset);
  }
  return { sha256: digest(data), checksumPresent: Boolean(checksum) };
}
function canonicalUnpackedRuntime(dir, header, tools) {
  const rows = new Map();
  function scan(parent, prefix = '') {
    for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
      const key = prefix + entry.name;
      const entryPath = path.join(parent, entry.name);
      if (key === 'resources/app.asar') continue; // Fully compared inside archive.
      if (entry.isDirectory()) scan(entryPath, key + '/');
      else {
        assert(entry.isFile(), 'unexpected non-file in unpacked Windows runtime: ' + key);
        const bytes = fs.readFileSync(entryPath);
        rows.set(key, key === 'Dexerion.exe' ? comparableWindowsExe(bytes, header, tools) : digest(bytes));
      }
    }
  }
  scan(dir);
  return Object.fromEntries([...rows.entries()].sort(([a], [b]) => a.localeCompare(b)));
}
function verifyPackages(root, sources) {
  const requireBuild = createRequire(path.join(checkout(root, 'baseline'), 'code', 'build', 'package.json'));
  const asar = requireBuild('@electron/asar');
  const tools = { ...requireBuild('resedit'), calculateCheckSumForPE: requireBuild('pe-library').calculateCheckSumForPE };
  const byArm = Object.fromEntries(ARM_NAMES.map(arm => [arm, pathsFor(root, arm)]));
  const a = byArm.baseline, b = byArm.candidate;
  const rowsA = archiveRows(asar, a.archive), rowsB = archiveRows(asar, b.archive);
  compareArchiveRows(rowsA, rowsB);
  // This checks exe, dependency DLLs, and any unpacked third-party assets.
  const runtime = canonicalUnpackedRuntime(a.dir, asar.getRawHeader(a.archive).headerString, tools);
  assert.deepEqual(runtime, canonicalUnpackedRuntime(b.dir, asar.getRawHeader(b.archive).headerString, tools),
    'unrelated unpacked Windows runtime files changed');
  for (const [arm, item] of Object.entries(byArm)) {
    const bytes = asar.extractFile(item.archive, PACKAGED_JS.split('/').join(path.sep));
    assert.equal(gitBlob(bytes), arm === 'baseline' ? sources.baselineShellBlob : sources.candidateShellBlob,
      arm + ' packaged shell bytes do not match the approved source');
  }
  const { version } = JSON.parse(asar.extractFile(a.archive, 'package.json').toString());
  assert(/^\d+\.\d+\.\d+$/.test(version), 'invalid exact package version');
  const provenance = { ...sources, version, appFilesChecked: rowsA.size, runtimeFilesChecked: Object.keys(runtime).length,
    arms: Object.fromEntries(ARM_NAMES.map(arm => [arm, {
      asarSha256: digest(fs.readFileSync(byArm[arm].archive)), exeSha256: digest(fs.readFileSync(byArm[arm].exe)),
    }])) };
  return { byArm, provenance, requireBuild };
}

function requireHosted() {
  const env = process.env;
  assert(process.platform === 'win32' && env.RUNNER_OS === 'Windows' && env.GITHUB_ACTIONS === 'true' &&
    env.GITHUB_REF === 'refs/heads/beta' && /^[a-f0-9]{40}$/.test(env.GITHUB_SHA || '') &&
    !env.DEX_BUILD_DIR && !env.DEX_AI_TEST && !env.MEASURE_CURRENT_CPU_RAM && !env.MEASURE_TITLE_CONTROL,
  'only the separate packaged app-vs-app diagnostic may run on hosted Windows Beta');
  return env.GITHUB_SHA;
}
if (require.main === module) {
  try {
    const sourceSha = requireHosted();
    const [root, extra] = process.argv.slice(2);
    assert(root && !extra);
    checkOwnedRoot(root);
    console.log('Prepared exact baseline and candidate sources:', JSON.stringify(prepareWorktrees({ root, sourceSha })));
  } catch (e) { console.error(String(e.message).split('\n')[0]); process.exitCode = 1; }
}

module.exports = { REPOSITORY, SHELL_FILE, ORIGINAL, PATCHED, ARM_NAMES, gitBlob, digest, payload, validatePayload,
  checkOwnedRoot, prepareWorktrees, verifySources, verifyPackages, compareArchiveRows, comparableWindowsExe, requireHosted };
