'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const afterPack = require('./after-pack.cjs');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dexerion packaging '));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const appOutDir = path.join(root, 'app with spaces');
  await fs.mkdir(path.join(appOutDir, 'resources'), { recursive: true });
  const original = '#!/usr/bin/env node\nconsole.log(JSON.stringify(process.argv.slice(2))); process.exit(Number(process.env.TEST_EXIT || 0));\n';
  const archive = Buffer.from('Application archive must remain byte-identical.');
  await fs.writeFile(path.join(appOutDir, 'dexerion'), original, { mode: 0o755 });
  await fs.writeFile(path.join(appOutDir, 'resources', 'app.asar'), archive);
  const context = { electronPlatformName: 'linux', targets: [], appOutDir, packager: { config: { linux: { executableName: 'dexerion' } } } };
  return { root, appOutDir, original, archive, context };
}

function launch(executable, env = {}, args = []) {
  return spawnSync(executable, args, {
    encoding: 'utf8',
    env: { ...process.env, DISPLAY: '', WAYLAND_DISPLAY: '', XDG_SESSION_TYPE: '', TEST_EXIT: '0', ...env },
  });
}

for (const [name, env, prefix] of [
  ['Kubuntu Wayland with XWayland', { DISPLAY: ':1', WAYLAND_DISPLAY: 'wayland-0', XDG_SESSION_TYPE: 'wayland' }, ['--ozone-platform=x11']],
  ['Wayland detected from session type', { DISPLAY: ':1', XDG_SESSION_TYPE: 'wayland' }, ['--ozone-platform=x11']],
  ['Wayland detected from socket name', { DISPLAY: ':1', WAYLAND_DISPLAY: 'wayland-0' }, ['--ozone-platform=x11']],
  ['native X11 session', { DISPLAY: ':0', XDG_SESSION_TYPE: 'x11' }, []],
  ['Wayland without XWayland', { WAYLAND_DISPLAY: 'wayland-0', XDG_SESSION_TYPE: 'wayland' }, []],
  ['session without display variables', {}, []],
]) {
  test(name, async t => {
    const f = await fixture(t);
    await afterPack(f.context);
    const args = ['--user-data-dir=/tmp/a profile', 'https://example.invalid/?q=a b&x=1', 'literal;$(not-a-command)'];
    const result = launch(path.join(f.appOutDir, 'dexerion'), env, args);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [...prefix, ...args]);
  });
}

for (const flags of [['--ozone-platform=wayland'], ['--ozone-platform', 'wayland'], ['--ozone-platform=auto']]) {
  test(`explicit backend is preserved: ${flags.join(' ')}`, async t => {
    const f = await fixture(t);
    await afterPack(f.context);
    const result = launch(path.join(f.appOutDir, 'dexerion'), { DISPLAY: ':1', WAYLAND_DISPLAY: 'wayland-0' }, flags);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), flags);
  });
}

for (const mode of [0o700, 0o755]) {
  test(`hook preserves application archive and native executable bytes and mode 0${mode.toString(8)}`, async t => {
    const f = await fixture(t);
    const entry = path.join(f.appOutDir, 'dexerion');
    const binary = path.join(f.appOutDir, 'dexerion-bin');
    await fs.chmod(entry, mode);
    assert.equal((await fs.stat(entry)).mode & 0o777, mode);

    await afterPack(f.context);
    assert.equal(await fs.readFile(binary, 'utf8'), f.original);
    assert.deepEqual(await fs.readFile(path.join(f.appOutDir, 'resources', 'app.asar')), f.archive);
    assert.equal((await fs.stat(entry)).mode & 0o777, 0o755);
    assert.equal((await fs.stat(binary)).mode & 0o777, mode);
  });
}

test('Debian-style executable symlinks resolve to the packaged binary', async t => {
  const f = await fixture(t);
  await afterPack(f.context);
  const link = path.join(f.root, 'dexerion-link');
  await fs.symlink(path.join(f.appOutDir, 'dexerion'), link);
  const result = launch(link, { DISPLAY: ':1', WAYLAND_DISPLAY: 'wayland-0' }, ['argument with spaces']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), ['--ozone-platform=x11', 'argument with spaces']);
});

test('native process exit status is propagated', async t => {
  const f = await fixture(t);
  await afterPack(f.context);
  assert.equal(launch(path.join(f.appOutDir, 'dexerion'), { TEST_EXIT: '37' }).status, 37);
});

for (const platform of ['win32', 'darwin']) {
  test(`${platform} packaging is untouched`, async t => {
    const f = await fixture(t);
    await afterPack({ ...f.context, electronPlatformName: platform });
    assert.equal(await fs.readFile(path.join(f.appOutDir, 'dexerion'), 'utf8'), f.original);
    await assert.rejects(fs.access(path.join(f.appOutDir, 'dexerion-bin')), { code: 'ENOENT' });
  });
}

test('hook rejects unexpected executable names', async t => {
  const f = await fixture(t);
  f.context.packager.config.linux.executableName = 'different';
  await assert.rejects(afterPack(f.context), /requires executableName/);
  assert.equal(await fs.readFile(path.join(f.appOutDir, 'dexerion'), 'utf8'), f.original);
});

test('hook refuses to overwrite an already-staged native binary', async t => {
  const f = await fixture(t);
  await afterPack(f.context);
  await assert.rejects(afterPack(f.context), /Refusing to overwrite/);
  assert.equal(await fs.readFile(path.join(f.appOutDir, 'dexerion-bin'), 'utf8'), f.original);
});

async function appImageFixture(t, user = 1000, namespaceStatus = 0) {
  const f = await fixture(t);
  f.context.targets = [{ name: 'appImage' }];
  await fs.writeFile(path.join(f.appOutDir, 'dexerion'),
    '#!/usr/bin/env node\nconsole.log(JSON.stringify({ args: process.argv.slice(2), appImage: process.env.APPIMAGE, dataDirs: process.env.XDG_DATA_DIRS, hint: process.env.DEXERION_INSTALLED_APPIMAGE }));\n',
    { mode: 0o755 });
  await afterPack(f.context);
  const tools = path.join(f.root, 'tools');
  await fs.mkdir(tools);
  // Only the namespace probe and account identity are fake. A script stands in
  // for the app so no test ever starts Chromium on an unsupported system.
  await fs.writeFile(path.join(tools, 'unshare'),
    `#!/bin/sh\n[ "$*" = "-Ur true" ] || exit 125\nexit ${namespaceStatus}\n`, { mode: 0o755 });
  await fs.writeFile(path.join(tools, 'id'), `#!/bin/sh\nprintf '%s\\n' "${user}"\n`, { mode: 0o755 });
  const run = (args = [], overrides = {}) => launch(path.join(f.appOutDir, 'AppRun'), {
    APPDIR: f.appOutDir, APPIMAGE: path.join(f.root, 'Dexerion.AppImage'), APPIMAGE_EXIT_AFTER_INSTALL: '',
    ELECTRON_DISABLE_SANDBOX: '', DEXERION_INSTALLED_APPIMAGE: '', PATH: tools + path.delimiter + process.env.PATH,
    XDG_DATA_DIRS: '/host-data', ...overrides,
  }, args);
  return { ...f, run, tools };
}

test('afterPack stages the AppImage-only launcher and does not change its original payload', async t => {
  const f = await appImageFixture(t);
  const installed = path.join(f.appOutDir, 'AppRun');
  assert.deepEqual(await fs.readFile(installed), await fs.readFile(path.join(__dirname, 'appimage-launcher.sh')));
  assert.deepEqual(await fs.readFile(path.join(f.appOutDir, 'resources', 'app.asar')), f.archive);
  assert.equal((await fs.stat(installed)).mode & 0o777, 0o755);
  const unpacked = await fixture(t);
  unpacked.context.targets = [{ name: 'deb' }, { name: 'dir' }];
  await afterPack(unpacked.context);
  await assert.rejects(fs.access(path.join(unpacked.appOutDir, 'AppRun')), { code: 'ENOENT' });
});

test('supported host preserves updater identity, URL/launch args and distro launcher behavior', async t => {
  const f = await appImageFixture(t);
  const args = ['--user-data-dir=/tmp/a profile', 'https://example.invalid/?q=a b&x=1'];
  const result = f.run(args, { DISPLAY: ':1', XDG_SESSION_TYPE: 'wayland' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    args: ['--ozone-platform=x11', ...args],
    appImage: path.join(f.root, 'Dexerion.AppImage'),
    dataDirs: f.appOutDir + '/usr/share/:/host-data:/usr/share/gnome:/usr/local/share/:/usr/share/',
  });
  const extracted = f.run(args, { APPDIR: '', APPIMAGE: '' });
  assert.equal(extracted.status, 0, extracted.stderr);
  assert.deepEqual(JSON.parse(extracted.stdout).args, args);
});

test('sandbox-unavailable AppImage hosts fail closed before launching the payload', async t => {
  const denied = await appImageFixture(t, 1000, 1);
  const root = await appImageFixture(t, 0);
  const minimal = path.join(denied.root, 'minimal');
  await fs.mkdir(minimal);
  await fs.copyFile(path.join(denied.tools, 'id'), path.join(minimal, 'id'));
  for (const result of [denied.run(), root.run(), denied.run([], { PATH: minimal })]) {
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /requires a non-root Linux desktop.*unprivileged user namespaces/);
  }
  const skip = denied.run([], { APPIMAGE_EXIT_AFTER_INSTALL: '1' });
  assert.equal(skip.status, 0);
  assert.equal(skip.stdout, '');
});

test('AppRun rejects sandbox-disabling inputs; Electron is never called', async t => {
  const f = await appImageFixture(t);
  const results = [
    f.run(['--no-sandbox']), f.run(['--no-sandbox=true']),
    f.run(['--disable-namespace-sandbox']), f.run(['--disable-seccomp-filter-sandbox']),
    f.run(['--disable-setuid-sandbox']), f.run([], { ELECTRON_DISABLE_SANDBOX: '1' }),
  ];
  for (const result of results) {
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /will not start without its sandbox/);
  }
});

test('artifact gate rejects a stock AppRun or an unexpected desktop launch argument', async t => {
  const { verify } = require('./check-appimage-launcher.cjs');
  const f = await appImageFixture(t);
  const image = path.join(f.root, 'Dexerion.AppImage');
  // Stand-in for only the AppImage runtime extraction path. The gate is
  // separately run on real bytes by the packaging workflow.
  await fs.writeFile(image, `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv[2] !== '--appimage-extract') process.exit(101);
fs.mkdirSync('squashfs-root', { recursive: true });
if (process.argv[3] === 'AppRun') {
  fs.copyFileSync(${JSON.stringify(path.join(f.appOutDir, 'AppRun'))}, 'squashfs-root/AppRun');
} else if (process.argv[3] === '*.desktop') {
  fs.copyFileSync(${JSON.stringify(path.join(f.root, 'dexerion.desktop'))}, 'squashfs-root/dexerion.desktop');
} else process.exit(102);
`, { mode: 0o755 });
  const desktop = path.join(f.root, 'dexerion.desktop');
  await fs.writeFile(desktop, '[Desktop Entry]\nExec=AppRun %U\n');
  await verify(image);
  await fs.writeFile(desktop, '[Desktop Entry]\nExec=AppRun --no-sandbox %U\n');
  await assert.rejects(verify(image), /must invoke AppRun with no extra switches/);
  await fs.writeFile(path.join(f.appOutDir, 'AppRun'), '#!/bin/sh\nexit 0\n');
  await assert.rejects(verify(image), /does not match the checked-in/);
});

test('only a canonical installed image with the Setup marker can repair runtime AppImage identity', async t => {
  const f = await appImageFixture(t, process.getuid());
  const home = path.join(f.root, 'Owner home');
  const folder = path.join(home, 'Apps %`"\\$');
  await fs.mkdir(folder, { recursive: true });
  const installed = path.join(folder, 'Dexerion.AppImage');
  const marker = path.join(folder, '.dexerion-setup');
  await fs.writeFile(installed, 'fixture', { mode: 0o755 });
  await fs.writeFile(marker, 'Dexerion package installer v1\n');
  const original = path.join(f.root, 'Portable.AppImage');
  const outcome = value => {
    const result = f.run([], { HOME: home, APPIMAGE: original, DEXERION_INSTALLED_APPIMAGE: value });
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.hint, undefined, 'normalized handoff is not passed to Electron');
    return report.appImage;
  };
  assert.equal(outcome(installed), installed);
  assert.equal(outcome(''), original);
  assert.equal(outcome(path.join(folder, 'wrong.AppImage')), original);
  assert.equal(outcome(path.join(f.root, 'Dexerion.AppImage')), original);
  assert.equal(outcome(folder + '/../' + path.basename(folder) + '/Dexerion.AppImage'), original);
  const dirLink = path.join(home, 'linked');
  await fs.symlink(folder, dirLink);
  assert.equal(outcome(path.join(dirLink, 'Dexerion.AppImage')), original);
  const fileLinkDir = path.join(home, 'linked-file');
  await fs.mkdir(fileLinkDir);
  await fs.writeFile(path.join(fileLinkDir, '.dexerion-setup'), 'Dexerion package installer v1\n');
  await fs.symlink(installed, path.join(fileLinkDir, 'Dexerion.AppImage'));
  assert.equal(outcome(path.join(fileLinkDir, 'Dexerion.AppImage')), original);
  const hardLink = path.join(home, 'hardlink');
  await fs.link(installed, hardLink);
  assert.equal(outcome(installed), original);
  await fs.unlink(hardLink);
  await fs.writeFile(marker, 'Dexerion package installer v1'); // missing terminating newline
  assert.equal(outcome(installed), original);
  await fs.unlink(marker);
  const unownedMarker = path.join(home, 'same marker in wrong folder');
  await fs.writeFile(unownedMarker, 'Dexerion package installer v1\n');
  await fs.symlink(unownedMarker, marker);
  assert.equal(outcome(installed), original);
});
