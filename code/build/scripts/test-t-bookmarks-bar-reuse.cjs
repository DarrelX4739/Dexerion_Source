'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {JSDOM} = require('jsdom');
const source = fs.readFileSync(path.join(__dirname, '../../code/src/renderer/shell.js'),'utf8');
const start = source.indexOf('let bookmarkBarRows');
const end = source.indexOf('// Memoised chrome measurements.',start);
assert(start > 0 && end > start);

test('the T bookmark bar retains existing links while preserving folders, current-tab navigation and empty state', () => {
  const {window} = new JSDOM('<div id="bookmarkbar"></div>', {url:'https://dexerion.test/'});
  const bar = window.document.querySelector('#bookmarkbar');
  const calls=[];
  window.dexerion={invoke:(...args)=>calls.push(args)};
  const draw=vm.runInNewContext(source.slice(start,end)+'\nupdateBookmarksBar;', {
    window, document:window.document, $:()=>bar
  });
  const data={bookmarksBar:true,active:1,bookmarks:{roots:{bar:[
    {url:'https://one.example',title:'One'},
    {url:'https://nested.example',title:'Nested',tabFolderId:'parent'},
  ]},tabFolders:[
    {id:'parent',root:'bar',parentId:null,name:'Parent'},
    {id:'child',root:'bar',parentId:'parent',name:'Child'},
  ]}};
  // A fresh hidden strip does not traverse even a large nonempty collection.
  let scanned=false;
  const disabled={...data,bookmarksBar:false,get bookmarks(){scanned=true;return data.bookmarks;}};
  draw(disabled);
  assert.equal(scanned,false);
  assert.equal(bar.childElementCount,0);
  assert.equal(bar.hidden,true);
  draw(data);
  assert.equal(bar.hidden,false);
  assert.deepEqual(Array.from(bar.children,x=>x.textContent),['One','Parent']);
  const [link,folder] = bar.children;
  draw({...structuredClone(data), active:9});
  assert.equal(bar.children[0],link);
  assert.equal(bar.children[1],folder);
  link.click();
  folder.click();
  assert.deepEqual(calls,[['dex:navigate',9,'https://one.example'],['dex:new-tab','dexerion://bookmarks#folder=parent',false]]);
  draw({...data,bookmarksBar:false});
  assert.equal(bar.style.display,'none');
  assert.equal(bar.children[0],link);
  draw({bookmarksBar:true,bookmarks:{roots:{bar:[]}}});
  assert.equal(bar.style.display,'flex');
  assert.equal(bar.textContent,'Manage bookmarks');
  const manager=bar.firstChild;
  draw({bookmarksBar:true});
  assert.equal(bar.firstChild,manager);
});
