'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const { inspectPersistedFixture, bookmarkContentReady, nestedEvidence, NESTED_OBSERVER }=require('../e2e/native-bookmark-restart.cjs');

test('post-quit match requires both Library selections plus the nested app-written and isolated data', t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'dex-bookmark-admission-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const selected=id=>({accountId:id,activeIndex:0,tabs:[{url:'dexerion://bookmarks'}]});
  const urls={ alpha:'https://fixture.example/alpha', pinned:'https://fixture.example/pinned' };
  const write=(file,value)=>fs.writeFileSync(path.join(root,file),JSON.stringify(value));
  fs.mkdirSync(path.join(root,'Accounts','default'),{recursive:true});
  fs.mkdirSync(path.join(root,'Accounts','other'),{recursive:true});
  const folders=[{id:'a',name:'Travel'},{id:'b',name:'Research',parentId:'a'},{id:'c',name:'Reports',parentId:'b'}];
  write('Accounts/default/bookmarks.json',{tabFolders:folders,roots:{bar:[{title:'Pinned link',url:urls.pinned}],
    other:[{title:'Alpha',url:urls.alpha,tabFolderId:'c'}]}});
  const ok=()=>inspectPersistedFixture(root,'other',urls).ok;
  write('tabs.json',{windows:[selected('default')]});
  assert.equal(ok(),false);
  assert.equal(inspectPersistedFixture(root,'other',urls,{singleWindow:true}).ok,true);
  write('tabs.json',{windows:[selected('default'),{...selected('other'),activeIndex:1}]});
  assert.equal(ok(),false);
  write('tabs.json',{windows:[selected('default'),selected('other')]});
  assert.equal(ok(),true);
  write('Accounts/other/bookmarks.json',{roots:{bar:[{title:'Unexpected'}],other:[]}});
  assert.equal(ok(),false);
});

const complete={namedRegion:true,hasEdit:true,uniqueRegion:true,regionOnscreen:true,regionIntersects:true,
  editVisible:true,moveVisible:true,descendantNamed:true,descendantButton:true,buttonOnscreen:true,buttonHasArea:true,buttonIntersects:true};

test('matched native observation requires both owned shells and nested content, not only shell readiness', () => {
  const matched = counts => bookmarkContentReady(counts,{requireNested:true});
  const two={visible:2,libraries:2,main:1,isolated:1,nestedEvidence:complete};
  assert.equal(bookmarkContentReady(two),true); // Historical two-window observer.
  assert.equal(matched(two),false);
  assert.equal(matched({...two,nested:1,libraries:1}),false);
  assert.equal(matched({...two,nested:1,visible:1}),false);
  assert.equal(matched({...two,nested:1,isolated:0}),false);
  assert.equal(matched({...two,nested:1}),true);
  const one={visible:1,libraries:1,main:1,isolated:0,nestedEvidence:complete};
  assert.equal(bookmarkContentReady(one,{singleWindow:true}),false);
  assert.equal(bookmarkContentReady({...one,nested:1},{singleWindow:true}),true);
});

test('nested evidence is bounded and missing, ambiguous or offscreen content cannot pass', () => {
  const counts={visible:2,libraries:2,main:1,isolated:1,nested:1};
  const ready=evidence=>bookmarkContentReady({...counts,nestedEvidence:evidence},{requireNested:true});
  assert.equal(ready(undefined),false);
  assert.deepEqual(nestedEvidence({...complete,rawUIName:'fixture text',internalId:123}),complete);
  for (const key of Object.keys(complete)) {
    assert.equal(ready({...complete,[key]:false}),false,key);
    assert.equal(nestedEvidence({...complete,[key]:1}),null,key);
  }
  assert.equal(ready(nestedEvidence(complete)),true);
});

test('PowerShell passive observer distinguishes a visible bookmark button from look-alikes',
  {skip:process.platform!=='win32'}, () => {
    // The production observation code, with a synthetic UIA-shaped tree.
    // It never opens a window, reads the desktop, scrolls or invokes anything.
    const {execFileSync}=require('node:child_process');
    const ps=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    const setup=String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
$inside=[Drawing.Rectangle]::new(5,5,10,10)
$outside=[Drawing.Rectangle]::new(120,120,10,10)
function Node($label,$type,$children=@(),$box=$inside,$off=$false) {
  [pscustomobject]@{Label=$label;Children=$children;Current=@{ControlType=@{ProgrammaticName=$type};
    IsOffscreen=$off;BoundingRectangle=$box}}
}
function Get-NamedChildren($root,[string]$name) {
  foreach($node in $root.Children) {
    if ($name -ceq $node.Label) { $node }
    Get-NamedChildren $node $name
  }
}
function Folder($extra) {
  Node 'Reports' 'ControlType.Group' (@((Node 'Edit folder Reports' 'ControlType.Button'),(Node 'Move bookmark Alpha' 'ControlType.Button'))+@($extra))
}
function Window($children) { Node 'Fixture' 'ControlType.Window' $children ([Drawing.Rectangle]::new(0,0,100,100)) }
`;
    const cases=String.raw`
$link=Node 'Alpha bookmarks.example' 'ControlType.Button'
$text=Node 'Alpha' 'ControlType.Text'
$good=Folder @($link,$text)
$all=@{}
$all.ok=ReadNestedBookmark (Window @($good))
$all.sibling=ReadNestedBookmark (Window @((Folder @($text)),$link))
$all.ambiguous=ReadNestedBookmark (Window @($good,$good))
$all.absent=ReadNestedBookmark (Window @($link))
$all.wrong=ReadNestedBookmark (Window @((Folder @((Node 'Unrelated' 'ControlType.Button')))))
$all.off=ReadNestedBookmark (Window @((Folder @((Node 'Alpha' 'ControlType.Button' @() $inside $true)))))
$all.outside=ReadNestedBookmark (Window @((Folder @((Node 'Alpha' 'ControlType.Button' @() $outside)))))
$all.split=ReadNestedBookmark (Window @((Folder @((Node 'Alpha' 'ControlType.Button' @() $inside $true),(Node 'Alpha' 'ControlType.Button' @() $outside)))))
$all | ConvertTo-Json -Compress -Depth 4
`;
    const out=JSON.parse(execFileSync(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',
      setup+NESTED_OBSERVER+cases],{encoding:'utf8',timeout:12000,maxBuffer:8192}));
    assert.deepEqual(out.ok,complete);
    assert.equal(out.sibling.descendantNamed,true); assert.equal(out.sibling.descendantButton,false);
    assert.equal(out.ambiguous.hasEdit,true); assert.equal(out.ambiguous.uniqueRegion,false);
    assert.equal(out.absent.namedRegion,false); assert.equal(out.wrong.descendantNamed,false);
    assert.equal(out.off.buttonOnscreen,false); assert.equal(out.outside.buttonIntersects,false);
    for (const [name,row] of Object.entries(out)) {
      assert.deepEqual(nestedEvidence(row),row,name);
      assert.equal(bookmarkContentReady({visible:2,libraries:2,main:1,isolated:1,nested:1,nestedEvidence:row},
        {requireNested:true}),name==='ok',name);
    }
  });
