'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runInNewContext } = require('node:vm');
const { JSDOM } = require('jsdom');
const renderer = path.resolve(__dirname, '../../code/src/renderer');
const read = name => fs.readFileSync(path.join(renderer, name), 'utf8');
const menuSource = read('options-menu-content.js');
const actions = ['settings', 'extensions', 'accounts', 'downloads', 'history', 'new-tab', 'new-window',
  'new-private-window', 'reopen-tab', 'fullscreen', 'minimize-window', 'maximize-restore-window', 'close-window', 'quit'];

test('real Options renderer limits actions, preserves the release label and keeps keyboard routing', t => {
  const { window:w } = new JSDOM(read('options-menu.html'), {runScripts:'outside-only',
    url:'https://fixture.invalid/options-menu.html?keyboard=1&account=Fixture%20account&release=1.0.2'});
  t.after(()=>w.close());
  const invoked=[];
  w.dexOptions={choose: value => invoked.push(value)};
  w.HTMLElement.prototype.scrollIntoView=function(){};
  w.eval(menuSource+'\n'+read('options-menu.js'));
  const d=w.document, menu=d.querySelector('[role="menu"]');
  assert.deepEqual([...menu.querySelectorAll('[data-m]')].map(el=>el.dataset.m), actions);
  assert.equal(menu.querySelectorAll('[role="menuitem"]').length, actions.length);
  assert.doesNotMatch(menu.textContent,/Browser tools|About/);
  assert.equal(d.getElementById('dmenu-acc').textContent,'Fixture account');
  assert.equal(d.getElementById('menu-release').textContent,'Dexerion S1.0.2');
  assert.equal(d.activeElement.dataset.m,'settings');
  const key=value=>d.activeElement.dispatchEvent(new w.KeyboardEvent('keydown',{key:value,bubbles:true,cancelable:true}));
  key('ArrowUp');assert.equal(d.activeElement.dataset.m,'quit');
  key('ArrowUp');assert.equal(d.activeElement.dataset.m,'close-window');
  key('Home');key('ArrowDown');assert.equal(d.activeElement.dataset.m,'extensions');
  assert.equal(menu.querySelectorAll('[tabindex="0"]').length,1);
  d.activeElement.click();key('Escape');
  assert.deepEqual(invoked,['extensions',null]);
});

test('palette keeps actionable current-page tools; Settings only links to manager pages', t => {
  const { window:w } = new JSDOM(read('pages/settings.html'), {url:'https://fixture.invalid/settings',runScripts:'outside-only'});
  t.after(()=>w.close());
  const { dmenu, catalogue }=w.eval(menuSource+'\n({dmenu:optionsMenuMarkup,catalogue:commandPaletteMenuMarkup})');
  const template=w.document.createElement('template');
  template.innerHTML=catalogue;
  const items=[...template.content.querySelectorAll('[data-m]')];
  const palette=new Map(items.map(item=>[item.dataset.m,item.querySelector('.tx').textContent]));
  assert.equal(palette.size,items.length,'one catalogue entry per command');
  for(const key of ['find-page','reader','save-reading','reading','privacy','site-autoplay','json-view','print',
    'save-page','picture-in-picture','zoom-in','zoom-out','zoom-reset','bookmark','bookmark-all-tabs','bookmarks',
    'recently-closed','saved-sessions','task-references','attach-task-reference']){
    assert.ok(palette.get(key),key);
    assert.ok(!dmenu.includes(`data-m="${key}"`),key);
  }
  const d=w.document;
  assert.deepEqual([...d.querySelectorAll('#library-tools a')].map(a=>a.getAttribute('href')),
    ['dexerion://bookmarks','dexerion://reading','dexerion://recently-closed','dexerion://sessions','dexerion://task-references']);
  assert.equal(d.querySelector('#privacy a').getAttribute('href'),'dexerion://privacy');
  const protocol = fs.readFileSync(path.join(renderer,'../main/browser.js'),'utf8').replace(/\r\n/g,'\n');
  const table = protocol.match(/const map = (\{[\s\S]*?\});\n      const file = map\[page\]/);
  assert.ok(table,'found the shipped first-party protocol table');
  const pages = runInNewContext('('+table[1]+')',{u:{searchParams:new URLSearchParams()}});
  for(const link of d.querySelectorAll('#library-tools a, #privacy a')){
    const host=new URL(link.getAttribute('href')).host;
    assert.ok(Object.hasOwn(pages,host),host+' has an explicit internal destination');
    assert.ok(fs.statSync(path.join(renderer,'pages',pages[host])).isFile(),pages[host]);
  }
  assert.ok(d.querySelector('.settings-links a[href="#library-tools"]'));
  assert.ok(d.querySelector('.settings-links a[href="#about"]'));
  assert.match(d.getElementById('library-tools').textContent,/Switch back to the page you're working on, then press Ctrl\+K/);
  assert.equal(d.querySelector('#library-tools button, #library-tools form'),null,'no current-page action targets Settings');
  const shell=read('shell.js');
  assert.match(shell,/template\.innerHTML = commandPaletteMenuMarkup/);
  assert.match(shell,/menuAction\(b\.dataset\.m, b\.dataset\.m === 'bookmark' \? 'explicit-bookmark-choice'/);
});


test('Graphics uses the requested order, keeps descriptions and defaults to Balanced', t => {
  const { window:w } = new JSDOM(read('options-menu.html'), {runScripts:'outside-only',
    url:'https://fixture.invalid/options-menu.html?graphicsMode=adaptive&graphicsActive=adaptive'});
  t.after(()=>w.close());
  const invoked=[];
  w.dexOptions={choose: value => invoked.push(value)};
  w.HTMLElement.prototype.scrollIntoView=function(){};
  w.eval(menuSource+'\n'+read('options-menu.js'));
  const d=w.document;
  assert.equal(d.querySelector('#graphics-summary').textContent, 'Balanced');
  d.querySelector('[data-m=graphics]').click();
  const modes=[...d.querySelectorAll('[role=menuitemradio]')];
  assert.deepEqual(modes.map(b=>[
    b.dataset.m,
    b.querySelector('.tx').firstChild.textContent,
    d.getElementById(b.getAttribute('aria-describedby')).textContent,
  ]), [
    ['graphics-software', 'Off', 'Turns off hardware acceleration. Some games and video may work less well.'],
    ['graphics-adaptive', 'Balanced', 'Lets Chromium use hardware where it helps. Background rendering is reduced.'],
    ['graphics-hardware', 'Performance', 'Prefers GPU rasterisation when supported. May use more power.'],
  ]);
  assert.equal(d.activeElement.dataset.m, 'graphics-adaptive');
  assert.equal(d.querySelector('[role=menuitemradio][aria-checked=true]').dataset.m, 'graphics-adaptive');
  assert.equal(d.querySelector('button .mstatus').closest('button').dataset.m, 'graphics-adaptive');
  assert.equal(d.querySelector('[data-m=graphics-restart]'), null);
  assert.equal(d.querySelector('.mgraphics-help').textContent, 'Manual choices apply after quitting and reopening Dexerion.');
  modes[1].click();
  assert.deepEqual(invoked, ['graphics-adaptive']);
  const settings=new JSDOM(read('pages/settings.html'));
  t.after(()=>settings.window.close());
  const details=[...settings.window.document.querySelectorAll('#performance .dx-row .tx')]
    .find(row=>row.querySelector('b')?.textContent==='Graphics mode');
  assert.equal(details.querySelector('small').textContent,
    'Balanced lets Chromium use hardware where it helps and reduces background rendering. Change it under Graphics in the three-dot menu. Manual changes apply after restarting Dexerion.');
});

test('Graphics submenu labels current and pending choices and returns keyboard focus', t => {
  const { window:w } = new JSDOM(read('options-menu.html'), {runScripts:'outside-only',
    url:'https://fixture.invalid/options-menu.html?keyboard=1&graphicsMode=hardware&graphicsActive=adaptive'});
  t.after(()=>w.close());
  const invoked=[];
  w.dexOptions={choose: value => invoked.push(value)};
  w.HTMLElement.prototype.scrollIntoView=function(){};
  w.eval(menuSource+'\n'+read('options-menu.js'));
  const d=w.document;
  const key=value=>d.activeElement.dispatchEvent(new w.KeyboardEvent('keydown',{key:value,bubbles:true,cancelable:true}));
  assert.equal(d.querySelector('#graphics-summary').textContent, 'Restart to apply');
  d.querySelector('[data-m=graphics]').focus(); key('ArrowRight');
  assert.equal(d.querySelector('#dmenu').getAttribute('aria-label'), 'Graphics mode');
  assert.equal(d.activeElement.dataset.m, 'graphics-hardware');
  assert.equal(d.querySelector('[role=menuitemradio][aria-checked=true]').dataset.m, 'graphics-hardware');
  assert.equal(d.querySelector('.mgraphics-help').textContent, 'Restart Dexerion when ready to switch to Performance. Currently using Balanced.');
  assert.equal(d.querySelector('button .mstatus').closest('button').dataset.m, 'graphics-adaptive');
  const restart=d.querySelector('[data-m=graphics-restart]');
  assert.equal(restart.getAttribute('role'), 'menuitem');
  assert.equal(restart.querySelector('.tx').textContent, 'Restart to apply…');
  assert.equal(restart.hasAttribute('aria-checked'), false);
  assert.equal(d.querySelectorAll('[role=menuitemradio]').length, 3);
  key('ArrowUp'); assert.equal(d.activeElement.dataset.m, 'graphics-adaptive');
  key('ArrowUp'); assert.equal(d.activeElement.dataset.m, 'graphics-software');
  d.activeElement.click(); assert.deepEqual(invoked, ['graphics-software']);
  key('Escape'); assert.equal(d.activeElement.dataset.m, 'graphics');
  key('Escape'); assert.deepEqual(invoked, ['graphics-software',null]);
});

test('Graphics routes only through the correct first-party options sender', () => {
  const protocol = fs.readFileSync(path.join(renderer,'../main/browser.js'),'utf8').replace(/\r\n/g,'\n');
  const code = protocol.slice(protocol.indexOf("ipcMain.on('dex:options-menu-choice'"),
    protocol.indexOf("ipcMain.handle('dex:command-palette-visible'"));
  assert.match(code,/view.webContents === e.sender/);
  assert.match(code,/e.senderFrame !== e.sender.mainFrame/);
  assert.match(code,/if \(st.private \|\| st.preview\) return/);
  assert.match(code,/saveSettingsPatch\(\{ gpuMode: pending \}, \{ requireFlush: true \}\)/);
  assert.doesNotMatch(code,/app\.(quit|relaunch|exit)\(/);
  assert.match(code,/buttons: \['Restart now', 'Later'\], defaultId: 1, cancelId: 1/);
  assert.match(code,/response !== 0.*return;/);
  assert.match(protocol,/Object.hasOwn\(patch, 'gpuMode'\)\) throw/);
});
