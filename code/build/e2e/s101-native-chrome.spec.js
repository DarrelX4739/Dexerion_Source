'use strict';
const fs = require('node:fs/promises');
const {test, expect} = require('@playwright/test');
const {launchDexerion} = require('./app');

test('Tab Finder owns native focus and keeps the current window and tab stable', async ({}, testInfo) => {
  const {app, win, profile} = await launchDexerion({chromiumSandbox:true, attempts:1});
  const state = () => win.evaluate(() => window.dexerion.invoke('dex:get-state'));
  const marker = 's101-native-coast';
  const target = 'dexerion://newtab?' + marker;
  const finder = win.locator('#tab-finder');
  const input = win.locator('#tab-finder-query');
  async function nativeSnapshot(url) {
    return app.evaluate(({BrowserWindow, webContents}, url) => {
      const shell = BrowserWindow.getAllWindows().find(w => new URL(w.webContents.getURL() || 'about:blank').pathname.endsWith('/shell.html'));
      if (!shell) return null;
      const child = shell.contentView.children.find(v => v.webContents?.getURL().includes(url));
      return {drawn:child?.getVisible() ?? null, focused:webContents.getFocusedWebContents()?.getURL() ?? null,
        shellFocused:shell.webContents.isFocused(), sandbox:child?.webContents.getLastWebPreferences()?.sandbox ?? null};
    }, url);
  }
  try {
    await win.waitForURL(u => u.protocol === 'file:' && u.pathname.endsWith('/shell.html'));
    await expect(win.locator('.tab.active')).toBeVisible();
    const original = (await state()).active;
    await win.evaluate(url => window.dexerion.invoke('dex:new-tab', url, false), target);
    await expect.poll(async () => (await state()).tabs.find(t => t.url.includes(marker))?.id).toBeTruthy();
    const created = await state();
    const id = created.tabs.find(t => t.url.includes(marker)).id;
    await expect.poll(async () => (await nativeSnapshot(marker))?.drawn).toBe(true);
    expect((await nativeSnapshot(marker)).sandbox).toBe(true);

    await app.evaluate(({BrowserWindow}, url) => {
      const shell = BrowserWindow.getAllWindows().find(w => new URL(w.webContents.getURL() || 'about:blank').pathname.endsWith('/shell.html'));
      shell.focus();
      shell.contentView.children.find(v=>v.webContents?.getURL().includes(url)).webContents.focus();
    }, marker);
    await expect.poll(async () => (await nativeSnapshot(marker))?.focused?.includes(marker)).toBe(true);

    // Invoke the actual application-menu command while the page view owns focus.
    await app.evaluate(({Menu, BrowserWindow}) => {
      const shell = BrowserWindow.getFocusedWindow();
      const view = Menu.getApplicationMenu().items.find(i=>i.label==='View');
      const entry = view.submenu.items.find(i=>i.accelerator==='CmdOrCtrl+Shift+K');
      entry.click(entry, shell, {triggeredByAccelerator:true});
    });
    await expect(finder).toBeVisible();
    await expect(input).toBeFocused();
    await expect.poll(async () => {
      const status = await nativeSnapshot(marker);
      return [status?.drawn, status?.shellFocused];
    }).toEqual([false,true]);
    await win.screenshot({path:testInfo.outputPath('tab-finder-native.png')});
    await input.press('Escape');
    await expect(finder).toBeHidden();
    await expect.poll(async () => {
      const status = await nativeSnapshot(marker);
      return [status?.drawn,status?.focused?.includes(marker)];
    }).toEqual([true,true]);
    expect((await state()).active).toBe(id);

    async function commandLauncherFromNativePage(){
      await app.evaluate(({Menu, BrowserWindow}) => {
        const active = BrowserWindow.getFocusedWindow();
        const view = Menu.getApplicationMenu().items.find(i=>i.label==='View');
        const entry = view.submenu.items.find(i=>i.accelerator==='CmdOrCtrl+Shift+P');
        entry.click(entry,active,{triggeredByAccelerator:true});
      });
      await expect(finder.getByRole('heading',{name:'Command launcher'})).toBeVisible();
      await expect(input).toBeFocused();
    }
    await commandLauncherFromNativePage();
    await input.fill('find an open tab');
    await input.press('Enter');
    await expect(finder.getByRole('heading',{name:'Find an open tab'})).toBeVisible();
    await expect(input).toBeFocused();
    await input.press('Escape');
    await expect.poll(async () => (await nativeSnapshot(marker))?.focused?.includes(marker)).toBe(true);
    await win.waitForTimeout(360); // app coalesces duplicate global accelerators
    await commandLauncherFromNativePage();
    await input.fill('refresh current page');
    await input.press('Enter');
    await expect(finder).toBeHidden();
    await expect.poll(async()=>(await nativeSnapshot(marker))?.focused?.includes(marker)).toBe(true);
    expect((await state()).active).toBe(id);

    await win.evaluate(id=>window.dexerion.invoke('dex:activate-tab',id),original);
    await expect.poll(async ()=>(await state()).active).toBe(original);
    await win.locator('#menu-btn').click();
    await win.getByRole('button',{name:/Find open tab/}).click();
    await expect(input).toBeFocused();
    await input.fill(marker);
    await expect(finder.getByRole('option')).toHaveCount(1);
    const searching = await state();
    expect(searching.active).toBe(original);
    expect(searching.tabs).toHaveLength(created.tabs.length);
    await input.press('Enter');
    await expect(finder).toBeHidden();
    await expect.poll(async ()=>(await state()).active).toBe(id);
    expect((await state()).tabs).toHaveLength(created.tabs.length);
    await expect.poll(async () => (await nativeSnapshot(marker))?.drawn).toBe(true);

    // Open the real first-party reference through the visible chrome menu.
    // No synthetic menu or clipboard handler, and copying must not invoke the binding.
    await win.locator('#menu-btn').click();
    await win.getByRole('button',{name:'Keyboard shortcuts',exact:true}).click();
    const referenceRoute='dexerion://shortcuts';
    await expect.poll(async()=>(await state()).tabs.find(t=>t.url.startsWith(referenceRoute))?.id).toBeTruthy();
    const referenceId=(await state()).tabs.find(t=>t.url.startsWith(referenceRoute)).id;
    const referenceProbe=(expression)=>app.evaluate(async({webContents},{route,expression})=>{
      const wc=webContents.getAllWebContents().find(w=>w.getURL().startsWith(route)&&!w.isLoadingMainFrame());
      return wc?wc.executeJavaScript(expression):null;
    },{route:referenceRoute,expression});
    await expect.poll(()=>referenceProbe('!!document.querySelector("#reopen-tab button")')).toBe(true);
    await app.evaluate(async({webContents},route)=>{
      const wc=webContents.getAllWebContents().find(w=>w.getURL().startsWith(route));
      wc.focus();
      await wc.executeJavaScript('document.querySelector("#sc-query").focus()');
      await wc.insertText('Ctrl Shift T');
    },referenceRoute);
    await expect.poll(()=>referenceProbe(`Array.from(document.querySelectorAll('.sc-row'))
      .filter(row=>!row.hidden).map(row=>row.id)`)).toEqual(['reopen-tab']);
    await app.evaluate(async({webContents},route)=>{
      const wc=webContents.getAllWebContents().find(w=>w.getURL().startsWith(route));
      await wc.executeJavaScript('document.querySelector("#reopen-tab button").focus()');
      wc.sendInputEvent({type:'keyDown',keyCode:'Space'});
      wc.sendInputEvent({type:'keyUp',keyCode:'Space'});
    },referenceRoute);
    await expect.poll(()=>app.evaluate(async({webContents,clipboard},route)=>{
      const wc=webContents.getAllWebContents().find(w=>w.getURL().startsWith(route));
      const outcome=await wc.executeJavaScript(`(() => {
        const field=document.getElementById('sc-manual-text');
        return {copied:document.getElementById('sc-feedback').textContent.startsWith('Copied '),
          manual:document.activeElement===field?field.value.slice(field.selectionStart,field.selectionEnd):null};
      })()`);
      return outcome.copied?clipboard.readText():outcome.manual;
    },referenceRoute)).toBe('Ctrl + Shift + T');
    const withReference=await state();
    expect(withReference.active).toBe(referenceId);
    expect(withReference.tabs).toHaveLength(created.tabs.length+1);
    const shortcutImage=await app.evaluate(async({webContents},route)=>{
      const wc=webContents.getAllWebContents().find(w=>w.getURL().startsWith(route));
      await wc.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
      return (await wc.capturePage()).toDataURL();
    },referenceRoute);
    await fs.writeFile(testInfo.outputPath('shortcuts-native-copy.png'),Buffer.from(shortcutImage.split(',')[1],'base64'));
  } finally {
    try { await app.close(); } finally { await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100}); }
  }
});

for (const scale of [1.25,1.5]) {
  test('Real Settings and chrome keep focus and geometry at '+scale+'×', async ({},testInfo) => {
    const {app,win,profile} = await launchDexerion({chromiumSandbox:true,attempts:1,deviceScaleFactor:scale});
    try {
      await win.waitForURL(u=>u.protocol==='file:'&&u.pathname.endsWith('/shell.html'));
      await expect(win.locator('.tab.active')).toBeVisible();
      const actualScale=await win.evaluate(()=>devicePixelRatio);
      expect(actualScale).toBeCloseTo(scale,2);
      const route='dexerion://settings?fractional-scale='+scale;
      await app.evaluate(({BrowserWindow})=>{
        const shell=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/shell.html'));
        const {x,y}=shell.getBounds();
        shell.setBounds({x,y,width:810,height:605});
        shell.focus();
      });
      const state = () => win.evaluate(() => window.dexerion.invoke('dex:get-state'));
      const id=await win.evaluate(url=>window.dexerion.invoke('dex:new-tab',url,false),route);
      await expect.poll(async()=>(await state()).active).toBe(id);
      await expect.poll(()=>app.evaluate(({webContents},url)=>
        webContents.getAllWebContents().some(w=>w.getURL()===url&&!w.isLoadingMainFrame()),route)).toBe(true);

      // Native child input, not synthetic renderer events. Keep the initial
      // search and selected controls unchanged; the result is a navigation.
      await app.evaluate(async({webContents},url)=>{
        const wc=webContents.getAllWebContents().find(w=>w.getURL()===url);
        wc.focus();
        await wc.executeJavaScript("document.getElementById('settings-query').focus()");
        await wc.insertText('text scaling');
      },route);
      const probe=()=>app.evaluate(async({webContents},url)=>{
        const wc=webContents.getAllWebContents().find(w=>w.getURL()===url);
        return wc.executeJavaScript(`(() => {
          const result=document.querySelector('.settings-result-link');
          const r=result?.getBoundingClientRect();
          const x=r&&Math.floor(r.left+r.width/2),y=r&&Math.floor(r.top+r.height/2);
          return {x,y,hit:!!r&&result.contains(document.elementFromPoint(x,y)),
            href:result?.getAttribute('href')||'',width:innerWidth,scale:devicePixelRatio,
            scrollWidth:document.documentElement.scrollWidth};
        })()`);
      },route);
      let result;
      await expect.poll(async()=>(result=await probe()).href).toContain('setting=font-size');
      expect(result.scale).toBeCloseTo(scale,2);
      expect(result.width).toBeLessThanOrEqual(810);
      expect(result.scrollWidth).toBeLessThanOrEqual(result.width+1);
      expect(result.hit).toBe(true);
      await app.evaluate(({webContents},{url,x,y})=>{
        const wc=webContents.getAllWebContents().find(w=>w.getURL()===url);
        wc.sendInputEvent({type:'mouseMove',x,y});
        wc.sendInputEvent({type:'mouseDown',x,y,button:'left',clickCount:1});
        wc.sendInputEvent({type:'mouseUp',x,y,button:'left',clickCount:1});
      },{url:route,x:result.x,y:result.y});
      function settingsProbe() {
        return app.evaluate(async({webContents})=>{
          const wc=webContents.getAllWebContents().find(w=>
            w.getURL().startsWith('dexerion://settings?section=appearance')&&!w.isLoadingMainFrame());
          if(!wc)return null;
          return wc.executeJavaScript(`(() => {
            const radio=document.querySelector('input[name="font-size"]:checked');
            const visual=radio?.closest('label')?.getBoundingClientRect();
            return {focused:document.activeElement===radio,value:radio?.value,
              rowOnscreen:!!visual&&visual.top>=0&&visual.bottom<=innerHeight
                &&visual.left>=0&&visual.right<=innerWidth};
          })()`);
        });
      }
      await expect.poll(settingsProbe).toEqual({focused:true,value:'small',rowOnscreen:true});
      const image=await app.evaluate(async({webContents})=>{
        const wc=webContents.getAllWebContents().find(w=>
          w.getURL().startsWith('dexerion://settings?section=appearance'));
        // The older Windows compositor frame can outlive the assertion of
        // DOM focus. Wait until layout is painted before collecting evidence.
        await wc.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
        return (await wc.capturePage()).toDataURL();
      });
      await fs.writeFile(testInfo.outputPath('settings-native-'+scale+'.png'),Buffer.from(image.split(',')[1],'base64'));

      await app.evaluate(({Menu,BrowserWindow})=>{
        const shell=BrowserWindow.getFocusedWindow();
        const entry=Menu.getApplicationMenu().items.find(i=>i.label==='View').submenu.items
          .find(i=>i.accelerator==='CmdOrCtrl+Shift+K');
        entry.click(entry,shell,{triggeredByAccelerator:true});
      });
      const finder=win.locator('#tab-finder');
      await expect(finder).toBeVisible();
      await expect(win.locator('#tab-finder-query')).toBeFocused();
      const box=await finder.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x+box.width).toBeLessThanOrEqual((await win.evaluate(()=>innerWidth))+1);
      await win.screenshot({path:testInfo.outputPath('finder-native-'+scale+'.png')});
      await win.locator('#tab-finder-query').press('Escape');
      await expect(finder).toBeHidden();
      await expect.poll(()=>app.evaluate(({webContents})=>
        webContents.getFocusedWebContents()?.getURL().startsWith('dexerion://settings?section=appearance')??false)).toBe(true);
      expect((await state()).active).toBe(id);
    } finally {
      try { await app.close(); } finally { await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100}); }
    }
  });
}
