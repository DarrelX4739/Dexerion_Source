'use strict';

// The shipped Sessions renderer with a real model behind a fixture-only
// bridge. No real browser profile, window actions, downloads or network.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {parseArgs} = require('node:util');
const {chromium} = require('playwright');
const model = require('../../code/src/main/saved-sessions');
const root = path.resolve(__dirname,'../../code');
const url = 'https://dex.test/src/renderer/pages/sessions.html';
const args = parseArgs({options:{browser:{type:'string'}, output:{type:'string'}}}).values;
const tab = (title,suffix) => ({title,url:'https://example.test/'+suffix});
const demo = [
  tab('Design review','design'), tab('Prototype notes','prototype'), tab('Release checklist','release'),
  tab('Issue queue','issues'), tab('Documentation','guides'), tab('Accessibility checklist','a11y'),
  tab('Shipping plan','shipping'), tab('Client handoff','handoff'),
];
const ts = Date.UTC(2030,0,2,12,0);
const row = (p,name) => p.locator('.session-toggle').filter({hasText:name});
const status = p => p.locator('#session-feedback');
const active = p => p.evaluate(() => document.activeElement.id);
const snap = (p,name) => args.output && p.screenshot({path:path.join(args.output,name+'.png'),animations:'disabled'});
function holdNext(store, channel) {
  let arrived, resolve;
  const started = new Promise(done => { arrived = done; });
  const released = new Promise(done => { resolve = done; });
  store.held.set(channel, {arrived, released});
  async function wait() {
    let timer;
    try {
      await Promise.race([started, new Promise((_,fail) => {
        timer = setTimeout(() => fail(new Error('Did not receive '+channel)), 5000);
      })]);
    } finally { clearTimeout(timer); }
  }
  return {wait, resolve};
}
async function setup(b,opts){
  const c = await b.newContext({
    viewport:{width:opts.width,height:opts.height},deviceScaleFactor:opts.scale||1,
    hasTouch:!!opts.touch,forcedColors:opts.forced?'active':'none',reducedMotion:'reduce',locale:'en-AU',timezoneId:'UTC'
  });
  const originals = [{id:102,tabs:structuredClone(demo)},{id:103,tabs:[tab('Other window','untouched')]}];
  const store = {rows:[],windows:structuredClone(originals),calls:[],approved:false,nextError:null,held:new Map()};
  const blocked=[];
  await c.route('**/*', async route => {
    const dest = new URL(route.request().url());
    if (dest.hostname !== 'dex.test') { blocked.push(dest.hostname); return route.abort(); }
    const target = path.resolve(root,'.'+dest.pathname);
    if (!target.startsWith(root+path.sep)) return route.abort();
    let data = await fs.readFile(target).catch(()=>null);
    if (!data) return route.fulfill({status:404,body:''});
    const ext = path.extname(target);
    if (ext === '.html' || ext === '.css') data = data.toString().replaceAll('dexerion://assets/','https://dex.test/assets/');
    return route.fulfill({contentType:{'.html':'text/html','.js':'text/javascript','.css':'text/css','.woff2':'font/woff2'}[ext]||'application/octet-stream',body:data});
  });
  await c.exposeBinding('fixtureInvoke', async (_source,channel,...data) => {
    store.calls.push({channel,data});
    const held = store.held.get(channel);
    if (held) {
      store.held.delete(channel);
      held.arrived();
      if (await held.released === false) return {ok:false,code:'io'};
    }
    if (store.nextError === channel) { store.nextError=null; throw Error('fixture failure'); }
    const [id,name] = data;
    switch(channel){
      case 'dex:get-state':return {ui:{theme:opts.theme,accent:'#1f6f6b',fontSize:opts.fontSize}};
      case 'dex:sessions-list':return {ok:true,sessions:model.list(store.rows)};
      case 'dex:sessions-detail':{
        const session=model.detail(store.rows,id);
        return session ? {ok:true,session} : {ok:false,code:'not-found'};
      }
      case 'dex:sessions-save':{
        const r=model.save(store.rows,{name:id,tabs:store.windows[0].tabs,activeIndex:3},ts);
        if(r.ok) store.rows=r.sessions;
        return r.ok ? {ok:true,id:r.session.id} : r;
      }
      case 'dex:sessions-rename':{
        const r=model.rename(store.rows,id,name,ts+1000);
        if(r.ok) store.rows=r.sessions;
        return r.ok ? {ok:true,session:{id:r.session.id,name:r.session.name}} : r;
      }
      case 'dex:confirm':return store.approved;
      case 'dex:sessions-remove':{
        const r=model.remove(store.rows,id);
        if(r.ok) store.rows=r.sessions;
        return r.ok ? {ok:true} : r;
      }
      case 'dex:sessions-restore':{
        const requested = model.restore(store.rows,id);
        if(!requested) return {ok:false,code:'not-found'};
        store.windows.push({id:104,...requested});
        return {ok:true};
      }
      default: return null;
    }
  });
  await c.addInitScript(() => {window.dexerion={invoke:(...args)=>window.fixtureInvoke(...args),on(){}};});
  const page=await c.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  return {c,page,store,blocked,errors,originals};
}
async function validate(b,opts){
  const {c,page:p,store,blocked,errors,originals} = await setup(b,opts);
  const openSave=p.getByRole('button',{name:'Save this workspace',exact:true});
  const saveForm=p.locator('#save-session');
  const name=saveForm.getByRole('textbox',{name:'Session name'});
  const error=p.getByRole('alert').first();
  const calls=channel=>store.calls.filter(x=>x.channel===channel);
  try {
    store.nextError='dex:sessions-list';
    await p.goto(url);
    await p.getByRole('button',{name:'Retry',exact:true}).waitFor();
    assert.equal(await p.getByText('No saved sessions yet').isVisible(),false);
    await p.getByRole('button',{name:'Retry',exact:true}).click();
    await p.getByText('No saved sessions yet').waitFor();
    assert.equal(await saveForm.isVisible(),false);
    assert.equal(calls('dex:sessions-save').length,0);
    if (opts.touch) await openSave.tap(); else await openSave.press('Enter');
    assert.equal(await active(p),'session-name');
    await name.dispatchEvent('keydown',{key:'Escape',isComposing:true,keyCode:229,bubbles:true});
    assert.equal(await saveForm.isVisible(),true);
    await name.press('Escape');
    assert.equal(await saveForm.isVisible(),false);
    assert.equal(await active(p),'save-window');

    // A user action and editable name are compulsory. The fixture returns the
    // real model's no-web-tabs rejection, not an optimistic empty record.
    const good=structuredClone(store.windows[0].tabs);
    store.windows[0].tabs=[{title:'Internal',url:'dexerion://sessions'}];
    await openSave.click();
    await name.fill('Example window');
    await name.press('Enter');
    await error.waitFor();
    assert.match(await error.innerText(),/no eligible websites/);
    assert.equal(store.rows.length,0);
    store.windows[0].tabs=[...good,{title:'Internal',url:'dexerion://sessions'}];
    await name.press('Enter');
    const item=row(p,'Example window');
    await item.waitFor();
    const id=store.rows[0].id;
    assert.equal(store.rows[0].tabs.length,8);
    store.windows[0].tabs=good;
    assert.deepEqual(calls('dex:sessions-save').at(-1).data,['Example window']);
    assert.equal(await item.locator('time').getAttribute('datetime'),'2030-01-02T12:00:00.000Z');
    assert.equal(await item.locator('.session-count').textContent(),'8 tabs');
    assert.equal(await item.getAttribute('aria-expanded'),'false');
    assert.equal(await item.evaluate(el=>el===document.activeElement),true);
    assert.equal(calls('dex:sessions-detail').length,0);

    await item.press('Enter');
    await p.getByRole('button',{name:'Open in new window',exact:true}).waitFor();
    assert.equal(await item.getAttribute('aria-expanded'),'true');
    assert.deepEqual(calls('dex:sessions-detail').at(-1).data,[id]);
    assert.equal(await p.locator('.snapshot-tab').count(),8);
    assert.equal(await p.locator('.snapshot-url').first().textContent(),'https://example.test/design');
    assert.equal(await p.locator('.snapshot-url a').count(),0);
    assert.equal(await p.getByText('Opens first',{exact:true}).count(),1);
    assert.match(await p.locator('.snapshot-tab').nth(3).innerText(),/Issue queue.*Opens first/s);
    assert.equal(await p.getByRole('button',{name:'Open in new window',exact:true}).getAttribute('aria-describedby'),'restore-info-'+id);
    assert.equal(await p.getByText('The other tabs load when you choose them.').isVisible(),true);
    assert.deepEqual(store.windows,originals);
    await snap(p,opts.name+'-inspect');
    const start=p.getByText('Opens first',{exact:true});
    await start.scrollIntoViewIfNeeded();
    await snap(p,opts.name+'-starting-tab');

    // Rename edits only shelf metadata and returns focus to the initiating
    // control. Opening is explicit and the renderer submits no tab contents.
    await p.getByRole('button',{name:'Rename',exact:true}).press('Enter');
    const rename=p.getByRole('textbox',{name:'New session name'});
    assert.equal(await rename.inputValue(),'Example window');
    await rename.fill('Experiment');
    await rename.press('Escape');
    assert.equal(await rename.isVisible(),false);
    assert.equal(calls('dex:sessions-rename').length,0);
    await p.getByRole('button',{name:'Rename',exact:true}).click();
    await rename.fill('Release work');
    await snap(p,opts.name+'-rename');
    await rename.press('Enter');
    await row(p,'Release work').waitFor();
    assert.equal(await status(p).innerText(),'Session renamed.');
    assert.deepEqual(store.rows[0].tabs,demo);
    assert.equal(store.rows[0].createdAt,ts);

    const restore=p.getByRole('button',{name:'Open in new window',exact:true});
    await restore.press('Enter');
    await p.getByText('Session opened in a new window.').waitFor();
    assert.deepEqual(calls('dex:sessions-restore').at(-1).data,[id]);
    assert.deepEqual(store.windows.slice(0,2),originals);
    assert.equal(store.windows[2].activeIndex,3);

    const remove=p.getByRole('button',{name:'Remove',exact:true});
    await remove.press('Enter');
    await p.waitForFunction(()=>document.activeElement.textContent==='Remove');
    assert.equal(calls('dex:sessions-remove').length,0);
    assert.equal(store.rows.length,1);
    assert.match(calls('dex:confirm').at(-1).data[0].message,/Release work.*stay as they are/);
    store.approved=true;
    await remove.press('Enter');
    await p.getByText('Saved session removed.').waitFor();
    assert.equal(await active(p),'save-window');
    assert.equal(store.rows.length,0);
    assert.equal(store.windows.length,3);
    assert.deepEqual(store.windows.slice(0,2),originals);

    // A successful write and a failed read are not interchangeable. Retry
    // must never duplicate the save or keep a deleted record interactive.
    const nSaves=calls('dex:sessions-save').length;
    const nRemoves=calls('dex:sessions-remove').length;
    const retry=p.locator('#retry-list');
    await openSave.click();
    await name.fill('Saved despite list error');
    store.nextError='dex:sessions-list';
    await name.press('Enter');
    await p.getByText('Session saved. Retry to refresh the list.',{exact:true}).waitFor();
    assert.equal(await active(p),'retry-list');
    await retry.press('Enter');
    const recovered=row(p,'Saved despite list error');
    await recovered.waitFor();
    assert.equal(await recovered.evaluate(el=>el===document.activeElement),true);
    assert.equal(calls('dex:sessions-save').length,nSaves+1);
    await recovered.press('Enter');
    await p.getByRole('button',{name:'Remove',exact:true}).waitFor();
    store.nextError='dex:sessions-list';
    await p.getByRole('button',{name:'Remove',exact:true}).press('Enter');
    await p.getByText('Saved session removed. Retry to refresh the list.',{exact:true}).waitFor();
    assert.equal(await recovered.count(),0);
    assert.equal(await active(p),'retry-list');
    await retry.press('Enter');
    await p.getByText('No saved sessions yet').waitFor();
    assert.equal(await active(p),'save-window');
    assert.equal(calls('dex:sessions-remove').length,nRemoves+1);
    const search=p.getByRole('searchbox',{name:'Find a saved session'});
    const sort=p.getByRole('combobox',{name:'Sort saved sessions'});
    assert.equal(await search.count(),0);
    const names=['Writer review','Alpha review','Project planning','Compass notes'];
    for(const [index,name] of names.entries()){
      const added=model.save(store.rows,{name,tabs:demo,activeIndex:1},ts+index*1000);
      assert.equal(added.ok,true);
      store.rows=added.sessions;
    }
    await p.reload();
    await search.waitFor();
    const ordered=()=>p.locator('.session-row:not([hidden]) .session-name').allTextContents();
    assert.deepEqual(await ordered(),[...names].reverse());
    await sort.selectOption('name');
    assert.deepEqual(await ordered(),['Alpha review','Compass notes','Project planning','Writer review']);
    assert.deepEqual(store.rows.map(r=>r.name),[...names].reverse());
    await search.fill('review');
    assert.deepEqual(await ordered(),['Alpha review','Writer review']);
    assert.equal(await p.locator('#session-total').innerText(),'2 of 4 sessions');
    await row(p,'Writer review').press('Enter');
    await p.getByRole('button',{name:'Open in new window',exact:true}).waitFor();
    const detailsRead=calls('dex:sessions-detail').length;
    await search.fill('does not exist');
    await p.getByText('No matching sessions',{exact:true}).waitFor();
    await search.dispatchEvent('keydown',{key:'Escape',isComposing:true,keyCode:229,bubbles:true});
    assert.equal(await search.inputValue(),'does not exist');
    await search.press('Escape');
    assert.equal(await search.inputValue(),'');
    assert.equal(await row(p,'Writer review').getAttribute('aria-expanded'),'true');
    await p.getByRole('button',{name:'Open in new window',exact:true}).waitFor();
    assert.equal(calls('dex:sessions-detail').length,detailsRead);
    await search.fill('review');
    await openSave.click();
    await name.fill('Hidden by search');
    await name.press('Enter');
    await p.getByText('Session saved. Clear the search to see it.',{exact:true}).waitFor();
    assert.equal(await active(p),'session-filter');
    assert.equal(await row(p,'Hidden by search').isVisible(),false);
    await snap(p,opts.name+'-shelf-filter');
    const clean=p.getByRole('button',{name:'Clear saved-session search'});
    await clean.click();
    await row(p,'Hidden by search').waitFor();
    assert.equal(await sort.inputValue(),'name');
    await sort.selectOption('recent');
    assert.equal(await p.locator('.session-row:not([hidden]) .session-name').count(),5);
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    assert.equal(await p.locator('html').getAttribute('data-theme'),opts.theme);
    assert.deepEqual(blocked,[]);
    assert.deepEqual(errors,[]);
    console.log(opts.name+': V05 save/filter/count/inspect; V06 restore/start reasoning, name/removal and post-write read failures passed');
  } finally { await c.close(); }
}
async function validateFormFocus(b,opts) {
  const {c,page:p,store,errors} = await setup(b,opts);
  const filter = p.getByRole('searchbox',{name:'Find a saved session'});
  const panel = p.locator('#save-session');
  const openSave = p.getByRole('button',{name:'Save this workspace',exact:true});
  const targetName = 'Shore review';
  const calls = channel => store.calls.filter(call => call.channel === channel);
  try {
    for (const [i,name] of [targetName,'Field notes','Local history','Rover work'].entries()) {
      const added = model.save(store.rows,{name,tabs:demo,activeIndex:1},ts+i);
      assert.equal(added.ok,true);
      store.rows = added.sessions;
    }
    const id = store.rows.find(item => item.name === targetName).id;
    const savedRow = p.locator('[data-session-id="'+id+'"]');
    await p.goto(url);
    await filter.waitFor();
    // Delayed success and failure must never override newer focus or a
    // caret position in the person's filter. Each action submits only once.
    for (const action of ['save','rename']) {
      for (const ok of [false,true]) {
        const channel = 'dex:sessions-'+action;
        const start = calls(channel).length;
        const savedCount = store.rows.length;
        const form = action === 'save' ? panel : savedRow.locator('.rename-panel');
        if (action === 'save') await openSave.press('Enter');
        else {
          const disclosure = savedRow.locator('.session-toggle');
          if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.press('Enter');
          await savedRow.getByRole('button',{name:'Rename',exact:true}).press('Enter');
        }
        const editor = form.getByRole('textbox');
        const name = action === 'save' ? 'Shore evening review' : 'Shore later review';
        await editor.fill(name);
        const write = holdNext(store,channel);
        await p.keyboard.press('Enter');
        await write.wait();
        await filter.fill('shore');
        await p.keyboard.press('ArrowLeft');
        await p.keyboard.press('ArrowLeft');
        assert.equal(await filter.evaluate(el => el.selectionStart),3);
        write.resolve(ok);
        if (ok) await p.getByText(action === 'save' ? 'Session saved.' : 'Session renamed.',{exact:true}).waitFor();
        else await p.getByText('Dexerion could not update saved sessions.',{exact:true}).waitFor();
        assert.equal(await active(p),'session-filter',opts.name+' '+action+' '+ok);
        assert.equal(await filter.inputValue(),'shore');
        assert.equal(await filter.evaluate(el => el.selectionStart),3);
        assert.equal(calls(channel).length,start+1);
        assert.deepEqual(calls(channel).at(-1).data, action === 'save' ? [name] : [id,name]);
        assert.equal(store.rows.length,savedCount+(action === 'save' && ok ? 1 : 0));
        if (action === 'rename') assert.equal(store.rows.find(item => item.id === id).name,ok ? name : targetName);
        if (action === 'save' && !ok) await snap(p,opts.name+'-save-failure-keeps-filter-focus');
        if (!ok) {
          assert.equal(await editor.inputValue(),name);
          await form.getByRole('button',{name:'Cancel',exact:true}).press('Enter');
        }
        assert.equal(await form.isVisible(),false);
        await filter.fill('');
      }
    }
    // The second await is a real separate read. Another focused row remains
    // that row after DOM re-creation, not the just-saved session or BODY.
    const chosen = row(p,'Field notes');
    const listReply = holdNext(store,'dex:sessions-list');
    const saveCount = calls('dex:sessions-save').length;
    await openSave.press('Enter');
    await panel.getByRole('textbox').fill('New snapshot');
    await p.keyboard.press('Enter');
    await listReply.wait();
    await filter.click();
    for (let i=0;i<8 && !(await chosen.evaluate(el => el === document.activeElement));i++) {
      await p.keyboard.press('Tab');
    }
    assert.equal(await chosen.evaluate(el => el === document.activeElement),true);
    listReply.resolve(true);
    await p.getByText('Session saved.',{exact:true}).waitFor();
    assert.equal(await chosen.evaluate(el => el === document.activeElement),true);
    assert.equal(calls('dex:sessions-save').length,saveCount+1);

    // A newer focus cannot be kept on a row that is legitimately filtered
    // out by the rename. Continue at the existing filter (not at BODY).
    await filter.fill('shore');
    const disclosure = savedRow.locator('.session-toggle');
    await disclosure.press('Enter');
    await savedRow.getByRole('button',{name:'Rename',exact:true}).press('Enter');
    await savedRow.locator('.rename-panel').getByRole('textbox').fill('Evening survey');
    const renameCount = calls('dex:sessions-rename').length;
    const renamed = holdNext(store,'dex:sessions-rename');
    await p.keyboard.press('Enter');
    await renamed.wait();
    await filter.click();
    for (let i=0;i<8 && !(await disclosure.evaluate(el => el === document.activeElement));i++) {
      await p.keyboard.press('Tab');
    }
    assert.equal(await disclosure.evaluate(el => el === document.activeElement),true);
    renamed.resolve(true);
    await p.getByText('Session renamed.',{exact:true}).waitFor();
    assert.equal(await savedRow.isVisible(),false);
    assert.equal(await active(p),'session-filter');
    assert.equal(await filter.inputValue(),'shore');
    assert.equal(calls('dex:sessions-rename').length,renameCount+1);
    assert.deepEqual(errors,[]);
    console.log(opts.name+': six delayed Save/Rename focus paths passed');
  } finally { await c.close(); }
}
async function validateRemoveFocus(b,opts) {
  const {c,page:p,store,errors,blocked} = await setup(b,opts);
  const filter = p.locator('#session-filter');
  const remove = p.getByRole('button',{name:'Remove',exact:true});
  const calls = channel => store.calls.filter(call => call.channel === channel);
  const results = [];
  try {
    // Keep the search tools available even after the confirmed write.
    const names = ['Alpha','Beta','Gamma','Delta','Echo'];
    for (const [i,name] of names.entries()) {
      store.rows = model.save(store.rows,{name,tabs:demo,activeIndex:1},ts-i).sessions;
    }
    const original = store.rows;
    const alphaId = original.find(item=>item.name==='Alpha').id;
    for (const [phase,outcome,target,action] of [
      ['confirm','cancel','session-filter'], ['confirm','success','session-filter'],
      ['write','failure','session-filter'], ['write','success','session-filter'],
      ['read','success','session-filter'], ['read','retry','session-filter'],
      ['read','success','Gamma'], ['read','retry','Gamma'],
      ['write','failure','Remove'], ['read','success','Beta'], ['read','retry','Beta'],
      ['write','failure','BODY'], ['read','success','BODY'],
      ['read','success','Delta','filter'], ['read','retry','Gamma','collapse'],
      ['confirm','cancel','BODY','blur'], ['confirm','cancel','Remove'],
      ['read','success','session-filter','empty'], ['read','retry','retry-list','empty']
    ]) {
      store.rows = original;
      store.calls.length = 0;
      store.approved = outcome !== 'cancel';
      await p.goto(url);
      await row(p,'Alpha').press('Enter');
      if (outcome === 'cancel') {
        await p.evaluate(() => {
          const bridge = window.dexerion;
          const invoke = bridge.invoke;
          bridge.invoke = async (...args) => {
            const reply = await invoke(...args);
            if (args[0] === 'dex:confirm') setTimeout(() => { window.confirmationSettled = true; },0);
            return reply;
          };
        });
      }
      const channel = {confirm:'dex:confirm',write:'dex:sessions-remove',read:'dex:sessions-list'}[phase];
      const gate = holdNext(store,channel);
      await remove.press('Enter');
      await gate.wait();
      if (action === 'blur') {
        await remove.evaluate(el=>el.blur());
      } else if (action === 'collapse') {
        const beta = row(p,'Beta');
        await beta.evaluate(el=>{ el.parentElement.style.visibility='collapse'; });
        // Reduced motion still allows a short visibility transition.
        await beta.waitFor({state:'hidden'});
      } else if (action === 'filter' || action === 'empty') {
        // Change the visible neighbors without moving focus.
        await filter.evaluate((el,value) => {
          el.value=value;
          el.dispatchEvent(new Event('input'));
        },action === 'empty' ? 'absent' : 'del');
      } else if (target === 'session-filter') {
        await filter.fill('a');
        await p.keyboard.press('ArrowLeft');
      } else if (target === 'Gamma') {
        await row(p,'Gamma').focus();
      } else if (target === 'BODY') {
        await p.evaluate(() => {
          document.activeElement.blur();
          window.dispatchEvent(new Event('blur'));
        });
      }
      gate.resolve(outcome !== 'failure' && outcome !== 'retry');
      if (outcome === 'cancel') {
        // Wait a task past the mocked reply before checking focus.
        await p.waitForFunction(() => window.confirmationSettled);
      } else if (outcome === 'failure') {
        await p.getByText('Dexerion could not update saved sessions.',{exact:true}).waitFor();
      } else {
        await p.getByText(outcome === 'retry' ? 'Saved session removed. Retry to refresh the list.'
          : 'Saved session removed.',{exact:true}).waitFor();
        assert.equal(await row(p,'Alpha').count(),0);
      }
      assert.equal(calls('dex:confirm').length,1);
      assert.deepEqual(calls('dex:sessions-remove').map(call=>call.data),store.approved ? [[alphaId]] : []);
      assert.equal(await p.locator('#retry-list').isVisible(),outcome === 'retry');
      if (target === 'session-filter' && !action) {
        assert.equal(await filter.inputValue(),'a');
        assert.equal(await filter.evaluate(el=>el.selectionStart),0);
      }
      const actual = await p.evaluate(() => {
        const el = document.activeElement;
        if (el === document.body) return 'BODY';
        return el.id || el.querySelector('.session-name')?.textContent || el.textContent;
      });
      results.push({phase,outcome,target,actual,action});
    }
    assert.deepEqual(errors,[]);
    assert.deepEqual(blocked,[]);
    assert.deepEqual(results.filter(r=>r.target!==r.actual),[]);

    // The write unlocks the shelf before its read returns. A late read must
    // neither collapse a newer editor nor replace a newer error or its focus.
    for (const ok of [true,false]) {
      store.rows = original;
      store.calls.length = 0;
      await p.goto(url);
      await row(p,'Alpha').press('Enter');
      const read = holdNext(store,'dex:sessions-list');
      await remove.press('Enter');
      await read.wait();
      await row(p,'Gamma').press('Enter');
      await p.getByRole('button',{name:'Rename',exact:true}).press('Enter');
      const editor = p.locator('.rename-panel input:visible');
      await editor.fill('Later draft');
      store.nextError = 'dex:sessions-rename';
      await editor.press('Enter');
      await p.getByText('Could not rename this session.',{exact:true}).waitFor();
      read.resolve(ok);
      await p.locator('#session-list[aria-busy]').waitFor({state:'detached'});
      assert.equal(await editor.evaluate(el=>el===document.activeElement),true);
      assert.equal(await editor.inputValue(),'Later draft');
      assert.equal(await p.locator('#session-error-message').textContent(),'Could not rename this session.');
      assert.equal(await status(p).textContent(),'');
      assert.equal(calls('dex:sessions-remove').length,1);
    }
    assert.deepEqual(errors,[]);
    assert.deepEqual(blocked,[]);
    console.log(opts.name+': '+results.length+' delayed Remove focus paths and two overlapping reads passed');
  } finally { await c.close(); }
}
(async () => {
  if(args.output)await fs.mkdir(args.output,{recursive:true});
  const b = await chromium.launch({chromiumSandbox:true,...(args.browser?{executablePath:args.browser}:{})});
  try {
    for(const opts of [
      {name:'desktop-dark',theme:'dark',width:1024,height:720},
      {name:'desktop-light',theme:'light',width:900,height:620},
      {name:'narrow-touch',theme:'dark',width:390,height:460,scale:1.25,touch:true,fontSize:'large'},
      {name:'short-forced-colors',theme:'dark',width:360,height:300,forced:true,fontSize:'large'}
    ]) {
      await validate(b,opts);
      await validateFormFocus(b,opts);
      await validateRemoveFocus(b,opts);
    }
  } finally { await b.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
