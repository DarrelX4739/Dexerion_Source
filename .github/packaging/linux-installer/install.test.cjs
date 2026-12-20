'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { desktopEntry, install, listFolders } = require('./install.cjs');

async function fixture(t) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'dexerion-install-test-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const home = path.join(temp, 'test home');
  await fs.mkdir(home);
  const config = {
    home,
    dataHome: path.join(home, '.local', 'share'),
    destination: path.join(home, 'Example %$User', 'Dexerion'),
    payload: path.join(temp, 'source.AppImage'),
    logo: path.join(temp, 'source.png')
  };
  await fs.writeFile(config.payload, 'app bytes');
  await fs.writeFile(config.logo, 'image bytes');
  return config;
}
function shortcut(config) {
  return path.join(config.dataHome, 'applications', 'com.dexerion.browser.desktop');
}

test('installs and upgrades within the disposable account and preserves profile', async t => {
  const config = await fixture(t);
  const profile = path.join(config.home, 'browser-profile');
  await fs.writeFile(profile, 'untouched');
  const { executable, warning } = await install(config);
  assert.equal(warning, '');
  assert.equal(await fs.readFile(executable, 'utf8'), 'app bytes');
  assert.equal((await fs.stat(executable)).mode & 0o111, 0o111);
  const desktop = await fs.readFile(shortcut(config), 'utf8');
  assert.ok(desktop.includes('%%'));
  assert.ok(desktop.includes('APPIMAGE_EXTRACT_AND_RUN=1'));
  assert.ok(desktop.includes('DEXERION_INSTALLED_APPIMAGE='));
  try { execFileSync('desktop-file-validate', [shortcut(config)]); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  await fs.writeFile(config.payload, 'app bytes v2');
  assert.equal((await install(config)).warning, '');
  assert.equal(await fs.readFile(executable, 'utf8'), 'app bytes v2');
  assert.equal(await fs.readFile(profile, 'utf8'), 'untouched');
});

test('reports completed installation stages and does not report success on copy failure', async t => {
  const config = await fixture(t);
  const checkpoints = [];
  const listen = value => checkpoints.push(value);
  await install({ ...config, onProgress: listen });
  assert.deepEqual(checkpoints, [25, 50, 75]);
  checkpoints.length = 0;
  await install({ ...config, updateOnly: true, onProgress: listen });
  assert.deepEqual(checkpoints, [25, 50, 75]);
  checkpoints.length = 0;
  await assert.rejects(install({ ...config, payload: config.payload + '.missing', onProgress: listen }), { code: 'ENOENT' });
  assert.deepEqual(checkpoints, [25]);
});

test('refuses a populated unmanaged destination', async t => {
  const config = await fixture(t);
  await fs.mkdir(config.destination, { recursive: true });
  const other = path.join(config.destination, 'my-project');
  await fs.writeFile(other, 'do not touch');
  await assert.rejects(install(config), /will not replace an unrelated installation/);
  assert.equal(await fs.readFile(other, 'utf8'), 'do not touch');
  assert.deepEqual(await fs.readdir(config.destination), ['my-project']);
});

test('refuses symlink traversal, outside folders and an unrelated shortcut', async t => {
  const config = await fixture(t);
  const link = path.join(config.home, 'link');
  await fs.symlink(path.dirname(config.home), link, 'dir');
  await assert.rejects(install({ ...config, destination: path.join(link, 'Dexerion') }), /not a symbolic link/);
  await assert.rejects(install({ ...config, destination: '/usr/local/Dexerion' }), /inside your home directory/);
  await fs.mkdir(path.dirname(shortcut(config)), { recursive: true });
  await fs.writeFile(shortcut(config), '[Desktop Entry]\nName=Unrelated\n');
  await assert.rejects(install(config), /unrelated Dexerion application shortcut/);
  await assert.rejects(fs.lstat(config.destination), { code: 'ENOENT' });
});

test('refuses to overwrite linked payloads on upgrade', async t => {
  const config = await fixture(t);
  const { executable } = await install(config);
  await fs.unlink(executable);
  await fs.symlink(config.payload, executable);
  await assert.rejects(install(config), /will not replace the existing Dexerion.AppImage/);
  assert.equal(await fs.readlink(executable), config.payload);
});

test('folder picker handles uncreated defaults and shows only safe visible folders', async t => {
  const config = await fixture(t);
  await fs.mkdir(path.join(config.home, 'Applications'));
  await fs.mkdir(path.join(config.home, '.private'));
  await fs.symlink(path.dirname(config.home), path.join(config.home, 'linked'), 'dir');
  assert.deepEqual(await listFolders(config.home, config.destination), {
    current: config.home, parent: null,
    folders: [{ path: path.join(config.home, 'Applications'), name: 'Applications' }]
  });
});

test('quotes Desktop Entry paths without shell syntax or accidental field codes', () => {
  const entry = desktopEntry('/home/Demo/\\"$100%/Dexerion.AppImage', '/home/Demo/\\icon.png');
  assert.match(entry, /100%%/);
  assert.ok(entry.split('\n').find(line => line.startsWith('Exec=')).endsWith('" %U'));
  assert.ok(entry.includes('Icon=/home/Demo/\\\\icon.png\n'));
});

test('Linux and Windows branded installer theme tokens stay in sync', async () => {
  const windows = path.resolve(__dirname, '../../../code/build/installer/branded/Setup.xaml');
  const [xaml, css] = await Promise.all([fs.readFile(windows, 'utf8'), fs.readFile(path.join(__dirname, 'style.css'), 'utf8')]);
  for (const [wpf, web] of Object.entries({
    Ground: 'ground', Ink: 'ink', Muted: 'muted', Line: 'line', Panel: 'panel', Hover: 'hover',
    FocusedSurface: 'focused', Accent: 'accent', OnAccent: 'on-accent'
  })) {
    const color = value => value?.length === 3 ? value.split('').map(char => char.repeat(2)).join('') : value;
    const wpfColor = xaml.match(new RegExp(`x:Key="${wpf}" Color="#([a-fA-F0-9]+)"`))?.[1];
    const webColor = css.match(new RegExp(`--${web}: #([a-fA-F0-9]+)`))?.[1];
    assert.ok(wpfColor && webColor, 'Missing brand token: ' + wpf);
    assert.equal(color(webColor.toLowerCase()), color(wpfColor.toLowerCase()), 'Mismatched brand token: ' + wpf);
  }
});

test('update-only requires a managed installed image and never creates an installation', async t => {
  const config = await fixture(t);
  await assert.rejects(install({...config, updateOnly: true}), /not an existing/);
  await assert.rejects(fs.stat(config.destination), {code: 'ENOENT'});
  const { executable } = await install(config);
  await fs.writeFile(config.payload, 'new executable');
  assert.equal((await install({...config, updateOnly: true})).executable, executable);
  assert.equal(await fs.readFile(executable, 'utf8'), 'new executable');
  await fs.unlink(executable);
  await assert.rejects(install({...config, updateOnly: true}), /not an existing/);
});


function failStageCleanup(t) {
  const remove = fs.rm;
  t.mock.method(fs, 'rm', async (file, options) => {
    if (path.basename(file).startsWith('.dexerion-stage-')) {
      throw Object.assign(Error('staging directory cleanup failed'), {code:'EBUSY'});
    }
    return remove(file, options);
  });
}

test('a committed upgrade still succeeds if staging cleanup fails', async t => {
  const config = await fixture(t);
  const { executable } = await install(config);
  await fs.writeFile(config.payload, 'replaced executable');
  failStageCleanup(t);
  assert.deepEqual(await install({...config, updateOnly:true}), {executable, warning:''});
  assert.equal(await fs.readFile(executable,'utf8'), 'replaced executable');
  assert.match(await fs.readFile(shortcut(config),'utf8'), /X-Dexerion-Setup=1/);
});

test('a failed upgrade keeps the previous executable and reports the real error despite cleanup failure', async t => {
  const config = await fixture(t);
  const { executable } = await install(config);
  failStageCleanup(t);
  await assert.rejects(install({...config, updateOnly:true, payload:config.payload+'.missing'}), {code:'ENOENT'});
  assert.equal(await fs.readFile(executable,'utf8'), 'app bytes');
});

const installerWarning = 'Dexerion is installed, but Setup could not add it to the application menu.';
function setupSection(source, start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first + start.length);
  assert.ok(first >= 0 && last > first, 'Expected the Linux Setup source section');
  return source.slice(first, last);
}

test('Linux Setup Ready does not promise an unavailable menu shortcut', async () => {
  const { runInNewContext } = require('node:vm');
  const source = await fs.readFile(path.join(__dirname, 'view.js'), 'utf8');
  const show = setupSection(source, '  function show(stage) {', '  async function runBrowse');
  function ready(readyWarning, preview = false) {
    let heading, description, note, launch;
    const primary = { focus() {} };
    runInNewContext(show + "\nshow('ready');", {
      current: null, readyWarning, info: { preview },
      document: { body: { dataset: {} } }, page: { replaceChildren() {}, append() {} },
      primary, back: {}, cancel: {}, close: {},
      $: () => ({ setAttribute() {} }), icon: {}, stepLabel() {},
      lead(title, detail) { heading = title; description = detail; },
      status(text) { note = text; return {}; },
      choose(label, type, checked, disabled) { launch = [label, type, checked, disabled]; },
    });
    return { heading, description, note, launch };
  }
  const partial = ready(installerWarning);
  assert.equal(partial.heading, 'Dexerion is installed');
  assert.equal(partial.note, installerWarning);
  assert.doesNotMatch(partial.description, /menu/i);
  assert.match(partial.description, /Finish to try opening it/);
  assert.deepEqual(partial.launch, ['Launch Dexerion', 'checkbox', true, false]);
  assert.match(ready('').description, /applications menu/);
  assert.deepEqual(ready('', true).launch, ['Launch Dexerion', 'checkbox', false, true]);
});

test('Linux Setup Finish preserves a missing-menu warning when launch fails', async () => {
  const { runInNewContext } = require('node:vm');
  const main = await fs.readFile(path.join(__dirname, 'main.cjs'), 'utf8');
  const view = await fs.readFile(path.join(__dirname, 'view.js'), 'utf8');
  const finish = setupSection(main, "  handle('finish',", "  handle('minimize',");
  const proceed = setupSection(view, '  async function proceed() {', "  primary.addEventListener('click', proceed);");
  async function run({ warning, updating = false, succeeds = false, checked = true }) {
    let finishHandler, launches = 0, closes = 0, detached = 0;
    runInNewContext(finish, {
      handle(_name, callback) { finishHandler = callback; },
      result: { warning, executable: '/fictional/install/Dexerion.AppImage' },
      updating, preview: false, home: '/fictional/home', process: { env: {} },
      spawn() {
        launches++;
        return { once(name, callback) {
          if (name === (succeeds ? 'spawn' : 'error')) queueMicrotask(() => callback(Error('Inert launch failure')));
        }, unref() { detached++; } };
      },
      setImmediate(callback) { callback(); }, window: { close() { closes++; } },
    });
    const status = { textContent: warning }, launch = { checked };
    await runInNewContext(proceed + '\nproceed();', {
      queued: false, current: 'ready',
      $: selector => selector === '#ready-status' ? status : launch,
      window: { setup: { finish: finishHandler } },
    });
    return { text: status.textContent, checked: launch.checked, launches, closes, detached };
  }
  const partial = await run({ warning: installerWarning });
  assert.equal(partial.text, 'Setup could not open Dexerion. ' + installerWarning);
  assert.doesNotMatch(partial.text, /Open it from the application menu/);
  assert.deepEqual([partial.checked, partial.launches, partial.closes], [false, 1, 0]);
  const normal = await run({ warning: '' });
  assert.match(normal.text, /Open it from the application menu/);
  assert.match((await run({ warning: installerWarning, updating: true })).text, /Open it from the application menu/);
  assert.deepEqual(await run({ warning: installerWarning, succeeds: true }),
    { text: installerWarning, checked: true, launches: 1, closes: 1, detached: 1 });
  assert.deepEqual(await run({ warning: installerWarning, checked: false }),
    { text: installerWarning, checked: false, launches: 0, closes: 1, detached: 0 });
});

test('a failed executable replacement preserves the previous icon and retries cleanly', async t => {
  const config = await fixture(t);
  const { executable } = await install(config);
  const icon = path.join(config.destination, 'Dexerion.png');
  const profile = path.join(config.home, 'browser-profile');
  await fs.writeFile(profile, 'saved data');
  const tracked = [executable, shortcut(config), profile, path.join(config.destination, '.dexerion-setup'), icon];
  const snapshot = () => Promise.all(tracked.map(file => fs.readFile(file, 'utf8')));
  const before = await snapshot();
  await fs.writeFile(config.payload, 'new executable');
  await fs.writeFile(config.logo, 'new icon');
  const rename = fs.rename;
  const fault = t.mock.method(fs, 'rename', async (src, dest) => {
    if (dest === executable) throw Object.assign(Error('busy'), { code: 'EBUSY' });
    return rename(src, dest);
  });
  await assert.rejects(install({ ...config, updateOnly: true }), { code: 'EBUSY' });
  fault.mock.restore();
  assert.deepEqual(await snapshot(), before);
  assert.ok(!(await fs.readdir(config.destination)).some(name => name.startsWith('.dexerion-stage-')));
  assert.equal((await install({ ...config, updateOnly: true })).warning, '');
  assert.deepEqual(await snapshot(), ['new executable', ...before.slice(1, 4), 'new icon']);
});

test('a failed icon refresh keeps the old icon and reports the committed update', async t => {
  const config = await fixture(t);
  const { executable } = await install(config);
  const icon = path.join(config.destination, 'Dexerion.png');
  await fs.writeFile(config.payload, 'new executable');
  await fs.writeFile(config.logo, 'new icon');
  const rename = fs.rename;
  t.mock.method(fs, 'rename', async (src, dest) => {
    if (dest === icon) throw Error('busy');
    return rename(src, dest);
  });
  const result = await install({ ...config, updateOnly: true });
  assert.match(result.warning, /could not refresh its icon/);
  assert.equal(await fs.readFile(executable, 'utf8'), 'new executable');
  assert.equal(await fs.readFile(icon, 'utf8'), 'image bytes');
});
