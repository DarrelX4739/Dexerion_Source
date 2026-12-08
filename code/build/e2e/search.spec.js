'use strict';
// Search With Dexerion AI, end to end against the local mock:
//   - the surface shows difficulty only (no model picker, no model names),
//   - retrieval goes through the structured provider fixture (no SERP tab),
//   - engine/consent results in the fixture are dropped before reading,
//   - the answer is written from pages that were actually read (local article),
//   - the stored sources contain no search/consent host,
//   - the difficulty choice persists per account.

const { test, expect } = require('@playwright/test');
const http = require('node:http');
const { isDeepStrictEqual } = require('node:util');
const { startAiMock } = require('./ai-mock');
const { launchDexerion } = require('./app');
const { trustedViewInput, trustedViewEnter } = require('./trusted-view-input');

test('search reads result pages, cites them, and shows difficulty only', async () => {
  const mock = await startAiMock({});
  const searchBase = mock.url.replace(/\/v1$/, '');
  mock.replyFor = (body) => {
    const blob = Array.isArray(body.messages) ? body.messages.map((m) => String(m.content || '')).join('\n') : '';
    if (/search planner/i.test(blob)) {
      return JSON.stringify({ queries: ['example domain article'] });
    }
    if (/report writer/i.test(blob)) {
      return '```dex-artifact\n' + JSON.stringify({
        kind: 'report',
        title: 'Example Domain Research',
        subtitle: 'What the example domain is for',
        summary: 'The example domain is reserved for documentation examples; it is maintained by IANA.',
        theme: 'clean',
        blocks: [
          { type: 'callout', label: 'Bottom line', text: 'It is a reserved documentation domain [1].' },
          { type: 'heading', text: '1. Overview', level: 2 },
          { type: 'paragraph', text: 'The example domain is set aside for use in examples [1].' },
          { type: 'heading', text: '2. What to do next', level: 2 },
          { type: 'paragraph', text: 'Use it in documentation instead of a real site [1].' },
        ],
        references: [{ title: 'Example Domain', url: 'https://example.com' }],
      }) + '\n```';
    }
    if (/Dexerion AI Search/i.test(blob)) {
      return 'The article explains the example domain [1].';
    }
    return 'ok';
  };
  const { app, win } = await launchDexerion({
    aiBase: mock.url,
    env: { DEX_SEARCH_BASE: searchBase, DEX_SEARCH_ALLOW_PRIVATE: '1' },
  });
  try {
    await win.evaluate(async () => {
      await window.dexerion.invoke('dex:ai-key-set', 'nvapi-e2e-search-key');
    });

    // The surface shows difficulty only: the chip exists, the old model
    // picker is gone, and no model name appears anywhere on the surface.
    await win.evaluate(() => window.dexerion.invoke('dex:aisearch-open'));
    await win.waitForSelector('#ais:not([hidden])', { timeout: 15000 });
    await expect(win.locator('#ais-difficulty')).toBeVisible();
    await expect(win.locator('#ais-difficulty .ais-diff')).toHaveCount(4);
    await expect(win.locator('#ais-model')).toHaveCount(0);
    const surfaceText = await win.evaluate(() => document.querySelector('#ais').innerText);
    expect(surfaceText).not.toMatch(/nemotron|gemma|gpt-oss|lightning/i);

    // Run the search; the mock plans one query and stream-writes the answer.
    await win.fill('#ais-input', 'what is the example domain');
    await win.press('#ais-input', 'Enter');
    await expect(win.locator('#ais-msgs')).toContainText('example domain [1]', { timeout: 60000 });

    // Retrieval went through the structured provider fixture, never a SERP tab.
    expect(mock.fetches.some((u) => u.startsWith('/html/'))).toBe(true);

    // The sources saved with the answer are only pages that were actually
    // read — the engine and consent results from the fixture were dropped.
    const sources = await win.evaluate(async () => {
      const list = await window.dexerion.invoke('dex:ai-chats-list');
      if (!Array.isArray(list) || !list.length) return null;
      const chat = await window.dexerion.invoke('dex:ai-chat-open', list[0].id);
      const last = chat && Array.isArray(chat.messages) ? chat.messages[chat.messages.length - 1] : null;
      return last && last.search ? last.search.sources : null;
    });
    expect(Array.isArray(sources)).toBe(true);
    expect(sources.length).toBeGreaterThanOrEqual(1);
    for (const source of sources) {
      expect(String(source.url)).toContain('127.0.0.1');
      expect(String(source.url)).not.toMatch(/google|consent|yahoo/i);
    }

    // The grounded findings can be turned into a finished report. The action
    // uses the same report writer and lands in the same document viewer.
    await expect(win.locator('#ais-msgs .ais-to-report')).toHaveCount(1);
    await win.click('#ais-msgs .ais-to-report');
    await expect(win.locator('#ais-msgs .ais-to-report')).toHaveText(/View report/, { timeout: 60000 });
    const report = await win.evaluate(async () => {
      const list = await window.dexerion.invoke('dex:ai-chats-list');
      for (const item of list) {
        const chat = await window.dexerion.invoke('dex:ai-chat-open', item.id);
        const found = (chat.messages || []).find((m) => m && m.artifact && m.artifact.kind === 'report');
        if (found) return found.artifact;
      }
      return null;
    });
    expect(report).not.toBeNull();
    expect(String(report.title)).toContain('Example Domain');
    expect(Array.isArray(report.blocks) && report.blocks.length).toBeGreaterThanOrEqual(3);

    // The chip persists the tier (the scout owns the model; nothing else).
    await win.click('#ais-difficulty .ais-diff[data-tier="high"]');
    await expect(win.locator('#ais-difficulty .ais-diff[data-tier="high"]')).toHaveClass(/on/);
    const saved = await win.evaluate(() => window.dexerion.invoke('dex:ai-difficulty-get'));
    expect(saved.difficulty).toBe('high');
  } finally {
    await app.close().catch(() => {});
    await mock.close();
  }
});

// Measure actual rasterized strokes, not only the declared SVG color:
// narrow antialiased glyphs can have no 3:1 pixels even with a dark CSS ink.
async function expectVisibleSearchGlyph(button) {
  const png=await button.screenshot({animations:'disabled'});
  const measured=await button.evaluate(async (el, encoded)=>{
    const bitmap=await createImageBitmap(new Blob([Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))],{type:'image/png'}));
    const cvs=document.createElement('canvas');cvs.width=bitmap.width;cvs.height=bitmap.height;
    const ctx=cvs.getContext('2d');ctx.drawImage(bitmap,0,0);bitmap.close();
    const {width,height}=el.getBoundingClientRect(), scale=cvs.width/width;
    const data=ctx.getImageData(0,0,cvs.width,cvs.height).data;
    const rgb=(x,y)=>{const i=(y*cvs.width+x)*4;return (data[i]<<16)|(data[i+1]<<8)|data[i+2];};
    const lum=rgb=>{const f=v=>(v/=255)<=.04045?v/12.92:((v+.055)/1.055)**2.4;
      return .2126*f(rgb>>16)+.7152*f((rgb>>8)&255)+.0722*f(rgb&255);};
    const insets=Math.ceil(4*scale),hist=new Map();
    for(let y=insets;y<cvs.height-insets;y++)for(let x=insets;x<cvs.width-insets;x++){
      const color=rgb(x,y);hist.set(color,(hist.get(color)||0)+1);
    }
    const bg=lum([...hist].sort((a,b)=>b[1]-a[1])[0][0]);
    let xmin=Infinity,ymin=Infinity,xmax=-1,ymax=-1;
    for(let y=insets;y<cvs.height-insets;y++)for(let x=insets;x<cvs.width-insets;x++){
      const fg=lum(rgb(x,y));if((Math.max(bg,fg)+.05)/(Math.min(bg,fg)+.05)<3) continue;
      xmin=Math.min(xmin,x);xmax=Math.max(xmax,x);ymin=Math.min(ymin,y);ymax=Math.max(ymax,y);
    }
    return {width,height,inkWidth:xmax<0?0:(xmax-xmin+1)/scale,inkHeight:ymax<0?0:(ymax-ymin+1)/scale};
  },png.toString('base64'));
  expect(measured.width).toBe(30);expect(measured.height).toBe(30);
  expect(measured.inkWidth).toBeGreaterThanOrEqual(8);
  expect(measured.inkHeight).toBeGreaterThanOrEqual(8);
}

test('AI Search stays beside the full tab rail and below the address bar', async ({}, info) => {
  const fixture=http.createServer((req,res)=>{
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
    res.end('<!doctype html><title>Local Search layout fixture</title>'+
      '<input id="draft"><button id="marker">Verify page</button><output id="receipt"></output>'+
      '<script>marker.addEventListener("keydown",e=>{if(e.isTrusted&&e.key==="Enter")receipt.textContent="trusted";});</script>');
  });
  await new Promise((resolve,reject)=>{
    fixture.once('error',reject);
    fixture.listen(0,'127.0.0.1',resolve);
  });
  const url='http://127.0.0.1:'+fixture.address().port+'/search-layout';
  let run, mock;
  try {
    // This is the configured-provider UI, not the separate no-key connect card.
    mock=await startAiMock({});
    run=await launchDexerion({attempts:1,aiBase:mock.url});
    const { app, win }=run;
    const rpc=(name,...args)=>win.evaluate(([key,params])=>window.dexerion.invoke(key,...params),[name,args]);
    const rail=win.locator('#tabstrip'), panel=win.locator('#ais'), input=panel.locator('#ais-input');
    const readGeometry=()=>win.evaluate(()=>{
      const box=selector=>document.querySelector(selector).getBoundingClientRect().toJSON();
      const side=box('#tabstrip'), toolbar=box('#toolbar'), pane=box('#ais');
      const hitsRail=Boolean(document.elementFromPoint(side.x+side.width/2,
        Math.min(side.bottom-4,toolbar.bottom+48))?.closest('#tabstrip'));
      return {side,toolbar,pane,hitsRail,width:innerWidth,height:innerHeight};
    });
    const readPage=(script,sendEnter=false)=>app.evaluate(({BrowserWindow},[url,js,enter])=>{
      const view=BrowserWindow.getAllWindows().flatMap(w=>w.contentView.children).find(v=>
        v.getVisible() && v.webContents && !v.webContents.isDestroyed() && v.webContents.getURL()===url);
      if(!view) return null;
      const wc=view.webContents;
      const focused=wc.isFocused();
      if(enter && focused) {
        wc.sendInputEvent({type:'keyDown',keyCode:'Enter'});
        wc.sendInputEvent({type:'keyUp',keyCode:'Enter'});
      }
      return wc.executeJavaScript(js).then(value=>({id:wc.id,focused,value}));
    },[url,script,sendEnter]);
    const native=await app.browserWindow(win);
    await rpc('dex:ai-key-set','nvapi-e2e-search-layout-fixture');
    await expect.poll(async()=>Boolean((await rpc('dex:ai-status'))?.hasKey)).toBe(true);
    await expect.poll(async()=>Boolean((await rpc('dex:get-state'))?.active)).toBe(true);
    await rpc('dex:new-tab',url,false);
    await expect.poll(async()=>(await readPage('document.readyState'))?.value).toBe('complete');
    for(const layout of [
      {theme:'dark',mode:'compact',size:[1280,760]},
      {theme:'light',mode:'expanded',size:[680,440]},
    ]) {
      await native.evaluate((w,size)=>w.setSize(...size),layout.size);
      await rpc('dex:settings-save',{theme:layout.theme});
      await expect(win.locator(':root')).toHaveAttribute('data-theme',layout.theme);
      const expanded=layout.mode==='expanded';
      expect(await win.evaluate(mode=>window.DexSidebarRailSettings.apply({railMode:mode,railWidth:240,
        railAnimate:false}),layout.mode)).toBe(true);
      await expect(rail).toHaveClass(expanded?/rail-open/:/rail-collapsed/);
      const original=await readPage(`document.querySelector('#draft').value='keep this draft';
        document.querySelector('#receipt').textContent='';
        document.querySelector('#marker').focus(); true`);
      expect(original?.value).toBe(true);
      await rpc('dex:aisearch-open');
      await expect(panel.locator('#ais-connect')).toBeHidden();
      await expect(input).toBeVisible();
      await expect(input).toBeFocused();
      for (const label of ['New chat','Close'])
        await expectVisibleSearchGlyph(panel.getByRole('button',{name:label,exact:true}));
      const geometry=await readGeometry();
      await info.attach('ai-search-geometry-'+layout.mode,{body:JSON.stringify(geometry),contentType:'application/json'});
      // Capture the exact shell and panel together, even if the old bug crops the rail.
      await win.screenshot({path:info.outputPath('appearance-ai-search-'+layout.theme+'-'+layout.mode+'.png'),
        animations:'disabled'});
      expect(Math.abs(geometry.pane.left-geometry.side.right)).toBeLessThanOrEqual(1);
      expect(geometry.pane.top).toBeGreaterThanOrEqual(geometry.toolbar.bottom-1);
      expect(geometry.hitsRail).toBe(true);
      expect(Math.abs(geometry.pane.right-geometry.width)).toBeLessThanOrEqual(1);
      for (const mode of ['Chat','Search']) {
        const tab=panel.getByRole('tab',{name:mode,exact:true});
        await tab.click();
        await expect(tab).toHaveAttribute('aria-selected','true');
        await expect(input).toBeFocused();
        for(const selector of ['.ais-top-actions','#ais-send','#ais-input']) {
          const within=await panel.locator(selector).evaluate(el=>{
            const child=el.getBoundingClientRect(), host=el.closest('#ais').getBoundingClientRect();
            return child.width>0 && child.height>0 && child.left>=host.left && child.right<=host.right &&
              child.top>=host.top && child.bottom<=host.bottom;
          });
          expect(within,selector).toBe(true);
        }
      }
      await input.press('Escape');
      await expect(panel).toBeHidden();
      await expect(rail).toHaveClass(expanded?/rail-open/:/rail-collapsed/);
      await expect.poll(()=>readPage(`document.querySelector('#draft').value`))
        .toEqual({id:original.id,focused:true,value:'keep this draft'});
      await readPage('true',true);
      await expect.poll(async()=>(await readPage(`document.querySelector('#receipt').textContent`))?.value)
        .toBe('trusted');
      await rpc('dex:aisearch-open');
      await input.fill('unsent search fixture');
      await panel.getByRole('button',{name:'New chat',exact:true}).press('Enter');
      await expect(input).toHaveValue('');
      await expect(input).toBeFocused();
      await panel.getByRole('button',{name:'Close',exact:true}).press('Space');
      await expect(panel).toBeHidden();
      await expect.poll(()=>readPage(`document.querySelector('#draft').value`))
        .toEqual({id:original.id,focused:true,value:'keep this draft'});
    }
  } finally {
    if (run) await run.app.close().catch(()=>{});
    if (mock) await mock.close();
    await new Promise(resolve=>fixture.close(resolve));
  }
});

test('visible tab and address controls act on the expected page while AI Search is open', async ({}, info) => {
  const paths = ['/original', '/rail-destination', '/typed-destination'];
  const hits = new Map();
  const fixture = http.createServer((req, res) => {
    if (!paths.includes(req.url)) { res.writeHead(404); res.end(); return; }
    hits.set(req.url, (hits.get(req.url) || 0) + 1);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('<!doctype html><title>Search navigation fixture</title><input id="page-draft"><output id="receipt"></output>' +
      '<script>document.addEventListener("keydown",e=>{if(e.isTrusted&&e.key==="Enter")document.querySelector("#receipt").textContent="trusted";});</script>');
  });
  await new Promise((resolve, reject) => {
    fixture.once('error', reject);
    fixture.listen(0, '127.0.0.1', resolve);
  });
  const urls = paths.map(path => 'http://127.0.0.1:' + fixture.address().port + path);
  const [original, railDestination, typedDestination] = urls;
  let run, mock;
  try {
    mock = await startAiMock({});
    run = await launchDexerion({ attempts: 1, aiBase: mock.url });
    const { app, win } = run;
    const rpc = (name, ...args) => win.evaluate(([key, params]) => window.dexerion.invoke(key, ...params), [name, args]);
    const active = async () => (await rpc('dex:get-state')).active;
    const printPage = (url, edit = null, enter = false) => app.evaluate(async ({ BrowserWindow }, [address, value, key]) => {
      for (const view of BrowserWindow.getAllWindows().flatMap(w => w.contentView.children)) {
        const wc = view.webContents;
        if (!wc || wc.isDestroyed() || wc.getURL() !== address || !view.getVisible()) continue;
        const bounds = view.getBounds();
        if (!bounds.width || !bounds.height) continue;
        const focused = wc.isFocused();
        if (key && focused) {
          wc.sendInputEvent({type:'keyDown',keyCode:'Enter'});
          wc.sendInputEvent({type:'keyUp',keyCode:'Enter'});
        }
        const page = await wc.executeJavaScript(value === null
          ? '({draft:document.querySelector("#page-draft")?.value??null,receipt:document.querySelector("#receipt")?.textContent??null})'
          : '({draft:document.querySelector("#page-draft").value=' + JSON.stringify(value) + ',receipt:""})');
        return { id: wc.id, focused, ...page };
      }
      return null;
    }, [url, edit, enter]);
    await rpc('dex:ai-key-set', 'nvapi-e2e-search-controls-fixture');
    await expect.poll(async () => Boolean((await rpc('dex:ai-status'))?.hasKey)).toBe(true);
    const target = await rpc('dex:new-tab', railDestination, false);
    await expect.poll(async () => (await printPage(railDestination))?.draft).toBe('');
    const start = await rpc('dex:new-tab', original, false);
    await expect.poll(async () => (await printPage(original))?.draft).toBe('');
    const source = await printPage(original, 'keep this page draft');
    const panel = win.locator('#ais'), composer = panel.locator('#ais-input');
    const tabButton = id => win.locator('.tab[data-tab-id="' + id + '"] .tab-select');
    const openSearch = async () => {
      await rpc('dex:aisearch-open');
      await expect(composer).toBeVisible();
      await expect(composer).toBeFocused();
    };
    const returnToPage = async (operation, url) => {
      // Ordinary browser navigation must reveal its destination; do not use
      // Escape or manually focus the page to make the assertion pass.
      await expect(panel).toBeHidden();
      await expect.poll(async () => {
        const page = await printPage(url);
        return [page?.draft, page?.focused];
      }).toEqual(['', true]);
      await printPage(url, null, true);
      await expect.poll(async () => (await printPage(url))?.receipt).toBe('trusted');
      const receipt = { operation, searchStillOpen: false, destinationVisible: true, focusedInput: true };
      await info.attach('search-control-' + operation, {body:JSON.stringify(receipt), contentType:'application/json'});
      console.log('[search-control] ' + JSON.stringify(receipt));
    };
    await openSearch();
    await composer.fill('keep this Search draft');
    const session = await win.evaluate(() => window.dexAiSearch.navigationSession());
    expect(Number.isSafeInteger(session)).toBe(true);
    const rejected = await rpc('dex:navigate', start, '!find stale fixture', {
      source: 'keyword', revision: -1, searchSession: session,
    });
    expect(rejected?.error).toMatch(/shortcut changed/i);
    await rpc('dex:activate-tab', 'invalid-fixture-tab', session);
    await expect(panel).toBeVisible();
    await expect(composer).toHaveValue('keep this Search draft');
    expect(await active()).toBe(start);
    expect(hits.get('/typed-destination') || 0).toBe(0);
    await tabButton(target).click();
    await expect.poll(active).toBe(target);
    await returnToPage('rail', railDestination);
    await openSearch();
    await expect(composer).toHaveValue('keep this Search draft');
    const address = win.locator('#omnibox');
    await address.click();
    await address.fill(typedDestination);
    await expect(panel).toBeVisible();
    await address.press('Enter');
    await expect.poll(async () => (await rpc('dex:get-state')).tabs.find(tab => tab.id === target)?.url)
      .toBe(typedDestination);
    await returnToPage('address', typedDestination);
    expect(hits.get('/typed-destination')).toBe(1);
    await tabButton(start).click();
    await expect.poll(active).toBe(start);
    await expect.poll(async () => {
      const page = await printPage(original);
      return [page?.id, page?.draft];
    }).toEqual([source.id, source.draft]);
    await openSearch();
    await expect(composer).toHaveValue('keep this Search draft');
    await composer.press('Escape');
    await expect(panel).toBeHidden();
  } finally {
    if (run) await run.app.close().catch(() => {});
    if (mock) await mock.close();
    await new Promise(resolve => fixture.close(resolve));
  }
});

// Only exact, wholly known fixture POSTs can be classified as auxiliary
// traffic. Their user messages are not normal Chat messages.
const heldChatCompletionsPath = '/v1/chat/completions';
const heldChatMemorySystem = 'You maintain persistent memory for a browser assistant. '
  + 'From the conversation below, list durable facts about the USER '
  + '(name, preferences, work, projects, goals, constraints). Ignore '
  + 'one-off questions, chit-chat, and anything already listed under '
  + 'CURRENT MEMORY. Reply with ONLY these line shapes, nothing else:\n'
  + '- <new fact, one short sentence>\n'
  + 'FORGET: <an existing fact the user just contradicted or retracted>\n'
  + 'If there is nothing worth keeping, reply with exactly: NONE';

function matchesHeldChatFixturePost({ url, body }, maxTokens, messages) {
  return url === heldChatCompletionsPath && typeof body?.model === 'string' && body.model.length > 0 &&
    isDeepStrictEqual(body, { model: body.model, stream: false, temperature: 0, max_tokens: maxTokens, messages });
}

function isHeldChatWarmup(request) {
  return matchesHeldChatFixturePost(request, 1, [{ role: 'system', content: '' }, { role: 'user', content: 'hi' }]);
}

function isHeldChatMemory(request, draft, reply) {
  return matchesHeldChatFixturePost(request, 256, [
    { role: 'system', content: heldChatMemorySystem },
    { role: 'user', content: 'CURRENT MEMORY:\n(empty)\n\nCONVERSATION:\nUser: ' + draft + '\nAssistant: ' + reply },
  ]);
}

function observeOwnedSearchChat({ BrowserWindow, ipcMain }, { ownerId, shellUrl }) {
  const channel = 'dex:ai-send', handlers = ipcMain._invokeHandlers;
  const original = handlers?.get(channel), owner = BrowserWindow.fromId(ownerId);
  if (!owner || owner.isDestroyed() || !owner.isVisible() || typeof original !== 'function')
    throw new Error('No owned Search Chat fixture');
  const wc = owner.webContents, frame = wc.mainFrame, token = frame.frameToken;
  const sameShell = () => !owner.isDestroyed() && !wc.isDestroyed() && owner.webContents === wc &&
    wc.getURL() === shellUrl && wc.mainFrame === frame && wc.mainFrame.frameToken === token;
  if (!sameShell() || !/^file:\/\//.test(shellUrl) || !/\/renderer\/shell\.html$/.test(new URL(shellUrl).pathname))
    throw new Error('Expected the exact owned shell document');
  const sent = [];
  function wrapped(event, ...args) {
    if (event.sender === wc && event.senderFrame === frame && sameShell()) {
      const value = args[0];
      sent.push({ reqId: value?.reqId, chatId: value?.chatId, messages: Array.isArray(value?.messages) ?
        value.messages.map(row => ({ role: row?.role, text: row?.text })) : null });
    }
    return Reflect.apply(original, this, [event, ...args]);
  }
  handlers.set(channel, wrapped);
  return {
    reads() {
      if (!sameShell() || handlers.get(channel) !== wrapped) throw new Error('Owned Search Chat listener changed');
      return sent;
    },
    restore() {
      if (handlers.get(channel) !== wrapped) throw new Error('Owned Search Chat listener no longer owns its hook');
      handlers.set(channel, original);
    },
  };
}

test('holding Enter to reopen Chat from New Tab does not send its retained draft', async ({}, info) => {
  const draft = 'Keep this owned Chat draft until the next deliberate Enter.';
  const reply = 'Owned held-Enter reply.';
  const mock = await startAiMock({ reply, replyFor: body =>
    isHeldChatMemory({ url: heldChatCompletionsPath, body }, draft, reply) ? 'NONE' : null,
  });
  const nonWarmup = () => mock.requests.filter(request => !isHeldChatWarmup(request));
  let run, session, observer, release = false;
  const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
  const up = () => session.send('Input.dispatchKeyEvent', { ...key, type: 'keyUp' });
  try {
    run = await launchDexerion({ aiBase: mock.url, attempts: 2 });
    const { app, win } = run;
    const rpc = (channel, ...args) => win.evaluate(([name, values]) => window.dexerion.invoke(name, ...values), [channel, args]);
    const chats = async () => (await rpc('dex:ai-chats-list')).map(row => row.id).sort();
    const native = await app.browserWindow(win);
    const ownerId = await native.evaluate(owner => { owner.setContentSize(620, 640); return owner.id; });
    const shellUrl = win.url();
    await expect.poll(() => native.evaluate(owner => owner.getContentBounds().width)).toBe(620);
    await rpc('dex:ai-key-set', 'nvapi-e2e-search-held-enter-fixture');
    await expect.poll(async () => Boolean((await rpc('dex:ai-status'))?.hasKey)).toBe(true);
    const id = await rpc('dex:new-tab', 'dexerion://newtab', false);
    await expect.poll(async () => (await rpc('dex:get-state')).active).toBe(id);

    const launcherState = () => app.evaluate(async ({ BrowserWindow }, ownerId) => {
      const owner = BrowserWindow.fromId(ownerId);
      if (!owner || owner.isDestroyed() || !owner.isVisible()) return null;
      const choices = owner.contentView.children.filter(view => view.getVisible() && view.webContents &&
        !view.webContents.isDestroyed() && /^dexerion:\/\/newtab\/?$/.test(view.webContents.getURL()) &&
        view.getBounds().width > 0 && view.getBounds().height > 0);
      if (choices.length !== 1) return null;
      const view = choices[0], wc = view.webContents;
      const state = await wc.executeJavaScript('(() => {' +
        'const b=document.getElementById("ai-btn");' +
        'return {ready:Boolean(b&&b.getClientRects().length&&!b.disabled)&&document.visibilityState==="visible",' +
        'focused:document.hasFocus()&&document.activeElement===b};})()');
      return { ...state, url: wc.getURL(), view: wc.id, frame: wc.mainFrame.frameToken };
    }, ownerId);
    let initial;
    await expect.poll(async () => Boolean((initial = await launcherState())?.ready)).toBe(true);
    observer = await app.evaluateHandle(observeOwnedSearchChat, { ownerId, shellUrl });
    const sends = () => observer.evaluate(trace => trace.reads());

    // Establish the normal mouse-opened Chat draft; only the reopening below
    // uses held Enter. Both gestures go through the real New Tab launcher.
    await app.evaluate(trustedViewInput, { url: initial.url, click: '#ai-btn' });
    const panel = win.locator('#ais'), composer = panel.locator('#ais-input');
    await expect(composer).toBeVisible();
    await panel.getByRole('tab', { name: 'Chat', exact: true }).click();
    await composer.fill(draft);
    const opening = () => win.evaluate(() => window.dexAiSearch.navigationSession());
    const firstSession = await opening();
    expect(Number.isSafeInteger(firstSession)).toBe(true);
    const beforeChats = await chats();
    expect(await sends()).toEqual([]);
    expect(nonWarmup()).toEqual([]);

    await composer.press('Escape');
    await expect(panel).toBeHidden();
    // A focus repair here would hide regressions. Require the real returning
    // window, attached child, document and launcher to be ready on their own.
    await expect.poll(launcherState).toEqual({ ...initial, focused: true });
    session = await win.context().newCDPSession(win);
    release = true;
    await app.evaluate(trustedViewEnter, { url: initial.url, phase: 'down' });

    await expect(composer).toBeVisible();
    await expect(composer).toBeFocused();
    const reopened = await opening();
    expect(Number.isSafeInteger(reopened) && reopened > firstSession).toBe(true);
    await expect(panel.getByRole('tab', { name: 'Chat', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(composer).toHaveValue(draft);
    expect(await native.evaluate((owner, url) => !owner.isDestroyed() && owner.isVisible() &&
      owner.webContents.getURL() === url, shellUrl)).toBe(true);
    expect(await composer.evaluate(input => document.hasFocus() && document.visibilityState === 'visible' &&
      document.activeElement === input)).toBe(true);
    await win.evaluate(() => {
      const input = document.getElementById('ais-input');
      const controller = new AbortController(), events = [];
      window.__dexSearchHeldEnterFixture = { controller, events };
      for (const type of ['keydown', 'keyup']) document.addEventListener(type, event => {
        if (event.key === 'Enter' && events.length < 8) {
          events.push([type, event.target === input, event.isTrusted, event.repeat]);
        }
      }, { capture: true, signal: controller.signal });
    });
    const down = (autoRepeat = false) => session.send('Input.dispatchKeyEvent', {
      ...key, type: 'keyDown', text: '\r', unmodifiedText: '\r', autoRepeat,
    });
    const seen = () => win.evaluate(() => window.__dexSearchHeldEnterFixture.events);
    const repeated = ['keydown', true, true, true], keyup = ['keyup', true, true, false];

    // Test-only Chromium input to this exact shell, not an OS key. No locator
    // focusing is performed between launcher keydown and composer delivery.
    await down(true);
    await down(true);
    await expect.poll(seen).toEqual([repeated, repeated]);
    await expect(composer).toHaveValue(draft);
    expect(await chats()).toEqual(beforeChats);
    expect(await sends()).toEqual([]);
    expect(nonWarmup()).toEqual([]);

    await up();
    release = false;
    await expect.poll(seen).toEqual([repeated, repeated, keyup]);
    await expect(composer).toHaveValue(draft);
    expect(await sends()).toEqual([]);
    expect(nonWarmup()).toEqual([]);
    release = true;
    await down();
    await up();
    release = false;
    await expect.poll(seen).toEqual([repeated, repeated, keyup, ['keydown', true, true, false], keyup]);
    await expect(composer).toHaveValue('');
    await expect(panel.locator('#ais-msgs')).toContainText(reply);
    const afterChats = await chats();
    const freshChats = afterChats.filter(id => !beforeChats.includes(id));
    expect(freshChats).toHaveLength(1);
    const [chatId] = freshChats;
    expect(afterChats).toEqual([...beforeChats, chatId].sort());
    const user = { role: 'user', text: draft };
    await expect.poll(async () => (await rpc('dex:ai-chat-open', chatId)).messages.map(({ role, text }) => ({ role, text })))
      .toEqual([user, { role: 'model', text: reply }]);
    // The real successful turn schedules one separate automatic-memory POST.
    // Count neither that nor an exact startup warm-up as a second Chat send;
    // reject every unexpected request and every additional shell send IPC.
    await expect.poll(() => nonWarmup().length).toBeGreaterThanOrEqual(2);
    const sent = nonWarmup();
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ url: heldChatCompletionsPath, body: {
      stream: true, temperature: 0.7, max_tokens: expect.any(Number), stream_options: { include_usage: true },
      messages: [{ role: 'system', content: expect.stringMatching(/\S/) }, { role: 'user', content: draft }],
    } });
    expect(sent[0].body.max_tokens).toBeGreaterThan(1);
    expect(isHeldChatMemory(sent[1], draft, reply)).toBe(true);
    expect(await sends()).toEqual([{ reqId: expect.stringMatching(/^aischat-[a-z0-9]+$/), chatId, messages: [user] }]);
    await info.attach('search-retained-draft-held-enter', {
      contentType: 'application/json',
      body: JSON.stringify({ input: 'Chromium CDP', repeatAtComposer: 2, untouchedDraft: true,
        providerRequestsDuringHold: 0, providerRequestsAfterNewGesture: 1, backgroundMemoryRequestsAfterNewGesture: 1,
        shellSendIpcDuringHold: 0, shellSendIpcAfterNewGesture: 1, events: await seen() }),
    });
  } finally {
    try {
      if (session && release) await up().catch(() => {});
      if (session) await session.detach().catch(() => {});
      if (observer) {
        try { await observer.evaluate(trace => trace.restore()); }
        finally { await observer.dispose(); }
      }
    } finally {
      if (run) {
        await run.win.evaluate(() => {
          window.__dexSearchHeldEnterFixture?.controller.abort();
          delete window.__dexSearchHeldEnterFixture;
        }).catch(() => {});
        await run.app.close().catch(() => {});
      }
      await mock.close();
    }
  }
});
