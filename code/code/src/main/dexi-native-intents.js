'use strict';

const { hasTaskScheduleCondition, conditionalSchedule } = require('./dexi-task-batch');
const { unquoteTaskTitle } = require('./dexi-relative-due');

// Only the fresh, direct sidebar submission is eligible. No provider tool,
// attachment, page text, forwarded message, chat history or agent can call
// this direct route. The separate Tasks skill uses in-sidebar confirmation.
const dayToken = 'today|tomorrow|\\d{4}-\\d{2}-\\d{2}';
const dueSuffix = new RegExp('(?:\\s+(?:due|on|by|for)\\s+|\\s+)('+dayToken+')'+
  '(?:\\s+at\\s+([01]?\\d|2[0-3]):([0-5]\\d))?(?:\\s+(?:with\\s+)?(high|medium|low)\\s+priority)?$', 'i');
function cleanTitle(value) {
  const raw = value.trim();
  const unquoted = /^["“].*["”]$/.test(raw) || /^'.*'$/.test(raw) ? raw.slice(1,-1).trim() : raw;
  return unquoted.length <= 200 ? unquoted : '';
}
function localDate(input, now) {
  const day = input.toLowerCase();
  if (day !== 'today' && day !== 'tomorrow') return input;
  const d = new Date(now);
  d.setDate(d.getDate() + (day === 'tomorrow' ? 1 : 0));
  return [String(d.getFullYear()),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
}
function parseNativeIntent(text, now = Date.now()) {
  if (typeof text !== 'string' || text.length > 700 || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(text) || /\b(?:and then|then (?:start|add|create|complete|pause|reset|reopen))\b/i.test(text)) return null;
  const t = text.trim().replace(/^(?:(?:(?:can|could|would) you|please|dexi,?)\s+){1,3}/i,'')
    .replace(/\s+please[.!?]?$/i,'').replace(/[.!?]$/,'').trim();
  const tasks = (action,input={}) => ({kind:'tasks',action,input});
  const pomo = (action,input={}) => ({kind:'pomo',action,input});
  if (/^(?:(?:show|list)(?: me)?(?: (?:my|the))?(?: (?:open|pending|outstanding))? tasks|what are my(?: (?:open|pending|outstanding))? tasks|what(?: (?:open|pending|outstanding))? tasks do i have|do i have (?:any|any open|any pending) tasks|what(?:'s|’s| is) on my (?:task list|tasks))$/i.test(t)) return tasks('list');
  if (/^(?:\/(?:tasks|pomodoro)|(?:use|access|read|see|manage|help with) (?:(?:my|the|dexerion|built-in) )?(?:tasks?|pomodoro(?: timer)?|focus timer)|how (?:do i|can i|can you) (?:use|access|manage) (?:(?:my|the|dexerion|built-in) )?(?:tasks?|pomodoro(?: timer)?|focus timer))(?: (?:in dexerion|here|in this chat))?$/i.test(t)) return tasks('capabilities');
  const newTask = /^(?:add|create|make)(?: me)? (?:a |a new |new |the )?task$/i;
  if (newTask.test(t)) return tasks('help');
  const add = /^(?:add|create|make)(?: me)? (?:a |a new |new |the )?task(?:\s*:\s*|\s+(?:named|called|to)\s+)(.+)$/i.exec(t);
  if (add) {
    const tail = add[1] || '';
    const due = dueSuffix.exec(tail);
    if (!due) return tasks('help');
    const named = tail.slice(0,due.index).trim();
    const title = cleanTitle(named);
    if (!title) return tasks('help');
    if (unquoteTaskTitle(named)===named && hasTaskScheduleCondition(named)) return tasks('conditional');
    return tasks('add',{ title, date:localDate(due[1],now),
      ...(due[2] ? {time:due[2].padStart(2,'0')+':'+due[3]} : {}),
      ...(due[4] ? {priority:due[4].toLowerCase()} : {}) });
  }
  const mark = /^(complete|reopen|mark as (?:done|complete)|mark as open) (?:the |my )?task\s*(?::\s*|\s+(?:(?:named|called)\s+)?)(.+)$/i.exec(t);
  const inverse = /^mark (?:the |my )?task\s*(?::\s*|\s+(?:(?:named|called)\s+)?)(.+) as (done|complete|open)$/i.exec(t);
  if (mark || inverse) {
    const m = mark || inverse;
    const title = cleanTitle(m[2] && mark ? m[2] : m[1]);
    const reopen = mark ? /^(?:reopen|mark as open)$/i.test(m[1]) : /^open$/i.test(m[2]);
    return title ? tasks(reopen?'reopen':'complete',{title}) : tasks('help');
  }

  if (/^(?:(?:what is|show|check)(?: me)?(?: the| my)? (?:pomodoro|focus timer)(?: status)?|(?:pomodoro|focus timer) status|how much time is left (?:on (?:my|the) )?(?:pomodoro|focus timer))$/i.test(t)) return pomo('status');
  const control = /^(pause|resume|reset|cancel|stop|skip) (?:my |the )?(?:pomodoro(?: timer)?|focus timer)(?: phase)?$/i.exec(t);
  if (control) {
    const action = control[1].toLowerCase();
    return pomo(['cancel','stop'].includes(action) ? 'reset' : action);
  }
  const start = /^(?:start|set)(?: me)?(?: a| my| the)? (?:(\d{1,4})[ -]?(?:minute|min)(?:s)? )?(?:(work|break) )?(?:pomodoro(?: timer)?|focus timer)(?: for (\d{1,4})\s*(?:minutes?|mins?))?(?: (work|break))?$/i.exec(t);
  if (start && !(start[1] && start[3]) && !(start[2] && start[4])) {
    const phase = (start[2] || start[4] || 'work').toLowerCase();
    const minutes = start[1] || start[3];
    return pomo('start',{phase,...(minutes ? {minutes:Number(minutes)} : {})});
  }
  return null;
}
function display(value) {
  return String(value).replace(/[\u0000-\u001f\u007f]/g,' ').replace(/[\\`*_{}\[\]<>~|]/g,'\\$&');
}
function describeClock(state) {
  if (!state || state.phase === 'idle') return 'The Pomodoro timer is idle.';
  const secs = Math.max(0,Math.ceil(state.remainMs/1000));
  const time = Math.floor(secs/60) + ':' + String(secs%60).padStart(2,'0');
  return 'The '+state.phase+' timer is '+(state.running?'running':'paused')+' with '+time+' left.';
}
function runNativeIntent(command, { tasks, pomodoro, formatTaskDue, onTaskOutcome }) {
  const {kind,action,input}=command;
  if (kind === 'pomo') {
    const result=pomodoro(action,input);
    return result.ok ? describeClock(result.state) : result.error;
  }
  if (action === 'capabilities') return 'Dexi can use your built-in Tasks and Pomodoro timer right here, without an AI provider key.\n\n'+
    '- **Tasks:** Try “List my tasks”, “Add a task to buy groceries tomorrow”, “Complete task buy groceries”, or “Reopen task buy groceries”.\n'+
    '- **Pomodoro:** Try “Start a 25-minute Pomodoro”, “Check my Pomodoro”, or “Pause my Pomodoro”.\n\n'+
    'These examples run locally. With your AI provider connected, you can use your own words, like “Pencil in buy oranges on my to-do list for tomorrow” or “Kick off a half-hour work sprint”. Normal connected chat includes its conversation context; native task lists and timer results stay on your device. Dexi shows the proposed action before using your account’s tasks or the shared timer.';
  if (action === 'conditional') return conditionalSchedule;
  if (action === 'help') return 'A task needs a title and due date. Try “Add a task to buy groceries tomorrow at 15:30”.';
  if (action === 'add') {
    const created=tasks('add',input);
    const verified=Boolean(created?.id);
    onTaskOutcome?.(verified);
    if (!verified) return 'Could not verify that the task was added. Check Tasks before trying again.';
    const due=formatTaskDue?.(created) ?? (display(input.date)+(input.time?' at '+input.time:''));
    return 'Added **'+display(created.title)+'** to your tasks for '+due+'.';
  }
  const all=tasks('list');
  if (action === 'list') {
    const labels=all.filter(task=>!task.done);
    onTaskOutcome?.(true);
    if (!labels.length) return 'You have no open tasks.';
    return 'Your open tasks:\n'+labels.slice(0,10).map(task=>'- '+display(task.title)).join('\n')+
      (labels.length>10?'\n\n'+(labels.length-10)+' more in Tasks.':'');
  }
  const matches=all.filter(task=>task.title.trim().toLowerCase()===input.title.toLowerCase());
  if (matches.length!==1) {
    onTaskOutcome?.(false);
    return matches.length?'More than one task has that title. Use the Tasks panel to choose which one.':'I couldn’t find a task with that exact title in this account.';
  }
  const completed = action === 'complete';
  if (matches[0].done === completed) {
    onTaskOutcome?.(true);
    return '**'+display(matches[0].title)+'** is already '+(completed?'complete':'open')+'.';
  }
  const changed=tasks(action,{id:matches[0].id});
  const verified=changed?.id === matches[0].id && changed.done === completed;
  onTaskOutcome?.(verified);
  if (!verified) return 'Could not verify that the task changed. Check Tasks before trying again.';
  return (action==='complete'?'Completed ':'Reopened ')+'**'+display(changed.title)+'**.';
}
function validateTaskSkill(params) {
  if (!params || typeof params !== 'object' || Array.isArray(params) ||
      Object.keys(params).some(k => !['action','title','date','time','priority'].includes(k))) return null;
  const { action, title, date, time, priority } = params;
  const hasDetails = date !== undefined || time !== undefined || priority !== undefined;
  if (action === 'list' && title === undefined && !hasDetails) return { kind:'tasks', action, input:{} };
  const name = typeof title === 'string' && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(title) ? title.trim() : '';
  if (!name || name.length > 200) return null;
  if (['complete','reopen'].includes(action) && !hasDetails) return { kind:'tasks', action, input:{title:name} };
  if (action !== 'add' || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      (time !== undefined && (typeof time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))) ||
      (priority !== undefined && !['low','medium','high'].includes(priority))) return null;
  const day = new Date(date + 'T00:00:00Z');
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0,10) !== date) return null;
  return { kind:'tasks', action, input:{title:name,date,...(time ? {time} : {}),...(priority ? {priority} : {})} };
}
module.exports = { parseNativeIntent, runNativeIntent, validateTaskSkill };
