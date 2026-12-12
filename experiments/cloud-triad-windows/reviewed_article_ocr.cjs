'use strict';
// Fixed input: ephemeral fixture BMPs over stdin; no caller-selected URLs/images.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { isMainThread } = require('node:worker_threads');
const Module = require('node:module');

const OP_DENY = () => { throw new Error('reference-network-disabled'); };
const netNames = new Set(['http','https','http2','net','tls','dns','dns/promises','dgram',
  'undici','node-fetch','child_process','cluster','vm','inspector']);
const load = Module._load;
Module._load = function(name, ...rest) {
  if (typeof name !== 'string' || netNames.has(name.replace(/^node:/,''))) return OP_DENY();
  return load.call(this, name, ...rest);
};
Object.defineProperty(globalThis, 'fetch', { value: OP_DENY, writable: false, configurable: false });
for (const symbol of ['WebSocket','EventSource']) {
  Object.defineProperty(globalThis, symbol, { value: OP_DENY, writable: false, configurable: false });
}
// No worker retries or native fallback. These guards constrain vetted JS; not OS isolation.
const M = process.env.DX_ARTICLE_OCR_MODULES;
if (!M || !path.isAbsolute(M) || fs.realpathSync(M) !== M) process.exit(2);
const dir = name => path.join(M,name);
const sha = data => crypto.createHash('sha256').update(data).digest('hex');
const modelSha = '45b4cb346724ac1774f1c36f42f182b887bcdb28ebe63e6fff90ac41f3fcff91';
const cap = 31_000_000;
const packages = [
  ['tesseract.js','32de74b51c20cc0120ab3e593a00e1d18066b59654dae0d5d43ca91f2ea27751'],
  ['tesseract.js-core','49c9e3b61e3ce2af6052ce201535188cad71787dda0d0dca0fbb17ed7c8e74ce'],
  ['bmp-js','82d9b512a8e2d1af7aaa6c2f57654f15ecf06aadb1a39339f1585f37d6676ea3'],
  ['idb-keyval','b6963e74fcfc6e128138bf97a3586761fed6fc32c9a9a78a1d952f86377844fe'],
  ['is-url','02a332236c94dd0ed912a6e0346d3d74364e9864969a1725ae2c51f8b12eeb37'],
  ['regenerator-runtime','efaac213a28f01d18500f19579b2bce006e4fec48645ea421243e900530b2541'],
  ['wasm-feature-detect','1e1f56fc3b2bf3d3cb0088dd6993611d696baf82e313896e54bead946d344a32'],
  ['zlibjs','2d442d41efd1cc10a24876c6123b76887215aa579b17a8a505a52b22b0040943']
];
function requireOk(ok) { if (!ok) throw new Error('article-ocr-unverified'); }
function checkedRead(name, limit) {
  const before = fs.lstatSync(name,{bigint:true});
  requireOk(before.isFile() && before.nlink === 1n && before.size >= 0n && before.size <= BigInt(limit)
    && fs.realpathSync(name) === name);
  const result = fs.readFileSync(name), after = fs.lstatSync(name,{bigint:true});
  requireOk(BigInt(result.length) === before.size &&
    ['size','mtimeNs','ino','dev','nlink'].every(k => before[k] === after[k]));
  return result;
}
function directoryFiles(root) {
  const rows = [];
  function descend(relative) {
    const here = path.join(root,...relative);
    const stamp = fs.lstatSync(here);
    requireOk(stamp.isDirectory() && !stamp.isSymbolicLink() && fs.realpathSync(here) === here);
    for (const e of fs.readdirSync(here,{withFileTypes:true})) {
      requireOk(e.name!=='..' && e.name!=='.' && /^[\x20-\x7e]+$/.test(e.name) &&
        !/[\\:\r\n]/.test(e.name) && rows.length<=256 && relative.length<18);
      if (e.isDirectory()) descend([...relative,e.name]);
      else {
        requireOk(e.isFile() && !e.isSymbolicLink());
        rows.push([...relative,e.name].join('/'));
      }
    }
  }
  descend([]);
  return rows.sort();
}
function lockPackages() {
  for (const [name,expected] of packages) {
    const root = dir(name), digest = crypto.createHash('sha256');
    for (const rel of directoryFiles(root)) {
      const actual = checkedRead(path.join(root,...rel.split('/')),32_000_000);
      digest.update(rel).update('\0').update(crypto.createHash('sha256').update(actual).digest()).update('\n');
    }
    requireOk(digest.digest('hex') === expected);
  }
}
function batch() {
  const chunks=[];
  let size=0;
  while (true) {
    const view=Buffer.allocUnsafe(Math.min(65_536,cap+1-size));
    const count=fs.readSync(0,view,0,view.length,null);
    if (!count) break;
    size+=count;
    requireOk(size<=cap);
    chunks.push(view.subarray(0,count));
  }
  const source=Buffer.concat(chunks,size);
  requireOk(source.length >= 5 && source.length <= cap);
  const n=source.readUInt32LE(0), rows=[];
  requireOk(n>=1 && n<=47);
  let at=4;
  for (let i=0;i<n;i++) {
    requireOk(at+4<=source.length);
    const bytes=source.readUInt32LE(at); at+=4;
    const end=at+bytes,p=source.subarray(at,end);
    requireOk(end<=source.length && p.length>=54);
    const h=p.readInt32LE(22);
    requireOk((h===92 || h===82) && bytes===54+(1164*3)*h &&
      p.toString('ascii',0,2)==='BM' && p.readUInt32LE(2)===p.length &&
      p.readUInt32LE(10)===54 && p.readUInt32LE(14)===40 &&
      p.readInt32LE(18)===1164 &&
      p.readUInt16LE(26)===1 && p.readUInt16LE(28)===24 &&
      p.readUInt32LE(30)===0);
    rows.push(p);
    at=end;
  }
  requireOk(at===source.length);
  return rows;
}
function reply(result) {
  const lines=(result?.data?.blocks||[]).flatMap(b=>b.paragraphs).flatMap(p=>p.lines);
  requireOk(lines.length<=2);
  return lines.map(line=>{
    const w=line.words;
    requireOk(typeof line.text==='string' && line.text.length<=240 && Number.isFinite(line.confidence) &&
      Array.isArray(w) && w.length<=35 && w.every(k=>typeof k.text==='string' &&
        k.text.length<=70 && Number.isFinite(k.confidence)));
    return {
      text:line.text, conf:Math.floor(line.confidence),
      box:[line.bbox.x0,line.bbox.y0,line.bbox.x1,line.bbox.y1],
      words:w.map(x=>({text:x.text,conf:Math.floor(x.confidence),box:[x.bbox.x0,x.bbox.y0,x.bbox.x1,x.bbox.y1]}))
    };
  });
}

if (!isMainThread) {
  // Only this loader is the worker; JS network guard is installed inside the worker too.
  require(path.join(M,'tesseract.js','src','worker-script','node','index.js'));
} else {
  (async()=>{
    const args=process.argv.slice(2);
    requireOk(args.length===0 || (args.length===1 && args[0]==='--preflight'));
    lockPackages();
    // Fixed local model directory only; all global/network module routes fail
    // closed inside the worker too. Never accept a caller-supplied model/path.
    const localModel=path.join(M,'@tesseract.js-data','eng','4.0.0_best_int');
    requireOk(sha(checkedRead(path.join(localModel,'eng.traineddata.gz'),20_000_000))===modelSha);
    if (args.length) return;  // no OCR, stdout, network or stage side effects
    const seeds=batch();
    const lib=require(dir('tesseract.js'));
    const worker=await lib.createWorker('eng',1,{
      workerPath:__filename,cacheMethod:'none',gzip:true,langPath:localModel,
      corePath:dir('tesseract.js-core'), errorHandler:OP_DENY
    });
    const values=[];
    try {
      await worker.setParameters({tessedit_pageseg_mode:lib.PSM.SINGLE_LINE,preserve_interword_spaces:'0'});
      for(const image of seeds) {
        const r=await worker.recognize(image,{}, {text:true,blocks:true});
        values.push(reply(r));
      }
    } finally { await worker.terminate(); }
    lockPackages();
    requireOk(sha(checkedRead(path.join(localModel,'eng.traineddata.gz'),20_000_000))===modelSha);
    const out=JSON.stringify(values);
    requireOk(out.length<=150_000);
    process.stdout.write(out);
  })().catch(()=>{process.exitCode=2;});
}
