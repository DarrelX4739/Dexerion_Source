'use strict';

// Ground a model's proposed DATE against the user's own local calendar, not
// UTC or the provider's clock. Never treat a month/weekday name as proof of
// an arbitrary date. Multiple descriptions must agree; do not pick a
// day/month order for e.g. "3/4" without another unambiguous anchor.
const weekdays='sunday monday tuesday wednesday thursday friday saturday'.split(' ');
const months='january february march april may june july august september october november december'.split(' ');
const number={a:1,an:1,one:1,two:2,three:3,four:4,five:5,six:6,seven:7};
const fmt=d=>[d.getFullYear(),d.getMonth()+1,d.getDate()].map((n,i)=>String(n).padStart(i?2:4,'0')).join('-');
function noon(y,m,d) {
  const out=new Date(y,m-1,d,12);
  return out.getFullYear()===y && out.getMonth()===m-1 && out.getDate()===d ? out:null;
}
function shift(date,count) {const out=new Date(date);out.setDate(out.getDate()+count);return out;}
function weekdayIndex(date) {return (date.getDay()+6)%7;}
function forMonthDay(origin,month,day,year) {
  if(year!==undefined) {const d=noon(Number(year),month,day);return d?[fmt(d)]:[];}
  for (let y=origin.getFullYear();y<=origin.getFullYear()+8;y++) {
    const d=noon(y,month,day);
    if(d && d>=origin) return [fmt(d)];
  }
  return [];
}
const monthName=months.map(m=>m.slice(0,3)+'(?:'+m.slice(3)+')?').join('|').replace('sep(?:tember)?','sep(?:t|tember)?');
const dayFirst=new RegExp('\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?('+monthName+')\\b\\.?(?:,?\\s+(\\d{4})\\b)?','ig');
const monthFirst=new RegExp('\\b('+monthName+')\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4})\\b)?','ig');
function readDate(text,now) {
  if(typeof text!=='string' || text.length>3000) return null;
  const base=new Date(now);if(!Number.isFinite(base.getTime())) return null;
  text=text.replace(/\b(?:tomorow|tommorow|tommorrow|tmrw)\b/gi,'tomorrow');
  base.setHours(12,0,0,0);
  const checks=[], add=(dates)=>checks.push(new Set(dates));
  for(const m of text.matchAll(/\b(\d{4})-(\d\d)-(\d\d)\b/g)) add(forMonthDay(base,+m[2],+m[3],m[1]));
  for(const m of text.matchAll(/\b(today|tomorrow|tonight|yesterday)\b/ig))
    add([fmt(shift(base,{tomorrow:1,yesterday:-1}[m[1].toLowerCase()]||0))]);
  for(const m of text.matchAll(/\bin (\d{1,3}|a|an|one|two|three|four|five|six|seven) (days?|weeks?|months?|years?)\b/ig)) {
    const count=number[m[1].toLowerCase()] ?? Number(m[1]),unit=m[2].toLowerCase()[0];
    if(unit==='d'||unit==='w') add([fmt(shift(base,count*(unit==='w'?7:1)))]);
    else {
      const d=new Date(base),old=d.getDate();d.setDate(1);
      d.setMonth(d.getMonth()+count*(unit==='y'?12:1));
      d.setDate(Math.min(old,new Date(d.getFullYear(),d.getMonth()+1,0).getDate()));add([fmt(d)]);
    }
  }
  for(const m of text.matchAll(dayFirst)) add(forMonthDay(base,1+months.findIndex(x=>x.startsWith(m[2].slice(0,3).toLowerCase())),+m[1],m[3]));
  for(const m of text.matchAll(monthFirst)) add(forMonthDay(base,1+months.findIndex(x=>x.startsWith(m[1].slice(0,3).toLowerCase())),+m[2],m[3]));
  for(const m of text.matchAll(/(?<![\d/-])(\d{1,2})([/-])(\d{1,2})(?:\2(\d{4}))?(?![\d/-])/g)) {
    add([...forMonthDay(base,+m[3],+m[1],m[4]),...forMonthDay(base,+m[1],+m[3],m[4])]);
  }
  const names=[...text.matchAll(/\b(?:(next|this|last|coming)\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/ig)];
  const week=/\b(next|this|last) week\b/i.exec(text)?.[1].toLowerCase();
  const start=shift(base,-weekdayIndex(base)+(week==='last'?-7:week==='next'?7:0));
  if(checks.length) {
    let values=[...checks[0]].filter(d=>checks.every(s=>s.has(d)));
    values=values.filter(iso=>{
      const date=new Date(iso+'T12:00:00');
      return names.every(m=>weekdays[date.getDay()]===m[2].toLowerCase()) &&
        (!week || (date>=start && date<shift(start,7)));
    });
    return values.length===1?values[0]:null;
  }
  for(const m of names) {
    const target=weekdays.indexOf(m[2].toLowerCase()),modifier=m[1]?.toLowerCase();
    const ahead=(target-base.getDay()+7)%7;
    if(week) add([fmt(shift(start,(target+6)%7))]);
    else if(modifier==='last') add([fmt(shift(base,ahead-7))]);
    else if(modifier==='this') add([fmt(shift(start,(target+6)%7))]);
    else {
      const near=fmt(shift(base,ahead||((modifier==='next'||modifier==='coming')?7:0)));
      if(modifier==='next') add([near,fmt(shift(start,7+(target+6)%7))]);
      else add([near]);
    }
  }
  if(!checks.length) return null;
  const values=[...checks[0]].filter(d=>checks.every(s=>s.has(d)));
  return values.length===1?values[0]:null;
}
module.exports={readDate};
