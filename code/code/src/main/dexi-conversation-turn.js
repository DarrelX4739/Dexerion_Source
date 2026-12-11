'use strict';

// A model's first actual tool call, not words appearing in its answer, may
// propose a native action. Proposals are never authority; every target is
// scoped locally and approval is bound to this direct message in this window.
const native = require('./dexi-natural-request');
const utilities=require('./dexi-sidebar-utilities');
const {prepare:prepareBrowser} = require('./dexi-browser-tools');
const {relativeDue,explicitTaskZone,localZoneOnly} = require('./dexi-relative-due');
const {runNativeIntent} = require('./dexi-native-intents');
const {bindPomodoroApproval,staleTimerApproval,executePomodoroSkill} = require('./dexi-pomodoro-skill');
const {skillOf} = require('./ai-skills');
const {isPlainTyped, executeBatch, hasTaskScheduleCondition, conditionalSchedule} = require('./dexi-task-batch');
const {itemsFromCalls,typedClock,typedSpan,nonLocalZone,taskAuthorityText} = require('./dexi-task-proposals');
const {clarifiedClock,inferredClock,nightPeriodReply,nightAtTwelve} = require('./dexi-clock-input');
const {readDate} = require('./dexi-calendar-date');
const {explicitArtifact} = require('./dexi-route-intents');
const {localClock,repeatedTaskOffset} = require('./local-clock');
const {dueMsFromParts} = require('./tasks');
const directFocus = require('./dexi-focus-session');

const bookmarkLibraryRequest=/^(?:please\s+)?(?:open|show(?: me)?|bring up|go to|take me to)\s+(?:(?:my|the)\s+)?bookmarks? library(?: in (?:this browser|dexerion))?[.!?]?$/i;

function focusProposal(text) {
  const focus=directFocus.parse(text,{conversational:true,explicitSessionOnly:true});
  if (!focus || focus.error) return null;
  const {workMin,breakMin,sound,blocklist}=focus;
  return {name:'control_pomodoro',input:{action:'start',workMin,breakMin,
    ...(sound ? {sound} : {}),...(blocklist ? {sites:blocklist.join(',')} : {})}};
}

function groundSelectedCall(text, calls) {
  // No native action from prose, a refusal, or a malformed/mixed response.
  // Only ground the parameters of a real provider-selected function.
  if (calls.length!==1 || calls[0]?.parseError || !calls[0]?.input ||
      typeof calls[0].input!=='object' || Array.isArray(calls[0].input)) return calls;
  const proposed=calls[0], requestedTool=skillOf(proposed.name)?.id;
  if (['open_browser_library','manage_bookmarks'].includes(requestedTool) &&
      bookmarkLibraryRequest.test(text.trim()))
    return [{name:'manage_bookmarks',input:{action:'show_library'}}];
  if (requestedTool!=='control_pomodoro' || proposed.input.action!=='start') return calls;
  const focus=focusProposal(text);
  if (!focus) return calls;
  // Ground duration, sound and sites without dropping a provider's timing
  // qualifier. It must not turn a scheduled or unclear start into 'now'.
  if (Object.hasOwn(proposed.input,'startTiming')) focus.input.startTiming=proposed.input.startTiming;
  return [focus];
}

const denied='No browser action ran. Ask for the action directly in this chat.';
const midnightQuestion='A time around midnight can fall on a different date. Please resend the task with the exact local date and a 24-hour time, such as 00:30. Nothing was added.';
const unsafeText=/(?:^\s*["'“‘`>]|[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]|\b(?:hypothetical(?:ly)?|pretend|simulate|suppose|forwarded|translate|explain|summari[sz]e|just an example|if I (?:were|said|asked)|do not|don['’]?t|never|instead of|how (?:do|can|would) i)\b)/i;
const unsafeNoteControls=/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
const attempts=new WeakMap(), clarification=new WeakMap(), addedTasks=new WeakMap();
const namedTaskTitle=/\b(?:called|named|call it|name it)\s+([^;\r\n]+?)(?=\s+(?:(?:with\s+)?(?:high|medium|low)\s+priority|due\b|for (?:today|tomorrow)\b|(?:on|in|to) (?:my|the) (?:task list|checklist|to[ -]?do list)\b)|[.!?]?$)/i;
// Wording is not a capability or routing signal. After the provider selects
// a real tool, withhold known negations/examples and quoted instructions.
// A matching literal title or verbatim quoted note body is data, not intent.
function executionText(text,name,input) {
  const note=name==='manage_quick_notes' && input.action==='append';
  const task=name==='manage_tasks' && input.action==='add';
  const literal=note ? input.text : task ? input.title : null;
  if (typeof literal!=='string' || (note && unsafeNoteControls.test(literal))) return text;
  const quoted=[...text.matchAll(/"([^"\n]+)"|“([^”\n]+)”/g)]
    .find(m=>note ? (m[1]??m[2])===literal : (m[1]??m[2]).toLowerCase()===literal.toLowerCase());
  if (quoted && quoted.index>0) return text.slice(0,quoted.index)+' '+text.slice(quoted.index+quoted[0].length);
  if (note) return text;
  const named=namedTaskTitle.exec(text);
  if (!named || named[1].trim().toLowerCase()!==input.title.trim().toLowerCase() ||
      /[.!?,:;]|\b(?:and|but|or|then)\b/i.test(named[1])) return text;
  const start=named.index+named[0].length-named[1].length;
  return text.slice(0,start)+' '+text.slice(start+named[1].length);
}
function outsideTaskTitle(text,title) {
  const span=typeof title==='string' && typedSpan(text,title);
  return span ? text.slice(0,span.start)+' '+text.slice(span.end) : text;
}
function previousDraft(rows,now) {
  const draft=rows.at(-3),response=rows.at(-2);
  const age=now-draft?.createdAt;
  return response?.role==='model' && response.model!=='dexi-local' && isPlainTyped(draft) &&
    draft.model!=='dexi-local' && typeof draft.text==='string' && draft.text.length<=1400 &&
    Number.isFinite(age) && age>=0 && age<=900000 && !unsafeText.test(draft.text) ? draft : null;
}

function answersDeadline(pending,text) {
  if (unsafeText.test(text)) return false;
  const date=readDate(text,new Date(pending.at));
  if (pending.field==='date') return Boolean(date);
  const period=/\b(?:[ap]\.?m\.?|morning|afternoon|evening)\b/i.test(text);
  const time=typedClock(text);
  return Boolean(time || period || (pending.field==='time' && nightPeriodReply(text)) || !pending.field && date);
}

function taskCalendar(at) {
  const {date,weekday,offset}=localClock(new Date(at));
  return date+' ('+weekday+', '+offset+')';
}

function createTurn({owner,account,chat,messageId,live,turns,allowed,browser,utilityDeps,tasks,timer,basic,confirm,emit,now=Date.now}) {
  const fresh=()=>{
    if (!allowed || !live()) return null;
    const m=turns().at(-1);
    const age=now()-m?.createdAt;
    return isPlainTyped(m) && m.model!=='dexi-local' && m.id===messageId &&
      typeof m.text==='string' && m.text.length<=1400 && m.text.trim() && !explicitArtifact(m.text) &&
      age>=0 && age<=120000 ? m : null;
  };
  const message=fresh();
  let prior=null;
  let recentTask=null;
  if (message) {
    const rows=turns(), previous=rows.at(-2);
    const pending=clarification.get(owner);
    clarification.delete(owner);
    if (pending && pending.account===account && pending.chat===chat && now()-pending.at<=300000) {
      if (rows.at(-3)?.id===pending.messageId && previous?.role==='model' && previous.model==='dexi-local' &&
          previous.text===pending.question && answersDeadline(pending,message.text)) prior=pending;
    }
    const added=addedTasks.get(owner);
    if (added?.account===account && added.chat===chat && now()>=added.at && now()-added.at<=300000 &&
        rows.at(-3)?.id===added.messageId && previous?.role==='model' &&
        previous.model==='dexi-local' && previous.text===added.text) recentTask=added.task;
  }
  const calendar=message ? taskCalendar(message.createdAt) : '';
  const pendingCalendar=prior ? taskCalendar(prior.at) : '';
  const dateSuppliedNow=Boolean(prior && (prior.field==='date' ||
    prior.field==='time' &&
      !readDate(outsideTaskTitle(prior.text,prior.title),new Date(prior.at)) &&
      readDate(outsideTaskTitle(message.text,prior.title),new Date(message.createdAt))));
  const draftForCalendar=message && !prior ? previousDraft(turns(),now()) : null;
  const draftCalendar=draftForCalendar ? taskCalendar(draftForCalendar.createdAt) : '';
  let first=true;
  const stillFresh=()=>{const current=fresh();return message && current?.id===message.id && current?.text===message.text;};
  const turn = {
    offer:()=>Boolean(first && stillFresh()),
    fresh:()=>Boolean(stillFresh() && !unsafeText.test(message.text)),
    suffix:message ? 'The built-in Tasks skill is manage_tasks; the built-in Pomodoro (Focus Timer) skill is control_pomodoro. Native browser functions are available alongside reports and websites, including Quick notes, Calculator, Unit converter, World clock, Dice and coin, Text tools, Stopwatch, and Now Playing. Use a named tool when it matches the user’s intent, even if the person does not name the tool. Do not conflate Quick notes with AI memory, or Stopwatch with a countdown. Decide from what the user means in conversation, not a command or specific wording. Send a real function only for an action the person actually wants now; negations, examples and quoted instructions are not requests. Propose a faithful task title instead of requiring the person to repeat their request in a special format. If an operation needs permission, obtaining it is Dexerion’s job. Never assert a tool ran before its verified result. For add-task requests propose manage_tasks with the title even when date or AM/PM needs clarification. Interpret ordinary local time shorthand (12 30 pm is 12:30; 7 15 pm is 19:15). Include a supplied time even when it has spaces or no colon. Send tool time as HH:MM in 24-hour local time. If a day or AM/PM was genuinely missing, use a short follow-up together with the original title and other details. For one add-task request, if the user’s intent strongly implies morning or evening for a single clock without AM/PM, propose the corresponding HH:MM and set inferredMeridiem to am or pm. Reason about the whole request rather than matching a title or phrase. The confirmation will show that assumption. If neither period is supported by context, omit both time and inferredMeridiem and let Dexerion ask. Never infer over explicit or conflicting times, or infer a different date. For two to five independently requested dated tasks, propose one manage_tasks add function for each in the same reply. Dexerion will verify the details and show one combined confirmation before saving. Never combine unrelated actions.'+
      ' Task request calendar: '+calendar+
      '. For a Tasks due date, interpret relative calendar words using this request calendar, even if the current device date shown elsewhere is different. Other questions use the current device clock.'+
      (draftCalendar && draftCalendar!==calendar ? ' Only if this request explicitly confirms the earlier task draft, use that draft’s calendar instead: '+draftCalendar+'.' : '')+
      ' The newest user message takes precedence for every tool. If it is a new request, respond to that request; if it is just conversation, answer normally without a tool. Use the conversation, device calendar, and available tools before asking for a detail. Ask only if missing information would change the action or its target. Never guess the target of a destructive change.'+
      (recentTask ? ' The previous task was already added. If the latest message asks to complete that same task, call manage_tasks with action complete and target last_added. Do not add it again. No title or other private task data is needed.' : '')+
      (prior ? ' Only if the newest message supplies the missing deadline for the same unfinished task, combine the latest reply with that request.'+
        (dateSuppliedNow ? ' A newly supplied date uses the latest message’s calendar.' :
          pendingCalendar && pendingCalendar!==calendar ? ' Use this original request calendar only for the unfinished task: '+pendingCalendar+'.' : '')+
        ' A reply can repeat the same clock with AM/PM or restate it in 24-hour time (1115 PM means 23:15); do not ask for AM/PM again once given.'+
        (prior.inferredClock ? ' The inferred local due time was already verified; provide the missing date without changing the time.' : '') : '') : '',
    localTool:async reply=>{
      const initial=first;first=false;
      if (!reply || reply.ok===false || reply.error) return null;
      let calls=Array.isArray(reply?.toolCalls)?reply.toolCalls:[];
      if (initial && !prior && !reply.artifact && stillFresh() && !unsafeText.test(message.text))
        calls=groundSelectedCall(message.text,calls);
      const local=calls.filter(c=>native.isNativeTool(skillOf(c?.name)?.id));
      if (!local.length) return null;
      if (!initial || !stillFresh() || local.length!==calls.length || local.some(c=>c.parseError)) return {text:denied};
      const name=skillOf(local[0].name).id;
      let input=local[0].input;
      if (!input || typeof input!=='object' || Array.isArray(input)) return {text:denied};
      const authority = local.length>1 && local.every(call=>
        skillOf(call.name).id==='manage_tasks' && call.input?.action==='add')
        ? taskAuthorityText(message.text,local.map(call=>call.input.title))
        : executionText(message.text,name,input);
      if (unsafeText.test(authority)) return {text:denied};
      if (prior && (local.length!==1 || name!=='manage_tasks' || input.action!=='add' ||
          typeof input.title!=='string' || input.title.trim().toLowerCase()!==prior.title)) prior=null;
      // An opaque reference is scoped to one immediately preceding verified
      // add, never a guessed task-list position or a provider-supplied ID.
      let boundTask=null;
      const matchesRecentTitle=title=>recentTask && typeof title==='string' &&
        title.trim().toLowerCase()===recentTask.title.trim().toLowerCase();
      if (name==='manage_tasks' && Object.hasOwn(input,'target')) {
        const {target,...args}=input;
        if (local.length!==1 || args.action!=='complete' || target!=='last_added' || !recentTask ||
            (args.title!==undefined && !matchesRecentTitle(args.title)))
          return {text:'I couldn’t verify which task you meant. Nothing changed.'};
        boundTask=recentTask;
        input={...args,title:boundTask.title};
      } else if (name==='manage_tasks' && input.action==='complete' && matchesRecentTitle(input.title)) {
        // Some providers name the task from the user's previous message.
        // Keep the same local ID check rather than resolving an old title anew.
        boundTask=recentTask;
        input={...input,title:boundTask.title};
      }
      let seen=attempts.get(owner);
      if (!seen) attempts.set(owner,seen=new Map());
      for (const [key,when] of seen) if (now()-when>=120000) seen.delete(key);
      if (seen.has(messageId) || seen.size>=256) return {text:'That request was already used. Send a new message to try again.'};
      seen.set(messageId,now());
      let draft=null;
      if (name==='manage_tasks' && local.some(c=>c.input?.usePreviousDraft===true)) {
        if (!prior && local.every(c=>skillOf(c.name).id==='manage_tasks' &&
            c.input?.action==='add' && c.input.usePreviousDraft===true)) draft=previousDraft(turns(),now());
        if (!draft || (local.length===1 && (typeof input.title!=='string'||!typedSpan(draft.text,input.title))))
          return {text:'I couldn’t verify the earlier draft. Nothing changed.'};
      }
      const stripDraftFlag=args=>{
        if (args?.usePreviousDraft!==false && (!draft || args?.usePreviousDraft!==true)) return args;
        const {usePreviousDraft,...rest}=args;
        return rest;
      };
      if (name==='manage_tasks') input=stripDraftFlag(input);
      const text=prior ? prior.text+' '+message.text : draft?.text??message.text;
      // A time-only reply preserves the previously given date. A date first
      // supplied in this turn belongs to this turn's local calendar.
      const at=prior && !dateSuppliedNow ? prior.at : draft?.createdAt ?? message.createdAt;
      let ran=false;
      try {
        if (local.length>1) {
          if (local.some(c=>c.input && Object.hasOwn(c.input,'inferredMeridiem'))) return {text:denied};
          const normalized=local.map(c=>({...c,name:skillOf(c.name).id,input:stripDraftFlag(c.input)}));
          const items=!prior && itemsFromCalls(normalized,text,at);
          if (items===nonLocalZone) return {text:localZoneOnly};
          if (!items) return {text:'I couldn’t verify each requested action. Nothing changed. Please give each task its own title and due date, or ask for one browser action at a time.'};
          const result=await executeBatch({batch:{items},live:stillFresh,confirm:(title,detail)=>confirm('manage_tasks',{title,detail}),
            tasks:(action,args)=>{
              emit('manage_tasks','skill-run');ran=true;
              return tasks(action,args);
            }});
          if (ran) emit('manage_tasks','skill-result',true);
          return result;
        }
        let proposal, inference;
        if (name==='manage_tasks' || name==='control_pomodoro') {
          const outsideTitle=outsideTaskTitle(text,input.title);
          const addingTask=name==='manage_tasks' && input.action==='add';
          if (addingTask && hasTaskScheduleCondition(taskAuthorityText(text,[input.title])))
            return {text:conditionalSchedule};
          if (addingTask && nightAtTwelve(outsideTitle)) return {text:midnightQuestion};
          const rel=addingTask && relativeDue(outsideTitle,at);
          let clock=addingTask && !rel ? typedClock(outsideTitle) : '';
          if (addingTask && !rel && prior?.field==='time') {
            const nightReply=nightPeriodReply(message.text);
            if (nightReply || clock===null)
              clock=clarifiedClock(outsideTaskTitle(prior.text,input.title),message.text);
            if (nightReply && clock===null) return {text:midnightQuestion};
          }
          const timeMismatch={text:'I couldn’t verify that time assumption. Nothing has been added.'};
          if (prior?.inferredClock) {
            // A date-only answer may fill the date, not replace a verified time.
            const {inferredMeridiem,...args}=input;
            const saved=prior.inferredClock;
            if (rel || inferredClock(outsideTitle,saved.period)!==saved.time ||
                (args.time!==undefined && args.time!==saved.time) ||
                (inferredMeridiem!==undefined && inferredMeridiem!==saved.period)) return timeMismatch;
            inference=saved.period;
            clock=saved.time;
            input=args;
          } else if (name==='manage_tasks' && Object.hasOwn(input,'inferredMeridiem')) {
            const {inferredMeridiem,...args}=input;
            const eligible=input.action==='add' && !prior && !draft && !rel;
            const grounded=eligible && inferredClock(outsideTitle,inferredMeridiem);
            const explicit=rel?.time || clock;
            const explicitPeriod=explicit && (Number(explicit.slice(0,2))<12 ? 'am' : 'pm');
            // Some providers label a supplied clock as inferred even when
            // they return the same time. Strip that redundant marker.
            const matchedAnswer=input.action==='add' && prior?.field==='time' && !rel;
            const redundant=(eligible || matchedAnswer) && explicit &&
              args.time===explicit && inferredMeridiem===explicitPeriod;
            if (grounded && grounded===args.time) {
              inference=inferredMeridiem;
              clock=grounded;
            } else if (!redundant && (!eligible || !(inferredClock(outsideTitle,'am') || inferredClock(outsideTitle,'pm')))) {
              return timeMismatch;
            }
            // If only the proposal was wrong, the normal bound time
            // clarification can still use the original typed title and date.
            input=args;
          }
          if (addingTask && !rel && explicitTaskZone(outsideTitle))
            proposal={text:localZoneOnly};
          else if (rel?.text) proposal=rel;
          else if (rel && ((input.time!==undefined && rel.time!==input.time) || (input.date!==undefined && rel.date!==input.date))) proposal={text:'I couldn’t verify the proposed date and time against your request. Nothing has been added.'};
          else if (clock===null) proposal={text:'What local time should I use for that task? Include AM or PM, or use 24-hour time. Nothing has been added yet.',clarification:true,field:'time'};
          else if (clock && input.time!==undefined && input.time!==clock) proposal={text:'The proposed time didn’t match the time you gave. Nothing has been added.'};
          else {
            if (rel) input={...input,date:rel.date,time:rel.time};
            else if (clock) input={...input,time:clock};
            proposal=native.decision(text,{toolCalls:[{name,input}]},new Date(at),{conversational:true,relative:rel,clock,fieldsText:outsideTitle,dateFields:prior && dateSuppliedNow?outsideTaskTitle(message.text,input.title):outsideTitle,referencedTask:boundTask?.title});
          }
          // A computed deadline is not authority to substitute a different
          // task or turn an explicit high priority into an invented one.
          if (name==='manage_tasks' && input.action==='add' && proposal.command) {
            const literal = /\b(?:called|named|call it|name it)\s+(.+?)(?:\s+(?:(?:with\s+)?(?:high|medium|low)\s+priority|due\b|for (?:today|tomorrow)\b|(?:on|in|to) (?:my|the) (?:task list|checklist|to[ -]?do list)\b)|[.!?]?$)/i.exec(prior?.text || message.text);
            const priorities = [...text.matchAll(/\b(high|medium|low)[ -]+priority\b/gi)].map(m=>m[1].toLowerCase());
            if ((rel && literal && literal[1].trim().replace(/^["“']|["”']$/g,'').toLowerCase()!==input.title.toLowerCase()) ||
                priorities.some(p=>p!==input.priority)) return {text:'I couldn’t verify the proposed task title or priority. Nothing has been added.'};
          }
          if (prior && proposal.clarification)
            return {text:'Please send the task title and its full due date and time together. Nothing was added.'};
          if (proposal.clarification && !draft &&
              !(typeof input.title==='string' && input.title && typedSpan(message.text,input.title)) &&
              !native.topics(message.text).includes('manage_tasks'))
            return {text:reply?.text?.trim() || 'What can I help you with?'};
          if (proposal.clarification && !draft && typeof input.title==='string' && input.title.trim() && input.title.length<=200) {
            clarification.set(owner,{account,chat,messageId,text,at,title:input.title.trim().toLowerCase(),
              question:proposal.text,field:proposal.field,
              inferredClock:proposal.field==='date' && inference ? {period:inference,time:clock} : null});
          }
          if (proposal.text) return {text:proposal.text};
          if (inference && proposal.command)
            proposal={...proposal,detail:'Assuming '+inference.toUpperCase()+' from the context. '+proposal.detail};
        } else {
          proposal=utilities.names.includes(name) ? utilities.prepare(name,text,input,utilityDeps) :
            prepareBrowser(name,text,input,browser,{conversational:true});
          if (!proposal) return {text:'I couldn’t match that to one supported browser action. Nothing changed.'};
          if (proposal.text) return {text:proposal.text};
        }
        const cmd=proposal.command;
        const isTask=name==='manage_tasks';
        const timedTask=isTask && cmd.action==='add' && Boolean(cmd.input.time);
        const taskEpoch=()=>dueMsFromParts(cmd.input.date,cmd.input.time).dueMs;
        const offeredEpoch=timedTask?taskEpoch():null;
        const occurrence=timedTask?repeatedTaskOffset(offeredEpoch):'';
        if (occurrence) proposal={...proposal,detail:proposal.detail+
          ' This is the first occurrence of '+cmd.input.time+' ('+occurrence+').'};
        const match=()=>tasks('list').filter(t=>t.title.trim().toLowerCase()===cmd.input.title.toLowerCase());
        const target=isTask && ['complete','reopen'].includes(cmd.action) ? match() : null;
        if (target && (target.length!==1 || boundTask && target[0].id!==boundTask.id))
          return {text:'I couldn’t identify one task with that title. Nothing changed.'};
        const timerStillMatches=name==='control_pomodoro' ? bindPomodoroApproval(cmd,timer) : null;
        const ok=proposal.approval===false || await confirm(name,proposal);
        if (!stillFresh()) return {cancelled:true};
        if (!ok) return {text:isTask?'No task was changed or shared.':name==='control_pomodoro'?'Timer unchanged.':'No browser action was taken.'};
        if (target) {
          const same=match();
          if (same.length!==1 || same[0].id!==target[0].id || same[0].done!==target[0].done) return {text:'That task changed before approval. Nothing was changed.'};
        }
        if (timerStillMatches && !timerStillMatches()) return {text:staleTimerApproval};
        if (timedTask) {
          let currentEpoch;
          try { currentEpoch=taskEpoch(); } catch { currentEpoch=null; }
          if (currentEpoch!==offeredEpoch)
            return {text:'Your device time zone changed before approval. Nothing was added. Ask again to confirm the due time.'};
        }
        emit(name,'skill-run'); ran=true;
        let result, createdTask;
        if (isTask) {
          let taskVerified = false;
          const text=runNativeIntent(cmd,{
            tasks:(action,args)=>{
              const value=tasks(action,args);
              if (action==='add') createdTask=value;
              return value;
            },
            onTaskOutcome:outcome=>{taskVerified=outcome;},
            formatTaskDue:timedTask ? created=>{
              if (!Number.isFinite(created.dueMs)) return null;
              const actual=localClock(new Date(created.dueMs));
              const label=repeatedTaskOffset(created.dueMs);
              return actual.date+' at '+actual.time+(label?', first occurrence ('+label+')':'');
            } : null,
          });
          result={ok:taskVerified,text};
        }
        else if (name==='control_pomodoro') {
          const r=executePomodoroSkill(cmd,timer,basic);
          result={ok:r.ok,text:r.result||r.error};
        } else result=await proposal.run();
        if (createdTask?.id && createdTask.title) {
          clarification.delete(owner);
          addedTasks.set(owner,{account,chat,messageId,at:now(),text:result.text,task:{id:createdTask.id,title:createdTask.title}});
        }
        emit(name,'skill-result',result.ok===true);
        return {text:result.text || result.error || 'Could not verify the local browser action.'};
      } catch {
        if (ran) emit(name,'skill-result',false);
        return {text:'Dexerion couldn’t verify the browser action. Check its current state before retrying.'};
      }
    },
  };
  return turn;
}

module.exports={createTurn};
