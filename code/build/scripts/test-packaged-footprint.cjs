'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const test=require('node:test');
const {createPackage}=require('@electron/asar');
const {finished}=require('node:stream/promises');
const {BUDGET,REQUIRED,checkPackagedFootprint,compareReviewFootprint}=require('./check-packaged-footprint.cjs');

async function fixture(t,extend){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'dex-footprint-control-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:4}));
  const source=path.join(root,'source');
  const put=(loc,bytes)=>{
    const file=path.join(source,...loc.split('/'));
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,bytes);
    return file;
  };
  put('main.js','require("adm-zip");');
  put('package.json','{"main":"main.js"}');
  put('node_modules/adm-zip/adm-zip.js','/* fixture */');
  for (const asset of REQUIRED.filter(loc=>loc.startsWith('assets/'))) put(asset,'fixture asset');
  if(extend)extend(put);
  const archive=path.join(root,'app.asar');
  // The pinned ASAR packer returns the Writable after end() is requested.
  // Inspect the archive only after all fixture bytes have been written.
  await finished(await createPackage(source,archive));
  return archive;
}
test('accepts a lean built archive and reports exact npm bytes and headroom',async t=>{
  const archive=await fixture(t);
  const result=checkPackagedFootprint(archive);
  assert.deepEqual(result.issues,[]);
  assert.equal(result.appAsarBytes,fs.statSync(archive).size);
  assert.equal(result.appAsarHeadroomBytes,BUDGET.appAsar-result.appAsarBytes);
  assert.equal(result.bundledNpmBytes,Buffer.byteLength('/* fixture */'));
  assert.equal(result.files,REQUIRED.length);
  assert.equal(result.bundledNpmFiles,1);
});
test('flags a missing feature asset, shipped developer entrypoint or archived QA log',async t=>{
  const archive=await fixture(t,put=>{
    fs.unlinkSync(put('assets/pdf/pdf.worker.min.mjs',''));
    put('dev/self-test.js','/* development only */');
    put('TESTLOG.md','historical developer QA log');
  });
  assert.deepEqual(checkPackagedFootprint(archive).issues,[
    'expected packaged runtime members are missing: assets/pdf/pdf.worker.min.mjs',
    'developer-only files in the package: TESTLOG.md, dev/self-test.js',
  ]);
});
test('detects known nested duplicates even below both budgets',async t=>{
  const a=await fixture(t,put=>{
    put('node_modules/adm-zip/node_modules/lucide/part.js','small but redundant');
    put('node_modules/open-props/open-props.css','small but redundant');
    put('assets/vendor/lucide.min.js','intended vendor file, keep');
  });
  const r=checkPackagedFootprint(a);
  assert.deepEqual(r.issues,['previously pruned duplicate npm packages returned: lucide, open-props']);
});
test('separately flags genuine archive growth and bundled npm growth',async t=>{
  const a=await fixture(t,put=>fs.truncateSync(put('assets/addition.bin',''),BUDGET.appAsar));
  const b=await fixture(t,put=>fs.truncateSync(put('node_modules/feature/addition.bin',''),BUDGET.bundledNpm));
  const big=checkPackagedFootprint(a),deps=checkPackagedFootprint(b);
  assert.equal(big.issues.length,1);
  assert.match(big.issues[0],/^resources\/app\.asar uses/);
  assert.equal(deps.issues.length,1);
  assert.match(deps.issues[0],/^bundled npm payload uses/);
});
test('refuses a secondary unpacked payload that would escape either budget',async t=>{
  const a=await fixture(t);
  fs.mkdirSync(a+'.unpacked');
  assert.throws(()=>checkPackagedFootprint(a),/unexpected unpacked payload/);
});

test('paired review keeps unrelated files and docs intact and cannot grow the archive', async t => {
  const docs = (put, nestedNotice='nested dependency notice') => {
    put('LICENSE.txt', 'notice');
    put('node_modules/adm-zip/LICENSE', nestedNotice);
    put('vendor/licenses/COPYING', 'attribution');
  };
  const before = await fixture(t, put => { put('TESTLOG.md','historical QA '.repeat(400)); docs(put); });
  const after = await fixture(t, put => docs(put));
  const result = compareReviewFootprint(before, after);
  assert.deepEqual(result.removed, ['TESTLOG.md']);
  assert.equal(result.unchangedDocuments, 3);
  assert(result.deltaBytes < 0);
  await assert.rejects(async () => compareReviewFootprint(before, await fixture(t)), /unexpected packaged paths removed: LICENSE.txt/);
  await assert.rejects(async () => compareReviewFootprint(before, await fixture(t, put => {
    docs(put);
    put('TESTLOG.md','the developer log must not ship');
  })), /historical developer QA log is required to be removed/);
  await assert.rejects(async () => compareReviewFootprint(before, await fixture(t, put => docs(put,'different'))), /notice or documentation changed: node_modules\/adm-zip\/LICENSE/);
  const large = await fixture(t, put => { docs(put); put('extra.bin',Buffer.alloc(8192)); });
  assert.throws(() => compareReviewFootprint(before, large), /archive grew/);
});

test('paired review permits retiring only the standalone AI Search renderer', async t => {
  const retired = 'src/renderer/ai-search.js';
  const sidebar = 'src/renderer/ai-sidebar.js';
  const before = await fixture(t, put => {
    put('TESTLOG.md', 'historical QA '.repeat(400));
    put(retired, 'retired full-window search');
    put(sidebar, 'Dexi chat stays');
    put('LICENSE.txt', 'original notice');
  });
  const candidate = await fixture(t, put => {
    put(sidebar, 'Dexi chat stays');
    put('LICENSE.txt', 'original notice');
  });
  assert.deepEqual(compareReviewFootprint(before,candidate).removed, ['TESTLOG.md', retired]);
  await assert.rejects(async () => compareReviewFootprint(before, await fixture(t, put => {
    put('LICENSE.txt', 'original notice');
  })), /unexpected packaged paths removed: src\/renderer\/ai-sidebar\.js/);
});

test('paired review admits only the exact Orbit migration with both subsets and original license', async t => {
  const fonts = path.join(__dirname, '../../code/assets/fonts');
  const assets = 'assets/fonts/';
  const license = put => put(assets+'OFL-Geist.txt', fs.readFileSync(path.join(fonts, 'OFL-Geist.txt')));
  const old = ['geist-latin-wght-normal.woff2','geist-latin-ext-wght-normal.woff2'];
  const newFiles = ['dexerion-sans-orbit-latin.woff2','dexerion-sans-orbit-latin-ext.woff2','Dexerion-Sans-Orbit-NOTICE.txt'];
  const before = await fixture(t, put => {
    put('TESTLOG.md','historical QA '.repeat(400));
    license(put);
    for (const name of old) put(assets+name,Buffer.alloc(26000));
  });
  const replacement = (put, omit, tamper) => {
    if (omit !== 'OFL-Geist.txt') license(put);
    for (const name of newFiles) {
      if (name !== omit) put(assets+name, tamper === name ? Buffer.alloc(1) : fs.readFileSync(path.join(fonts,name)));
    }
  };
  assert.equal(compareReviewFootprint(before, await fixture(t, replacement)).removed.length, 3);
  await assert.rejects(async () => compareReviewFootprint(before,await fixture(t,put=>replacement(put,newFiles[1]))),/missing approved Orbit asset/);
  await assert.rejects(async () => compareReviewFootprint(before,await fixture(t,put=>replacement(put,'OFL-Geist.txt'))),/requires the original Geist license/);
  await assert.rejects(async () => compareReviewFootprint(before,await fixture(t,put=>replacement(put,null,newFiles[0]))),/Orbit asset differs/);
  await assert.rejects(async () => compareReviewFootprint(before,await fixture(t,put=>{
    replacement(put);
    put(assets+old[0],Buffer.alloc(1));
  })),/replace both old Geist subsets/);
});

test('post-Orbit pair checks both budgets, exact fonts, all paths and documentation', async t => {
  const fonts = path.join(__dirname, '../../code/assets/fonts');
  function orbit(put,{doc='untouched help',extra='',old=false,notice=false,omit=false}={}) {
    for (const file of ['OFL-Geist.txt','dexerion-sans-orbit-latin.woff2',
      'dexerion-sans-orbit-latin-ext.woff2','Dexerion-Sans-Orbit-NOTICE.txt']) {
      put('assets/fonts/'+file,notice&&file.endsWith('NOTICE.txt')?'tampered':fs.readFileSync(path.join(fonts,file)));
    }
    if(old) put('assets/fonts/geist-latin-wght-normal.woff2','duplicate');
    put('guide.md',doc); put('src/main/core.js','same core'+extra);
    if(!omit) put('src/main/small.js','still required');
  }
  const base=await fixture(t,orbit), candidate=await fixture(t,put=>orbit(put,{extra:'a'.repeat(210)}));
  const result=compareReviewFootprint(base,candidate,{orbitPair:true});
  assert.deepEqual(result.removed,[]);
  assert(result.deltaBytes>=210&&result.deltaBytes<=4096);
  assert.throws(()=>compareReviewFootprint(base,candidate),/historical developer QA log/);
  const rejected=[
    [{omit:true},/post-Orbit packaged paths removed/],
    [{doc:'tampered'},/notice or documentation changed/],
    [{old:true},/old Geist subsets/],
    [{notice:true},/reviewed copy/],
    [{extra:'a'.repeat(5000)},/archive grew/],
  ];
  for (const [opts,error] of rejected) {
    await assert.rejects(async()=>compareReviewFootprint(base,await fixture(t,put=>orbit(put,opts)),{orbitPair:true}),error);
  }
  const unsafe=await fixture(t,put=>{orbit(put);put('TESTLOG.md','bad');});
  assert.throws(()=>compareReviewFootprint(unsafe,candidate,{orbitPair:true}),/both independent budgets/);
});
