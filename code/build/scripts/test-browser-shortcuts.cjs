'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {accelerator,reference,commandChord}=require('../../code/assets/browser-shortcuts');
const {findCommands}=require('../../code/src/renderer/tab-finder');

// Preserve existing keystrokes, independently of the implementation's data.
const native={
  'new-tab':'CmdOrCtrl+T','new-window':'CmdOrCtrl+N','bookmark':'CmdOrCtrl+D',
  'close-tab':'CmdOrCtrl+W','reopen-tab':'CmdOrCtrl+Shift+T','quit':'Alt+F4',
  'reload':'CmdOrCtrl+R','hard-reload':'CmdOrCtrl+Shift+R','snip':'CmdOrCtrl+Shift+S',
  'find-command':'CmdOrCtrl+Shift+P','find-tab':'CmdOrCtrl+Shift+K','focus-url':'CmdOrCtrl+L',
  'ai-panel':'CmdOrCtrl+Shift+A','ai-new-chat':'CmdOrCtrl+Shift+O','inspector':'F12',
  'inspect-element':'CmdOrCtrl+Shift+C','next-tab':'CmdOrCtrl+Tab','prev-tab':'CmdOrCtrl+Shift+Tab',
  'tab-last':'CmdOrCtrl+9',
};
test('menu accelerators have no binding or numbered-position regressions',()=>{
  for(const [id,chord] of Object.entries(native))assert.equal(accelerator(id),chord,id);
  for(let i=0;i<8;i++)assert.equal(accelerator('tab-'+i),'CmdOrCtrl+'+(1+i));
  assert.equal(accelerator('tab-8'),'');
  assert.equal(accelerator('tab-99'),'');
});
test('scoped and platform-specific hints are factual without registering a shortcut',()=>{
  assert.deepEqual(reference('tab-number'),{chord:'Mod+1–8',scope:'browser'});
  assert.deepEqual(reference('ai-new-chat-chrome'),{chord:'Mod+Shift+N',scope:'shell'});
  assert.deepEqual(reference('ai-history'),{chord:'Mod+Shift+H',scope:'shell'});
  assert.deepEqual(reference('quit'),{chord:'Alt+F4',scope:'desktop'});
  assert.deepEqual(reference('shortcuts'),{chord:'',scope:'unassigned'});
  assert.equal(accelerator('ai-history'),'');
  assert.equal(accelerator('shortcuts'),'');
});
test('command hints reflect only their own existing registry bindings',()=>{
  const commands=findCommands('');
  for(const row of commands)assert.equal(row.chord,commandChord(row.id),row.id);
  assert.deepEqual(findCommands('Control Shift T').map(x=>x.id),['reopen-tab']);
  assert.deepEqual(findCommands('⌘⇧N'),[]);
  assert.equal(commands.find(x=>x.id==='shortcuts').chord,'');
});
