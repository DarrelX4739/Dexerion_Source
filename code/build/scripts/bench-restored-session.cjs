'use strict';

// Opt-in hosted Windows benchmark. Local fixture pages and throwaway profiles only.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { setTimeout: delay } = require('node:timers/promises');
const { _electron: electron } = require('@playwright/test');

const LAUNCH_TIMEOUT = 60000;
const READY_TIMEOUT = 15000;
const TAB_COUNT = 96;
const OUTPUT = path.resolve('dexerion-restore-pairs.json');

async function waitFor(label, read) {
  const deadline = performance.now() + READY_TIMEOUT;
  const controller = new AbortController();
  const timeout = delay(READY_TIMEOUT, false, { signal: controller.signal });
  try {
    while (performance.now() < deadline) {
      if (await Promise.race([read(), timeout])) return;
      await delay(50);
    }
  } finally {
    controller.abort();
  }
  throw new Error(`${label} not observed before ${READY_TIMEOUT} ms polling deadline`);
}

async function measure(build, base, rewriteRequestObserver) {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'dex-restore-pair-'));
  const activeIndex = TAB_COUNT - 1;
  const routes = Array.from({ length: TAB_COUNT }, (_, i) => `${base}/item-${i}`);
  const tabs = routes.map((url, i) => ({ url, title: `Item ${i}`, ...(i >= 92 ? { groupId: 'fixture-group' } : {}) }));
  const requests = [];
  const record = { revision: build.revision, requests, inventoryMs: null, usableMs: null, firstActiveRequestMs: null };
  let app;
  const elapsed = start => Math.round(performance.now() - start);
  try {
    await fs.writeFile(path.join(profile, 'settings.json'), JSON.stringify({ restoreSession: true, welcomeDaily: false }));
    await fs.writeFile(path.join(profile, 'tabs.json'), JSON.stringify({ windows: [{
      accountId: 'default', activeIndex, tabs, groups: [{ id: 'fixture-group', name: 'Reading', color: 'blue' }],
    }] }));
    const start = performance.now();
    rewriteRequestObserver(url => {
      requests.push(url);
      if (url === `/item-${activeIndex}` && record.firstActiveRequestMs === null) record.firstActiveRequestMs = elapsed(start);
    });
    app = await electron.launch({ executablePath: build.executable, args: [`--user-data-dir=${profile}`, '--gpu=off'], chromiumSandbox: true, timeout: LAUNCH_TIMEOUT });
    const active = routes[activeIndex];
    const observations = await Promise.allSettled([
      waitFor('ordered tab inventory and selected tab', async () => {
        const shell = app.windows().find(page => /^file:.*\/shell\.html(?:[?#]|$)/.test(page.url()));
        if (!shell) return false;
        const state = await shell.evaluate(() => window.dexerion?.invoke('dex:get-state')).catch(() => null);
        if (state?.tabs?.length !== TAB_COUNT || !state.tabs.every((tab, i) => tab.url === routes[i] && (i >= 92 ? tab.groupId === 'fixture-group' : tab.groupId !== 'fixture-group')) || state.tabs[activeIndex]?.id !== state.active) return false;
        record.inventoryMs = elapsed(start);
        return true;
      }),
      waitFor('usable active document', async () => {
        const usable = await app.evaluate(async ({ webContents }, url) => {
          const page = webContents.getAllWebContents().find(wc => wc.getURL() === url);
          if (!page || page.isLoadingMainFrame()) return false;
          return page.executeJavaScript(`(() => {
            const button=document.querySelector('#ready:not(:disabled)');
            if(document.readyState!=='complete'||!button)return false;
            button.click();
            return button.dataset.responded==='yes';
          })()`);
        }, active).catch(() => false);
        if (!usable) return false;
        record.usableMs = elapsed(start);
        return true;
      }),
    ]);
    for (const result of observations) if (result.status === 'rejected') throw result.reason;
    const views = await app.evaluate(({ BrowserWindow, webContents }, url) => {
      const all = webContents.getAllWebContents();
      const page = all.find(wc => wc.getURL() === url);
      if (!page) return [];
      const shells = new Set(BrowserWindow.getAllWindows().map(win => win.webContents.id));
      return all.filter(wc => wc.getType() === page.getType() && !shells.has(wc.id)).map(wc => wc.getURL());
    }, active);
    if (views.length !== 1 || views[0] !== active || requests.length !== 1 || requests[0] !== `/item-${activeIndex}`) throw new Error('Unexpected restored page view or fixture request');
  } catch (error) {
    record.error = String(error);
  } finally {
    try { await app?.close(); }
    finally {
      rewriteRequestObserver(() => {});
      await fs.rm(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
    }
  }
  return record;
}

async function main() {
  if (process.platform !== 'win32') throw new Error('This measurement is pinned to Windows');
  const builds = await Promise.all(['baseline', 'candidate'].map(async (role) => {
    const revision = process.env[`${role.toUpperCase()}_SHA`];
    if (!/^[0-9a-f]{40}$/.test(revision ?? '')) throw new Error(`Missing exact ${role} SHA`);
    const program = path.resolve(role, 'code/build/dist/win-unpacked');
    const executable = path.join(program, 'Dexerion.exe');
    const hash = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');
    return { role, revision, executable, exeSha256: await hash(executable), asarSha256: await hash(path.join(program, 'resources/app.asar')) };
  }));
  let onRequest = () => {};
  const server = http.createServer((req, res) => {
    if (/^\/item-\d+$/.test(req.url)) onRequest(req.url);
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    res.end('<!doctype html><title>Local restore fixture</title><button id="ready">Ready</button><script>document.getElementById("ready").onclick = event => { event.currentTarget.dataset.responded = "yes"; };</script>');
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const result = { platform: os.release(), architecture: process.arch, tabs: TAB_COUNT, pollMs: 50, launchTimeoutMs: LAUNCH_TIMEOUT, readyTimeoutMs: READY_TIMEOUT,
    method: 'Host elapsed since packaged launch call; inventory and usability sampled independently after Playwright attaches. First HTTP request recorded separately. No retries or excluded samples.', builds, pairs: [] };
  try {
    for (let n = 0; n < 3; n++) {
      const pair = [];
      result.pairs.push(pair);
      for (const build of n % 2 ? [...builds].reverse() : builds) {
        pair.push(await measure(build, base, observer => { onRequest = observer; }));
        await fs.writeFile(OUTPUT, JSON.stringify(result, null, 2));
      }
    }
    console.log(JSON.stringify(result.pairs, null, 2));
    if (result.pairs.flat().some(sample => sample.error)) process.exitCode = 1;
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
