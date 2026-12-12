'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const receiptsOnly = process.env.DEX_INSTALLED_LINK_RECEIPTS_ONLY === '1';
let phase = 'entry';

async function smoke(desktopPath) {
  const desktop = fs.readFileSync(desktopPath, 'utf8');
  const exec = desktop.match(/^Exec=(.*)$/m)?.[1] || '';
  const mime = desktop.match(/^MimeType=(.*)$/m)?.[1].split(';') || [];
  assert.match(exec, /(?:^|\s)%[uU](?:$|\s)/, 'Desktop entry must pass URLs');
  for (const scheme of ['http', 'https']) assert.ok(mime.includes('x-scheme-handler/' + scheme), 'Missing ' + scheme + ' handler');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dexerion-desktop-links-'));
  const config = path.join(root, 'config');
  const env = { ...process.env, XDG_CONFIG_HOME: config, XDG_DATA_HOME: path.join(root, 'data') };
  fs.mkdirSync(config, { recursive: true });
  if (receiptsOnly) {
    // Retain the rehearsal's disposable HOME: AppRun verifies the installed
    // AppImage is managed below it. Keep browser profile and state separate.
    env.XDG_RUNTIME_DIR = path.join(root, 'runtime');
    env.XDG_CACHE_HOME = path.join(root, 'cache');
    for (const folder of [env.XDG_RUNTIME_DIR, env.XDG_CACHE_HOME, env.XDG_DATA_HOME])
      fs.mkdirSync(folder, { mode: 0o700 });
    const profile = path.join(config, 'Dexerion');
    fs.mkdirSync(profile, { mode: 0o700 });
    fs.writeFileSync(path.join(profile, 'settings.json'), '{"autoUpdate":false}\n');
  }
  const log = fs.openSync(path.join(root, 'app.log'), 'a');
  const marker = 'XDG_CONFIG_HOME=' + config;
  const seen = new Set();
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/dex-launch-')) seen.add(req.url);
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<!doctype html><title>Dexerion desktop link smoke</title><p>Local fixture</p>');
  });
  try {
    phase = 'loopback';
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const base = 'http://127.0.0.1:' + server.address().port;
    const launch = (...urls) => {
      const result = spawnSync('gio', ['launch', desktopPath, ...urls.map(suffix => base + suffix)], {
        env, stdio: ['ignore', log, log], timeout: 10000,
      });
      assert.ifError(result.error);
      assert.equal(result.status, 0, 'gio launch failed');
    };
    async function waitFor(...urls) {
      const deadline = Date.now() + 20000;
      while (!urls.every(url => seen.has(url)) && Date.now() < deadline) await delay(100);
      for (const url of urls) assert.ok(seen.has(url), 'Desktop launch did not navigate to ' + url);
    }
    const cold = '/dex-launch-cold?arg=a%20b&n=1';
    const early = '/dex-launch-early';
    const warm = '/dex-launch-warm';
    const extra = '/dex-launch-extra';
    phase = 'cold-launch';
    launch(cold);
    phase = 'early-launch';
    launch(early);
    phase = 'cold-receipts';
    await waitFor(cold, early);
    if (receiptsOnly) console.log('[installed-desktop-link] cold=2/2');
    phase = 'warm-launch';
    launch(warm, extra);
    phase = 'warm-receipts';
    await waitFor(warm, extra);
    if (receiptsOnly) console.log('[installed-desktop-link] warm=2/2');
    phase = 'cleanup';
    console.log('Installed desktop entry delivered both cold-start launches and both warm URLs');
  } catch (err) {
    if (!receiptsOnly) console.error(fs.readFileSync(path.join(root, 'app.log'), 'utf8').slice(-10000));
    throw err;
  } finally {
    fs.closeSync(log);
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    // gio launches the application independently. Only stop our dedicated
    // smoke-test profile, identified by both executable and exact config path.
    for (const pid of fs.readdirSync('/proc').filter(name => /^\d+$/.test(name))) {
      try {
        const exe = fs.readlinkSync('/proc/' + pid + '/exe');
        if (path.basename(exe) !== 'dexerion-bin') continue;
        const vars = fs.readFileSync('/proc/' + pid + '/environ', 'utf8').split('\0');
        if (vars.includes(marker)) process.kill(Number(pid), 'SIGTERM');
      } catch {}
    }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

smoke(process.argv[2]).catch(err => {
  if (receiptsOnly) console.error('[installed-desktop-link] failed stage=' + phase);
  else console.error(err);
  process.exitCode = 1;
});
