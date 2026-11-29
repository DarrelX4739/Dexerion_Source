'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
assert.equal(process.env.GITHUB_ACTIONS,'true');
assert(['refs/heads/mock','refs/heads/S1', 'refs/heads/s1-github-update-rehearsal'].includes(process.env.GITHUB_REF));
const [, , command, dir]=process.argv;
assert(dir && path.isAbsolute(dir));
const sentinel='Dexerion rehearsal profile sentinel';
const url='about:blank#dexerion-rehearsal';
const bookmark={id:'mock-rehearsal-bookmark',title:'Rehearsal bookmark',url,type:'url'};
const file=(...parts)=>path.join(dir,...parts);
const save=(name,data)=>fs.writeFileSync(file(name),JSON.stringify(data));
const read=name=>JSON.parse(fs.readFileSync(file(name),'utf8'));
if(command==='seed'){
  const relative=path.relative(process.env.RUNNER_TEMP,dir);
  if(relative.startsWith('..') || path.isAbsolute(relative)) {
    assert.equal(process.platform,'win32');
    assert.equal(path.resolve(dir),path.resolve(process.env.APPDATA,'Dexerion'));
  }
  fs.mkdirSync(file('Accounts','default'),{recursive:true});
  const bookmarks={roots:{bar:[bookmark],other:[]}};
  save('bookmarks.json',bookmarks);
  save('Accounts/default/bookmarks.json',bookmarks);
  save('settings.json',{autoUpdate:false,fontSize:'large'});
  save('tabs.json',{windows:[{accountId:'default',activeIndex:0,tabs:[{url,title:'Rehearsal tab'}],groups:[]}]});
  fs.writeFileSync(file('rehearsal-user-file.txt'),sentinel,{flag:'wx'});
} else if(command==='verify'){
  assert.equal(fs.readFileSync(file('rehearsal-user-file.txt'),'utf8'),sentinel);
  assert(read('Accounts/default/bookmarks.json').roots.bar.some(x=>x.id===bookmark.id&&x.url===url));
  const settings=read('settings.json');
  assert.equal(settings.autoUpdate,false);
  assert.equal(settings.fontSize,'large');
  const savedTabs=read('tabs.json').windows.flatMap(w=>w.tabs.map(t=>t.url));
  assert(savedTabs.includes(url), 'Restored tabs in the disposable profile: '+JSON.stringify(savedTabs));
  console.log('Synthetic tab, bookmark, settings and user file survived.');
} else throw Error('Unknown profile fixture command');
