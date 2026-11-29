'use strict';

// Exercise the installed bytes, not electron from node_modules or win-unpacked.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { once } = require('node:events');
const { createRequire } = require('node:module');
const { setTimeout: delay } = require('node:timers/promises');
const appRequire = createRequire(path.join(__dirname, '../../code/build/package.json'));

const sha = process.env.REHEARSAL_SOURCE || '';
assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Hosted rehearsal only');
assert.equal(process.env.CI, 'true');
assert.equal(process.env.GITHUB_REF, 'refs/heads/S1.0.1');
assert.equal(process.env.GITHUB_EVENT_NAME, 'push');
assert.match(sha, /^[a-f0-9]{40}$/);
assert.equal(sha, process.env.GITHUB_SHA);
assert.ok(process.env.RUNNER_TEMP);
const root = fs.realpathSync(process.env.RUNNER_TEMP);
const [installedPath, profilePath, wantedAsar] = process.argv.slice(2);
assert.match(wantedAsar || '', /^[a-f0-9]{64}$/i);
const exe = fs.realpathSync(installedPath);
const profile = fs.realpathSync(profilePath);
const relativeTo = (location, dest) => {
  const rel = path.relative(location, dest);
  return Boolean(rel) && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
};
assert.ok(relativeTo(root, exe), 'Installer must have installed under the hosted runner temp directory');
const standardWindowsProfile = process.env.APPDATA && path.join(fs.realpathSync(process.env.APPDATA), 'Dexerion');
assert.ok(relativeTo(root, profile) || (process.platform === 'win32' && profile === standardWindowsProfile));
const settings = path.join(profile, 'settings.json');
const sentinel = path.join(profile, 's101-rehearsal-sentinel.txt');
const evidence = path.join(root, 's101-packaging-evidence');
const locked = appRequire('./package-lock.json').packages['node_modules/electron'].version;
const { _electron, expect } = appRequire('@playwright/test');
const linux = process.platform === 'linux';

async function smoke() {
  const saved = JSON.parse(fs.readFileSync(settings, 'utf8'));
  assert.equal(saved.autoUpdate, false, 'The rehearsal profile must disable updater requests');
  assert.equal(saved.restoreSession, true);
  fs.writeFileSync(sentinel, sha + '\n', { flag: 'wx' });
  let authority;
  const server = http.createServer((request, response) => {
    if (request.method !== 'GET' || request.url !== '/installed-profile' || request.headers.host !== authority) {
      response.writeHead(404, { Connection: 'close' }).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'close' })
      .end('<!doctype html><meta charset="utf-8"><title>Installed rehearsal fixture</title><h1 id="proof">Dexerion installed and restored</h1>');
  });
  async function closed(pid, browser) {
    await browser.close();
    const deadline = Date.now() + 15000;
    while (pid !== undefined && Date.now() < deadline) {
      try { process.kill(pid, 0); } catch (error) { if (error.code === 'ESRCH') return; throw error; }
      await delay(125);
    }
    assert.equal(pid, undefined, 'The exact installed app process must close before restarting');
  }

  try {
    const listening = once(server, 'listening');
    server.listen(0, '127.0.0.1');
    await listening;
    authority = '127.0.0.1:' + server.address().port;
    const url = 'http://' + authority + '/installed-profile';
    for (const phase of ['boot', 'restart']) {
      let browser;
      let pid;
      try {
        const env = { ...process.env, DEX_AI_TEST: '1' };
        if (linux) {
          env.APPIMAGE_EXTRACT_AND_RUN = '1';
          env.DEXERION_INSTALLED_APPIMAGE = exe;
        }
        browser = await _electron.launch({
          executablePath: exe, cwd: path.dirname(exe), env,
          chromiumSandbox: true, // Playwright otherwise injects --no-sandbox on Linux.
          args: ['--user-data-dir=' + profile, '--gpu=off', ...(linux ? ['--ozone-platform=x11'] : [])],
          timeout: 90000,
        });
        const identity = await browser.evaluate(({ app }, wantedProfile) => {
          const path = process.getBuiltinModule('path');
          return {
            packaged: app.isPackaged, pid: process.pid, version: process.versions.electron,
            profile: path.relative(wantedProfile, app.getPath('userData')),
            executable: app.getPath('exe'),
            image: process.env.APPIMAGE || '',
            archive: app.getAppPath(),
            prohibitedSwitches: ['no-sandbox','disable-namespace-sandbox','disable-seccomp-filter-sandbox','disable-setuid-sandbox']
              .filter(flag => app.commandLine.hasSwitch(flag)),
          };
        }, profile);
        pid = identity.pid;
        assert.equal(identity.packaged, true);
        assert.equal(identity.version, locked);
        assert.equal(identity.profile, '');
        assert.equal(path.basename(identity.archive), 'app.asar');
        assert.equal(createHash('sha256').update(fs.readFileSync(identity.archive)).digest('hex'), wantedAsar.toLowerCase());
        assert.deepEqual(identity.prohibitedSwitches, []);
        if (linux) {
          assert.equal(fs.realpathSync(identity.image), exe, 'AppImage process must correspond to the installed package');
          assert.equal(path.basename(identity.executable), 'dexerion-bin');
        } else assert.equal(fs.realpathSync(identity.executable), exe);
        const window = await browser.firstWindow({ timeout: 60000 });
        await expect.poll(() => window.url(), { timeout: 30000 }).toMatch(/\/renderer\/shell\.html(?:[?#].*)?$/);
        const address = window.getByRole('textbox', { name: 'Search Dexerion or type a URL' });
        await address.waitFor({ state: 'visible', timeout: 30000 });
        if (phase === 'boot') {
          await address.fill(url);
          await address.press('Enter');
        }
        await expect.poll(() => browser.evaluate(async ({ webContents }, target) => {
          const view = webContents.getAllWebContents().find(item => item.getURL() === target);
          if (!view || view.isLoadingMainFrame()) return null;
          const prefs = view.getLastWebPreferences();
          const visible = await view.executeJavaScript('document.visibilityState === "visible" && document.querySelector("#proof")?.textContent');
          return { visible, sandbox: prefs.sandbox, isolated: prefs.contextIsolation, node: prefs.nodeIntegration };
        }, url), { timeout: 30000 }).toEqual({
          visible: 'Dexerion installed and restored', sandbox: true, isolated: true, node: false,
        });
        await window.screenshot({ path: path.join(evidence, 'browser-' + phase + '.png'), timeout: 15000 });
        console.log(phase + ': exact installed archive; visible network-local tab; sandboxed renderer; verified profile ' + (phase === 'restart' ? 'restoration.' : 'location.'));
        assert.equal(fs.readFileSync(sentinel, 'utf8'), sha + '\n');
      } finally {
        if (browser) await closed(pid, browser);
      }
    }
  } finally {
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  }
}

smoke().catch(error => { console.error(error); process.exitCode = 1; });
