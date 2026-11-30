'use strict';
const { test, expect } = require('@playwright/test');
const { launchDexerion } = require('./app');
const { sidebarSettings } = require('./sidebar-settings');
const fs = require('node:fs');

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
    await settings.set('Calculator placement', 'popup');
    await settings.set('Sidebar mode', 'expanded');
    await settings.close();
    await expect(win.locator('#rail-timer')).toBeVisible();
    await expect(win.locator('#rail-tasks')).toBeVisible();
    await expect(win.locator('#rt-time')).toHaveText(/\d{2}:\d{2}/);
    await expect(win.getByRole('button', {name:'Add task'}).first()).toBeVisible();
    await win.getByLabel('Timer settings').click();
    await win.locator('#rt-sound').selectOption('off');
    await win.getByLabel('Timer settings').click();
    await win.locator('#rt-toggle').click();
    await expect(win.locator('#rt-phase')).toHaveText('Work');
    await win.locator('#rt-reset').click();
    await expect(win.locator('#rt-phase')).toHaveText('Ready');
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
    await win.getByLabel('Local notes').fill('A persistent local note');
    await win.getByRole('button', { name: 'Save note' }).click();
    await expect(win.getByLabel('Notes status')).toHaveText('Note saved.');
    const calculator = win.getByRole('button', { name: 'Open Calculator' });
    await calculator.click();
    const dialog = win.getByRole('dialog', { name: 'Calculator' });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('First number').fill('7');
    await dialog.getByLabel('Operation').selectOption('*');
    await dialog.getByLabel('Second number').fill('6');
    await expect(dialog.getByLabel('Calculator result')).toHaveText('42');
    await win.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(calculator).toBeFocused();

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
    await expect(calculator).toBeVisible();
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

test('the local tool catalog opens from compact mode', async () => {
  const run = await launchDexerion({ attempts: 1 });
  const { win } = run;
  const settings = sidebarSettings(run);
  try {
    await settings.open();
    await settings.set('Sidebar mode', 'compact');
    for (const name of ['Focus timer', 'Tasks', 'Unit converter', 'Stopwatch', 'World clock', 'Dice and coin', 'Text tools']) {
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
    await use('Unit converter', async dialog => {
      await dialog.getByLabel('Measurement').selectOption('Temperature');
      await dialog.getByLabel('From unit').selectOption('°F');
      await dialog.getByLabel('To unit').selectOption('°C');
      await dialog.getByLabel('Amount').fill('32');
      await expect(dialog.getByLabel('Conversion result')).toHaveText('0');
    });
    await use('Stopwatch', async dialog => {
      await dialog.getByRole('button', { name: 'Start' }).click();
      await expect(dialog.getByLabel('Elapsed time')).not.toHaveText('00:00:00');
      await dialog.getByRole('button', { name: 'Reset' }).click();
      await expect(dialog.getByLabel('Elapsed time')).toHaveText('00:00:00');
    });
    await use('World clock', async dialog => {
      await dialog.getByLabel('Time zone').selectOption('Australia/Sydney');
      await expect(dialog.getByLabel('Local time')).toHaveText(/\d+:\d{2}/);
    });
    await use('Dice and coin', async dialog => {
      await dialog.getByRole('button', { name: 'Flip coin' }).click();
      await expect(dialog.getByLabel('Roll or flip result')).toHaveText(/^(Heads|Tails)$/);
    });
    await use('Text tools', async dialog => {
      await dialog.getByLabel('Text to inspect').fill('three little words');
      await expect(dialog.getByLabel('Text counts')).toContainText('3 words');
    });
  } finally {
    await run.app.close();
    fs.rmSync(run.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('tab transport pauses real audio and hands off without reacting to muted previews', async ({}, testInfo) => {
  const http = require('node:http');
  const rate = 16000;
  const tone = Buffer.alloc(44 + rate * 2);
  tone.write('RIFF', 0); tone.writeUInt32LE(tone.length - 8, 4); tone.write('WAVEfmt ', 8);
  tone.writeUInt32LE(16, 16); tone.writeUInt16LE(1, 20); tone.writeUInt16LE(1, 22);
  tone.writeUInt32LE(rate, 24); tone.writeUInt32LE(rate * 2, 28);
  tone.writeUInt16LE(2, 32); tone.writeUInt16LE(16, 34); tone.write('data', 36);
  tone.writeUInt32LE(tone.length - 44, 40);
  for (let i = 0; i < rate; i++) tone.writeInt16LE(Math.round(Math.sin(i * Math.PI * 880 / rate) * 7000), 44 + i * 2);
  const player = (req,res) => {
    if (req.url === '/tone.wav') { res.writeHead(200, {'Content-Type':'audio/wav'}); res.end(tone); return; }
    res.writeHead(200, {'Content-Type':'text/html'});
    res.end('<!doctype html><title>Media</title><audio preload="auto" loop ' +
      (req.url === '/muted' ? 'muted ' : '') + 'src="/tone.wav"></audio>');
  };
  const inner = http.createServer(player);
  await new Promise(resolve => inner.listen(0,'127.0.0.1',resolve));
  const innerUrl = 'http://127.0.0.1:' + inner.address().port + '/embedded';
  const outer = http.createServer((req,res)=>{
    if (req.url === '/embedded-tab') {
      res.writeHead(200,{'Content-Type':'text/html'});
      res.end('<!doctype html><title>Embedded audio</title><iframe src="' + innerUrl + '"></iframe>');
      return;
    }
    player(req,res);
  });
  await new Promise(resolve => outer.listen(0,'127.0.0.1',resolve));
  const base = 'http://127.0.0.1:' + outer.address().port;
  let run;
  try {
    run = await launchDexerion({ attempts:1 });
    const {app,win} = run;
    await win.evaluate(() => window.DexSidebarRailSettings.apply({railMode:'expanded'}));
    const invoke = (name,...args) => win.evaluate(([name,args])=>window.dexerion.invoke(name,...args),[name,args]);
    const media = (route, command) => app.evaluate(({webContents},[url,innerUrl,command])=>{
      const wc=webContents.getAllWebContents().find(item=>item.getURL()===url);
      const frame=innerUrl ? wc?.mainFrame.frames.find(frame=>frame.url===innerUrl) : wc?.mainFrame;
      if (!frame) return null;
      const source=command==='play' ? 'document.querySelector("audio")?.play().then(()=>true)' :
        '(()=>{const a=document.querySelector("audio");return a&&{paused:a.paused,muted:a.muted,time:a.currentTime};})()';
      return frame.executeJavaScript(source, command==='play').catch(()=>null);
    },[base+route,route==='/embedded-tab' ? innerUrl : '',command]);
    const tab = id => win.locator('.tab[data-tab-id="' + id + '"]');
    const button = id => tab(id).locator('.tab-media-btn');
    const a = await invoke('dex:new-tab',base+'/first',false);
    await expect.poll(()=>media('/first')).toMatchObject({paused:true,muted:false});
    expect(await media('/first','play')).toBe(true);
    await expect(button(a)).toHaveAccessibleName('Pause audio in Media');
    await button(a).press('Enter');
    await expect.poll(()=>media('/first')).toMatchObject({paused:true,muted:false});
    await expect(button(a)).toHaveAccessibleName('Resume audio in Media');
    const still = await media('/first');
    expect((await media('/first')).time).toBe(still.time);
    await button(a).click();
    await expect.poll(()=>media('/first')).toMatchObject({paused:false,muted:false});
    const silent = await invoke('dex:new-tab',base+'/muted',false);
    await expect.poll(()=>media('/muted')).toMatchObject({paused:true,muted:true});
    expect(await media('/muted','play')).toBe(true);
    await expect.poll(()=>media('/muted')).toMatchObject({paused:false,muted:true});
    await expect(button(silent)).toHaveCount(0);
    await expect.poll(()=>media('/first')).toMatchObject({paused:false,muted:false});

    const b = await invoke('dex:new-tab',base+'/second',false);
    await expect.poll(()=>media('/second')).toMatchObject({paused:true,muted:false});
    expect(await media('/second','play')).toBe(true);
    await expect(button(b)).toHaveAccessibleName('Pause audio in Media');
    await expect.poll(()=>media('/first')).toMatchObject({paused:true,muted:false});
    expect((await invoke('dex:get-state')).active).toBe(b);
    await tab(b).screenshot({path:testInfo.outputPath('appearance-tab-playback.png'),animations:'disabled'});
    await button(b).press('Enter');
    await expect.poll(()=>media('/second')).toMatchObject({paused:true,muted:false});
    expect((await media('/first')).paused).toBe(true);
    expect((await invoke('dex:get-state')).active).toBe(b);

    // Chromium also signals embedded audio. It must still pause the previous
    // supported top-level player, without requiring Node in untrusted frames.
    await button(b).click();
    await expect.poll(()=>media('/second')).toMatchObject({paused:false,muted:false});
    const embedded = await invoke('dex:new-tab',base+'/embedded-tab',false);
    await expect.poll(()=>media('/embedded-tab')).toMatchObject({paused:true,muted:false});
    expect(await media('/embedded-tab','play')).toBe(true);
    await expect(button(embedded)).toHaveAccessibleName('Pause audio in Embedded audio');
    await expect.poll(()=>media('/second')).toMatchObject({paused:true,muted:false});
    expect((await media('/first')).paused).toBe(true);
    await expect(win.getByRole('button',{name:'Open Now Playing'})).toHaveCount(0);
  } finally {
    try { if(run) await run.app.close(); }
    finally {
      if(run) fs.rmSync(run.profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});
      for(const server of [inner,outer]) {
        server.closeAllConnections(); await new Promise(resolve=>server.close(resolve));
      }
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
    await expect(win.locator('#sidebar-tool-inline #rt-phase')).toHaveText('Work · paused');
    await expect(win.locator('#sidebar-tool-inline #tk-title')).toHaveValue('Draft across sidebar modes');
    await win.locator('#tk-date').fill('2030-01-27');
    await win.locator('#tk-add').click();
    await expect(win.locator('#tk-list')).toContainText('Draft across sidebar modes');
    await expect.poll(async () => (await rpc('dex:tasks-list')).some(t=>t.title==='Draft across sidebar modes')).toBe(true);

    await run.app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()
      .find(w => w.webContents.getURL().includes('shell.html')).setSize(700,430));
    await expect.poll(() => win.locator('#sidebar-tool-inline').evaluate(inline => {
      inline.scrollTop=0;
      return ['#rt-toggle','#tk-add-toggle'].every(sel => {
        const action = inline.querySelector(sel), r = action.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && action.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      });
    })).toBe(true);
  } finally {
    try { await run.app.close(); }
    finally { fs.rmSync(run.profile,{recursive:true,force:true,maxRetries:5,retryDelay:200}); }
  }
});
