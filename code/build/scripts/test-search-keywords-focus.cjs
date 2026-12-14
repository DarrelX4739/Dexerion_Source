'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const source = file => fs.readFileSync(path.join(__dirname, '../../code', file), 'utf8');
const html = source('src/renderer/pages/settings.html');
const renderer = source('assets/search-keywords-page.js');
const finder = source('assets/settings-finder.js');
const rule = keyword => ({ keyword, kind: 'open', target: 'https://example.invalid/' + keyword });
const channel = 'dex:search-keywords';
const removal = [[channel, null], [channel, { action: 'remove', keyword: 'docs' }]];

async function fixture(t, single = false) {
  const { window: w } = new JSDOM(html, {
    url: 'https://example.invalid/settings', runScripts: 'outside-only', pretendToBeVisual: true
  });
  t.after(() => w.close());
  const d = w.document, calls = [], pending = [];
  const get = name => d.getElementById('keyword-' + name);
  const rows = () => [...get('list').querySelectorAll('code')].map(el => el.textContent);
  const remaining = single ? [] : [rule('wiki')];
  w.scrollTo = () => {};
  w.dexerion = { invoke(...args) {
    calls.push(structuredClone(args));
    return new Promise((resolve, reject) => pending.push({ resolve, reject }));
  }};
  async function reply(result = remaining) {
    const request = pending.shift();
    if (result instanceof Error) request.reject(result);
    else request.resolve(result);
    await new Promise(resolve => setImmediate(resolve));
  }
  w.eval(renderer);
  w.eval(finder);
  await reply([...remaining, rule('docs')]);
  assert.deepEqual(calls, [[channel, null]]);
  assert.deepEqual(rows(), single ? ['!docs'] : ['!docs', '!wiki']);
  const remove = d.querySelector('[aria-label="Remove !docs"]');
  const query = d.getElementById('settings-query');
  const word = get('word');
  async function success() {
    await reply();
    assert.deepEqual(calls, removal);
    assert.deepEqual(rows(), single ? [] : ['!wiki']);
    assert.equal(get('empty').hidden, !single);
    assert.equal(get('status').textContent, 'Shortcut removed.');
    assert.ok(!get('fields').disabled);
  }
  return { w, d, calls, get, rows, remove, query, word, reply, success };
}

for (const single of [false, true]) {
  test('focused Remove returns to Keyword after success' + (single ? ' on the last item' : ''), async t => {
    const f = await fixture(t, single);
    f.remove.focus();
    f.remove.click();
    assert.equal(f.d.activeElement, f.remove);
    await f.success();
    assert.equal(f.d.activeElement.id || f.d.activeElement.tagName, 'keyword-word');
  });
}

test('failure preserves the focused action and both rows', async t => {
  const f = await fixture(t);
  f.remove.focus();
  f.remove.click();
  await f.reply(Error('Rejected'));
  assert.deepEqual(f.calls, removal);
  assert.deepEqual(f.rows(), ['!docs', '!wiki']);
  assert.equal(f.get('status').textContent, 'Rejected');
  assert.equal(f.d.activeElement, f.remove);
  assert.ok(!f.remove.disabled && !f.remove.hasAttribute('aria-disabled'));
});

for (const owned of [true, false]) {
  test(owned ? 'preserves onward focus' : 'unfocused activation has no claim', async t => {
    const f = await fixture(t);
    if (owned) f.remove.focus();
    else f.query.focus();
    f.remove.click();
    if (owned) f.query.focus();
    await f.success();
    assert.equal(f.d.activeElement, f.query);
  });
}

function filter(f, value) {
  f.query.value = value;
  f.query.dispatchEvent(new f.w.Event('input'));
}
const interruptions = {
  'blur and refocus': f => { f.remove.blur(); f.remove.focus(); },
  'window blur and return': f => {
    for (const type of ['blur', 'focus']) f.w.dispatchEvent(new f.w.Event(type));
  },
  'document hidden': f => Object.defineProperty(f.d, 'hidden', { value: true }),
  'document hidden and restored': f => {
    for (const hidden of [true, false]) {
      Object.defineProperty(f.d, 'hidden', { value: hidden, configurable: true });
      f.d.dispatchEvent(new f.w.Event('visibilitychange'));
    }
  },
  'page hidden': f => f.w.dispatchEvent(new f.w.Event('pagehide')),
  'section hidden': f => { f.section.hidden = true; },
  'section hidden and restored': f => { f.section.hidden = true; f.section.hidden = false; },
  'finder away': f => filter(f, 'memory saver'),
  'finder away and back': f => {
    filter(f, 'memory saver');
    assert.ok(f.section.closest('[data-settings-inactive]'));
    filter(f, '');
    assert.ok(!f.section.closest('[data-settings-inactive]'));
  },
  'fragment changed': f => { f.w.location.hash = '#about'; },
  'detached section': f => f.section.remove(),
  'replaced section': f => f.section.replaceWith(f.section.cloneNode(true)),
  'detached and returned': f => {
    const parent = f.section.parentNode;
    f.section.remove();
    parent.append(f.section);
    f.remove.focus();
  }
};
for (const [name, interrupt] of Object.entries(interruptions)) {
  test('abandons focus after ' + name, async t => {
    const f = await fixture(t);
    f.section = f.d.getElementById('search-shortcuts');
    let transfers = 0;
    f.word.addEventListener('focus', () => transfers++);
    f.remove.focus();
    f.remove.click();
    interrupt(f);
    await f.reply();
    assert.deepEqual(f.calls, removal);
    assert.equal(transfers, 0);
    assert.equal(f.d.activeElement, f.d.body);
  });
}

function key(f, type, value, repeat = false) {
  return f.d.activeElement.dispatchEvent(new f.w.KeyboardEvent(type, {
    key: value, repeat, bubbles: true, cancelable: true
  }));
}

for (const value of ['Enter', ' ']) {
  test('held ' + JSON.stringify(value) + ' and overlapping actions cannot replay or save', async t => {
    const f = await fixture(t);
    f.d.querySelector('[aria-label="Edit !wiki"]').click();
    f.remove.focus();
    key(f, 'keydown', value);
    if (value === ' ') key(f, 'keyup', value);
    f.remove.click(); // jsdom does not synthesize keyboard clicks
    f.remove.click();
    f.d.querySelector('[aria-label="Remove !wiki"]').click();
    f.get('form').requestSubmit();
    assert.deepEqual(f.calls, removal);
    assert.equal(f.d.activeElement, f.remove);
    if (value === 'Enter') assert.equal(key(f, 'keydown', value, true), false);
    await f.success();
    assert.equal(f.d.activeElement.id, 'keyword-word');
    assert.equal(f.word.value, 'wiki');
    if (value === 'Enter') {
      assert.equal(key(f, 'keydown', value, true), false);
      key(f, 'keyup', value);
    }
    assert.ok(key(f, 'keydown', value));
    assert.deepEqual(f.calls, removal);
  });
}

test('ordinary edit, cancel, required validation and save stay intact', async t => {
  const f = await fixture(t);
  const edit = f.d.querySelector('[aria-label="Edit !docs"]');
  edit.click();
  assert.equal(f.d.activeElement, f.word);
  assert.equal(f.word.value, 'docs');
  f.get('cancel').click();
  assert.equal(f.word.value, '');
  f.get('save').click();
  assert.equal(f.calls.length, 1);
  edit.click();
  f.word.value = 'guide';
  f.get('target').value = '  https://example.invalid/guide  ';
  f.get('save').focus();
  f.get('save').click();
  await f.reply([rule('wiki'), rule('guide')]);
  assert.deepEqual(f.calls, [[channel, null], [channel, { action: 'save', previous: 'docs', ...rule('guide') }]]);
  assert.deepEqual(f.rows(), ['!guide', '!wiki']);
  assert.equal(f.get('status').textContent, 'Shortcut saved.');
  assert.equal(f.word.value, '');
  assert.notEqual(f.d.activeElement, f.word);
});

test('a reply still listing the keyword does not transfer focus', async t => {
  const f = await fixture(t);
  f.remove.focus();
  f.remove.click();
  await f.reply([rule('docs'), rule('wiki')]);
  assert.deepEqual(f.calls, removal);
  assert.deepEqual(f.rows(), ['!docs', '!wiki']);
  assert.equal(f.d.activeElement, f.d.body);
});

test('removing the current edit resets it before focus returns', async t => {
  const f = await fixture(t);
  f.d.querySelector('[aria-label="Edit !docs"]').click();
  f.remove.focus();
  f.remove.click();
  await f.success();
  assert.equal(f.d.activeElement.id, 'keyword-word');
  assert.equal(f.word.value, '');
  assert.ok(f.get('cancel').hidden);
  assert.equal(f.get('save').textContent, 'Add shortcut');
});

test('busy Remove cancels fresh activation keydowns only while pending', async t => {
  const f = await fixture(t);
  f.remove.focus();
  f.remove.click();
  for (const value of ['Enter', ' ']) {
    assert.equal(key(f, 'keydown', value), false);
    key(f, 'keyup', value);
  }
  await f.reply(Error('Rejected'));
  assert.equal(f.d.activeElement, f.remove);
  for (const value of ['Enter', ' ']) {
    assert.ok(key(f, 'keydown', value));
    key(f, 'keyup', value);
  }
  assert.deepEqual(f.calls, removal);
});

// jsdom cannot arm a native Space click. Set DEXI_TEST_CHROMIUM to a Chromium executable.
if (process.env.DEXI_TEST_CHROMIUM) {
  for (const timing of ['reject before release', 'release before reject', 'success before release']) {
    test('Chromium busy Space gesture: ' + timing, async t => {
      const browser = await require('playwright').chromium.launch({
        executablePath: process.env.DEXI_TEST_CHROMIUM, args: ['--disable-background-networking']
      });
      t.after(() => browser.close());
      const page = await browser.newPage();
      await page.route('**/*', route => route.abort());
      await page.setContent(html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ''));
      await page.evaluate(rows => {
        window.calls = [];
        window.dexerion = { invoke(channel, patch) {
          window.calls.push([channel, patch]);
          if (!patch) return Promise.resolve(rows);
          return new Promise((resolve, reject) => {
            window.reply = ok => ok ? resolve(rows.slice(1)) : reject(Error('Rejected'));
          });
        }};
      }, [rule('docs'), rule('wiki')]);
      await page.addScriptTag({ content: renderer });
      await page.addScriptTag({ content: finder });
      const calls = () => page.evaluate(() => window.calls);
      const focused = () => page.evaluate(() => document.activeElement === window.originButton);
      await page.getByRole('button', { name: 'Remove !docs' }).focus();
      await page.evaluate(() => { window.originButton = document.activeElement; });
      await page.keyboard.press('Enter');
      assert.deepEqual(await calls(), removal);
      assert.ok(await focused());
      await page.keyboard.down('Space');
      const early = timing === 'release before reject';
      const success = timing === 'success before release';
      if (early) await page.keyboard.up('Space');
      await page.evaluate(ok => window.reply(ok), success);
      assert.equal(await page.locator('#keyword-status').textContent(), success ? 'Shortcut removed.' : 'Rejected');
      if (!early) await page.keyboard.up('Space');
      assert.deepEqual(await calls(), removal);
      if (success) {
        assert.equal(await page.evaluate(() => document.activeElement.id), 'keyword-word');
      } else {
        assert.ok(await focused());
        await page.keyboard.press('Space');
        assert.deepEqual(await calls(), [...removal, removal[1]]);
        await page.evaluate(() => window.reply(true));
        assert.equal(await page.evaluate(() => document.activeElement.id), 'keyword-word');
      }
    });
  }
}
