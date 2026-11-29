'use strict';

// One source for the native menu, shortcut reference and command hints.
// Binding definitions are read-only: this catalogue never synthesizes input.
(function expose(root) {
  const primary = Object.freeze({
    'new-tab':'CmdOrCtrl+T','new-window':'CmdOrCtrl+N','bookmark':'CmdOrCtrl+D',
    'new-private-window':'CmdOrCtrl+Alt+N',
    'close-tab':'CmdOrCtrl+W','reopen-tab':'CmdOrCtrl+Shift+T','quit':'Alt+F4',
    'reload':'CmdOrCtrl+R','hard-reload':'CmdOrCtrl+Shift+R','snip':'CmdOrCtrl+Shift+S',
    'find-command':'CmdOrCtrl+Shift+P','find-tab':'CmdOrCtrl+Shift+K','focus-url':'CmdOrCtrl+L',
    'ai-panel':'CmdOrCtrl+Shift+A','ai-new-chat':'CmdOrCtrl+Shift+O',
    'inspector':'F12','inspect-element':'CmdOrCtrl+Shift+C',
    'next-tab':'CmdOrCtrl+Tab','prev-tab':'CmdOrCtrl+Shift+Tab','tab-last':'CmdOrCtrl+9',
  });
  const local = Object.freeze({'ai-new-chat-chrome':'Mod+Shift+N','ai-history':'Mod+Shift+H'});
  function accelerator(id) {
    if(typeof id!=='string')return '';
    if(/^tab-[0-7]$/.test(id))return 'CmdOrCtrl+'+(Number(id.at(-1))+1);
    return Object.hasOwn(primary,id)?primary[id]:'';
  }
  function reference(id) {
    if(id==='tab-number')return {chord:'Mod+1–8',scope:'browser'};
    if(Object.hasOwn(local,id))return {chord:local[id],scope:'shell'};
    const chord=accelerator(id);
    return {chord:chord.replace('CmdOrCtrl','Mod'),scope:!chord?'unassigned':id==='quit'?'desktop':'browser'};
  }
  function commandChord(id) {
    const useful=accelerator(id);
    return useful.startsWith('CmdOrCtrl+')?useful.slice('CmdOrCtrl+'.length):'';
  }
  const catalogue=Object.freeze({accelerator,reference,commandChord});
  if(typeof module!=='undefined'&&module.exports)module.exports=catalogue;
  else root.DexBrowserShortcuts=catalogue;
})(globalThis);
