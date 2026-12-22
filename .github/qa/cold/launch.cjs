'use strict';
const a=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const original=require('./original.cjs');
module.exports={...original,async launchDexerion(options={}){
  const image=path.join(process.env.HOME,'.local/opt/Dexerion/Dexerion.AppImage');
  a.equal(process.env.DEX_E2E_PACKAGED_EXECUTABLE,image);
  a.equal(process.env.APPIMAGE_EXTRACT_AND_RUN,'1');
  a.equal(fs.realpathSync(image),image);
  a.ok(!options.aiBase && !options.env && !options.checkWeakKeyring);
  const run=await original.launchDexerion({...options,chromiumSandbox:true,attempts:1});
  try{
    const observed=await run.app.evaluate(({app})=>({
      packaged:app.isPackaged,image:process.env.APPIMAGE,profile:app.getPath('userData'),
      archive:app.getAppPath(),exe:process.execPath,argv:process.argv
    }));
    a.equal(observed.packaged,true);
    a.equal(observed.image,image);
    a.equal(path.resolve(observed.profile),path.resolve(run.profile));
    a.equal(path.basename(observed.exe),'dexerion-bin');
    a.equal(path.basename(observed.archive),'app.asar');
    const digest=require('node:crypto').createHash('sha256').update(fs.readFileSync(observed.archive)).digest('hex');
    a.equal(digest,'ac6b98d5b2cb7afb3d47005cc499027b849401c34a5536ac2465f9d0486ce8e1');
    a.ok(!observed.argv.some(v=>/^--(no-sandbox|disable-(setuid|namespace|seccomp-filter)-sandbox)(=|$)/.test(v)));
    return run;
  }catch(err){await run.app.close();throw err;}
}};
