'use strict';
const { test, expect } = require('@playwright/test');
const { launchDexerion } = require('./app');
const { PNG } = require('playwright-core/lib/utilsBundle');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

if (process.env.DEX_E2E_SHORT_RAIL === '1') {
  for (const [mode, theme] of [['expanded','light'],['compact','dark']]) {
    test('ordinary Tab and Shift+Tab cross the short '+mode+' rail fold', async ({}, info) => {
      let run, requests=0;
      const fixture = http.createServer((req,res)=>{
        const title = /^\/row-\d+$/.test(req.url) ? req.url.slice(1) : 'Fixture';
        if (title!=='Fixture') requests++;
        res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'});
        res.end('<title>'+title+'</title>');
      });
      await new Promise((resolve,reject)=>{fixture.once('error',reject);fixture.listen(0,'127.0.0.1',resolve);});
      const evidence = { mode, theme, steps:[], captures:[] };
      try {
        run=await launchDexerion({attempts:1});
        const { win,app }=run;
        const invoke=(name,...args)=>win.evaluate(([n,a])=>window.dexerion.invoke(n,...a),[name,args]);
        const state=()=>invoke('dex:get-state');
        const rail=win.locator('#tabstrip');
        await expect.poll(()=>win.evaluate(()=>Boolean(window.DexSidebarRailSettings))).toBe(true);
        await expect.poll(async()=>Boolean((await state()).active)).toBe(true);
        const initial=(await state()).tabs.map(tab=>tab.id);
        const ids=[];
        for (let i=0;i<14;i++) {
          ids.push(await invoke('dex:new-tab','http://127.0.0.1:'+fixture.address().port+'/row-'+i,i!==0));
        }
        for (const id of initial) await invoke('dex:close-tab',id);
        await expect.poll(async()=>(await state()).tabs.map(t=>[t.title,t.loading]))
          .toEqual(ids.map((_,i)=>['row-'+i,false]));
        await invoke('dex:settings-save',{theme});
        await expect.poll(()=>win.evaluate(()=>document.documentElement.dataset.theme)).toBe(theme);
        await win.evaluate(mode=>window.DexSidebarRailSettings.apply({railMode:mode}),mode);
        await expect(rail).toHaveClass(mode==='compact'?/rail-collapsed/:/rail-open/);
        // Same 550 × 360 native content size exercised by the existing rail
        // fixture. No viewport emulation or forcing a smaller OS minimum.
        const owner=await app.browserWindow(win);
        try {
          evidence.window=await owner.evaluate(w=>{
            w.setContentSize(550,360);
            return { minimum:w.getMinimumSize(), requested:[550,360] };
          });
        } finally { await owner.dispose(); }
        await expect.poll(()=>win.evaluate(()=>[innerWidth,innerHeight])).toEqual([550,360]);
        const select=id=>win.locator('.tab[data-tab-id="'+id+'"] .tab-select');
        const layout=()=>win.evaluate(ids=>{
          const rail=document.querySelector('#tabs'), add=document.querySelector('#newtab-btn');
          const active=document.activeElement, row=active?.closest('.tab[data-tab-id]');
          const rect=el=>{
            const b=el.getBoundingClientRect();
            return {x:b.x,y:b.y,width:b.width,height:b.height,bottom:b.bottom};
          };
          const hit=el=>{
            const b=rect(el);
            return [.17,.5,.83].reduce((n,f)=>n+Number(el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height*f))),0);
          };
          const inside=rail.contains(active), style=inside?getComputedStyle(active):null;
          const selected=[...rail.querySelectorAll('.tab-select[aria-current="page"]')]
            .map(el=>ids.indexOf(el.closest('.tab').dataset.tabId));
          return { view:rect(rail), scrollTop:rail.scrollTop, scrollHeight:rail.scrollHeight, clientHeight:rail.clientHeight,
            selected,
            sticky:{ ...rect(add), position:getComputedStyle(add).position },
            targets:[...rail.querySelectorAll('.tab-select')].map(el=>({ index:ids.indexOf(el.closest('.tab').dataset.tabId), ...rect(el),hit:hit(el) })),
            focused:inside?{ index:ids.indexOf(row?.dataset.tabId), part:active===add?'new':active.dataset.tabPart,
              ...rect(active), hit:hit(active), focusVisible:active.matches(':focus-visible'),
              outline:style.outlineStyle, outlineWidth:parseFloat(style.outlineWidth) }:null };
        },ids);
        const startLayout=await layout();
        evidence.start=startLayout;
        expect(startLayout.scrollHeight).toBeGreaterThan(startLayout.clientHeight);
        expect(startLayout.targets).toHaveLength(ids.length);
        expect(startLayout.targets[0].hit).toBeGreaterThan(0);
        const offFold=startLayout.targets.filter(r=>r.y>=Math.min(startLayout.view.bottom,startLayout.sticky.y));
        expect(offFold.length).toBeGreaterThan(1);
        // Use the existing source E2E-only sleep hook on throwaway pages,
        // so focus-not-activation is also verified with dormant tabs.
        await invoke('dex:debloat-set-idle',{ageMs:30*60*1000});
        await invoke('dex:debloat-sweep');
        await expect.poll(async()=>(await state()).tabs.find(t=>t.id===ids[offFold[0].index])?.sleeping).toBe(true);
        const first=await select(ids[0]).boundingBox();
        await win.mouse.click(first.x+first.width/2,first.y+first.height/2);
        await expect(select(ids[0])).toBeFocused();
        const signature=async()=>{
          const s=await state();
          return { active:s.active,tabs:s.tabs.map(t=>[t.id,t.url,t.pinned,t.sleeping,t.loading]), requests };
        };
        const before=await signature();
        expect(before.active).toBe(ids[0]);
        evidence.before={ active:0, sleeping:before.tabs.flatMap((row,i)=>row[3]?[i]:[]), fixtureLoads:before.requests };
        const order=ids.flatMap((_,index)=>(mode==='compact'?['select']:['select','pin','close']).map(part=>({index,part})));
        order.push({index:-1,part:'new'});
        const failures=[];
        async function capture(name, sample, requirePaint) {
          const focus=sample.focused;
          const original=await win.screenshot({scale:'css',timeout:5000,path:info.outputPath('short-rail-'+name+'.png')});
          let changed=null;
          if (requirePaint) {
            const without=await win.screenshot({scale:'css',timeout:5000,
              style:'#tabs :focus-visible { outline-style:none !important; }'});
            const a=PNG.sync.read(original), b=PNG.sync.read(without);
            expect([a.width,a.height]).toEqual([b.width,b.height]);
            changed=0;
            // Count only within the visible scrollport near the focused control.
            for(let y=Math.max(0,Math.ceil(sample.view.y),Math.floor(focus.y)-3);
              y<Math.min(a.height,Math.floor(sample.view.bottom),Math.ceil(focus.bottom)+3);y++) {
              for(let x=Math.max(0,Math.ceil(sample.view.x),Math.floor(focus.x)-3);
                x<Math.min(a.width,Math.floor(sample.view.x+sample.view.width),Math.ceil(focus.x+focus.width)+3);x++) {
                const k=4*(y*a.width+x);
                if ([0,1,2].some(c=>Math.abs(a.data[k+c]-b.data[k+c])>8)) changed++;
              }
            }
            if (changed<4) failures.push(name+': no independent focus outline paint in the scrollport');
          }
          evidence.captures.push({name,focusPixelsDifferingFromHiddenOutline:changed,focus,scrollTop:sample.scrollTop});
        }
        await capture('start',await layout(),false);
        async function keyStep(key, expected, phase) {
          await win.keyboard.press(key);
          const sample=await layout();
          const f=sample.focused;
          evidence.steps.push({phase,expected,observed:f,selected:sample.selected,scrollTop:sample.scrollTop,sticky:sample.sticky});
          expect(f,phase+' DOM focus followed the expected order').toMatchObject(expected);
          expect(sample.selected,phase+' did not change the selected tab').toEqual([0]);
          if (!f.focusVisible || f.outline==='none' || !(f.outlineWidth>0) || f.hit<1) {
            if (failures.length===0) await capture('first-obscured-or-no-ring',sample,true);
            failures.push(phase+' '+expected.index+':'+expected.part+' not visibly focused');
          }
          return sample;
        }
        let bottom;
        for(const next of order.slice(1)) {
          bottom=await keyStep('Tab',next,'forward');
          if (next.part==='select' && next.index===offFold[0].index) await capture('forward-crossing',bottom,true);
        }
        await capture('sticky-new-tab',bottom,true);
        expect(bottom.scrollTop).toBeGreaterThan(startLayout.scrollTop);
        let top;
        for(const next of order.slice(0,-1).reverse()) {
          top=await keyStep('Shift+Tab',next,'reverse');
          if (next.part==='select' && next.index===offFold[0].index) await capture('reverse-crossing',top,true);
        }
        await capture('return-start',top,true);
        expect(top.scrollTop).toBeLessThan(bottom.scrollTop);
        expect(await signature()).toEqual(before);
        const toActivate=order.findIndex(x=>x.index===offFold[0].index && x.part==='select');
        for(const next of order.slice(1,toActivate+1)) await keyStep('Tab',next,'activation-approach');
        expect(await signature()).toEqual(before);
        await win.keyboard.press('Enter');
        const activated=offFold[0].index;
        await expect(select(ids[activated])).toHaveAttribute('aria-current','page');
        await expect.poll(async()=>{
          const chosen=(await state()).tabs.find(t=>t.id===ids[activated]);
          return chosen && !chosen.loading && !chosen.sleeping && requests>before.requests;
        }).toBe(true);
        const after=await signature();
        expect(after.active).toBe(ids[activated]);
        evidence.after={ active:activated, sleeping:after.tabs.flatMap((row,i)=>row[3]?[i]:[]), fixtureLoads:after.requests };
        expect(after.tabs).toEqual(before.tabs.map((row,i)=>i===activated ? [row[0],row[1],row[2],false,false] : row));
        await capture('activated',await layout(),false);
        expect(failures,'No focus target should be obscured or lose its independent ring').toEqual([]);
      } finally {
        const file=info.outputPath('short-rail-geometry.json');
        try {
          fs.mkdirSync(path.dirname(file),{recursive:true});
          fs.writeFileSync(file,JSON.stringify(evidence,null,2));
        } finally {
          try { if(run) await run.app.close(); }
          finally {
            if(run) fs.rmSync(run.profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});
            fixture.closeAllConnections();
            await new Promise(resolve=>fixture.close(resolve));
          }
        }
      }
    });
  }
}
