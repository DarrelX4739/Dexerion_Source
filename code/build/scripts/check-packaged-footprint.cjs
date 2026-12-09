'use strict';
// Dev-only structural tripwire; not an install/download or running-memory target.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { getRawHeader, extractFile } = require('@electron/asar');

// Windows post-prune 29,918,687 B; dev-V 2443d9f0 Linux 29,858,705 B.
// Intentionally leave about 3.5 MiB for growth; review/update when planned
// assets or dependencies justify a larger package instead of removing features.
const BUDGET = Object.freeze({ appAsar:32*1024*1024, bundledNpm:256*1024 });
const DUPLICATE_PACKAGES = Object.freeze([
  'framer-motion','lucide','motion','motion-dom','motion-utils','open-props','tslib',
]);
const REQUIRED = Object.freeze([
  'main.js', 'package.json', 'node_modules/adm-zip/adm-zip.js',
  'assets/pdf/pdf.min.mjs', 'assets/pdf/pdf.worker.min.mjs',
  'assets/vendor/readability.js', 'assets/vendor/tesseract.min.js',
  'assets/ocr/worker.min.js', 'assets/ocr/eng.traineddata.gz',
  'assets/ocr/tesseract-core-lstm.wasm.js', 'assets/ocr/tesseract-core-simd-lstm.wasm.js',
  'assets/ocr/tesseract-core-relaxedsimd-lstm.wasm.js',
  'assets/vendor/lucide.min.js', 'assets/vendor/lucide-shell.js', 'assets/vendor/motion.js',
  'assets/preview-menu.js',
]);

// Orbit v0.2 replaces exactly these two Geist subsets. Keep the original
// license byte-for-byte and require the reviewed replacements, not any font.
const ORBIT_PREDECESSOR = ['latin', 'latin-ext'].map(subset =>
  'assets/fonts/geist-'+subset+'-wght-normal.woff2');
const ORBIT_FILES = Object.freeze({
  'assets/fonts/dexerion-sans-orbit-latin.woff2':'64aff52b4abc08f226c2b414b0a5b5beb93674b8bba9c1fa6e011f6a37b2df6a',
  'assets/fonts/dexerion-sans-orbit-latin-ext.woff2':'0dc95e667f8b5cd5d4f0b270d5ac03d7102674f8f86dba6e8112711db588c4b7',
  'assets/fonts/Dexerion-Sans-Orbit-NOTICE.txt':'77ea4d9a85459f7fe8995caaf149a2391e1bdb0b8b1e04417a32b129de4c1c5d',
});

function checkPackagedFootprint(archive) {
  assert.equal(path.basename(archive),'app.asar','supply the built resources/app.asar');
  const file = fs.lstatSync(archive);
  assert(file.isFile(),'the app archive must be a regular file');
  assert(!fs.existsSync(archive+'.unpacked'),'unexpected unpacked payload; audit and update the footprint budget deliberately');
  const { header, headerSize } = getRawHeader(archive);
  let files=0, npmFiles=0, npmBytes=0;
  const forbidden=new Set(), missing=new Set(REQUIRED), developerFiles=[];
  function walk(entries, parent=[]) {
    for(const [name,entry] of Object.entries(entries)) {
      assert(name!=='.' && name!=='..' && !/[\\/]/.test(name),'unexpected archive path segment');
      const next=[...parent,name];
      if(entry.files) { walk(entry.files,next); continue; }
      const loc=next.join('/');
      const offset=Number(entry.offset);
      assert(!entry.link && !entry.unpacked && typeof entry.offset==='string' &&
        /^\d+$/.test(entry.offset) && Number.isSafeInteger(offset) &&
        Number.isSafeInteger(entry.size) && entry.size>=0 && 8+headerSize+offset+entry.size<=file.size,
        'unexpected or invalid packaged member: '+loc);
      files++;
      missing.delete(loc);
      if(next[0]==='dev' || loc==='TESTLOG.md') developerFiles.push(loc);
      if(next[0]!=='node_modules')continue;
      npmFiles++;
      npmBytes+=entry.size;
      for(let i=0;i<next.length-1;i++){
        if(next[i]==='node_modules' && DUPLICATE_PACKAGES.includes(next[i+1]))forbidden.add(next[i+1]);
      }
    }
  }
  walk(header.files);
  const issues=[];
  const budget=(label,actual,max)=> {
    if(actual>max)issues.push(`${label} uses ${actual} B, budget is ${max} B (+${actual-max} B)`);
  };
  budget('resources/app.asar',file.size,BUDGET.appAsar);
  budget('bundled npm payload',npmBytes,BUDGET.bundledNpm);
  if(forbidden.size)issues.push('previously pruned duplicate npm packages returned: '+[...forbidden].sort().join(', '));
  if(missing.size)issues.push('expected packaged runtime members are missing: '+[...missing].sort().join(', '));
  if(developerFiles.length)issues.push('developer-only files in the package: '+developerFiles.sort().join(', '));
  return { appAsarBytes:file.size, appAsarBudgetBytes:BUDGET.appAsar,
    appAsarHeadroomBytes:BUDGET.appAsar-file.size, files, bundledNpmBytes:npmBytes,
    bundledNpmBudgetBytes:BUDGET.bundledNpm,bundledNpmHeadroomBytes:BUDGET.bundledNpm-npmBytes,
    bundledNpmFiles:npmFiles, issues };
}
// Review-only, paired check against the specified baseline. Keep
// all other baseline paths, including the app's help, legal and attribution
// text. Test results stay in the repository, not in the installed browser.
// Follow-on Orbit code experiments compare against an already-pruned build.
const ORBIT_CODE_BUDGET_DELTA_BYTES = 4096;
function compareReviewFootprint(previous, candidate, { orbitPair = false } = {}) {
  const inventory = archive => {
    const files = new Set();
    function walk(entries, prefix) {
      for (const [name, entry] of Object.entries(entries)) {
        const member = prefix ? prefix + '/' + name : name;
        if (entry.files) walk(entry.files, member); else files.add(member);
      }
    }
    walk(getRawHeader(archive).header.files, '');
    return files;
  };
  const before = inventory(previous), after = inventory(candidate);
  const removed = [...before].filter(n => !after.has(n)).sort();
  if (orbitPair) {
    for (const archive of [previous,candidate]) {
      assert.deepEqual(checkPackagedFootprint(archive).issues, [], 'post-Orbit archives must satisfy both independent budgets');
    }
    assert.equal(removed.length, 0, 'unexpected post-Orbit packaged paths removed: '+removed.join(', '));
    assert(before.has('assets/fonts/OFL-Geist.txt') && after.has('assets/fonts/OFL-Geist.txt'),
      'Orbit requires the original Geist license');
    assert(ORBIT_PREDECESSOR.every(name => !before.has(name) && !after.has(name)), 'old Geist subsets may not return');
    for (const [name,sha] of Object.entries(ORBIT_FILES)) {
      for (const archive of [previous,candidate]) {
        const directoryMember = name.split('/').join(path.sep);
        assert.equal(createHash('sha256').update(extractFile(archive,directoryMember)).digest('hex'), sha,
          'Orbit asset differs from the reviewed copy: '+name);
      }
    }
  } else assert(removed.includes('TESTLOG.md'), 'only the historical developer QA log is required to be removed');
  // The standalone Search with Dexerion AI surface was deliberately retired.
  // This exception does not include the Dexi sidebar or the shared Web Search engine.
  if (removed.some(name => ORBIT_PREDECESSOR.includes(name))) {
    assert(ORBIT_PREDECESSOR.every(name => before.has(name) && !after.has(name)),
      'Orbit must replace both old Geist subsets without shipping a duplicate');
    assert(before.has('assets/fonts/OFL-Geist.txt') && after.has('assets/fonts/OFL-Geist.txt'),
      'Orbit requires the original Geist license');
    for (const [name,sha] of Object.entries(ORBIT_FILES)) {
      assert(after.has(name), 'missing approved Orbit asset: '+name);
      const bytes = extractFile(candidate, name.split('/').join(path.sep));
      assert.equal(createHash('sha256').update(bytes).digest('hex'), sha, 'Orbit asset differs from the reviewed copy: '+name);
    }
  }
  const unexpected = removed.filter(name => name !== 'TESTLOG.md' &&
    name !== 'src/renderer/ai-search.js' && !ORBIT_PREDECESSOR.includes(name));
  assert.equal(unexpected.length, 0, 'unexpected packaged paths removed: '+unexpected.join(', '));
  const docs = [...before].filter(n => n !== 'TESTLOG.md' &&
    (/\.md$/i.test(n) || /(?:^|\/)(?:licenses?|notices?|copying)(?:[. -]|$)/i.test(n)));
  for (const name of docs) {
    // Compare slash-stable names, but @electron/asar's directory lookup
    // splits on the host separator (not both separators on Windows).
    const member = name.split('/').join(path.sep);
    assert(extractFile(previous,member).equals(extractFile(candidate,member)), 'packaged notice or documentation changed: '+name);
  }
  const deltaBytes = fs.statSync(candidate).size - fs.statSync(previous).size;
  const maxDelta = orbitPair ? ORBIT_CODE_BUDGET_DELTA_BYTES : 0;
  assert(deltaBytes <= maxDelta, 'packaged archive grew by '+deltaBytes+' bytes (allowed '+maxDelta+')');
  return {removed, unchangedDocuments:docs.length, deltaBytes};
}
if(require.main===module){
  try {
    const [, , candidate, previous, mode, ...more] = process.argv;
    assert(candidate && !more.length && (!mode || mode === '--orbit-pair' && previous),
      'usage: node check-packaged-footprint.cjs candidate-app.asar [predecessor-app.asar [--orbit-pair]]');
    const result=checkPackagedFootprint(path.resolve(candidate));
    if(previous) result.comparison=compareReviewFootprint(path.resolve(previous),path.resolve(candidate), { orbitPair:mode==='--orbit-pair' });
    console.log(JSON.stringify(result));
    if(result.issues.length) {
      console.error('Packaged footprint guard failed:\n- '+result.issues.join('\n- ')+
        '\nIf intentional, review the bytes/dependencies with the feature and update this dev-only budget.');
      process.exitCode=1;
    }
  } catch(error) {
    console.error('Packaged footprint guard could not verify the artifact: '+error.message);
    process.exitCode=1;
  }
}
module.exports={ BUDGET, REQUIRED, checkPackagedFootprint, compareReviewFootprint };
