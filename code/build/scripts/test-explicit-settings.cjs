'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const source=name=>fs.readFileSync(path.join(__dirname,'../../code/src',name),'utf8').replace(/\r/g,'');
const action=source('renderer/shell.js').match(/^let lastAct = .*\nfunction menuAction\(m, invocation\) \{[\s\S]*?^\}/m)[0];
const handler=source('main/browser.js').match(/^  ipcMain.on\('dex:options-menu-choice',[\s\S]*?^  \}\);/m)[0];
function fixture(){
  const calls=[];
  const state={active:1,tabs:[{id:1}]};
  const dispatch=vm.runInNewContext(action+'\nmenuAction;',{
    S:state,Date:{now:()=>1000},closeMenu(){},browserCommands:new Set(),
    window:{dexerion:{invoke:(...args)=>calls.push(args)}}
  });
  let choice;
  const st={win:{webContents:{send:(channel,...args)=>{
    assert.equal(channel,'dex:menu');dispatch(...args);
  }}}};
  vm.runInNewContext(handler,{
    windows:new Map([[1,st]]),ipcMain:{on:(_,listener)=>{choice=listener}},
    closeOptionsMenu(){st.optionsMenu=null},adaptivePower:{graphicsMenuChoice:()=>null}
  });
  function select(){
    const sender={mainFrame:{}};
    st.optionsMenu={view:{webContents:sender}};
    choice({sender,senderFrame:sender.mainFrame},'settings');
    assert.equal(st.optionsMenu,null);
  }
  return {calls,select,shortcut:()=>dispatch('settings')};
}
test('two separate Settings menu selections both navigate even in one clock tick',()=>{
  const f=fixture();
  f.select(); f.select();
  assert.deepEqual(f.calls,Array(2).fill(['dex:navigate',1,'dexerion://settings']));
});
test('a deliberate Settings selection does not consume or reset shortcut deduplication',()=>{
  const f=fixture();
  f.shortcut(); f.select(); f.shortcut();
  assert.equal(f.calls.length,2);
});
test('repeated shortcut alone is still deduplicated',()=>{
  const f=fixture();
  f.shortcut(); f.shortcut();
  assert.equal(f.calls.length,1);
});
