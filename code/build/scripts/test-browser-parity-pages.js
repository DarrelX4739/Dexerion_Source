const { it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const source = path.resolve(__dirname, '../../code');
const flush = () => new Promise(resolve => setImmediate(resolve));

async function startPage(name, invoke) {
  const dom = new JSDOM(fs.readFileSync(path.join(source, 'src/renderer/pages', name), 'utf8'), {
    url: 'https://fixture.invalid/',
    runScripts: 'outside-only',
  });
  dom.window.dexerion = { invoke, on() {} };
  for (const script of dom.window.document.querySelectorAll('script:not([src])')) dom.window.eval(script.textContent);
  await flush();
  return dom;
}

it('reading list displays a saved item, marks it read and filters unread items', async () => {
  const item = { id: 'one', url: 'https://example.com/', title: 'Alpine field notes', read: false };
  const dom = await startPage('reading.html', async (channel, action, id) => {
    assert.equal(channel, 'dex:reading-list');
    if (action === 'toggle') {
      assert.equal(id, item.id);
      item.read = !item.read;
    }
    return [{ ...item }];
  });
  try {
    const $ = id => dom.window.document.getElementById(id);
    assert.match($('list').textContent, /Alpine field notes/);
    dom.window.document.querySelector('[aria-label="Mark read: Alpine field notes"]').click();
    await flush();
    assert.match($('list').textContent, /Mark unread/);
    $('filter').value = 'unread';
    $('filter').dispatchEvent(new dom.window.Event('change'));
    assert.match($('list').textContent, /No pages/);
  } finally { dom.window.close(); }
});

const privacySnapshot = {
  trackingMode: 'strict', httpsOnly: true, trackingExceptions: ['one.test'], httpsExceptions: ['two.test'],
  autoplayDefault: 'block', autoplayAllowedHosts: ['three.test'], autoplayBlockedHosts: ['four.test'], blockedTrackers: 17,
};

it('privacy controls show stored settings and submit exact hostname exceptions', async () => {
  const defaults = { ...privacySnapshot, trackingMode: 'off', httpsOnly: false, trackingExceptions: [], httpsExceptions: [], blockedTrackers: 4 };
  let patch;
  const dom = await startPage('privacy.html', async (channel, input) => {
    if (channel === 'dex:popup-site-settings' || channel === 'dex:media-site-permissions') return [];
    assert.equal(channel, 'dex:privacy-settings');
    patch = input;
    return { ...defaults, ...input };
  });
  try {
    const $ = id => dom.window.document.getElementById(id);
    assert.equal($('controls').disabled, false);
    assert.match($('blocked').textContent, /^4 tracking requests/);
    $('tracking').value = 'strict';
    $('https').checked = true;
    $('https-exceptions').value = 'old.example.com\n\nlocalhost';
    $('privacy').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    assert.match($('status').textContent, /Privacy settings saved/);
    assert.equal(patch.trackingMode, 'strict');
    assert.equal(patch.httpsOnly, true);
    assert.deepEqual(Array.from(patch.httpsExceptions), ['old.example.com', 'localhost']);
  } finally { dom.window.close(); }
});

async function mediaReset(t) {
  const rows = [
    { origin: 'https://one.test', camera: true },
    { origin: 'https://two.test', microphone: true },
  ];
  const pending = Promise.withResolvers();
  const requests = [];
  const dom = await startPage('privacy.html', (channel, patch) => {
    if (channel === 'dex:privacy-settings') return privacySnapshot;
    if (channel === 'dex:popup-site-settings') return [];
    assert.equal(channel, 'dex:media-site-permissions');
    if (patch === null) return rows;
    requests.push({ ...patch });
    return requests.length === 1 ? pending.promise : [];
  });
  const { window } = dom;
  t.after(() => window.close());
  const d = window.document;
  const list = d.getElementById('media-rules');
  const status = d.getElementById('media-status');
  const hosts = d.getElementById('tracking-exceptions');
  const [reset, other] = list.querySelectorAll('button');
  let focuses = 0;
  status.addEventListener('focus', () => focuses++);
  reset.focus();
  reset.click();
  assert.ok(reset.disabled && other.disabled);
  return { window, d, hosts, reset, other, status, requests, pending, focuses: () => focuses,
    async succeed() {
      pending.resolve(rows.slice(1));
      await flush();
      assert.deepEqual(requests, [{ action: 'reset', origin: rows[0].origin }]);
      assert.equal(list.children.length, 1);
      assert.equal(list.querySelector('span').textContent, 'https://two.test (Microphone)');
      assert.equal(list.querySelector('button').disabled, false);
      assert.equal(status.getAttribute('role'), 'status');
      assert.equal(status.textContent, 'Saved access reset for https://one.test.');
    },
  };
}

for (const phase of ['settlement', 'selectionchange', 'throwing selection', 'throwing hasFocus']) {
  it('media reset still paints success when focus information is unavailable at ' + phase, async t => {
    const { window, d, requests, succeed, status, focuses } = await mediaReset(t);
    const getSelection = window.getSelection;
    const errors = [];
    window.addEventListener('error', event => { errors.push(event.message); event.preventDefault(); });
    const unavailable = () => { throw new Error('Unavailable'); };
    d.hasFocus = phase === 'throwing hasFocus' ? unavailable : () => true;
    window.getSelection = phase === 'throwing selection' ? unavailable : () => null;
    if (phase === 'selectionchange') {
      d.dispatchEvent(new window.Event('selectionchange'));
      window.getSelection = getSelection;
    }
    await succeed();
    assert.deepEqual(errors, []);
    assert.equal(focuses(), 0);

    // Recovery alone must not replay the request or restore lost ownership.
    d.hasFocus = () => true;
    window.getSelection = getSelection;
    d.dispatchEvent(new window.Event('selectionchange'));
    await flush();
    assert.equal(requests.length, 1);
    assert.equal(focuses(), 0);

    const next = d.querySelector('#media-rules button');
    next.focus();
    next.click();
    await flush();
    assert.deepEqual(requests, [
      { action: 'reset', origin: 'https://one.test' },
      { action: 'reset', origin: 'https://two.test' },
    ]);
    assert.equal(d.getElementById('media-rules').children.length, 0);
    assert.equal(d.getElementById('media-empty').hidden, false);
    assert.equal(status.textContent, 'Saved access reset for https://two.test.');
    assert.equal(focuses(), 1);
    assert.equal(d.activeElement, status);
  });
}

for (const move of ['keyboard', 'mouse']) {
  it('media reset preserves Tracking exceptions edits and selection after ' + move + ' navigation', async t => {
    const { window, d, hosts, succeed, focuses } = await mediaReset(t);
    if (move === 'keyboard') d.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab' }));
    else hosts.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true }));
    hosts.focus();
    hosts.value = 'later.test';
    hosts.dispatchEvent(new window.Event('input', { bubbles: true }));
    hosts.setSelectionRange(1, 5);
    await succeed();
    assert.equal(hosts.value, 'later.test');
    assert.deepEqual([hosts.selectionStart, hosts.selectionEnd], [1, 5]);
    assert.equal(focuses(), 0);
    assert.equal(d.activeElement, hosts);
  });
}

it('media reset coalesces repeated activation and focuses status once on owned success', async t => {
  const { d, reset, other, status, succeed, focuses } = await mediaReset(t);
  reset.click();
  other.onclick();
  await succeed();
  assert.equal(focuses(), 1);
  assert.equal(d.activeElement, status);
});

for (const action of [
  'disable only', 'blur', 'blur and return', 'pointer', 'key', 'selection',
  'selection before event delivery', 'focus and leave', 'replaced button',
]) {
  it('media reset when disabling drops focus to body: ' + action, async t => {
    const { window, d, reset, hosts, succeed, focuses } = await mediaReset(t);
    // jsdom keeps disabled buttons focused. Model Chromium dropping focus within the page.
    reset.disabled = false;
    reset.blur();
    reset.disabled = true;
    d.hasFocus = () => true;
    if (action.startsWith('blur')) {
      d.hasFocus = () => false;
      window.dispatchEvent(new window.Event('blur'));
      if (action === 'blur and return') {
        d.hasFocus = () => true;
        window.dispatchEvent(new window.Event('focus'));
      }
    }
    if (action === 'pointer') d.body.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true }));
    if (action === 'key') d.body.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    if (action.startsWith('selection')) {
      window.getSelection().selectAllChildren(d.querySelector('h1'));
      if (action === 'selection') d.dispatchEvent(new window.Event('selectionchange'));
    }
    if (action === 'focus and leave') { hosts.focus(); hosts.blur(); }
    if (action === 'replaced button') reset.replaceWith(reset.cloneNode(true));
    assert.equal(d.activeElement, d.body);
    await succeed();
    assert.equal(focuses(), action === 'disable only' ? 1 : 0);
  });
}

it('media reset failure retains rows, restores controls and leaves later focus alone', async t => {
  const { d, hosts, reset, other, status, pending, focuses } = await mediaReset(t);
  hosts.focus();
  pending.reject(new Error('Reset failed'));
  await flush();
  assert.equal(status.textContent, 'Reset failed');
  assert.ok(reset.isConnected && other.isConnected && !reset.disabled && !other.disabled);
  assert.equal(focuses(), 0);
  assert.equal(d.activeElement, hosts);
});

async function privacyRecovery(t) {
  const reads = [], writes = [], other = [];
  const dom = await startPage('privacy.html', (channel, patch) => {
    if (channel !== 'dex:privacy-settings') {
      other.push([channel, patch]);
      if (channel === 'dex:popup-site-settings') return ['https://popup.test'];
      if (channel === 'dex:media-site-permissions') return [{ origin: 'https://media.test', camera: true }];
      throw new Error(channel);
    }
    const request = Promise.withResolvers();
    (patch == null ? reads : writes).push({ ...request, patch });
    return request.promise;
  });
  t.after(() => dom.window.close());
  const d = dom.window.document;
  const $ = id => d.getElementById(id);
  return { $, d, reads, writes, other, refresh: $('refresh'), status: () => $('status').textContent };
}

it('privacy retry restores the full form after a failed initial read without writing', async t => {
  const { $, reads, writes, other, refresh, status } = await privacyRecovery(t);
  reads[0].reject(new Error('Read failed'));
  await flush();
  assert.equal($('controls').disabled, true);
  assert.match(status(), /Read failed/);
  refresh.click();
  reads[1].resolve(privacySnapshot);
  await flush();
  assert.match($('blocked').textContent, /^17 tracking requests/);
  assert.deepEqual({ disabled: $('controls').disabled, status: status() }, { disabled: false, status: '' });
  assert.equal($('tracking').value, 'strict');
  assert.equal($('https').checked, true);
  assert.equal($('tracking-exceptions').value, 'one.test');
  assert.equal($('https-exceptions').value, 'two.test');
  assert.equal($('autoplay-default').value, 'block');
  assert.equal($('autoplay-allowed').value, 'three.test');
  assert.equal($('autoplay-blocked').value, 'four.test');
  assert.equal(refresh.textContent, 'Refresh blocked count');
  assert.equal(writes.length, 0);
  assert.deepEqual(other, [['dex:popup-site-settings', null], ['dex:media-site-permissions', null]]);
  assert.match($('popup-rules').textContent, /popup\.test/);
  assert.match($('media-rules').textContent, /media\.test/);
});

it('privacy retry stays focusable across repeated failures and coalesces rapid clicks', async t => {
  const { $, d, reads, writes, refresh, status } = await privacyRecovery(t);
  refresh.click();
  assert.equal(reads.length, 1);
  for (const message of ['Initial failure', 'Retry failed']) {
    reads.at(-1).reject(new Error(message));
    await flush();
    assert.equal($('controls').disabled, true);
    assert.equal(status(), message);
    assert.equal(refresh.type, 'button');
    assert.match(refresh.textContent, /retry.*settings/i);
    refresh.focus();
    const before = reads.length;
    refresh.click();
    refresh.click();
    assert.equal(reads.length, before + 1);
    assert.equal(d.activeElement, refresh);
  }
  reads.at(-1).resolve(privacySnapshot);
  await flush();
  assert.equal(d.activeElement, refresh);
  assert.equal($('controls').disabled, false);
  assert.equal(status(), '');
  assert.equal(writes.length, 0);
});

it('privacy rejects malformed snapshots before changing any settings or count', async t => {
  const { $, reads, writes, refresh, status } = await privacyRecovery(t);
  for (const invalid of [{ blockedTrackers: 5 }, null, ...[
    { trackingMode: 'unknown' }, { httpsOnly: 1 }, { trackingExceptions: [null] }, { httpsExceptions: '' },
    { autoplayDefault: 'unknown' }, { autoplayAllowedHosts: undefined }, { autoplayBlockedHosts: [1] },
    { blockedTrackers: -1 }, { blockedTrackers: '17' },
  ].map(fields => ({ ...privacySnapshot, ...fields }))]) {
    reads.at(-1).resolve(invalid);
    await flush();
    assert.equal($('controls').disabled, true);
    assert.equal($('tracking').value, 'off');
    assert.equal($('blocked').textContent, '');
    assert.ok(status());
    $('privacy').requestSubmit();
    assert.equal(writes.length, 0);
    refresh.click();
  }
  reads.at(-1).resolve(privacySnapshot);
  await flush();
  assert.equal($('controls').disabled, false);
});

it('privacy count refresh preserves edits, selection and pending or completed Save status', async t => {
  const { $, d, reads, writes, refresh, status } = await privacyRecovery(t);
  reads[0].resolve(privacySnapshot);
  await flush();
  const hosts = $('tracking-exceptions');
  hosts.value = '  draft.test  ';
  hosts.focus();
  hosts.setSelectionRange(2, 7);
  refresh.click();
  refresh.click();
  assert.equal(reads.length, 2);
  reads[1].resolve({ ...privacySnapshot, blockedTrackers: 18 });
  await flush();
  assert.match($('blocked').textContent, /^18 /);
  assert.equal(hosts.value, '  draft.test  ');
  assert.equal(d.activeElement, hosts);
  assert.deepEqual([hosts.selectionStart, hosts.selectionEnd], [2, 7]);
  assert.equal(writes.length, 0);
  const save = $('privacy').querySelector('button[type=submit]');
  save.click();
  refresh.click();
  reads[2].reject(new Error('Count unavailable'));
  await flush();
  assert.match(status(), /Saving privacy/);
  assert.match($('blocked').textContent, /^18 .*Could not refresh count/);
  refresh.click();
  writes[0].resolve({ ...privacySnapshot, trackingExceptions: ['draft.test'], blockedTrackers: 21 });
  await flush();
  const success = status();
  assert.match(success, /Privacy settings saved/);
  reads[3].resolve({ ...privacySnapshot, blockedTrackers: 19 });
  await flush();
  assert.match($('blocked').textContent, /^21 /);
  assert.equal(status(), success);
  refresh.click();
  save.click();
  writes[1].reject(new Error('Save failed'));
  await flush();
  reads[4].reject(new Error('Late count failure'));
  await flush();
  assert.equal(status(), 'Save failed');
  refresh.click();
  reads[5].resolve({ ...privacySnapshot, blockedTrackers: 22 });
  await flush();
  assert.match($('blocked').textContent, /^22 /);
  assert.equal(status(), 'Save failed');
  assert.equal(writes.length, 2);
  assert.deepEqual(structuredClone(writes[0].patch), {
    trackingMode: 'strict', httpsOnly: true, trackingExceptions: ['draft.test'], httpsExceptions: ['two.test'],
  });
});

async function privacySaveFixture() {
  const stored={trackingMode:'standard',httpsOnly:true,trackingExceptions:[],httpsExceptions:[],
    autoplayDefault:'allow',autoplayAllowedHosts:[],autoplayBlockedHosts:[],blockedTrackers:65};
  const pending=[];
  const dom=await startPage('privacy.html',async(channel,patch)=>{
    if(channel==='dex:popup-site-settings'||channel==='dex:media-site-permissions')return [];
    assert.equal(channel,'dex:privacy-settings');
    if(!patch)return structuredClone(stored);
    const snapshot=structuredClone({...stored,...patch});
    return new Promise((resolve,reject)=>pending.push({patch,resolve:(data=snapshot)=>resolve(data),reject}));
  });
  const d=dom.window.document;
  const $=id=>d.getElementById(id);
  return {dom,d,$,pending,
    save(){$('privacy').dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true}));},
    status:()=>$('status').textContent,
  };
}

it('a privacy Save response keeps later draft text, selection and focus until a new explicit Save',async()=>{
  const f=await privacySaveFixture();
  const {$,d,pending}=f;
  try{
    $('tracking').value='strict';
    f.save();
    assert.equal(pending.length,1);
    assert.equal(pending[0].patch.trackingMode,'strict');
    assert.deepEqual(Array.from(pending[0].patch.trackingExceptions),[]);
    const hosts=$('tracking-exceptions');
    const typed='  owned-draft.example.test  \n';
    hosts.focus();hosts.value=typed;hosts.setSelectionRange(3,14);
    pending[0].resolve();await flush();
    assert.equal(d.activeElement,hosts);
    assert.equal(hosts.value,typed);
    assert.deepEqual([hosts.selectionStart,hosts.selectionEnd],[3,14]);
    assert.equal(pending.length,1,'a later edit must not be saved automatically');
    assert.match(f.status(),/newer edits are still unsaved/);
    f.save();
    assert.deepEqual(Array.from(pending[1].patch.trackingExceptions),['owned-draft.example.test']);
    pending[1].resolve();await flush();
    assert.equal(f.status(),'Privacy settings saved. Reload open pages to apply changes.');
    assert.equal(hosts.value,'owned-draft.example.test','a current successful Save still displays the canonical saved setting');
  }finally{f.dom.window.close();}
});

it('older privacy Save successes or failures cannot replace the latest draft or status',async()=>{
  const f=await privacySaveFixture();
  const {$,pending}=f;
  try{
    $('tracking').value='strict';f.save();
    $('tracking').value='off';$('https').checked=false;f.save();
    pending[1].resolve();await flush();
    const mostRecent=f.status();
    assert.match(mostRecent,/Privacy settings saved/);
    pending[0].resolve();await flush();
    assert.equal($('tracking').value,'off');assert.equal($('https').checked,false);
    assert.equal(f.status(),mostRecent);
    $('tracking').value='standard';f.save();
    $('tracking').value='strict';f.save();
    pending[3].reject(new Error('Synthetic latest validation failure'));await flush();
    assert.equal(f.status(),'Synthetic latest validation failure');
    pending[2].reject(new Error('Older failure'));await flush();
    assert.equal(f.status(),'Synthetic latest validation failure');
    assert.equal($('tracking').value,'strict');
    assert.equal(pending.length,4);
  }finally{f.dom.window.close();}
});

it('the vendored Readability extraction produces bounded article blocks', () => {
  const main = fs.readFileSync(path.join(source, 'src/main/browser.js'), 'utf8');
  const vendor = fs.readFileSync(path.join(source, 'assets/vendor/readability.js'), 'utf8');
  // Exercise the actual isolated-world program, not a test-only rewrite.
  const marker = 'const article = await wc.executeJavaScriptInIsolatedWorld(792, [{ code: `';
  const start = main.indexOf(marker);
  assert.notEqual(start, -1);
  const code = main.slice(start + marker.length).split('` }])')[0].replace('${readerScript}', () => vendor);
  const dom = new JSDOM('<title>Mountain field notes</title><main><article><h1>Mountain field notes</h1>' +
    '<p>Snowgum trees are a familiar sight on the alpine ridges. At the lake we watched the changing light and noted the tracks left in the snow.</p>' +
    '<p>The second snowgum stood by the walking trail, where we stopped to sketch the view and record the weather before heading home.</p></article></main>', {
      url: 'https://example.com/article',
      runScripts: 'outside-only',
    });
  try {
    const article = dom.window.eval(code);
    assert.equal(article.title, 'Mountain field notes');
    assert.ok(article.blocks.some(b => b.text.startsWith('Snowgum trees')));
  } finally { dom.window.close(); }
});

it('Bookmarks displays saved-tab folders and refreshes without mixing ordinary bookmarks', async () => {
  const item = { id: 'a', title: 'Personal page', url: 'https://other.test/' };
  const grouped = { id: 'b', title: 'From a tab', url: 'https://example.com/', tabFolderId: 'f1' };
  const dom = new JSDOM(fs.readFileSync(path.join(source, 'src/renderer/pages/bookmarks.html'), 'utf8'), {
    url: 'https://fixture.invalid/', runScripts: 'outside-only',
  });
  const bookmarks = { roots: { bar: [], other: [item, grouped] }, tabFolders: [{ id: 'f1', name: 'Tabs, today' }] };
  dom.window.eval(fs.readFileSync(path.join(source, 'assets/bookmark-tree.js'), 'utf8'));
  let onChange;
  let moved;
  dom.window.DexPage = { guard: task => task() };
  dom.window.dexerion = {
    on: (event, fn) => { assert.equal(event, 'dex:bookmarks-changed'); onChange = fn; },
    invoke: async (channel, ...args) => {
      if (channel === 'dex:bookmark-move') {
        moved = args;
        bookmarks.roots.other = [item];
        bookmarks.roots.bar = [{ ...grouped, tabFolderId: undefined }];
        bookmarks.tabFolders = [];
        return;
      }
      assert.equal(channel, 'dex:get-state');
      return { bookmarks };
    },
  };
  try {
    for (const script of dom.window.document.querySelectorAll('script:not([src])')) dom.window.eval(script.textContent);
    await flush();
    const $ = id => dom.window.document.getElementById(id);
    assert.match($('tab-folders').querySelector('summary').textContent, /Tabs, today.*1 bookmark/);
    assert.match($('tab-folders').querySelector('.bookmark-link').textContent, /From a tab/);
    assert.match($('other').textContent, /Personal page/);
    assert.doesNotMatch($('other').textContent, /From a tab/);
    $('tab-folders').querySelector('details').open = false;
    onChange();
    await flush();
    assert.equal($('tab-folders').querySelector('details').open, false);
    $('tab-folders').querySelector('.actions button').click();
    await flush();
    assert.deepEqual(JSON.parse(JSON.stringify(moved)), [{id:'b',url:grouped.url,root:'other',folderId:'f1'}, 'bar']);
    assert.equal($('tab-folders').childElementCount, 0);
    assert.match($('bar').textContent, /From a tab/);
  } finally { dom.window.close(); }
});

it('omnibox protects a draft only while editing the active tab', async () => {
  const renderer = path.join(source, 'src/renderer');
  const dom = new JSDOM(fs.readFileSync(path.join(renderer, 'shell.html'), 'utf8'), {
    url: 'file:///dexerion/renderer/shell.html', runScripts: 'outside-only',
  });
  const { window } = dom;
  const { document } = window;
  const address = document.getElementById('omnibox');
  const first = { id: 'first', url: 'https://example.test/initial' };
  const second = { id: 'second', url: 'dexerion://newtab' };
  const subscriptions = new Map();
  const submissions = [];
  const state = active => ({ active, tabs: [{ ...first }, second], extensions: [] });
  const emit = (channel, arg) => {
    for (const handler of subscriptions.get(channel) || []) handler(arg);
  };
  window.dexerion = {
    on(channel, handler) {
      if (!subscriptions.has(channel)) subscriptions.set(channel, []);
      subscriptions.get(channel).push(handler);
    },
    onRendererEvent(channel, handler) { this.on(channel, handler); },
    async invoke(channel, ...args) {
      if (channel === 'dex:get-state') return state('first');
      if (channel === 'dex:navigate') submissions.push(args);
    },
  };

  try {
    window.matchMedia = () => ({matches:false, addEventListener() {}});
    window.eval(fs.readFileSync(path.join(renderer, 'shell-appearance.js'), 'utf8'));
    window.eval(fs.readFileSync(path.join(renderer, 'shell.js'), 'utf8'));
    await flush();
    assert.equal(address.value, first.url);
    const pointer = () => new window.PointerEvent('pointerdown', { button: 0, isPrimary: true, bubbles: true, cancelable: true });
    assert.equal(address.dispatchEvent(pointer()), false, 'first press should prevent the default caret placement');
    assert.equal(document.activeElement, address);
    assert.deepEqual([address.selectionStart, address.selectionEnd], [0, first.url.length]);
    assert.equal(address.dispatchEvent(pointer()), true, 'later presses should leave caret behavior to Chromium');

    address.value = 'unsubmitted draft';
    address.dispatchEvent(new window.Event('input', { bubbles: true }));
    first.url = 'https://example.test/after-redirect';
    emit('dex:state', state('first'));
    assert.equal(address.value, 'unsubmitted draft');
    emit('dex:omnibox-release', 'second');
    assert.equal(document.activeElement, address, 'a different tab gaining focus must not affect this draft');
    emit('dex:omnibox-release', 'first');
    assert.notEqual(document.activeElement, address);
    assert.equal(address.value, first.url);

    address.focus();
    address.value = 'fresh query';
    address.dispatchEvent(new window.Event('input', { bubbles: true }));
    address.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: true }));
    await flush();
    assert.deepEqual(submissions, []);
    address.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await flush();
    assert.deepEqual(submissions.map(([tab, input, source]) => [tab, input, source?.source]), [['first', 'fresh query', 'omnibox']]);
    first.url = 'https://example.test/results?q=fresh%20query';
    emit('dex:state', state('first'));
    assert.equal(address.value, first.url);

    address.focus();
    address.value = '!docs';
    address.dispatchEvent(new window.Event('input', { bubbles: true }));
    address.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await flush();
    assert.deepEqual(submissions[1].slice(0, 2), ['first', '!docs']);
    assert.equal(submissions[1][2].source, 'typed');

    address.focus();
    address.value = 'another draft';
    address.dispatchEvent(new window.Event('input', { bubbles: true }));
    emit('dex:state', state('second'));
    assert.equal(address.value, '', 'switching tabs must not leak a draft or show the new-tab special URL');
    assert.notEqual(document.activeElement, address);
  } finally { window.close(); }
});

it('two Settings tabs can save different fields without resetting the other view', async () => {
  const saved={searchEngine:'google',downloadDir:'/initial',showBookmarksBar:false,skin:'dexerion',theme:'dark',accent:'#1f6f6b'};
  const patches=[];
  let rejectSearch=false;
  const invoke=async(channel,value)=>{
    if(channel==='dex:settings')return {...saved};
    if(channel==='dex:settings-save'){
      patches.push({...value});
      if(rejectSearch && value.searchEngine)throw new Error('Fixture could not save search engine');
      return {...Object.assign(saved,value)};
    }
    if(channel==='dex:logins'||channel==='dex:ai-memory-list')return [];
    if(channel==='dex:update-status')return {supported:false};
    return {};
  };
  const a=await startPage('settings.html',invoke), b=await startPage('settings.html',invoke);
  try{
    a.window.document.getElementById('bar').click();
    await flush();
    const location=b.window.document.getElementById('dl');
    location.value='/new-location';
    location.dispatchEvent(new b.window.Event('change'));
    await flush();
    assert.deepEqual(patches,[{showBookmarksBar:true},{downloadDir:'/new-location'}]);
    assert.equal(saved.showBookmarksBar,true,'a different setting retains the already-saved bookmark toolbar');
    const engine=b.window.document.getElementById('se');
    rejectSearch=true;
    engine.value='bing';
    engine.dispatchEvent(new b.window.Event('change'));
    await flush();
    assert.equal(engine.value,'google');
    assert.match(b.window.document.getElementById('saved').textContent,/could not save search engine/i);
  }finally{a.window.close();b.window.close();}
});

async function bookmarkEntryFixture(t, bookmarks, holdInitial=false) {
  const parity=require('../../code/src/main/browser-parity');
  const calls=[], reads=[], readFailures=[];
  let holdReads=false, notify;
  const clone=data=>JSON.parse(JSON.stringify(data));
  const dom=new JSDOM(fs.readFileSync(path.join(source,'src/renderer/pages/bookmarks.html'),'utf8'),
    {url:'https://fixture.test/bookmarks',runScripts:'outside-only',pretendToBeVisual:true});
  t.after(()=>dom.window.close());
  const {document}=dom.window;
  dom.window.dexerion={
    on(event,fn){if(event==='dex:bookmarks-changed')notify=fn;},
    invoke(channel,...args){
      if(channel==='dex:get-state'){
        const snapshot=clone(bookmarks);
        if(holdReads)return new Promise((resolve,reject)=>{
          reads.push((state={bookmarks:snapshot})=>resolve(state));
          readFailures.push(()=>reject(Error('Owned snapshot unavailable')));
        });
        return Promise.resolve({bookmarks:snapshot});
      }
      assert.ok(['dex:bookmark-entry-remove','dex:bookmark-move','dex:bookmark-folder-edit'].includes(channel),channel);
      const [target,dest]=clone(args);
      return new Promise((resolve,reject)=>calls.push({
        channel,target,dest,
        commit(){bookmarks=channel==='dex:bookmark-move'?parity.placeBookmark(bookmarks,target,dest):parity.removeBookmarkEntry(bookmarks,target);},
        resolve(){resolve(true);},reject,
      }));
    },
  };
  for(const asset of ['page-theme.js','bookmark-tree.js']){
    dom.window.eval(fs.readFileSync(path.join(source,'assets',asset),'utf8'));
  }
  holdReads=holdInitial;
  for(const script of document.querySelectorAll('script:not([src])'))dom.window.eval(script.textContent);
  await flush();
  return {
    document,calls,reads,readFailures,notify:()=>notify(),holdReads:()=>{holdReads=true;},data:()=>bookmarks,
    moveFromOtherWindow(target,destination){bookmarks=parity.placeBookmark(bookmarks,target,destination);},
    row:(section,id)=>document.querySelector(`#${section} [data-bookmark="${id}"]`),
    status:()=>document.getElementById('bookmarks-organizer-status').textContent,
    button:(section,id,action)=>document.querySelector(`#${section} [data-bookmark="${id}"] [data-bookmark-action="${action}"]`),
    repeat(target,key='Enter'){return target.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key,repeat:true,bubbles:true,cancelable:true}));},
  };
}
const bookmarkFixtureRow=(id,folder)=>({id,url:'https://example.test/'+id,title:'Fixture '+id,...(folder?{tabFolderId:folder}:{})});

it('Bookmark Remove suppresses a held gesture before and after result, and restores the next exact action',async t=>{
  const a=bookmarkFixtureRow('a'), b=bookmarkFixtureRow('b'), c=bookmarkFixtureRow('c');
  const f=await bookmarkEntryFixture(t,{roots:{bar:[a],other:[a,b,c]},tabFolders:[]});
  let del=f.button('other','a','remove');
  del.focus();del.click();
  assert.equal(del.getAttribute('aria-disabled'),'true');
  assert.equal(f.repeat(del),false);
  assert.equal(f.repeat(del,' '),false);
  del.click();f.button('other','a','move').click(); // pending guard even for separate native click attempts
  assert.equal(f.calls.length,1);
  assert.deepEqual(f.calls[0].target,{id:'a',url:a.url,root:'other',folderId:null});
  f.calls[0].commit();
  f.notify();await flush(); // native notification before invoke settlement
  assert.equal(f.row('other','a'),null);
  assert.ok(f.row('bar','a'),'same imported id and URL in another root stays');
  del=f.button('other','b','remove');
  assert.equal(f.document.activeElement,del);
  assert.equal(f.repeat(del),false,'a repeat does not remove the next row');
  f.calls[0].resolve();await flush();
  del=f.button('other','b','remove');
  assert.equal(f.document.activeElement,del);
  assert.match(f.status(),/Bookmark removed/);
  del.click();
  assert.equal(f.calls.length,2,'a new explicit press applies to the next row');
  f.calls[1].commit();f.calls[1].resolve();await flush();
  assert.equal(f.document.activeElement,f.button('other','c','remove'));
});

it('Bookmark move stays one exact invocation until the latest issued snapshot paints',async t=>{
  const a=bookmarkFixtureRow('a');
  const f=await bookmarkEntryFixture(t,{roots:{bar:[],other:[a]},tabFolders:[]});
  const pin=f.button('other','a','move');
  pin.focus();pin.click();
  f.holdReads();
  f.notify();await flush(); // older read captured the original row
  f.calls[0].commit();f.calls[0].resolve();await flush(); // reply-before-notification
  f.notify();await flush(); // third and newest read
  assert.equal(f.reads.length,3);
  f.reads[1]();f.reads[0]();await flush();
  assert.equal(f.row('other','a')!==null,true,'older replies must not paint or clear the pending old tuple');
  assert.equal(pin.getAttribute('aria-disabled'),'true');
  pin.click();
  assert.equal(f.calls.length,1);
  assert.equal(f.repeat(pin),false);
  f.reads[2]();await flush();
  assert.equal(f.row('other','a'),null);
  const unpin=f.button('bar','a','move');
  assert.equal(f.document.activeElement,unpin);
  assert.equal(unpin.getAttribute('aria-disabled'),null);
  assert.equal(f.repeat(unpin),false,'holding the same key cannot reverse a move');
  assert.match(f.status(),/pinned/);
  unpin.click();
  assert.equal(f.calls.length,2);
  assert.deepEqual(f.calls[1].target,{id:'a',url:a.url,root:'bar',folderId:null});
  assert.equal(f.calls[1].dest,'other');
  f.calls[1].reject(Error('Fixture ended'));await flush();
});

it('Bookmark pending and focus are scoped to exact folder membership, then an explicit retry is allowed',async t=>{
  const a=bookmarkFixtureRow('a','named'), b=bookmarkFixtureRow('a','other-folder');
  const folders=[{id:'named',name:'One',kind:'custom'},{id:'other-folder',name:'Two',kind:'custom'}];
  const f=await bookmarkEntryFixture(t,{roots:{bar:[],other:[a,b]},tabFolders:folders});
  const row=(folder,action)=>f.document.querySelector(`[data-folder="${folder}"] [data-bookmark-action="${action}"]`);
  const one=row('named','remove');
  one.focus();one.click();
  const peer=row('other-folder','move');
  assert.equal(peer.getAttribute('aria-disabled'),null);
  peer.focus();peer.click();
  assert.equal(f.calls.length,2);
  assert.deepEqual(f.calls.map(x=>x.target.folderId),['named','other-folder']);
  f.notify();await flush();
  assert.equal(f.document.activeElement,row('other-folder','move'));
  assert.equal(row('named','remove').getAttribute('aria-disabled'),'true');
  assert.equal(row('other-folder','move').getAttribute('aria-disabled'),'true');
  f.calls[0].reject(Error('Older transient fixture'));await flush();
  f.calls[1].reject(Error('Newest transient fixture'));await flush();
  assert.match(f.status(),/Newest transient fixture/);
  assert.equal(row('named','remove').getAttribute('aria-disabled'),null);
  assert.equal(row('other-folder','move').getAttribute('aria-disabled'),null);
  assert.equal(f.document.activeElement,row('other-folder','move'));
  row('other-folder','move').click();
  f.calls[2].commit();
  const external=f.document.getElementById('bookmark-export');
  external.focus();
  f.notify();await flush();
  f.calls[2].resolve();await flush();
  assert.equal(f.document.activeElement,external);
  assert.ok(f.row('bar','a'));
  assert.equal(f.data().roots.other[0].tabFolderId,'named');
  assert.equal(f.data().roots.other.length,1);
  assert.match(f.status(),/pinned/);
});

it('Bookmark removal of the last visible entry focuses a non-activating section title',async t=>{
  const a=bookmarkFixtureRow('a'), f=await bookmarkEntryFixture(t,{roots:{bar:[],other:[a]},tabFolders:[]});
  const del=f.button('other','a','remove');
  del.focus();del.click();
  f.calls[0].commit();f.calls[0].resolve();await flush();
  assert.equal(f.document.activeElement,f.document.getElementById('bookmark-other-heading'));
  assert.match(f.document.getElementById('other').textContent,/Nothing saved/);
});

it('a post-ACK bookmark snapshot unlocks a row legitimately restored to the exact original tuple by a peer',async t=>{
  const a=bookmarkFixtureRow('a'), b=bookmarkFixtureRow('b');
  const f=await bookmarkEntryFixture(t,{roots:{bar:[],other:[a,b]},tabFolders:[]});
  const original=()=>f.button('other','a','move');
  original().focus();original().click();
  f.holdReads();
  f.calls[0].commit();
  f.moveFromOtherWindow({id:a.id,url:a.url,root:'bar',folderId:null},'other');
  f.notify();await flush();
  f.reads[0]();await flush();
  assert.equal(original().getAttribute('aria-disabled'),'true','a successful pre-ACK read must not release the pending operation');
  assert.equal(f.document.activeElement,original());
  f.calls[0].resolve();await flush();
  f.readFailures[1]();await flush();
  assert.equal(original().getAttribute('aria-disabled'),'true','a failed post-ACK read cannot unlock the old projection');
  original().click();assert.equal(f.calls.length,1);
  f.notify();f.notify();await flush();
  f.reads[2]();await flush();
  assert.equal(original().getAttribute('aria-disabled'),'true','an older superseded reply cannot unlock a still-visible stale projection');
  f.reads[3]();await flush();
  assert.equal(f.document.activeElement,original());
  assert.equal(original().getAttribute('aria-disabled'),null);
  const remove=f.button('other','a','remove');
  assert.equal(remove.getAttribute('aria-disabled'),null);
  assert.equal(f.repeat(remove),false,'a held continuation is still not a new action');
  remove.click();assert.equal(f.calls.length,2);
  assert.deepEqual(f.calls[1].target,{id:a.id,url:a.url,root:'other',folderId:null});
  f.calls[1].commit();f.calls[1].resolve();await flush();
  assert.deepEqual(f.data().roots.other,[b]);
});

for(const newestFirst of [true,false]){
  it(`Bookmarks ignores stale failure (newest first: ${newestFirst})`,async t=>{
    const a=bookmarkFixtureRow('a'), b=bookmarkFixtureRow('b');
    const f=await bookmarkEntryFixture(t,{roots:{bar:[a,b],other:[]},tabFolders:[{id:'f',name:'Folder'}]});
    const d=f.document, bar=d.getElementById('bar');
    const remove=()=>f.button('bar','a','remove');
    d.querySelector('details').open=false;
    remove().focus();
    f.holdReads();
    f.notify();
    a.title='Latest';
    f.notify();
    const paint=async()=>{
      f.reads[1]();await flush();
      assert.deepEqual([...bar.querySelectorAll('b')].map(el=>el.textContent),['Latest',b.title]);
      assert.equal(d.activeElement,remove());
      assert.equal(d.querySelector('details').open,false);
    };
    if(newestFirst)await paint();
    const row=remove();
    f.readFailures[0]();await flush();
    assert.equal(d.querySelectorAll('.dx-error').length,0);
    assert.equal(remove(),row);
    assert.equal(d.activeElement,row);
    if(!newestFirst)await paint();
    assert.equal(f.calls.length,0);
  });

  it(`Bookmarks keeps the newest failure until Try again (newest first: ${newestFirst})`,async t=>{
    const a=bookmarkFixtureRow('a');
    const f=await bookmarkEntryFixture(t,{roots:{bar:[a],other:[]}});
    const bar=f.document.getElementById('bar'), row=bar.firstChild;
    f.holdReads();
    f.notify();f.notify();
    if(!newestFirst){
      f.reads[0]();await flush();
      assert.equal(bar.firstChild,row);
    }
    f.readFailures[1]();await flush();
    const retry=f.document.querySelector('.dx-error button');
    assert.equal(retry.textContent,'Try again');
    retry.focus();
    if(newestFirst){f.reads[0]();await flush();}
    assert.equal(f.document.activeElement,retry);
    assert.match(f.document.querySelector('.dx-error').textContent,/This page could not load.*Owned snapshot unavailable/);
    assert.equal(f.reads.length,2);
    a.title='Recovered';
    retry.click();
    assert.equal(f.reads.length,3);
    f.reads[2]();await flush();
    assert.equal(bar.querySelector('b').textContent,'Recovered');
    assert.equal(f.document.querySelector('.dx-error'),null);
  });
}

it('Bookmarks ignores repeated obsolete errors during a pending removal',async t=>{
  const f=await bookmarkEntryFixture(t,{roots:{bar:[bookmarkFixtureRow('a')],other:[]}});
  const remove=f.button('bar','a','remove');
  remove.focus();remove.click();
  f.holdReads();
  f.notify();f.notify();f.notify();
  for(const fail of f.readFailures.slice(0,2)){
    fail();await flush();
    assert.equal(f.document.activeElement,remove);
    assert.equal(remove.getAttribute('aria-disabled'),'true');
    remove.click();
    assert.equal(f.calls.length,1);
    assert.equal(f.status(),'');
  }
  f.reads[2]();await flush();
  assert.equal(f.button('bar','a','remove').getAttribute('aria-disabled'),'true');
  f.calls[0].reject(Error('Removal failed'));await flush();
  assert.equal(f.status(),'Removal failed');
  assert.equal(f.button('bar','a','remove').hasAttribute('aria-disabled'),false);
});

it('Bookmarks rejects malformed roots',async t=>{
  const f=await bookmarkEntryFixture(t,{roots:{bar:[bookmarkFixtureRow('a')],other:[]}});
  f.holdReads();
  f.notify();
  f.reads[0]({bookmarks:{roots:{bar:[]}}});await flush();
  assert.ok(f.document.querySelector('.dx-error button'));
});

it('Bookmarks ignores replies for a replaced bar',async t=>{
  const f=await bookmarkEntryFixture(t,{roots:{bar:[bookmarkFixtureRow('a')],other:[]}});
  f.holdReads();
  for(const finish of ['reads','readFailures']){
    f.notify();
    const previous=f.document.getElementById('bar'), replacement=previous.cloneNode(false);
    replacement.textContent='Replacement';
    previous.replaceWith(replacement);
    f[finish].at(-1)();await flush();
    assert.equal(replacement.textContent,'Replacement');
  }
});

it('Bookmarks keeps a pending folder edit locked through an obsolete failure',async t=>{
  const f=await bookmarkEntryFixture(t,{roots:{bar:[],other:[]},tabFolders:[{id:'f',name:'Folder'}]});
  const d=f.document, dialog=d.getElementById('folder-editor');
  dialog.showModal=()=>{dialog.open=true;}; // JSDOM lacks modal dialogs.
  d.querySelector('[data-folder] button').click();
  const input=d.getElementById('folder-name'), save=d.getElementById('folder-submit');
  input.value='Draft';
  save.click();
  f.holdReads();
  f.notify();f.notify();
  f.reads[1]();await flush();
  f.readFailures[0]();await flush();
  assert.equal(d.querySelectorAll('.dx-error').length,0);
  assert.equal(d.activeElement,input);
  assert.equal(input.value,'Draft');
  assert.ok(dialog.open&&save.disabled&&d.getElementById('folder-cancel').disabled);
  save.click();
  assert.equal(f.calls.length,1);
  f.calls[0].reject(Error('Edit failed'));await flush();
  assert.equal(d.getElementById('folder-editor-error').textContent,'Edit failed');
  assert.equal(save.disabled,false);
});

it('Bookmarks ignores replies after the window closes',async t=>{
  for(const finish of ['reads','readFailures']){
    const f=await bookmarkEntryFixture(t,{roots:{bar:[bookmarkFixtureRow('a')],other:[]}});
    const bar=f.document.getElementById('bar'), row=bar.firstChild;
    f.holdReads();
    const pending=f.notify();
    const view=f.document.defaultView;
    view.close();
    // JSDOM leaves the DOM connected and does not implement Window.closed.
    Object.defineProperty(view,'closed',{value:true});
    f[finish][0]();await pending;
    assert.equal(bar.firstChild,row);
  }
});

function visibleRetry(d){
  assert.equal(d.querySelectorAll('.dx-error').length,1);
  const buttons=d.querySelectorAll('.dx-error button');
  assert.equal(buttons.length,1);
  const button=buttons[0];
  assert.equal(button.textContent,'Try again');
  assert.ok(!button.disabled&&!button.closest('details,[hidden],.dx-list'));
  return button;
}

it('Bookmarks keeps a folded bar intact across failure, failed retry and recovery',async t=>{
  const a=bookmarkFixtureRow('a'), grouped=bookmarkFixtureRow('g','f');
  const f=await bookmarkEntryFixture(t,{roots:{bar:[grouped,a],other:[]},tabFolders:[{id:'f',root:'bar',name:'Folder'}]});
  const d=f.document, folder=d.querySelector('#bar-folders details'), inside=f.row('bar-folders','g');
  const remove=f.button('bar','a','remove');
  folder.open=false;
  remove.focus();
  f.holdReads();
  f.notify();
  f.readFailures[0]();await flush();
  const first=visibleRetry(d);
  assert.equal(d.activeElement,remove);
  first.focus();first.click();first.click();
  assert.equal(f.reads.length,2);
  assert.match(d.querySelector('.dx-page').textContent,/Refreshing bookmarks/);
  f.readFailures[1]();await flush();
  const second=visibleRetry(d);
  assert.equal(d.activeElement,second);
  assert.equal(folder.open,false);
  assert.ok(inside.isConnected&&remove.isConnected);
  first.click();
  assert.equal(f.reads.length,2);
  a.title='Fresh';
  second.click();
  f.notify();
  f.reads[2]();await flush();
  assert.match(d.querySelector('.dx-page').textContent,/Refreshing bookmarks/);
  assert.ok(remove.isConnected);
  f.reads[3]();await flush();
  assert.equal(d.querySelector('#bar .bookmark-link b').textContent,'Fresh');
  assert.equal(d.querySelector('#bar-folders details').open,false);
  assert.equal(d.activeElement.id,'bookmark-bar-heading');
  assert.doesNotMatch(d.querySelector('.dx-page').textContent,/Refreshing bookmarks|Try again/);
  second.click();
  assert.equal(f.reads.length,4);
});

it('Bookmarks can retry an initial failure with ungrouped legacy rows',async t=>{
  const f=await bookmarkEntryFixture(t,{roots:{bar:[],other:[{url:'https://legacy.test/'}]}},true);
  const d=f.document;
  f.readFailures[0]();await flush();
  assert.equal(d.querySelectorAll('[data-bookmark],.dx-empty').length,0);
  visibleRetry(d).click();
  assert.match(d.querySelector('.dx-page').textContent,/Refreshing bookmarks/);
  f.reads[1]();await flush();
  assert.equal(d.querySelector('#other .bookmark-link b').textContent,'legacy.test');
  assert.equal(d.querySelectorAll('.dx-error').length,0);
});

it('Bookmarks preserves a removal lock and ignores detached retry controls',async t=>{
  const f=await bookmarkEntryFixture(t,{roots:{bar:[bookmarkFixtureRow('a')],other:[]}});
  const d=f.document, remove=f.button('bar','a','remove');
  remove.focus();remove.click();
  f.holdReads();
  f.notify();
  f.readFailures[0]();await flush();
  const old=visibleRetry(d);
  assert.equal(d.activeElement,remove);
  assert.equal(remove.getAttribute('aria-disabled'),'true');
  remove.click();
  assert.equal(f.calls.length,1);
  f.notify();f.notify();
  assert.equal(visibleRetry(d),old);
  f.readFailures[2]();await flush();
  const next=visibleRetry(d);
  old.click();
  f.readFailures[1]();await flush();
  assert.equal(visibleRetry(d),next);
  next.remove();next.click();
  assert.equal(f.reads.length,3);
  f.calls[0].reject(Error('No change'));await flush();
  assert.equal(remove.hasAttribute('aria-disabled'),false);
});

it('Bookmarks discards replies and retry clicks after recovery host replacement',async t=>{
  const f=await bookmarkEntryFixture(t,{roots:{bar:[bookmarkFixtureRow('a')],other:[]}});
  const d=f.document, row=f.row('bar','a');
  f.holdReads();
  f.notify();
  f.readFailures[0]();await flush();
  const retry=visibleRetry(d);
  for(const finish of ['reads','readFailures']){
    f.notify();
    const host=d.getElementById('bookmark-recovery'), replacement=host.cloneNode(false);
    replacement.textContent='Replacement';
    host.replaceWith(replacement);
    f[finish].at(-1)();await flush();
    assert.equal(replacement.textContent,'Replacement');
    assert.ok(row.isConnected);
  }
  retry.click();
  assert.equal(f.reads.length,3);
});

// Two independent owned views share one preference store, as in the real
// browser. Its backend already applies just the keys supplied in the patch.
async function autoplaySharedViews() {
  const state = {...privacySnapshot, autoplayDefault:'allow', autoplayAllowedHosts:[], autoplayBlockedHosts:[]};
  const writes = [];
  async function open(label) {
    const pending = [];
    let hold = false;
    const dom = await startPage('privacy.html', (channel, patch) => {
      if(channel==='dex:popup-site-settings'||channel==='dex:media-site-permissions')return [];
      assert.equal(channel,'dex:privacy-settings');
      if(!patch)return structuredClone(state);
      const own = structuredClone(patch);
      writes.push({label, patch:own});
      const commit = () => structuredClone(Object.assign(state,own));
      if(!hold)return commit();
      return new Promise((resolve,reject)=>pending.push({resolve:(snapshot=commit())=>resolve(snapshot),reject,commit}));
    });
    const d=dom.window.document, $=id=>d.getElementById(id);
    return {dom,$,pending,wait(){hold=true;},resume(){hold=false;},
      save(){$('privacy').dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true}));}};
  }
  return {state,writes,open};
}
const autoplayOnly = patch => Object.fromEntries(Object.entries(patch).filter(([key])=>key.startsWith('autoplay')));

it('a stale second Privacy tab saves only its explicit autoplay edit and leaves the peer default intact', async()=>{
  const f=await autoplaySharedViews();
  const A=await f.open('A'), B=await f.open('B');
  try {
    A.$('autoplay-default').value='block'; A.save(); await flush();
    assert.equal(f.state.autoplayDefault,'block');
    B.$('autoplay-allowed').value='music.fixture.test'; B.save(); await flush();
    assert.equal(f.state.autoplayDefault,'block');
    assert.deepEqual(f.state.autoplayAllowedHosts,['music.fixture.test']);
    assert.deepEqual(f.writes.map(x=>autoplayOnly(x.patch)),[
      {autoplayDefault:'block'}, {autoplayAllowedHosts:['music.fixture.test']},
    ]);
    assert.equal(B.$('autoplay-default').value,'block');
    assert.match(B.$('status').textContent,/Privacy settings saved/);
    // A deliberate edit of the same field still wins on the next Save.
    B.$('autoplay-default').value='allow'; B.save(); await flush();
    assert.equal(f.state.autoplayDefault,'allow');
    assert.deepEqual(autoplayOnly(f.writes.at(-1).patch),{autoplayDefault:'allow'});
    assert.deepEqual(f.state.autoplayAllowedHosts,['music.fixture.test']);
  } finally {A.dom.window.close(); B.dom.window.close();}
});

it('an autoplay change undone before this tab submits does not replace a peer save', async()=>{
  const f=await autoplaySharedViews(), A=await f.open('A'), B=await f.open('B');
  try {
    const changeDefault = (view, value) => {
      const select = view.$('autoplay-default');
      select.value=value;
      select.dispatchEvent(new view.dom.window.Event('change',{bubbles:true}));
    };
    assert.equal(A.$('autoplay-default').value,'allow');
    changeDefault(B,'block'); B.save(); await flush();
    assert.equal(f.state.autoplayDefault,'block');
    assert.equal(A.$('autoplay-default').value,'allow');
    changeDefault(A,'block');
    changeDefault(A,'allow'); // Back to this form's own visible baseline.
    assert.equal(f.writes.length,1,'changes alone do not write');
    A.save(); await flush();
    assert.deepEqual(f.writes.map(x=>autoplayOnly(x.patch)),[{autoplayDefault:'block'},{}]);
    assert.equal(f.state.autoplayDefault,'block');
    assert.equal(A.$('autoplay-default').value,'block');
    assert.match(A.$('status').textContent,/Privacy settings saved/);
  } finally {A.dom.window.close(); B.dom.window.close();}
});

it('explicit autoplay reversion while a save is pending wins and a late reply cannot make it dirty again', async()=>{
  const f=await autoplaySharedViews();
  const A=await f.open('A');
  try {
    A.wait();
    A.$('autoplay-default').value='block'; A.save();
    const earlier = A.pending[0].commit();
    A.$('autoplay-default').value='allow'; A.save();
    const later = A.pending[1].commit();
    A.pending[1].resolve(later); await flush();
    A.pending[0].resolve(earlier); await flush();
    assert.deepEqual(f.writes.map(x=>autoplayOnly(x.patch)),[
      {autoplayDefault:'block'}, {autoplayDefault:'allow'},
    ]);
    assert.equal(f.state.autoplayDefault,'allow');
    assert.equal(A.$('autoplay-default').value,'allow');
    A.resume(); A.save(); await flush();
    assert.deepEqual(autoplayOnly(f.writes.at(-1).patch),{});
  } finally {A.dom.window.close();}
});

it('autoplay save failure preserves the retry draft; an unseen peer value is not an edit', async()=>{
  const f=await autoplaySharedViews(), A=await f.open('A'), B=await f.open('B');
  try {
    A.wait();
    A.$('autoplay-allowed').value='  music.fixture.test  ';
    A.save();
    A.pending[0].reject(Error('Could not save')); await flush();
    assert.equal(A.$('autoplay-allowed').value,'  music.fixture.test  ');
    assert.equal(A.$('status').textContent,'Could not save');
    A.save();
    B.$('autoplay-default').value='block'; B.save(); await flush();
    A.$('autoplay-blocked').value='video.fixture.test';
    A.pending[1].resolve(); await flush();
    assert.equal(A.$('autoplay-default').value,'allow','existing draft protection did not repaint');
    assert.equal(A.$('autoplay-blocked').value,'video.fixture.test');
    assert.match(A.$('status').textContent,/newer edits are still unsaved/);
    A.resume(); A.save(); await flush();
    assert.deepEqual(f.writes.map(x=>autoplayOnly(x.patch)),[
      {autoplayAllowedHosts:['music.fixture.test']}, {autoplayAllowedHosts:['music.fixture.test']},
      {autoplayDefault:'block'}, {autoplayBlockedHosts:['video.fixture.test']},
    ]);
    assert.equal(f.state.autoplayDefault,'block');
    assert.equal(A.$('autoplay-default').value,'block');
    assert.deepEqual(f.state.autoplayAllowedHosts,['music.fixture.test']);
    assert.deepEqual(f.state.autoplayBlockedHosts,['video.fixture.test']);
  } finally {A.dom.window.close(); B.dom.window.close();}
});
