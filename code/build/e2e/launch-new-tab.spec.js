'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');
const { launchDexerion } = require('./app');

const blank = 'dexerion://newtab';
const title = 'New Tab — Dexerion';

// Each case needs a fresh profile and an actual command-line launch. Creating
// tabs through IPC after startup would miss the pending-link path entirely.
async function launch(count, check) {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    res.end('<!doctype html><title>Launch ' + req.url + '</title><p>Local launch fixture</p>');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const urls = Array.from({ length: count }, (_, i) => 'http://127.0.0.1:' + server.address().port + '/page-' + i);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dexerion-launch-'));
  let run;
  try {
    const args = urls;
    run = await launchDexerion({ args, profile });
    const { app, win } = run;
    const invoke = (...args) => win.evaluate(values => window.dexerion.invoke(...values), args);
    const state = () => invoke('dex:get-state');
    const native = () => app.evaluate(({ webContents, BrowserWindow }, url) => {
      const views = BrowserWindow.getAllWindows().flatMap(w => w.contentView.children);
      return webContents.getAllWebContents().filter(wc => !wc.isDestroyed() && wc.getURL() === url)
        .map(wc => ({
          visible: views.some(view => view.webContents === wc && view.getVisible()),
          loaded: !wc.isLoadingMainFrame() && wc.getTitle() === 'New Tab — Dexerion',
        }));
    }, blank);
    await expect.poll(async () => (await state()).tabs.map(t => [t.url, t.loading]))
      .toEqual([blank, ...urls].map(url => [url, false]));
    const initial = await state();
    const [first, ...links] = initial.tabs;
    expect(first).toMatchObject({ title, sleeping: false });
    expect(initial.active).toBe(links.at(-1).id);
    expect(await native()).toEqual([]);
    await check({ app, win, state, invoke, native, first, links, initial });
  } finally {
    server.close();
    server.closeAllConnections();
    if (run) await run.app.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

test('closing the only launch link activates the original New Tab', () => launch(1, async ({ invoke, links, state, first, native }) => {
  await invoke('dex:close-tab', links[0].id);
  await expect.poll(native).toEqual([{ visible: true, loaded: true }]);
  expect(await state()).toMatchObject({ active: first.id, tabs: [{ id: first.id, title }] });
}));

test('background reload loads New Tab without taking focus', () => launch(1, async ({ invoke, links, state, first, native }) => {
  await invoke('dex:nav', first.id, 'reload');
  await expect.poll(native).toEqual([{ visible: false, loaded: true }]);
  expect((await state()).active).toBe(links[0].id);
  await invoke('dex:activate-tab', first.id);
  await expect.poll(native).toEqual([{ visible: true, loaded: true }]);
}));
