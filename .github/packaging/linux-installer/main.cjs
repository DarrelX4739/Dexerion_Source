'use strict';

const { app, BrowserWindow, ipcMain, screen, session } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { setTimeout: delay } = require('node:timers/promises');
const { inside, install, listFolders } = require('./install.cjs');

const setupRoot = process.env.DEX_SETUP_ROOT;
const mode = process.env.DEX_SETUP_MODE;
if (!setupRoot || !path.isAbsolute(setupRoot) || !['', '--preview', '--smoke-test', '--update'].includes(mode)) {
  console.error('Launch Dexerion Setup through the bundled .run file.');
  process.exit(1);
}
const updating = mode === '--update';
const preview = mode === '--preview' || mode === '--smoke-test';
const smokeTest = mode === '--smoke-test';
const page = path.join(__dirname, 'index.html');
const pageURL = pathToFileURL(page).href;
app.setName('Dexerion Setup');
app.setPath('userData', path.join(setupRoot, 'profile'));

let window, busy = false, result;
async function boot() {
  const testHome = path.join(setupRoot, 'smoke-home');
  if (smokeTest) await fs.mkdir(testHome);
  const home = await fs.realpath(smokeTest ? testHome : os.homedir());
  const configuredData = process.env.DEX_SETUP_ORIGINAL_DATA_HOME;
  const dataHome = configuredData && path.isAbsolute(configuredData) ? configuredData : path.join(home, '.local', 'share');
  const image = process.env.DEX_UPDATE_IMAGE || '';
  const parent = Number(process.env.DEX_UPDATE_PARENT);
  const validUpdate = updating && Number.isSafeInteger(parent) && parent > 0 && parent !== process.pid &&
    path.isAbsolute(image) && path.basename(image) === 'Dexerion.AppImage';
  const defaultPath = validUpdate ? path.dirname(image) : path.join(home, '.local', 'opt', 'Dexerion');
  const workArea = screen.getPrimaryDisplay().workAreaSize;
  window = new BrowserWindow({
    title: updating ? 'Dexerion Update' : 'Dexerion Setup',
    width: Math.min(704, workArea.width),
    height: Math.min(516, workArea.height),
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    frame: false,
    show: false,
    center: true,
    backgroundColor: '#101010',
    icon: path.join(__dirname, 'logo.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: false
    }
  });
  window.removeMenu();
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  session.defaultSession.setPermissionRequestHandler((_sender, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  window.on('close', event => { if (busy) event.preventDefault(); });
  window.webContents.on('render-process-gone', (_event, details) => {
    console.error('Setup window could not run:', details.reason);
    app.exit(1);
  });

  function handle(channel, callback) {
    ipcMain.handle('setup:' + channel, (event, value) => {
      if (event.sender !== window.webContents || event.senderFrame?.url !== pageURL ||
          event.senderFrame !== window.webContents.mainFrame) throw Error('Unexpected Setup request');
      return callback(value);
    });
  }

  handle('info', () => ({ defaultPath, preview, updating }));
  handle('browse', async folder => {
    if (updating) return { error: 'Update destination is fixed.' };
    try { return await listFolders(home, folder); }
    catch (error) { return { error: error.message }; }
  });
  handle('target', destination => {
    if (updating) return { error: 'Update destination is fixed.' };
    try {
      const target = inside(home, destination).target.replace(/\/+$/, '') || '/';
      return { target: path.basename(target) === 'Dexerion' ? target : path.join(target, 'Dexerion') };
    } catch (error) { return { error: error.message }; }
  });
  handle('install', async destination => {
    if (busy || result) return { error: 'Setup is already running or has already finished.' };
    busy = true;
    const progress = value => {
      // A closing renderer must not interrupt a filesystem operation.
      if (window.isDestroyed() || window.webContents.isDestroyed()) return;
      try { window.webContents.send('setup:progress', value); }
      catch (error) { console.warn('Setup progress display unavailable:', error.message); }
    };
    try {
      if (updating) {
        if (!validUpdate || destination !== defaultPath) throw Error('Open the installed Dexerion browser to update it.');
        let stopped = false;
        for (let n = 0; n < 180; n++) {
          try { process.kill(parent, 0); }
          catch (e) { if (e.code !== 'ESRCH') throw e; stopped = true; break; }
          await delay(500);
        }
        if (!stopped) throw Error('Dexerion is still in use. Close it and try again.');
      }
      inside(home, destination);
      if (preview) {
        for (const checkpoint of [25, 50, 75]) {
          progress(checkpoint);
          await delay(smokeTest ? 65 : 265);
        }
        result = { warning: '' };
      } else {
        result = await install({ home, dataHome, destination, payload: path.join(setupRoot, 'Dexerion.AppImage'),
          logo: path.join(__dirname, 'logo.png'), updateOnly: updating, onProgress: progress });
      }
      progress(100);
      return { warning: result.warning };
    } catch (error) {
      return { error: error.message };
    } finally {
      busy = false;
    }
  });
  handle('finish', async launch => {
    if (!result || typeof launch !== 'boolean') return { error: 'Setup has not finished.' };
    if (!preview && launch) {
      const env = { ...process.env, APPIMAGE_EXTRACT_AND_RUN: '1', DEXERION_INSTALLED_APPIMAGE: result.executable };
      for (const key of ['CACHE_HOME', 'CONFIG_HOME', 'DATA_HOME']) {
        if (env['DEX_SETUP_ORIGINAL_' + key]) env['XDG_' + key] = env['DEX_SETUP_ORIGINAL_' + key];
        else delete env['XDG_' + key];
        delete env['DEX_SETUP_ORIGINAL_' + key];
      }
      for (const key of ['DEX_SETUP_ROOT', 'DEX_SETUP_MODE', 'DEX_UPDATE_PARENT', 'DEX_UPDATE_IMAGE', 'CHROME_DESKTOP']) delete env[key];
      try {
        await new Promise((resolve, reject) => {
          const child = spawn(result.executable, [], { detached: true, stdio: 'ignore', env, cwd: home });
          child.once('error', reject);
          child.once('spawn', () => { child.unref(); resolve(); });
        });
      } catch {
        return { error: !updating && result.warning
          ? 'Setup could not open Dexerion. ' + result.warning
          : 'Dexerion is installed but could not be opened. Open it from the application menu.' };
      }
    }
    setImmediate(() => window.close());
    return {};
  });
  handle('minimize', () => window.minimize());
  handle('close', () => window.close());

  await window.loadFile(page);
  window.show();
  if (smokeTest) {
    await walkThrough(window);
    if ((await fs.readdir(home)).length !== 0) throw Error('Preview touched its test home directory');
    console.log('Dexerion Setup: real Electron preview walk-through passed.');
    app.exit(0);
  }
}

async function walkThrough(window) {
  const evaluate = script => window.webContents.executeJavaScript(script);
  async function stage(expected) {
    for (let i = 0; i < 100; i++) {
      if (await evaluate(`document.body.dataset.stage === ${JSON.stringify(expected)} && !document.body.hasAttribute('aria-busy')`)) return;
      await delay(50);
    }
    throw Error('Preview did not reach: ' + expected);
  }
  await stage('welcome');
  if (!await evaluate(`(async () => { const logo = document.querySelector('.hero-logo'); await logo.decode(); return logo.naturalWidth > 0 &&
      getComputedStyle(document.querySelector('#primary')).backgroundColor === 'rgb(31, 111, 107)' &&
      document.querySelector('#preview').offsetWidth > 0 && window.setup.sandboxed === true; })()`)) throw Error('Preview branding or the sandboxed preload did not load');
  await evaluate("document.querySelector('#primary').click(); true");
  await stage('options');
  await evaluate("document.querySelector('#browse-button').click(); true");
  await stage('browse');
  await evaluate("document.querySelector('#primary').click(); true");
  await stage('options');
  await evaluate("document.querySelector('#primary').click(); true");
  await stage('options');
  if (!await evaluate("document.querySelector('#path-status').textContent.includes('confirm')")) throw Error('Preview did not verify the chosen installation directory');
  await evaluate("document.querySelector('#primary').click(); true");
  await stage('ready');
  if (!await evaluate("document.querySelector('h1').textContent === 'Preview complete'")) throw Error('Preview attempted a real install');
}

app.on('window-all-closed', () => app.quit());
app.whenReady().then(boot).catch(error => { console.error(error); app.exit(1); });
