'use strict';
// Stage a copy of only the selected tests, leaving the checkout and ASAR untouched.
const fs=require('node:fs'), p=require('node:path'), a=require('node:assert/strict');
const names=['appimage-smoke','navigation','release-about','settings-library',
  'session-restore-setting','recently-closed-keyboard','site-permissions'];
function stage(build,dest){
  fs.mkdirSync(dest);
  fs.symlinkSync(p.resolve(build,'node_modules'),p.join(dest,'node_modules'),'dir');
  const revised=['settings-choice-ready.js','settings-section.js','release-about.spec.js','settings-library.spec.js'];
  for (const file of [...revised,'options-menu-fixture.js','trusted-view-input.js','popup-window-fixture.js',
        ...names.map(n=>n+'.spec.js')]) {
    const source=revised.includes(file) ? p.resolve(__dirname,'../../../code/build/e2e')
      : file==='navigation.spec.js' ? __dirname : p.join(build,'e2e');
    fs.copyFileSync(p.join(source,file),p.join(dest,file));
  }
  fs.copyFileSync(p.join(build,'e2e/app.js'),p.join(dest,'original.cjs'));
  fs.copyFileSync(p.join(__dirname,'launch.cjs'),p.join(dest,'app.js'));
  for(const f of ['reporter.cjs','observe.cjs']) fs.copyFileSync(p.join(__dirname,f),p.join(dest,f));
  for(const name of ['release-about','settings-library']){
    const file=p.join(dest,name+'.spec.js');
    const hook=phase=>"await require('./observe.cjs')(app,win,'"+name+"','"+phase+"').catch(()=>{});";
    const text=fs.readFileSync(file,'utf8').replace("clickOption(app, 'settings')","clickOption(app,'settings')")
      .replace(/await expect\.poll\(\(\) => win.evaluate\(settingsChoiceReady\)\)|expect\(await clickOption/, match=>hook('menu')+match)
      .replace("clickOption(app,'settings')).toBe(true);","clickOption(app,'settings')).toBe(true);"+hook('click'))
      .replace('  } finally {','  } finally {'+hook('end'));
    fs.writeFileSync(file,text);
  }
  fs.writeFileSync(p.join(dest,'playwright.config.js'),"module.exports={testDir:'.',workers:1,timeout:300000,retries:0,expect:{timeout:15000},use:{trace:'off'},reporter:[['json'],['./reporter.cjs']]};\n");
}
function summarize(doc){
  const expected=names.flatMap(n=>Array(n==='site-permissions'?2:1).fill(n+'.spec.js')).sort();
  a.equal(doc.errors.length,0);
  const rows=[];
  function collect(s){
    for(const spec of s.specs||[]){
      a.equal(spec.tests.length,1);
      const test=spec.tests[0];
      a.equal(test.status,'expected');
      a.equal(test.expectedStatus,'passed');
      a.equal(test.results.length,1);
      const res=test.results[0];
      a.equal(res.status,'passed');
      a.equal(res.retry,0);
      a.equal(res.errors.length,0);
      a.ok(Number.isFinite(res.duration) && res.duration>=0);
      rows.push({file:p.basename(spec.file),title:spec.title,ms:res.duration});
    }
    for(const child of s.suites||[])collect(child);
  }
  collect(doc);
  a.deepEqual(rows.map(r=>r.file).sort(),expected);
  a.equal(new Set(rows.map(r=>r.file+' '+r.title)).size,8);
  return rows;
}
module.exports={stage,summarize};
if(require.main===module){
  const [op,input,out]=process.argv.slice(2);
  if(op==='stage')stage(input,out);
  else {
    a.equal(op,'receipt');
    fs.writeFileSync(out,JSON.stringify(summarize(JSON.parse(fs.readFileSync(input))),null,2)+'\n',{flag:'wx'});
  }
}
