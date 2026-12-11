'use strict';
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchDexerion } = require('./app');

const options = { attempts: 2, chromiumSandbox: true };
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
  async function reach(...headings) {
    for (const heading of headings) {
      await click('tour-next');
      await expect.poll(() => tour('document.activeElement.id')).toBe(heading);
      expect(await tour('document.documentElement.scrollWidth <= innerWidth')).toBe(true);
    }
  }
  async function openSetup() {
    await invoke('dex:new-tab', settingsUrl, false);
    await expect.poll(() => page(settingsUrl, 'Boolean(document.getElementById("setup-tour-open")?.onclick)')).toBe(true);
    await page(settingsUrl, 'document.getElementById("setup-tour-open").click()');
    await ready();
  }
  return { invoke, page, tour, click, state, tourOpen, activeUrl, ready, reach, toolPrefs, openSetup };
}

test('a fresh profile opens New Tab, with optional setup in Settings', async ({}, info) => {
  const profile = profileDir();
  let run;
  try {
    run = await launchDexerion({ ...options, profile });
    let browser = connect(run);
    await expect.poll(browser.activeUrl).toBe('dexerion://newtab');
    expect(await browser.tourOpen()).toBe(false);
    await browser.openSetup();
    expect(await browser.toolPrefs()).toEqual({timer: 'inline', tasks: 'inline'});
    const chrome = () => run.win.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      rail: getComputedStyle(document.getElementById('tabstrip')).backgroundColor,
      address: getComputedStyle(document.getElementById('omnibox')).backgroundColor,
    }));
    const before = await chrome();
    const tourId = (await browser.state()).active;
    await browser.tour(`document.querySelector('[name=theme][value=light]').click()`);
    await expect.poll(async () => (await chrome()).theme).toBe('light');
    const themed = await chrome();
    const mockup = await browser.tour(`(() => {
      const root = document.querySelector('#tour-size-preview');
      const rail = root.querySelector('.tour-sample-rail').getBoundingClientRect();
      const page = root.querySelector('.tour-sample-page').getBoundingClientRect();
      const search = root.querySelector('.tour-sample-search').getBoundingClientRect();
      return { visible:!root.hidden, railLeft:rail.right<=page.left+1,
        searchFits:search.left>=page.left && search.right<=page.right,
        inert:root.querySelector('.tour-sample-window').inert };
    })()`);
    expect(mockup).toEqual({visible:true,railLeft:true,searchFits:true,inert:true});
    const preview = await run.app.evaluate(async ({webContents}) => {
      const page = webContents.getAllWebContents().find(wc=>wc.getURL() === 'dexerion://onboarding');
      return page ? (await page.capturePage()).toPNG().toString('base64') : null;
    });
    if (preview) await info.attach('quick-setup-new-tab-light', {
      body: Buffer.from(preview,'base64'), contentType:'image/png',
    });
    expect(themed.rail).not.toBe(before.rail);
    expect(themed.address).not.toBe(before.address);
    expect((await browser.state()).ui.theme).toBe('dark');
    const normalId = (await browser.state()).tabs.find(tab=>tab.url===settingsUrl).id;
    await browser.invoke('dex:activate-tab', normalId);
    await expect.poll(chrome).toEqual(before);
    await browser.invoke('dex:activate-tab', tourId);
    await expect.poll(chrome).toEqual(themed);
    await browser.reach('accent-title', 'search-title');
    await browser.tour(`document.querySelector('[name=search-engine][value=bing]').click()`);
    await browser.reach('nim-title', 'sizing-title');
    await browser.tour(`const size = document.getElementById('tour-size'); size.value = '0'; size.dispatchEvent(new Event('input'));`);
    await browser.reach('tools-title');
    await browser.tour('document.getElementById("tour-timer").value="off"');
    await browser.click('tour-skip');
    await expect.poll(browser.tourOpen).toBe(false);
    expect(await browser.toolPrefs()).toEqual({timer: 'inline', tasks: 'inline'});
    expect((await browser.state()).ui.theme).toBe('dark');
    await expect.poll(chrome).toEqual(before);
    const settings = JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8'));
    expect(settings.onboardingDecision).toBe('skipped');
    expect(settings.uiZoom).not.toBe(0);
    expect(settings.searchEngine).not.toBe('bing');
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
    await browser.reach('accent-title');
    await browser.tour(`document.querySelector('[data-accent="#1f6f6b"]').click()`);
    await browser.reach('search-title');
    await browser.tour(`document.querySelector('[name=search-engine][value=duckduckgo]').click()`);
    await browser.reach('nim-title');
    const setupTab = (await browser.state()).active;
    expect(await browser.tour('document.getElementById("tour-next").textContent')).toBe('Skip this step');
    await browser.click('tour-nim-settings');
    await expect.poll(browser.activeUrl).toMatch(/^dexerion:\/\/settings\/?#assistant$/);
    await browser.invoke('dex:activate-tab', setupTab);
    await expect.poll(browser.activeUrl).toBe(tourUrl);
    await browser.reach('sizing-title');
    await browser.tour(`{ const size = document.getElementById('tour-size'); size.value = '0'; size.dispatchEvent(new Event('input')); }`);
    await browser.click('tour-back');
    await expect.poll(() => browser.tour('document.activeElement.id')).toBe('nim-title');
    await browser.reach('sizing-title');
    expect(await browser.tour('document.getElementById("tour-size").getAttribute("aria-valuetext")')).toBe('Level 0 of 10');
    await browser.reach('tools-title');
    await browser.tour('document.getElementById("tour-timer").value="popup";document.getElementById("tour-notes").value="popup"');
    await browser.reach('shortcuts-title');
    await browser.click('tour-next');
    await expect.poll(browser.tourOpen).toBe(false);
    await expect.poll(browser.activeUrl).toBe('dexerion://settings');
    await expect.poll(browser.toolPrefs).toEqual({timer: 'popup', tasks: 'inline', notes: 'popup'});
    expect((await browser.state()).ui.theme).toBe('dark');
    expect((await browser.state()).ui.uiZoom).toBe(0);
    const settings = JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8'));
    expect(settings.searchEngine).toBe('duckduckgo');
    expect(settings.accent).toBe('#1f6f6b');
    expect(settings.onboardingDecision).toBe('finished');
    await run.app.close();
    run = null;

    run = await launchDexerion({ ...options, profile });
    browser = connect(run);
    await expect.poll(async () => Boolean(await browser.activeUrl())).toBe(true);
    expect(await browser.tourOpen()).toBe(false);
    expect(await browser.toolPrefs()).toEqual({timer: 'popup', tasks: 'inline', notes: 'popup'});
    expect((await browser.state()).ui.uiZoom).toBe(0);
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
    const welcomeUrl = await browser.activeUrl();
    const offer = 'document.getElementById("start-setup")';
    await expect.poll(() => browser.page(welcomeUrl, `${offer}?.hidden === false && ${offer}.disabled === false`)).toBe(true);
    await browser.page(welcomeUrl, `${offer}.click()`);
    await browser.ready();
    await browser.click('tour-skip');
    await expect.poll(browser.activeUrl).toBe(welcomeUrl);
    expect(await browser.tourOpen()).toBe(false);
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
