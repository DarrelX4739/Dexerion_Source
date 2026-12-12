'use strict';
const { test, expect }=require('@playwright/test');
const fs=require('node:fs/promises');
const path=require('node:path');
const { launchDexerion }=require('./app');

test('Dexi chat directly controls native account tasks and the focus timer without a provider',async()=>{
  const {app,win,profile}=await launchDexerion({chromiumSandbox:true,attempts:1});
  const rpc=(channel,...args)=>win.evaluate(([name,params])=>window.dexerion.invoke(name,...params),[channel,args]);
  try {
    await win.waitForURL(u=>u.protocol==='file:'&&u.pathname.endsWith('/shell.html'));
    expect((await rpc('dex:ai-status')).hasKey).toBe(false);
    await rpc('dex:ai-open');
    await expect(win.locator('#ai-keywarn-text')).toContainText('work without a key');
    await expect(win.locator('#ai-input')).toHaveAttribute('aria-label','Ask Dexi');
    const thread=win.locator('#ai-messages');
    const input=win.locator('#ai-input');
    async function ask(text,reply){
      await input.fill(text);
      await input.press('Enter');
      await expect(thread).toContainText(reply);
      await expect(win.locator('#ai-send')).toHaveAttribute('aria-label','Send');
    }
    await ask('/help','Local commands (no provider needed)');
    await expect(thread).toContainText('Dexi asks you to confirm before clearing it.');
    expect(await rpc('dex:tasks-list')).toHaveLength(0);
    const taskFile = path.join(profile, 'Accounts', 'default', 'tasks.json');
    const zoneCases = [['Pacific', 'pacific'], ['PT', 'pt'], ['in Seattle (WA)', 'seattle-wa'], ['(Seattle, U.S.)', 'seattle-us'],
      ['P.T.', 'dotted-pt'], ['PT (Seattle)', 'pt-with-place'], ['Pacific (Seattle, WA)', 'pacific-with-place']];
    const conditionalCases = [['unless','unless'], ['only when','only-when'], ['provided','provided']];
    for (const [stepName, attachment, request, expected = 'Please restate the due date and time in local time. Nothing was added.'] of [
      ['Ask for device-local time rather than offering the Seattle batch without a provider', 'dexi-seattle-keyless-task-refusal',
        'Add a task due 2032-05-03 at 09:30 in Seattle called Review handoff and add another task called Send notes due 2032-05-04 at 19:00'],
      ['Reject a parenthesized Seattle deadline without a provider', 'dexi-seattle-keyless-parentheses-refusal',
        'Add a task due 2032-05-03 at 09:30 (Seattle) called Review handoff and add another task called Send notes due 2032-05-04 at 19:00'],
      ...zoneCases.map(([qualifier, key]) => ['Ask for device-local wording without a provider: ' + qualifier,
        'dexi-pacific-keyless-' + key + '-refusal',
        'Add a task due 2032-05-03 at 09:30 ' + qualifier + ' called Review handoff and add another task called Send notes due 2032-05-04 at 19:00']),
      ...conditionalCases.map(([qualifier,key])=>['Do not turn a keyless scheduling condition into a task title: '+qualifier,
        'dexi-conditional-keyless-'+key+'-refusal',
        'Add a task due 2032-05-03 at 09:30 local time called “Inspect the pump” '+qualifier+
          ' the pump is shut down and add another task called Send notes due 2032-05-04 at 19:00',
        'No tasks were added.']),
      ['Slash-delimited zone metadata is not a device-local Tasks deadline', 'dexi-sixth-keyless-pt-slash-place',
        'Add a task due 2032-05-03 at 09:30 PT / Seattle called Review handoff and add another task called Send notes due 2032-05-04 at 19:00'],
      ['A semicolon after a quoted title does not erase an external condition', 'dexi-sixth-keyless-semicolon-provided',
        'Add a task due 2032-05-03 at 09:30 local time called “Inspect the pump”; provided the supervisor approves and add another task called Send notes due 2032-05-04 at 19:00',
        'No tasks were added.'],
      ['An external condition between the clock and title does not become unconditional', 'dexi-sixth-keyless-clock-provided',
        'Add a task due 2032-05-03 at 09:30 provided the supervisor approves called “Inspect the pump” and add another task called Send notes due 2032-05-04 at 19:00',
        'No tasks were added.'],
    ]) await test.step(stepName, async () => {
      const replies = thread.locator('.ai-message.model'), count = await replies.count();
      const card = win.locator('#ai-ask');
      await expect(card).toBeHidden();
      expect((await rpc('dex:get-state')).account?.id).toBe('default');
      const taskBytes = () => fs.readFile(taskFile, 'utf8').catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      const taskBefore = await rpc('dex:tasks-list'), bytesBefore = await taskBytes();
      const consent = await card.evaluateHandle(box => {
        if (!box.hidden) throw new Error('Expected a hidden Tasks approval card before the owned turn');
        let shown = false;
        const observe = records => { shown ||= !box.hidden || records.some(record => record.oldValue === null); };
        const observer = new MutationObserver(observe);
        observer.observe(box, { attributes: true, attributeFilter: ['hidden'], attributeOldValue: true });
        return { seen() { observe(observer.takeRecords()); return shown; }, stop: () => observer.disconnect() };
      });
      try {
        await input.fill(request);
        await input.press('Enter');
        await expect(replies).toHaveCount(count + 1);
        await expect(replies.last()).toContainText(expected);
        await expect(win.locator('#ai-send')).toHaveAttribute('aria-label','Send');
        await expect(card).toBeHidden();
        const status = await rpc('dex:ai-status'), taskAfter = await rpc('dex:tasks-list'), bytesAfter = await taskBytes();
        const consentShown = await consent.evaluate(probe => probe.seen());
        expect(status.hasKey).toBe(false);
        expect(consentShown).toBe(false);
        expect(taskAfter).toEqual(taskBefore);
        expect(bytesAfter).toBe(bytesBefore);
        await test.info().attach(attachment, {
          contentType: 'application/json', body: JSON.stringify({ route: 'keyless', providerConfigured: status.hasKey,
            newModelRows: await replies.count() - count, consentShown, taskCounts: [taskBefore.length, taskAfter.length],
            savedTaskMutations: 0, taskStoreBytesUnchanged: bytesAfter === bytesBefore }),
        });
      } finally {
        try { await consent.evaluate(probe => probe.stop()); }
        finally { await consent.dispose(); }
      }
    });
    await ask('Add a task to pack my bag due 2030-01-01 at 09:30 with high priority','Added pack my bag to your tasks for 2030-01-01 at 09:30.');
    let tasks=await rpc('dex:tasks-list');
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({title:'pack my bag',priority:'high',hasTime:true,done:false});
    await ask('Can you use my tasks?','Dexi can use your built-in Tasks and Pomodoro timer right here');
    expect((await rpc('dex:tasks-list'))).toEqual(tasks);
    await ask('What tasks do I have?','Your open tasks:');
    await expect(thread).toContainText('pack my bag');
    await ask('Complete task pack my bag','Completed pack my bag.');
    expect((await rpc('dex:tasks-list'))[0].done).toBe(true);
    await ask('Reopen task pack my bag','Reopened pack my bag.');
    expect((await rpc('dex:tasks-list'))[0].done).toBe(false);

    const request='Can you help me make a task for going to the band camp info session tomorrow due at 1230 high priority also add another task due today at 7pm called pack for band camp high priority as well';
    const card=win.locator('#ai-ask');
    await input.fill(request);
    await input.press('Enter');
    await expect(card).toContainText('Add these 2 tasks?');
    await expect(card).toContainText('12:30');
    await expect(card).toContainText('19:00');
    await expect(card).toContainText('high priority');
    expect(await rpc('dex:tasks-list')).toHaveLength(1);
    await win.click('#ai-ask-yes');
    await expect(thread).toContainText('Added 2 tasks to Dexerion');
    const batchRows=(await rpc('dex:tasks-list')).filter(t=>t.title.includes('band camp'));
    expect(batchRows).toHaveLength(2);
    expect(batchRows.map(t=>[t.title,t.priority,new Date(t.dueMs).getHours(),new Date(t.dueMs).getMinutes()]))
      .toEqual([['pack for band camp','high',19,0],['going to the band camp info session','high',12,30]]);
    await expect(win.locator('#ai-send')).toHaveAttribute('aria-label','Send');
    await ask('add them in dexerion','no recent unsubmitted task list');
    expect(await rpc('dex:tasks-list')).toHaveLength(3);

    await ask('ok can you please dont make a new task for sunning hte clothes due 7 pm','No task was added.');
    expect(await rpc('dex:tasks-list')).toHaveLength(3);

    const before=await rpc('dex:pomo-state');
    await ask('Start a 20-minute Pomodoro','The work timer is running with');
    const started=await rpc('dex:pomo-state');
    expect(started).toMatchObject({phase:'work',running:true,workMin:before.workMin});
    await ask('Pause my Pomodoro','The work timer is paused with');
    expect((await rpc('dex:pomo-state')).running).toBe(false);
    await ask('Resume my Pomodoro','The work timer is running with');
    expect((await rpc('dex:pomo-state')).running).toBe(true);
    await ask('Stop my Pomodoro','The Pomodoro timer is idle.');
    expect(await rpc('dex:pomo-state')).toMatchObject({phase:'idle',running:false});

    for (const [phase, attachment, title, nextTitle, nextPhrase] of [
      ['A quoted title clock does not override its explicitly local keyless batch deadlines',
        'dexi-quoted-title-keyless-task-batch', 'Review at 09:30 in Seattle', 'Send notes', 'Send notes'],
      ['Literal quoted if and never titles do not block a local keyless batch',
        'dexi-literal-if-never-keyless-batch', 'Check if the pump is off', 'Never leave the gate open', '“Never leave the gate open”'],
      ['Literal unless and only when stay within explicitly quoted keyless titles',
        'dexi-conditional-literal-keyless-batch', 'Inspect provided parts unless labeled damaged',
        'Send only when the handoff is complete','“Send only when the handoff is complete”'],
    ]) await test.step(phase, async () => {
      const request = 'Add a task due 2032-05-03 at 19:00 local time called “' + title +
        '” and add another task called ' + nextPhrase + ' due 2032-05-04 at 19:00';
      const replies = thread.locator('.ai-message.model'), count = await replies.count();
      const old = await rpc('dex:tasks-list'), ids = new Set(old.map(task => task.id));
      const beforeBytes = await fs.readFile(taskFile, 'utf8');
      const businessFields = rows => rows.map(({ id, title, dueMs, priority, done }) => ({ id, title, dueMs, priority, done }));
      const newTasks = rows => rows.filter(task => !ids.has(task.id))
        .map(({title,dueMs,hasTime,done}) => ({title,dueMs,hasTime,done})).sort((a,b) => a.dueMs - b.dueMs);
      const expected = [
        { title, dueMs: new Date(2032, 4, 3, 19).getTime(), hasTime: true, done: false },
        { title: nextTitle, dueMs: new Date(2032, 4, 4, 19).getTime(), hasTime: true, done: false },
      ];
      await expect(card).toBeHidden();
      await input.fill(request);
      await input.press('Enter');
      await expect(card).toBeVisible();
      await expect(card).toContainText('Add these 2 tasks?');
      await expect(card).toContainText(title + ' · 2032-05-03 at 19:00');
      await expect(card).toContainText(nextTitle + ' · 2032-05-04 at 19:00');
      const beforeConsent = await rpc('dex:tasks-list');
      expect(businessFields(beforeConsent)).toEqual(businessFields(old));
      // An earlier, unrelated reminder may transition while the fixture runs.
      // Require complete task-field equality except the two delivery bits.
      const withoutReminderDelivery = rows => rows.map(({remindedDue,remindedPre,...task}) => task);
      expect(withoutReminderDelivery(JSON.parse(await fs.readFile(taskFile,'utf8')))).toEqual(withoutReminderDelivery(JSON.parse(beforeBytes)));
      await win.click('#ai-ask-yes');
      await expect(replies).toHaveCount(count + 1);
      await expect(replies.last()).toContainText('Added 2 tasks to Dexerion');
      await expect(replies.last()).toContainText(title);
      await expect(card).toBeHidden();
      await expect(win.locator('#ai-send')).toHaveAttribute('aria-label','Send');
      const after = await rpc('dex:tasks-list'), saved = JSON.parse(await fs.readFile(taskFile,'utf8'));
      expect(after).toHaveLength(old.length + 2);
      expect(businessFields(after.filter(task => ids.has(task.id)))).toEqual(businessFields(old));
      expect(newTasks(after)).toEqual(expected);
      expect(newTasks(saved)).toEqual(expected);
      expect(businessFields(saved.filter(task => ids.has(task.id)))).toEqual(businessFields(JSON.parse(beforeBytes)));
      expect((await rpc('dex:ai-status')).hasKey).toBe(false);
      await test.info().attach(attachment, {
        contentType: 'application/json', body: JSON.stringify({ route:'keyless', providerConfigured:false, consentShown:true,
          tasksBeforeConsent:beforeConsent.length, taskCounts:[old.length, after.length], newModelRows:await replies.count() - count,
          exactlyTwoNewRows:true, taskStoreMatches:true, titles:[title,nextTitle], localTimes:['19:00','19:00'] }),
      });
    });

    // Privileged internal pages are not the top-level chat composer.
    await rpc('dex:new-tab','dexerion://settings',false);
    await expect.poll(()=>app.evaluate(({webContents})=>{
      const page=webContents.getAllWebContents().find(w=>w.getURL().startsWith('dexerion://settings'));
      return page?.executeJavaScript(`window.dexerion.invoke('dex:ai-native-action',{text:'Start a Pomodoro',preview:true}).then(()=>false,()=>true)`).catch(()=>false);
    })).toBe(true);
    expect((await rpc('dex:pomo-state')).phase).toBe('idle');
  } finally {
    try {await app.close();} finally {await fs.rm(profile,{recursive:true,force:true,maxRetries:5});}
  }
});

test('ordinary sidebar language uses the Tasks tool and needs no command retype',async()=>{
  const {startAiMock}=require('./ai-mock');
  // Consent/queue/list are independent of the runner's local day. Relative
  // dates and mismatched model dates are covered with fixed clocks separately.
  const due='2032-05-03';
  const prompt={
    first:`Help me make a new task called test high priority due ${due}`,
    second:`Please put a high priority reminder named decline-me on my task list for ${due}`,
    list:'Could you pull up my checklist?',
  };
  const titleOf=body=>body.messages?.findLast(m=>m.role==='user')?.content;
  const initial=body=>!body.messages?.some(m=>m.role==='tool');
  const planner={first:0,second:0,list:0}, call={first:false,second:false,list:false};
  let release, held=false, busyBefore=false, busyAfter=false, cleared=false, queueShown=false, firstAccepted=false, secondOffered=false;
  const gate=new Promise(resolve=>{release=resolve;});
  const mock=await startAiMock({
    beforeReply:body=>{
      if (!held && initial(body) && titleOf(body)===prompt.first) {
        held=true;
        return gate;
      }
    },
    replyFor:body=>{
      const output=body.messages?.findLast(m=>m.role==='tool');
      if (output) return String(output.content).includes('skill-denied') ? 'No task was changed.' : 'The requested task was added.';
      const turn=Object.keys(prompt).find(key=>prompt[key]===titleOf(body));
      if (!turn) return 'Unrecognized synthetic test turn.';
      planner[turn]++;
      if (!body.tools?.some(t=>t.function?.name==='manage_tasks')) return 'The built-in tool is missing.';
      const args=turn==='list'?{action:'list'}:{action:'add',title:turn==='first'?'test':'decline-me',date:due,priority:'high'};
      call[turn]=turn==='list'?args.action==='list':args.date===due && args.priority==='high';
      return {toolCalls:[{name:'manage_tasks',args}]};
    }
  });
  let fixture;
  try {
    fixture=await launchDexerion({aiBase:mock.url,chromiumSandbox:true,attempts:1});
    const {win}=fixture;
    const rpc=(name,...params)=>win.evaluate(([key,args])=>window.dexerion.invoke(key,...args),[name,params]);
    await rpc('dex:ai-key-set','nvapi-e2e-tasks-key');
    await rpc('dex:ai-open');
    const input=win.locator('#ai-input'), card=win.locator('#ai-ask'), thread=win.locator('#ai-messages');
    const button=win.locator('#ai-send');
    async function send(text) { await input.fill(text); await input.press('Enter'); }
    await expect(button).toHaveAttribute('aria-label','Send');
    await send(prompt.first);
    await expect.poll(()=>held).toBe(true);
    await expect(button).toHaveAttribute('aria-label','Stop');
    busyBefore=true;
    await send(prompt.second);
    await expect(input).toHaveValue('');
    cleared=true;
    await expect(button).toHaveAttribute('aria-label','Stop');
    busyAfter=true;
    queueShown=await win.locator('#ai-taskbar-status').textContent({timeout:750}).then(text=>/queued · 1/.test(text||''),()=>false);
    expect(mock.requests.filter(({body})=>titleOf(body)===prompt.second)).toHaveLength(0);
    await expect(thread.locator('.ai-message.user').filter({hasText:prompt.second})).toHaveCount(0);
    release();
    await expect(card).toBeVisible();
    await expect(card).toContainText('Add task: test?');
    await expect(card).toContainText('high priority');
    await expect(card).toContainText(due);
    await expect(win.locator('#ai-ask-always')).toBeHidden();
    expect(await rpc('dex:tasks-list')).toEqual([]);
    await win.click('#ai-ask-yes');
    await expect(thread).toContainText('Added test to your tasks');
    const reply = thread.locator('.ai-message.model').filter({ hasText: 'Added test to your tasks' });
    const avatar = reply.locator('.ai-message-avatar img');
    await expect(avatar).toHaveCSS('opacity', '1');
    expect(await avatar.evaluate(img => img.complete && img.naturalWidth > 0 && img.src.endsWith('/dexi-face.png'))).toBe(true);
    const completed = reply.locator('.ai-step.is-ok').filter({ hasText: 'Use Dexerion Tasks' });
    await expect(completed.locator('summary')).toHaveAccessibleName('Run Use Dexerion Tasks — Completed');
    await expect(completed.locator('.ai-step-mark')).toBeVisible();
    await expect(completed.locator('.ai-step-mark')).toHaveCSS('display', 'block');
    await expect(completed.locator('.ai-step-dot')).toHaveCSS('animation-name', 'none');
    firstAccepted=true;
    const created=await rpc('dex:tasks-list');
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({title:'test',priority:'high',done:false});
    const localDue=new Date(created[0].dueMs);
    expect([localDue.getFullYear(),localDue.getMonth()+1,localDue.getDate()]).toEqual([2032,5,3]);
    await expect(card).toBeVisible();
    await expect(card).toContainText('Add task: decline-me?');
    await expect(card).toContainText(due);
    secondOffered=true;
    await expect(thread.locator('.ai-message.user').filter({hasText:prompt.second})).toHaveCount(1);
    expect(planner.second).toBe(1);
    expect(await rpc('dex:tasks-list')).toEqual(created);
    await win.click('#ai-ask-no');
    await expect(thread).toContainText('No task was changed or shared.');
    await expect(card).toBeHidden();
    expect(await rpc('dex:tasks-list')).toEqual(created);
    // Ready-then-send control: explicit observed idle, no sleep or retry.
    await expect(button).toHaveAttribute('aria-label','Send');
    await send(prompt.list);
    await expect(card).toBeVisible();
    await expect(card).toContainText('Show your open tasks?');
    const listRequest=mock.requests.find(({body})=>titleOf(body)===prompt.list).body;
    expect(listRequest.messages[0].content).toContain('The built-in Tasks skill is manage_tasks');
    expect(listRequest.tools.map(tool=>tool.function.name)).toEqual(expect.arrayContaining(['manage_tasks','control_pomodoro','make_report','make_site']));
    await win.click('#ai-ask-yes');
    await expect(thread).toContainText('Your open tasks:');
    expect(planner).toEqual({first:1,second:1,list:1});
    expect(call).toEqual({first:true,second:true,list:true});
    expect(await rpc('dex:tasks-list')).toEqual(created);
  } catch(error) {
    const snapshot=fixture ? await fixture.win.evaluate(second=>{
      const text=document.getElementById('ai-messages')?.textContent||'';
      const ask=document.getElementById('ai-ask');
      return {
        secondInComposer:document.getElementById('ai-input')?.value===second,
        secondUserRows:[...document.querySelectorAll('#ai-messages .ai-message.user')].filter(row=>row.textContent.includes(second)).length,
        approvalVisible:!!ask?.getClientRects().length,
        dateMismatch:/couldn.t verify (?:the proposed date and time|the requested due date)/i.test(text),
        explicitlyDenied:/No task was changed or shared/i.test(text),
      };
    },prompt.second).catch(()=>null) : null;
    console.log('[dexi-tasks-fixture] '+JSON.stringify({held,busyBefore,busyAfter,cleared,queueShown,firstAccepted,secondOffered,planner,call,snapshot}));
    throw error;
  } finally {
    release();
    try { if(fixture) await fixture.app.close(); } finally {
      if(fixture) await fs.rm(fixture.profile,{recursive:true,force:true,maxRetries:5});
      await mock.close();
    }
  }
});

test('Dexi drains three queued messages in order without taking the overflow draft', async({},info)=>{
  const {startAiMock}=require('./ai-mock');
  const first='Tell me about a fictional tram';
  const queued=['Describe the fictional station','Describe the fictional timetable','Describe the fictional terminus'];
  const overflow='A fourth draft for the fictional depot';
  const edited=overflow+' with an edit';
  const continuationStart='Describe another fictional tram line';
  const localShortcut='Show my chat history';
  const continuationTail='Describe the next fictional platform';
  const known=[first,...queued,edited,continuationStart,continuationTail];
  const tail=body=>body.messages?.findLast(m=>m.role==='user')?.content;
  let releaseFirst, releaseDrain, releaseContinuation, heldFirst=false, heldDrain=false, heldContinuation=false;
  const firstGate=new Promise(resolve=>{releaseFirst=resolve;});
  const drainGate=new Promise(resolve=>{releaseDrain=resolve;});
  const continuationGate=new Promise(resolve=>{releaseContinuation=resolve;});
  const mock=await startAiMock({
    beforeReply:body=>{
      const last=tail(body);
      if (!heldFirst && last===first) { heldFirst=true; return firstGate; }
      if (!heldDrain && last===queued[0]) { heldDrain=true; return drainGate; }
      if (!heldContinuation && last===continuationStart) { heldContinuation=true; return continuationGate; }
    },
    replyFor:body=>'A synthetic reply '+(known.indexOf(tail(body))+1),
  });
  let fixture;
  try {
    fixture=await launchDexerion({aiBase:mock.url,chromiumSandbox:true,attempts:1});
    const {win}=fixture;
    const rpc=(name,...params)=>win.evaluate(([key,args])=>window.dexerion.invoke(key,...args),[name,params]);
    await rpc('dex:ai-key-set','nvapi-e2e-queue-key');
    await rpc('dex:ai-open');
    const input=win.locator('#ai-input'), button=win.locator('#ai-send'), status=win.locator('#ai-taskbar-status');
    const rows=win.locator('#ai-messages .ai-message.user .text');
    const requests=()=>mock.requests.map(({body})=>tail(body)).filter(text=>known.includes(text) || text===overflow || text===localShortcut);
    async function send(text) { await input.fill(text); await input.press('Enter'); }
    async function verifyStatus(count){
      await expect(status).toBeVisible();
      await expect(status).toHaveAttribute('role','status');
      await expect(status).toHaveAttribute('aria-live','polite');
      await expect(status).toContainText('queued · '+count);
      const aria=await status.ariaSnapshot();
      expect(aria).toMatch(/status/);
      expect(aria).toContain('queued · '+count);
      await expect(input).toBeFocused();
    }
    await send(first);
    await expect.poll(()=>heldFirst).toBe(true);
    await expect(button).toHaveAttribute('aria-label','Stop');
    for(const text of queued) await send(text);
    await verifyStatus(3);
    await send(overflow);
    await expect(win.locator('#ai-hint')).toContainText('The queue is full');
    await expect(input).toHaveValue(overflow);
    expect(requests()).toEqual([first]);
    await expect(rows).toHaveText([first]);
    await win.locator('#ai-composer-form').screenshot({path:info.outputPath('appearance-dexi-queue-full-draft.png')});

    releaseFirst();
    await expect.poll(()=>heldDrain).toBe(true);
    await verifyStatus(2);
    await expect(input).toHaveValue(overflow);
    expect(requests()).toEqual([first,queued[0]]);
    const attach=win.getByRole('button',{name:'Attach files',exact:true});
    await win.keyboard.press('Tab');
    await expect(attach).toBeFocused();
    await win.locator('#ai-composer-form').screenshot({path:info.outputPath('appearance-dexi-queue-attachment-focus-before.png')});
    releaseDrain();
    await expect(rows).toHaveText([first,...queued]);
    await expect(win.locator('#ai-messages .ai-message.model')).toHaveCount(4);
    await expect(win.locator('#ai-messages')).toContainText('A synthetic reply 4');
    await expect(button).toHaveAttribute('aria-label','Send');
    await expect(status).toBeHidden();
    await expect(status).not.toContainText('queued ·');
    await expect(attach).toBeFocused();
    await expect(input).toHaveValue(overflow);
    await win.locator('#ai-composer-form').screenshot({path:info.outputPath('appearance-dexi-queue-attachment-focus-after.png')});
    await win.keyboard.press('Shift+Tab');
    await expect(input).toBeFocused();
    await win.locator('#ai-composer-form').screenshot({path:info.outputPath('appearance-dexi-queue-idle-draft.png')});
    expect(requests()).toEqual([first,...queued]);

    await input.press('End');
    await input.pressSequentially(' with an edit');
    await expect(input).toHaveValue(edited);
    expect(requests()).toEqual([first,...queued]);
    await input.press('Enter');
    await expect(rows).toHaveText([first,...queued,edited]);
    await expect(win.locator('#ai-messages')).toContainText('A synthetic reply 5');
    expect(requests()).toEqual([first,...queued,edited]);
    await expect(button).toHaveAttribute('aria-label','Send');

    // A local panel action does not call the provider and must still release
    // the next ordinary turn from the same chat's queue.
    await send(continuationStart);
    await expect.poll(()=>heldContinuation).toBe(true);
    await send(localShortcut);
    await send(continuationTail);
    await verifyStatus(2);
    releaseContinuation();
    await expect(win.locator('#ai-chat-sheet')).toBeVisible();
    await expect(rows).toHaveText(known);
    await expect(win.locator('#ai-messages')).toContainText('A synthetic reply 7');
    await expect(button).toHaveAttribute('aria-label','Send');
    await expect(status).not.toContainText('queued ·');
    expect(requests()).toEqual(known);
  } finally {
    releaseFirst();
    releaseDrain();
    releaseContinuation();
    try { if(fixture) await fixture.app.close(); } finally {
      if(fixture) await fs.rm(fixture.profile,{recursive:true,force:true,maxRetries:5});
      await mock.close();
    }
  }
});

test('sidebar Pomodoro tool starts the requested work and break and applies native blocking', async()=>{
  const {startAiMock}=require('./ai-mock');
  const mock=await startAiMock({replyFor:body=>{
    const output=body.messages?.findLast(m=>m.role==='tool');
    if (output) return String(output.content).includes('skill-denied') ? 'Timer unchanged.' : 'Focus Timer request completed.';
    if (!body.tools?.some(t=>t.function?.name==='control_pomodoro')) return 'The timer tool is missing.';
    const text=String(body.messages?.findLast(m=>m.role==='user')?.content);
    const args=text.includes('focus for 20 minutes')?{action:'start',workMin:20}:
      text.includes('rain')?{action:'configure',sound:'rain',volume:25}:
      text.includes('unblock')?{action:'unblock',sites:'facebook.com'}:
      text.includes('block Facebook in my defaults')?{action:'block',sites:'facebook.com'}:
      text.includes('without changing anything')?{action:'status'}:
      text==='Hold my Focus Timer here for a moment.'?{action:'pause'}:
      text==='Keep my Focus Timer going from where we left it.'?{action:'resume'}:
      text==='Move on to the next phase of my Focus Timer.'?{action:'skip'}:
      text==='End this Focus Timer session and return it to the beginning.'?{action:'reset'}:
      {action:'start',workMin:40,breakMin:10,sites:'youtube.com,facebook.com'};
    return {toolCalls:[{name:'control_pomodoro',args}]};
  }});
  let fixture;
  try {
    fixture=await launchDexerion({aiBase:mock.url,chromiumSandbox:true,attempts:1});
    const {app,win}=fixture;
    const rpc=(name,...params)=>win.evaluate(([key,args])=>window.dexerion.invoke(key,...args),[name,params]);
    await rpc('dex:ai-key-set','nvapi-e2e-pomodoro-key');
    await rpc('dex:ai-open');
    const input=win.locator('#ai-input'), card=win.locator('#ai-ask'), thread=win.locator('#ai-messages');
    const before=await rpc('dex:pomo-state');
    async function send(text) {
      await input.fill(text);
      await expect(win.locator('#ai-send')).toHaveAttribute('aria-label','Send');
      await input.press('Enter');
      await expect(card).toBeVisible();
    }
    async function confirm(after) {
      await win.click('#ai-ask-yes');
      await expect.poll(async()=>after(await rpc('dex:pomo-state'))).toBe(true);
      await expect(win.locator('#ai-send')).toHaveAttribute('aria-label','Send');
    }
    await send('can you start a promodoro timer for 40 minutes work 10 minute break with youtube andfacebook blocked?');
    await expect(card).toContainText('40 min work, 10 min break');
    await expect(card).toContainText('youtube.com, facebook.com');
    await expect(card).toContainText('Saved defaults stay unchanged');
    expect(await rpc('dex:pomo-state')).toEqual(before);
    await confirm(s=>s.phase==='work' && s.running && s.workMin===40 && s.breakMin===10 &&
      s.blocklist.includes('youtube.com') && s.blocklist.includes('facebook.com') && s.remainMs>39*60000);
    await expect(thread).toContainText('The work phase is running');
    const blocked = await rpc('dex:new-tab','https://www.youtube.com/',false);
    expect(blocked).toBeTruthy();
    await expect.poll(()=>app.evaluate(({webContents})=>webContents.getAllWebContents().some(w=>w.getURL().startsWith('dexerion://blocked') && w.getURL().includes('youtube.com')))).toBe(true);
    const running=await rpc('dex:pomo-state');
    await send('Hold my Focus Timer here for a moment.');
    await expect(card).toContainText('Pause the Focus Timer?');
    await confirm(s=>s.phase==='work' && !s.running && s.endsAt===0 && s.blocking);
    const paused=await rpc('dex:pomo-state');
    expect(paused.remainMs).toBeGreaterThan(39*60000);
    expect(paused.remainMs).toBeLessThanOrEqual(running.remainMs);
    await send('Move on to the next phase of my Focus Timer.');
    await expect(card).toContainText('Skip a phase of the Focus Timer?');
    expect(await rpc('dex:pomo-state')).toEqual(paused);
    await win.click('#ai-ask-no');
    await expect(win.locator('#ai-send')).toHaveAttribute('aria-label','Send');
    expect(await rpc('dex:pomo-state')).toEqual(paused);
    await send('Keep my Focus Timer going from where we left it.');
    await expect(card).toContainText('Resume the Focus Timer?');
    await confirm(s=>s.phase==='work' && s.running && s.blocking && s.endsAt>0 &&
      s.remainMs>0 && s.remainMs<=paused.remainMs);
    await send('Move on to the next phase of my Focus Timer.');
    await expect(card).toContainText('Skip a phase of the Focus Timer?');
    await confirm(s=>s.phase==='break' && !s.running && s.remainMs===600000 && !s.blocking);
    await send('End this Focus Timer session and return it to the beginning.');
    await expect(card).toContainText('Reset the Focus Timer?');
    await confirm(s=>s.phase==='idle' && !s.running);
    expect(await rpc('dex:pomo-state')).toEqual(before);
    await send('Set the Focus Timer sound to rain at 25 percent');
    await expect(card).toContainText('Rain, volume 25%');
    await win.click('#ai-ask-no');
    await expect(thread).toContainText('Timer unchanged.');
    expect(await rpc('dex:pomo-state')).toEqual(before);
    await send('Set the Focus Timer sound to rain at 25 percent');
    await confirm(s=>s.sound==='rain' && s.volume===25);
    await send('Please block Facebook in my defaults for the Focus Timer');
    await confirm(s=>s.blocklist.includes('facebook.com'));
    await send('Please unblock Facebook in the Focus Timer');
    await confirm(s=>!s.blocklist.includes('facebook.com'));
    await send('Tell me the Focus Timer status without changing anything');
    await expect(card).toContainText('No timer data is sent');
    await win.click('#ai-ask-no');
    await expect(card).toBeHidden();
    // Seed a local-only fixture through the built-in timer, never the chat.
    const localDomain='focus-status-only-fixture.invalid';
    await rpc('dex:pomo-block-add',localDomain);
    const beforeStatus=await rpc('dex:pomo-state');
    expect(beforeStatus).toMatchObject({phase:'idle',running:false});
    expect(beforeStatus.blocklist).toContain(localDomain);
    await send('Tell me the Focus Timer status without changing anything');
    await expect(win.locator('#ai-ask-always')).toBeHidden();
    await expect(card).toContainText('No timer data is sent');
    await expect(thread).not.toContainText(localDomain);
    await confirm(s=>s.phase==='idle' && !s.running);
    await expect(thread).toContainText('Work-phase blocklist: '+localDomain);
    expect(await rpc('dex:pomo-state')).toEqual(beforeStatus);
    await send('I’d like to focus for 20 minutes');
    await expect(card).toContainText('20 min work');
    const startRequest=mock.requests.find(({body})=>body.messages?.at(-1)?.content==='I’d like to focus for 20 minutes').body;
    expect(startRequest.messages[0].content).toContain('built-in Pomodoro (Focus Timer) skill is control_pomodoro');
    expect(JSON.stringify(startRequest.messages)).not.toContain(localDomain);
    expect(startRequest.messages.some(row=>row.role==='tool')).toBe(false);
    expect(startRequest.tools.map(tool=>tool.function.name)).toEqual(expect.arrayContaining(['manage_tasks','control_pomodoro','make_report','make_site']));
    await confirm(s=>s.phase==='work' && s.running && s.workMin===20);
  } finally {
    try { if(fixture) await fixture.app.close(); } finally {
      if(fixture) await fs.rm(fixture.profile,{recursive:true,force:true,maxRetries:5});
      await mock.close();
    }
  }
});

test('sidebar Focus consent cannot reset or skip a replacement timer in another window', async()=>{
  const {startAiMock}=require('./ai-mock');
  const startText='I’d like to focus for 20 minutes';
  const resetText='End this Focus Timer session and return it to the beginning.';
  const skipText='Move on to the next phase of my Focus Timer.';
  const mock=await startAiMock({replyFor:body=>{
    const text=body.messages?.findLast(m=>m.role==='user')?.content;
    const args=text===startText?{action:'start',workMin:20}:
      text===resetText?{action:'reset'}:text===skipText?{action:'skip'}:null;
    if (!args || !body.tools?.some(t=>t.function?.name==='control_pomodoro')) return 'No timer tool was selected.';
    return {toolCalls:[{name:'control_pomodoro',args}]};
  }});
  let fixture;
  try {
    fixture=await launchDexerion({aiBase:mock.url,chromiumSandbox:true,attempts:1});
    const {app,win}=fixture;
    const rpc=(page,name,...params)=>page.evaluate(([key,args])=>window.dexerion.invoke(key,...args),[name,params]);
    await rpc(win,'dex:ai-key-set','nvapi-e2e-pomodoro-consent-key');
    const domain='focus-consent-fixture.invalid';
    // Seed disposable defaults, then use the ordinary shell controls to
    // replace the session. The AI-started work phase overrides workMin only.
    await rpc(win,'dex:pomo-configure',{workMin:26,breakMin:6,sound:'off',blocklist:[domain]});
    const saved=await rpc(win,'dex:pomo-state');
    const account=(await rpc(win,'dex:get-state')).account.id;
    const id=await rpc(win,'dex:new-window','about:blank');
    let peer;
    await expect.poll(async()=>{
      for (const page of app.windows()) {
        if (page===win || !page.url().includes('shell.html')) continue;
        const state=await rpc(page,'dex:get-state').catch(()=>null);
        if (state?.winId===id && state.active) { peer=page; return true; }
      }
      return false;
    }).toBe(true);
    expect((await rpc(peer,'dex:get-state')).account.id).toBe(account);
    await peer.evaluate(()=>{
      window.DexSidebarRailSettings.apply({railMode:'expanded'});
      window.DexSidebarToolSettings.apply({timer:'inline'});
    });

    await win.bringToFront();
    await rpc(win,'dex:ai-open');
    const input=win.locator('#ai-input'), card=win.locator('#ai-ask');
    const yes=win.locator('#ai-ask-yes'), send=win.locator('#ai-send'), thread=win.locator('#ai-messages');
    const stale=thread.getByText('The Focus Timer changed before approval. Nothing changed. Ask again to control the current timer.',{exact:true});
    let staleCount=0;
    async function ask(text,title) {
      await win.bringToFront();
      await expect(send).toHaveAttribute('aria-label','Send');
      await input.fill(text);
      await input.press('Enter');
      await expect(card).toBeVisible();
      await expect(card).toContainText(title);
      await expect(yes).toBeFocused();
    }
    async function confirmKeyboard() {
      await win.bringToFront();
      await yes.press('Enter');
      await expect(card).toBeHidden();
      await expect(send).toHaveAttribute('aria-label','Send');
    }
    const both=async expected=>{
      await expect.poll(async()=>{
        const matches=s=>Object.entries(expected).every(([key,value])=>
          Array.isArray(value)?JSON.stringify(s[key])===JSON.stringify(value):s[key]===value);
        return matches(await rpc(win,'dex:pomo-state')) && matches(await rpc(peer,'dex:pomo-state'));
      }).toBe(true);
    };
    const transport=peer.locator('#rt-toggle');
    async function peerReset() {
      await peer.bringToFront();
      // The inline panel deliberately hides when the shell loses focus.
      await peer.locator('#sidebar-tool-icons [data-tool-id="timer"]').press('Enter');
      await expect(peer.locator('#rail-timer')).toBeVisible();
      await peer.locator('#rt-reset').click();
      await expect(transport).toHaveAttribute('aria-label','Start focus timer');
    }
    const active={phase:'work',running:true,blocking:true,workMin:26,breakMin:6,sound:'off',blocklist:[domain]};
    await ask(startText,'Start the Focus Timer?');
    await confirmKeyboard();
    await both({...active,workMin:20});

    for (const [text,title] of [[resetText,'Reset the Focus Timer?'],[skipText,'Skip a phase of the Focus Timer?']]){
      await ask(text,title);
      const old=await rpc(win,'dex:pomo-state');
      await peerReset();
      await transport.click();
      await expect(transport).toHaveAttribute('aria-label','Pause focus timer');
      const replacement=await rpc(peer,'dex:pomo-state');
      expect(replacement.endsAt).toBeGreaterThan(old.endsAt);
      await both({...active,endsAt:replacement.endsAt});
      await expect(card).toBeVisible();
      await confirmKeyboard();
      await expect(stale).toHaveCount(++staleCount);
      await both({...active,endsAt:replacement.endsAt});
      await expect(thread).not.toContainText('The Focus Timer is idle.');
      await expect(thread).not.toContainText('The break phase is paused or queued');
    }

    // Fresh consent remains valid across an observed real tick; a duplicate
    // Skip would go back to Work, so both shells settling on Break is required.
    await ask(skipText,'Skip a phase of the Focus Timer?');
    const beforeTick=await rpc(win,'dex:pomo-state');
    await expect.poll(async()=>(await rpc(win,'dex:pomo-state')).remainMs).toBeLessThan(beforeTick.remainMs);
    await confirmKeyboard();
    await expect(thread).toContainText('The break phase is paused or queued');
    await both({...active,phase:'break',running:false,blocking:false,endsAt:0,remainMs:6*60000});
    await expect(stale).toHaveCount(2);
    // The sidebar can prewarm the local provider after opening. Exclude
    // only that exact empty-system, one-token, non-streaming setup request.
    const isSetupPing=({body})=>body.stream===false && body.max_tokens===1 &&
      body.temperature===0 && !Object.hasOwn(body,'tools') &&
      JSON.stringify(body.messages)===JSON.stringify([{role:'system',content:''},{role:'user',content:'hi'}]);
    const conversation=mock.requests.filter(request=>!isSetupPing(request));
    expect(conversation.map(({body})=>body.messages?.findLast(m=>m.role==='user')?.content))
      .toEqual([startText,resetText,skipText,skipText]);
    await peerReset();
    await both(saved);
  } finally {
    try { if(fixture) await fixture.app.close(); } finally {
      if(fixture) await fs.rm(fixture.profile,{recursive:true,force:true,maxRetries:5});
      await mock.close();
    }
  }
});

// Measure computed colours, not antialiased glyph pixels. Test both gradient
// endpoints behind the translucent card so the result isn't tied to its Y position.
async function approvalTextContrast(card, selectors) {
  return card.evaluate((el, selectors)=>{
    const panel=getComputedStyle(el.closest('#ai-sidebar'));
    const cx=document.createElement('canvas').getContext('2d',{willReadFrequently:true});
    const luminance=rgb=>rgb.slice(0,3).map(v=>v/255).reduce((sum,v,i)=>
      sum+[.2126,.7152,.0722][i]*(v<=.04045?v/12.92:((v+.055)/1.055)**2.4),0);
    const pixel=(layers)=>{
      cx.clearRect(0,0,1,1);
      for(const layer of layers) { cx.fillStyle=layer; cx.fillRect(0,0,1,1); }
      return [...cx.getImageData(0,0,1,1).data];
    };
    const surface=panel.getPropertyValue('--bg2').trim(), base=panel.getPropertyValue('--bg').trim();
    const gradient=[surface,'color-mix(in srgb,'+surface+' 94%,'+base+')'];
    const cardBg=getComputedStyle(el).backgroundColor;
    return Object.fromEntries(selectors.map(selector=>{
      const node=el.querySelector(selector);
      const css=getComputedStyle(node);
      const ratios=gradient.map(under=>{
        const layers=[under,cardBg,css.backgroundColor];
        const a=luminance(pixel(layers)), b=luminance(pixel([...layers,css.color]));
        return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
      });
      return [selector,Math.min(...ratios)];
    }));
  },selectors);
}

async function expectApprovalContrast(card, selectors) {
  await expect.poll(async()=>{
    const ratios=await approvalTextContrast(card,selectors);
    return Object.entries(ratios).filter(([,ratio])=>ratio<4.5);
  },{message:'Approval text should have at least 4.5:1 contrast'}).toEqual([]);
}

test('single Task approval identifies the repeated hour in light and dark at narrow width', async({},info)=>{
  const {startAiMock}=require('./ai-mock');
  const due='2027-04-04', time='02:30', firstEpoch=Date.parse('2027-04-03T15:30:00Z');
  const titleByTheme={light:'pack spare reeds',dark:'pack concert reeds'};
  const focusText='Tell me the Focus Timer status without changing anything';
  const textOf=title=>'Could you make me a task called '+title+' due '+due+' at 2:30am?';
  const mock=await startAiMock({replyFor:body=>{
    const text=body.messages?.findLast(m=>m.role==='user')?.content;
    if (text===focusText && body.tools?.some(t=>t.function?.name==='control_pomodoro'))
      return {toolCalls:[{name:'control_pomodoro',args:{action:'status'}}]};
    const title=Object.values(titleByTheme).find(t=>text===textOf(t));
    if (!title || !body.tools?.some(t=>t.function?.name==='manage_tasks')) return 'No Tasks function selected.';
    return {toolCalls:[{name:'manage_tasks',args:{action:'add',title,date:due,time}}]};
  }});
  let fixture;
  try {
    fixture=await launchDexerion({aiBase:mock.url,chromiumSandbox:true,attempts:1,env:{TZ:'Australia/Sydney'}});
    const {app,win}=fixture;
    expect(await app.evaluate(()=>new Date('2027-04-03T15:30:00Z').getTimezoneOffset())).toBe(-660);
    const rpc=(name,...params)=>win.evaluate(([key,args])=>window.dexerion.invoke(key,...args),[name,params]);
    await rpc('dex:ai-key-set','nvapi-e2e-task-fold-key');
    await rpc('dex:ai-ui-set',{width:320});
    await rpc('dex:ai-open');
    const input=win.locator('#ai-input'), card=win.locator('#ai-ask');
    const yes=win.locator('#ai-ask-yes'), no=win.locator('#ai-ask-no'), thread=win.locator('#ai-messages');
    await expect.poll(()=>win.locator('#ai-sidebar').evaluate(p=>Math.round(p.getBoundingClientRect().width))).toBe(320);
    for (const [theme,title] of Object.entries(titleByTheme)) {
      await rpc('dex:settings-save',{theme});
      await expect(win.locator(':root')).toHaveAttribute('data-theme',theme);
      await expect(win.locator('#ai-send')).toHaveAttribute('aria-label','Send');
      await input.fill(textOf(title));
      await input.press('Enter');
      await expect(card).toBeVisible();
      await expect(card).toContainText('Add task: '+title+'?');
      const detail=card.locator('#ai-ask-desc');
      await expect(detail).toContainText('first occurrence of 02:30 (UTC+11:00)');
      await expect(card).toHaveAccessibleDescription(/first occurrence of 02:30 \(UTC\+11:00\)/);
      await expect(card.locator('#ai-ask-text')).toBeHidden();
      await expect(card.getByRole('textbox')).toHaveCount(0);
      await expect.poll(()=>detail.evaluate(p=>p.clientWidth>0&&p.scrollWidth<=p.clientWidth)).toBe(true);
      await expect(yes).toBeFocused();
      await expect(win.locator('#ai-ask-always')).toBeHidden();
      expect(await rpc('dex:tasks-list')).toEqual([]);
      await expectApprovalContrast(card,['.ai-ask-head','.ai-ask-what','.ai-ask-why','.ai-ask-desc','#ai-ask-no','#ai-ask-yes']);
      for (const id of ['#ai-ask-no','#ai-ask-yes']) {
        const button=card.locator(id);
        await button.hover();
        await button.evaluate(el=>Promise.all(el.getAnimations().map(animation=>animation.finished.catch(()=>{}))));
        await expectApprovalContrast(card,[id]);
      }
      await card.locator('.ai-ask-head').hover();
      await yes.press('Shift+Tab');
      await expect(no).toBeFocused();
      await expect(no).toHaveCSS('outline-style','solid');
      await no.press('Tab');
      await expect(yes).toBeFocused();
      await expect(yes).toHaveCSS('outline-style','solid');
      await card.screenshot({path:info.outputPath('appearance-task-fold-'+theme+'.png'),animations:'disabled'});
      if (theme==='light') {
        await yes.press('Shift+Tab');
        await expect(no).toBeFocused();
        await no.press('Shift+Tab');
        await expect(card.locator('#ai-ask-text')).not.toBeFocused();
        await no.focus();
        await no.press('Enter');
        await expect(thread).toContainText('No task was changed or shared.');
        expect(await rpc('dex:tasks-list')).toEqual([]);
      } else {
        await win.emulateMedia({forcedColors:'active'});
        try {
          await expect(yes).toBeFocused();
          await expect(yes).toHaveCSS('border-top-style','solid');
          await expect(yes).toHaveCSS('outline-style','solid');
          const readPalette=()=>yes.evaluate(el=>{
            const css=getComputedStyle(el);
            return {
              atMs:Math.round(performance.now()),
              active:matchMedia('(forced-colors: active)').matches,
              ink:css.color, fill:css.backgroundColor, border:css.borderTopColor,
              borderWidth:Number.parseFloat(css.borderTopWidth),
              outline:css.outlineColor, outlineWidth:Number.parseFloat(css.outlineWidth),
              scale:devicePixelRatio,
              transition:css.transitionDuration,
            };
          });
          const first=await readPalette();
          let last=first;
          try {
            await expect.poll(async()=>{
              last=await readPalette();
              return {
                active:last.active,
                textVisible:last.ink!==last.fill,
                borderUsesInk:last.border===last.ink,
                borderVisible:last.border!==last.fill && Math.round(last.borderWidth*last.scale)>=1,
                focusVisible:last.outline!==last.fill && Math.round(last.outlineWidth*last.scale)>=2,
                immediatePalette:last.transition==='0s',
              };
            },{message:'System palette and keyboard focus on forced-colors approval'})
              .toEqual({active:true,textVisible:true,borderUsesInk:true,borderVisible:true,
                focusVisible:true,immediatePalette:true});
          } finally {
            await info.attach('approval-forced-colors-palette',{body:JSON.stringify({first,last}),contentType:'application/json'});
            await card.screenshot({path:info.outputPath('appearance-task-fold-forced.png'),animations:'disabled'});
          }
        } finally {
          await win.emulateMedia({forcedColors:null});
        }
        await yes.press('Enter');
        await expect(thread).toContainText('2027-04-04 at 02:30, first occurrence (UTC+11:00)');
        const saved=await rpc('dex:tasks-list');
        expect(saved).toHaveLength(1);
        expect(saved[0]).toMatchObject({title,dueMs:firstEpoch,hasTime:true});
      }
      await expect(card).toBeHidden();
    }
    const tasks=await rpc('dex:tasks-list'), timer=await rpc('dex:pomo-state');
    await expect(win.locator('#ai-send')).toHaveAttribute('aria-label','Send');
    await input.fill(focusText);
    await input.press('Enter');
    await expect(card).toBeVisible();
    await expect(card).toHaveAccessibleDescription(/No timer data is sent/);
    await expect(card).not.toHaveAccessibleDescription(/02:30|UTC\+11:00|reeds/);
    await expect(card.locator('#ai-ask-text')).toBeHidden();
    await expect(yes).toBeFocused();
    await yes.press('Shift+Tab');
    await expect(no).toBeFocused();
    await no.press('Enter');
    await expect(card).toBeHidden();
    expect(await rpc('dex:pomo-state')).toEqual(timer);
    expect(await rpc('dex:tasks-list')).toEqual(tasks);
    const conversation=mock.requests.filter(({body})=>[...Object.values(titleByTheme).map(textOf),focusText]
      .includes(body.messages?.findLast(m=>m.role==='user')?.content));
    expect(conversation).toHaveLength(3);
    expect(conversation.every(({body})=>!body.messages.some(m=>m.role==='tool'||String(m.content).includes('first occurrence')))).toBe(true);
  } finally {
    try { if(fixture) await fixture.app.close(); } finally {
      if(fixture) await fs.rm(fixture.profile,{recursive:true,force:true,maxRetries:5});
      await mock.close();
    }
  }
});
