'use strict';

// Natural tools are deliberately separate from the chat/agent tool loop. The
// resolver sees just the person's current instruction; its response is a
// proposal, never authority to change anything.
const browserTools = require('./dexi-browser-tools');
const {deviceClockLine} = require('./local-clock');
const { explicitArtifact, workspaceCreation, readingListSave } = require('./dexi-route-intents');
const readingTool=require('./dexi-reading-tool');
const { validateTaskSkill, runNativeIntent } = require('./dexi-native-intents');
const { validatePomodoroSkill, describePomodoroSkill, bindPomodoroApproval, staleTimerApproval, executePomodoroSkill, startTimingProblem, noScheduledStart } = require('./dexi-pomodoro-skill');
const { settingsMatch, explicitDelayedStart } = require('./dexi-timer-grounding');

const TASK = 'manage_tasks', TIMER = 'control_pomodoro';
const nativeToolNames = [TASK,TIMER,...browserTools.names,'sidebar_utility','manage_quick_notes','control_stopwatch','manage_now_playing'];
const isNativeTool = name => nativeToolNames.includes(name);
const taskTopic = /\b(?:tasks?|to[ -]?dos?|remind(?:er| me)|my list|checklist)\b/i;
const timerTopic = /\b(?:p(?:ro|o)modoro|focus(?:ed)?(?: session| block| timer)?|timer|work sprint|study sprint|work session|study session)\b/i;
const intent = /\b(?:add|creat(?:e|ing)|mak(?:e|ing)|put|jot|remember to|remind me|pencil|schedul(?:e|ing)|need|want|could i get|give me|i have to|i(?:['’]d| would) like to focus for|tick|check|mark|finish(?:ed)?|done|complete(?:d)?|reopen|undo|cross|bring back|list|show|pull up|what(?:'s|’s| is| are| do)?|which|how (?:much|long)|any|left|start|set|give|let['’]?s|help me|pause|take|resume|continue|hold|suspend|unpause|restart|begin|launch|stop|cancel|reset|skip|break|block|unblock|change|switch|tell me|turn|kick off|spin up)\b/i;
const notAnAction = /(?:^[\s"'“‘`>]|[\r\n\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]|\b(?:if|suppose|pretend|hypothetical(?:ly)?|example|example of|simulate|forwarded|summari[sz]e|explain|translate|write (?:a|an|some)|how (?:do i|would|does|can i)|what (?:is|are) (?:an?|the best)|what if|why|instead of|don['’]t|do not|never|from (?:the|this|my) (?:page|tab|file|chat|website))\b)/i;
function topics(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 700 || notAnAction.test(text.trim())) return [];
  if (explicitArtifact(text) || workspaceCreation(text) || (readingListSave(text) && !readingTool.topic(text))) return [];
  const existing=intent.test(text) ? [taskTopic.test(text) && TASK,timerTopic.test(text) && TIMER].filter(Boolean):[];
  return [...existing,...browserTools.topics(text)];
}
function directMessage(message, now=Date.now()) {
  const age = now - message?.createdAt;
  return message?.role === 'user' && message.model === 'dexi-local' &&
    Number.isFinite(age) && age >= 0 && age <= 120000 && !message.context && !message.images?.length &&
    !message.replyTo && !message.forwardedFrom && !message.artifact && !message.search;
}
// A model cannot convert a question into a write or silently substitute a
// different operation. These cues authorize a class of proposal, not its
// parameters; the provider still interprets ordinary language and the person
// sees the exact normalized action before any write.
const taskCues = {
  list:/\b(?:list|show|pull up|what|which|check|left|any|outstanding|pending|read|see)\b/i,
  add:/\b(?:add|create|make|put|jot|remind|reminder|pencil|schedule|new|set|note|write down|need to|have to)\b/i,
  complete:/\b(?:complete(?:d)?|done|finished|cross|check off|tick|mark off)\b/i,
  reopen:/\b(?:reopen|undo|not done|unfinished|bring back|open again|incomplete)\b/i,
};
const timerCues = {
  status:/\b(?:status|check|show|left|remaining|running|how (?:much|long)|settings|what|which)\b/i,
  start:/\b(?:start|set|give|let['’]?s|kick off|spin up|help me focus|focus for|take a break|need|want|begin|launch|get)\b/i,
  pause:/\b(?:pause|hold|suspend)\b/i, resume:/\b(?:resume|continue|unpause|restart|carry on)\b/i,
  reset:/\b(?:stop|cancel|reset|clear|end)\b/i, skip:/\b(?:skip|next phase|move on)\b/i,
  configure:/\b(?:defaults?|settings?|set|switch|change|turn|use)\b/i,
  block:/\b(?:block|disallow|keep .{1,45} out)\b/i, unblock:/\b(?:unblock|allow|remove)\b/i,
};
const readOnly = /\b(?:what(?:[’']s| is| are| do)|which|how (?:much|long)|show me|list my|pull up my|without changing|just check|status only)\b/i;
const clarifications = {
  title: 'What is the task title? Please include it in your request.',
  date: 'When is the task due? Please send the title and due date together.',
  timer: 'What would you like the Focus Timer to do? Include the phase and duration if you want a specific session.',
  single: 'Which one task or timer action should I do first?',
  ambiguous: 'I’m not sure what you want to change. Please describe one task or timer action with its details.',
};
const {readDate}=require('./dexi-calendar-date');
function toolRequest(text, names, toolDefinitions, now=new Date()) {
  const capabilityHints = [
    names.includes(TASK) && 'The built-in Tasks skill is manage_tasks: call it to list, add, complete or reopen a task. “Pull up my checklist” asks to list; it is not a request to write.',
    names.includes(TIMER) && 'The built-in Pomodoro (Focus Timer) skill is control_pomodoro. Use it for a work or break timer, status, pause, resume, skip, reset or supported settings. “I’d like to focus for 20 minutes” asks to start a temporary work session.',
  ].filter(Boolean).join(' ');
  return {
    system: 'Interpret ONLY the current direct request. '+deviceClockLine(now)+' '+
      'Propose exactly one supplied native function using its schema, including for ordinary phrasing. No slash command is required. Never execute anything or claim success. '+
      (capabilityHints ? capabilityHints+' ' : '')+
      'Copy the task title verbatim. Use only requested settings, times, priorities and sites. Do not invent a due date. '+
      'Multiple actions, unclear date/title, ambiguous references, hypothetical or quoted instructions: use clarify_native, never guess. '+
      'A request for a temporary focus session uses start; persistent defaults require an explicit request. Return no prose.',
    messages:[{role:'user',content:text}],
    tools:[...toolDefinitions.filter(t=>names.includes(t.function.name)),
      {type:'function',function:{name:'clarify_native',description:'Ask for missing or ambiguous information without taking action.',
        parameters:{type:'object',properties:{reason:{type:'string',enum:Object.keys(clarifications)}},required:['reason']}}}],
  };
}
function decision(text, response, now=new Date(), options={}) {
  const calls = response?.toolCalls;
  if (!Array.isArray(calls) || !calls.length) return {text:'Dexi couldn’t turn that into a browser action. Nothing changed. Try asking in your own words for one specific browser action.'};
  if (calls.length !== 1 || calls[0]?.parseError) return {text:clarifications.single};
  const {name,input} = calls[0];
  if (name === 'clarify_native') return {text:Object.hasOwn(clarifications,input?.reason) ? clarifications[input.reason] : clarifications.ambiguous};
  if ((!options.conversational && !topics(text).includes(name)) || !input || typeof input !== 'object' || Array.isArray(input)) return {text:clarifications.ambiguous};
  const cues = name === TASK ? taskCues : timerCues;
  if (!Object.hasOwn(cues,input.action) || (!options.conversational && !cues[input.action].test(text)) ||
      (readOnly.test(options.fieldsText ?? text) && !['list','status'].includes(input.action))) return {text:clarifications.ambiguous};
  if (/\b(?:and then|after that|or (?:instead|maybe)|then (?:start|add|create|complete|pause|reset|reopen))\b/i.test(text)) return {text:clarifications.single};
  if (name === TASK) {
    const fields=options.fieldsText ?? text;
    let candidate=input;
    if (input.action === 'add' && !options.relative) {
      const date=readDate(options.dateFields ?? fields,now);
      if (!date) return options.conversational ? {clarification:true,field:'date',text:'What day should this task be due? If the date is ambiguous, use a month name or YYYY-MM-DD. Nothing has been added yet.'} : {text:clarifications.date};
      if (input.date!==undefined && date!==input.date) return {text:'I couldn’t verify the requested due date. Nothing has been added.'};
      if (input.date===undefined) candidate={...input,date};
    }
    if (input.time && !options.relative && !options.clock && !/\b(?:\d{1,2}:\d{2}|\d{1,2}\s*(?:am|pm)|noon|midnight|at (?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve))\b/i.test(fields)) return {text:clarifications.ambiguous};
    if (input.priority && !/\b(?:priorit(?:y|ise|ize)|urgent|important|low|medium|high)\b/i.test(text)) return {text:clarifications.ambiguous};
    if(candidate.action==='add' && candidate.time) {
      try { require('./tasks').dueMsFromParts(candidate.date,candidate.time); }
      catch { return {text:'That date and time is not valid on your device. Nothing was added.'}; }
    }
    const command = validateTaskSkill(candidate);
    if (!command || (command.input.title && !(options.conversational && command.action==='add') &&
        !(options.conversational && command.action==='complete' && command.input.title===options.referencedTask) &&
        !text.toLowerCase().includes(command.input.title.toLowerCase()))) return {text:clarifications.title};
    const {action,input:p} = command;
    const title = action === 'list' ? 'Show your open tasks?' : ({add:'Add',complete:'Complete',reopen:'Reopen'}[action]+' task: '+p.title+'?');
    const detail = (action === 'add' ? 'Due '+p.date+(p.time?' at '+p.time:'')+(p.priority?', '+p.priority+' priority':'')+'. ' : '')+
      'Only tasks in this account are used. Your task list stays in Dexerion.';
    return {name,command,title,detail};
  }
  const command = validatePomodoroSkill(input);
  if (!command) return {text:clarifications.timer};
  // Connected chat can propose reversible timer changes without a verb
  // whitelist. The proposed operation is still shown for local confirmation.
  if (options.conversational && !['start','status','pause','resume'].includes(command.action) && !cues[command.action].test(text))
    return {text:clarifications.timer};
  const timingProblem = command.action==='start' && explicitDelayedStart(text) ?
    noScheduledStart : startTimingProblem(command);
  if (timingProblem) return {text:timingProblem};
  if (!settingsMatch(text,command))
    return {text:'I couldn’t match the proposed timer settings to your request. Nothing changed. Please clarify the durations, sound or blocked sites you want.'};
  return {name,command,...describePomodoroSkill(command)};
}
async function handleNaturalRequest({text,resolve,live,confirm,tasks,timer,basic,browser,onBrowserTool}) {
  if (!live()) return {cancelled:true};
  const allowed=topics(text);
  const response=await resolve(text,allowed);
  if (!live()) return {cancelled:true};
  const calls=response?.toolCalls;
  if (Array.isArray(calls) && calls.length===1 && browserTools.names.includes(calls[0]?.name)) {
    const {name,input,parseError}=calls[0];
    if (!browser || parseError || !allowed.includes(name)) return {text:'No browser action was taken.'};
    const chosen=browserTools.prepare(name,text,input,browser);
    if (!chosen) return {text:'I couldn’t match that to one supported browser action. Nothing changed.'};
    if (chosen.text) return {text:chosen.text};
    const accepted=await confirm({name,command:{action:chosen.action},title:chosen.title,detail:chosen.detail,yes:chosen.yes,no:chosen.no});
    if (!live()) return {cancelled:true};
    if (!accepted) return {text:'No browser action was taken.'};
    onBrowserTool?.(name,'run');
    try {
      const result=await chosen.run();
      onBrowserTool?.(name,'result',result.ok===true);
      return {text:result.ok?result.text:result.error||result.text};
    } catch {
      onBrowserTool?.(name,'result',false);
      return {text:'Could not complete the selected browser action.'};
    }
  }
  const proposal = decision(text,response);
  if (!live()) return {cancelled:true};
  if (!proposal.command) return {text:proposal.text};
  const timerStillMatches = proposal.name === TIMER ? bindPomodoroApproval(proposal.command,timer) : null;
  const accepted = await confirm(proposal);
  if (!live()) return {cancelled:true};
  if (!accepted) return {text:proposal.name === TASK?'No task was changed or shared.':'Timer unchanged.'};
  if (timerStillMatches && !timerStillMatches()) return {text:staleTimerApproval};
  // The one-shot natural Tasks/Timer route uses the same local trace as
  // native browser tools. Neither a provider message nor consent is success.
  onBrowserTool?.(proposal.name,'run');
  try {
    if (proposal.name === TASK) {
      let verified = false;
      const text = runNativeIntent(proposal.command,{tasks,onTaskOutcome:ok=>{verified=ok;}});
      onBrowserTool?.(proposal.name,'result',verified);
      return {text};
    }
    const outcome = executePomodoroSkill(proposal.command,timer,basic);
    onBrowserTool?.(proposal.name,'result',outcome.ok === true);
    return {text:outcome.ok ? outcome.result : outcome.error};
  } catch (error) {
    onBrowserTool?.(proposal.name,'result',false);
    throw error;
  }
}
module.exports={topics,nativeToolNames,isNativeTool,directMessage,toolRequest,decision,handleNaturalRequest};
