'use strict';

// This does not route a phrase to a tool. The provider chose control_pomodoro;
// check supplied settings against the actual request before offering consent.
// A 40/10 split is not permission for 10/40 (or saved defaults).
const small='zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const tens='twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const numbers=new Map([...small.map((w,i)=>[w,i]),...tens.map((w,i)=>[w,20+10*i])]);
const words=new RegExp('\\b('+[...numbers.keys()].join('|')+')(?:(?:-| )('+small.slice(1,10).join('|')+'))?\\b','gi');
function numeric(text) {
  return text.toLowerCase().replace(/\b(?:a )?quarter of an hour\b/g,'15 minutes')
    .replace(/\bhalf (?:an |a )?hour\b/g,'30 minutes').replace(/\ban hour\b/g,'60 minutes')
    .replace(/\ba minute\b/g,'1 minute')
    .replace(words,(original,major,minor)=>minor && !tens.includes(major)?original:String(numbers.get(major)+(numbers.get(minor)||0)));
}
const phase='(work(?:ing)?|focus(?:ing)?|study(?:ing)?|concentrat(?:e|ing)|rest(?:ing)?|break)';
const left=new RegExp('\\b'+phase+'(?: (?:phase|interval|timer|sprint|session|block))?\\s*(?:(?:for|to|of|at)\\s+)?$');
const right=new RegExp('^[ -]*(?:(?:of|to)\\s+)?(?:take a )?'+phase+'\\b');
const keyOf=word=>/^(rest|break)/.test(word)?'breakMin':'workMin';
function durations(source,command) {
  const text=numeric(source), values=new Map(), used=new Set();
  const tokens=[...text.matchAll(/(?<![\w.-])(\d+(?:\.\d+)?)[ -]*(minutes?|mins?|m|hours?|hrs?|h|seconds?|secs?)\b/g)];
  // "A 40/10 Pomodoro" convention: work first, break second.
  const split=/\b(\d{1,3})\s*\/\s*(\d{1,3})\b/.exec(text);
  if(split && /\b(?:pomodoro|promodoro|focus|timer)\b/.test(text)) {
    if(tokens.length) return false;
    return command.patch.workMin===Number(split[1]) && command.patch.breakMin===Number(split[2]);
  }
  for (const token of tokens) {
    const start=token.index,end=start+token[0].length;
    const l=left.exec(text.slice(0,start)), r=right.exec(text.slice(end));
    // One label must not be lent to the next interval as well ("40 min
    // work 10 min break"). Match only immediately adjacent phase words.
    const labels=[];
    if(l) labels.push({key:keyOf(l[1]),at:l.index});
    if(r) labels.push({key:keyOf(r[1]),at:end+r[0].lastIndexOf(r[1])});
    const available=labels.filter(x=>!used.has(x.at));
    const scope=available[0];
    if(!scope && tokens.length!==1) return false;
    const key=scope?.key || (command.phase==='break'?'breakMin':'workMin');
    const minutes=Number(token[1])*(token[2][0]==='h'?60:token[2][0]==='s'?1/60:1);
    if(!Number.isInteger(minutes) || values.has(key) || command.patch[key]!==minutes) return false;
    values.set(key,minutes);if(scope) used.add(scope.at);
  }
  for(const key of ['workMin','breakMin']) if(Object.hasOwn(command.patch,key) && !values.has(key)) return false;
  if(command.action==='start' && values.size) {
    // A break mentioned as the next interval doesn't start this session in
    // the break phase. If phase order is ambiguous, clarify rather than run.
    const first=values.keys().next().value;
    if((command.phase==='break'?'breakMin':'workMin')!==first) return false;
  }
  return true;
}

const names=new Map(Object.entries({facebook:'facebook.com',instagram:'instagram.com',isntagram:'instagram.com',
  youtube:'youtube.com',reddit:'reddit.com',tiktok:'tiktok.com',twitch:'twitch.tv',discord:'discord.com',
  x:'x.com',twitter:'twitter.com',linkedin:'linkedin.com'}));
const sounds={drizzlo:/\bdrizzlo\b/,glidelo:/\b(?:glidelo|gidelo)\b/,cuphaze:/\bcuphaze\b/,nodland:/\bnodland\b/,
  rain:/\brain(?:fall)?\b/,white:/\bwhite(?: noise)?\b/,brown:/\b(?:brown(?: noise)?|deep hum)\b/,pad:/\b(?:ambient )?pad\b/,
  off:/\b(?:silent|silence|mute|no (?:audio|sound|music)|(?:sound|music|audio) off)\b/};
function siteClause(text) {
  // Only the block clause, not sites in an unrelated exercise/study request.
  const after=/\b(?:unblock|block(?:ing)?|disallow|allow|stay off|avoid|keep me (?:off|away from))\s+(?!(?:for|of|to|with|at|while|session)\b)([^;!?]+)/.exec(text);
  const keep=/\bkeep\s+([^;!?]+?)\s+(?:out of (?:the way|reach)|off limits)\b/.exec(text);
  const before=/([^;!?]+?)\s+blocked\b/.exec(text);
  return after?after[1].split(/\b(?:play(?:ing)?|sound|volume|while|during|because|for my|in (?:my|the))\b/)[0]:
    keep?keep[1]:before?before[1].split(/\bwith\b/).at(-1):'';
}
function sitesIn(clause,proposed) {
  const named=new Set();
  if(/\b(?:except|unless|excluding|only if|but not|without|or)\b/.test(clause)) return null;
  const explicit=Boolean(clause.trim()) && !/^(?:for|of|to|with|at)\s/.test(clause.trim());
  const prose=clause.replace(/(?:https?:\/\/[^\s,;]+|(?:[a-z\d-]+\.)+[a-z]{2,}(?:[/?#][^\s,;]*)?)/gi,token=>{
    try {
      const u=new URL(token.includes('://')?token:'https://'+token);
      if(!u.username && !u.password) named.add(u.hostname.replace(/^www\./,'').replace(/\.$/,''));
    } catch {}
    return ' ';
  });
  const ordinary=new Set(['and','or','the','site','sites','websites','please','on','my','list','them','from','me','out']);
  for(const word of prose.match(/\b[a-z]+\b/g)||[]) {
    if(ordinary.has(word)) continue;
    const key=word.startsWith('and') && names.has(word.slice(3)) ? word.slice(3) : word;
    if(names.has(key)) named.add(names.get(key));
    else if(proposed.includes(key+'.com') && key.length>=3) named.add(key+'.com');
    else if(explicit) return null;
  }
  return named;
}
function settingsMatch(source,command) {
  const text=source.toLowerCase();
  if(!['start','configure','block','unblock'].includes(command.action)) return true;
  if(command.action!=='start' && /\b(?:temporary|temporarily|(?:just|only|for) (?:this|one) (?:session|sprint|focus block))\b/.test(text)) return false;
  const clause=siteClause(text);
  const controls=(clause?text.replace(clause,' '):text).replace(/https?:\/\/[^\s,;]+/g,' ');
  if(!durations(controls,command)) return false;
  if(command.action==='start' && command.phase==='break' && !/\b(?:rest|break|unwind)\b/.test(controls)) return false;
  const sites=sitesIn(clause,command.sites);
  if(!sites || command.sites.length!==sites.size || command.sites.some(host=>!sites.has(host))) return false;
  const namedSounds=Object.entries(sounds).filter(([,cue])=>cue.test(controls)).map(([id])=>id);
  if(command.patch.sound!==undefined && !namedSounds.includes(command.patch.sound)) return false;
  if(command.patch.sound===undefined && namedSounds.length && /\b(?:play|sound|noise|listen|drizzlo|cuphaze|nodland|gl?idelo)\b/.test(controls)) return false;
  const levels=[...numeric(controls).matchAll(/(?<![\d.-])(\d{1,3})\s*(?:%|percent\b|per cent\b)/g)].map(m=>Number(m[1]));
  if(levels.length && (levels.length!==1 || command.patch.volume!==levels[0])) return false;
  if(command.patch.volume!==undefined && (!levels.length || (command.patch.sound===undefined &&
      !/\b(?:volume|noise|sound|audio|music|louder|quieter)\b/.test(controls)))) return false;
  return true;
}

// Guard only clearly attached time qualifiers after a real provider-selected
// timer start; this neither selects the tool nor parses a schedule. "Tomorrow's
// rehearsal" is a purpose, not a time to start today's countdown.
const timerAnchor=/\b(?:start(?:ing)?|begin(?:ning)?|kick off|launch|set(?: up)?|give me|pomodoro|promodoro|timer|(?:focus|work|study) (?:session|block|sprint)|focus for|concentrat(?:e|ing))\b/g;
const leadingTime=/^(?:(?:please|(?:hey )?dexi|ok(?:ay)?|(?:can|could|would) you)[,\s]+)*$/;
const leadingStart=/^(?:(?:please|(?:can|could|would) you|let's)\s+)*(?:start|begin|launch|set|give me|kick off|focus for)\b/;
const requestLead=/^(?:please\s+)?(?:(?:i|we)(?:\s+(?:want|need)|(?:'d| would)\s+like)|(?:can|could|may) (?:i|we)\s+(?:have|get))\s+/;
const requestedSession=/^(?:(?:you\s+)?to\s+(?:(?:start|begin|launch|set)\s+)?)?(?:(?:a|an|the|my|our)\s+)?(?:\d{1,3}[ -]+(?:minutes?|mins?|hours?|hrs?)\s+(?:(?:of|to)\s+)?)?(?:timer|p(?:ro|o)modoro|focus|concentrat(?:e|ing)|(?:work|study) (?:session|block|sprint))\b/;
function leadingTimerRequest(text) {
  if (leadingStart.test(text)) return true;
  const lead=requestLead.exec(text);
  return Boolean(lead && requestedSession.test(text.slice(lead[0].length)));
}
const otherPurpose=/\b(?:because\b|so (?:that|i|we|you)\b|(?:to prep(?:are)?|in preparation for|while|until)\b|for (?:my|our|your|their|his|her|the|tomorrow's|tonight's)\s|(?:block(?:ing)?|play(?:ing)?|keep me off|stop|end(?:ing|s)?|finish)\s)/;
const month='(?:january|february|march|april|may|june|july|august|september|october|november|december)';
const ordinal='\\d{1,2}(?:st|nd|rd|th)?';
const day='(?:tomorrow|tomorow|tmrw|tonight|later(?: today)?|not (?:now|yet)|next (?:week|month|year|weekend|time)|this (?:morning|afternoon|evening|weekend)|(?:(?:next|this) )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|\\d{4}-\\d\\d-\\d\\d|'+month+' '+ordinal+'|'+ordinal+' (?:of )?'+month+')';
const clock='(?:\\d{1,2}:\\d\\d(?:\\s*(?:am|pm))?|\\d{1,2}(?:\\s*\\d\\d)?\\s*(?:am|pm)|noon|midday|midnight)';
const delay='(?:in|after)\\s+(?:(?:(?:about|roughly)\\s+)?(?:\\d{1,3}|a few|a couple of)\\s*(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?)|a (?:bit|while|moment))';
const startQualifier=new RegExp('\\b(?:(?<day>(?:on\\s+)?'+day+')\\b|(?:(?:at|for|around|by)\\s+)?'+clock+'\\b|'+delay+'\\b|'+
  '(?:at|around|by)\\s+\\d{1,2}(?![\\w.:/%-]|\\s*(?:%|percent\\b|per cent\\b|minutes?\\b|mins?\\b|hours?\\b))|'+
  'not\\s+until(?=\\s+[a-z\\d])|'+
  "(?<trigger>(?:(?:when(?:ever)?|once|after)\\s+[a-z]|(?:at|during)\\s+(?:(?:my|our|the)\\s+)?(?:next|tomorrow's|tonight's)\\s+[a-z]|(?:at|by)\\s+(?:the\\s+)?(?:start|beginning|end)\\s+of\\s+[a-z])))",'g');
const dayFollower=/^(?:\d|[^a-z]|(?:at|around|after|before|by|in|on|next|morning|afternoon|evening|night|please|thanks|maybe|perhaps|start|begin|set|launch|focus|for|with|and|or|can|could|would)\b)/;
function explicitDelayedStart(source) {
  const clean=numeric(source.replace(/"[^"\r\n]*"|“[^”\r\n]*”/g,' ')
    .replace(/[’]/g,"'").replace(/\b([ap])\.\s*m\.?/gi,'$1m')
    .replace(/https?:\/\/[^\s,;]+|(?:[a-z\d-]+\.)+[a-z]{2,}(?:[/?#][^\s,;]*)?/gi,' '));
  for (const part of clean.split(/[;!?\n]+|\.(?=\s|$)/)) {
    for (const m of part.matchAll(startQualifier)) {
      const before=part.slice(0,m.index).trimStart();
      const after=part.slice(m.index+m[0].length);
      if (m.groups.day && (/^'s\b/.test(after) || after.trim()&&!dayFollower.test(after.trimStart()))) continue;
      if (leadingTime.test(before)) {
        const rest=after.replace(startQualifier,' ').replace(/^[\s,–—-]+/,'').trimEnd();
        const boundary=after.indexOf(',');
        if (/^(?:please|thanks)?$/.test(rest) || leadingTimerRequest(rest) ||
            (boundary>=0 && leadingTimerRequest(after.slice(boundary+1).trimStart()))) return true;
      }
      const anchor=[...before.matchAll(timerAnchor)].at(-1);
      if (!anchor) continue;
      const attached=before.slice(anchor.index+anchor[0].length);
      if (otherPurpose.test(attached)) continue;
      // A condition on a following break describes the later phase, not
      // the reviewed start. Keep the existing work/break grounding intact.
      if ((m.groups.trigger || m[0].startsWith('after ')) && /\b(?:with|then|followed by)\b[^,]*\b(?:break|rest)\b/.test(attached)) continue;
      return true;
    }
  }
  return false;
}

module.exports={settingsMatch,explicitDelayedStart};
