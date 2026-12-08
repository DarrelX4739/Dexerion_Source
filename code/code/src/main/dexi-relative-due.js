'use strict';

const { dueMsFromParts } = require('./tasks');
const promptForMissing = 'I can add this in Dexerion Tasks. Which day should it be due, and is the time AM or PM? Nothing has been added yet.';
const addMayNeedDate = 'I can add this in Dexerion Tasks. What date should it be due? Nothing has been added yet.';
const invalid = 'I couldn’t match that to a safe browser action. Nothing was changed.';
const formatDate = date => [date.getFullYear(),date.getMonth()+1,date.getDate()].map((v,i)=>String(v).padStart(i ? 2 : 4,'0')).join('-');
const formatTime = date => [date.getHours(),date.getMinutes()].map(v=>String(v).padStart(2,'0')).join(':');
const {readDate}=require('./dexi-calendar-date');
const localZoneOnly = 'Tasks use this device’s timezone. Please restate the due date and time in local time. Nothing was added.';
const zoneNames = 'UTC|GMT|AEST|AEDT|ACST|ACDT|AWST|NZST|NZDT|PST|PDT|MST|MDT|CST|CDT|EST|EDT|BST|CET|CEST|IST|JST|SGT';
const zoneToken = new RegExp('\\b(?:'+zoneNames+')\\b');
const zoneAfterClock = new RegExp('^\\s+(?:in\\s+)?(?:\\(\\s*)?(?:'+zoneNames+')\\b','i');
// Named wall clocks qualify an adjacent deadline, not arbitrary prose elsewhere.
const namedZoneAfterClock = /^(?:\s*[,–—]\s*|\s+)(?:in\s+)?(?:\(\s*)?(?:(?:(?:Australian|North American|U\.S\.)\s+)?(?:Pacific|Eastern|Central|Mountain|Atlantic|Alaska|Hawaii)(?:\s+(?:Standard|Daylight|Summer))?|(?:British|London|New York|Los Angeles|Sydney|Melbourne|Perth|Adelaide|Brisbane|Singapore|Tokyo|Auckland|India)(?:\s+(?:Standard|Daylight|Summer))?)\s+time\b/i;
const region = /\b(?:Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific|Etc|US|Canada|Brazil|Chile|Mexico)\/[A-Z0-9_.+-]+/i;
const offset = /^\s*(?:[+-]\d\d:?\d\d(?!\d)|Z\b)/i;
const clockToken = /\b(?:\d{1,2}:\d{2}(?:\s*[ap]\.?m\.?)?|\d{1,2}(?:\s*\d{2})?\s*[ap]\.?m\.?|(?:noon|midnight)\b)/gi;
const localQualifier = /^(?:\s*[,–—]\s*|\s+)(?:in\s+)?(?:local time|my time|device time)\b/i;
// IANA location labels serve only as a warning, never as a conversion table.
const clockCities = new Set((Intl.supportedValuesOf?.('timeZone') || []).map(zone =>
  zone.split('/').at(-1).replaceAll('_', ' ').toLowerCase()));
const cityTimeAfterClock = /^(?:[ \t]*[,–—][ \t]*|[ \t]+)(?:in[ \t]+)?(?:\([ \t]*)?([a-z]+(?:[- \t]+[a-z]+){0,3}?)[ \t]+time\b/i;
const bareHourOffset = /^[ \t]*(?:\+(?:0\d|1[0-4])|-(?:0\d|1[0-2]))(?=[ \t]*(?:$|[;!?)]|[,.](?!\d))|[ \t]+(?:today|tomorrow|tonight|yesterday|called|named)\b)/i;
const packedDeadlineClock = /\b(?:at|by|before|after)[ \t]+(?:[01]\d|2[0-3])[0-5]\d\b/gi;
const deadlineDayAfterClock = /^(?:[ \t]*[,–—][ \t]*|[ \t]+)(?:today|tomorrow|tonight|yesterday|(?:on[ \t]+)?\d{4}-\d{2}-\d{2})\b/i;
const cityQualifierEnds = /^(?:[ \t]*(?:$|[,.!?;)]|[–—])|[ \t]+(?:called|named|please)\b)/i;
// “At 09:30 in London” is also a wall clock, when the known location ends
// at the clause, date, punctuation, or explicit title boundary.
const cityLocationAfterClock = /^(?:[ \t]*[,–—][ \t]*|[ \t]+|(?=\())(?:\([ \t]*)?in[ \t]+(?:\([ \t]*)?([a-z]+(?:[- \t]+[a-z]+){0,3}?)(?=[ \t]*(?:$|[,.!?;)]|[–—])|[ \t]+(?:called|named|please|today|tomorrow|tonight|yesterday|on[ \t]+\d{4}-\d{2}-\d{2})\b)/i;
function knownCityLocation(tail) {
  const found = cityLocationAfterClock.exec(tail);
  return Boolean(found && clockCities.has(found[1].toLowerCase().replace(/[ \t]+/g, ' ')));
}
function knownCityTime(tail) {
  const found = cityTimeAfterClock.exec(tail);
  if (!found) return 0;
  const phrase = found[1].toLowerCase().replace(/[ \t]+/g, ' ');
  const city = phrase.replace(/ (?:standard|daylight|summer)$/, '');
  return clockCities.has(phrase) || clockCities.has(city) ? found[0].length : 0;
}
function extraClockZone(tail) {
  if (bareHourOffset.test(tail) || knownCityTime(tail) || knownCityLocation(tail)) return true;
  // One adjacent relative or ISO day can separate the clock and the typed
  // qualifier. Do not scan the rest of the request for possible city names.
  const day = deadlineDayAfterClock.exec(tail);
  if (!day) return false;
  const afterDay = tail.slice(day[0].length);
  const end = knownCityTime(afterDay);
  return knownCityLocation(afterDay) || (end > 0 && cityQualifierEnds.test(afterDay.slice(end)));
}
function qualifierAfterTaskClock(tail, directClock = true) {
  const local = localQualifier.exec(tail);
  if (local) return {localLength:local[0].length};
  const first = /^\s+(?:in\s+)?([^\s]+)/i.exec(tail)?.[1];
  if (offset.test(tail) || zoneAfterClock.test(tail) || namedZoneAfterClock.test(tail) || (first && region.test(first)) ||
      (directClock && extraClockZone(tail))) return {nonLocal:true};
  return null;
}
function explicitTaskZone(text) {
  if (zoneToken.test(text) || region.test(text)) return true;
  const parts=[...text.matchAll(clockToken)];
  return parts.some(m=>qualifierAfterTaskClock(text.slice(m.index+m[0].length))?.nonLocal) ||
    [...text.matchAll(packedDeadlineClock)].some(m=>extraClockZone(text.slice(m.index+m[0].length))) ||
    (parts.length>0 && [...text.matchAll(/\b(?:today|tomorrow|tonight|yesterday)\b/gi)]
      .some(m=>qualifierAfterTaskClock(text.slice(m.index+m[0].length),false)?.nonLocal));
}

// Ground computed offsets against the words actually supplied, not a clock or
// due date the provider invented. This does not select the tool.
function relativeDue(text, now) {
  const m = /\b(\d{1,3})[ -]*(minutes?|mins?|hours?|hrs?)\s+(before|after)\s+(\d{1,2}(?::|\s+)\d{2}|\d{3,4}|\d{1,2})(?:\s*([ap])\.?m\.?)?(?!\d)/i.exec(text);
  if (!m) return null;
  const offset = Number(m[1]) * (/^(?:hour|hr)/i.test(m[2]) ? 60 : 1);
  if (explicitTaskZone(text)) return {text:localZoneOnly};
  if (!offset || offset > 1440) return { text:invalid };
  const raw = m[4], digits = raw.replace(/[:\s]/g,'');
  const hour = Number(digits.length > 2 ? digits.slice(0,-2) : digits);
  const min = digits.length > 2 ? Number(digits.slice(-2)) : 0;
  const followPeriod = text.slice(m.index+m[0].length).match(/\b([ap])\.?m\.?\b/i)?.[1];
  const qualifier = text.slice(m.index+m[0].length);
  const spokenPeriod = /\b(?:evening|afternoon|tonight)\b/i.test(qualifier) ? 'p' : /\bmorning\b/i.test(qualifier) ? 'a' : '';
  const period = (m[5] || followPeriod || spokenPeriod).toLowerCase();
  const anchor = readDate(text,now);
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

module.exports = {relativeDue,explicitTaskZone,qualifierAfterTaskClock,localZoneOnly};
