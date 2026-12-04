'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const dir = path.resolve(__dirname, '../../code/src/renderer');
const source = fs.readFileSync(path.join(dir,'ai-sidebar.js'),'utf8');
const area = source.slice(source.indexOf('  const pageLimits ='), source.indexOf('  // Per-site switch for the active tab'));
assert.ok(area.includes('async function savePageLimit'));
const prefs = (contextChars, rest = {}) => ({contextChars,usePage:false,fullPage:false,useSelection:true,...rest});
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes,no) => { resolve=yes; reject=no; });
  return {promise,resolve,reject};
}
const tick = () => new Promise(resolve => setImmediate(resolve));
function setup() {
  const writes=[], reads=[];
  const select={value:'12000'}, status={textContent:''};
  const context={
    $:selector => ({'#ai-set-context-chars':select,'#ai-set-context-chars-status':status})[selector],
    window:{dexerion:{invoke:(channel,patch) => {
      const wait=deferred();
      if (channel==='dex:ai-page-set') {
        assert.deepEqual(Object.keys(patch),['contextChars']);
        writes.push({want:patch.contextChars,...wait});
      } else {
        assert.equal(channel,'dex:ai-page-get');
        reads.push(wait);
      }
      return wait.promise;
    }}},
  };
  const actions=vm.runInNewContext(area+'({watchPageLimitRead,queuePageLimit,resetPageLimit})',context);
  return {writes,reads,select,status,...actions,
    choose(value) {select.value=String(value); actions.queuePageLimit(select);},
    seed(value) {return actions.watchPageLimitRead(Promise.resolve(prefs(value)));}};
}

test('an old or older opening cap read cannot replace a confirmed native selection', async () => {
  const m=setup();
  await m.seed(12000);
  const pending=deferred();
  const read=m.watchPageLimitRead(pending.promise);
  m.choose(4000);
  m.writes[0].resolve(prefs(4000));
  await tick();
  pending.resolve(prefs(12000));
  await read;
  assert.equal(m.select.value,'4000');
  const older=deferred();
  const olderRead=m.watchPageLimitRead(older.promise);
  await m.seed(8000);
  older.resolve(prefs(12000));
  await olderRead;
  assert.equal(m.select.value,'8000');
  assert.equal(m.status.textContent,'');
});

test('a cold opening snapshot cannot repaint a newer keyboard choice or manufacture permission changes', async () => {
  const m=setup();
  const waitingStatus=deferred();
  const capReady=m.watchPageLimitRead(Promise.resolve(prefs(12000)));
  const opened=Promise.all([capReady,waitingStatus.promise]);
  await capReady;
  m.choose(4000);
  m.writes[0].resolve(prefs(4000));
  await tick();
  waitingStatus.resolve({online:false});
  const prior=await opened;
  assert.equal(prior[0].contextChars,12000); // the unrelated sheet still receives its ordinary snapshot
  assert.equal(m.select.value,'4000');
  assert.equal(m.status.textContent,'');
  assert.match(source,/watchPageLimitRead\(window\.dexerion\.invoke\('dex:ai-page-get'\)/);
  assert.doesNotMatch(source,/sel\('ai-set-context-chars',\s*page\.contextChars\)/);
});

test('rapid keyboard choices coalesce; latest rejected save restores the last acknowledged cap', async () => {
  const m=setup();
  await m.seed(12000);
  m.choose(4000);
  m.choose(8000);
  m.choose(60000);
  const readDuring=m.watchPageLimitRead(Promise.resolve(prefs(12000)));
  await readDuring;
  assert.deepEqual(m.writes.map(x=>x.want),[4000]);
  assert.equal(m.select.value,'60000');
  m.writes[0].resolve(prefs(4000));
  await tick();
  assert.deepEqual(m.writes.map(x=>x.want),[4000,60000]);
  assert.equal(m.select.value,'60000');
  m.writes[1].resolve(prefs(4000,{contextCharsSaveFailed:true}));
  await tick();
  assert.equal(m.select.value,'4000');
  assert.match(m.status.textContent,/Couldn’t save.*last confirmed limit/);
  m.choose(8000);
  m.writes[2].resolve(prefs(8000));
  await tick();
  assert.equal(m.select.value,'8000');
  assert.equal(m.status.textContent,'');
});

test('a superseded rejected write does not hide a newer choice or show a stale error', async () => {
  const m=setup();
  await m.seed(12000);
  m.choose(4000);
  m.choose(60000);
  m.writes[0].resolve(prefs(12000,{contextCharsSaveFailed:true}));
  await tick();
  assert.equal(m.select.value,'60000');
  assert.equal(m.status.textContent,'');
  m.writes[1].resolve(prefs(60000));
  await tick();
  assert.equal(m.select.value,'60000');
  assert.equal(m.status.textContent,'');
});

test('unknown failed IPC recovers a verified cap or truthfully leaves it unknown', async () => {
  for (const actual of [8000,null]) {
    const m=setup();
    m.choose(4000);
    m.writes[0].reject(Error('disposable failure'));
    await tick();
    if (actual===null) m.reads[0].reject(Error('not available'));
    else m.reads[0].resolve(prefs(actual));
    await tick();
    assert.equal(m.select.value,actual===null?'':String(actual));
    assert.match(m.status.textContent,actual===null?/save or confirm/:/last confirmed limit/);
  }
});

test('switching account discards pending old reads and writes without applying queued old choices', async () => {
  const m=setup();
  await m.seed(8000);
  const read=deferred();
  const old=m.watchPageLimitRead(read.promise);
  m.choose(4000);
  m.choose(60000);
  m.resetPageLimit();
  await m.seed(24000);
  read.resolve(prefs(8000));
  m.writes[0].resolve(prefs(4000));
  await old;
  await tick();
  assert.equal(m.select.value,'24000');
  assert.deepEqual(m.writes.map(x=>x.want),[4000]);
  assert.equal(m.status.textContent,'');
});

test('the associated native select keeps its five choices and a scoped live status', () => {
  const html=fs.readFileSync(path.join(dir,'shell.html'),'utf8');
  const css=fs.readFileSync(path.join(dir,'shell.css'),'utf8');
  const fragment=html.match(/<select[^>]+id="ai-set-context-chars"[\s\S]+?<\/select>/)?.[0];
  assert.ok(fragment);
  assert.match(fragment,/aria-describedby="ai-set-context-chars-status"/);
  assert.deepEqual([...fragment.matchAll(/<option value="(\d+)"/g)].map(x=>Number(x[1])),[4000,8000,12000,24000,60000]);
  assert.match(html,/<label[^>]+for="ai-set-context-chars">Page text limit \(characters\)<\/label>/);
  assert.match(html,/<p[^>]+id="ai-set-context-chars-status" role="status" aria-atomic="true"><\/p>/);
  assert.match(css,/#ai-set-context-chars-status:empty\s*\{[^}]*position:absolute/);
});
