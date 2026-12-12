'use strict';
const { test, expect } = require('@playwright/test');
const { launchDexerion } = require('./app');
const { sidebarSettings } = require('./sidebar-settings');
const fs = require('node:fs');
const inlineButton = (win,id) => win.locator('#sidebar-tool-icons [data-tool-id="' + id + '"]');

test('Tasks and Focus timer are in the sidebar by default and tools persist', async () => {
  const run = await launchDexerion({ attempts: 1 });
  const { win } = run;
  const errors = [];
  win.on('pageerror', error => errors.push(error.message));
  const settings = sidebarSettings(run);
  try {
    await settings.open();
    expect(await settings.get('Focus timer placement')).toBe('inline');
    expect(await settings.get('Tasks placement')).toBe('inline');
    expect(await settings.get('Quick notes placement')).toBe('off');
    await settings.set('Quick notes placement', 'inline');
    await settings.set('Stopwatch placement', 'popup');
    await settings.set('Sidebar mode', 'expanded');
    await settings.close();
    await expect(win.locator('#sidebar-tool-inline')).toBeHidden();
    await inlineButton(win,'timer').press('Enter');
    await expect(win.locator('#rail-timer')).toBeVisible();
    await expect(win.locator('#rail-tasks')).toBeHidden();
    await expect(win.locator('#rt-time')).toHaveText(/\d{2}:\d{2}/);
    await win.getByLabel('Timer settings').click();
    await win.locator('#rt-sound').selectOption('off');
    await win.getByLabel('Timer settings').click();
    await win.locator('#rt-toggle').click();
    await expect(win.locator('#rt-phase')).toHaveText('Work');
    await win.locator('#rt-reset').click();
    await expect(win.locator('#rt-phase')).toHaveText('Ready');
    await inlineButton(win,'tasks').press('Enter');
    await win.locator('#tk-add-toggle').click();
    await win.locator('#tk-title').fill('Sidebar fixture task');
    await win.locator('#tk-date').fill('2035-01-17');
    await win.locator('#tk-add').click();
    await expect(win.locator('#tk-list').getByText('Sidebar fixture task',{exact:true})).toBeVisible();
    const complete = win.locator('#tk-list').getByRole('button', {name:'Mark done: Sidebar fixture task'});
    await complete.focus();
    const bg = await win.evaluate(() => window.dexerion.invoke('dex:new-tab', 'about:blank', true));
    // Wait for the real shell state push before checking identity and focus.
    await expect(win.locator('.tab[data-tab-id="' + bg + '"]')).toHaveCount(1);
    await expect(complete).toBeFocused();
    await win.evaluate(id => window.dexerion.invoke('dex:close-tab', id), bg);
    await inlineButton(win,'notes').press('Enter');
    await win.getByLabel('Local notes').fill('A persistent local note');
    await win.getByRole('button', { name: 'Save note' }).click();
    await expect(win.getByLabel('Notes status')).toHaveText('Note saved.');
    const stopwatch = win.getByRole('button', { name: 'Open Stopwatch' });
    await stopwatch.click();
    const dialog = win.getByRole('dialog', { name: 'Stopwatch' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('Elapsed time')).toHaveText('00:00:00');
    await win.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(stopwatch).toBeFocused();

    // Confirm the saved choices before exercising a new renderer. Explicitly
    // flush the test profile so a busy runner cannot race Chromium's debounce.
    await expect.poll(() => win.evaluate(() => ({
      rail: JSON.parse(localStorage.getItem('dexerion.tabSidebar.v1') || '{}').railMode,
      notes: JSON.parse(localStorage.getItem('dexerion.sidebarTools.v1') || '{}').notes,
    }))).toEqual({ rail: 'expanded', notes: 'inline' });
    await run.app.evaluate(({ BrowserWindow }) => {
      const shell = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('shell.html'));
      shell.webContents.session.flushStorageData();
    });
    await win.reload({ waitUntil: 'load' });
    try {
      await expect(win.locator('#tabstrip')).toHaveClass(/rail-open/);
      await inlineButton(win,'notes').press('Enter');
      await expect(win.getByLabel('Local notes')).toHaveValue('A persistent local note');
    } catch (error) {
      const restored = await win.evaluate(() => ({
        url: location.href,
        ready: document.readyState,
        bridge: Boolean(window.dexerion),
        rail: localStorage.getItem('dexerion.tabSidebar.v1'),
        placements: localStorage.getItem('dexerion.sidebarTools.v1'),
        railModule: Boolean(window.DexTabRail),
        toolsModule: Boolean(window.DexSidebarTools),
        controls: Array.from(document.querySelectorAll('[data-rail-pref]'), el => [el.dataset.railPref, el.value]),
        panels: [...document.querySelectorAll('.sidebar-tool-panel')].map(el => el.getAttribute('aria-label')),
      }));
      console.error('Sidebar tool reload:', JSON.stringify({ errors, restored }));
      throw error;
    }
    await expect(stopwatch).toBeVisible();
    await settings.open();
    await settings.set('Focus timer placement', 'off');
    await settings.set('Sidebar mode', 'compact');
    await settings.close();
    await expect(win.getByRole('button', {name:'Open Focus timer',exact:true})).toHaveCount(0);
    await expect(win.getByRole('button', {name:'Open Tasks',exact:true})).toBeVisible();
    const notesIcon = win.getByRole('button', { name: 'Open Quick notes' });
    await expect(notesIcon).toBeVisible();
    await notesIcon.click();
    const notes = win.getByRole('dialog', { name: 'Quick notes' });
    await expect(notes.getByLabel('Local notes')).toHaveValue('A persistent local note');
    await notes.getByRole('button', { name: 'Close sidebar tool' }).click();
    await expect(notes).toBeHidden();
  } finally {
    await run.app.close();
    fs.rmSync(run.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('the local tool catalog opens from compact mode', async ({}, testInfo) => {
  const run = await launchDexerion({ attempts: 1 });
  const { win } = run;
  const settings = sidebarSettings(run);
  try {
    await settings.open();
    await settings.set('Sidebar mode', 'compact');
    for (const name of ['Focus timer', 'Tasks', 'Stopwatch']) {
      await settings.set(name + ' placement', 'popup');
    }
    await settings.close();
    async function use(name, check) {
      const icon = win.getByRole('button', { name: 'Open ' + name, exact: true });
      await icon.click();
      const dialog = win.getByRole('dialog', { name, exact: true });
      await expect(dialog).toBeVisible();
      await check(dialog);
      await dialog.getByRole('button', { name: 'Close sidebar tool' }).click();
      await expect(dialog).toBeHidden();
    }
    await use('Focus timer', async dialog => { await expect(dialog.locator('#rt-time')).toHaveText(/\d{2}:\d{2}/); });
    await use('Tasks', async dialog => { await expect(dialog.getByRole('button', { name: 'Add task' }).first()).toBeVisible(); });
    await use('Stopwatch', async dialog => {
      await dialog.getByRole('button', { name: 'Start' }).click();
      await expect(dialog.getByLabel('Elapsed time')).not.toHaveText('00:00:00');
      await dialog.screenshot({path:testInfo.outputPath('compact-stopwatch.png'),animations:'disabled'});
      await dialog.getByRole('button', { name: 'Reset' }).click();
      await expect(dialog.getByLabel('Elapsed time')).toHaveText('00:00:00');
    });
  } finally {
    await run.app.close();
    fs.rmSync(run.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('Now Playing pauses and resumes real audio without muting it or touching other tabs', async ({}, testInfo) => {
  const http = require('node:http');
  const rate = 16000;
  const tone = Buffer.alloc(44 + rate * 2);
  tone.write('RIFF', 0); tone.writeUInt32LE(tone.length - 8, 4); tone.write('WAVEfmt ', 8);
  tone.writeUInt32LE(16, 16); tone.writeUInt16LE(1, 20); tone.writeUInt16LE(1, 22);
  tone.writeUInt32LE(rate, 24); tone.writeUInt32LE(rate * 2, 28);
  tone.writeUInt16LE(2, 32); tone.writeUInt16LE(16, 34); tone.write('data', 36);
  tone.writeUInt32LE(tone.length - 44, 40);
  for (let i = 0; i < rate; i++) tone.writeInt16LE(Math.round(Math.sin(i * Math.PI * 880 / rate) * 7000), 44 + i * 2);
  const fixture = http.createServer((req, res) => {
    if (req.url === '/tone.wav') { res.writeHead(200, { 'Content-Type': 'audio/wav' }); res.end(tone); return; }
    const quiet = req.url === '/quiet';
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<!doctype html><title>' + (quiet ? 'Muted fixture' : 'Audio fixture') +
      '</title><audio preload="auto" loop ' + (quiet ? 'muted ' : '') + 'src="/tone.wav"></audio>');
  });
  await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + fixture.address().port;
  let run;
  try {
    run = await launchDexerion({ attempts: 1 });
    const { app, win } = run;
    const settings = sidebarSettings(run);
    const invoke = (ch, ...args) => win.evaluate(([name, values]) => window.dexerion.invoke(name, ...values), [ch, args]);
    const nativeAudio = (path, command) => app.evaluate(({ webContents }, [url, command]) => {
      const wc = webContents.getAllWebContents().find(item => item.getURL() === url);
      if (!wc) return null;
      if (command === 'play') return wc.executeJavaScript('document.querySelector("audio").play().then(() => true)', true);
      if (command === 'pause') return wc.executeJavaScript('document.querySelector("audio").pause()');
      if (command === 'position') return wc.executeJavaScript(`(() => {
        const audio = document.querySelector('audio');
        return { paused:audio.paused, position:audio.currentTime };
      })()`);
      return { audible: wc.isCurrentlyAudible(), muted: wc.isAudioMuted(), listeners: wc.listenerCount('audio-state-changed') };
    }, [origin + path, command]);
    await settings.open();
    expect(await settings.get('Now Playing placement')).toBe('off');
    await settings.set('Sidebar mode', 'expanded');
    await settings.set('Now Playing placement', 'popup');
    await settings.close();
    const icon = win.getByRole('button', { name: 'Open Now Playing', exact: true });
    const dialog = win.getByRole('dialog', { name: 'Now Playing' });
    await expect(icon).toBeVisible();

    const audio = await invoke('dex:new-tab', origin + '/play', false);
    await expect.poll(() => nativeAudio('/play')).toMatchObject({ listeners: 0 });
    expect(await nativeAudio('/play', 'play')).toBe(true);
    await expect.poll(() => nativeAudio('/play')).toMatchObject({ audible: true, listeners: 0 });
    await invoke('dex:new-tab', origin + '/quiet', false);
    await expect.poll(() => nativeAudio('/quiet')).not.toBeNull();
    expect(await nativeAudio('/quiet', 'play')).toBe(true);
    await invoke('dex:new-tab', 'about:blank', false);

    await icon.click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Audio fixture');
    await expect(dialog).not.toContainText('Muted fixture');
    await expect.poll(() => nativeAudio('/play')).toMatchObject({ listeners: 1 });
    const transport = dialog.locator('.sidebar-media-transport');
    await transport.focus();
    await transport.press('Enter');
    await expect(transport).toHaveAccessibleName('Resume Audio fixture');
    await expect(transport).toBeFocused();
    await expect(dialog).toContainText('Player paused');
    await dialog.screenshot({path:testInfo.outputPath('now-playing-paused.png'),animations:'disabled'});
    await expect.poll(() => nativeAudio('/play')).toMatchObject({ audible:false, muted:false });
    const held = await nativeAudio('/play', 'position');
    expect(held.paused).toBe(true);
    expect(await nativeAudio('/quiet', 'position')).toMatchObject({ paused:false });
    await win.keyboard.press('Escape');
    await icon.click();
    await expect(transport).toHaveAccessibleName('Resume Audio fixture');
    expect(await nativeAudio('/play', 'position')).toEqual(held);
    await transport.click();
    await expect(transport).toHaveAccessibleName('Pause Audio fixture');
    await expect.poll(() => nativeAudio('/play')).toMatchObject({ audible:true, muted:false });
    await expect.poll(() => nativeAudio('/play', 'position')).toMatchObject({ paused:false });
    await dialog.getByRole('button', { name: 'Mute Audio fixture' }).click();
    await expect.poll(() => nativeAudio('/play')).toMatchObject({ muted: true });
    await expect(dialog).toContainText('Muted');
    await dialog.getByRole('button', { name: 'Unmute Audio fixture' }).click();
    await expect.poll(() => nativeAudio('/play')).toMatchObject({ audible: true, muted: false });
    await dialog.getByRole('button', { name: 'Switch to Audio fixture' }).click();
    await expect.poll(async () => (await invoke('dex:get-state')).active).toBe(audio);
    await expect(dialog).toBeHidden();
    await expect.poll(() => nativeAudio('/play')).toMatchObject({ listeners: 0 });

    await settings.open();
    await settings.set('Now Playing placement', 'inline');
    await settings.close();
    await inlineButton(win,'nowPlaying').press('Enter');
    const panel = win.locator('#sidebar-tool-inline').getByRole('region', { name: 'Now Playing' });
    await expect(panel).toContainText('Audio fixture');
    await nativeAudio('/play', 'pause');
    await expect(panel.locator('.sidebar-media-status')).toHaveText('No tabs are playing audio in this window.');
    await settings.open();
    await settings.set('Now Playing placement', 'off');
    await settings.close();
    await expect(panel).toBeHidden();
    await expect.poll(() => nativeAudio('/play')).toMatchObject({ listeners: 0 });
  } finally {
    try { if (run) await run.app.close(); }
    finally {
      if (run) fs.rmSync(run.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      await new Promise(resolve => fixture.close(resolve));
    }
  }
});

test('compact and expanded sidebar share the real S1-mock timer and Tasks state', async () => {
  const run = await launchDexerion({ attempts:1 });
  const {win} = run;
  const settings = sidebarSettings(run);
  const rpc = (channel,...args) => win.evaluate(([name,params]) => window.dexerion.invoke(name,...params),[channel,args]);
  try {
    await settings.open();
    await settings.set('Sidebar mode','compact');
    await settings.close();
    await rpc('dex:pomo-configure',{ sound:'off' });
    const rail = win.locator('#tabstrip'), start = win.locator('#rm-start'), clock = win.locator('#rm-open');
    await expect(rail).toHaveClass(/rail-collapsed/);
    await expect(start).toBeVisible();
    await start.focus();
    await expect(rail).toHaveClass(/rail-collapsed/);
    await start.press('Enter');
    await expect(clock).toBeFocused();
    await expect(clock).toBeVisible();
    await expect(win.locator('#rm-toggle')).toBeHidden();
    const stack = await win.getByRole('timer').evaluate(reading => {
      const [mm, ss] = [...reading.querySelectorAll('span')].map(el=>el.getBoundingClientRect());
      return mm.width>0 && ss.width>0 && ss.top>=mm.bottom;
    });
    expect(stack).toBe(true);

    await clock.press('Enter');
    const focus = win.getByRole('dialog',{name:'Focus timer'});
    await expect(focus).toBeVisible();
    await expect(focus.locator('#rt-phase')).toHaveText('Work');
    await focus.getByRole('button',{name:'Pause focus timer'}).click();
    await expect(focus.locator('#rt-phase')).toHaveText('Work · paused');
    await win.keyboard.press('Escape');
    await expect(clock).toBeFocused();

    const tasks = win.locator('#tm-open');
    await tasks.click();
    const list = win.getByRole('dialog',{name:'Tasks'});
    await list.getByRole('button',{name:'Add task'}).first().click();
    await list.getByRole('textbox',{name:'Task title'}).fill('Draft across sidebar modes');
    await win.keyboard.press('Escape');
    await expect(tasks).toBeFocused();
    await settings.open();
    await settings.set('Sidebar mode','expanded');
    await settings.close();
    await inlineButton(win,'timer').press('Enter');
    await expect(win.locator('#sidebar-tool-inline #rt-phase')).toHaveText('Work · paused');
    await inlineButton(win,'tasks').press('Enter');
    await expect(win.locator('#sidebar-tool-inline #tk-title')).toHaveValue('Draft across sidebar modes');
    await win.locator('#tk-date').fill('2030-01-27');
    await win.locator('#tk-add').click();
    await expect(win.locator('#tk-list')).toContainText('Draft across sidebar modes');
    await expect.poll(async () => (await rpc('dex:tasks-list')).some(t=>t.title==='Draft across sidebar modes')).toBe(true);

    await run.app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()
      .find(w => w.webContents.getURL().includes('shell.html')).setSize(700,430));
    for (const [id,action] of [['timer','#rt-toggle'],['tasks','#tk-add-toggle']]) {
      await inlineButton(win,id).press('Enter');
      await expect.poll(() => win.locator(action).evaluate(button => {
        button.scrollIntoView({ block:'nearest' });
        const r = button.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      })).toBe(true);
    }
  } finally {
    try { await run.app.close(); }
    finally { fs.rmSync(run.profile,{recursive:true,force:true,maxRetries:5,retryDelay:200}); }
  }
});

test('expanded Inline launchers reveal one real panel and collapse after leaving it', async ({}, testInfo) => {
  const run = await launchDexerion({ attempts:1 });
  const {win} = run;
  try {
    await expect.poll(() => win.evaluate(() => !!window.DexSidebarToolSettings)).toBe(true);
    await win.evaluate(() => {
      window.DexSidebarRailSettings.apply({railMode:'expanded'});
      window.DexSidebarToolSettings.apply(Object.fromEntries(window.DexSidebarTools.catalog.map(({id}) => [id,'inline'])));
    });
    const rail = win.locator('#tabstrip'), area = rail.locator('#sidebar-tool-inline');
    const notes = inlineButton(win,'notes'), stopwatch = inlineButton(win,'stopwatch');
    await expect(rail.locator('#sidebar-tool-icons [data-placement="inline"]')).toHaveCount(5);
    for (const removed of ['calculator','units','clock','random','text']) await expect(inlineButton(win,removed)).toHaveCount(0);
    await expect(notes).toHaveCSS('border-top-left-radius','50%');
    await expect(inlineButton(win,'tasks')).toHaveCSS('width','36px');
    await expect(area).toBeHidden();
    await rail.screenshot({path:testInfo.outputPath('sidebar-inline-icons.png'),animations:'disabled'});
    await notes.hover();
    const panel = area.getByRole('region',{name:'Quick notes'});
    await expect(panel).toBeVisible();
    await panel.getByLabel('Local notes').hover();
    await win.waitForTimeout(1100);
    await expect(panel).toBeVisible();
    await rail.screenshot({path:testInfo.outputPath('sidebar-inline-hover.png'),animations:'disabled'});
    const address = win.locator('#omnibox');
    // Being on the launcher still belongs to the inline widget, even with the pointer elsewhere.
    await notes.focus();
    await address.hover();
    await win.waitForTimeout(1150);
    await expect(notes).toBeFocused();
    await expect(panel).toBeVisible();
    await address.focus();
    await win.waitForTimeout(350);
    await expect(panel).toBeVisible();
    await expect(panel).toBeHidden({timeout:2200});
    await stopwatch.press('Enter');
    const reading = area.getByRole('region',{name:'Stopwatch'});
    await expect(reading).toBeFocused();
    await expect(reading.getByLabel('Elapsed time')).toHaveText('00:00:00');
    await win.keyboard.press('Escape');
    await expect(area).toBeHidden();
    await expect(stopwatch).toBeFocused();

    await notes.hover();
    await notes.press('Enter');
    await expect(panel).toBeFocused();
    await win.keyboard.press('Control+Shift+E');
    const query = win.locator('#command-query');
    await expect(query).toBeFocused();
    await expect(panel).toBeVisible();
    // A fresh Escape belongs to the top modal. More keydowns without keyup must not close Notes.
    await win.keyboard.down('Escape');
    try {
      await expect(query).toBeHidden();
      await win.keyboard.down('Escape');
      await expect(panel).toBeVisible();
      await expect(panel).toBeFocused();
    } finally {
      await win.keyboard.up('Escape');
    }
    await win.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(notes).toBeFocused();
    await win.waitForTimeout(1100);
    await expect(panel).toBeHidden();
    await address.hover();
    await notes.hover();
    await expect(panel).toBeVisible();
  } finally {
    await run.app.close();
    fs.rmSync(run.profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
});
