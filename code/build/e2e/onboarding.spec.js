'use strict';
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchDexerion } = require('./app');

const options = { attempts: 2 };
const tourUrl = 'dexerion://onboarding';
const settingsUrl = 'dexerion://settings';
const profileDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dexerion-e2e-onboarding-'));
const remove = profile => fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
function connect(run) {
  const invoke = (name, ...values) => run.win.evaluate(([channel, args]) => window.dexerion.invoke(channel, ...args), [name, values]);
  const page = (url, script) => run.app.evaluate(({ webContents }, [prefix, expression]) => {
    const contents = webContents.getAllWebContents().find(wc => wc.getURL() === prefix || wc.getURL() === prefix + '/');
    return contents ? contents.executeJavaScript(expression) : null;
  }, [url, script]);
  const tour = expression => page(tourUrl, expression);
  const click = id => tour('document.getElementById(' + JSON.stringify(id) + ').click()');
  const state = () => invoke('dex:get-state');
  const isTour = url => url === tourUrl || url === tourUrl + '/';
  const tourOpen = async () => (await state()).tabs.some(tab => isTour(tab.url));
  const activeUrl = async () => { const s = await state(); return s.tabs.find(tab => tab.id === s.active)?.url; };
  const ready = () => expect.poll(() => tour('!document.getElementById("tour-next").disabled')).toBe(true);
  const toolPrefs = () => run.win.evaluate(() => window.DexSidebarToolSettings.read());
  async function openSetup() {
    await invoke('dex:new-tab', settingsUrl, false);
    await expect.poll(() => page(settingsUrl, 'Boolean(document.getElementById("setup-tour-open")?.onclick)')).toBe(true);
    await page(settingsUrl, 'document.getElementById("setup-tour-open").click()');
    await ready();
  }
  return { invoke, page, tour, click, state, tourOpen, activeUrl, ready, toolPrefs, openSetup };
}

test('a fresh profile opens New Tab, with optional setup in Settings', async () => {
  const profile = profileDir();
  let run;
  try {
    run = await launchDexerion({ ...options, profile });
    let browser = connect(run);
    await expect.poll(browser.activeUrl).toBe('dexerion://newtab');
    expect(await browser.tourOpen()).toBe(false);
    await browser.openSetup();
    expect(await browser.toolPrefs()).toEqual({timer: 'inline', tasks: 'inline'});
    await browser.tour(`document.querySelector('[name=theme][value=light]').click()`);
    await browser.click('tour-next');
    await browser.tour('document.getElementById("tour-timer").value="off"');
    await browser.click('tour-skip');
    await expect.poll(browser.tourOpen).toBe(false);
    expect(await browser.toolPrefs()).toEqual({timer: 'inline', tasks: 'inline'});
    expect((await browser.state()).ui.theme).toBe('dark');
    await run.app.close();
    run = null;

    run = await launchDexerion({ ...options, profile });
    browser = connect(run);
    await expect.poll(async () => Boolean(await browser.activeUrl())).toBe(true);
    expect(await browser.tourOpen()).toBe(false);
    await browser.openSetup();
    expect(await browser.tour('document.getElementById("tour-timer").value')).toBe('inline');
    await browser.click('tour-skip');
    await expect.poll(browser.tourOpen).toBe(false);
  } finally {
    try { if (run) await run.app.close(); }
    finally { remove(profile); }
  }
});

test('an existing unseen profile can finish setup and keep opt-in placements across restart', async () => {
  const profile = profileDir();
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({
    welcomeFirstRunDone: true, welcomeDaily: false, theme: 'light', accent: '#8844CC',
  }));
  fs.writeFileSync(path.join(profile, 'tabs.json'), JSON.stringify({
    windows: [{ accountId: 'default', activeIndex: 0, tabs: [{ url: 'dexerion://history', title: 'History' }, { url: 'dexerion://bookmarks', title: 'Bookmarks' }] }],
  }));
  let run;
  try {
    run = await launchDexerion({ ...options, profile });
    let browser = connect(run);
    await expect.poll(browser.activeUrl).toBe('dexerion://history');
    expect(await browser.tourOpen()).toBe(false);
    await browser.openSetup();
    expect((await browser.state()).tabs.some(tab => tab.url === 'dexerion://history')).toBe(true);
    expect(await browser.tour('document.documentElement.dataset.theme')).toBe('light');
    expect(await browser.tour('document.getElementById("tour-accent").value')).toBe('#8844cc');
    await run.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('shell.html')).setSize(660, 560);
    });
    await expect.poll(() => browser.tour('document.documentElement.scrollWidth <= innerWidth')).toBe(true);

    await browser.tour(`document.querySelector('[name=theme][value=dark]').click()`);
    expect(await browser.tour('document.documentElement.dataset.theme')).toBe('dark');
    await browser.click('tour-next');
    await expect.poll(() => browser.tour('document.activeElement.id')).toBe('tools-title');
    await browser.tour('document.getElementById("tour-timer").value="popup";document.getElementById("tour-notes").value="popup"');
    await browser.click('tour-next');
    await expect.poll(() => browser.tour('document.activeElement.id')).toBe('shortcuts-title');
    await browser.click('tour-next');
    await expect.poll(browser.tourOpen).toBe(false);
    await expect.poll(browser.activeUrl).toBe('dexerion://settings');
    await expect.poll(browser.toolPrefs).toEqual({timer: 'popup', tasks: 'inline', notes: 'popup'});
    expect((await browser.state()).ui.theme).toBe('dark');
    await run.app.close();
    run = null;

    run = await launchDexerion({ ...options, profile });
    browser = connect(run);
    await expect.poll(async () => Boolean(await browser.activeUrl())).toBe(true);
    expect(await browser.tourOpen()).toBe(false);
    expect(await browser.toolPrefs()).toEqual({timer: 'popup', tasks: 'inline', notes: 'popup'});
  } finally {
    try { if (run) await run.app.close(); }
    finally { remove(profile); }
  }
});


test('disabling the recurring welcome page from Settings survives a packaged restart', async () => {
  test.skip(!process.env.DEX_E2E_PACKAGED_EXECUTABLE, 'Needs a normal packaged startup, without development welcome suppression');
  const profile = profileDir();
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({
    restoreSession: false, welcomeDaily: true, autoUpdate: false,
    // This check covers Welcome, not the separately tested native release
    // dialog. Model a disposable user who has already seen this version.
    whatsNewSeenVersion: '999.0.0',
  }));
  let run;
  try {
    run = await launchDexerion({ ...options, profile, chromiumSandbox: true });
    let browser = connect(run);
    await expect.poll(browser.activeUrl).toMatch(/^dexerion:\/\/welcome/);
    expect(await browser.tourOpen()).toBe(false); // a fresh packaged profile never auto-opens setup
    await browser.invoke('dex:new-tab', settingsUrl, false);
    const toggle = 'document.getElementById("welcome")';
    await expect.poll(() => browser.page(settingsUrl,
      toggle + '?.checked === true && typeof ' + toggle + '?.onchange === "function"')).toBe(true);
    expect(await browser.page(settingsUrl, toggle + '.getAttribute("aria-label")')).toBe('Show welcome page on startup');
    await browser.page(settingsUrl, toggle + '.click()');
    await expect.poll(async () => JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8')).welcomeDaily).toBe(false);
    await run.app.close();
    run = null;

    run = await launchDexerion({ ...options, profile, chromiumSandbox: true });
    browser = connect(run);
    await expect.poll(browser.activeUrl).toBe('dexerion://newtab');
    expect((await browser.state()).tabs.some(t => t.url.startsWith('dexerion://welcome'))).toBe(false);
  } finally {
    try { if (run) await run.app.close(); }
    finally { remove(profile); }
  }
});
