'use strict';

const { SOUNDS } = require('./pomodoro');
const { dueMsFromParts } = require('./tasks');
const { validateTaskSkill } = require('./dexi-native-intents');
const { validatePomodoroSkill, describePomodoroSkill } = require('./dexi-pomodoro-skill');

const pages = Object.freeze(['bookmarks','history','downloads','extensions','files','accounts','settings']);
const enums = (values, required = true) => ({type:'string',enum:values,required});
const value = (max, required = false) => ({type:'string',max,required});
const metadata = (id, name, description, params) => ({id,name,description,params,tier:2,availability:'ready',executor:'dexi-local'});
const catalog = [
  metadata('manage_tasks','Use Dexerion Tasks','List open tasks, add a task, complete it or reopen it in the built-in account Tasks list. Use ordinary requests and clarification replies. Supply the verbatim title, local due date YYYY-MM-DD, optional 24-hour time and optional priority. Ask for the date and AM/PM if the user’s time is ambiguous; never guess. Calculate requested time offsets, including crossing midnight.', {
    action:enums(['list','add','complete','reopen']), title:value(200), date:value(10), time:value(5), priority:enums(['low','medium','high'],false),
  }),
  metadata('control_pomodoro','Use Dexerion Focus Timer','Start, check, pause, resume, skip or reset the built-in Focus Timer. For a work session, work minutes, break minutes, a bundled sound and comma-separated website domains are optional temporary controls. For a break, give break minutes only. Configure duration or sound defaults, or add or remove named blocked sites, only when specifically requested.', {
    action:enums(['status','start','pause','resume','skip','reset','configure','block','unblock']), phase:enums(['work','break'],false),
    workMin:{type:'number'}, breakMin:{type:'number'}, sound:enums(SOUNDS,false), sites:value(500),
  }),
  metadata('manage_browser_bookmarks','Use Dexerion Bookmarks','Open the browser Bookmarks library, star the current web page or remove a uniquely named saved star. Copy the name as typed; never supply a URL or tab ID.', {
    action:enums(['open','star_current','unstar']), title:value(80),
  }),
  metadata('open_browser_library','Open a Dexerion browser page','Open the browser’s own Bookmarks, History, Downloads, Extensions, Files, Accounts or Settings page, not a website.', { page:enums(pages) }),
  metadata('list_browser_extensions','List installed Dexerion extensions','Show a local list of installed extensions and whether enabled. Never install, remove, enable or disable extensions.', {}),
  metadata('manage_browser_tabs','Open or duplicate tabs','Open a blank new tab or duplicate the current committed web tab. Never use a URL or ID.', { action:enums(['new_blank','duplicate_current']) }),
  metadata('set_browser_theme','Change Dexerion appearance','Apply light or dark mode to the whole Dexerion browser, including sidebars and address bar.', { theme:enums(['light','dark']) }),
  metadata('clear_browser_history','Clear Dexerion browsing history','Clear all browsing history and top sites in the current account only after a one-time confirmation. Never use it for a time range or to clear other browser data.', {}),
];
const ids = new Set(catalog.map(tool=>tool.id));
const blocked = /(?:^\s*["'“‘`>]|[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]|\b(?:hypothetically|pretend|simulate|suppose|do not|don['’]t|never|instead of|just an example|how (?:do|can|would) i)\b)/i;
const promptForMissing = 'I can add this in Dexerion Tasks. Which day should it be due, and is the time AM or PM? Nothing has been added yet.';
const addMayNeedDate = 'I can add this in Dexerion Tasks. What date should it be due? Nothing has been added yet.';
const invalid = 'I couldn’t match that to a safe browser action. Nothing was changed.';
const escape = text => String(text).replace(/[\\`*_{}\[\]<>~|]/g,'\\$&');
const keyMatch = (obj, allowed) => obj && typeof obj === 'object' && !Array.isArray(obj) && Object.keys(obj).every(k=>allowed.includes(k));
const formatDate = date => [date.getFullYear(),date.getMonth()+1,date.getDate()].map((v,i)=>String(v).padStart(i ? 2 : 4,'0')).join('-');
const formatTime = date => [date.getHours(),date.getMinutes()].map(v=>String(v).padStart(2,'0')).join(':');
const dateWords = /\b(?:today|tomorrow|tonight|yesterday|next (?:week|month|year)|(?:mon|tues|wednes|thurs|fri|satur|sun)day|\d{1,4}[/-]\d{1,2}(?:[/-]\d{1,4})?|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?) \d{1,2})\b/i;
function explicitAnchor(text, now) {
  const tokens = text.match(/\b(?:today|tomorrow|tonight|yesterday|\d{4}-\d{2}-\d{2})\b/gi) || [];
  const days = new Set(tokens.map(token=>{
    if (/^\d/.test(token)) return token;
    const d = new Date(now);
    d.setDate(d.getDate() + (token.toLowerCase()==='tomorrow' ? 1 : token.toLowerCase()==='yesterday' ? -1 : 0));
    return formatDate(d);
  }));
  return days.size===1 ? days.values().next().value : null;
}
// Ground computed offsets against the words actually supplied, not a clock or
// due date the provider invented. This does not select the tool.
function relativeDue(text, now) {
  const m = /\b(\d{1,3})[ -]*(minutes?|mins?|hours?|hrs?)\s+(before|after)\s+(\d{1,2}:\d{2}|\d{3,4}|\d{1,2})(?:\s*([ap])\.?m\.?)?(?!\d)/i.exec(text);
  if (!m) return null;
  const offset = Number(m[1]) * (/^(?:hour|hr)/i.test(m[2]) ? 60 : 1);
  if (!offset || offset > 1440) return { text:invalid };
  const raw = m[4], digits = raw.replace(':','');
  const hour = Number(digits.length > 2 ? digits.slice(0,-2) : digits);
  const min = digits.length > 2 ? Number(digits.slice(-2)) : 0;
  const followPeriod = text.slice(m.index+m[0].length).match(/\b([ap])\.?m\.?\b/i)?.[1];
  const qualifier = text.slice(m.index+m[0].length);
  const spokenPeriod = /\b(?:evening|afternoon|tonight)\b/i.test(qualifier) ? 'p' : /\bmorning\b/i.test(qualifier) ? 'a' : '';
  const period = (m[5] || followPeriod || spokenPeriod).toLowerCase();
  const anchor = explicitAnchor(text,now);
  if (hour > 23 || min > 59 || (period && (hour<1 || hour>12))) return {text:invalid};
  const isAmbiguous = !period && hour>=1 && hour<=12 && !/^0\d{3}$/.test(digits);
  if ((!anchor || isAmbiguous)) return {text:!anchor && isAmbiguous ? promptForMissing :
    !anchor ? addMayNeedDate : 'I can add this in Dexerion Tasks. Is the time AM or PM? Nothing has been added yet.', clarification:true};
  const hh = period ? (hour % 12)+(period === 'p' ? 12 : 0) : hour;
  const anchorTime = String(hh).padStart(2,'0')+':'+String(min).padStart(2,'0');
  try {
    const epoch = dueMsFromParts(anchor,anchorTime).dueMs;
    if (formatTime(new Date(epoch)) !== anchorTime) return {text:invalid};
    const expected = new Date(epoch + offset * 60000 * (m[3].toLowerCase()==='before' ? -1 : 1));
    const date = formatDate(expected), time = formatTime(expected);
    if (dueMsFromParts(date,time).dueMs !== expected.getTime()) return {text:invalid};
    return { date,time };
  } catch { return { text:invalid }; }
}
function prepare(call, current, prior, now = Date.now()) {
  const text = String(current || '').trim();
  if (!text || text.length > 700 || blocked.test(text)) return {text:invalid};
  const evidence = prior ? prior + ' ' + text : text;
  const p = call?.input, name = call?.name;
  if (blocked.test(evidence) || !ids.has(name) || !keyMatch(p,Object.keys(catalog.find(t=>t.id===name).params))) return {text:invalid};
  if (prior && name!=='manage_tasks') return {text:invalid};
  if (name==='manage_tasks') {
    if (p.action === 'add') {
      if (!/\b(?:add|create|make|remind|pencil|schedule|jot|put|need|to-do|note)\b/i.test(evidence)) return {text:invalid};
      const relative = relativeDue(evidence,now);
      const named = relative && /\b(?:called|named)\s+(.+?)(?:\s+(?:with\s+)?(?:high|medium|low)\s+priority\b|[.!?]?$)/i.exec(prior || text);
      if (named && named[1].trim().replace(/^["“']|["”']$/g,'').toLowerCase()!==String(p.title || '').toLowerCase()) return {text:invalid};
      if (relative?.text) return relative;
      if (!relative && (!p.date || !dateWords.test(evidence))) return {text:addMayNeedDate,clarification:true};
      const anchor = explicitAnchor(evidence,now);
      if (!relative && anchor && anchor!==p.date) return {text:invalid};
      if (relative && (p.date!==relative.date || p.time!==relative.time))
        return {text:'I couldn’t verify the proposed date and time against your request. Nothing has been added.'};
    }
    const cmd = validateTaskSkill(p);
    if (!cmd || (cmd.action==='list' && !/\b(?:tasks?|checklist|to[ -]?do|reminders?)\b/i.test(evidence)) ||
        (['complete','reopen'].includes(cmd.action) && !/\b(?:tick|finish|done|check off|cross off|complete|reopen|undo|open again)\b/i.test(evidence)) ||
        (cmd.input.priority && !/\b(?:priority|important|urgently?|low|medium|high)\b/i.test(evidence)) || (cmd.input.title && !evidence.toLowerCase().includes(cmd.input.title.toLowerCase()))) return {text:invalid};
    const input = cmd.input;
    const title = cmd.action==='list' ? 'Show your open tasks?' : ({add:'Add',complete:'Complete',reopen:'Reopen'}[cmd.action]+' task: '+input.title+'?');
    return {name,cmd,title,detail:cmd.action==='add' ?
      'Due '+input.date+(input.time?' at '+input.time:'')+(input.priority?', '+input.priority+' priority':'')+'. Only in this account.' :
      'Uses only this account’s Tasks list. Your tasks stay on this device.'};
  }
  if (name==='control_pomodoro') {
    const cmd = validatePomodoroSkill(p);
    if (!cmd || !/\b(?:timer|focus|pomodoro|work session|break|sprint|pause|resume|countdown)\b/i.test(text) || (cmd.phase==='break' && (cmd.sites.length || cmd.patch.sound || cmd.patch.workMin)) ||
        (cmd.action==='configure' && !/\b(?:defaults?|settings?|usually|each time|always)\b/i.test(text)) ||
        (cmd.action==='block' && !/\b(?:block|ban|keep out|disallow)\b/i.test(text)) ||
        (cmd.action==='unblock' && !/\b(?:unblock|allow|remove)\b/i.test(text))) return {text:invalid};
    return {name,cmd,...describePomodoroSkill(cmd)};
  }
  if (name==='manage_browser_bookmarks') {
    if (!['open','star_current','unstar'].includes(p.action) || !/\b(?:star(?:red)?|unstar|bookmarks?|favourites?|favorites?)\b/i.test(text)) return {text:invalid};
    if (p.action==='unstar' ? typeof p.title!=='string' || !/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,79}$/u.test(p.title) ||
      !text.toLowerCase().includes(p.title.toLowerCase()) : p.title!==undefined) return {text:invalid};
    return {name,cmd:p,title:p.action==='unstar'?'Remove the star for '+p.title+'?':p.action==='star_current'?'Star the current web page?':'Open Bookmarks?',
      detail:'Applies only to this browser account.'};
  }
  if (name==='list_browser_extensions' && /\bextensions?\b/i.test(text) && !/\b(?:install|remove|uninstall|enable|disable|turn off|turn on)\b/i.test(text.replace(/\binstalled\b/gi,'')))
    return {name,cmd:p,title:'Show installed extensions?',detail:'Extension names and status stay on this device.'};
  if (name==='manage_browser_tabs' && ['new_blank','duplicate_current'].includes(p.action) && /\btabs?\b/i.test(text) &&
      (p.action==='duplicate_current' ? /\b(?:duplicate|copy|clone|another copy)\b/i.test(text) : /\b(?:new|blank|fresh)\b/i.test(text)))
    return {name,cmd:p,title:p.action==='new_blank'?'Open a blank tab?':'Duplicate this web tab?',detail:'Applies to the current regular browser window.'};
  if (name==='open_browser_library' && pages.includes(p.page)) return {name,cmd:p,title:'Open '+p.page+'?',detail:'Opens the built-in browser page.'};
  if (name==='set_browser_theme' && /\b(?:switch|change|turn|use|prefer|make|want|set|flip|enable|apply)\b/i.test(text) && ['light','dark'].includes(p.theme) && new RegExp('\\b'+p.theme+'\\b','i').test(text))
    return {name,cmd:p,title:'Switch Dexerion to '+p.theme+' mode?',detail:'Applies to the browser, including the address bar and sidebars.'};
  if (name==='clear_browser_history' && /\b(?:clear(?:ed|ing)?|eras(?:e|ed|ing)|delet(?:e|ed|ing)|wip(?:e|ed|ing)|remov(?:e|ed|ing))\b/i.test(text) &&
      /\b(?:history|browsing data)\b/i.test(text) && !/\b(?:today|yesterday|last|past|except|since|before|after|only|cookies?|passwords?|downloads?|bookmarks?|chats?|account data)\b/i.test(text))
    return {name,cmd:p,title:'Clear all browsing history?',detail:'This removes visited pages and top sites in this account. It does not clear other data.'};
  return {text:invalid};
}

function runTimer(cmd,timer,basic,directFocus) {
  const reply = (text,ok=true) => ({text,ok});
  if (cmd.action==='start' && timer.state().phase!=='idle') return reply('A Focus Timer is already active. Nothing changed.',false);
  if (cmd.action==='start' && cmd.phase==='work') {
    const current=timer.state();
    const text=directFocus.execute({
      workMin:cmd.patch.workMin ?? current.workMin, breakMin:cmd.patch.breakMin ?? current.breakMin,
      ...(cmd.patch.sound ? {sound:cmd.patch.sound} : {}),
      ...(cmd.sites.length ? {blocklist:cmd.sites} : {}),
    },timer);
    return reply(text,timer.state().phase==='work');
  }
  if (cmd.action==='configure') {
    timer.configure(cmd.patch);
    return reply('Updated the saved Focus Timer defaults.');
  }
  if (cmd.action==='block' || cmd.action==='unblock') {
    for(const site of cmd.sites) cmd.action==='block' ? timer.addBlock(site) : timer.removeBlock(site);
    return reply((cmd.action==='block'?'Added ':'Removed ')+cmd.sites.join(', ')+' in the Focus Timer’s blocked sites.');
  }
  const result = basic(cmd.action,cmd.action==='start'?{phase:'break',minutes:cmd.patch.breakMin}:{});
  if (!result.ok) return reply(result.error,false);
  const s=result.state;
  if (s.phase==='idle') return reply('The Focus Timer is idle.');
  const seconds=Math.ceil(s.remainMs/1000);
  return reply('The '+s.phase+' timer is '+(s.running?'running':'paused')+' with '+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0')+' left.');
}

module.exports = {catalog,ids,prepare,relativeDue,runTimer,escape,blocked};
