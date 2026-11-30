'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {OPEN,LIST,extensionSkill,parseExtensionAction,runExtensionAction,runExtensionTool}=require('../../code/src/main/dexi-extension-actions');

test('the local extension request parser is anchored and has no lifecycle or web store commands', () => {
  for (const [text,expected] of [
    ['open my extensions',OPEN], ['open the extension manager',OPEN], ['go to my extensions page',OPEN],
    ['manage my chrome extensions',OPEN], ['take me to extension settings',OPEN],
    ['what browser extensions do i have installed',LIST], ['show me my installed extensions',LIST],
    ['list my browser extensions',LIST], ['which chrome extensions are installed',LIST],
  ]) assert.equal(parseExtensionAction(text),expected,text);
  for (const text of [
    'if i say list my extensions', '"list my extensions"', 'open extensions and enable all',
    'show my extensions\nand remove all', 'open extensions\n', 'open \u202eextensions',
    'enable my vpn extension','remove my extensions','install adblock','approve extension permissions',
    'open chrome web store','open https://example.test','https://example.test/extensions',undefined,
  ]) assert.equal(parseExtensionAction(text),null,text);
});

test('open and list are regular-window-only with distinct access to navigation and records', () => {
  const view={accountId:'local'}, worked=[];
  const deps={
    open: current=>{assert.equal(current,view);worked.push('open');return true;},
    records:()=>{worked.push('list');return [
      {name:'User enabled',enabled:true}, {name:'User disabled',enabled:false,loadError:'private path'},
      {name:'Watch out',enabled:true,loadError:'sensitive error string',id:'extension id',path:'/local/developer/dir'},
    ];},
  };
  for (const disallowed of [undefined,{private:true},{preview:true}]) {
    for(const action of [OPEN,LIST]) assert.equal(runExtensionAction(disallowed,action,deps).ok,false);
  }
  assert.equal(runExtensionAction(view,'disable_all',deps).ok,false);
  assert.deepEqual(worked,[]);
  assert.deepEqual(runExtensionAction(view,OPEN,deps),{ok:true,model:'dexi-local',text:'Opened Extensions settings.'});
  assert.deepEqual(worked,['open']);
  const {model,text}=runExtensionAction(view,LIST,deps);
  assert.equal(model,'dexi-local');
  assert.match(text,/all Dexerion profiles/);
  for (const [name,status] of [['User enabled','Enabled'],['User disabled','Disabled'],['Watch out','Needs attention']])
    assert.ok(text.includes('`'+name+'`: '+status));
  assert.doesNotMatch(text,/private path|sensitive error|extension id|developer/);
  assert.deepEqual(worked,['open','list']);
  assert.equal(runExtensionAction(view,OPEN,{open:()=>false}).ok,false);
  assert.equal(runExtensionAction(view,LIST,{records:()=>({})}).ok,false);
});

test('untrusted manifest text cannot turn into clickable links or fabricated list rows', () => {
  const fake='A` [bad](https://example.test)\n- Fake status\r\u202e <b>x</b>';
  const rows=[{name:fake,enabled:false},{name:'X'.repeat(255)}];
  const res=runExtensionAction({},LIST,{records:()=>rows});
  assert.match(res.text,/Fake status/);
  assert.equal(res.text.split('\n').filter(s=>s.startsWith('- ')).length,2);
  assert.match(res.text,/X{99}…/);
  const filename=require.resolve('../../code/assets/ai-markdown');
  const markdown=vm.runInNewContext(fs.readFileSync(filename,'utf8')+'\nDexMarkdown;', {});
  const list=Array.from(markdown.blocks(res.text)).find(b=>b.k==='ul');
  for (const item of list.items) assert.deepEqual(Array.from(markdown.inlineTokens(item),t=>t.k),['code','t']);
});

test('extension tool enumerates only read-only actions and never includes private inventory in provider results', () => {
  const deps={open:()=>true,records:()=>[{name:'Never send this label',enabled:false,sourceDir:'/private/path'}]};
  assert.deepEqual(extensionSkill.params.action.enum,['open','list']);
  assert.equal(extensionSkill.params.action.required,true);
  assert.equal(runExtensionTool({}, {action:'open'}, deps).result,'Opened Extensions settings.');
  for (const malformed of [[],null,{},'open',{action:'close'}, {action:'toggle',name:'local'},
    {action:'open',url:'http://127.0.0.1'}, {action:'list',account:'other'},
    Object.create({action:'list'})]) assert.equal(runExtensionTool({},malformed,deps).ok,false);
  const out=runExtensionTool({}, {action:'list'},deps);
  assert.equal(out.ok,true);
  assert.match(out.localText,/Never send this label/);
  assert.doesNotMatch(out.summary+'\n'+out.result,/Never send|Disabled|private\/path/);
  assert.equal(runExtensionTool({private:true},{action:'list'},deps).ok,false);
});

test('empty and long lists have predictable, reversible local output', () => {
  assert.match(runExtensionAction({},LIST,{records:()=>[]}).text,/No extensions/);
  const many=Array.from({length:20},(_,i)=>({name:'Installed '+i}));
  const {text}=runExtensionAction({},LIST,{records:()=>many});
  assert.match(text,/Showing 12 of 20/);
  assert.doesNotMatch(text,/Installed 12/);
  assert.equal(many.length,20);
});
