'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../../code/src/renderer/shell.js'), 'utf8');
const start = source.search(/let (?:lastTabKey|draggingTab) = /);
const end = source.indexOf('// Tab-group colors', start);
assert(start > 0 && end > start);

function fixture() {
  const builds = [];
  const handlers = {};
  let current;
  const update = vm.runInNewContext(source.slice(start, end) + '\nupdateTabRail', {
    buildTabs: state => builds.push({ active: state.active, tabs: Array.from(state.tabs, row => ({ ...row })) }),
    document: { addEventListener: (name, callback) => { handlers[name] = callback; } },
    get S() { return current; },
    render: state => update(state),
  });
  return { builds, handlers, update(state) { current = state; update(state); } };
}

test('unchanged tab state avoids a rail redraw without missing pin, split, group, or real drag handler changes', () => {
  const { update, builds, handlers } = fixture();
  const state = { active: 1, tabs: [{ id: 1, title: 'a' }, { id: 2, title: 'b' }], groups: [{ id: 'g', name: 'Group', color: 'teal' }] };
  update(state);
  for (let i = 0; i < 5; i++) update(structuredClone(state));
  assert.equal(builds.length, 1);
  const pinned = structuredClone(state); pinned.tabs[1].pinned = true;
  update(pinned);
  const split = { ...pinned, split: [1, 2] };
  update(split);
  update({ ...split, split: [2, 1] });
  const changedGroup = { ...split, split: [2, 1], groups: [{ ...state.groups[0], color: 'blue' }] };
  update(changedGroup);
  assert.equal(builds.length, 5);
  handlers.dragstart({ target: { closest: () => true } });
  update(changedGroup); assert.equal(builds.length, 5);
  handlers.dragend(); assert.equal(builds.length, 6);
  update(changedGroup); assert.equal(builds.length, 6);
  handlers.dragstart({ target: { closest: () => true } });
  handlers.drop(); assert.equal(builds.length, 6);
  update(changedGroup); assert.equal(builds.length, 7);
});

test('switching and loading redraw exactly once without mapping over every tab for a key', () => {
  const { update, builds } = fixture();
  let fingerprintedEntries = 0;
  const tabs = Array.from({ length: 32 }, (_, i) => ({
    id: i + 1, title: 'Tab ' + i, url: 'https://example.invalid/' + i,
    favicon: 'data:image/png;base64,' + 'A'.repeat(1024),
  }));
  function packet(active, loading = false) {
    const rows = tabs.map(row => ({ ...row, loading: loading && row.id === active }));
    Object.defineProperty(rows, 'map', { value(callback) {
      fingerprintedEntries += this.length;
      return Array.prototype.map.call(this, callback);
    } });
    return { active, tabs: rows, groups: [] };
  }
  update(packet(1)); fingerprintedEntries = 0;
  for (let i = 0; i < 40; i++) {
    const active = i % 2 ? 1 : 2;
    update(packet(active)); update(packet(active));
    update(packet(active, true)); update(packet(active, true));
    assert.equal(builds.at(-1).active, active);
    assert.equal(builds.at(-1).tabs[active - 1].loading, true);
  }
  assert.equal(builds.length, 81);
  assert.equal(fingerprintedEntries, 0);
});

test('pipe delimiters in a page title and URL do not swallow a real rail change', () => {
  const { update, builds } = fixture();
  update({ active: 1, tabs: [{ id: 1, title: 'figure|https://example.invalid/a', url: 'https://example.invalid/b' }] });
  update({ active: 1, tabs: [{ id: 1, title: 'figure', url: 'https://example.invalid/a|https://example.invalid/b' }] });
  assert.equal(builds.length, 2);
  assert.equal(builds.at(-1).tabs[0].title, 'figure');
});
