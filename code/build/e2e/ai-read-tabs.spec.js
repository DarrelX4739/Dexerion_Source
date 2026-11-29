'use strict';
const fs = require('node:fs/promises');
const http = require('node:http');
const { once } = require('node:events');
const { test, expect } = require('@playwright/test');
const { launchDexerion } = require('./app');
const { startAiMock } = require('./ai-mock');

test('reads every eligible open tab and only wakes sleeping tabs after an explicit choice', async () => {
  const hits = new Map();
  const server = http.createServer((req,res) => {
    const name = req.url.replace(/^\//,'').toUpperCase();
    if (!/^[A-Z]+$/.test(name)) { res.writeHead(404); return res.end(); }
    hits.set(name,(hits.get(name)||0)+1);
    res.writeHead(200, { 'Content-Type':'text/html', 'Cache-Control':'no-store' });
    res.end('<!doctype html><title>Fixture ' + name + '</title><article><p>MARKER_' + name +
      '</p><p>' + 'A synthetic local source with repeatable facts. '.repeat(180) + '</p></article>');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const mock = await startAiMock({ reply:'Read-tab comparison complete.' });
  let app, profile;
  try {
    const opened = await launchDexerion({ chromiumSandbox:true, aiBase:mock.url, attempts:1 });
    ({app,profile} = opened);
    const {win} = opened;
    const invokeAt = (owner, channel, ...args) => owner.evaluate(
      ([ch,params]) => window.dexerion.invoke(ch,...params), [channel,args]);
    const rpc = (...args) => invokeAt(win,...args);
    const state = () => rpc('dex:get-state');
    const newPage = async name => {
      const id = await rpc('dex:new-tab',base+'/'+name,false);
      await expect.poll(async ()=>{
        const t = (await state()).tabs.find(x=>x.id===id);
        return t?.title === 'Fixture '+name.toUpperCase() && !t.loading;
      }).toBe(true);
      return id;
    };
    await rpc('dex:ai-key-set','nvapi-e2e-read-tabs-key');
    await rpc('dex:ai-open');
    const slept = await newPage('sleep');
    await rpc('dex:new-tab','dexerion://newtab',false);
    await rpc('dex:debloat-set-idle',{ageMs:30*60*1000});
    await rpc('dex:debloat-sweep');
    expect((await state()).tabs.find(t=>t.id===slept)?.sleeping).toBe(true);
    const awake = ['alpha','bravo','charlie','delta'];
    for (const name of awake) await newPage(name);
    const current = await rpc('dex:ai-read-page');
    expect(current.context.text).toContain('MARKER_DELTA');
    expect(current.context.text).not.toContain('MARKER_ALPHA');

    // This real second shell is a different account, not just another tab.
    const account = await rpc('dex:account-create',{name:'Private fixture'});
    const secondEvent = app.waitForEvent('window');
    await rpc('dex:account-switch',account.id);
    const second = await secondEvent;
    await second.waitForURL(u=>u.protocol==='file:'&&u.pathname.endsWith('/shell.html'));
    const tabOther = await invokeAt(second,'dex:new-tab',base+'/private',false);
    await expect.poll(async ()=>(await invokeAt(second,'dex:get-state')).tabs.find(t=>t.id===tabOther)?.title)
      .toBe('Fixture PRIVATE');

    const send = async text => {
      await win.locator('#ai-input').fill(text);
      await win.locator('#ai-input').press('Enter');
    };
    const ask = win.locator('#ai-ask');
    const yes = win.locator('#ai-ask-yes');
    const no = win.locator('#ai-ask-no');
    const panel = win.locator('#ai-messages');
    const evidence = () => mock.requests.map(r=>JSON.stringify(r.body)).filter(r=>r.includes('Excerpts from'));
    await send('Read my tabs');
    await expect(ask).toBeVisible();
    await expect(yes).toHaveText('Wake and read');
    await expect(win.locator('#ai-ask-always')).toBeHidden();
    await no.click();
    await expect(panel).toContainText('All-tabs inspection');
    for (const name of awake) await expect(panel).toContainText('Fixture '+name.toUpperCase());
    await expect(panel).not.toContainText('Fixture PRIVATE');
    expect(hits.get('SLEEP')).toBe(1);
    expect(evidence()).toHaveLength(0);

    await send('Compare my open tabs');
    await expect(yes).toHaveText('Read tabs');
    expect(evidence()).toHaveLength(0);
    await yes.click();
    await expect(yes).toHaveText('Wake and read');
    await no.click();
    await expect(panel).toContainText('Read-tab comparison complete.');
    await expect.poll(()=>evidence().length).toBe(1);
    for (const name of awake) expect(evidence()[0]).toContain('MARKER_'+name.toUpperCase());
    expect(evidence()[0]).not.toContain('MARKER_SLEEP');
    expect(evidence()[0]).not.toContain('MARKER_PRIVATE');
    expect(hits.get('SLEEP')).toBe(1);

    await send('Compare my open tabs again');
    await expect(yes).toHaveText('Read tabs');
    await yes.click();
    await expect(yes).toHaveText('Wake and read');
    await yes.click();
    await expect.poll(()=>evidence().length).toBe(2);
    await expect.poll(()=>hits.get('SLEEP')).toBe(2);
    expect(evidence()[1]).toContain('MARKER_SLEEP');
    expect(evidence()[1]).not.toContain('MARKER_PRIVATE');
    expect((await rpc('dex:ai-caps-get')).agent).toBe(false);
  } finally {
    if (app) await app.close().catch(()=>{});
    if (profile) await fs.rm(profile,{recursive:true,force:true,maxRetries:5});
    await mock.close();
    await new Promise(resolve=>server.close(resolve));
  }
});

test('the full Agent sends tab inventory only from its originating account to a local provider', async () => {
  const primary = 'DEX_FIXTURE_PRIMARY_INVENTORY';
  const secondary = 'DEX_FIXTURE_SAME_ACCOUNT_INVENTORY';
  const alternate = 'DEX_FIXTURE_OTHER_ACCOUNT_INVENTORY';
  const request = 'Inventory the tabs I already have open in this account.';
  const markerByPath = { '/primary':primary, '/secondary':secondary, '/alternate':alternate };
  const server = http.createServer((req, res) => {
    const marker = markerByPath[req.url] || 'Local fixture';
    res.writeHead(200, { 'Content-Type':'text/html', 'Cache-Control':'no-store' });
    res.end('<!doctype html><title>' + marker + '</title><main>' + marker + '</main>');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const mock = await startAiMock({ replyFor: body => {
    if (!body.messages?.some(m => m.role === 'user' && String(m.content).includes(request))) return 'A local fixture.';
    return body.messages.some(m => m.role === 'tool')
      ? {toolCalls:[{name:'done',args:{summary:'Inventory verified.'}}]}
      : {toolCalls:[{name:'list_tabs',args:{}}]};
  }});
  let launched;
  try {
    launched = await launchDexerion({ chromiumSandbox:true, aiBase:mock.url, attempts:1 });
    const {app, win} = launched;
    const call = (owner, channel, ...args) => owner.evaluate(([key, values]) => window.dexerion.invoke(key, ...values), [channel, args]);
    async function fixtureTab(owner, route) {
      await owner.waitForURL(u => u.protocol === 'file:' && u.pathname.endsWith('/shell.html'));
      const id = await call(owner,'dex:new-tab',base+route,false);
      await expect.poll(async () => (await call(owner,'dex:get-state')).tabs.find(t => t.id === id)?.title).toBe(markerByPath[route]);
    }
    await fixtureTab(win, '/primary');
    const own = (await call(win,'dex:get-state')).account.id;
    const sameWindow = app.waitForEvent('window');
    await call(win,'dex:account-switch',own);
    await fixtureTab(await sameWindow, '/secondary');
    const foreign = await call(win,'dex:account-create',{name:'Separate fixture profile'});
    const foreignWindow = app.waitForEvent('window');
    await call(win,'dex:account-switch',foreign.id);
    await fixtureTab(await foreignWindow, '/alternate');

    await call(win,'dex:ai-key-set','nvapi-inventory-fixture');
    await call(win,'dex:ai-agent-set',{agent:true,agentAllowlistOn:false});
    await call(win,'dex:ai-caps-set',{agent:true});
    const result = await call(win,'dex:ai-agent-run',{
      reqId:'inventory-s1-fixture', messages:[{role:'user',text:request}], planFirst:false,
    });
    expect(result.ok).toBe(true);
    const toolResult = mock.requests.flatMap(r => r.body.messages || []).filter(m => m.role === 'tool')
      .map(m => String(m.content || '')).find(text => text.includes(primary));
    expect(toolResult).toContain(secondary);
    expect(toolResult).not.toContain(alternate);
    expect(toolResult).not.toContain('/alternate');
  } finally {
    try { await launched?.app.close(); }
    finally {
      if (launched) await fs.rm(launched.profile,{recursive:true,force:true,maxRetries:5});
      await mock.close();
      server.closeAllConnections();
      await new Promise(resolve=>server.close(resolve));
    }
  }
});
