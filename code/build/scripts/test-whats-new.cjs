'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const { releaseHighlights, scheduleReleaseStartup } = require('../../code/src/main/whats-new');

test('About shows highlights only for the exact release', () => {
  assert.match(releaseHighlights('1.0.0')[0], /Dexi/);
  assert.equal(releaseHighlights('1.0.0').length, 4);
  for (const other of ['1.0.1', '1.0.10', 'S1.0.0', 'constructor', null]) {
    assert.deepEqual(releaseHighlights(other), []);
  }
});

function testWindow() {
  return Object.assign(new EventEmitter(), {
    closed: false, minimized: false,
    isDestroyed() { return this.closed; },
    isMinimized() { return this.minimized; },
    isVisible() { return !this.minimized; },
  });
}

const turn = () => new Promise(resolve => setImmediate(resolve));

test('startup update checking still waits for a visible restored window', async () => {
  const win = testWindow();
  let checks = 0;
  win.minimized = true;
  scheduleReleaseStartup(win, { check(parent) { assert.equal(parent, win); checks++; } });
  await turn();
  assert.equal(checks, 0);
  win.minimized = false;
  win.emit('focus');
  win.emit('focus');
  assert.equal(checks, 1);
});

test('startup defers the update check and ignores a window closed before it runs', async () => {
  const win = testWindow();
  scheduleReleaseStartup(win, { check: () => assert.fail('closed window must not check') });
  win.closed = true;
  await turn();
  assert.equal(win.listenerCount('focus'), 0);
});
