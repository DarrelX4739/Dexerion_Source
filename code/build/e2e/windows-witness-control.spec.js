'use strict';
const { test, expect } = require('@playwright/test');
const { launchDexerion } = require('./app');
const fs = require('node:fs');
const path = require('node:path');
const { controlDir, controlFile, sampleWindowsLaunch } = require('./windows-launch-witness.cjs');

if (process.env.DEX_E2E_WITNESS_CONTROL === '1') {
  test('calibrate passive window ownership on a verified disposable two-window fixture', async () => {
    test.skip(process.platform !== 'win32','Windows window ownership control');
    const output = path.resolve(__dirname,'..',controlDir,controlFile);
    fs.mkdirSync(path.dirname(output),{recursive:true});
    // A stale success must never enable diagnostics for this run.
    fs.rmSync(output,{force:true});
    let run;
    const proof = { playwrightShells:0,own:null,excluded:null,validated:false };
    const timing = process.env.DEX_E2E_WITNESS_PHASES === '1';
    if (timing) proof.phases = { owned:[], excluded:[] };
    const started = Date.now();
    try {
      run = await launchDexerion({ attempts:1 });
      const invoke = (win,name,...args)=>win.evaluate(([name,args])=>window.dexerion.invoke(name,...args),[name,args]);
      const second = await invoke(run.win,'dex:account-create',{name:'Witness calibration'});
      const secondId = await invoke(run.win,'dex:account-switch',second.id);
      await expect.poll(async()=>{
        const pages = run.app.windows().filter(w=>!w.isClosed() && w.url().includes('/shell.html'));
        proof.playwrightShells = pages.length;
        const states = await Promise.all(pages.map(w=>invoke(w,'dex:get-state').catch(()=>null)));
        return states.some(s=>s?.winId===secondId && s.active) &&
          states.some(s=>s?.account?.id==='default' && s.active) && pages.length===2;
      }).toBe(true);
      const sample = (profile, arm)=>new Promise(write=>sampleWindowsLaunch({
        executable:require('electron'),profile,started,write,
        ...(timing ? {writePhases:rows=>{ proof.phases[arm]=rows; }} : {}),
      }));
      // Keep the two verified real windows alive during both samples. A
      // different profile switch must not match these or any other window.
      proof.own = await sample(run.profile,'owned');
      proof.excluded = await sample(run.profile+'-never-launched','excluded');
      expect(proof.own).toMatchObject({outcome:'sampled',roots:2,visible:2,minimized:0,nonempty:2,displayCandidates:2});
      expect(proof.excluded).toMatchObject({outcome:'child-not-observed'});
      expect(proof.own.durationMs).toBeGreaterThanOrEqual(0);
      expect(proof.excluded.durationMs).toBeGreaterThanOrEqual(0);
      proof.validated=true;
    } finally {
      try {
        if (run) {
          try { await run.app.close(); }
          finally { fs.rmSync(run.profile,{recursive:true,force:true,maxRetries:5,retryDelay:200}); }
        }
      } catch (error) {
        proof.validated=false;
        throw error;
      } finally {
        fs.writeFileSync(output,JSON.stringify(proof,null,2));
        console.log('[startup-native-control] '+JSON.stringify(proof));
      }
    }
  });
}
