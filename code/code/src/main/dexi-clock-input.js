'use strict';

// Used after the provider selects Tasks, not to recognise commands or choose
// a tool. Return a local wall clock, "" for no clock, or null for ambiguity.
const CLOCK = String.raw`(?:(?<hour>\d{1,2})(?:\s*:\s*|\s+)(?<min>\d{2})|(?<packed>\d{3,4})|(?<bare>\d{1,2}))(?:\s*(?<period>[ap])\.?m\.?)?(?![\w:/-])`;
const source = String.raw`\b(?:(?:at|by|before|after)\s+)${CLOCK}|\b(?<named>noon|midnight)\b|\b(?=\d{1,2}\s*:|\d{1,4}(?:\s+\d{2})?\s*[ap]\.?m\b)${CLOCK.replaceAll('(?<','(?<loose')}`;
function clockParts(text) {
  const tokens=[];
  for (const m of text.matchAll(new RegExp(source,'gi'))) {
    const g=m.groups;
    if (g.named) {
      tokens.push({hour:g.named.toLowerCase()==='noon'?12:0, minute:0, period:'', twentyFour:true});
      continue;
    }
    const packed=g.packed ?? g.loosepacked;
    const hour=g.hour ?? g.loosehour ?? g.bare ?? g.loosebare ?? packed?.slice(0,-2);
    const minute=Number(g.min ?? g.loosemin ?? packed?.slice(-2) ?? 0);
    const period=(g.period ?? g.looseperiod ?? '').toLowerCase();
    const twentyFour=/^0\d$/.test(hour) || (m[0].includes(':') && hour.length===2 && !period);
    tokens.push({hour:Number(hour),minute,period,twentyFour});
  }
  return tokens;
}
const hints = text => new Set([...text.matchAll(/\b(a\.?m|p\.?m|morning|afternoon|evening|tonight)\b/ig)]
  .map(m=>/^(a\.?m|morning)$/i.test(m[0])?'a':'p'));
function resolveClock({hour,minute,period,twentyFour}, qualifiers) {
  if (qualifiers.size>1 || (period && qualifiers.size===1 && !qualifiers.has(period))) return null;
  if (!period && hour>=1 && hour<=12 && (!twentyFour || qualifiers.size)) {
    if (qualifiers.size!==1) return null;
    period=[...qualifiers][0];
  }
  if (minute>59 || hour>23 || (period && (hour<1 || hour>12)) ||
      (!period && qualifiers.size && !qualifiers.has(hour<12?'a':'p'))) return null;
  if (period) hour=hour%12+(period==='p'?12:0);
  return String(hour).padStart(2,'0')+':'+String(minute).padStart(2,'0');
}
const nightWording=/\b(?:at\s+night|tonight)\b/i;
function nightAtTwelve(text) {
  return nightWording.test(text) && clockParts(text).some(clock=>clock.hour===12);
}
function typedClock(text) {
  const clocks=clockParts(text);
  if (clocks.length!==1) return clocks.length ? null : '';
  if (clocks[0].hour===12 && nightWording.test(text)) return null;
  return resolveClock(clocks[0],hints(text));
}
// A standalone answer to a pending time question can supply PM in words.
// It is not a tool selector or permission to change a date, task or clock.
const nightPeriodReply = text => /^\s*(?:at\s+night|tonight)(?:\s+works(?:\s+for\s+me)?|,?\s+(?:please|thanks))?[.!?]?\s*$/i.test(text);

// A verified reply may supply the period, repeat the original clock with a
// meridiem, or restate it in 24-hour form. A different clock is not an answer.
function clarifiedClock(original,reply) {
  const clocks=clockParts(original);
  if (clocks.length!==1 || hints(original).size || typedClock(original)!==null) return null;
  const clock=clocks[0];
  if (clock.period || clock.twentyFour || clock.hour<1 || clock.hour>12) return null;
  const night=nightPeriodReply(reply);
  // Twelve at night is not twelve PM. Day rollover needs an exact date.
  if (night && clock.hour===12) return null;
  const answered=night ? resolveClock({...clock,period:'p'},new Set()) : typedClock(reply);
  return answered && ['a','p'].some(period=>resolveClock({...clock,period},new Set())===answered) ? answered : null;
}
// The model decides whether context supports AM/PM. Locally verify that
// its proposal only fills the missing period of one user-typed clock.
function inferredClock(text,meridiem) {
  if (meridiem!=='am' && meridiem!=='pm') return null;
  const clocks=clockParts(text);
  if (clocks.length!==1 || hints(text).size || typedClock(text)!==null) return null;
  const clock=clocks[0];
  if (clock.period || clock.twentyFour || clock.hour<1 || clock.hour>12) return null;
  return resolveClock({...clock,period:meridiem[0]},new Set());
}
module.exports={typedClock,clarifiedClock,inferredClock,nightPeriodReply,nightAtTwelve};
