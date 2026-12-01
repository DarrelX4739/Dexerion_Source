'use strict';

const {webUrl} = require('./browser-parity');
const {named,stillMatches} = require('./dexi-named-bookmark');
const OPEN = 'bookmark_open:';
const CURRENT = 'bookmark_status';
const LIST = 'bookmark_list';
const controls = /[\p{Cc}\p{Cf}]/gu;
const structured = /(?:\b(?:and then|also open|then (?:open|show)|while (?:opening|showing)|do not|don['’]t)\b|:\/\/|[/\\])/i;
const bounded = /^(?:all|everything|this|current|the current|active|the active|them|the|my|bookmark|bookmarks|starred pages|starred sites)$/i;

// Only explicit bookmark terms get a direct route. In particular "open
// Github" remains an ordinary chat request instead of visiting a website.
function parseBookmarkAction(text) {
  if (typeof text !== 'string' || text.length > 220 || /[\p{Cc}\p{Cf}]/u.test(text)) return null;
  if (/^(?:list(?: me)? (?:my |the )?(?:sidebar bookmarks|bookmarks|starred (?:pages|sites))|what(?:'s|’s| is) (?:starred|bookmarked)|what (?:are|sites are|pages are) (?:my )?(?:starred (?:pages|sites)|bookmarks)|which (?:pages|sites) (?:did i star|are (?:starred|bookmarked)))$/i.test(text)) return LIST;
  const page='(?:this|the current|my current|the active) (?:page|tab|site)';
  const status='(?:already )?(?:bookmarked|starred|saved as a bookmark)';
  if (new RegExp('^(?:is '+page+' '+status+'|did i (?:bookmark|star) '+page+
      '(?: already)?|check (?:if|whether) '+page+' is '+status+')$', 'i').test(text)) return CURRENT;
  const before = /^(?:open|go to|visit) (?:my |the )?(?:bookmark|starred (?:page|site)) (?:named|called) (.+)$/i.exec(text);
  const after = /^(?:open|go to|visit) (?:my |the )?(.+?) (?:bookmark|starred (?:page|site))$/i.exec(text);
  const raw = (before?.[1] || after?.[1] || '').trim();
  const title = raw.replace(/^(?:"([^"]+)"|“([^”]+)”|'([^']+)')$/u, (_m,a,b,c)=>a || b || c).trim();
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._&()'’+#,:!\-]{0,119}$/u.test(title) ||
      structured.test(title) || bounded.test(title)) return null;
  return OPEN + title;
}

function isNamedOpen(action) { return typeof action==='string' && action.startsWith(OPEN); }
function namedTarget(bookmarks,action) { return isNamedOpen(action) ? named(bookmarks,action.slice(OPEN.length)) : null; }

function openSavedResult(bookmarks,snap,live,open,siteOff) {
  if (snap?.status === 'ambiguous' || live?.status === 'ambiguous')
    return {ok:false,text:'More than one starred page matches. Ask using the exact bookmark title, or choose it in Bookmarks.'};
  if (snap?.status === 'missing' && live?.status === 'missing')
    return {ok:false,text:'I couldn’t find a starred page with that title or website.'};
  if (snap?.status !== 'found' || live?.status !== 'found' || snap.url !== live.url || !stillMatches(bookmarks,snap))
    return {ok:false,text:'Your bookmarks changed. Please ask again. No page was opened.'};
  const url=webUrl(live.url);
  if (!url || siteOff(url.href)) return {ok:false,text:'That bookmark can’t be opened by Dexi. You can still choose it in Bookmarks.'};
  if (!open(url.href)) return {ok:false,text:'Could not open the matching bookmark.'};
  return {ok:true,text:'Opened the matching starred page.'};
}

function openSavedBookmark(bookmarks,snap,live,open,siteOff) {
  return openSavedResult(bookmarks,snap,live,open,siteOff).text;
}

// Bookmark titles can originally come from a web page. Keep them on-device,
// strip format/control characters, and never create a clickable link from a
// title. Replace titles disguised as URLs with the saved hostname alone.
function safeLabel(row,url) {
  let text=(typeof row.title==='string' ? row.title : '').slice(0,600).normalize('NFC')
    .replace(controls,' ').replace(/[\u2028\u2029]/g,' ').replace(/[^\p{L}\p{N}\p{M}\p{Zs} .,&()'’:;!+\-]/gu,' ')
    .replace(/\s+/g,' ').trim();
  if (!text || webUrl(row.title) || /(?:https?|mailto|javascript|dexerion):/i.test(text)) text=url.hostname;
  return text.length>100 ? text.slice(0,99)+'…' : text;
}

function describeRecentBookmarks({rows,more}={}) {
  const seen=new Set(), labels=[];
  for (const row of Array.isArray(rows) ? rows.slice(0,60) : []) {
    const url=webUrl(row?.url);
    if (!url || seen.has(url.href)) continue;
    seen.add(url.href);
    labels.push(safeLabel(row,url));
    if (labels.length>8) break;
  }
  if (!labels.length) return 'You have no starred web pages.';
  return 'Your most recent starred pages:\n\n'+labels.slice(0,8).map(label=>'- '+label).join('\n')+
    (labels.length>8 || more ? '\n\nOpen your Bookmarks library to see the rest.' : '');
}


const READ_ONLY = new Set(['list','show_library','status_current']);
const ACTIONS = new Set([...READ_ONLY, 'star_current','open_saved','remove_saved']);
const BOOKMARK_TOOL = {
  type:'function',
  function:{
    name:'manage_bookmarks',
    description:'Propose a local browser bookmark action requested by the user. Can list recent stars, show the Bookmarks library, check or star the current page, or open or remove one already saved bookmark by exact title or host. Cannot navigate to a supplied URL or remove multiple bookmarks. Dexi handles the proposal locally and confirms before acting.',
    parameters:{
      type:'object',
      properties:{
        action:{type:'string',enum:[...ACTIONS]},
        name:{type:'string',description:'For open_saved and remove_saved only: the exact title or website hostname the user asked for, not a guessed name or a full URL.',maxLength:120},
      },
      required:['action'],
      additionalProperties:false,
    },
  },
};

function validateBookmarkInput(input) {
  if (!input || typeof input!=='object' || Array.isArray(input) ||
      !Object.hasOwn(input,'action') || Object.keys(input).some(k=>k!=='action' && k!=='name') ||
      !ACTIONS.has(input.action)) return null;
  const {action,name}=input;
  if (!['open_saved','remove_saved'].includes(action)) return Object.hasOwn(input,'name') ? null : {action};
  if (!Object.hasOwn(input,'name') || typeof name!=='string' || name.length>120 || /[\p{Cc}\p{Cf}]/u.test(name)) return null;
  const clean=name.normalize('NFKC').trim();
  return /^[\p{L}\p{N}][\p{L}\p{N} ._&()'’+#,:!\-]{0,119}$/u.test(clean) && !structured.test(clean) && !bounded.test(clean)
    ? {action,name:clean} : null;
}

// Caller owns trusted composer/account checks, user approval and cancellation.
// This preflight reads only the data needed to identify the precise action.
function prepareBookmarkTool(input,deps) {
  const command=validateBookmarkInput(input);
  if (!command) return null;
  let title,detail,target;
  switch (command.action) {
    case 'list':
      title='Show your recent starred pages here?';
      detail='Dexi will show up to eight saved titles in this chat on this device. Your bookmarks are not sent to your AI provider.';
      break;
    case 'show_library':
      title='Open your Bookmarks library?';
      detail='Opens the built-in library in this window without changing any bookmarks.';
      break;
    case 'status_current':
    case 'star_current': {
      const current=deps.current();
      const page=webUrl(current?.url);
      if (!page || deps.siteOff(page.href)) return {command,text:'Open a regular web page, wait for it to finish loading, and ask again.'};
      target={tab:current.tab,wc:current.wc,url:current.url,epoch:current.epoch};
      title=command.action==='star_current' ? 'Star the current page?' : 'Check whether the current page is starred?';
      detail='Page on '+page.hostname+'. Only bookmarks in this Dexerion profile are used.';
      break;
    }
    case 'open_saved':
    case 'remove_saved': {
      target=named(deps.read(),command.name);
      if (target.status==='missing') return {command,text:'I couldn’t find a starred page with that title or website.'};
      if (target.status==='ambiguous') return {command,text:'More than one starred page matches. Ask using the exact bookmark title, or choose it in Bookmarks.'};
      const url=webUrl(target.url);
      if (!url || (command.action==='open_saved' && deps.siteOff(url.href))) return {command,text:'That bookmark can’t be opened by Dexi. You can still choose it in Bookmarks.'};
      const label=safeLabel(target.rows[0] || {},url);
      const removal=command.action==='remove_saved';
      title=removal?'Remove the matching star?':'Open the matching bookmark?';
      detail=label+' • '+url.hostname+(removal?'. Only this saved page is removed from Bookmarks; no tab is closed.':'. Only this saved page will open.');
      break;
    }
  }
  return {command,target,title,detail};
}

// Keep both the prepared plan and its result in the main/local renderer path.
// Call synchronously after re-verifying the window/account/request and consent.
function executeBookmarkTool(plan,deps) {
  const command=validateBookmarkInput(plan?.command);
  if (!command || !plan.title || plan.text) return {ok:false,text:'No bookmark action was taken.'};
  const done=text=>({ok:true,text});
  try {
    switch (command.action) {
      case 'list': return done(describeRecentBookmarks(deps.recent()));
      case 'show_library': return deps.library() ? done('Opened your Bookmarks library.') : {ok:false,text:'Could not open your Bookmarks library.'};
      case 'open_saved': {
        const bookmarks=deps.read(), live=named(bookmarks,command.name);
        return openSavedResult(bookmarks,plan.target,live,deps.open,deps.siteOff);
      }
      case 'remove_saved': {
        const current=deps.read(), live=named(current,command.name);
        if (live.status!=='found'||live.url!==plan.target?.url||!stillMatches(current,plan.target)||
            !deps.remove(plan.target)) return {ok:false,text:'Your bookmarks changed. Nothing was removed.'};
        return done('Removed the matching star from your Dexerion bookmarks.');
      }
      case 'status_current':
      case 'star_current': {
        const snap=plan.target, live=deps.current();
        const url=webUrl(live?.url);
        if (!snap || !url || snap.tab!==live.tab || snap.wc!==live.wc || snap.url!==live.url ||
            snap.epoch!==live.epoch || deps.siteOff(url.href))
          return {ok:false,text:'The current page changed. Please ask again. No bookmark was changed.'};
        if (command.action==='status_current') return done(deps.has(live.url) ? 'This page is already starred.' : 'This page is not starred.');
        if (deps.has(live.url)) return done('This page is already starred in your bookmarks.');
        return deps.star(live) ? done('Starred this page in your bookmarks.') : {ok:false,text:'Could not save this bookmark.'};
      }
    }
  } catch { return {ok:false,text:'Dexi could not finish the bookmark action.'}; }
  return {ok:false,text:'No bookmark action was taken.'};
}

module.exports={CURRENT,LIST,BOOKMARK_TOOL,parseBookmarkAction,isNamedOpen,namedTarget,openSavedBookmark,describeRecentBookmarks,
  validateBookmarkInput,prepareBookmarkTool,executeBookmarkTool};
