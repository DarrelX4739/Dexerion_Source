'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');
const extract = require('./bench-history-search.cjs');
const file = require.resolve('../../code/src/main/browser');
const search = extract(file);
const visit = {title:'İSTANBUL Café', url:'https://daily.test/', at:1};
const rows = Array.from({length:450}, (_,i) => i%7 ? {...visit, at:i} : visit);

test('History matches filter then slice, including sparse rows and coercion errors', () => {
  const sparse = [{}, {url:42}, false, ...rows];
  delete sparse[10];
  const bad = {toString:null};
  for (const history of [sparse, ...[null, {title:bad}, {url:[bad]}].map(h => [...rows,h]), {}, 'legacy']) {
    for (const q of ['', null, 'DAILY', 'café https', 'i̇s', 'undefined', 42, 'miss', bad]) {
      for (const limit of [300, undefined, 0, -2, 3.5, '300', Infinity, NaN, true, [1], bad, 1n]) {
        let expected;
        try {
          const A = {history};
          const query = String(q || '').toLowerCase();
          const list = query ? A.history.filter(h => (h.title + ' ' + h.url).toLowerCase().includes(query)) : history;
          expected = list.slice(0, limit || 200);
        } catch (err) {
          assert.throws(() => search({history}, q, limit), {name:err.name, message:err.message});
          continue;
        }
        const actual = search({history}, q, limit);
        assert.deepEqual(actual, expected);
        if (Array.isArray(expected)) expected.forEach((row,i) => assert.equal(actual[i], row));
      }
    }
  }
});

test('History input reaches registered account handler and reports malformed tails', async t => {
  const src = fs.readFileSync(file,'utf8');
  function section(a,b) {
    const i = src.indexOf(a), j = src.indexOf(b,i);
    assert(i >= 0 && j > i);
    return src.slice(i,j);
  }
  const sender = {mainFrame:{url:'dexerion://history'}};
  const tabs = new Map([[1,{view:{webContents:sender}}]]);
  const windows = new Map([[1,{accountId:'reader',win:{},tabs}]]);
  const account = {history:rows.slice()};
  const cache = new Map([['reader',account],['default',{history:[]}]]);
  const handlers = new Map();
  new Function('ipcMain','windows','accountCache',
    section('  function chromeSender(', '  // Unlike generic internal-page') +
    section('  function accData(', '  function keywordsFor(') +
    section('  function Aof(', '  // The difficulty preference') +
    section("  ipcMain.handle('dex:history',", "  ipcMain.handle('dex:history-delete',")
  )({handle:(name,fn)=>handlers.set(name,fn)},windows,cache);
  assert.throws(() => handlers.get('dex:history')({sender,senderFrame:{}},'daily',300));
  const failures = [], calls = [];
  const html = fs.readFileSync(require.resolve('../../code/src/renderer/pages/history.html'),'utf8');
  const dom = new JSDOM(html,{runScripts:'dangerously',beforeParse(win){
    win.DexPage = {fail:err=>failures.push(err.name)};
    win.dexerion = {async invoke(name,q,limit){
      calls.push([name,q,limit]);
      return handlers.get(name)({sender,senderFrame:sender.mainFrame},q,limit);
    }};
  }});
  t.after(()=>dom.window.close());
  const doc = dom.window.document, input = doc.querySelector('#q');
  async function type(value) {
    input.value = value;
    input.dispatchEvent(new dom.window.Event('input'));
    await new Promise(resolve=>setImmediate(resolve));
  }
  await type('daily');
  assert.deepEqual(calls.at(-1),['dex:history','daily',300]);
  assert.equal(doc.querySelectorAll('#list .main').length,300);
  await type('miss');
  assert.match(doc.querySelector('#list').textContent,/No matches/);
  account.history.push(null);
  await type('daily');
  assert.deepEqual(failures,['TypeError']);
});
