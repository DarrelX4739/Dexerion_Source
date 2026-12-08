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
const localClockWords = String.raw`(?:local|my(?:[ \t]+local)?|device)[ \t]+time\b`;
const localQualifier = new RegExp(String.raw`^(?:\s*[,–—]\s*|\s+)(?:in\s+)?${localClockWords}`,'i');
// IANA location labels serve only as a warning, never as a conversion table.
const clockCities = new Set((Intl.supportedValuesOf?.('timeZone') || []).map(zone =>
  zone.split('/').at(-1).replaceAll('_', ' ').toLowerCase()));
// Other common places in deadline labels aren't necessarily IANA exemplars.
// Treat these whole names as unsupported only beside a real, unquoted clock.
const clockPlaceAliases = new Set(['boston','portland','québec','san francisco','seattle']);
const locationName = String.raw`[\p{L}\p{M}]+(?:[-’' \t]+[\p{L}\p{M}]+){0,3}?`;
const locationGap = String.raw`(?:[ \t]*[,–—][ \t]*|[ \t]+|(?=\())`;
const labelEnd = String.raw`[ \t]*(?:$|[,.!?;)]|[–—])|[ \t]+(?:called|named|please|today|tomorrow|tonight|yesterday|on[ \t]+\d{4}-\d{2}-\d{2})\b`;
// Treat a whole known zone designator as metadata only in clock position.
// Conventional dotted designators use the same abbreviation inventory.
const zoneAbbreviations = zoneNames+'|PT|MT|CT|ET';
const dottedZoneAbbreviations = zoneAbbreviations.split('|').map(label=>[...label].join('\\.')).join('|');
const clockAlias = String.raw`(?:(?:${zoneAbbreviations}|${dottedZoneAbbreviations})(?:\.|(?!\.))|(?:Pacific|Mountain|Central|Eastern)(?:[ \t]+(?:Standard|Daylight))?)(?![\p{L}\p{M}\p{N}_])`;
const clockAliasPrefix = new RegExp(String.raw`^${locationGap}(?:in[ \t]+)?(?:\([ \t]*)?${clockAlias}`,'iu');
const slashAlias = new RegExp(String.raw`^[ \t]*\/[ \t]*(?:\([ \t]*)?${clockAlias}(?:[ \t]+time)?(?=${labelEnd})`,'iu');
const localClockLabel = new RegExp(String.raw`^(?:\([ \t]*)?(?:in[ \t]+)?${localClockWords}(?=${labelEnd})`,'iu');
const cityTimeAfterClock = new RegExp(String.raw`^(?:[ \t]*[,–—][ \t]*|[ \t]+)(?:in[ \t]+)?(?:\([ \t]*)?(${locationName})[ \t]+time\b`,'iu');
const bareHourOffset = /^[ \t]*(?:\+(?:0\d|1[0-4])|-(?:0\d|1[0-2]))(?=[ \t]*(?:$|[;!?)]|[,.](?!\d))|[ \t]+(?:today|tomorrow|tonight|yesterday|called|named)\b)/i;
const packedDeadlineClock = /\b(?:at|by|before|after)[ \t]+(?:[01]\d|2[0-3])[0-5]\d\b/gi;
const deadlineDayAfterClock = /^(?:[ \t]*[,–—][ \t]*|[ \t]+)(?:today|tomorrow|tonight|yesterday|(?:on[ \t]+)?\d{4}-\d{2}-\d{2})\b/i;
const cityQualifierEnds = new RegExp('^(?:'+labelEnd+')','i');
const jurisdictionName = String.raw`(?:(?:[A-Za-z]\.){2,3}|${locationName})`;
const jurisdictionSuffix = String.raw`[ \t]*,[ \t]*(${jurisdictionName})`;
const cityLocationAfterClock = new RegExp(String.raw`^${locationGap}(?:\([ \t]*)?in[ \t]+(?:\([ \t]*)?(${locationName})(?:[ \t]*\([ \t]*(${jurisdictionName})(?:${jurisdictionSuffix})?[ \t]*\))?(?=${labelEnd})`,'iu');
const parenthesizedPlace = new RegExp(String.raw`^${locationGap}\([ \t]*(${locationName})(?:${jurisdictionSuffix})?(?:${jurisdictionSuffix})?[ \t]*\)(?=${labelEnd})`,'iu');
const placeBeforeSlash = new RegExp(String.raw`^${locationGap}(?:in[ \t]+)?(?:\([ \t]*)?(?!(?:called|named|call[ \t]+it|name[ \t]+it)\b)(${locationName})(?:[ \t]*\([ \t]*(${jurisdictionName})(?:${jurisdictionSuffix})?[ \t]*\)|${jurisdictionSuffix}(?:${jurisdictionSuffix})?)?[ \t]*\)?(?=[ \t]*\/)`,'iu');
const parenthesizedLocal = new RegExp(String.raw`^${locationGap}\([ \t]*(?:in[ \t]+)?${localClockWords}([^()\r\n]*)\)(?=${labelEnd})`,'iu');
const properPlace = /^\p{Lu}[\p{L}\p{M}]*(?:[-’'][\p{L}\p{M}]+|[ \t]+(?:(?:of|de|del|la|el)[ \t]+)?\p{Lu}[\p{L}\p{M}]*)*$/u;
const calendarWord = /^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|sun(?:day)?|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?)$/i;
const ordinaryQualifier = /^(?:a|an|the|my|your|our|their|his|her|this|that|its|person|practice|writing|silence|costume|time|advance|progress|class|school|bed|office|meeting|room|workshop|work|public|private|local|device)\b/i;
const ordinaryDeadlineNote = /^(?:sharp|tentative|optional|approx(?:imate(?:ly)?)?|tba|tbc|tbd|online|remote|virtual|classroom|lab|laboratory|studio|hall|auditorium|home|campus|library|gym)\b/i;
const taskQuotes = /(?<![\p{L}\p{M}\p{N}_])"[^"\r\n]*"(?![\p{L}\p{M}\p{N}_])|“[^”\r\n]*”|(?<![\p{L}\p{M}\p{N}_])'(?:[^'\r\n]|(?<=[\p{L}\p{M}\p{N}_])'(?=[\p{L}\p{M}\p{N}_]))*'(?![\p{L}\p{M}\p{N}_])|(?<![\p{L}\p{M}\p{N}_])‘(?:[^’\r\n]|(?<=[\p{L}\p{M}\p{N}_])’(?=[\p{L}\p{M}\p{N}_]))*’(?![\p{L}\p{M}\p{N}_])/gu;
// Keep original UTF-16 offsets without letting whitespace or delimiters
// inside a literal join or split typed task fields.
const maskTaskQuotes = (text, eligible = () => true) =>
  text.replace(taskQuotes, (quote,start)=>eligible(quote,start) ? '\ufffc'.repeat(quote.length) : quote);
function unquoteTaskTitle(text) {
  const [quoted] = text.matchAll(taskQuotes);
  return quoted?.[0]===text ? text.slice(1,-1) : text;
}
const markedTitle = /\b(?:(?:called|named|call it|name it)[ \t]+|(?:task|title)[ \t]*:[ \t]*|(?:add|make|create)(?:[ \t]+me)?[ \t]+(?:a(?: new)?|the|another|one more|an additional)[ \t]+task(?:[ \t]+(?:for|to))?[ \t]+)$/i;
const markedTaskTitleAt = (text,start) => start>0 && markedTitle.test(text.slice(0,start));
function namedLocation(label,allowNamedPlace,explicitLabel = false) {
  const name=label.toLowerCase().replace(/[ \t]+/g,' ');
  // IANA lists exemplars, not every place sharing a clock. An adjacent
  // standalone place can specify an unsupported clock without being listed.
  // For lowercase unknown words, require a time label or bounded place
  // syntax; don't turn ordinary prose into a zone.
  return clockCities.has(name) || (allowNamedPlace && !calendarWord.test(name) && !ordinaryQualifier.test(name) &&
    (properPlace.test(label) || clockPlaceAliases.has(name) || explicitLabel));
}
function namedJurisdictions(fields) {
  return fields.filter(Boolean).every(label=>{
    if (ordinaryQualifier.test(label) || ordinaryDeadlineNote.test(label) || /^(?:a\.m\.|p\.m\.|e\.g\.|i\.e\.)$/i.test(label)) return false;
    return /^(?:[A-Za-z]{2}|[A-Z]{3})$/.test(label.replaceAll('.','')) || properPlace.test(label);
  });
}
function knownCityLocation(tail,allowNamedPlace,strict = false) {
  const named = cityLocationAfterClock.exec(tail);
  if (named && namedJurisdictions(named.slice(2)) && (!strict || !ordinaryDeadlineNote.test(named[1]))) {
    const after = tail.slice(named[0].length);
    if (namedLocation(named[1],allowNamedPlace,
      !strict && /^[ \t]*\)?[ \t]+(?:called|named)\b/i.test(after))) return true;
  }
  const paren = allowNamedPlace && parenthesizedPlace.exec(tail);
  if (!paren || ordinaryDeadlineNote.test(paren[1]) || !namedLocation(paren[1],true)) return false;
  // A city label can have a region and country, but no arbitrary prose.
  return namedJurisdictions(paren.slice(2));
}
function clockAliasZone(tail) {
  const alias = clockAliasPrefix.exec(tail);
  if (!alias) {
    const place = placeBeforeSlash.exec(tail);
    if (!place || !slashAlias.test(tail.slice(place[0].length))) return false;
    const name = place[1].replace(/ +time$/i,'');
    return !ordinaryDeadlineNote.test(name) && namedJurisdictions(place.slice(2)) && namedLocation(name,true);
  }
  const remainder = tail.slice(alias[0].length);
  // A single slash can join a known zone and structured place metadata.
  const separator = /^[ \t]*\/[ \t]*/.exec(remainder);
  if (separator) {
    const place = remainder.slice(separator[0].length);
    return localClockLabel.test(place) || knownCityLocation(place.startsWith('(') ? place : ' in '+place,true,true);
  }
  return cityQualifierEnds.test(remainder) || knownCityLocation(remainder,true,true);
}
function knownCityTime(tail,allowNamedPlace,strict = false) {
  const found = cityTimeAfterClock.exec(tail);
  if (!found || !cityQualifierEnds.test(tail.slice(found[0].length))) return false;
  const name = found[1].replace(/ (?:standard|daylight|summer)$/i,'');
  return (!strict || !ordinaryDeadlineNote.test(name)) && namedLocation(name,allowNamedPlace,!strict);
}
function strongZoneAfterClock(tail) {
  const first = /^\s+(?:in\s+)?([^\s]+)/i.exec(tail)?.[1];
  return offset.test(tail) || zoneAfterClock.test(tail) || namedZoneAfterClock.test(tail) ||
    Boolean(first && region.test(first));
}
function localAfterClock(tail,allowNamedPlace) {
  const plain = localQualifier.exec(tail);
  const wrapped = !plain && parenthesizedLocal.exec(tail);
  if (!plain && !wrapped) return null;
  const after = plain ? tail.slice(plain[0].length) : wrapped[1];
  // An immediate explicit zone outranks a generic local label. Reuse
  // the strong zone tokens, not bare hours or a title boundary alone.
  if (allowNamedPlace && (strongZoneAfterClock(after.replace(/^[ \t]*\([ \t]*/, ' ')) ||
      slashAlias.test(after) || clockAliasZone(after) || knownCityLocation(after,true,true) || knownCityTime(after,true,true))) return {nonLocal:true};
  return plain || !after.trim() ? {localLength:(plain || wrapped)[0].length} : null;
}
function extraClockZone(tail,allowNamedPlace) {
  if (bareHourOffset.test(tail)) return true;
  // One adjacent relative or ISO day can separate the clock and the typed
  // qualifier. Treat that date as syntax, never as part of a place name.
  const day = deadlineDayAfterClock.exec(tail);
  const zone = day ? tail.slice(day[0].length) : tail;
  const local = localAfterClock(zone,allowNamedPlace);
  if (local) return Boolean(local.nonLocal);
  return (allowNamedPlace && clockAliasZone(zone)) ||
    knownCityLocation(zone,allowNamedPlace) || knownCityTime(zone,allowNamedPlace);
}
function qualifierAfterTaskClock(tail, directClock = true, allowNamedPlace = directClock) {
  const local = localAfterClock(tail,directClock && allowNamedPlace);
  if (local) return local;
  if (strongZoneAfterClock(tail) || (directClock && extraClockZone(tail,allowNamedPlace))) return {nonLocal:true};
  return null;
}
function validWallClockToken(raw) {
  if (/^(?:noon|midnight)$/i.test(raw)) return true;
  const m = /^(\d{1,2})(\d{2})?([ap]m)?$/i.exec(raw.replace(/[ \t.:]/g,''));
  return Boolean(m && Number(m[2] || 0)<=59 && (m[3] ? Number(m[1])>=1 && Number(m[1])<=12 : Number(m[1])<=23));
}
// Validate immediate schedule syntax without taking clocks from literal
// titles or treating a free-floating word elsewhere in the prompt as a due field.
function hasTaskClockTail(text,pattern) {
  const syntax = maskTaskQuotes(text);
  const deadlineLead = /\b(?:at|by|before|after|due|today|tomorrow|tonight|yesterday|\d{4}-\d{2}-\d{2})[ \t]+$/i;
  const clocks = [...syntax.matchAll(clockToken)].filter(m=>
    validWallClockToken(m[0]) && deadlineLead.test(syntax.slice(0,m.index)));
  clocks.push(...syntax.matchAll(packedDeadlineClock));
  return clocks.some(clock=>{
    let tail = syntax.slice(clock.index+clock[0].length);
    const day = deadlineDayAfterClock.exec(tail);
    if (day) tail = tail.slice(day[0].length);
    const local = localAfterClock(tail,false);
    if (local?.localLength) tail = tail.slice(local.localLength);
    return pattern.test(tail);
  });
}
function explicitTaskZone(text) {
  if (zoneToken.test(text) || region.test(text)) return true;
  const parts=[...text.matchAll(clockToken)];
  // A clock inside a quoted literal isn't evidence that adjacent unknown
  // proper words establish the due time. Keep the original string offsets.
  const outsideQuotes=maskTaskQuotes(text);
  return parts.some(m=>qualifierAfterTaskClock(text.slice(m.index+m[0].length),true,
    outsideQuotes[m.index]===text[m.index] && validWallClockToken(m[0]))?.nonLocal) ||
    [...text.matchAll(packedDeadlineClock)].some(m=>extraClockZone(text.slice(m.index+m[0].length),
      outsideQuotes[m.index]===text[m.index])) ||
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

module.exports = {relativeDue,explicitTaskZone,qualifierAfterTaskClock,localZoneOnly,maskTaskQuotes,unquoteTaskTitle,markedTaskTitleAt,hasTaskClockTail};
