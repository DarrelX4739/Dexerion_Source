'use strict';
// Runs from the clean, separately checked out app. No update stamp, launch or publisher.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');

const source = '1522667a762ba16ca94cf5858c43017d2869dee3';
const tree = 'c206534b617593a40ae9a6782ab0290717326b52';
const electronZip = '0852ee34438a1f9590e1cd9641dcd7e81073f480eb540bb1f192838916e5fcde';
const setup = 'Dexerion-Setup-Linux-x64.run';
const build = path.resolve('code/build');
const tools = createRequire(path.join(build, 'package.json'));
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const git = (...args) => execFileSync('git', args, {encoding:'utf8'}).trim();

function checkSource() {
  assert.equal(git('rev-parse','HEAD'), source);
  assert.equal(git('rev-parse','HEAD^{tree}'), tree);
  assert.equal(git('status','--porcelain','--untracked-files=all'), '');
  assert(!fs.existsSync('code/code/update-build-info.json'));
  const lock = tools('./package-lock.json');
  assert.equal(lock.packages['node_modules/electron'].version, '44.11.6');
  assert.equal(lock.packages['node_modules/electron-builder'].version, '26.15.3');
  for (const [key, item] of Object.entries(lock.packages)) {
    if (!key) continue;
    assert.match(item.resolved, /^https:\/\/registry\.npmjs\.org\//);
    assert.match(item.integrity, /^sha512-/);
  }
}

// Keep the branded release.yml Linux target and afterPack hook. A null publisher
// prevents electron-builder generating feed metadata even with --publish never.
function config() {
  const checksums = tools('./node_modules/electron/checksums.json');
  assert.equal(checksums['electron-v44.11.6-linux-x64.zip'], electronZip);
  const c = structuredClone(tools('./electron-builder.json'));
  assert.deepEqual(c.appImage.executableArgs, []);
  c.directories.output = 'dist';
  Object.assign(c.extraMetadata, {author:'Dexerion', homepage:'https://github.com/DarrelX4739/Dexerion_Source'});
  c.linux = { target:['AppImage'], artifactName:'Dexerion-${version}-${arch}.${ext}',
    icon:'../code/assets/logo.png', category:'Network', executableName:'dexerion',
    desktop:{entry:{StartupWMClass:'Dexerion'}} };
  c.afterPack = path.resolve('.github/packaging/after-pack.cjs');
  c.electronDownload = {checksums};
  c.publish = null;
  return c;
}

function checkAsar(file) {
  const {extractFile,listPackage,statFile} = tools('@electron/asar');
  const metadata = JSON.parse(extractFile(file,'package.json'));
  assert.equal(metadata.version,'1.0.0');
  assert.equal(metadata.main,'main.js');
  assert.equal(metadata.productName,'Dexerion');
  assert.deepEqual(metadata.dependencies, {'adm-zip':'0.6.1'});
  const expected = git('ls-files','code/code').split('\n').map(f=>f.slice(10))
    .filter(f=>!f.startsWith('dev/') && f!=='TESTLOG.md').sort();
  const actual = listPackage(file).map(f=>f.slice(1)).filter(f=>!statFile(file,f).files);
  assert.deepEqual(actual.filter(f=>f!=='package.json' && !f.startsWith('node_modules/adm-zip/')).sort(),expected);
  const dependency = 'node_modules/adm-zip/';
  const bundled = actual.filter(f=>f.startsWith(dependency));
  assert(bundled.includes(dependency+'adm-zip.js'));
  for (const f of bundled) {
    assert(!f.split('/').includes('..'));
    const original = fs.readFileSync(path.join(build,f));
    const packed = extractFile(file,f);
    if (f===dependency+'package.json') {
      // electron-builder prunes these metadata entries from dependencies.
      const {scripts,keywords,bugs,...retained} = JSON.parse(original);
      assert.deepEqual(JSON.parse(packed),retained);
    } else assert(packed.equals(original));
  }
  for (const f of expected) assert(extractFile(file,f).equals(fs.readFileSync(path.join('code/code',f))));
  return expected.length;
}

function main() {
  checkSource();
  const out = path.resolve('../qa-output');
  const run = (bin,args,cwd=process.cwd()) => execFileSync(bin,args,{cwd,stdio:'ignore'});
  assert.equal(process.platform,'linux');
  assert.equal(process.arch,'x64');
  assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
  assert.equal(process.env.GITHUB_EVENT_NAME,'workflow_dispatch');
  assert.equal(process.env.GITHUB_REPOSITORY,'DarrelX4739/Dexerion_Source');
  assert.equal(process.env.GITHUB_REF,'refs/heads/review/qa-package-1522667');
  assert.equal(process.env.OPERATION,'package');
  assert.equal(process.env.PLATFORM,'linux');
  assert.equal(process.env.GITHUB_RUN_ATTEMPT,'1');
  assert.match(process.env.GITHUB_RUN_ID,/^[1-9][0-9]*$/);
  assert.equal(process.version,'v24.24.0');
  assert.equal(process.env.APPIMAGE_TOOLS_PATH,undefined);
  assert.equal(process.env.DEX_PACKAGE_SOURCE,source);
  assert.equal(process.env.GITHUB_SHA,process.env.REVIEW_SHA);
  assert.match(process.env.GITHUB_SHA,/^[0-9a-f]{40}$/);
  assert(!fs.existsSync(path.join(build,'dist')));
  assert(!fs.existsSync(path.join(build,'node_modules')));
  run('npm',['ci','--include=dev','--ignore-scripts','--no-audit','--no-fund'],build);
  const cfg = path.join(build,'electron-builder.ci.json');
  fs.writeFileSync(cfg, JSON.stringify(config(),null,2), {flag:'wx'});
  try {
    run(process.execPath,['node_modules/electron-builder/cli.js','--linux','AppImage','--x64',
      '--config','electron-builder.ci.json','--publish','never'],build);
  } finally { fs.unlinkSync(cfg); }
  checkSource();
  const dist = path.join(build,'dist');
  const images = fs.readdirSync(dist).filter(f=>f.endsWith('.AppImage'));
  assert.deepEqual(images,['Dexerion-1.0.0-x86_64.AppImage']);
  const image = path.join(dist,images[0]);
  const runtime = path.join(dist,'linux-unpacked');
  const asar = path.join(runtime,'resources/app.asar');
  assert.deepEqual(fs.readdirSync(path.dirname(asar)),['app.asar']);
  run(process.execPath,['code/build/scripts/check-packaged-footprint.cjs',asar]);
  const count = checkAsar(asar);
  run(process.execPath,['.github/packaging/check-appimage-launcher.cjs',image]);
  const witness = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP,'qa-witness-'));
  run(image,['--appimage-extract','resources/app.asar'],witness);
  assert.equal(sha(path.join(witness,'squashfs-root/resources/app.asar')),sha(asar));
  const file = path.join(out,setup);
  run(process.execPath,['.github/packaging/linux-installer/build.cjs','--runtime',runtime,
    '--payload',image,'--logo','code/code/assets/logo.png','--output',file]);
  run(file,['--verify']);
  checkSource();
  const receipt = {schemaVersion:1,platform:'linux-x64',sourceCommit:source,sourceTree:tree,
    toolingCommit:source,reviewCommit:process.env.GITHUB_SHA,run:process.env.GITHUB_RUN_ID,
    appVersion:'1.0.0',electron:'44.11.6',electronBuilder:'26.15.3',electronZipSha256:electronZip,
    lockSha256:sha(path.join(build,'package-lock.json')),artifact:setup,artifactBytes:fs.statSync(file).size,
    artifactSha256:sha(file),appImageSha256:sha(image),appAsarSha256:sha(asar),checkedSourceFiles:count,
    scope:'unsigned package only',updateEnrolled:false};
  fs.writeFileSync(file+'.sha256',receipt.artifactSha256+'  '+setup+'\n',{flag:'wx'});
  fs.writeFileSync(path.join(out,'build-provenance.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
}
if (require.main === module) {
  try { main(); } catch { console.error('DEX_LINUX_PACKAGE_HOLD'); process.exitCode=1; }
}
module.exports = {checkSource,config,checkAsar};
