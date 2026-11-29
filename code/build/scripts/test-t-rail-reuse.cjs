'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../../code/src/renderer/shell.js'),'utf8');
const start=source.indexOf("let lastTabKey =");
const end=source.indexOf("document.addEventListener('dragstart'",start);
assert(start>0&&end>start);
test('unchanged tab state avoids a rail redraw without missing pin, split, group, or drag changes',()=>{
  const builds=[];
  const fixture=vm.runInNewContext(source.slice(start,end)+'\n({updateTabRail,drag(value) { draggingTab=value; if(!value) lastTabKey=""; }})',{
    buildTabs:s=>builds.push(structuredClone(s)),
  });
  const state={active:1,tabs:[{id:1,title:'a'},{id:2,title:'b'}],groups:[{id:'g',name:'Group',color:'teal'}]};
  fixture.updateTabRail(state);
  for(let i=0;i<5;i++) fixture.updateTabRail(structuredClone(state));
  assert.equal(builds.length,1);
  const pinned=structuredClone(state);pinned.tabs[1].pinned=true;
  fixture.updateTabRail(pinned);
  const split={...pinned,split:[1,2]};
  fixture.updateTabRail(split);
  fixture.updateTabRail({...split,split:[2,1]});
  fixture.updateTabRail({...split,split:[2,1],groups:[{...state.groups[0],color:'blue'}]});
  assert.equal(builds.length,5);
  fixture.drag(true);fixture.updateTabRail(state);assert.equal(builds.length,5);
  fixture.drag(false);fixture.updateTabRail(state);assert.equal(builds.length,6);
});
