'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname,'../../code/src/renderer/shell.js'),'utf8');
const action = source.replace(/\r/g,'').match(/^let lastAct = .*\nfunction menuAction\(m, invocation\) \{[\s\S]*?^\}/m)[0];
const ready = require('../e2e/settings-choice-ready');
for (const gap of [100,349,350,351]) {
  test('Settings command readiness at '+gap+' ms matches shell dispatch',()=>{
    let now=10000;
    const calls=[];
    const env = vm.createContext({S:{active:1,tabs:[{id:1}]}, Date:{now:()=>now},
      browserCommands:new Set(), closeMenu(){},window:{dexerion:{invoke:(...args)=>calls.push(args)}}});
    const dispatch=vm.runInContext(action+'\nmenuAction;',env);
    const canClick=vm.runInContext('('+ready.toString()+')',env);
    assert.ok(canClick());
    dispatch('settings');
    now+=gap;
    const permitted=canClick();
    dispatch('settings');
    assert.equal(calls.length, gap<350 ? 1 : 2);
    assert.equal(permitted,calls.length===2);
    assert.deepEqual(calls[0],['dex:navigate',1,'dexerion://settings']);
  });
}
