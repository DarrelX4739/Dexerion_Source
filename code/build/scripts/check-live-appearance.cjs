'use strict';

// Same running shell across all changes; capture raster pixels, not just a
// data-theme attribute. The containing native fixture uses the real preload.
module.exports = async function liveAppearance({assert, newView, js, click, waitFor, wait, capture, logCase, note, close, expanded, mouse}) {
  const shell = await newView('shell', {size:[1280,800],reducedMotion:true});
  const settings = await newView('settings');
  const other = await newView('settings');
  const finished = page => waitFor(() => js(page, '!!document.querySelector("#customAccent") && typeof document.querySelector("[data-theme-opt=light]").onclick === "function" || !!document.querySelector("#accentHex:not(:disabled)")'), 'Settings did not initialise');
  await finished(settings);
  await finished(other);
  await click(shell, '#ai-btn');
  await waitFor(() => js(shell, '!document.querySelector("#ai-sidebar").hidden'), 'open Dexi sidebar');
  const stamp = await js(shell, 'performance.timeOrigin');

  async function check(mode, label) {
    await wait(250);
    const surfaces = await js(shell, `(() => {
      const nodes = {rail:'#tabstrip', address:'.location-field, #omnibox', toolbar:'#toolbar', dexi:'#ai-sidebar', title:'.ai-taskbar', composer:'.ai-composer'};
      return Object.fromEntries(Object.entries(nodes).map(([id,sel]) => {
        const e=document.querySelector(sel), r=e.getBoundingClientRect(), s=getComputedStyle(e);
        if(!r.width || !r.height) throw Error('Surface hidden: '+id);
        const fg=getComputedStyle(id==='address'?document.querySelector('#omnibox'):id==='title'?document.querySelector('.ai-taskbar-title'):id==='composer'?document.querySelector('.ai-prompt'):e).color;
        return [id,{scheme:s.colorScheme,fg,x:Math.round(r.x+3),y:Math.round(r.y+r.height*.53),w:r.width,h:r.height}];
      }));
    })()`);
    // The candidate and baseline use different decoration and edge insets.
    // Count a patch of background pixels to avoid favouring either design.
    const img=await shell.wc.capturePage({x:0,y:0,width:shell.width,height:shell.height},{stayHidden:false});
    for(const [name,s] of Object.entries(surfaces)){
      const width=Math.min(20,Math.max(1,Math.floor(s.w)-7));
      const b=img.crop({x:s.x,y:s.y,width,height:3}).toBitmap();
      const gray=[];
      for(let i=0;i<b.length;i+=4)gray.push((b[i]+b[i+1]+b[i+2])/3);
      gray.sort((a,b)=>a-b);
      s.painted=Math.round(gray[Math.floor(gray.length/2)]);
    }
    await capture(shell,label);

    logCase(shell,label,{mode,surfaces});
    for(const [name,s] of Object.entries(surfaces)){
      assert.equal(s.scheme, mode, label+' '+name+' scheme');
      assert(mode==='light' ? s.painted>150 : s.painted<110, label+' '+name+' actual painted surface: '+s.painted);
      const rgb=s.fg.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
      if(rgb)assert(mode==='light'? Number(rgb[1]) < 145 : Number(rgb[1]) > 148,label+' '+name+' foreground: '+s.fg);
    }
  }
  await check('dark','theme-start-dark');
  for(const mode of ['light','dark']){
    // A committed theme event can arrive before the next complete tab
    // snapshot. A local tab-group click, drag end, etc. renders cached state.
    shell.wc.send('dex:ui-theme',{theme:mode,accent:'#1f6f6b',fontSize:'small'});
    await wait(80);
    await js(shell,'document.dispatchEvent(new Event("dragend"));true');
    await check(mode,'theme-event-'+mode);
    await js(settings, `document.querySelector('[data-theme-opt="${mode}"]').click();true`);
    await waitFor(()=>js(other,`document.querySelector('[data-theme-opt="${mode}"]').matches('[aria-pressed=true],.sel')`), 'second Settings tab must reflect '+mode);
    await expanded(shell);
    await check(mode,'theme-settings-expanded-'+mode);
    await mouse(shell,600,90);
    await waitFor(()=>js(shell,"document.querySelector('#tabstrip').classList.contains('rail-collapsed')"),'tab rail must collapse');
    await check(mode,'theme-settings-compact-'+mode);
  }
  assert.equal(await js(shell,'performance.timeOrigin'),stamp,'shell must not reload');
  note('Tab rail, toolbar, address field, open Dexi sidebar, header and composer repaint both ways without reload, including after a stale local redraw and from a second Settings page.');
  close(other);close(settings);close(shell);
};
