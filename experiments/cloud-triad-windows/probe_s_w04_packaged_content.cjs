'use strict';
// Inert test-only diagnostic for the already pinned c5958 S ASAR reader.
// It neither creates/pins custody nor authorizes any measurement.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');

const PREFIX = 'DEX_S_W04_CONTENT ';
const MODE = Object.freeze({ PRE:'--before-package', REPAIR:'--repair-raw', POST:'--after-package' });
const TOKEN = 'reviewed-s-w04-content-diagnostic-v1';
const PRE_RESULT = 'exact_raw_checkout_verified';
const REPAIR_RESULT = 'exact_raw_checkout_repaired';
const REPAIR_TOKEN = 'reviewed-s-w04-four-pinned-raw-materialization-v1';
const SOURCE = 'c5958fef8a1417ae2038472bba5a4f04bf28b844';
const TREE = 'd4f8cefcaac5f62f79435f6e97707ef0f3fb6ac4';
const RAW_MAX = 2*1024**2;
const RESULT = 'exact_content_verified';
const CHECKS = Object.freeze([
  ['src/renderer/options-menu-content.js','d129579c7b21820c5ac4a3ae495d70ade0d9cfe7','options_leaf_unqualified','raw_options',12908],
  ['src/renderer/pages/privacy.html','826c904c1f0a21ed0f1d7b768dc04a1f06e49f54','privacy_leaf_unqualified','raw_privacy',12931],
  ['src/renderer/pages/settings.html','65e3bace5a7696aed373a51d10c310af58bc4865','settings_leaf_unqualified','raw_settings',70392],
  ['src/main/browser.js','1ece9ed595ea9521c4a90ad6c410183404df8a42','browser_leaf_unqualified','raw_browser',666850],
]);
const SCOPE_REFUSAL = 'reader_scope_unqualified';
const SUBPROCESS_REFUSAL = 'reader_subprocess_unqualified';
const RAW_FAILURES = CHECKS.flatMap(c=>['missing','not_regular','realpath_unverified','path_alias','size_unqualified','bytes_unqualified']
                                            .map(kind=>c[3]+'_'+kind));
const BYTE_FAILURES = new Set(CHECKS.map(c=>c[3]+'_bytes_unqualified'));
const FAIL_PRE = new Set([SCOPE_REFUSAL,SUBPROCESS_REFUSAL,...RAW_FAILURES]);
const FAIL_REPAIR = new Set([...FAIL_PRE,'raw_checkout_identity_unqualified','raw_repair_not_required',
                             'raw_repair_selection_unqualified','raw_repair_object_unqualified','raw_repair_write_unqualified']);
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
        (args[0] === MODE.REPAIR && args.length === 2 && BYTE_FAILURES.has(args[1]) &&
          env.DX_S_W04_RAW_REPAIR === REPAIR_TOKEN) ||
        (args[0] === MODE.POST && args.length === 2 && path.isAbsolute(args[1])))) throw new Error('scope');
  const ws=dir(env.GITHUB_WORKSPACE), stage=dir(env.DX_SCOPE);
  const build = dir(path.join(ws,'exact-s-src','code','build'));
  if (!samePath(build,dir(cwd))) throw new Error('scope');
  const archive=path.join(stage,'S','win-unpacked','resources','app.asar');
  if (args[0] === MODE.POST && !samePath(archive,args[1])) throw new Error('scope');
  return {build,archive};
}

function git(build,args,maxBuffer=256) {
  const result=spawnSync('git',['--no-replace-objects','-C',build,...args],{
    windowsHide:true,timeout:3000,maxBuffer,
    env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1'},
  });
  if (result.error || result.signal || result.status !== 0 || !Buffer.isBuffer(result.stdout))
    throw new Error('git');
  return result.stdout;
}
function rawScope(build) {
  const runtimeSource=path.join(build,'..','code');
  return dir(path.resolve(runtimeSource));
}
function stamp(stat) {
  return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs,stat.nlink,stat.mode];
}
function stably(stat,s) {
  return stat.isFile() && stamp(stat).every((x,i)=>x === s[i]);
}
function inspectPath(p,base) {
  let s;
  try { s=fs.lstatSync(p,{bigint:true}); }
  catch(e) {
    return {failure:base+(['ENOENT','ENOTDIR'].includes(e.code) ? '_missing' : '_realpath_unverified')};
  }
  if (s.isSymbolicLink()) return {failure:base+'_path_alias'};
  if (!s.isFile()) return {failure:base+'_not_regular'};
  try {
    if (typeof s.ino !== 'bigint' || s.ino <= 0n) return {failure:base+'_realpath_unverified'};
    if (s.nlink !== 1n || !samePath(fs.realpathSync(p),p))
      return {failure:base+'_path_alias'};
    return {status:s,stable:stamp(s)};
  } catch { return {failure:base+'_realpath_unverified'}; }
}
function rawHash(build,p) {
  const text=git(build,['hash-object','--no-filters','--',p]).toString('utf8');
  if (!/^[0-9a-f]{40}\r?\n$/.test(text)) throw new Error('git');
  return text.trim();
}
function scanCheckout(build, readHash=rawHash) {
  const root=rawScope(build), pending=[];
  for(const [leaf,hash,,base,size] of CHECKS) {
    const target=path.join(root,...leaf.split('/'));
    const check=inspectPath(target,base);
    if (check.failure) return check;
    if (check.status.size <= 0n || check.status.size > BigInt(RAW_MAX))
      return {failure:base+'_size_unqualified'};
    let actual;
    try { actual=readHash(build,target); } catch { return {failure:SUBPROCESS_REFUSAL}; }
    const ending=inspectPath(target,base);
    if (ending.failure) return ending;
    if (!stably(ending.status,check.stable)) return {failure:base+'_realpath_unverified'};
    if (actual !== hash) pending.push({leaf,hash,base,size,target,stable:check.stable});
  }
  return {pending};
}
function checkoutReadback(build) {
  const check=scanCheckout(build);
  if (check.failure) return check.failure;
  return check.pending.length === 0 ? PRE_RESULT : check.pending[0].base+'_bytes_unqualified';
}
// This Git object proof is independent of the working tree. The outer workflow
// still validates its exact current test-only commit/checkout separately.
function verifySource(build,readGit) {
  try {
    const id=readGit(build,['rev-parse','--show-object-format','HEAD','HEAD^{tree}']).toString('utf8');
    if (id.replace(/\r\n/g,'\n') !== ['sha1',SOURCE,TREE,''].join('\n'))
      return 'raw_checkout_identity_unqualified';
    for (const [leaf,hash] of CHECKS) {
      const got=readGit(build,['rev-parse','HEAD:code/code/'+leaf]).toString('utf8');
      if (got !== hash+'\n' && got !== hash+'\r\n') return 'raw_checkout_identity_unqualified';
    }
  } catch { return SUBPROCESS_REFUSAL; }
  return null;
}
function verifyPrepared(objects,readGit,build) {
  for (const raw of objects) {
    let expected;
    try { expected=readGit(build,['cat-file','blob',raw.hash],raw.size+8); }
    catch { return SUBPROCESS_REFUSAL; }
    if (!Buffer.isBuffer(expected) || expected.length !== raw.size || shaGitBlob(expected) !== raw.hash)
      return 'raw_repair_object_unqualified';
    raw.binary=expected;
  }
  return null;
}
function writePrepared(raw) {
  const stage=raw.target+'.w04-raw-'+crypto.randomBytes(12).toString('hex');
  let owns=false;
  try {
    if (!stably(fs.lstatSync(raw.target,{bigint:true}),raw.stable) ||
        !samePath(fs.realpathSync(raw.target),raw.target)) throw new Error('drift');
    const writer=fs.openSync(stage,'wx',Number(raw.stable[6]&0o777n));
    owns=true;
    try { fs.writeFileSync(writer,raw.binary); fs.fsyncSync(writer); }
    finally { fs.closeSync(writer); }
    if (!fs.readFileSync(file(stage)).equals(raw.binary) ||
        !stably(fs.lstatSync(raw.target,{bigint:true}),raw.stable) ||
        !samePath(fs.realpathSync(raw.target),raw.target)) throw new Error('drift');
    fs.renameSync(stage,raw.target);
    owns=false;
    if (!fs.readFileSync(file(raw.target)).equals(raw.binary)) throw new Error('readback');
  } finally {
    if (owns) try { fs.unlinkSync(stage); } catch { /* same disposable root only */ }
  }
}
// Dependency arguments are for isolated proof tests only. The CLI uses fixed
// real Git, source pins, hashes, and exclusive writer.
function repairCheckout(build,claimed,readGit=git,readHash=rawHash,write=writePrepared) {
  const failed=verifySource(build,readGit);
  if (failed) return failed;
  const initial=scanCheckout(build,readHash);
  if (initial.failure) return initial.failure;
  if (!initial.pending.length) return 'raw_repair_not_required';
  if (initial.pending[0].base+'_bytes_unqualified' !== claimed) return 'raw_repair_selection_unqualified';
  const untrusted=verifyPrepared(initial.pending,readGit,build);
  if (untrusted) return untrusted;
  try { for(const r of initial.pending) write(r); }
  catch { return 'raw_repair_write_unqualified'; }
  const final=scanCheckout(build,readHash);
  if (final.failure) return final.failure;
  if(final.pending.length) return final.pending[0].base+'_bytes_unqualified';
  return REPAIR_RESULT;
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
    if (args[0] === MODE.PRE) status=checkoutReadback(build);
    else if (args[0] === MODE.REPAIR) status=repairCheckout(build,args[1]);
    else status=packagedReadback(build,archive);
  } catch { /* expose no exception text */ }
  return {status,exitCode:[PRE_RESULT,REPAIR_RESULT,RESULT].includes(status) ? 0 : 41,line:PREFIX+status};
}

// Offline model for the future shell's bounded stdin-free projector.
function projectInvocation(exitCode,rows,mode) {
  let outcome;
  if (mode === MODE.PRE) outcome=[PRE_RESULT,FAIL_PRE];
  if (mode === MODE.REPAIR) outcome=[REPAIR_RESULT,FAIL_REPAIR];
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
module.exports={ CHECKS, MODE, TOKEN, REPAIR_TOKEN, classify, main, projectInvocation, repairCheckout };
