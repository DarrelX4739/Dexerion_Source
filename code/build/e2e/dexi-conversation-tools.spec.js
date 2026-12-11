'use strict';
const {test,expect}=require('@playwright/test');
const fs=require('node:fs/promises');
const path=require('node:path');
const {launchDexerion}=require('./app');
const {startAiMock}=require('./ai-mock');
const {sidebarSettings}=require('./sidebar-settings');
const {PRE_NOTIFY_MS}=require('../../code/src/main/tasks');

function expectSameTasksApartFromReminderDelivery(before,after) {
  expect(after).toHaveLength(before.length);
  const observedAt=Date.now();
  for (let i=0;i<before.length;i++) {
    // An already-due fixture can receive a reminder while chat is in flight.
    // All task fields stay exact except monotonic delivery flags.
    const {remindedDue:dueBefore,remindedPre:preBefore,...oldTask}=before[i];
    const {remindedDue:dueAfter,remindedPre:preAfter,...newTask}=after[i];
    expect(newTask).toEqual(oldTask);
    for (const [was,is,earliest] of [
      [dueBefore,dueAfter,oldTask.dueMs],
      [preBefore,preAfter,oldTask.dueMs-PRE_NOTIFY_MS],
    ]) {
      expect(typeof was).toBe('boolean');
      expect(typeof is).toBe('boolean');
      if (was) expect(is).toBe(true);
      if (!was && is) {
        expect(oldTask.done).toBe(false);
        expect(earliest).toBeLessThanOrEqual(observedAt);
      }
    }
  }
}

test('Dexi chooses native tools during a normal chat and clarifies a relative task time',async()=>{
  const date=new Date();
  const today=[date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
  const pacificTasks = [['Pacific', 'pacific'], ['PT', 'pt'], ['in Seattle (WA)', 'seattle-wa'], ['(Seattle, U.S.)', 'seattle-us'],
    ['P.T.', 'dotted-pt'], ['PT (Seattle)', 'pt-with-place'], ['Pacific (Seattle, WA)', 'pacific-with-place'],
    ['PT / Seattle','pt-slash-place']]
    .map(([qualifier, key]) => ({ qualifier, key,
      request: 'Add a task due 2032-05-03 at 09:30 ' + qualifier + ' called Review handoff and add another task called Send notes due 2032-05-04 at 19:00' }));
  const secondDeadline = ' and add another task called Send notes due 2032-05-04 at 19:00';
  const pumpTitle = 'called “Inspect the pump”';
  const pumpDeadline = 'Add a task due 2032-05-03 at 09:30 ';
  const conditionalTasks = [
    ...[['only when','only-when'],['provided','provided']].map(([qualifier,key])=>({qualifier,key,request:
      pumpDeadline+'local time '+pumpTitle+' '+qualifier+' the pump is shut down'+secondDeadline})),
    {qualifier:'semicolon before provided',key:'semicolon-provided',request:
      pumpDeadline+'local time '+pumpTitle+'; provided the supervisor approves'+secondDeadline},
    {qualifier:'provided between clock and title',key:'clock-provided',request:
      pumpDeadline+'provided the supervisor approves '+pumpTitle+secondDeadline},
  ];
  const literalTitles = ['Check if the pump is off', 'Never leave the gate open'];
  const messages={
    incident:'make me a task due at 12 30 pm today call it attend music info session at e39',
    complete:'I finished attend music info session at e39; check that one off.',
    reopen:'Put attend music info session at e39 back on my open list.',
    conversion:'How many kilometres would five miles be?',
    calculator:'What’s 18 percent of 240?',
    note:'Please jot down bring the reeds',
    readNote:'What did I jot down?',
    stopwatch:'Time how long I take',
    pauseStopwatch:'Hold the stopwatch where it is for now.',
    resumeStopwatch:'Keep counting from where the stopwatch left off.',
    resetStopwatch:'Can you put the stopwatch back to zero?',
    initial:'create  a new task scheduled 30 minute before 630 called get ready to go high priority',
    follow:'Today, PM.', focus:'Could I get a 40 minute focus session with a ten minute break? Keep me off YouTube and Isntagram while I work, and play Drizzlo.',
    explicitFocus:'Start a 40-minute Focus Timer work session with a 10-minute break. Block YouTube and Facebook during focus.',
    futureFocus:'Start a 20-minute Focus Timer tomorrow at 7 am.',
    zoneTasks:'Put pack reeds on my list due 2032-06-10 at 09:00Z; also check bus schedule due 2032-06-10 at noon.',
    cityTasks:'Review checklist due on 2032-06-10 at 7 pm Toronto time; Pack notebook due on 2032-06-10 at 8 pm.',
    cityTasksAfterDay:'Review checklist due at 7 pm on 2032-06-10 in Toronto time; Pack notebook due on 2032-06-10 at 8 pm.',
    seattleTasks:'Add a task due 2032-05-03 at 09:30 in Seattle called Review handoff and add another task called Send notes due 2032-05-04 at 19:00',
    seattleParentheses:'Add a task due 2032-05-03 at 09:30 (Seattle) called Review handoff and add another task called Send notes due 2032-05-04 at 19:00',
    seattleTerminal:'Add a task called Review handoff due 2032-05-03 at 09:30 in seattle',
    seattleNamedLocal:'Add a task called Review handoff due 2032-05-03 at 09:30 local time in Seattle',
    seattleCityState:'Add a task called Review handoff due 2032-05-03 at 09:30 (Seattle, WA)',
    literalBatch:'Add a task due 2032-05-03 at 19:00 local time called “' + literalTitles[0] +
      '” and add another task called “' + literalTitles[1] + '” due 2032-05-04 at 19:00',

    list:'What is still on my plate?', history:'I want my entire browsing history wiped.',
    theme:'The browser is too bright. Could we use dark mode?', library:'Where did the things I grabbed from the web go?',
    explicitBookmarks:'Open the Bookmarks Library in this browser.',
    bookmarksProse:'Show me the Bookmarks Library in Dexerion.',
    next:'Thanks, what can you help with now?',
  };
  const mock=await startAiMock({replyFor(body){
    const input=body.messages?.findLast(x=>x.role==='user')?.content || '';
    if (input===messages.bookmarksProse) return 'I did not open a page.';
    if (input===messages.zoneTasks) return body.tools?.some(t=>t.function?.name==='manage_tasks')
      ? {toolCalls:[
        {name:'manage_tasks',args:{action:'add',title:'pack reeds',date:'2032-06-10'}},
        {name:'manage_tasks',args:{action:'add',title:'check bus schedule',date:'2032-06-10',time:'12:00'}},
      ]} : 'Tool schema absent';

    if (input===messages.cityTasks || input===messages.cityTasksAfterDay) return body.tools?.some(t=>t.function?.name==='manage_tasks')
      ? {toolCalls:[
        {name:'manage_tasks',args:{action:'add',title:'Review checklist',date:'2032-06-10',time:'19:00'}},
        {name:'manage_tasks',args:{action:'add',title:'Pack notebook',date:'2032-06-10',time:'20:00'}},
      ]} : 'Tool schema absent';

    const conditional = conditionalTasks.some(row=>row.request===input);
    if (input===messages.seattleTasks || input===messages.seattleParentheses || pacificTasks.some(row=>row.request===input) || conditional)
      return body.tools?.some(t=>t.function?.name==='manage_tasks')
      ? {toolCalls:[
        {name:'manage_tasks',args:{action:'add',title:conditional?'Inspect the pump':'Review handoff',date:'2032-05-03',time:'09:30'}},
        {name:'manage_tasks',args:{action:'add',title:'Send notes',date:'2032-05-04',time:'19:00'}},
      ]} : 'Tool schema absent';

    if (input===messages.literalBatch) return body.tools?.some(t=>t.function?.name==='manage_tasks')
      ? {toolCalls:[
        {name:'manage_tasks',args:{action:'add',title:literalTitles[1],date:'2032-05-04',time:'19:00'}},
        {name:'manage_tasks',args:{action:'add',title:literalTitles[0],date:'2032-05-03',time:'19:00'}},
      ]} : 'Tool schema absent';

    const calls={
      [messages.seattleTerminal]:['manage_tasks',{action:'add',title:'Review handoff',date:'2032-05-03',time:'09:30'}],
      [messages.seattleNamedLocal]:['manage_tasks',{action:'add',title:'Review handoff',date:'2032-05-03',time:'09:30'}],
      [messages.seattleCityState]:['manage_tasks',{action:'add',title:'Review handoff',date:'2032-05-03',time:'09:30'}],
      [messages.incident]:['manage_tasks',{action:'add',title:'attend music info session at e39'}],
      [messages.complete]:['manage_tasks',{action:'complete',title:'attend music info session at e39'}],
      [messages.reopen]:['manage_tasks',{action:'reopen',title:'attend music info session at e39'}],
      [messages.conversion]:['sidebar_utility',{action:'convert',measurement:'Length',a:5,from:'mi',to:'km'}],
      [messages.calculator]:['sidebar_utility',{action:'calculate',a:18,b:240,operator:'percent_of'}],
      [messages.note]:['manage_quick_notes',{action:'append',text:'bring the reeds'}],
      [messages.readNote]:['manage_quick_notes',{action:'read'}],
      [messages.stopwatch]:['control_stopwatch',{action:'start'}],
      [messages.pauseStopwatch]:['control_stopwatch',{action:'pause'}],
      [messages.resumeStopwatch]:['control_stopwatch',{action:'start'}],
      [messages.resetStopwatch]:['control_stopwatch',{action:'reset'}],
      [messages.initial]:['manage_tasks',{action:'add',title:'get ready to go',priority:'high'}],
      [messages.follow]:['manage_tasks',{action:'add',title:'get ready to go',priority:'high',date:today,time:'18:00'}],
      [messages.focus]:['control_pomodoro',{action:'start',workMin:40,breakMin:10,sound:'drizzlo',sites:'youtube.com,instagram.com'}],
      [messages.futureFocus]:['control_pomodoro',{action:'start',workMin:20,startTiming:'now'}],

      [messages.explicitFocus]:['control_pomodoro',{action:'start',phase:'break',workMin:10,breakMin:40,sites:'youtube.com,reddit.com'}],
      [messages.list]:['manage_tasks',{action:'list'}],
      [messages.history]:['manage_browsing_history',{action:'clear_all'}],
      [messages.theme]:['manage_browser_settings',{action:'set_theme',theme:'dark'}],
      [messages.library]:['open_browser_library',{section:'downloads'}],
      [messages.explicitBookmarks]:['manage_bookmarks',{action:'show_library'}],
    };
    const row=calls[input];
    if (!row) return 'I can help in Dexerion.';
    return body.tools?.some(t=>t.function?.name===row[0]) ? {toolCalls:[{name:row[0],args:row[1]}]} : 'Tool schema absent';
  }});
  let fixture;
  try {
    fixture=await launchDexerion({aiBase:mock.url,chromiumSandbox:true});
    const {win}=fixture;
    const rpc=(name,...args)=>win.evaluate(([key,values])=>window.dexerion.invoke(key,...values),[name,args]);
    const settings=sidebarSettings(fixture);
    await settings.open();
    await settings.set('Sidebar mode','compact');
    await settings.set('Stopwatch placement','popup');
    await settings.close();
    await rpc('dex:ai-key-set','nvapi-e2e-conversation-tools');
    await rpc('dex:tasks-add',{title:'private-list-only-fixture',date:today,priority:'low'});
    await rpc('dex:ai-open');
    const input=win.locator('#ai-input'), thread=win.locator('#ai-messages'), card=win.locator('#ai-ask'), send=win.locator('#ai-send');
    async function say(message) {
      // The composer does not assign its dynamic label until
      // the first edit; the enabled button is the real readiness contract.
      await expect(input).toBeVisible();
      await input.fill(message);
      await expect(send).toHaveAttribute('aria-label','Send');
      await input.press('Enter');
    }
    async function allow(text) {
      await expect(card).toBeVisible();
      await expect(card).toContainText(text);
      await expect(win.locator('#ai-ask-always')).toBeHidden();
      await win.click('#ai-ask-yes');
    }
    await say(messages.initial);
    await expect(thread).toContainText('Which day should it be due, and is the time AM or PM?');
    await expect(card).toBeHidden();
    expect((await rpc('dex:tasks-list')).map(x=>x.title)).toEqual(['private-list-only-fixture']);
    await say(messages.follow);
    await expect(card).toContainText('18:00, high priority');
    await allow('Add task: get ready to go?');
    await expect(thread).toContainText('Added get ready to go to your tasks');
    const added=(await rpc('dex:tasks-list')).find(x=>x.title==='get ready to go');
    expect(added.priority).toBe('high');
    expect(new Date(added.dueMs).getHours()).toBe(18);
    expect(new Date(added.dueMs).getMinutes()).toBe(0);
    await say(messages.incident);
    await expect(card).toContainText('12:30');
    await allow('Add task: attend music info session at e39?');
    await expect(thread).toContainText('Added attend music info session at e39 to your tasks');
    const incident=(await rpc('dex:tasks-list')).find(x=>x.title==='attend music info session at e39');
    expect(new Date(incident.dueMs).getHours()).toBe(12);
    expect(new Date(incident.dueMs).getMinutes()).toBe(30);

    const task=async id=>(await rpc('dex:tasks-list')).find(t=>t.id===id);
    const originalTask={id:incident.id,title:incident.title,dueMs:incident.dueMs,priority:incident.priority,done:false};
    const unrelated=await task(added.id);
    await say(messages.complete);
    await expect(card).toContainText('Complete task: '+incident.title+'?');
    expect(await task(incident.id)).toMatchObject(originalTask);
    await win.click('#ai-ask-no');
    await expect(thread).toContainText('No task was changed or shared.');
    await expect(send).toHaveAttribute('aria-label','Send');
    expect(await task(incident.id)).toMatchObject(originalTask);
    await say(messages.complete);
    await allow('Complete task: '+incident.title+'?');
    await expect(thread).toContainText('Completed '+incident.title+'.');
    expect(await task(incident.id)).toMatchObject({...originalTask,done:true});
    await say(messages.reopen);
    await expect(card).toContainText('Reopen task: '+incident.title+'?');
    expect(await task(incident.id)).toMatchObject({...originalTask,done:true});
    await allow('Reopen task: '+incident.title+'?');
    await expect(thread).toContainText('Reopened '+incident.title+'.');
    expect(await task(incident.id)).toMatchObject(originalTask);
    expectSameTasksApartFromReminderDelivery([unrelated],[await task(unrelated.id)]);

    const notes=path.join(fixture.profile,'Accounts','default','quick-notes.json');
    const originalNote='private migrated scratchpad';
    expect(await rpc('dex:quick-notes','import',originalNote)).toBe(true);
    const originalBytes=await fs.readFile(notes,'utf8');
    await say(messages.note);
    await expect(card).toContainText('Add to Quick notes?');
    expect(await fs.readFile(notes,'utf8')).toBe(originalBytes);
    await win.click('#ai-ask-no');
    await expect(thread).toContainText('No browser action was taken.');
    await expect(send).toHaveAttribute('aria-label','Send');
    expect(await fs.readFile(notes,'utf8')).toBe(originalBytes);
    expect(await rpc('dex:quick-notes','read')).toBe(originalNote);
    await say(messages.note);
    await allow('Add to Quick notes?');
    await expect(thread).toContainText('Added to Quick notes.');
    expect(await rpc('dex:quick-notes','read')).toBe(originalNote+'\nbring the reeds');
    expect(JSON.parse(await fs.readFile(notes,'utf8')).text).toBe(originalNote+'\nbring the reeds');
    await say(messages.readNote);
    await allow('Read Quick notes?');
    await expect(thread).toContainText('private migrated scratchpad');
    await say(messages.calculator);
    await expect(thread).toContainText('Calculator: 43.2');
    await expect(card).toBeHidden();
    await say(messages.conversion);
    await expect(thread).toContainText('8.04672 km');
    const watch=()=>rpc('dex:sidebar-stopwatch','status');
    const focusBefore=await rpc('dex:pomo-state');
    const formatElapsed=ms=>{
      const secs=Math.floor(ms/1000);
      return [Math.floor(secs/3600),Math.floor(secs/60)%60,secs%60].map(n=>String(n).padStart(2,'0')).join(':');
    };
    async function checkWidget(paused){
      const panel=win.getByRole('dialog',{name:'Stopwatch',exact:true});
      await win.getByRole('button',{name:'Open Stopwatch',exact:true}).click();
      await expect(panel).toBeVisible();
      await expect(panel.getByRole('button',{name:'Start',exact:true})).toBeVisible();
      await expect(panel.getByLabel('Elapsed time')).toHaveText(formatElapsed(paused.elapsed));
      await panel.getByRole('button',{name:'Close sidebar tool'}).click();
      await expect(panel).toBeHidden();
    }
    await say(messages.stopwatch);
    await allow('Start the stopwatch?');
    await expect.poll(async()=>{const row=await watch();return row.running && row.elapsed>=1000;}).toBe(true);
    await say(messages.pauseStopwatch);
    await allow('Pause the stopwatch?');
    await expect.poll(async()=>(await watch()).running).toBe(false);
    const firstPause=await watch();
    expect(firstPause.elapsed).toBeGreaterThanOrEqual(1000);
    await checkWidget(firstPause);
    expect(await watch()).toEqual(firstPause);
    await say(messages.resumeStopwatch);
    await allow('Start the stopwatch?');
    await expect.poll(async()=>{const row=await watch();return row.running && row.elapsed>firstPause.elapsed;}).toBe(true);
    await say(messages.pauseStopwatch);
    await allow('Pause the stopwatch?');
    await expect.poll(async()=>(await watch()).running).toBe(false);
    const secondPause=await watch();
    expect(secondPause.elapsed).toBeGreaterThan(firstPause.elapsed);
    await say(messages.resetStopwatch);
    await expect(card).toContainText('Reset the stopwatch?');
    expect(await watch()).toEqual(secondPause);
    await win.click('#ai-ask-no');
    await expect(send).toHaveAttribute('aria-label','Send');
    expect(await watch()).toEqual(secondPause);
    await checkWidget(secondPause);
    await say(messages.resetStopwatch);
    await allow('Reset the stopwatch?');
    await expect.poll(watch).toEqual({running:false,elapsed:0});
    await expect(send).toHaveAttribute('aria-label','Send');
    await checkWidget(await watch());
    expect(await rpc('dex:pomo-state')).toEqual(focusBefore);
    await test.step('Reject a model-selected immediate start for a requested future timer', async()=>{
      const replies=thread.locator('.ai-message.model');
      const previous=await replies.count();
      await say(messages.futureFocus);
      await expect(replies).toHaveCount(previous+1);
      await expect(replies.last()).toContainText('schedule the Focus Timer to start later');
      await expect(replies.last()).toContainText('No timer was started.');
      await expect(send).toHaveAttribute('aria-label','Send');
      await expect(card).toBeHidden();
      expect(await rpc('dex:pomo-state')).toEqual(focusBefore);
      expect(mock.requests.filter(({body})=>body.messages?.at(-1)?.content===messages.futureFocus)).toHaveLength(1);
    });
    await test.step('Reject a connected task batch that would silently drop the typed time zone', async()=>{
      const before=await rpc('dex:tasks-list');
      const replies=thread.locator('.ai-message.model');
      const previous=await replies.count();
      await say(messages.zoneTasks);
      await expect(replies).toHaveCount(previous+1);
      await expect(replies.last()).toContainText('Nothing was added.');
      await expect(replies.last()).toContainText('Please restate the due date and time in local time.');
      await expect(send).toHaveAttribute('aria-label','Send');
      await expect(card).toBeHidden();
      expectSameTasksApartFromReminderDelivery(before,await rpc('dex:tasks-list'));
      expect(mock.requests.filter(({body})=>body.messages?.at(-1)?.content===messages.zoneTasks)).toHaveLength(1);
    });
    for (const [stepName,request] of [
      ['Reject a connected task batch that would silently drop its named city time zone',messages.cityTasks],
      ['Reject a connected task batch that would silently drop its named city time zone after the deadline day',messages.cityTasksAfterDay],
    ]) {
      await test.step(stepName, async()=>{
        const before=await rpc('dex:tasks-list');
        const replies=thread.locator('.ai-message.model');
        const previous=await replies.count();
        await say(request);
        await expect(replies).toHaveCount(previous+1);
        await expect(replies.last()).toContainText('Nothing was added.');
        await expect(replies.last()).toContainText('Please restate the due date and time in local time.');
        await expect(send).toHaveAttribute('aria-label','Send');
        await expect(card).toBeHidden();
        expectSameTasksApartFromReminderDelivery(before,await rpc('dex:tasks-list'));
        expect(mock.requests.filter(({body})=>body.messages?.at(-1)?.content===request)).toHaveLength(1);
      });
    }
    for (const [stepName, attachment, request, expected = 'Please restate the due date and time in local time. Nothing was added.'] of [
      ['Reject a connected task batch that treats an explicit Seattle clock as device-local time', 'dexi-seattle-connected-task-refusal', messages.seattleTasks],
      ['Reject a parenthesized Seattle deadline after scripted Tasks selection', 'dexi-seattle-connected-parentheses-refusal', messages.seattleParentheses],
      ['Reject lowercase terminal in seattle after a scripted single Tasks selection', 'dexi-seattle-connected-terminal-refusal', messages.seattleTerminal],
      ['Reject local time explicitly qualified as Seattle after scripted Tasks selection', 'dexi-seattle-connected-named-local-refusal', messages.seattleNamedLocal],
      ['Reject a parenthesized Seattle city and state after scripted Tasks selection', 'dexi-seattle-connected-city-state-refusal', messages.seattleCityState],
      ...pacificTasks.map(({ qualifier, key, request }) => ['Ask for device-local wording after scripted Tasks selection: ' + qualifier,
        'dexi-pacific-connected-' + key + '-refusal', request]),
      ...conditionalTasks.map(({qualifier,key,request})=>['Reject a model-selected batch with a genuine condition: '+qualifier,
        'dexi-conditional-connected-'+key+'-refusal',request,'Nothing changed.']),
    ]) await test.step(stepName, async () => {
      const before = await rpc('dex:tasks-list');
      const taskFile = path.join(fixture.profile, 'Accounts', 'default', 'tasks.json');
      const storedBefore = JSON.parse(await fs.readFile(taskFile, 'utf8'));
      const replies = thread.locator('.ai-message.model'), count = await replies.count();
      await expect(card).toBeHidden();
      const consent = await card.evaluateHandle(box => {
          if (!box.hidden) throw new Error('Expected a hidden Tasks approval card before the owned turn');
          let shown = false;
          const observe = records => { shown ||= !box.hidden || records.some(record => record.oldValue === null); };
          const observer = new MutationObserver(observe);
          observer.observe(box, { attributes: true, attributeFilter: ['hidden'], attributeOldValue: true });
          return { seen() { observe(observer.takeRecords()); return shown; }, stop: () => observer.disconnect() };
        });
      try {
        await say(request);
        await expect(replies).toHaveCount(count + 1);
        await expect(replies.last()).toContainText(expected);
        await expect(send).toHaveAttribute('aria-label','Send');
        await expect(card).toBeHidden();
        const after = await rpc('dex:tasks-list');
        const requests = mock.requests.filter(({body}) => body.messages?.at(-1)?.content === request);
        const consentShown = await consent.evaluate(probe => probe.seen());
        expect(consentShown).toBe(false);
        expectSameTasksApartFromReminderDelivery(before, after);
        expectSameTasksApartFromReminderDelivery(storedBefore, JSON.parse(await fs.readFile(taskFile, 'utf8')));
        expect(requests).toHaveLength(1);
        expect(requests[0].body.tools.some(tool => tool.function?.name === 'manage_tasks')).toBe(true);
        await test.info().attach(attachment, {
          contentType: 'application/json', body: JSON.stringify({ route: 'connected-tool-selection', providerRequests: requests.length,
            newModelRows: await replies.count() - count, consentShown, taskCounts: [before.length, after.length],
            savedTaskMutations: 0, allowedIndependentChanges: 'only timing-eligible monotonic reminder flags' }),
        });
      } finally {
        try { await consent.evaluate(probe => probe.stop()); }
        finally { await consent.dispose(); }
      }
    });
    await test.step('Literal quoted if and never titles are data after scripted Tasks selection', async () => {
      const replies = thread.locator('.ai-message.model'), count = await replies.count();
      const before = await rpc('dex:tasks-list'), ids = new Set(before.map(task => task.id));
      const taskFile = path.join(fixture.profile, 'Accounts', 'default', 'tasks.json');
      const storedBefore = JSON.parse(await fs.readFile(taskFile,'utf8'));
      const expected = literalTitles.map((title,i) => ({title,dueMs:new Date(2032,4,3+i,19).getTime(),hasTime:true,done:false}));
      const snapshotNew = rows => rows.filter(task => !ids.has(task.id))
        .map(({title,dueMs,hasTime,done}) => ({title,dueMs,hasTime,done})).sort((a,b) => a.dueMs-b.dueMs);
      const offer = async () => {
        await expect(card).toBeHidden();
        await say(messages.literalBatch);
        await expect(card).toBeVisible();
        await expect(card).toContainText('Add these 2 tasks?');
        await expect(card).toContainText(literalTitles[0] + ' · 2032-05-03 at 19:00');
        await expect(card).toContainText(literalTitles[1] + ' · 2032-05-04 at 19:00');
        expectSameTasksApartFromReminderDelivery(before, await rpc('dex:tasks-list'));
        expectSameTasksApartFromReminderDelivery(storedBefore, JSON.parse(await fs.readFile(taskFile,'utf8')));
      };
      await offer();
      await win.locator('#ai-ask-no').click();
      await expect(replies).toHaveCount(count + 1);
      await expect(replies.last()).toContainText('No tasks were added.');
      await expect(send).toHaveAttribute('aria-label','Send');
      expectSameTasksApartFromReminderDelivery(before, await rpc('dex:tasks-list'));
      expectSameTasksApartFromReminderDelivery(storedBefore, JSON.parse(await fs.readFile(taskFile,'utf8')));
      await offer();
      await allow('Add these 2 tasks?');
      await expect(replies).toHaveCount(count + 2);
      await expect(replies.last()).toContainText('Added 2 tasks to Dexerion');
      await expect(card).toBeHidden();
      await expect(send).toHaveAttribute('aria-label','Send');
      const after = await rpc('dex:tasks-list'), saved = JSON.parse(await fs.readFile(taskFile,'utf8'));
      expectSameTasksApartFromReminderDelivery(before, after.filter(task => ids.has(task.id)));
      expectSameTasksApartFromReminderDelivery(storedBefore, saved.filter(task => ids.has(task.id)));
      expect(snapshotNew(after)).toEqual(expected);
      expect(snapshotNew(saved)).toEqual(expected);
      const requests = mock.requests.filter(({body}) => body.messages?.at(-1)?.content === messages.literalBatch);
      expect(requests).toHaveLength(2);
      expect(requests.every(({body}) => body.tools.some(tool => tool.function?.name === 'manage_tasks'))).toBe(true);
      await test.info().attach('dexi-literal-if-never-connected-batch', {contentType:'application/json',
        body:JSON.stringify({route:'connected-tool-selection', providerRequests:requests.length, reversedProviderOrder:true,
          writtenBeforeConsent:0, writtenOnDecline:0, writtenOnConsent:2, taskStoreMatches:true,
          titles:literalTitles, localTimes:['19:00','19:00']})});
    });
    await say(messages.focus);
    await expect(card).toContainText('40 min work, 10 min break, Drizzlo');
    await expect(card).toContainText('youtube.com, instagram.com');
    await allow('Start the Focus Timer?');
    await expect(thread).toContainText('The work phase is running');
    expect(await rpc('dex:pomo-state')).toMatchObject({phase:'work',running:true,workMin:40,breakMin:10,sound:'drizzlo'});
    expect((await rpc('dex:pomo-state')).blocklist).toEqual(expect.arrayContaining(['youtube.com','instagram.com']));
    await rpc('dex:pomo-reset');
    await say(messages.explicitFocus);
    await expect(card).toContainText('Start work: 40 min work, 10 min break');
    await expect(card).toContainText('youtube.com, facebook.com');
    await expect(card).not.toContainText('reddit.com');
    await allow('Start the Focus Timer?');
    await expect.poll(()=>rpc('dex:pomo-state')).toMatchObject({phase:'work',running:true,workMin:40,breakMin:10,
      blocklist:expect.arrayContaining(['youtube.com','facebook.com'])});
    const selectedRequests=prompt=>mock.requests.filter(({body})=>body.messages?.at(-1)?.content===prompt);
    expect(selectedRequests(messages.explicitFocus)).toHaveLength(1);
    expect(selectedRequests(messages.explicitFocus)[0].body.tools.map(t=>t.function.name)).toEqual(
      expect.arrayContaining(['control_pomodoro','manage_bookmarks','make_report','make_site']));
    const tabsBefore=(await rpc('dex:get-state')).tabs.length;
    await say(messages.bookmarksProse);
    await expect(thread).toContainText('I did not open a page.');
    await expect(card).toBeHidden();
    expect((await rpc('dex:get-state')).tabs).toHaveLength(tabsBefore);
    expect(selectedRequests(messages.bookmarksProse)).toHaveLength(1);
    await say(messages.explicitBookmarks);
    await expect(card).toContainText(/Bookmarks library/i);
    expect(selectedRequests(messages.explicitBookmarks)).toHaveLength(1);
    await win.locator('#ai-ask-no').click();
    await expect(card).toBeHidden();
    expect((await rpc('dex:get-state')).tabs).toHaveLength(tabsBefore);
    await say(messages.history);
    await expect(card).toContainText('Clear all browsing history?');
    await win.click('#ai-ask-no');
    await expect(thread).toContainText('No browser action was taken.');
    await say(messages.theme);
    await allow('Switch the browser to dark mode?');
    await expect(thread).toContainText(/already in dark mode|Switched all Dexerion windows to dark mode/);
    await say(messages.list);
    await allow('Show your open tasks?');
    await expect(thread).toContainText('private-list-only-fixture');
    await say(messages.next);
    await expect(thread).toContainText('I can help in Dexerion.');
    await say(messages.library);
    await allow('Open Downloads?');
    await expect(thread).toContainText('Opened Downloads in Dexerion.');
    const ordinary=mock.requests.filter(({body})=>body.tools?.some(x=>x.function?.name==='manage_tasks'));
    expect(ordinary.length).toBeGreaterThanOrEqual(7);
    expect(ordinary[0].body.messages[0].content).toContain('Current date: '+today);
    expect(ordinary[0].body.messages[0].content).toMatch(/Current local time: \d{2}:\d{2}/);
    for (const {body} of ordinary) {
      expect(body.tools.some(x=>x.function?.name==='make_report')).toBe(true);
      expect(body.tools.some(x=>x.function?.name==='make_site')).toBe(true);
      expect(JSON.stringify(body.messages)).not.toContain('private-list-only-fixture');
      expect(JSON.stringify(body.messages)).not.toContain('private migrated scratchpad');
      for(const id of ['sidebar_utility','manage_quick_notes','control_stopwatch','manage_now_playing'])
        expect(body.tools.some(x=>x.function?.name===id)).toBe(true);
      expect(body.messages.some(x=>x.role==='tool')).toBe(false);
    }
  } finally {
    try {if(fixture) await fixture.app.close();}
    finally {
      if(fixture) await fs.rm(fixture.profile,{recursive:true,force:true,maxRetries:5});
      await mock.close();
    }
  }
});

test('Dexi accepts a repeated compact PM clock and offers a model-inferred time through normal chat',async()=>{
  const title='check the blue demo folder';
  const question='help me set a task called '+title+' make it due at 1115 today';
  const inferredTitle='wind down for bed';
  const inferredRequest='Add a task called '+inferredTitle+' due at 1115';
  const reportedRequest='make me a task called test due today at 230pm';
  let taskDate;
  const mock=await startAiMock({replyFor(body){
    const names=body.tools?.map(t=>t.function?.name) ?? [];
    if (!['manage_tasks','make_report','make_site'].every(n=>names.includes(n))) return 'Tool schema absent';
    const input=body.messages?.findLast(m=>m.role==='user')?.content;
    if(input==='tick it off') {
      const schema=body.tools.find(t=>t.function?.name==='manage_tasks')?.function.parameters;
      if(!schema?.properties?.target?.enum?.includes('last_added') ||
          !body.messages.some(m=>m.role==='system' && /previous task was already added/.test(m.content))) return 'No verified task reference.';
      return {toolCalls:[{name:'manage_tasks',args:{action:'complete',target:'last_added'}}]};
    }
    if(input===reportedRequest) return {toolCalls:[{name:'manage_tasks',args:{action:'add',title:'test'}}]};
    if(input==='hi') return 'Hi! How can I help?';
    if(input==='turn it off') return 'What would you like me to turn off?';
    if(input===question){
      taskDate=/Current date: (\d{4}-\d{2}-\d{2})/.exec(body.messages[0]?.content)?.[1];
      return {toolCalls:[{name:'manage_tasks',args:{action:'add',title}}]};
    }
    if(input==='1115 PM' && body.messages.some(m=>m.role==='user' && m.content===question))
      return {toolCalls:[{name:'manage_tasks',args:{action:'add',title,time:'23:15'}}]};
    if(input===inferredRequest){
      const schema=body.tools.find(t=>t.function?.name==='manage_tasks')?.function?.parameters;
      if(!schema?.properties?.inferredMeridiem?.enum?.includes('pm')) return 'Inference schema absent.';
      return {toolCalls:[{name:'manage_tasks',args:{action:'add',title:inferredTitle,time:'23:15',inferredMeridiem:'pm'}}]};
    }
    if(input==='Tomorrow' && body.messages.some(m=>m.role==='user' && m.content===inferredRequest))
      return {toolCalls:[{name:'manage_tasks',args:{action:'add',title:inferredTitle,time:'23:15',inferredMeridiem:'pm'}}]};
    return 'No native action selected.';
  }});
  let fx;
  try {
    fx=await launchDexerion({aiBase:mock.url,chromiumSandbox:true});
    const win=fx.win,rpc=(key,...a)=>win.evaluate(([k,args])=>window.dexerion.invoke(k,...args),[key,a]);
    await rpc('dex:ai-key-set','nvapi-e2e-compact-clock');
    await rpc('dex:ai-open');
    const input=win.locator('#ai-input'),thread=win.locator('#ai-messages'),card=win.locator('#ai-ask');
    async function say(text){
      await expect(input).toBeVisible();
      await input.fill(text);
      await expect(win.locator('#ai-send')).toHaveAttribute('aria-label','Send');
      await input.press('Enter');
    }
    const matching=async()=>(await rpc('dex:tasks-list')).filter(t=>t.title===title);
    await say(question);
    await expect(thread).toContainText('Include AM or PM');
    await expect(card).toBeHidden();
    expect(await matching()).toHaveLength(0);
    await say('1115 PM');
    expect(taskDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await expect(card).toContainText('Due '+taskDate+' at 23:15');
    expect(await matching()).toHaveLength(0);
    await win.click('#ai-ask-yes');
    await expect(thread).toContainText('Added '+title+' to your tasks');
    const rows=await matching();
    expect(rows).toHaveLength(1);
    const due=await win.evaluate(ms=>{
      const d=new Date(ms);
      return [[d.getFullYear(),d.getMonth()+1,d.getDate()].map((n,i)=>String(n).padStart(i?2:4,'0')).join('-'),
        d.getHours(),d.getMinutes()];
    },rows[0].dueMs);
    expect(due).toEqual([taskDate,23,15]);
    const requestCount=mock.requests.length;
    await thread.getByRole('button',{name:'Retry',exact:true}).click();
    await expect(win.locator('#ai-hint')).toContainText('Local browser actions are not retried');
    await expect(thread).toContainText('Added '+title+' to your tasks');
    expect(mock.requests).toHaveLength(requestCount);
    expect((await matching()).map(row=>row.id)).toEqual(rows.map(row=>row.id));

    await say(inferredRequest);
    await expect(thread).toContainText('What day should this task be due?');
    await expect(card).toBeHidden();
    await say('Tomorrow');
    await expect(card).toContainText('Assuming PM from the context');
    await expect(card).toContainText('23:15');
    expect((await rpc('dex:tasks-list')).filter(t=>t.title===inferredTitle)).toHaveLength(0);
    await win.click('#ai-ask-no');
    await expect(thread).toContainText('No task was changed or shared.');
    expect((await rpc('dex:tasks-list')).filter(t=>t.title===inferredTitle)).toHaveLength(0);

    await say(reportedRequest);
    await expect(card).toContainText('14:30');
    await win.click('#ai-ask-yes');
    await expect(thread).toContainText('Added test to your tasks');
    const requestsBeforeComplete=mock.requests.length;
    await say('tick it off');
    await expect(card).toContainText('Complete task: test?');
    await win.click('#ai-ask-yes');
    await expect(thread).toContainText('Completed test.');
    expect(mock.requests).toHaveLength(requestsBeforeComplete+1);
    expect((await rpc('dex:tasks-list')).filter(t=>t.title==='test').map(t=>t.done)).toEqual([true]);
    await say('turn it off');
    await expect(thread).toContainText('What would you like me to turn off?');
    await say('hi');
    await expect(thread).toContainText('Hi! How can I help?');
    await expect(card).toBeHidden();
  } finally {
    try { if(fx) await fx.app.close(); }
    finally {
      if(fx) await fs.rm(fx.profile,{recursive:true,force:true,maxRetries:5});
      await mock.close();
    }
  }
});

test('two task function calls from normal chat are shown together and saved once in the native Tasks list',async()=>{
  const typed='There are two things for my list: polish the trumpet tomorrow at 7pm high priority; also check the bus timetable today at noon low priority.';
  const day=add=>{const d=new Date();d.setDate(d.getDate()+add);return [d.getFullYear(),d.getMonth()+1,d.getDate()].map((x,i)=>String(x).padStart(i?2:4,'0')).join('-');};
  const calls=[{name:'manage_tasks',args:{action:'add',title:'polish the trumpet',date:day(1),time:'19:00',priority:'high'}},
    {name:'manage_tasks',args:{action:'add',title:'check the bus timetable',date:day(0),time:'12:00',priority:'low'}}];
  const paraphrase='Tomorrow the trumpet reeds need restocking. Put that on my list?';
  const draft='I might need to pack the oboe case tomorrow; also refill the water bottle today.';
  const approval='Yep, let’s go ahead with those.';
  const draftCalls=[
    {name:'manage_tasks',args:{action:'add',title:'pack the oboe case',date:day(1),usePreviousDraft:true}},
    {name:'manage_tasks',args:{action:'add',title:'refill the water bottle',date:day(0),usePreviousDraft:true}},
  ];
  const mock=await startAiMock({replyFor(body){
    const tail=body.messages?.findLast(m=>m.role==='user')?.content;
    if(!body.tools?.some(t=>t.function.name==='manage_tasks')) return 'Tasks missing.';
    if(tail===typed) return {toolCalls:calls};
    if(tail===paraphrase) return {toolCalls:[{name:'manage_tasks',args:{action:'add',title:'Restock trumpet reeds'}}]};
    if(tail===approval && body.messages.some(m=>m.role==='user' && m.content===draft)) return {toolCalls:draftCalls};
    return tail===draft?'Those are two possible tasks.':'No tasks requested.';
  }});
  let fx;
  try {
    fx=await launchDexerion({aiBase:mock.url,chromiumSandbox:true});
    const win=fx.win,rpc=(key,...args)=>win.evaluate(([k,a])=>window.dexerion.invoke(k,...a),[key,args]);
    await rpc('dex:ai-key-set','nvapi-e2e-conversation-tools');await rpc('dex:ai-open');
    const card=win.locator('#ai-ask'),input=win.locator('#ai-input'),send=win.locator('#ai-send');
    async function ask(){await input.fill(typed);await expect(send).toHaveAttribute('aria-label','Send');await input.press('Enter');await expect(card).toContainText('Add these 2 tasks?');}
    await ask();await expect(card).toContainText('19:00');await expect(card).toContainText('12:00');
    expect(await rpc('dex:tasks-list')).toHaveLength(0);
    await win.click('#ai-ask-no');await expect(win.locator('#ai-messages')).toContainText('No tasks were added.');
    await ask();await win.click('#ai-ask-yes');
    await expect(win.locator('#ai-messages')).toContainText('Added 2 tasks to Dexerion');
    const saved=await rpc('dex:tasks-list');
    expect(saved.map(x=>[x.title,new Date(x.dueMs).getHours(),x.priority])).toEqual([
      ['check the bus timetable',12,'low'],['polish the trumpet',19,'high']]);
    expect(mock.requests.filter(r=>r.body.messages?.findLast(m=>m.role==='user')?.content===typed)).toHaveLength(2);
    const thread=win.locator('#ai-messages');
    async function say(text){await input.fill(text);await expect(send).toHaveAttribute('aria-label','Send');await input.press('Enter');}
    await say(paraphrase);
    await expect(card).toBeVisible();
    await expect(card).toContainText('Add task: Restock trumpet reeds?');
    await win.click('#ai-ask-yes');
    await expect(thread).toContainText('Added Restock trumpet reeds');
    await say(draft);
    await expect(thread).toContainText('Those are two possible tasks.');
    expect(await rpc('dex:tasks-list')).toHaveLength(3);
    await expect(card).toBeHidden();
    await say(approval);
    await expect(card).toBeVisible();
    await expect(card).toContainText('pack the oboe case');
    await expect(card).toContainText('refill the water bottle');
    await win.click('#ai-ask-yes');
    await expect.poll(async()=> (await rpc('dex:tasks-list')).map(t=>t.title)).toEqual(
      expect.arrayContaining(['pack the oboe case','refill the water bottle','Restock trumpet reeds']));
    const schema=mock.requests.find(r=>r.body.messages?.findLast(m=>m.role==='user')?.content===approval)
      .body.tools.find(t=>t.function.name==='manage_tasks').function.parameters.properties;
    expect(schema.usePreviousDraft.type).toBe('boolean');
  } finally {
    try {if(fx) await fx.app.close();} finally {
      if(fx) await fs.rm(fx.profile,{recursive:true,force:true,maxRetries:5});
      await mock.close();
    }
  }
});
