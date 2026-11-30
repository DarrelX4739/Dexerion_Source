'use strict';
const { test, expect } = require('@playwright/test');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const { launchDexerion } = require('./app');

test('attach active website using command search, reopen after restart, remove without altering tasks', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-task-reference-e2e-'));
  const dir = path.join(profile,'Accounts','default'), file = path.join(dir,'task-references.json');
  const PAGE='dexerion://task-references';
  const server = http.createServer((req,res) => {res.writeHead(200,{'content-type':'text/html'});res.end('<title>Release notes</title>Research');});
  let run;
  try {
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    const url='http://127.0.0.1:'+server.address().port+'/notes?build=2#heading';
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(profile,'settings.json'),JSON.stringify({onboardingDecision:'finished',restoreSession:false,welcomeDaily:false}));
    fs.writeFileSync(path.join(dir,'tasks.json'),JSON.stringify([{id:'report',title:'Review release',createdAt:Date.now(),dueMs:Date.now()+86400000}]));
    const launch=async()=>{run=await launchDexerion({profile,attempts:1,gpu:'adaptive'});};
    const shell=(ch,...args)=>run.win.evaluate(([ch,args])=>window.dexerion.invoke(ch,...args),[ch,args]);
    const page=(js)=>run.app.evaluate(({webContents},[page,js])=>{
      const wc=webContents.getAllWebContents().find(w=>w.getURL()===page&&!w.isLoadingMainFrame());
      return wc ? wc.executeJavaScript(js,true) : null;
    },[PAGE,js]);
    const command=async text=>{
      await run.app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()
        .find(w=>w.webContents.getURL().includes('/shell.html')).webContents.send('dex:menu','command-palette'));
      const search=run.win.locator('#command-query');
      await search.fill(text);
      await expect(run.win.locator('#command-results button').first()).toContainText(text);
      await search.press('Enter');
    };
    const select=async()=>{
      await expect.poll(()=>page("!!document.querySelector('#task option[value=report]')")).toBe(true);
      // The second visit reuses this WebContents. Keep test declarations out
      // of its global scope so repeating the user selection is safe.
      expect(await page(`(() => {
        const select = document.getElementById('task');
        if (!select?.querySelector('option[value=report]')) return false;
        select.value = 'report';
        select.dispatchEvent(new Event('change'));
        return true;
      })()`)).toBe(true);
    };
    await launch();
    await shell('dex:new-tab',url,false);
    await expect.poll(()=>shell('dex:get-state').then(s=>s.tabs.find(t=>t.id===s.active&&t.url===url)?.title)).toBe('Release notes');
    const original=await shell('dex:tasks-list');
    await command('Attach page to a task');
    await select();
    expect(fs.existsSync(file)).toBe(false);
    await page("document.getElementById('attach').click()");
    await expect.poll(()=>fs.existsSync(file)&&JSON.parse(fs.readFileSync(file)).report?.[0]?.url).toBe(url);
    await run.app.close();run=null;
    await launch();
    await command('Task references');
    await select();
    await expect.poll(()=>page("document.querySelector('#references [data-action=open]')?.textContent")).toBe('Open');
    expect(await page("document.getElementById('source').hidden")).toBe(true);
    await page("document.querySelector('#references [data-action=open]').click()");
    await expect.poll(()=>shell('dex:get-state').then(s=>s.tabs.find(t=>t.id===s.active)?.url)).toBe(url);
    await command('Task references');
    await expect.poll(()=>shell('dex:get-state').then(s=>s.tabs.find(t=>t.id===s.active)?.url)).toBe(PAGE);
    await select();
    await expect.poll(()=>page("document.querySelector('#references [data-action=remove]')?.textContent")).toBe('Remove');
    expect(await page("document.querySelector('#references [data-action=remove]').click(); true")).toBe(true);
    await expect.poll(()=>JSON.parse(fs.readFileSync(file))).toEqual({});
    expect(await shell('dex:tasks-list')).toEqual(original);
  } finally {
    try {if(run)await run.app.close();} finally {
      if(server.listening)await new Promise(r=>server.close(r));
      fs.rmSync(profile,{recursive:true,force:true});
    }
  }
});
