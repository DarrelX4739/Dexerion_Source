'use strict';
// Exercise the shipping settings and wizard renderers with a deterministic IPC
// transport. Does not contact the release feed or install anything. Native
// update/restart checks are separate Actions jobs.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '../../..');
const app = path.join(root, 'code/code');
const engine = path.join(root, '.github/packaging/linux-installer');
const args = require('node:util').parseArgs({ options: { browser: {type:'string'}, output:{type:'string'} } }).values;
const out = args.output && path.resolve(args.output);
async function run() {
  if (out) await fs.mkdir(out, {recursive:true});
  const b = await chromium.launch({ chromiumSandbox:true, ...(args.browser?{executablePath:args.browser}:{}) });
  try {
    for (const width of [900, 480]) {
      const context=await b.newContext({viewport:{width,height:620},reducedMotion:'reduce'});
      const page=await context.newPage();
      await page.route('**/*', async route=>{
        const u=new URL(route.request().url());
        if (u.host !== 'dex.test') return route.abort();
        const name=u.pathname.replace(/^\//, '');
        const file=name==='settings'?path.join(app,'src/renderer/pages/settings.html'):
          ['logo.png','setup-progress.css','dexi-run-right.png'].includes(name)?path.join(app,'assets',name):
          name.startsWith('assets/')?path.join(app,name):
          name.startsWith('prompt/')?path.join(app,'src/renderer/update',name.slice(7)):path.join(engine,name);
        if (![app,engine].some(base=>file.startsWith(base+path.sep))) return route.abort();
        let bytes; try {bytes=await fs.readFile(file);} catch{return route.fulfill({status:404,body:''});}
        const type={'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.woff2':'font/woff2'}[path.extname(file)]||'application/octet-stream';
        if (type==='text/html'||type==='text/css') bytes=bytes.toString().replaceAll('dexerion://assets/','https://dex.test/assets/');
        return route.fulfill({body:bytes,contentType:type});
      });
      await page.addInitScript(()=>{
        window.events=[];
        window.updatePrompt={onState(cb){window.drawUpdate=cb;},accept(){window.events.push(['accept']);window.drawUpdate({phase:'download',percent:0});},
          dismiss(){window.events.push(['dismiss']);}};
        const states={theme:'dark',accent:'#1F6F6B',searchEngine:'google',showBookmarksBar:true};
        window.dexerion={on(){},async invoke(ch,arg){
          window.events.push([ch,arg]);
          if(ch==='dex:settings')return states;
          if(ch==='dex:update-status')return {supported:true,build:257};
          if(ch==='dex:update-check')return {state:'current'};
          if(ch==='dex:update-preference')return arg;
          if(ch==='dex:get-state')return {ui:states,account:{id:'default'}};
          return [];
        }};
        window.setup={
          info:async()=>({updating:true,preview:false,defaultPath:'/example/Dexerion'}),
          install:()=>new Promise(resolve=>{window.completeInstall=resolve;}),
          onProgress(cb){window.drawSetupProgress=cb;},
          finish:async launch=>{window.events.push(['finish',launch]);return {};},
          close(){},minimize(){}
        };
      });
      await page.goto('https://dex.test/settings');
      // dev-M opens one Settings section at a time; exercise the real route.
      const sections=page.locator('.settings-index details');
      if (!(await sections.evaluate(el=>el.open))) await sections.locator('summary').click();
      await page.getByRole('link',{name:'Auto Update',exact:true}).click();
      await page.waitForURL(url=>url.searchParams.get('section')==='auto-update');
      assert.equal(await page.locator('#auto-update').isVisible(),true);
      const check=page.getByRole('button',{name:'Check for updates'});
      const enabled=page.getByRole('checkbox',{name:'Check for updates on startup'});
      await check.waitFor();
      await page.locator('#auto-update').scrollIntoViewIfNeeded();
      assert.equal(await check.isEnabled(),true);
      assert.equal(await enabled.isChecked(),true);
      await enabled.focus();await page.keyboard.press('Space');
      assert.equal(await enabled.isChecked(),false);
      assert.equal(await page.evaluate(()=>events.some(([ch,v])=>ch==='dex:update-preference'&&v===false)),true);
      await check.click();await page.getByText('You’re up to date.').waitFor();
      const box=await check.boundingBox(); assert.ok(box.x>=0&&box.x+box.width<=width);
      if(out) await page.locator('#auto-update').screenshot({path:path.join(out,'settings-'+width+'.png')});
      await page.goto('https://dex.test/index.html');
      await page.getByRole('heading',{name:'Updating Dexerion'}).waitFor();
      assert.equal(await page.getByRole('button',{name:'Back',exact:true}).isVisible(),false);
      assert.equal(await page.locator('#primary').isVisible(),false);
      await page.evaluate(()=>drawSetupProgress(50));
      assert.equal(await page.getByRole('progressbar',{name:'Update stages completed'}).evaluate(el=>el.value),50);
      assert.equal(await page.locator('.dex-meter-label').textContent(),'50%');
      if(out) await page.screenshot({path:path.join(out,'updating-'+width+'.png')});
      await page.evaluate(()=>completeInstall({warning:''}));
      await page.waitForFunction(()=>events.some(([k,v])=>k==='finish'&&v===true));
      await page.reload(); await page.getByRole('heading',{name:'Updating Dexerion'}).waitFor();
      await page.evaluate(()=>completeInstall({error:'The browser is still open.'}));
      await page.getByRole('heading',{name:'Dexerion could not finish the update'}).waitFor();
      assert.equal(await page.getByRole('button',{name:'Back',exact:true}).isVisible(),false);
      await page.setViewportSize({width:Math.min(width,460),height:320});
      await page.goto('https://dex.test/prompt/index.html');
      await page.getByRole('heading',{name:'Update detected'}).waitFor();
      const now=page.getByRole('button',{name:'Update now'}),later=page.getByRole('button',{name:'Not now'});
      assert.ok(await later.evaluate(el=>el===document.activeElement));
      await page.keyboard.press('Tab');assert.ok(await now.evaluate(el=>el===document.activeElement));
      if(out && width===480) await page.screenshot({path:path.join(out,'consent.png')});
      await page.keyboard.press('Enter');
      await page.getByRole('heading',{name:'Downloading update'}).waitFor();
      await page.evaluate(()=>drawUpdate({phase:'download',percent:37}));
      assert.equal(await page.getByRole('progressbar').evaluate(el=>el.value),37);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight));
      if(out && width===480) await page.screenshot({path:path.join(out,'download.png')});
      await page.keyboard.press('Escape');assert.ok(await page.evaluate(()=>events.some(([k])=>k==='dismiss')));
      await page.evaluate(()=>drawUpdate({phase:'error'}));
      await page.getByRole('heading',{name:'Update interrupted'}).waitFor();
      await context.close();
    }
    console.log('Updater renderers: settings toggle + check, branded consent, keyboard cancellation, download progress, failure, and automatic relaunch intent pass at 900 and 480 px.');
  } finally { await b.close(); }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
