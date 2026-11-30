'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { catalog, preferences, readPreferences, calculate, convert, textCounts } = require('../../code/src/renderer/sidebar-tools');

test('Tasks and Focus timer default to inline without overriding saved settings', () => {
  assert.deepEqual(readPreferences(null), {timer:'inline', tasks:'inline'});
  assert.deepEqual(readPreferences('{}'), {});
  assert.deepEqual(readPreferences('{"timer":"popup","notes":"inline"}'), {timer:'popup',notes:'inline'});
  assert.deepEqual(preferences(), {});
  assert.deepEqual(preferences({ timer: 'inline', tasks: 'off', dice: 'popup', notes: 'popup', text: 'wrong' }), {
    timer: 'inline', notes: 'popup',
  });
  assert.equal(new Set(catalog.map(x => x.id)).size, 9);
});
test('arithmetic refuses unsupported operations, non-finite inputs and division by zero', () => {
  assert.equal(calculate(7, 6, '*'), 42);
  assert.equal(calculate(10, 0, '/'), null);
  assert.equal(calculate(Infinity, 1, '+'), null);
  assert.equal(calculate(2, 3, '**'), null);
});
test('unit conversion handles categories, temperature and invalid units', () => {
  assert.equal(convert(1, 'Length', 'mi', 'm'), 1609.344);
  assert.equal(convert(1, 'Mass', 'kg', 'g'), 1000);
  assert.equal(convert(32, 'Temperature', '°F', '°C'), 0);
  assert.equal(convert(0, 'Temperature', '°C', 'K'), 273.15);
  assert.equal(convert(12, 'Mass', 'm', 'kg'), null);
});
test('text counts handle Unicode and Windows newlines', () => {
  assert.deepEqual(textCounts('one\r\n😊'), { words: 2, characters: 6, lines: 2 });
  assert.deepEqual(textCounts(''), { words: 0, characters: 0, lines: 0 });
});

test('audible tab handoff does not mute, affects only its window, and acknowledges a real frame', async () => {
  const { EventEmitter } = require('node:events');
  const { createTabPlayback, COMMAND } = require('../../code/src/main/tab-playback');
  const updates = new EventEmitter();
  const controller = createTabPlayback((st, id, state) => updates.emit(st.id + ':' + id, state));
  const actionLog = [];
  const make = (st, id, url = 'https://media.test/') => {
    const wc = new EventEmitter();
    wc.isDestroyed = () => false;
    wc.getURL = () => url;
    const frame = { url, detached: false };
    wc.mainFrame = { framesInSubtree: [frame] };
    frame.send = (channel, token, action) => {
      assert.equal(channel, COMMAND);
      actionLog.push({ id, action });
      controller.answer({ sender:wc, senderFrame:{} }, token, true); // not a recognized frame
      queueMicrotask(() => {
        if (action === 'pause') wc.emit('audio-state-changed', { audible:false });
        if (action === 'play') wc.emit('audio-state-changed', { audible:true });
        controller.answer({ sender:wc, senderFrame:frame }, token, true);
      });
    };
    st.tabs.set(id, { view: { webContents:wc } });
    controller.watch(st, id, wc);
    return wc;
  };
  const first = {id:'one',tabs:new Map()}, other = {id:'two',tabs:new Map()};
  const a = make(first,'a'), b = make(first,'b'), c = make(other,'c');
  a.emit('audio-state-changed', {audible:true});
  b.emit('media-started-playing'); // a silent preview does not take ownership
  c.emit('audio-state-changed', {audible:true});
  assert.deepEqual(actionLog, []);
  b.emit('audio-state-changed', {audible:true});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(controller.state(first, a), 'paused');
  assert.equal(controller.state(first, b), 'playing');
  assert.equal(controller.state(other, c), 'playing');
  assert.deepEqual(actionLog, [{id:'a',action:'pause'}]);
  assert.equal(await controller.toggle(first, 'c'), false);
  assert.equal(await controller.toggle(first, 'b'), true);
  assert.equal(controller.state(first, b), 'paused');
  assert.equal(controller.state(first, a), 'paused');
  assert.equal(await controller.toggle(first, 'a'), true);
  assert.equal(controller.state(first, a), 'playing');
  controller.clear(a);
  assert.equal(controller.state(first, a), null);
  assert.equal(await controller.toggle(first, 'a'), false);
});
