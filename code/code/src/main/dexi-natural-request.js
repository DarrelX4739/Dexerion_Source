'use strict';

// Natural tools are deliberately separate from the chat/agent tool loop. The
// resolver sees just the person's current instruction; its response is a
// proposal, never authority to change anything.
const browserTools = require('./dexi-browser-tools');
const {deviceClockLine} = require('./local-clock');
const { explicitArtifact, workspaceCreation, readingListSave } = require('./dexi-route-intents');
const readingTool=require('./dexi-reading-tool');
const { validateTaskSkill, runNativeIntent } = require('./dexi-native-intents');
const { validatePomodoroSkill, describePomodoroSkill, executePomodoroSkill } = require('./dexi-pomodoro-skill');

const TASK = 'manage_tasks', TIMER = 'control_pomodoro';
const nativeToolNames = [TASK,TIMER,...browserTools.names];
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
const sniffDate = /\b(?:today|tomorrow|tonight|yesterday|next (?:week|month|year)|in (?:\d+|one|two|three|four|five|six|seven) (?:days?|weeks?|months?)|(?:mon|tues|wednes|thurs|fri|satur|sun)day|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|\d{1,4}[/-]\d{1,2}(?:[/-]\d{1,4})?)\b/i;
function localDay(now) {
  return [now.getFullYear(), String(now.getMonth()+1).padStart(2,'0'), String(now.getDate()).padStart(2,'0')].join('-');
}
function groundedTaskDate(text, output, now) {
  const absolute = text.match(/\b\d{4}-\d{2}-\d{2}\b/g) || [];
  const relative = text.match(/\b(?:today|tonight|tomorrow|yesterday)\b/ig) || [];
  const days = new Set(absolute);
  for (const term of relative) {
    const d = new Date(now);
    d.setDate(d.getDate()+({tomorrow:1,yesterday:-1}[term.toLowerCase()] || 0));
    days.add(localDay(d));
  }
  for (const match of text.matchAll(/\bin (\d{1,3}|one|two|three|four|five|six|seven) (days?|weeks?)\b/ig)) {
    const count={one:1,two:2,three:3,four:4,five:5,six:6,seven:7}[match[1].toLowerCase()] ?? Number(match[1]);
    const d=new Date(now);d.setDate(d.getDate()+count*(match[2].toLowerCase().startsWith('week')?7:1));
    days.add(localDay(d));
  }
  const weekdays=['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
  const named=[...text.matchAll(/\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/ig)];
  if (named.some(m=>weekdays[new Date(output+'T12:00:00').getDay()]!==m[1].toLowerCase())) return false;
  return !days.size || (days.size === 1 && days.has(output));
}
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
// The provider still resolves natural intent. Independently cross-check one
// unambiguous explicit work/break duration before showing its proposal. Do not
// infer a unit, interpret word numbers, or guess which of several durations
// belongs to each phase. Those still use the ordinary confirmation path.
function clearSingleTimerDuration(text) {
  const durations = text.match(/\b(?:\d+(?:\.\d+)?)[ -]*(?:min(?:ute)?s?|hours?|hrs?|seconds?|secs?)\b/ig) || [];
  if (durations.length !== 1 || /\b(?:about|around|roughly|at least|at most|up to|between|rather than|instead|or)\b/i.test(text)) return null;
  const value = String.raw`(?<![0-9.\-])([0-9]{1,3})[ -]*(?:min(?:ute)?s?)\b`;
  const work = new RegExp(`\\b(?:focus|work|study) for ${value}|${value} (?:to|of) (?:focus|work|study)\\b`,'i').exec(text);
  const rest = new RegExp(`\\b(?:break|rest) for ${value}|${value} (?:to|of) (?:rest|take a break)\\b`,'i').exec(text);
  if (Boolean(work) === Boolean(rest)) return null;
  return { phase:work?'work':'break', minutes:Number((work||rest)[1]||(work||rest)[2]) };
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
      (readOnly.test(text) && !['list','status'].includes(input.action))) return {text:clarifications.ambiguous};
  if (/\b(?:and then|after that|or (?:instead|maybe)|then (?:start|add|create|complete|pause|reset|reopen))\b/i.test(text)) return {text:clarifications.single};
  if (name === TASK) {
    const fields=options.fieldsText ?? text;
    if (input.action === 'add' && !options.relative) {
      if (!input.date || !sniffDate.test(fields)) return options.conversational ? {clarification:true,text:'What day should this task be due? Nothing has been added yet.'} : {text:clarifications.date};
      if (!groundedTaskDate(fields,input.date,now)) return {text:'I couldn’t verify the requested due date. Nothing has been added.'};
    }
    if (input.time && !options.relative && !/\b(?:\d{1,2}:\d{2}|\d{1,2}\s*(?:am|pm)|noon|midnight|at (?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve))\b/i.test(fields)) return {text:clarifications.ambiguous};
    if (input.priority && !/\b(?:priorit(?:y|ise|ize)|urgent|important|low|medium|high)\b/i.test(text)) return {text:clarifications.ambiguous};
    const command = validateTaskSkill(input);
    if (!command || (command.input.title && !text.toLowerCase().includes(command.input.title.toLowerCase()))) return {text:clarifications.title};
    const {action,input:p} = command;
    const title = action === 'list' ? 'Show your open tasks?' : ({add:'Add',complete:'Complete',reopen:'Reopen'}[action]+' task: '+p.title+'?');
    const detail = (action === 'add' ? 'Due '+p.date+(p.time?' at '+p.time:'')+(p.priority?', '+p.priority+' priority':'')+'. ' : '')+
      'Only tasks in this account are used. Your task list stays in Dexerion.';
    return {name,command,title,detail};
  }
  const command = validatePomodoroSkill(input);
  if (!command) return {text:clarifications.timer};
  if (options.conversational && !['start','status'].includes(command.action) && !cues[command.action].test(text))
    return {text:clarifications.timer};
  if (command.action === 'start') {
    const explicit = clearSingleTimerDuration(text);
    if (explicit && (explicit.phase !== command.phase ||
        command.patch[explicit.phase === 'work' ? 'workMin' : 'breakMin'] !== explicit.minutes)) {
      return {text:'I couldn’t match the requested timer duration. Please restate the phase and minutes.'};
    }
  }
  // Do not present a provider-invented site as if the user named it. For
  // common shorthand (e.g. “block YouTube”), confirmation shows the full host.
  const source = text.toLowerCase();
  if (command.sites.some(host => !source.includes(host) && !(host.endsWith('.com') && source.includes(host.slice(0,-4))))) return {text:clarifications.timer};
  if ((input.sound !== undefined && !/\b(?:sound|audio|noise|rain|silent|mute|drizzlo|cuphaze|nodland|glidelo|hum|pad)\b/i.test(text)) ||
      (input.volume !== undefined && !/\b(?:volume|louder|quieter|percent)\b|%/i.test(text))) return {text:clarifications.timer};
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
  const accepted = await confirm(proposal);
  if (!live()) return {cancelled:true};
  if (!accepted) return {text:proposal.name === TASK?'No task was changed or shared.':'Timer unchanged.'};
  if (proposal.name === TASK) return {text:runNativeIntent(proposal.command,{tasks})};
  const outcome = executePomodoroSkill(proposal.command,timer,basic);
  return {text:outcome.ok ? outcome.result : outcome.error};
}
module.exports={topics,nativeToolNames,isNativeTool,directMessage,toolRequest,decision,handleNaturalRequest};
