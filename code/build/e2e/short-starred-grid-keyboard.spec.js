'use strict';
const { test, expect } = require('@playwright/test');
const { launchDexerion } = require('./app');
const { PNG } = require('playwright-core/lib/utilsBundle');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

if (process.env.DEX_E2E_SHORT_STARRED_GRID === '1') {
  for (const theme of ['light','dark']) {
    test('keyboard crosses the nested short Starred grid and outer rail ('+theme+')', async ({},info) => {
      let run, requests=0;
      const fixture=http.createServer((req,res)=>{
        const title=/^\/(?:star-\d+|row-\d+|active-pin)$/.test(req.url)?req.url.slice(1):'Fixture';
        if (title!=='Fixture') requests++;
        res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'}).end('<title>'+title+'</title>');
      });
      await new Promise((resolve,reject)=>{ fixture.once('error',reject); fixture.listen(0,'127.0.0.1',resolve); });
      const base='http://127.0.0.1:'+fixture.address().port;
      const evidence={theme,frames:[],keys:[],anomalies:[]};
      const file=info.outputPath('short-starred-grid-geometry.json');
      try {
        run=await launchDexerion({attempts:1});
        const { win,app }=run;
        const invoke=(name,...args)=>win.evaluate(([n,a])=>window.dexerion.invoke(n,...a),[name,args]);
        const state=()=>invoke('dex:get-state');
        await expect.poll(async()=>Boolean((await state()).active)).toBe(true);
        const initial=(await state()).tabs.map(t=>t.id);
        const active=await invoke('dex:new-tab',base+'/active-pin',false);
        await expect.poll(async()=>(await state()).tabs.find(t=>t.id===active)?.title).toBe('active-pin');
        expect(await invoke('dex:tab-pin',active,true)).toBe(true);
        for (const id of initial) await invoke('dex:close-tab',id);
        for (let i=0;i<9;i++) await invoke('dex:bookmark-add',{title:'star-'+i,url:base+'/star-'+i});
        const normal=[];
        await invoke('dex:settings-save',{theme});
        await expect.poll(()=>win.evaluate(()=>document.documentElement.dataset.theme)).toBe(theme);
        await win.evaluate(()=>window.DexSidebarRailSettings.apply({railMode:'expanded'}));
        await expect(win.locator('#tabstrip')).toHaveClass(/rail-open/);
        const owner=await app.browserWindow(win);
        try { await owner.evaluate(w=>w.setContentSize(550,360)); } finally { await owner.dispose(); }
        await expect.poll(()=>win.evaluate(()=>[innerWidth,innerHeight])).toEqual([550,360]);
        await expect(win.locator('#rail-pins .starred-shortcut')).toHaveCount(9);

        const read=()=>win.evaluate(({normal})=>{
          const outer=document.querySelector('#tabs'), inner=document.querySelector('#rail-pins');
          const add=document.querySelector('#newtab-btn');
          const rect=el=>{
            const b=el.getBoundingClientRect();
            return {x:b.x,y:b.y,right:b.right,bottom:b.bottom,width:b.width,height:b.height};
          };
          const scroll=el=>({ ...rect(el),top:el.scrollTop,height:el.clientHeight,total:el.scrollHeight });
          const classify=el=>{
            const row=el.closest('.tab[data-tab-id]');
            if(el===add) return 'new';
            if(el.matches('.starred-shortcut')) return new URL(el.dataset.bookmarkUrl).pathname.slice(1);
            if(inner.contains(el)) return 'pin:'+el.dataset.tabPart;
            return 'row:'+normal.indexOf(row?.dataset.tabId)+':'+el.dataset.tabPart;
          };
          const hit=el=>{
            const r=rect(el);
            return [.18,.5,.82].reduce((n,f)=>n+Number(el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height*f))),0);
          };
          const focused=document.activeElement;
          const current=outer.contains(focused) ? getComputedStyle(focused) : null;
          const buttons=[...outer.querySelectorAll('.tab-select,.starred-shortcut,[data-tab-part="unpin"],[data-tab-part="pin"],[data-tab-part="close"],#newtab-btn')];
          return { inside:scroll(inner), outside:scroll(outer), newTabPosition:getComputedStyle(add).position,
            order:buttons.map(el=>({key:classify(el),...rect(el)})),
            pinnedRows:inner.querySelectorAll('.tab.pinned').length,
            selected:[...outer.querySelectorAll('.tab-select[aria-current="page"]')].map(el=>classify(el)),
            focused:current?{ key:classify(focused), grid:inner.contains(focused), ...rect(focused),
              ring:focused.matches(':focus-visible') && current.outlineStyle!=='none' && parseFloat(current.outlineWidth)>0,
              hit:hit(focused) }:null };
        },{normal});

        const first=await read();
        expect(first.pinnedRows).toBe(1);
        expect(first.inside.total).toBeGreaterThan(first.inside.height);
        expect(first.newTabPosition).toBe('static');
        const candidate=first.order.find(row=>row.key.startsWith('star-') && row.y>=first.inside.bottom);
        expect(candidate,'a real shortcut starts outside the two-row viewport').toBeTruthy();
        // Admit the target as the sole inactive candidate. The production
        // sweep is both bounded and sensitive to still-loading tabs.
        const dormant=await invoke('dex:new-tab',base+'/'+candidate.key,true);
        await expect.poll(async()=>{
          const tab=(await state()).tabs.find(t=>t.id===dormant);
          return [tab?.title,tab?.loading];
        }).toEqual([candidate.key,false]);
        expect(await invoke('dex:tab-pin',dormant,true)).toBe(true);
        expect((await state()).tabs.map(t=>t.id)).toEqual([active,dormant]);
        expect((await state()).active).toBe(active);
        await invoke('dex:debloat-set-idle',{ageMs:30*60*1000});
        await invoke('dex:debloat-sweep');
        await expect.poll(async()=>{
          const s=await state();
          const tab=s.tabs.find(t=>t.id===dormant);
          return [s.active,tab?.pinned,tab?.loading,tab?.sleeping];
        }).toEqual([active,true,false,true]);
        evidence.setup={ targetedSleepBeforeOrdinaryRows:true };
        for (let i=0;i<12;i++) normal.push(await invoke('dex:new-tab',base+'/row-'+i,true));
        await expect.poll(async()=>(await state()).tabs.filter(t=>!t.pinned).map(t=>[t.title,t.loading]))
          .toEqual(normal.map((_,i)=>['row-'+i,false]));

        const overflow=await read();
        expect(overflow.inside.total).toBeGreaterThan(overflow.inside.height);
        expect(overflow.outside.total).toBeGreaterThan(overflow.outside.height);
        expect(overflow.newTabPosition).toBe('static');
        const late=overflow.order.find(r=>r.key===candidate.key);
        expect(late?.y).toBeGreaterThanOrEqual(overflow.inside.bottom);
        expect(late?.y-overflow.inside.y).toBeGreaterThanOrEqual(2*40);
        await expect.poll(async()=>(await state()).tabs.find(t=>t.id===dormant)?.sleeping).toBe(true);
        const initialState=await state();
        expect(initialState.active).toBe(active);
        expect(initialState.tabs.find(t=>t.id===dormant)).toMatchObject({ pinned:true,loading:false,sleeping:true });
        const startSelect=win.locator('#rail-active-pin .tab-select');
        const box=await startSelect.boundingBox();
        await win.mouse.click(box.x+box.width/2,box.y+box.height/2);
        await expect(startSelect).toBeFocused();
        const start=await read();
        evidence.start=start;
        const keys=start.order.map(r=>r.key);
        expect(keys.slice(0,2)).toEqual(['pin:select','pin:unpin']);
        expect(keys.slice(2,11).sort()).toEqual(Array.from({length:9},(_,i)=>'star-'+i));
        expect(keys.slice(11)).toEqual([...normal.flatMap((_,i)=>['select','pin','close'].map(p=>'row:'+i+':'+p)),'new']);
        expect(start.order.find(r=>r.key===candidate.key).y).toBeGreaterThanOrEqual(start.inside.bottom);
        const signature=async()=>{
          const s=await state();
          return {active:s.active,tabs:s.tabs.map(t=>[t.id,t.url,t.pinned,t.sleeping,t.loading]),requests};
        };
        const before=await signature();
        expect(before.active).toBe(active);
        expect(before.tabs.find(t=>t[0]===dormant)?.[3]).toBe(true);
        evidence.before={fixtureLoads:requests,sleeping:before.tabs.filter(t=>t[3]).length};

        async function capture(name, data, witness=true) {
          const shot=await win.screenshot({scale:'css',timeout:5000,path:info.outputPath('short-starred-grid-'+name+'.png')});
          const f=data.focused;
          let pixels=null;
          if(witness && f) {
            const reference=await win.screenshot({scale:'css',timeout:5000,
              style:'#tabs :focus-visible { outline-style:none !important; }'});
            const a=PNG.sync.read(shot), b=PNG.sync.read(reference);
            expect([a.width,a.height]).toEqual([b.width,b.height]);
            const clips=f.grid?[f,data.inside,data.outside]:[f,data.outside];
            const startX=Math.max(0,Math.floor(f.x)-3,...clips.slice(1).map(r=>Math.ceil(r.x)));
            const startY=Math.max(0,Math.floor(f.y)-3,...clips.slice(1).map(r=>Math.ceil(r.y)));
            const endX=Math.min(a.width,Math.ceil(f.right)+3,...clips.slice(1).map(r=>Math.floor(r.right)));
            const endY=Math.min(a.height,Math.ceil(f.bottom)+3,...clips.slice(1).map(r=>Math.floor(r.bottom)));
            pixels=0;
            for(let y=startY;y<endY;y++) for(let x=startX;x<endX;x++) {
              const k=4*(y*a.width+x);
              if([0,1,2].some(c=>Math.abs(a.data[k+c]-b.data[k+c])>8)) pixels++;
            }
            if(pixels<4) evidence.anomalies.push(name+': no independent outline paint');
          }
          evidence.frames.push({name,pixels,focus:f,innerTop:data.inside.top,outerTop:data.outside.top});
        }

        await capture('start',start,false);
        async function step(key,wanted,phase) {
          await win.keyboard.press(key);
          const data=await read();
          const f=data.focused;
          evidence.keys.push({phase,wanted,focus:f,innerTop:data.inside.top,outerTop:data.outside.top,selected:data.selected});
          expect(f?.key,phase+' followed sequential DOM focus order').toBe(wanted);
          expect(data.selected,phase+' kept the initial selection').toEqual(['pin:select']);
          if(!f?.ring || !f.hit) {
            if (!evidence.anomalies.length) await capture('first-focus-anomaly',data);
            evidence.anomalies.push(phase+' '+wanted+': focus had no visible outline or hit point');
          }
          return data;
        }
        let forward,furthestGrid=start.inside.top;
        const milestones=new Set(['pin:unpin',candidate.key,'row:0:select','new']);
        for(const key of keys.slice(1)) {
          forward=await step('Tab',key,'forward');
          furthestGrid=Math.max(furthestGrid,forward.inside.top);
          if(milestones.has(key)) await capture('forward-'+key.replaceAll(':','-'),forward);
          if(key===candidate.key) expect(forward.inside.top).toBeGreaterThan(start.inside.top);
        }
        expect(forward.outside.top).toBeGreaterThan(start.outside.top);
        let reverse;
        for(const key of keys.slice(0,-1).reverse()) {
          reverse=await step('Shift+Tab',key,'reverse');
          if(key===candidate.key || key==='pin:select') await capture('reverse-'+key.replaceAll(':','-'),reverse);
        }
        expect(reverse.outside.top).toBeLessThan(forward.outside.top);
        expect(reverse.inside.top).toBeLessThan(furthestGrid);
        expect(await signature()).toEqual(before);
        for(const key of keys.slice(1,keys.indexOf(candidate.key)+1)) await step('Tab',key,'activate-approach');
        expect(await signature()).toEqual(before);
        const beforeEnter=await read();
        await win.keyboard.press('Enter');
        const selected=win.locator('#rail-active-pin .tab[data-tab-id="'+dormant+'"] .tab-select');
        await expect(selected).toHaveAttribute('aria-current','page');
        await expect(selected).toBeFocused();
        const replacement=await read();
        await capture('replacement-focus',replacement);
        expect(replacement.inside.top,'keyboard activation reveals the replacement immediately')
          .toBeLessThan(beforeEnter.inside.top);
        expect(replacement.focused?.y).toBeGreaterThanOrEqual(Math.max(replacement.inside.y,replacement.outside.y));
        expect(replacement.focused?.bottom).toBeLessThanOrEqual(Math.min(replacement.inside.bottom,replacement.outside.bottom));
        await expect.poll(async()=>{
          const tab=(await state()).tabs.find(t=>t.id===dormant);
          return Boolean(tab && !tab.loading && !tab.sleeping && requests>before.requests);
        }).toBe(true);
        const after=await signature();
        evidence.after={fixtureLoads:requests,sleeping:after.tabs.filter(t=>t[3]).length};
        expect(after.active).toBe(dormant);
        expect(after.tabs).toEqual(before.tabs.map(t=>t[0]===dormant ? [t[0],t[1],t[2],false,false] : t));
        if (!replacement.focused?.hit || !replacement.focused?.ring)
          evidence.anomalies.push('replacement selection focus is obscured');
        await win.keyboard.press('Tab');
        const update=await read();
        await capture('replacement-unpin',update);
        expect(update.focused?.key).toBe('pin:unpin');
        if (!update.focused?.hit || !update.focused?.ring)
          evidence.anomalies.push('replacement Unpin focus is obscured');
        // An already-visible keyboard replacement must not move either rail.
        await win.keyboard.press('Tab');
        const topShortcut=await read();
        expect(topShortcut.focused?.key).toMatch(/^star-/);
        expect(topShortcut.focused?.hit).toBeGreaterThan(0);
        expect(topShortcut.selected).toEqual(['pin:select']);
        const visibleUrl=base+'/'+topShortcut.focused.key;
        await win.keyboard.press('Enter');
        await expect.poll(async()=>{
          const s=await state();
          return s.tabs.find(t=>t.id===s.active)?.sidebarBookmarkUrl || s.tabs.find(t=>t.id===s.active)?.url;
        }).toBe(visibleUrl);
        await expect(startSelect).toBeFocused();
        const visibleActivation=await read();
        expect([visibleActivation.inside.top,visibleActivation.outside.top])
          .toEqual([topShortcut.inside.top,topShortcut.outside.top]);
        await capture('already-visible-replacement',visibleActivation);

        // Real pointer activation from a scrolled grid must not opt into the
        // keyboard reveal. Use a native click, without locator auto-scrolling.
        await win.locator('#rail-pins').evaluate(el=>{el.scrollTop=el.scrollHeight;});
        const pointer=await read();
        const pointerRow=pointer.order.find(r=>r.key.startsWith('star-') && r.y>=pointer.inside.y &&
          r.bottom<=Math.min(pointer.inside.bottom,pointer.outside.bottom));
        expect(pointer.inside.top).toBeGreaterThan(0);
        expect(pointerRow).toBeTruthy();
        const center=[pointerRow.x+pointerRow.width/2,pointerRow.y+pointerRow.height/2];
        expect(await win.evaluate(([x,y])=>document.elementFromPoint(x,y)?.closest('.starred-shortcut')?.dataset.bookmarkUrl,center))
          .toBe(base+'/'+pointerRow.key);
        await win.mouse.click(...center);
        await expect.poll(async()=>{
          const s=await state();
          return s.tabs.find(t=>t.id===s.active)?.sidebarBookmarkUrl || s.tabs.find(t=>t.id===s.active)?.url;
        }).toBe(base+'/'+pointerRow.key);
        await expect(startSelect).toBeFocused();
        const pointerActivation=await read();
        expect([pointerActivation.inside.top,pointerActivation.outside.top])
          .toEqual([pointer.inside.top,pointer.outside.top]);
        await capture('pointer-replacement',pointerActivation,false);

        // The first real key after a pointer selection follows ordinary focus
        // order, even if pointer-only activation kept the selected pin clipped.
        await expect.poll(async()=>{
          const s=await state();
          const tab=s.tabs.find(t=>t.id===s.active);
          return [tab?.sidebarBookmarkUrl || tab?.url,tab?.loading,tab?.pinned];
        }).toEqual([base+'/'+pointerRow.key,false,true]);
        const pointerBaseline=await signature();
        expect(pointerBaseline.tabs.filter(t=>t[1]===base+'/'+pointerRow.key).map(t=>t[0]))
          .toEqual([pointerBaseline.active]);
        for (const [key,wanted,name] of [
          ['Tab','pin:unpin','pointer-then-tab'],
          ['Shift+Tab','pin:select','pointer-then-shift-tab'],
        ]) {
          await win.keyboard.press(key);
          const input=await read();
          evidence.keys.push({ phase:name,wanted,focus:input.focused,innerTop:input.inside.top,
            outerTop:input.outside.top,selected:input.selected });
          await capture(name,input);
          expect(input.focused?.key).toBe(wanted);
          expect(input.focused?.hit).toBeGreaterThan(0);
          expect(input.focused?.ring).toBe(true);
          expect(input.selected).toEqual(['pin:select']);
          expect(await signature()).toEqual(pointerBaseline);
        }
        expect(evidence.anomalies,'no obscured keyboard focus in the nested or outer scrollport').toEqual([]);
      } finally {
        try {
          fs.mkdirSync(path.dirname(file),{recursive:true});
          fs.writeFileSync(file,JSON.stringify(evidence,null,2));
        } finally {
          try { if(run) await run.app.close(); }
          finally {
            try { if(run) fs.rmSync(run.profile,{recursive:true,force:true,maxRetries:5,retryDelay:200}); }
            finally {
              fixture.closeAllConnections();
              await new Promise(resolve=>fixture.close(resolve));
            }
          }
        }
      }
    });
  }
}
