'use strict';

const library = require('./dexi-browser-library');
const workspaceTool=require('./dexi-workspace-tool');
const sessionTool=require('./dexi-session-tool');
const readingTool=require('./dexi-reading-tool');
const ext = require('./dexi-extension-actions');
const bookmark=require('./dexi-bookmark-actions');
const settings=require('./dexi-settings-actions');
const bookmarksName=bookmark.BOOKMARK_TOOL.function.name;
const settingsName='manage_browser_settings';
const tabsName='manage_browser_tabs';
const history=require('./dexi-history-action');
const historyName='manage_browsing_history';
const historyClearTopic=/\b(?:wip(?:e|ed|ing)|clear(?:ed|ing)?|eras(?:e|ed|ing)|remov(?:e|ed|ing)|delet(?:e|ed|ing))\b/i;
const historyEvery=/\b(?:all|everything|entire|every)\b/i;
const browsingHistory=/\b(?:browsing|browser|web) history\b|\b(?:my|the) history\b|\b(?:sites?|pages?|places?) i(?: have|'ve)? visited\b/i;
const spec=(params)=>Object.fromEntries(Object.entries(params.properties).map(([key,value])=>[key,
  {type:value.type,enum:value.enum,max:value.maxLength,required:params.required.includes(key)}]));
const specs=[
  library.definition,
  workspaceTool.definition,
  sessionTool.definition,
  readingTool.definition,
  {id:tabsName,name:'Use browser tabs',tier:2,availability:'ready',executor:'native_browser',
    description:'Open a blank new tab, duplicate the current web tab, or pin/unpin the current web tab. The target is always the current tab and is rechecked before execution. Never supply an ID or URL; use other listed tools for named pages or reading tab contents.',
    params:{action:{type:'string',enum:['new_blank','duplicate_current','pin_current','unpin_current'],required:true}}},
  {id:historyName,name:'Clear browsing history',tier:2,availability:'ready',executor:'native_browser',
    description:'Propose clearing all visited pages and top sites from the current Dexerion profile, only when the user explicitly wants their entire browsing history cleared. This never clears bookmarks, passwords, cookies, tabs or chats, and always asks before doing anything.',
    params:{action:{type:'string',enum:['clear_all'],required:true}}},

  {...ext.extensionSkill,tier:2,executor:'native_browser'},
  {id:bookmarksName,name:'Use Dexerion bookmarks',tier:2,availability:'ready',executor:'native_browser',
    description:bookmark.BOOKMARK_TOOL.function.description,params:spec(bookmark.BOOKMARK_TOOL.function.parameters)},
  {id:settingsName,name:'Use browser Settings',tier:2,availability:'ready',executor:'native_browser',
    description:'Open a browser Settings section, show local appearance preferences, or set only browser light/dark mode, a named accent, or Small/Medium/Large text. Do not use to change permissions, privacy, security, updates, accounts, passwords, developer settings or credentials.',
    params:{
      action:{type:'string',enum:['open','status','set_theme','set_accent','set_font_size'],required:true},
      section:{type:'string',enum:['general','appearance','sidebar','search','startup','performance','downloads','default_browser','privacy','updates','about']},
      theme:{type:'string',enum:['light','dark']},
      accent:{type:'string',enum:['sc_teal','dexerion_blue','violet','mint','amber','rose']},
      size:{type:'string',enum:['small','medium','large']},
    }},
];
const names=specs.map(s=>s.id);
const extensionTopic=/\b(?:browser |chrome |installed |my )?extensions?\b/i;
const extensionOpen=/\b(?:open|manage|go to|take me|bring up|pull up|show me|view|access)\b/i;
const extensionList=/\b(?:list|view|check|show|which|what|installed|have)\b/i;
const bookmarksTopic=/\b(?:bookmarks?|bookmarked|starred pages?|starred sites?|(?:bookmark|star) (?:this|current|the current)|saved (?:page|link)s?)\b/i;
const settingsTopic=/\b(?:(?:browser|dexerion|appearance|sidebar|privacy|search|performance|font|download|update|startup) settings?|(?:browser |dexerion )?(?:appearance|accent colou?r|light mode|dark mode|font size|text size)|default browser|about dexerion)\b/i;
const writes=/\b(?:chang(?:e|ing)|set|switch|make|use|turn|reset|put|prefer|want|rather)\b/i;
const opens=/\b(?:open|show|go to|jump to|take me|browse|bring up|pull up|view|find|access)\b/i;
const reads=/\b(?:status|whether|is this|did i|which|what|check|show|tell me|list|overview|rundown)\b/i;
const sectionCues={general:/settings/i,appearance:/appearance|theme|text size|font/i,sidebar:/sidebar/i,
  search:/search/i,startup:/startup|session restore/i,performance:/performance|memory saver/i,downloads:/downloads?/i,
  default_browser:/default browser/i,privacy:/privacy/i,updates:/updates?/i,about:/about/i};
const tabsActionCues={
  new_blank:/\b(?:new|blank|empty) (?:browser )?tab\b/i,
  duplicate_current:/\b(?:duplicate|copy|clone|another copy)\b/i,
  pin_current:/\b(?:pin|be pinned|make .* pinned)\b/i,
  unpin_current:/\b(?:unpin|remove .* from (?:my |the )?pinned tabs)\b/i,
};
// "Duplicate this tab" creates a copy; "remove my duplicate tabs" asks
// another tool to close copies. Never admit that as a direct tab mutation.
const cleanupTabText=/\b(?:close|shut|dedup\w*)\b|\b(?:remove|tidy|clean)\b.*\b(?:duplicat\w*|copies|repeats?)\b/i;
const tabSubject=/\b(?:this|current|active|the|my) (?:web |browser )?tab\b/i;
function safeLiteral(text,needle) {
  if (typeof needle!=='string' || !needle) return false;
  const source=text.normalize('NFKC').toLowerCase(), word=needle.normalize('NFKC').toLowerCase();
  const letter=/[\p{L}\p{N}_]/u;
  for (let i=source.indexOf(word);i>=0;i=source.indexOf(word,i+word.length)) {
    const before=source.slice(0,i), after=source.slice(i+word.length);
    if (!letter.test(Array.from(before).at(-1)||'') && !letter.test(Array.from(after)[0]||'')) return true;
  }
  return false;
}
function topics(text) {
  return [library.topic(text)&&library.id, workspaceTool.topic(text)&&workspaceTool.ID, sessionTool.topic(text)&&sessionTool.ID, readingTool.topic(text)&&readingTool.ID,
    (/\btabs?\b/i.test(text)&&!cleanupTabText.test(text)&&Object.values(tabsActionCues).some(cue=>cue.test(text)))&&tabsName,
    historyClearTopic.test(text)&&historyEvery.test(text)&&browsingHistory.test(text)&&historyName, extensionTopic.test(text)&&
    (extensionOpen.test(text)||extensionList.test(text))&&ext.extensionSkill.id,
    bookmarksTopic.test(text)&&(opens.test(text)||reads.test(text)||/\b(?:star|unstar|remove|delete)\b|\bbookmark (?:this|the)\b/i.test(text))&&bookmarksName,
    settingsTopic.test(text)&&(opens.test(text)||reads.test(text)||writes.test(text))&&settingsName].filter(Boolean);
}
function prepare(name,text,args,deps,{conversational=false}={}) {
  if (/\b(?:and then|after that|then (?:set|open|change|star)|without changing|do not)\b/i.test(text)) return null;
  if (name===workspaceTool.ID && deps.workspaces) return workspaceTool.prepare(text,args,deps.workspaces,safeLiteral);
  if (name===sessionTool.ID && deps.sessions) return sessionTool.prepare(text,args,deps.sessions,{conversational});
  if (name===readingTool.ID && deps.reading) return readingTool.prepare(text,args,deps.reading,{conversational});
  if (name===tabsName && deps.tabs) {
    if (!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).length!==1||
        !Object.hasOwn(args,'action')||!Object.hasOwn(tabsActionCues,args.action)||
        !tabsActionCues[args.action].test(text)||cleanupTabText.test(text)||/\b(?:all tabs|other tabs|multiple tabs)\b/i.test(text)) return null;
    const action=args.action;
    if (action==='new_blank') {
      if (!/\b(?:get|open|want|need|start|create|new|blank|empty)\b/i.test(text)||
          /https?:|www\.|\b(?:for|to visit|to open|to go)\s+(?!me\b)|\b(?:and|plus)\b/i.test(text)) return null;
      return {action,title:'Open a blank tab?',detail:'Creates one New Tab in the current workspace.',
        run:()=>deps.tabs.newBlank()?{ok:true,text:'Opened a new blank tab.'}:{ok:false,error:'Could not open a new tab.'}};
    }
    if (!tabSubject.test(text) || /\b(?:not|whether|which|already)\b/i.test(text) || (action==='pin_current'&&tabsActionCues.unpin_current.test(text))) return null;
    const target=deps.tabs.current();
    if (!target) return {text:'Open a regular web tab and ask again.'};
    const verb={duplicate_current:'Duplicate',pin_current:'Pin',unpin_current:'Unpin'}[action];
    const hostname=new URL(target.url).hostname;
    return {action,title:verb+' the current tab?',
      detail:verb+' the tab on '+hostname+'. '+(action==='pin_current'?'If not already starred, pinning also saves the page to Bookmarks.':action==='unpin_current'?'Its bookmark, if saved, will stay.':'Opens one copy in this workspace.'),
      run:()=>{
        const live=deps.tabs.current();
        if (!live||live.tab!==target.tab||live.wc!==target.wc||live.url!==target.url||live.epoch!==target.epoch)
          return {ok:false,error:'The current tab changed. Nothing was done.'};
        return deps.tabs.apply(action,live);
      }};
  }
  if (name===historyName && deps.clearHistory) {
    if (!args || typeof args!=='object' || Array.isArray(args) || Object.keys(args).length!==1 ||
        args.action!=='clear_all' || !historyClearTopic.test(text) || !historyEvery.test(text) || !browsingHistory.test(text) ||
        /\b(?:today|yesterday|last|past|except|since|before|after|only|cookies?|passwords?|downloads?|bookmarks?|chats?|account data)\b/i.test(text)) return null;
    return {action:'clear_all',title:'Clear all browsing history?',
      detail:'Permanently removes visited pages and top sites from only this Dexerion profile. Keeps bookmarks, cookies, passwords, open tabs and Dexi chats.',
      yes:'Clear history',no:'Keep history',
      run:()=>history.runHistoryClear({live:deps.live,confirm:async()=>true,clear:deps.clearHistory})};
  }
  if (name===bookmarksName && deps.bookmarks) {
    const command=bookmark.validateBookmarkInput(args);
    if (!command) return null;
    // In regular chat the model can propose a read-only local view in the
    // person's own words. Writes and named URL targets still require their
    // independent intent, target and consent checks.
    const semanticRead=conversational && ['list','show_library','status_current'].includes(command.action) &&
      !/\b(?:delete|wipe|erase|remove|unstar|clear|close)\b/i.test(text);
    if (!semanticRead && !bookmarksTopic.test(text)) return null;
    const action=command.action;
    const originalStar=/\b(?:star|save|bookmark|add)\b/i.test(text);
    const targetsCurrent=/\b(?:this|the current|my current|the active) (?:page|tab|site)\b/i.test(text);
    const asksStatus=/\b(?:already|whether|did i|is this|check|status)\b/i.test(text);
    if (action==='list' && !semanticRead && !reads.test(text)) return null;
    if (action==='show_library' && !semanticRead && !opens.test(text)) return null;
    if (action==='open_saved' && (!opens.test(text)&& !/\b(?:visit|take me to)\b/i.test(text) ||
        !safeLiteral(text,command.name))) return null;
    if (action==='remove_saved' && (!/\b(?:unstar|remove|delete)\b/i.test(text)||
        !safeLiteral(text,command.name)||/\b(?:all|everything|every)\b/i.test(text))) return null;
    if (action==='star_current' && (!originalStar || !targetsCurrent || asksStatus || /\b(?:unstar|remove|delete)\b/i.test(text))) return null;
    if (action==='status_current' && !semanticRead && (!targetsCurrent || !asksStatus)) return null;
    const plan=bookmark.prepareBookmarkTool(command,deps.bookmarks);
    if (!plan) return null;
    if (plan.text) return {text:plan.text};
    return {action,title:plan.title,detail:plan.detail,run:()=>bookmark.executeBookmarkTool(plan,deps.bookmarks)};
  }
  if (name===settingsName && deps.settings) {
    const action=settings.settingsAction(args);
    const semanticView=conversational && (args?.action==='status'||args?.action==='open');
    if (!action || (!semanticView && !settingsTopic.test(text)) || /\b(?:disable|delete|downgrade|ignore|bypass)\b/i.test(text)) return null;
    if (args.action==='status' && !semanticView && (!reads.test(text)||!/appearance|accent|theme|(?:text|font) size|light mode|dark mode/i.test(text))) return null;
    if (args.action==='open') {
      const section=args.section||'general';
      if (!semanticView && (!opens.test(text) || !sectionCues[section]?.test(text))) return null;
      const explicit=Object.keys(sectionCues).filter(s=>s!=='general' && sectionCues[s].test(text));
      if (semanticView && explicit.length && !explicit.includes(section)) return null;
    }
    if (args.action==='set_theme') {
      const requested=new Set((text.toLowerCase().match(/\b(?:light|dark)\b/g)||[]));
      if (!writes.test(text)||requested.size!==1||!requested.has(args.theme)||!/\b(?:theme|light mode|dark mode|appearance)\b/i.test(text)) return null;
    }
    if (args.action==='set_accent' && (!writes.test(text)||!safeLiteral(text,args.accent.replace('_',' ')))) return null;
    if (args.action==='set_font_size' && (!writes.test(text)||!safeLiteral(text,args.size)||!/\b(?:font|text) size\b/i.test(text))) return null;
    return {action:args.action,title:settings.summarySettingsAction(action)+'?',
      detail:'Only the browser action shown here is allowed. No credentials or raw preferences are sent to the AI provider.',
      run:()=>settings.runSettings(deps.st,action,deps.settings)};
  }
  if (name===library.id) {
    const cmd=library.prepare(text,args,{conversational});
    return cmd&&{...cmd,run:()=>library.execute(cmd,deps.open)};
  }
  if (name===ext.extensionSkill.id) {
    if (!args || typeof args!=='object' || Array.isArray(args) || Object.keys(args).length!==1 ||
        !Object.hasOwn(args,'action') || (!conversational && !extensionTopic.test(text)) ||
        /\b(?:install|uninstall|remove|delete|enable|disable|permissions?|toggle|add|download)\b/i.test(text)) return null;
    const action=args.action;
    if (action==='open' && !conversational && !extensionOpen.test(text)) return null;
    if (action==='list' && ((!conversational && !extensionList.test(text)) || /\b(?:manager|settings|page|open)\b/i.test(text))) return null;
    if (action!=='open'&&action!=='list') return null;
    return {action,title:action==='open'?'Open the Extensions manager?':'Show installed extensions here?',
      detail:action==='open'?'Opens the built-in manager; no extension is changed.':
        'Shows installed names and status locally. The inventory is shared by all Dexerion profiles and is not sent to the AI provider.',
      run:()=>{
        const result=ext.runExtensionTool(deps.st,{action},deps.extensions);
        return result.ok?{ok:true,text:result.localText||result.result}:result;
      }};
  }
  return null;
}
module.exports={specs,names,topics,prepare};
