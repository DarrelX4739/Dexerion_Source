'use strict';

// The model has already selected real manage_tasks functions. Match each
// proposed record back to a separate clause in the user's own words before a
// single consent card. No cross-clause borrowing of dates, times or priority.
const { validateTaskSkill }=require('./dexi-native-intents');
const { MAX_TASKS }=require('./dexi-task-batch');
const { relativeDue }=require('./dexi-relative-due');
const LITERAL_DATE=/\b(?:today|tonight|tomorrow|yesterday|\d{4}-\d{2}-\d{2})\b/ig;
const COMMON_DATE=/\b(?:both|all(?: (?:of )?(?:them|these|those|my tasks))?|each)(?:\s+(?:are|due|for|by|on|on the|need to be done))*\s+(today|tonight|tomorrow|yesterday|\d{4}-\d{2}-\d{2})\b/i;
const PUNCT=/[;\n]|\b(?:and|plus|also)\b|,/ig;

function calendarDay(token,at) {
  if (/^\d/.test(token)) return token;
  const date=new Date(at);
  const offset={tomorrow:1,yesterday:-1}[token.toLowerCase()]||0;
  date.setDate(date.getDate()+offset);
  return [date.getFullYear(),date.getMonth()+1,date.getDate()].map((n,i)=>String(n).padStart(i?2:4,'0')).join('-');
}
function typedSpan(text,title) {
  const escaped=title.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const word='[\\p{L}\\p{N}_]';
  const found=[...text.matchAll(new RegExp('(?<!'+word+')'+escaped+'(?!'+word+')','giu'))];
  if (found.length!==1) return null;
  return {start:found[0].index,end:found[0].index+found[0][0].length};
}
// Returns the visible wall-clock time, an empty string for no numeric clock,
// or null for an invalid/ambiguous clock. 7pm and 19:00 are unambiguous;
// a bare “at 7” needs the local AM/PM clarification. Only explicit fields,
// outside a verbatim task title, are candidates.
function typedClock(text) {
  const times=[...text.matchAll(/\b(?:at\s+)?(\d{1,2}:\d{2})(?:\s*([ap])\.?m\.?)?(?![\d:])|\b(\d{1,2})\s*([ap])\.?m\.?\b|\b(noon|midnight)\b|\bat\s+(\d{1,4})(?![:\d/-])\b/ig)];
  if (times.length!==1) return times.length ? null : '';
  const t=times[0];
  if (t[5]) return t[5].toLowerCase()==='noon'?'12:00':'00:00';
  const raw=t[1]||t[3]||t[6], packed=t[6] && raw.length>2;
  const parts=raw.includes(':')?raw.split(':'):packed?[raw.slice(0,-2),raw.slice(-2)]:[raw,'00'];
  let hour=Number(parts[0]); const minutes=Number(parts[1]);
  let period=(t[2]||t[4]||'').toLowerCase();
  if (!period && hour>=1 && hour<=12 && !packed && !/^0\d/.test(raw) && (!t[1] || /^\d:/.test(t[1]))) {
    const hints=new Set([...text.matchAll(/\b(a\.?m|p\.?m|morning|afternoon|evening|tonight)\b/ig)]
      .map(x=>/^(a\.?m|morning)$/i.test(x[0])?'a':'p'));
    if (hints.size!==1) return null;
    period=[...hints][0];
  }
  if (minutes>59 || hour>23 || (period && (hour<1 || hour>12))) return null;
  if (period) hour=hour%12+(period==='p'?12:0);
  return String(hour).padStart(2,'0')+':'+String(minutes).padStart(2,'0');
}
function itemsFromCalls(calls,text,at) {
  if (!Array.isArray(calls) || calls.length<2 || calls.length>MAX_TASKS || typeof text!=='string' ||
    /\b(?:instead|rather than|or maybe|not|except|if|unless)\b/i.test(text)) return null;
  const items=[];
  for (const call of calls) {
    const cmd=validateTaskSkill(call.input);
    if (call.name!=='manage_tasks' || call.parseError || cmd?.action!=='add') return null;
    const span=typedSpan(text,cmd.input.title);
    if (!span) return null;
    items.push({...span,item:cmd.input});
  }
  items.sort((a,b)=>a.start-b.start);
  const slices=[0];
  for (let i=1;i<items.length;i++) {
    const prev=items[i-1],next=items[i];
    if (prev.end>=next.start) return null;
    const split=[...text.slice(prev.end,next.start).matchAll(PUNCT)];
    if (!split.length) return null;
    // Prefer a semicolon/newline, otherwise the final conjunction or comma.
    const sep=split.find(s=>/[;\n]/.test(s[0])) || split.at(-1);
    slices.push(prev.end+sep.index);
  }
  slices.push(text.length);
  const common=COMMON_DATE.exec(text)?.[1];
  for (let i=0;i<items.length;i++) {
    const {item,start,end}=items[i];
    const clause=text.slice(slices[i],start)+' '+text.slice(end,slices[i+1]);
    const rel=relativeDue(clause,at);
    if (rel) {
      if (!rel.date || rel.date!==item.date || rel.time!==item.time) return null;
    } else {
      const dates=new Set([...clause.matchAll(LITERAL_DATE)].map(m=>calendarDay(m[0],at)));
      if (!dates.size && common) dates.add(calendarDay(common,at));
      if (dates.size!==1 || !dates.has(item.date)) return null;
      if (typedClock(clause)!==(item.time||'')) return null;
    }
    const priorities=new Set([...clause.matchAll(/\b(high|medium|low)[ -]+priority\b/gi)].map(m=>m[1].toLowerCase()));
    if (priorities.size>1 || (priorities.size===1 ? !priorities.has(item.priority) : item.priority!==undefined)) return null;
  }
  return items.map(({item})=>item);
}
module.exports={itemsFromCalls,typedClock};
