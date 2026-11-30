'use strict';

const { readingListMutation } = require('./dexi-route-intents');

const pages = Object.freeze({
  history:{host:'history',title:'Browsing History',cue:/\b(?:browsing|browser|web|visit(?:ed)?) (?:history|activity)\b|\b(?:my|the) history\b/i},
  downloads:{host:'downloads',title:'Downloads',cue:/\bdownloads?(?: (?:list|manager|page))?\b/i},
  reading_list:{host:'reading',title:'Reading List',cue:/\bread(?:ing)? list\b/i},
  saved_sessions:{host:'sessions',title:'Saved Sessions',cue:/\b(?:saved|browser|browsing|window) sessions?\b/i},
  recently_closed:{host:'recently-closed',title:'Recently Closed Tabs',cue:/\b(?:recently|just) closed (?:browser )?tabs?\b/i},
  privacy:{host:'privacy',title:'Privacy Dashboard',cue:/\bprivacy (?:dashboard|page|report)\b/i},
  files:{host:'files',title:'Files',cue:/\b(?:dexerion|browser|local) files\b|\b(?:my|the) files (?:page|library)\b/i},
  accounts:{host:'accounts',title:'Browser Accounts',cue:/\b(?:browser|dexerion|local) (?:accounts|profiles)\b/i},
});
const id='open_browser_library';
const definition={id,name:'Open a browser library',tier:2,availability:'ready',executor:'native_browser',
  description:'Open one built-in browser surface: browsing history, downloads, reading list, saved sessions, recently closed tabs, privacy dashboard, files or accounts. To show matching browsing history, supply only exact user-typed search words in query. This opens a local view and never sends history or file records back.',
  params:{section:{type:'string',enum:Object.keys(pages),required:true},query:{type:'string',max:100}}};
const opening=/\b(?:open|show|look (?:at|through)|bring up|pull up|find|see|go (?:in|into|to)|take me (?:in|into|to)|where (?:is|are)|view|browse|check|pull|search|list|navigate)\b/i;
function topic(text) {
  return opening.test(text) && Object.entries(pages).some(([section,page])=>page.cue.test(text) &&
    (section!=='reading_list' || !readingListMutation(text)));
}
function prepare(text,args,{conversational=false}={}) {
  if (!args || typeof args!=='object' || Array.isArray(args) ||
      Object.keys(args).some(key=>!['section','query'].includes(key)) ||
      typeof args.section!=='string' || !Object.hasOwn(pages,args.section)) return null;
  if (args.section==='reading_list' && readingListMutation(text)) return null;
  // Require exactly one relevant destination. "Show history and downloads"
  // is not permission to pick an arbitrary page.
  const named=Object.entries(pages).filter(([,page])=>page.cue.test(text));
  if (named.length>1 || (named.length===1 && named[0][0]!==args.section) ||
      (!conversational && (!named.length || !opening.test(text)))) return null;
  if (/\b(?:clear|delete|wipe|erase|remove|cancel|switch accounts?|sign (?:in|out)|open the file|resume a download)\b/i.test(text)) return null;
  const {host,title}=pages[args.section];
  let url='dexerion://'+host;
  let query='';
  if (args.query!==undefined) {
    if (host!=='history' || typeof args.query!=='string') return null;
    query=args.query.trim();
    if (!query || query.length>100 || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(query) ||
        !text.toLowerCase().includes(query.toLowerCase())) return null;
    const dest=new URL(url);
    dest.searchParams.set('q',query);
    url=dest.toString();
  }
  return {action:'open',title:'Open '+title+'?',detail:query?'Show browsing history matching “'+query+'” locally in Dexerion.':'Open this built-in page locally in Dexerion without changing anything.',url,label:title};
}
function execute(plan,open) {
  return open(plan.url)?{ok:true,text:'Opened '+plan.label+' in Dexerion.'}:{ok:false,error:'Could not open '+plan.label+'.'};
}

module.exports={id,definition,topic,prepare,execute};
