'use strict';

// Invoked through test-ui-native.cjs with real Chromium keyboard/pointer routing.
module.exports = async ({ assert, newView, js, key, publish, waitFor, capture, logCase, note, close, expanded }) => {
  const focusedGroup = "document.activeElement?.dataset.groupId==='coast'";
  const layout = `(() => {
    const list = document.querySelector('#tabs'), footer = document.querySelector('#newtab-btn');
    const pins = document.querySelector('#rail-pins'), group = document.querySelector('.gchip[data-group-id=coast]');
    const rect = element => element.getBoundingClientRect().toJSON();
    const box = rect(group), x = box.left + box.width / 2;
    const hit = [box.top + 2, box.top + box.height / 2, box.bottom - 2].map(y =>
      group.contains(document.elementFromPoint(x, y)));
    return { list:rect(list), footer:rect(footer), pins:rect(pins), box, hit, scroll:list.scrollTop,
      position:getComputedStyle(footer).position, padding:getComputedStyle(list).scrollPaddingBlockEnd };
  })()`;

  for (const [width, height, theme] of [[760,510,'light'], [760,510,'dark'], [600,510,'light'], [600,390,'dark'], [1200,800,'dark']]) {
    const label = [width, height, theme].join('-'), rec = await newView('shell', { size:[width,height], ui:{theme} });
    rec.state.tabs[15].pinned = rec.state.tabs[16].pinned = true;
    rec.state.starredShortcuts = { rows:Array.from({length:8}, (_, i) =>
      ({ title:'Pinned resource ' + i, url:'https://pinned-' + i + '.example/' })), more:false };
    publish(rec);
    await expanded(rec);
    await waitFor(() => js(rec, "document.querySelectorAll('#rail-pins .starred-shortcut').length===8"), 'populated pin grid');
    await js(rec, `document.querySelector('#tabs').scrollTop=0;
      document.querySelector('[data-tab-id=t0] .x').focus({preventScroll:true});true`);
    const before = await js(rec, layout);
    assert.equal(before.pins.height, 84, label + ': two rows of pins remain in their viewport');
    assert.equal(before.position, height > 500 ? 'sticky' : 'static', label);
    const visibleGroup = async step => {
      await waitFor(() => js(rec, focusedGroup), label + ': keyboard focus is on the group at ' + step);
      const current = await js(rec, layout);
      assert(current.hit.every(Boolean), label + ': all group hit points are visible at ' + step + ': ' + JSON.stringify(current));
      if (current.position === 'sticky') {
        assert(current.box.bottom <= current.footer.top, label + ': group clears the sticky footer');
        assert.equal(current.footer.top, before.footer.top, label + ': footer stays pinned while scrolling');
      }
      return current;
    };
    await key(rec, 'Tab');
    const forward = await visibleGroup('Tab');
    if (height === 800) assert.equal(forward.scroll, before.scroll, 'skip scrolling a group that already has clearance');
    await capture(rec, 'rail-group-focus-' + label);
    await key(rec, 'Enter');
    await waitFor(() => js(rec, focusedGroup + "&&document.activeElement.getAttribute('aria-expanded')==='false'"), 'collapse via existing group route');
    await key(rec, 'Enter');
    await waitFor(() => js(rec, focusedGroup + "&&document.activeElement.getAttribute('aria-expanded')==='true'"), 'expand via existing group route');
    const restored = await visibleGroup('disclosure rebuild');
    await key(rec, 'Tab');
    await waitFor(() => js(rec, "document.activeElement?.closest('.tab')?.dataset.tabId==='t1'"), 'tab into first group member');
    await key(rec, 'Tab', 8);
    const reverse = await visibleGroup('Shift+Tab');
    assert.equal(before.padding, height > 500 ? '32px' : '0px', label);
    logCase(rec, label, { before, forward, restored, reverse });
    close(rec);
  }
  note('Sticky New Tab stays reachable while forward/reverse keyboard navigation and group redraws keep the focused group above it.');
};
