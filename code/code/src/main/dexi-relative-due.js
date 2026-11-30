'use strict';

const { dueMsFromParts } = require('./tasks');
const promptForMissing = 'I can add this in Dexerion Tasks. Which day should it be due, and is the time AM or PM? Nothing has been added yet.';
const addMayNeedDate = 'I can add this in Dexerion Tasks. What date should it be due? Nothing has been added yet.';
const invalid = 'I couldn’t match that to a safe browser action. Nothing was changed.';
const formatDate = date => [date.getFullYear(),date.getMonth()+1,date.getDate()].map((v,i)=>String(v).padStart(i ? 2 : 4,'0')).join('-');
const formatTime = date => [date.getHours(),date.getMinutes()].map(v=>String(v).padStart(2,'0')).join(':');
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
  if (/\b(?:UTC|GMT|AEST|AEDT|PST|PDT|CST|CDT|EST|EDT)\b|\b[A-Za-z]+\/[A-Za-z_]+\b/.test(text))
    return {text:'The task uses your device’s local time. Please give the due date and time in that timezone.'};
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

module.exports = {relativeDue};
