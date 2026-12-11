'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const http = require('node:http');
const { launchDexerion } = require('./app');
const { sendOwnedForegroundLetter } = require('./foreground-letter-witness');

test('Tab Search returns the original native caret on cancel and moves focus on selection', async ({}, info) => {
  const hits = [];
  const server = http.createServer((req,res) => {
    if (!['/original','/destination'].includes(req.url)) { res.writeHead(404).end(); return; }
    hits.push(req.url);
    const title = req.url === '/original' ? 'Original focus fixture' : 'Destination focus fixture';
    res.writeHead(200, {'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
    res.end('<!doctype html><title>'+title+'</title><input id="field" value="0123456789">');
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const base = 'http://127.0.0.1:'+server.address().port;
  const original = base+'/original', destination = base+'/destination';
  let run;
  try {
    run = await launchDexerion({attempts:1});
    const { app, win } = run;
    const invoke = (name,...args) => win.evaluate(([name,args])=>window.dexerion.invoke(name,...args),[name,args]);
    const contentsId = url => app.evaluate(({webContents},url) =>
      webContents.getAllWebContents().find(wc=>wc.getURL()===url)?.id ?? null,url);
    const nativeFocus = () => app.evaluate(({webContents}) => {
      const wc = webContents.getFocusedWebContents();
      return wc && wc.isFocused() ? wc.id : null;
    });
    const field = id => app.evaluate(({webContents},id) => webContents.fromId(id).executeJavaScript(`(() => {
      const input = document.getElementById('field');
      return {value:input.value,selection:[input.selectionStart,input.selectionEnd],focused:document.activeElement===input};
    })()`),id);
    await invoke('dex:new-tab',destination,false);
    await expect.poll(()=>contentsId(destination)).not.toBe(null);
    await invoke('dex:new-tab',original,false);
    await expect.poll(()=>contentsId(original)).not.toBe(null);
    const oid = await contentsId(original), did = await contentsId(destination);
    await expect.poll(()=>hits.slice()).toEqual(['/destination','/original']);
    const parent = await app.evaluate(({BrowserWindow,webContents},id) => {
      const page=webContents.fromId(id);
      const owner=BrowserWindow.getAllWindows().find(w=>w.contentView.children.some(view=>view.webContents===page));
      if (!owner || !page) throw new Error('Owned fixture view unavailable');
      owner.focus(); page.focus();
      return { pid:process.pid, handleBytes:[...owner.getNativeWindowHandle()], shellId:owner.webContents.id };
    },oid);
    await app.evaluate(({webContents},id) => webContents.fromId(id).executeJavaScript(`(() => {
      const input=document.getElementById('field');
      input.focus(); input.setSelectionRange(2,7);
    })()`),oid);
    const openFromPage = async () => {
      // The originating page owns focus before we send the controlled accelerator.
      await expect.poll(nativeFocus).toBe(oid);
      await app.evaluate(({webContents},id) => {
        const wc=webContents.getFocusedWebContents();
        if (wc?.id!==id || !wc.isFocused()) throw new Error('Unexpected accelerator recipient');
        const mods=[process.platform==='darwin'?'meta':'control','shift'];
        for (const type of ['keyDown','keyUp']) wc.sendInputEvent({type,keyCode:'E',modifiers:mods});
      },oid);
    };
    const expectForegroundLetter = async (phase, id, before, after) => {
      await expect.poll(nativeFocus).toBe(id);
      await expect.poll(() => field(id)).toEqual(before);
      const outcome = await sendOwnedForegroundLetter(parent);
      await info.attach('tab-search-' + phase + '-input', {
        body: JSON.stringify({ outcome, before, target: phase }), contentType: 'application/json',
      });
      if (outcome.status === 'SENT') {
        // This key is dispatched to a verified OS foreground window, not
        // directed at a WebContents selected by the test.
        await expect.poll(() => field(id)).toEqual(after);
      } else {
        info.annotations.push({ type: 'native-keyboard-owner-not-observed', description: phase + ': ' + outcome.reason });
        await expect.poll(nativeFocus).toBe(id);
        await expect.poll(() => field(id)).toEqual(before);
      }
      return outcome.status === 'SENT' ? after.value : before.value;
    };
    const search=win.getByRole('dialog',{name:'Search open tabs'});
    const query=search.getByRole('combobox');
    await openFromPage();
    await expect(query).toBeFocused();
    await expect.poll(nativeFocus).toBe(parent.shellId);
    await query.fill('Original focus');
    await query.press('Escape');
    await expect(search).toBeHidden();
    const originalValue = await expectForegroundLetter('cancel', oid,
      {value:'0123456789',selection:[2,7],focused:true},
      {value:'01z789',selection:[3,3],focused:true});

    await openFromPage();
    await query.fill('Destination focus fixture');
    await expect(search.getByRole('option',{name:/Destination focus fixture/})).toBeVisible();
    await query.press('Enter');
    await expect(search).toBeHidden();
    await expect.poll(nativeFocus).toBe(did);
    await expect.poll(async()=>{
      const state=await invoke('dex:get-state');
      return state.tabs.find(t=>t.id===state.active)?.url;
    }).toBe(destination);
    // Set up a nonfocused text field in the already active destination
    // without focusing it. Tab reaches it only if the selected view owns
    // native focus. A send refused by the desktop must remain unobserved.
    await app.evaluate(({webContents},id) => {
      const wc=webContents.getFocusedWebContents();
      if (wc?.id !== id || !wc.isFocused()) throw new Error('Unexpected destination key recipient');
      for (const type of ['keyDown','keyUp']) wc.sendInputEvent({type,keyCode:'Tab'});
    },did);
    await expect.poll(async () => (await field(did)).focused).toBe(true);
    const destinationField = await field(did);
    expect(destinationField.value).toBe('0123456789');
    const [start, end] = destinationField.selection;
    await expectForegroundLetter('selection', did, destinationField, {
      value: destinationField.value.slice(0, start) + 'z' + destinationField.value.slice(end),
      selection: [start+1, start+1], focused: true,
    });
    expect((await field(oid)).value).toBe(originalValue);
    expect(hits).toEqual(['/destination','/original']);
  } finally {
    try { if (run) await run.app.close(); }
    finally {
      if (run) await fs.rm(run.profile,{recursive:true,force:true,maxRetries:5,retryDelay:75});
      await new Promise(resolve=>server.close(resolve));
    }
  }
});
