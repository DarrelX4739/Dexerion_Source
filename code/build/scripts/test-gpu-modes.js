'use strict';
// Packaged native modes and shell interaction on a disposable Windows worker.
// A software/virtual host can prove mode switching and media behavior, not
// hardware acceleration, GPU utilization, driver/power or performance parity.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { _electron: electron } = require('@playwright/test');

const executablePath = process.env.DEX_GRAPHICS_TEST_EXE;
const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));

async function until(label, fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const got = await fn();
    if (got) return got;
    await wait(100);
  }
  throw new Error('Timed out: ' + label);
}

const html = `<!doctype html><meta charset=utf-8><title>Graphics local media fixture</title>
<canvas id="canvas" width="320" height="120"></canvas><video id="playback" width="320" height="120" muted playsinline></video>
<script>
const c = document.getElementById('canvas'), ctx = c.getContext('2d'), v = document.getElementById('playback');
let tick = 0;
setInterval(() => { ctx.fillStyle = (++tick % 2) ? '#185c63' : '#252c74'; ctx.fillRect(0,0,320,120); }, 80);
v.srcObject = c.captureStream(15);
window.localGraphics = { start: () => v.play().then(() => true), pause: () => v.pause(),
  playing: () => !v.paused && v.currentTime > 0 };
</script>`;

const viewScript = (app, basename, script) => app.evaluate(async ({webContents}, [page,code]) => {
  const wc = webContents.getAllWebContents().find(w => {
    try { const url = new URL(w.getURL()); return url.protocol === 'file:' && url.pathname.endsWith('/' + page); }
    catch { return false; }
  });
  return wc && !wc.isDestroyed() ? await wc.executeJavaScript(code, true) : null;
}, [basename, script]);

async function select(app, win, wanted, active, target) {
  await win.locator('#menu-btn').click();
  await until('graphics menu rendered', () => viewScript(app,'options-menu.html',
    "(()=>{const b=document.querySelector('[data-m=graphics]'); if (!b) return false; b.click(); return true;})()"));
  const state = await until('graphics submenu rendered', () => viewScript(app,'options-menu.html',
    "document.querySelector('[role=menuitemradio][aria-checked=true]')?.dataset.m || null"));
  assert.equal(state, 'graphics-' + active);
  const chose = await viewScript(app,'options-menu.html',
    "(()=>{const b=document.querySelector('[data-m=graphics-" + wanted + "]'); if (!b) return false; b.click(); return true;})()");
  assert.equal(chose,true);
  await until('preference persisted', () => JSON.parse(fs.readFileSync(target,'utf8')).gpuMode === wanted);
  const notice = await until('restart notice', () => viewScript(app,'dialog.html',
    "document.getElementById('message')?.textContent === 'Graphics preference saved' && document.getElementById('detail')?.textContent"));
  assert.match(notice,/Quit and reopen Dexerion/);
  await viewScript(app,'dialog.html',"document.querySelector('#actions button')?.click(); true");
  await until('menu closed and keyboard focus restored', () => win.locator('#menu-btn').getAttribute('aria-expanded').then(v=>v==='false'));
}

async function mediaCheck(app,win,url) {
  await win.evaluate(async u=>{
    const s=await window.dexerion.invoke('dex:get-state');
    await window.dexerion.invoke('dex:navigate',s.active,u);
  },url);
  const probe = code => app.evaluate(async ({webContents},[u,c])=>{
    const wc=webContents.getAllWebContents().find(w=>w.getURL()===u);
    return wc && !wc.isDestroyed() ? await wc.executeJavaScript(c,true) : null;
  },[url,code]);
  await until('local canvas media ready',()=>probe('Boolean(window.localGraphics)'),12000);
  assert.equal(await probe('window.localGraphics.start()'),true);
  await until('muted video presents live frames',()=>probe('window.localGraphics.playing()'));
  await until('actual muted playback reaches native demand tier', async () => {
    const s = await win.evaluate(()=>window.dexerion.invoke('dex:power-state'));
    return s.signals.video===true && s.signals.audible===false && s.tier==='accelerated';
  });
  await probe('window.localGraphics.pause()');
  await until('native pause clears demand', async () =>
    (await win.evaluate(()=>window.dexerion.invoke('dex:power-state'))).signals.video===false);
}

async function main() {
  assert.equal(process.platform, 'win32');
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
  assert.match(path.basename(executablePath || ''), /^Dexerion\.exe$/i);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dexerion-native-graphics-'));
  const settings = path.join(dir,'settings.json');
  fs.writeFileSync(settings,JSON.stringify({gpuMode:'adaptive', welcomeDaily:false,
    onboardingDecision:'skipped', whatsNewSeenVersion:'1.0.0', autoUpdate:false}));
  const server = http.createServer((req,res) => {
    if (req.method !== 'GET' || req.url !== '/native-graphics-media') { res.writeHead(404).end(); return; }
    res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'}).end(html);
  });
  await new Promise((res,rej)=>server.once('error',rej).listen(0,'127.0.0.1',res));
  const uri='http://127.0.0.1:'+server.address().port+'/native-graphics-media';
  try {
    for (const [mode, next] of [['adaptive','software'], ['software','hardware'], ['hardware','adaptive']]) {
      const app = await electron.launch({ executablePath, args:['--user-data-dir='+dir], timeout:45000 });
      try {
        const win = await app.firstWindow({timeout:30000});
        await win.locator('#menu-btn').waitFor({timeout:15000});
        await until('live shell and active tab', () => win.evaluate(async()=>{
          const s=await window.dexerion.invoke('dex:get-state');
          return Array.isArray(s.tabs) && Boolean(s.active);
        }));
        assert.equal(JSON.parse(fs.readFileSync(settings,'utf8')).gpuMode,mode);
        const info = () => win.evaluate(()=>window.dexerion.invoke('dex:gpu-info'));
        const {switches} = await info();
        assert.equal(switches.disableGpu,mode==='software');
        assert.equal(switches.gpuRasterization,mode==='hardware');
        assert.equal(switches.zeroCopy,mode==='hardware');
        await assert.rejects(win.evaluate(()=>window.dexerion.invoke('dex:settings-save',{gpuMode:'software'})),/three-dot menu/);
        if (mode === 'adaptive') await mediaCheck(app,win,uri);
        await select(app,win,next,mode,settings);
        assert.deepEqual((await info()).switches,switches);
        console.log('DEX_GRAPHICS_NATIVE_MODE '+mode+' persisted='+next+' restart_required=true');
      } finally { await app.close(); }
    }
    assert.equal(JSON.parse(fs.readFileSync(settings,'utf8')).gpuMode,'adaptive');
    console.log('DEX_GRAPHICS_NATIVE {"status":"passed","packaged":true,"modes":3,"mutedVideoDemand":true,"automaticRestart":false,"physicalGpuOrPowerMeasured":false}');
  } finally {
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    fs.rmSync(dir,{recursive:true,force:true});
  }
}

main().catch(error => { console.error('HOLD: '+String(error.message).split('\n')[0]); process.exitCode=1; });
