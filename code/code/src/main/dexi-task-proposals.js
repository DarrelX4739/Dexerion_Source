'use strict';

// The model has already selected real manage_tasks functions. Match each
// proposed record back to a separate clause in the user's own words before a
// single consent card. No cross-clause borrowing of dates, times or priority.
const { validateTaskSkill }=require('./dexi-native-intents');
const { MAX_TASKS,hasTaskScheduleCondition }=require('./dexi-task-batch');
const { relativeDue,explicitTaskZone,maskTaskQuotes,markedTaskTitleAt }=require('./dexi-relative-due');
const nonLocalZone=Symbol('non-local task time zone');
const {readDate}=require('./dexi-calendar-date');
const COMMON_DATE=/\b(?:both|all(?: (?:of )?(?:them|these|those|my tasks))?|each)(?:\s+(?:are|due|for|by|on|on the|need to be done))*\s+(today|tonight|tomorrow|yesterday|\d{4}-\d{2}-\d{2})\b/i;
const PUNCT=/[;\n]|\b(?:and|plus|also)\b|,/ig;

function typedSpan(text,title) {
  const escaped=title.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const word='[\\p{L}\\p{N}_]';
  const found=[...text.matchAll(new RegExp('(?<!'+word+')'+escaped+'(?!'+word+')','giu'))];
  if (found.length!==1) return null;
  return {start:found[0].index,end:found[0].index+found[0][0].length};
}
const unsafeControls = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
function batchAuthorityText(text,titles) {
  if (!Array.isArray(titles) || titles.length<2 || titles.length>MAX_TASKS ||
      titles.some(title=>typeof title!=='string' || !title || title.length>200)) return text;
  const spans=new Map();
  for (const title of titles) {
    const span=typedSpan(text,title);
    if (span) spans.set(span.start,{...span,title});
  }
  // Only an exact, uniquely grounded, explicitly marked title can supply
  // literal data. Other quotes, modifiers and controls stay visible.
  return maskTaskQuotes(text,(quote,start)=>{
    const span=spans.get(start+1);
    return Boolean(span && span.end===start+quote.length-1 && quote.slice(1,-1)===span.title &&
      !unsafeControls.test(quote) && markedTaskTitleAt(text,start));
  });
}
const {typedClock}=require('./dexi-clock-input');
function itemsFromCalls(calls,text,at) {
  if (!Array.isArray(calls) || calls.length<2 || calls.length>MAX_TASKS || typeof text!=='string') return null;
  const items=[];
  for (const call of calls) {
    const cmd=validateTaskSkill(call.input);
    if (call.name!=='manage_tasks' || call.parseError || cmd?.action!=='add') return null;
    const span=typedSpan(text,cmd.input.title);
    if (!span) return null;
    items.push({...span,item:cmd.input});
  }
  const authority=batchAuthorityText(text,items.map(({item})=>item.title));
  if (/\b(?:instead|rather than|or maybe|not|except|if)\b/i.test(authority) || hasTaskScheduleCondition(authority)) return null;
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
  const common=COMMON_DATE.exec(authority)?.[1];
  for (let i=0;i<items.length;i++) {
    const {item,start,end}=items[i];
    const clause=text.slice(slices[i],start)+' '+text.slice(end,slices[i+1]);
    if (explicitTaskZone(clause)) return nonLocalZone;
    const rel=relativeDue(clause,at);
    if (rel) {
      if (!rel.date || rel.date!==item.date || rel.time!==item.time) return null;
    } else {
      const date=readDate(clause+(common?' '+common:''),at);
      if (!date || date!==item.date) return null;
      if (typedClock(clause)!==(item.time||'')) return null;
    }
    const priorities=new Set([...clause.matchAll(/\b(high|medium|low)[ -]+priority\b/gi)].map(m=>m[1].toLowerCase()));
    if (priorities.size>1 || (priorities.size===1 ? !priorities.has(item.priority) : item.priority!==undefined)) return null;
  }
  return items.map(({item})=>item);
}
module.exports={itemsFromCalls,typedClock,typedSpan,nonLocalZone,batchAuthorityText};
