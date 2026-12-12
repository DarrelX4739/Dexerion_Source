'use strict';
const { test, expect } = require('@playwright/test');
const { launchDexerion } = require('./app');
const fs = require('node:fs');

test('Settings changes the actual rail and address palette and preserves custom accents on restart', async ({}, testInfo) => {
  let run, profile;
  const invoke = (channel, ...args) => run.win.evaluate(([name, values]) => window.dexerion.invoke(name, ...values), [channel, args]);
  const inPage = (url, expression) => run.app.evaluate(({ webContents }, [target, source]) => {
    const page = webContents.getAllWebContents().find(wc => wc.getURL() === target);
    return page ? page.executeJavaScript(source) : null;
  }, [url, expression]);
  const atSettings = expression => inPage('dexerion://settings', expression);
  const shellAccent = () => run.win.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
  function expectReady() {
    return expect.poll(() => atSettings('document.getElementById("accentHex").disabled')).toBe(false);
  }
  const readPage = `(() => {
    const html = document.documentElement, css = getComputedStyle(html);
    const contrast = document.createElement('span');
    contrast.style.color = 'var(--accent-ink)';
    document.body.append(contrast);
    const color = getComputedStyle(contrast).color;
    contrast.remove();
    return { mode: html.dataset.theme, scheme: css.colorScheme, accent: css.getPropertyValue('--accent').trim(), color };
  })()`;
  async function checkChrome(theme, layout) {
    await run.win.evaluate(mode => window.DexSidebarRailSettings.apply({railMode:mode}), layout);
    await expect(run.win.locator('#tabstrip')).toHaveClass(new RegExp(layout === 'expanded' ? 'rail-open' : 'rail-collapsed'));
    await expect.poll(() => run.win.evaluate(light => {
      // Chromium may report color(srgb ...) for a mixed color. Let its
      // canvas resolve CSS colors to sRGB, then test luminance and contrast.
      const ctx = document.createElement('canvas').getContext('2d');
      const lum = color => {
        ctx.clearRect(0,0,1,1); ctx.fillStyle = color; ctx.fillRect(0,0,1,1);
        const [r,g,b,a] = ctx.getImageData(0,0,1,1).data;
        if (a < 250) return NaN;
        const linear = v => { v /= 255; return v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4; };
        return .2126*linear(r) + .7152*linear(g) + .0722*linear(b);
      };
      return ['#tabstrip','#toolbar','#omnibox'].every(sel => {
        const node = document.querySelector(sel), styles = getComputedStyle(node);
        const bg = lum(styles.backgroundColor), fg = lum(styles.color);
        return node.getBoundingClientRect().width > 0 && styles.colorScheme === (light ? 'light' : 'dark') &&
          (light ? bg > .65 : bg < .1) && (Math.max(bg,fg)+.05)/(Math.min(bg,fg)+.05) >= 4.5;
      });
    }, theme === 'light'), {message:theme+' '+layout+' rail, toolbar and address field paint readable colors'}).toBe(true);
    // Only this throwaway instance's browser chrome is captured. Never sample
    // the desktop, native tab content, other windows, or a real profile.
    const state = await invoke('dex:get-state');
    const sample = new Set(['dexerion://settings', 'dexerion://bookmarks']);
    expect(state.tabs.every(t => sample.has(t.url))).toBe(true);
    expect(state.tabs.find(t => t.id === state.active)?.url).toBe('dexerion://settings');
    for (const [part, selector] of [['rail', '#tabstrip'], ['address', '#toolbar']]) {
      await run.win.locator(selector).screenshot({path:testInfo.outputPath(
        'appearance-' + theme + '-' + layout + '-' + part + '.png'), animations:'disabled', caret:'hide'});
    }
  }
  async function checkAssistant(theme) {
    const panel = run.win.getByRole('complementary', { name: 'Dexerion AI' });
    await run.win.locator('#ai-btn').click();
    await expect(panel).toBeVisible();
    const prompt = panel.getByRole('textbox', { name: 'Ask Dexi' });
    await expect(prompt).toBeVisible();
    await expect(prompt).toHaveCSS('color-scheme', theme);
    await expect(panel.locator('.ai-taskbar')).toHaveCSS('color-scheme', theme);
    const connect = panel.locator('#ai-keywarn-action');
    await expect(connect).toBeVisible();
    // Sample the actual backdrop, including the sidebar gradient and the
    // translucent warning tint; computed backgroundColor alone is transparent.
    const banner = await panel.locator('.ai-keywarn').screenshot({ animations: 'disabled' });
    const contrast = await connect.evaluate(async (button, png) => {
      const bytes = Uint8Array.from(atob(png), c => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d');
      const lum = () => {
        const linear = v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; };
        const [r,g,b,a] = ctx.getImageData(0,0,1,1).data;
        return a >= 250 ? .2126 * linear(r) + .7152 * linear(g) + .0722 * linear(b) : NaN;
      };
      ctx.drawImage(bitmap, 3, 3, 1, 1, 0, 0, 1, 1); // inside the banner's empty padding
      bitmap.close();
      const bg = lum();
      const ratioFor = node => {
        ctx.fillStyle = getComputedStyle(node).color;
        ctx.fillRect(0,0,1,1);
        const fg = lum();
        return (Math.max(bg,fg) + .05) / (Math.min(bg,fg) + .05);
      };
      return { connect: ratioFor(button), explanation: ratioFor(document.getElementById('ai-keywarn-text')) };
    }, banner.toString('base64'));
    expect(contrast.connect).toBeGreaterThanOrEqual(4.5);
    expect(contrast.explanation).toBeGreaterThanOrEqual(4.5);
    await panel.screenshot({ path: testInfo.outputPath('appearance-' + theme + '-dexi.png'),
      animations: 'disabled', caret: 'hide' });
    const assertReadable = (field, placeholder, state) => expect.poll(() =>
      field.evaluate((node, pseudo) => {
        const ctx = document.createElement('canvas').getContext('2d');
        const layers = [];
        for (let el = node; el; el = el.parentElement) layers.unshift(getComputedStyle(el).backgroundColor);
        const paint = color => { ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); };
        const lum = () => {
          const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
          const linear = n => { n /= 255; return n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4; };
          return a === 255 ? .2126 * linear(r) + .7152 * linear(g) + .0722 * linear(b) : 0;
        };
        layers.forEach(paint);
        const bg = lum();
        const text = getComputedStyle(node, pseudo ? '::placeholder' : null);
        ctx.globalAlpha = Number(text.opacity);
        paint(text.color);
        const fg = lum();
        return (Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05);
      }, placeholder), { message: theme + ' Dexi ' + state + ' contrast' }).toBeGreaterThanOrEqual(4.5);
    const setup = panel.locator('#ai-setup');
    const key = setup.locator('#ai-key');
    await connect.click();
    await expect(setup).toBeVisible();
    await expect(key).toHaveValue('');
    await expect(prompt).toHaveValue('');
    await assertReadable(setup.locator('#ai-key-help'), false, 'setup instructions');
    for (const [label, focused, resting] of [['composer', prompt, key], ['api-key', key, prompt]]) {
      await focused.focus();
      await expect(focused).toBeFocused();
      await assertReadable(focused, true, label + ' focused placeholder');
      await assertReadable(resting, true, label + ' alternate resting placeholder');
      await panel.screenshot({ path: testInfo.outputPath('appearance-' + theme + '-dexi-' + label + '.png'),
        animations: 'disabled', caret: 'hide' });
    }
    await run.win.locator('#ai-btn').click();
    await expect(panel).toBeHidden();
  }

  try {
    run = await launchDexerion({ attempts: 1 });
    profile = run.profile;
    await expect.poll(async () => Boolean((await invoke('dex:get-state')).active)).toBe(true);
    await expect(run.win.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect.poll(shellAccent).toBe('#1f6f6b');
    const seedIds = (await invoke('dex:get-state')).tabs.map(t => t.id);
    await invoke('dex:new-tab', 'dexerion://bookmarks', false);
    await expect.poll(() => inPage('dexerion://bookmarks', 'document.documentElement.dataset.theme')).toBe('dark');
    await invoke('dex:new-tab', 'dexerion://settings', false);
    await expectReady();
    for (const id of seedIds) await invoke('dex:close-tab', id);
    await checkChrome('dark', 'expanded');
    await checkAssistant('dark');
    await checkChrome('dark', 'compact');

    await atSettings('document.querySelector("[data-theme-opt=light]").click()');
    await expect(run.win.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect.poll(() => atSettings('document.querySelector("[data-theme-opt=light]").getAttribute("aria-pressed")')).toBe('true');
    await expect.poll(() => inPage('dexerion://bookmarks', 'document.documentElement.dataset.theme')).toBe('light');
    await expect.poll(() => atSettings('matchMedia("(prefers-color-scheme: light)").matches')).toBe(true);

    await checkChrome('light', 'compact');
    await checkChrome('light', 'expanded');
    await checkAssistant('light');
    const rose = `document.querySelector('[data-c="#ff6b9d"]')`;
    await atSettings(rose + '.click()');
    await expect.poll(shellAccent).toBe('#ff6b9d');
    await expect.poll(() => atSettings(rose + '.getAttribute("aria-pressed")')).toBe('true');

    await atSettings(`(() => {
      const picker = document.getElementById('customAccent');
      picker.value = '#28516a';
      picker.dispatchEvent(new Event('change', {bubbles: true}));
    })()`);
    await expect.poll(shellAccent).toBe('#28516a');

    await atSettings(`(() => {
      const hex = document.getElementById('accentHex');
      hex.value = '#112244';
      hex.dispatchEvent(new Event('change', {bubbles: true}));
    })()`);
    await expect.poll(shellAccent).toBe('#112244');
    await expect.poll(() => atSettings(readPage)).toEqual({
      mode: 'light', scheme: 'light', accent: '#112244', color: 'rgb(255, 255, 255)',
    });
    await expect.poll(() => inPage('dexerion://bookmarks', 'document.documentElement.style.getPropertyValue("--accent")')).toBe('#112244');

    await invoke('dex:settings-save', {theme: 'invalid', accent: 'transparent'});
    await expect(run.win.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect.poll(shellAccent).toBe('#112244');

    await run.app.close();
    run = null;
    run = await launchDexerion({ attempts: 1, profile });
    await expect(run.win.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect.poll(shellAccent).toBe('#112244');
    await expectReady();
    await expect.poll(() => atSettings('document.getElementById("accentHex").value')).toBe('#112244');
    await atSettings('document.getElementById("resetAccent").click()');
    await expect.poll(shellAccent).toBe('#1f6f6b');
    await expect.poll(() => atSettings(readPage)).toEqual({
      mode: 'light', scheme: 'light', accent: '#1f6f6b', color: 'rgb(255, 255, 255)',
    });
  } finally {
    try { if (run) await run.app.close(); }
    finally { if (profile) fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
  }
});

test('Settings sections open individually and keep deep links and browser Back', async () => {
  const run = await launchDexerion({ attempts:1 });
  const {win,app} = run;
  const inSettings = source => app.evaluate(({webContents},source) => {
    const page = webContents.getAllWebContents().find(wc => wc.getURL().startsWith('dexerion://settings'));
    return page?.executeJavaScript(source) ?? null;
  }, source);
  const visible = () => inSettings(`[...document.querySelectorAll('.settings-cards > .dx-card')]
    .filter(card=>getComputedStyle(card).display!=='none').map(card=>card.id)`);
  const visit = fragment => inSettings(`document.querySelector('.settings-links a[href$="${fragment}"]').click()`);
  try {
    await win.evaluate(() => window.dexerion.invoke('dex:new-tab','dexerion://settings#search-shortcuts',false));
    await expect.poll(visible).toEqual(['search']);
    await expect.poll(() => inSettings('location.hash')).toBe('#search-shortcuts');
    const started = await inSettings('performance.timeOrigin');
    await visit('#about');
    await expect.poll(visible).toEqual(['about']);
    await expect.poll(() => inSettings("document.activeElement.textContent")).toBe('About');
    await visit('#search');
    await expect.poll(visible).toEqual(['search']);
    await expect.poll(() => inSettings('scrollY')).toBe(0);
    await inSettings('history.back()');
    await expect.poll(visible).toEqual(['about']);
    await expect.poll(() => inSettings('performance.timeOrigin')).toBe(started);
    await expect.poll(() => inSettings('document.querySelector("[aria-current=page]").textContent')).toBe('About');
  } finally {
    await app.close();
    fs.rmSync(run.profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
});
