'use strict';
const { test, expect } = require('@playwright/test');
const settingsChoiceReady = require('./settings-choice-ready');
const settingsSection = require('./settings-section');
const fs = require('node:fs/promises');
const { launchDexerion } = require('./app');
const { optionsEval, clickOption } = require('./options-menu-fixture');

test('Settings exposes the library and privacy destinations removed from Options', async () => {
  const { app, win, profile } = await launchDexerion({ attempts:1, chromiumSandbox:true });
  let owner;
  try {
    owner = await app.browserWindow(win);
    const menu = win.getByRole('button', { name:'Open menu' });
    const active = () => win.evaluate(async () => {
      const state=await window.dexerion.invoke('dex:get-state');
      return state.tabs.find(tab=>tab.id===state.active)?.url;
    });
    const locations = [
      ['library-tools','dexerion://bookmarks'], ['library-tools','dexerion://reading'],
      ['library-tools','dexerion://recently-closed'], ['library-tools','dexerion://sessions'],
      ['library-tools','dexerion://task-references'], ['privacy','dexerion://privacy'],
    ];
    async function readSettings(expression, click = false) {
      return owner.evaluate(async (window, [expression, click]) => {
        const view=window.contentView.children.find(view=>view.getVisible() && /^dexerion:\/\/settings(?:[/?#]|$)/.test(view.webContents?.getURL() || ''));
        if(!view || view.webContents.isLoadingMainFrame())return null;
        const wc=view.webContents, result=await wc.executeJavaScript(expression);
        if(!click || !result)return result;
        window.focus();wc.focus();
        for(const type of ['mouseDown','mouseUp']) await wc.sendInputEvent({type,button:'left',clickCount:1,...result});
        return true;
      },[expression,click]);
    }
    const section = (id,url) => `(async () => {
      const nav=document.querySelector(${JSON.stringify(settingsSection(id))});
      if(!nav)return false;
      const details=nav.closest('details');
      if(!details.open)details.querySelector('summary').click();
      nav.click();
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const link=document.querySelector(${JSON.stringify('#'+id+' a[href="'+url+'"]')});
      if(!link)return false;
      link.scrollIntoView({block:'center',behavior:'instant'});
      const r=link.getBoundingClientRect(), x=Math.round(r.x+r.width/2), y=Math.round(r.y+r.height/2);
      return link.contains(document.elementFromPoint(x,y)) ? {x,y} : false;
    })()`;
    for(const [id,url] of locations){
      await menu.click();
      await expect.poll(() => optionsEval(app,'Boolean(document.querySelector(\'[data-m="settings"]\'))')).toBe(true);
      await expect.poll(() => win.evaluate(settingsChoiceReady)).toBe(true);
      expect(await clickOption(app,'settings')).toBe(true);
      await expect.poll(active).toMatch(/^dexerion:\/\/settings\/?$/);
      await expect.poll(() => readSettings(`Boolean(document.querySelector(${JSON.stringify(settingsSection(id))}))`)).toBe(true);
      await expect.poll(() => readSettings(section(id,url),true)).toBe(true);
      await expect.poll(active).toMatch(new RegExp('^'+url+'/?$'));
    }
  } finally {
    if(owner)await owner.dispose().catch(()=>{});
    try{await app.close();}finally{await fs.rm(profile,{recursive:true,force:true,maxRetries:5});}
  }
});
