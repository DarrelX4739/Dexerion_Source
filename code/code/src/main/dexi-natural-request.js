'use strict';

// Natural tools are deliberately separate from the chat/agent tool loop. The
// resolver sees just the person's current instruction; its response is a
// proposal, never authority to change anything.
const { validateTaskSkill, runNativeIntent } = require('./dexi-native-intents');
const { validatePomodoroSkill, describePomodoroSkill, executePomodoroSkill } = require('./dexi-pomodoro-skill');

const TASK = 'manage_tasks', TIMER = 'control_pomodoro';
const isNativeTool = name => name === TASK || name === TIMER;
const taskTopic = /\b(?:tasks?|to[ -]?dos?|remind(?:er| me)|my list|checklist)\b/i;
const timerTopic = /\b(?:p(?:ro|o)modoro|focus(?:ed)?(?: session| block| timer)?|timer|work sprint|study sprint|work session|study session)\b/i;
const stopwatchTopic = /\bstop[ -]?watch(?:es)?\b/i;
const explicitTimerTopic = /\b(?:p(?:ro|o)modoro|focus(?:ed)?[ -](?:session|block|timer))\b/i;
const intent = /\b(?:add|creat(?:e|ing)|mak(?:e|ing)|put|jot|remember to|remind me|pencil|schedul(?:e|ing)|need|want|could i get|give me|i have to|tick|check|mark|finish(?:ed)?|done|complete(?:d)?|reopen|undo|cross|bring back|list|show|what(?:'s|’s| is| are| do)?|which|how (?:much|long)|any|left|start|set|give|let['’]?s|help me|pause|take|resume|continue|hold|suspend|unpause|restart|begin|launch|stop|cancel|reset|skip|break|block|unblock|change|switch|tell me|turn|kick off|spin up)\b/i;
const notAnAction = /(?:^[\s"'“‘`>]|[\r\n\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]|\b(?:if|suppose|pretend|hypothetical(?:ly)?|example|example of|simulate|forwarded|summari[sz]e|explain|translate|write (?:a|an|some)|how (?:do i|would|does|can i)|what (?:is|are) (?:an?|the best)|what if|why|instead of|don['’]t|do not|never|from (?:the|this|my) (?:page|tab|file|chat|website))\b)/i;
function topics(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 700 || notAnAction.test(text.trim()) || !intent.test(text)) return [];
  // "Stopwatch timer" refers to elapsed time, not a timed Pomodoro phase.
  // Preserve recovery for a request that explicitly names the Focus Timer.
  const focusTimer = timerTopic.test(text) && (!stopwatchTopic.test(text) || explicitTimerTopic.test(text));
  return [taskTopic.test(text) && TASK, focusTimer && TIMER].filter(Boolean);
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
  list:/\b(?:list|show|what|which|check|left|any|outstanding|pending|read|see)\b/i,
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
const readOnly = /\b(?:what(?:[’']s| is| are| do)|which|how (?:much|long)|show me|list my|without changing|just check|status only)\b/i;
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
  return !days.size || (days.size === 1 && days.has(output));
}
function toolRequest(text, names, toolDefinitions, now=new Date()) {
  const day = localDay(now);
  return {
    system: 'Interpret ONLY the current direct request. Today in the browser is '+day+' ('+
      ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][now.getDay()]+'). '+
      'Propose exactly one supplied native function using its schema. Never execute anything or claim success. '+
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
function decision(text, response, now=new Date()) {
  const calls = response?.toolCalls;
  if (!Array.isArray(calls) || !calls.length) return {text:'No native action was taken. Try a direct command such as “List my tasks” or “Start a 25-minute Pomodoro”.'};
  if (calls.length !== 1 || calls[0]?.parseError) return {text:clarifications.single};
  const {name,input} = calls[0];
  if (name === 'clarify_native') return {text:Object.hasOwn(clarifications,input?.reason) ? clarifications[input.reason] : clarifications.ambiguous};
  if (!topics(text).includes(name) || !input || typeof input !== 'object' || Array.isArray(input)) return {text:clarifications.ambiguous};
  const cues = name === TASK ? taskCues : timerCues;
  if (!Object.hasOwn(cues,input.action) || !cues[input.action].test(text) ||
      (readOnly.test(text) && !['list','status'].includes(input.action))) return {text:clarifications.ambiguous};
  if (/\b(?:and then|after that|or (?:instead|maybe)|then (?:start|add|create|complete|pause|reset|reopen))\b/i.test(text)) return {text:clarifications.single};
  if (name === TASK) {
    if (input.action === 'add' && (!input.date || !sniffDate.test(text) || !groundedTaskDate(text,input.date,now))) return {text:clarifications.date};
    if (input.time && !/\b(?:\d{1,2}:\d{2}|\d{1,2}\s*(?:am|pm)|noon|midnight|at (?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve))\b/i.test(text)) return {text:clarifications.ambiguous};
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
async function handleNaturalRequest({text,resolve,live,confirm,tasks,timer,basic}) {
  if (!live()) return {cancelled:true};
  const proposal = decision(text,await resolve(text,topics(text)));
  if (!live()) return {cancelled:true};
  if (!proposal.command) return {text:proposal.text};
  const accepted = await confirm(proposal);
  if (!live()) return {cancelled:true};
  if (!accepted) return {text:proposal.name === TASK?'No task was changed or shared.':'Timer unchanged.'};
  if (proposal.name === TASK) return {text:runNativeIntent(proposal.command,{tasks})};
  const outcome = executePomodoroSkill(proposal.command,timer,basic);
  return {text:outcome.ok ? outcome.result : outcome.error};
}

// Recover only an unmistakably direct first-turn Tasks or Timer request.
// A tool from another feature is never replaced, and a recovered proposal
// still travels through the standard sidebar skill loop and one-time consent.
async function recoverStructuredTool({text,reply,resolve,live,toolDefinitions,validProposal,hasTextProposal}) {
  const names = topics(text);
  if (names.length !== 1 || !live() || reply?.cancelled || reply?.artifact || hasTextProposal(reply?.text)) return null;
  const [name] = names;
  const calls = Array.isArray(reply?.toolCalls) ? reply.toolCalls : [];
  if (calls.some(call => call?.name !== name || validProposal(call))) return null;
  try {
    const proposed = await resolve(toolRequest(text,names,toolDefinitions));
    if (!live()) return { cancelled: true };
    if (!Array.isArray(proposed?.toolCalls) || !proposed.toolCalls.length) {
      return { model:'dexi-local', text:'I couldn’t prepare a browser action. No changes were made.' };
    }
    const checked = decision(text,proposed);
    if (checked.name === name && checked.command && validProposal(proposed.toolCalls[0])) {
      return { ...reply, text: '', artifact: null, toolCalls: [proposed.toolCalls[0]] };
    }
    return { model:'dexi-local', text: checked.text || 'No browser action was run.' };
  } catch {
    return live() ? { model:'dexi-local', text:'I couldn’t reach the AI provider to prepare the browser action. Nothing was changed.' }
      : { cancelled: true };
  }
}
module.exports={topics,isNativeTool,directMessage,toolRequest,decision,handleNaturalRequest,recoverStructuredTool};
