'use strict';
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const path = require('node:path');
const { restartOptions, createGraphicsRestart } = require('../../code/src/main/graphics-restart');

function fixture({ allow = true, finish = true, spawnThrows = false } = {}) {
  const app = new EventEmitter(), calls = [];
  let check, ownerAllows = allow;
  const event = () => ({ defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } });
  app.quit = () => {
    calls.push('quit');
    app.emit('before-quit', event());
    if (finish) app.emit('will-quit', event());
  };
  app.relaunch = options => {
    calls.push(['relaunch',options]);
    if (spawnThrows) throw new Error('not scheduled');
  };
  const ask = createGraphicsRestart(app, {
    options: () => ({ args: ['--user-data-dir=example'] }),
    allowed: () => ownerAllows, onFailure: () => calls.push('recover'),
    schedule: (f,ms) => { assert.equal(ms,90000); check=f; return 1; },
    clear: () => { check=null; },
  });
  return { app, ask, calls, event, expire:()=>check?.(), setAllow:(b)=>{ownerAllows=b;} };
}

test('normal restart schedules exactly one relaunch after the normal quit boundary', () => {
  const f=fixture();
  assert.equal(f.ask(),true);
  f.app.emit('will-quit',f.event());
  assert.deepEqual(f.calls,['quit',['relaunch',{args:['--user-data-dir=example']}]]);
  assert.equal(f.app.listenerCount('will-quit'),0);
});

test('OS close veto and a second unrelated quit never cause a stale relaunch', () => {
  const f=fixture({finish:false});
  assert.equal(f.ask(),true);
  assert.equal(f.ask(),false);
  f.app.emit('before-quit',f.event());
  f.app.emit('will-quit',f.event());
  assert.deepEqual(f.calls,['quit']);
});

test('an expired or prevented Quit attempt never relaunches', () => {
  const f=fixture({finish:false});
  assert.equal(f.ask(),true);
  f.expire();
  f.app.emit('will-quit',f.event());
  assert.deepEqual(f.calls,['quit']);
  const g=fixture({finish:false});
  g.ask();
  const ev=g.event(); ev.preventDefault();
  g.app.emit('will-quit',ev);
  assert.deepEqual(g.calls,['quit']);
});

test('another updater operation blocks restart and can later clear', () => {
  const f=fixture({allow:false});
  assert.equal(f.ask(),false);
  assert.deepEqual(f.calls,[]);
  f.setAllow(true);
  assert.equal(f.ask(),true);
  assert.equal(f.calls.at(-1)[0],'relaunch');
});

test('relaunch errors keep shutdown from silently completing', () => {
  const f=fixture({finish:false,spawnThrows:true});
  assert.equal(f.ask(),true);
  const ev=f.event();
  f.app.emit('will-quit',ev);
  assert.equal(ev.defaultPrevented,true);
  assert.equal(f.calls.at(-1),'recover');
});

test('restart keeps the profile but not earlier external navigation', () => {
  const profile=path.resolve('test profile');
  const options=restartOptions({packaged:true,profileDir:profile,devEntry:'https://example.test/',
    platform:'win32',appImage:'/wrong/Dexerion.AppImage'});
  assert.deepEqual(options,{args:['--user-data-dir='+profile]});
  const dev=restartOptions({packaged:false,profileDir:profile,devEntry:'.',platform:'win32'});
  assert.deepEqual(dev.args,['.','--user-data-dir='+profile]);
  const image=path.resolve('Dexerion.AppImage');
  assert.deepEqual(restartOptions({packaged:true,profileDir:profile,appImage:image,platform:'linux'}),
    {...options,execPath:image});
});
