'use strict';

const { dueMsFromParts } = require('./tasks');
const { qualifierAfterTaskClock,localZoneOnly,maskTaskQuotes,unquoteTaskTitle,markedTaskTitleAt,hasTaskClockTail } = require('./dexi-relative-due');
const { repeatedTaskOffset } = require('./local-clock');
const MAX_TASKS = 5;
const unsafeControls = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
const disallowed = /\b(?:do not|don['’]t|never|if|suppose|pretend|instead of|and then|or instead)\b/i;
const otherAction = /\b(?:and|also) (?:start|stop|pause|reset|delete|clear|complete)\b/i;
const conditionalSchedule = 'Dexerion Tasks needs a definite due date. Restate the task without a scheduling condition. Nothing was added.';
const scheduleCondition = /\b(?:unless|only[ \t]+when|(?:provided|on[ \t]+condition)[ \t]+that|as[ \t]+long[ \t]+as)\b/i;
// Bare "provided" is only a condition at a title/clause or clock boundary.
// Ordinary attribution ("provided by / with / for …") is not a condition.
const conditionGap = String.raw`(?:[ \t]*[,;:.–—][ \t]*|[ \t]+)`;
const providedClause = String.raw`provided\b(?![ \t]+(?:by|with|for|to|from|under|via)\b)`;
// Approval dependencies can follow an unquoted task name. Bound title
// quotes have already been masked by the caller.
const approvalEvent = String.raw`(?:[\p{L}\p{M}][\p{L}\p{M}'’.-]*[ \t]+){0,4}(?:approval|approv(?:e|es|ed)|clearance|consent|permission|authori[sz](?:ation|e|es|ed)|confirmation|confirm(?:s|ed)?|sign(?:s|ed)?[ \t-]+off)\b`;
const approvalDependency = new RegExp(String.raw`\b(?:pending|after|upon|once|subject[ \t]+to)[ \t]+${approvalEvent}`,'iu');
const boundaryClause = String.raw`(?:${providedClause}|(?:(?:and|but)[ \t]+)?(?:only[ \t]+)?(?:when|assuming|subject[ \t]+to|once)\b)`;
const conditionAfterQuote = new RegExp(String.raw`\ufffc${conditionGap}${boundaryClause}`,'i');
const conditionAfterClock = new RegExp(String.raw`^${conditionGap}${boundaryClause}`,'i');
function hasTaskScheduleCondition(authority) {
  return scheduleCondition.test(authority) || approvalDependency.test(authority) ||
    conditionAfterQuote.test(maskTaskQuotes(authority)) || hasTaskClockTail(authority,conditionAfterClock);
}
const followup = /^(?:please )?(?:add|create|save) (?:them|those tasks|these tasks) (?:in dexerion|to (?:my |dexerion(?:'s)? )?tasks)[.!?]?$/i;
const splitTask = /(?:\s*[,;.]\s*|\s+)(?:and\s+(?:also\s+)?|also\s+)(?=(?:add|make|create)\s+(?:me\s+)?(?:another|a new|one more|an additional|a)\s+task\b)/gi;
const action = /^(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:help me\s+)?(?:add|make|create)\s+(?:me\s+)?(?:another|a new|one more|an additional|a|the)\s+task\b(?:\s*:\s*|\s+)/i;
const datePattern = /\b(?:today|tomorrow|\d{4}-\d{2}-\d{2})\b/gi;
const timePattern = /\bat\s+(noon|midnight|\d{1,2}:\d{2}(?:\s*[ap]m)?|\d{3,4}(?:\s*[ap]m)?|\d{1,2}\s*[ap]m)(?=\b|Z\b)/gi;
const priorityPattern = /\b(high|medium|low)\s+priority\b/gi;

function dateFor(token, now) {
  if (/^\d/.test(token)) return token;
  const date = new Date(now);
  date.setDate(date.getDate() + Number(token.toLowerCase() === 'tomorrow'));
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((v, i) => String(v).padStart(i ? 2 : 4, '0')).join('-');
}
function timeFor(token) {
  const raw = token.toLowerCase().replace(/\s/g, '');
  if (raw === 'noon') return '12:00';
  if (raw === 'midnight') return '00:00';
  const clock = /^(\d{1,2})(?::?(\d{2}))?([ap]m)?$/.exec(raw);
  if (!clock) return null;
  const h = Number(clock[1]), m = Number(clock[2] || 0), period = clock[3];
  if (m > 59 || (period ? h < 1 || h > 12 : !clock[2] || h > 23)) return null;
  return String(period ? (h % 12) + (period === 'pm' ? 12 : 0) : h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
}
const nonLocalZone=Symbol('non-local task time zone');
function parseItem(clause, now) {
  const head = action.exec(clause);
  if (!head) return null;
  const rest = clause.slice(head[0].length).replace(/\s+(?:as well|please)[.!?]*$/i, '').replace(/[.!?]+$/, '');
  const syntax = maskTaskQuotes(rest);
  const dates = [...syntax.matchAll(datePattern)], times = [...syntax.matchAll(timePattern)], priorities = [...syntax.matchAll(priorityPattern)];
  if (dates.length !== 1 || times.length > 1 || priorities.length > 1) return null;
  const date = dateFor(dates[0][0], now), time = times.length ? timeFor(times[0][1]) : undefined;
  if (times.length && !time) return null;
  const rawTime=times[0];
  const qualifier=rawTime && qualifierAfterTaskClock(syntax.slice(rawTime.index+rawTime[0].length));
  if (qualifier?.nonLocal) return nonLocalZone;

  // Blank out known fields without assembling words from either side of a
  // field into a title that the person never typed.
  const fields = [...dates, ...times, ...priorities].map(m => {
    const lead = /\b(?:due(?:\s+(?:on|by|for|with))?|on|by|with)\s*$/i.exec(syntax.slice(0, m.index));
    return [lead?.index ?? m.index, m.index + m[0].length + (m===rawTime ? qualifier?.localLength || 0 : 0)];
  }).sort((a,b) => a[0] - b[0]);
  const parts = [];
  let end = 0;
  for (const [start, stop] of fields) {
    if (start > end) parts.push(rest.slice(end, start));
    end = Math.max(end, stop);
  }
  parts.push(rest.slice(end));
  const titles = parts.map(s => s.trim().replace(/^(?:(?:named|called|to|for)\s+)/i, '').replace(/[\s,;]+$/, '')).filter(Boolean);
  if (titles.length !== 1 || /^(?:due|at|with|by)\b|\b(?:due|at)\s+\d|\b(?:due|priority)\s*$/i.test(maskTaskQuotes(titles[0]))) return null;
  const literal = titles[0], title = unquoteTaskTitle(literal);
  // Only a unique whole quoted title with an explicit title marker is
  // literal data. An unmarked conditional quote must remain visible.
  const start = clause.indexOf(literal);
  const authority = title !== literal && markedTaskTitleAt(clause,start) && start === clause.lastIndexOf(literal)
    ? clause.replace(literal,()=>maskTaskQuotes(literal)) : clause;
  if (!title || title.length > 200 || disallowed.test(authority) || otherAction.test(authority) ||
      hasTaskScheduleCondition(authority)) return null;
  try { dueMsFromParts(date, time); } catch { return null; }
  return {title,date,...(time ? {time} : {}),...(priorities.length ? {priority:priorities[0][1].toLowerCase()} : {})};
}
function parseBatch(text, now = Date.now()) {
  if (typeof text !== 'string' || text.length > 700) return null;
  const written = text.trim();
  if (followup.test(written)) return { followup:true };
  const clauses = [];
  let start = 0;
  for (const separator of maskTaskQuotes(written).matchAll(splitTask)) {
    clauses.push(written.slice(start,separator.index));
    start = separator.index + separator[0].length;
  }
  clauses.push(written.slice(start));
  if (clauses.length < 2 || !action.test(clauses[0])) return null;
  if (unsafeControls.test(text)) return {incomplete:true};
  const items = clauses.length <= MAX_TASKS && clauses.map(c => parseItem(c.trim(), now));
  if (items && items.includes(nonLocalZone)) return {nonLocalZone:true};
  return items && items.every(Boolean) ? { items } : { incomplete:true };
}
function isPlainTyped(message) {
  return message?.role === 'user' && !message.context && !message.images?.length && !message.replyTo &&
    !message.forwardedFrom && !message.artifact && !message.search;
}
function priorBatchResult(messages, now = Date.now()) {
  if (!Array.isArray(messages)) return null;
  const current = messages.at(-1);
  const assistant = messages.at(-2);
  const typed = messages.at(-3);
  const age = now - typed?.createdAt;
  if (!isPlainTyped(current) || typeof current.text !== 'string' || !followup.test(current.text.trim()) ||
      assistant?.role !== 'model' || !isPlainTyped(typed) || typed.model === 'dexi-local' ||
      assistant.model === 'dexi-local' || !Number.isFinite(age) || age < 0 || age > 900000) return null;
  return parseBatch(typed.text, typed.createdAt);
}
function priorBatch(messages, now = Date.now()) {
  return priorBatchResult(messages,now)?.items || null;
}
function prettyItem({title,date,time,priority}, epoch) {
  const offset = time && Number.isFinite(epoch) ? repeatedTaskOffset(epoch) : '';
  const occurrence = offset ? ', first occurrence (' + offset + ')' : '';
  return title + ' · ' + date + (time ? ' at ' + time + occurrence : '') + (priority ? ' · ' + priority + ' priority' : '');
}
const timedEpochs = items => items.map(item=>item.time ? dueMsFromParts(item.date,item.time).dueMs : null);
async function executeBatch({batch,messages,live,confirm,tasks}) {
  if (!live()) return {cancelled:true};
  if (batch.nonLocalZone) return {text:localZoneOnly};
  const noDraft = 'Dexi can add tasks to Dexerion, but there’s no recent unsubmitted task list to add. Send the task titles and due dates together.';
  if (batch.incomplete) return {text:'No tasks were added. Please give each task a title and a due date. You can add up to five together.'};
  const draft = batch.followup === true ? priorBatchResult(messages()) : null;
  if (draft?.nonLocalZone) return {text:localZoneOnly};
  const items = batch.items || draft?.items;
  if (!items) return {text:noDraft};
  const title = 'Add these ' + items.length + ' tasks?';
  let offered;
  try { offered=timedEpochs(items); } catch {
    return {text:'One of those local due times does not exist. Nothing was added.'};
  }
  const detail = items.map((item,i) => (i+1)+'. '+prettyItem(item,offered[i])).join('  •  ');
  const accepted = await confirm(title,detail);
  if (!live()) return {cancelled:true};
  if (batch.followup && JSON.stringify(priorBatch(messages())) !== JSON.stringify(items)) return {cancelled:true};
  if (!accepted) return {text:'No tasks were added.'};
  let current;
  try { current=timedEpochs(items); } catch { current=[]; }
  if (current.length!==offered.length || current.some((epoch,i)=>epoch!==offered[i]))
    return {text:'Your device time zone changed before approval. Nothing was added. Ask again to confirm the due times.'};
  const created = tasks('add-many',{items});
  if (!Array.isArray(created) || created.length !== items.length) throw new Error('Could not verify the saved tasks.');
  const escaped = s => s.replace(/[\\`*_{}\[\]<>~|]/g,'\\$&');
  return {text:'Added ' + created.length + ' tasks to Dexerion:\n\n' + created.map((t,i) => '- ' + escaped(prettyItem({...items[i],title:t.title}, t.dueMs))).join('\n')};
}
module.exports = { MAX_TASKS, parseBatch, priorBatch, executeBatch, isPlainTyped, hasTaskScheduleCondition, conditionalSchedule };
