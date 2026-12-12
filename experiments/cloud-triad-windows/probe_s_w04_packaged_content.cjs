'use strict';
// Inert test-only diagnostic for the already pinned c5958 S ASAR reader.
// It neither creates/pins custody nor authorizes any measurement.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');

const PREFIX = 'DEX_S_W04_CONTENT ';
const MODE = Object.freeze({ PRE:'--before-package', POST:'--after-package' });
const TOKEN = 'reviewed-s-w04-content-diagnostic-v1';
const PRE_RESULT = 'exact_raw_checkout_verified';
const RESULT = 'exact_content_verified';
const CHECKS = Object.freeze([
  ['src/renderer/options-menu-content.js','d129579c7b21820c5ac4a3ae495d70ade0d9cfe7','options_leaf_unqualified','raw_options_unqualified'],
  ['src/renderer/pages/privacy.html','826c904c1f0a21ed0f1d7b768dc04a1f06e49f54','privacy_leaf_unqualified','raw_privacy_unqualified'],
  ['src/renderer/pages/settings.html','65e3bace5a7696aed373a51d10c310af58bc4865','settings_leaf_unqualified','raw_settings_unqualified'],
  ['src/main/browser.js','1ece9ed595ea9521c4a90ad6c410183404df8a42','browser_leaf_unqualified','raw_browser_unqualified'],
]);
const SCOPE_REFUSAL = 'reader_scope_unqualified';
const SUBPROCESS_REFUSAL = 'reader_subprocess_unqualified';
const FAIL_PRE = new Set([SCOPE_REFUSAL,SUBPROCESS_REFUSAL,...CHECKS.map(c => c[3])]);
const FAIL_POST = new Set([SCOPE_REFUSAL,'reader_unavailable','asar_metadata_unqualified',
                           'electron_runtime_unqualified',...CHECKS.map(c => c[2])]);
function shaGitBlob(input) {
  if (!Buffer.isBuffer(input)) throw new TypeError('blob');
  return crypto.createHash('sha1').update('blob '+input.length+'\0').update(input).digest('hex');
}

function classify(readback) {
  let p;
  try {
    p = JSON.parse(readback.extract('package.json').toString('utf8'));
    if (p?.name !== 'dexerion' || p?.version !== '1.0.0') return 'asar_metadata_unqualified';
  } catch { return 'asar_metadata_unqualified'; }
  try {
    const runtime = readback.version().trim().replace(/^v/,'');
    if (runtime !== '44.11.6' || runtime !== readback.lockVersion()) return 'electron_runtime_unqualified';
  } catch { return 'electron_runtime_unqualified'; }
  for(const [key, hash, refusal] of CHECKS) {
    try {
      if (shaGitBlob(readback.extract(key)) !== hash) return refusal;
    } catch { return refusal; }
  }
  return RESULT;
}

function samePath(a,b) { return path.relative(a,b) === ''; }
function dir(d) {
  if (typeof d !== 'string' || !path.isAbsolute(d) || !fs.lstatSync(d).isDirectory() ||
      !samePath(fs.realpathSync(d),d)) throw new Error('scope');
  return path.normalize(d);
}
function file(f) {
  if (!fs.lstatSync(f).isFile() || !samePath(fs.realpathSync(f),f)) throw new Error('file');
  return f;
}

// The outer (no-launch) workflow fixes the event/ref, raw harness blobs and
// checkout git identities. This inner check independently binds its paths.
function scope(args,cwd,env) {
  if (env.DX_S_W04_CONTENT_REVIEW !== TOKEN ||
      Object.entries(env).some(([k,v])=>/^(?:NODE_OPTIONS|NODE_PATH)$/i.test(k) && v !== '') ||
      !((args[0] === MODE.PRE && args.length === 1) ||
        (args[0] === MODE.POST && args.length === 2 && path.isAbsolute(args[1])))) throw new Error('scope');
  const ws=dir(env.GITHUB_WORKSPACE), stage=dir(env.DX_SCOPE);
  const build = dir(path.join(ws,'exact-s-src','code','build'));
  if (!samePath(build,dir(cwd))) throw new Error('scope');
  const archive=path.join(stage,'S','win-unpacked','resources','app.asar');
  if (args[0] === MODE.POST && !samePath(archive,args[1])) throw new Error('scope');
  return {build,archive};
}

function checkoutReadback(build) {
  const runtimeSource=dir(path.join(build,'..','code'));
  for (const [leaf,hash,,failure] of CHECKS) {
    try {
      const target=file(path.join(runtimeSource,...leaf.split('/')));
      const run=spawnSync('git',['-C',build,'hash-object','--no-filters','--',target],{
        encoding:'utf8', windowsHide:true, timeout:3000, maxBuffer:256,
        env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1'},
      });
      if (run.error || run.signal || run.status !== 0 ||
          !/^[0-9a-f]{40}\r?\n$/.test(run.stdout)) return SUBPROCESS_REFUSAL;
      if (run.stdout.trim() !== hash) return failure;
    } catch { return failure; }
  }
  return PRE_RESULT;
}

function packagedReadback(build, archive) {
  try {
    const asarRoot=dir(path.join(build,'node_modules','@electron','asar'));
    const asarImpl=file(path.join(asarRoot,'lib','asar.js'));
    const asarMetadata=JSON.parse(fs.readFileSync(file(path.join(asarRoot,'package.json')),'utf8'));
    const lock=JSON.parse(fs.readFileSync(file(path.join(build,'package-lock.json')),'utf8'));
    if (asarMetadata.name !== '@electron/asar' || asarMetadata.version !== '3.4.1' ||
        lock.packages['node_modules/@electron/asar'].version !== '3.4.1') return 'reader_unavailable';
    const requireAtBuild=createRequire(file(path.join(build,'package.json')));
    if (!samePath(requireAtBuild.resolve('@electron/asar'),asarImpl)) return 'reader_unavailable';
    const asar=requireAtBuild(asarImpl);
    const size=fs.statSync(file(archive)).size;
    if (size === 0 || size > 32*1024**2 || typeof asar.extractFile !== 'function') return 'reader_unavailable';
    return classify({
      extract:(key)=>asar.extractFile(archive,key.split('/').join(path.sep)),
      version:()=>fs.readFileSync(file(path.join(build,'node_modules','electron','dist','version')),'utf8'),
      lockVersion:()=>lock.packages['node_modules/electron'].version,
    });
  } catch { return 'reader_unavailable'; }
}

function main(args,cwd=process.cwd(),env=process.env) {
  let status=SCOPE_REFUSAL;
  try {
    const {build,archive}=scope(args,cwd,env);
    status=args[0] === MODE.PRE ? checkoutReadback(build) : packagedReadback(build,archive);
  } catch { /* expose no exception text */ }
  return {status,exitCode:[PRE_RESULT,RESULT].includes(status) ? 0 : 41,line:PREFIX+status};
}

// Offline model for the future shell's bounded stdin-free projector.
function projectInvocation(exitCode,rows,mode) {
  let outcome;
  if (mode === MODE.PRE) outcome=[PRE_RESULT,FAIL_PRE];
  if (mode === MODE.POST) outcome=[RESULT,FAIL_POST];
  if (!outcome || !Array.isArray(rows) || rows.length !== 1 ||
      typeof rows[0] !== 'string' || rows[0].length > 80 ||
      !rows[0].startsWith(PREFIX)) return 'reader_subprocess_unqualified';
  const status=rows[0].slice(PREFIX.length);
  if ((exitCode === 0 && status === outcome[0]) || (exitCode === 41 && outcome[1].has(status))) return status;
  return 'reader_subprocess_unqualified';
}
if (require.main === module) {
  const r = main(process.argv.slice(2));
  process.stdout.write(r.line+'\n');
  process.exitCode=r.exitCode;
}
module.exports={ CHECKS, MODE, TOKEN, classify, main, projectInvocation };
