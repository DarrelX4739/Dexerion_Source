'use strict';

// A real Electron sidebar against the local provider mock. Distinguish the
// streaming chat tool path from the legacy non-streaming command classifier.
const fs = require('node:fs/promises');
const { test, expect } = require('@playwright/test');
const { startAiMock } = require('./ai-mock');
const { launchDexerion } = require('./app');

const ADD = 'Could you pencil in alpha inbox review for tomorrow at 7 am, high priority?';
const DENY = 'Could you pencil in alpha declined item for tomorrow, high priority?';
const LIST_TASKS = 'What is still on my to-do list?';
const COMPLETE_TASK = 'Mark alpha inbox review as done, please.';
const REOPEN_TASK = 'Put alpha inbox review back on my list.';
const TIMER = 'Could you give me 40 minutes of concentrated work and a 10-minute breather, with YouTube and Facebook blocked?';
const AUDIO = 'Set the Focus Timer sound to rain at 25 percent.';
const TIMER_CONTROLS = [
  ['Hold the countdown for a minute.', 'pause'],
  ['How much time is left in focus?', 'status'],
  ['Unpause that countdown now.', 'resume'],
  ['Move straight to my break.', 'skip'],
  ['Clear the current work and break session.', 'reset'],
  ['Add news.example to my saved distraction list.', 'block'],
  ['Remove news.example from my saved distraction list.', 'unblock'],
];
const REPORT = 'Please write a report about the alpha release checklist.';
const REPORT_TITLE = 'Alpha release checklist';
const HISTORY = 'Could you find the alpha-audit page I visited earlier?';
const OPEN_SETTINGS = 'Could you bring up the browser preferences?';
const CHECK_THEME = 'Is Dexerion using a light or dark appearance right now?';
const APPEARANCE = 'Could you give Dexerion a light appearance?';
const STOPWATCH_PAUSE = 'Pause the stopwatch timer in this window.';
const STOPWATCH_RESUME = 'Keep timing with the stopwatch from where I left off.';
const APPEND_QUICK_NOTE = 'Could you add “Pick up batteries” to my Quick Notes?';
const READ_QUICK_NOTE = 'What is saved in my Quick Notes scratchpad?';

function tomorrow() {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')].join('-');
}

function textContent(message) {
  if (typeof message?.content === 'string') return message.content;
  return Array.isArray(message?.content)
    ? message.content.filter(part => part.type === 'text').map(part => part.text).join('\n')
    : '';
}

function currentUserText(body) {
  return textContent(body.messages?.findLast(message => message.role === 'user'));
}

function toolReply(name, args) {
  return { toolCalls: [{ name, args }] };
}

async function withSidebar(replyFor, exercise) {
  const mock = await startAiMock({ replyFor });
  let fixture;
  try {
    fixture = await launchDexerion({ aiBase: mock.url, chromiumSandbox: true, attempts: 1,
      args: process.env.DEX_E2E_HEADLESS === '1'
        ? ['--headless', '--disable-gpu', ...(process.platform === 'linux' ? ['--ozone-platform=headless'] : [])]
        : [] });
    const { win } = fixture;
    const rpc = (channel, ...args) =>
      win.evaluate(([name, params]) => window.dexerion.invoke(name, ...params), [channel, args]);
    await rpc('dex:ai-key-set', 'nvapi-e2e-browser-tools-key');
    expect((await rpc('dex:ai-status')).hasKey).toBe(true);
    await rpc('dex:ai-open');
    await expect(win.locator('#ai-sidebar')).toBeVisible();
    const input = win.locator('#ai-input');
    const card = win.locator('#ai-ask');
    const thread = win.locator('#ai-messages');
    const idle = () => expect(win.locator('#ai-send')).toHaveAttribute('aria-label', 'Send');
    const send = async (phrase) => {
      await idle();
      await input.fill(phrase);
      await input.press('Enter');
    };
    const wire = (phrase) => {
      const request = mock.requests.find(({ body }) => body.stream && currentUserText(body).includes(phrase));
      expect(request, 'request was sent through the streaming provider chat path').toBeTruthy();
      return request.body;
    };
    const offer = async (phrase, expectedName) => {
      await send(phrase);
      await expect(card).toBeVisible({ timeout: 30000 });
      const names = wire(phrase).tools?.map(tool => tool.function?.name);
      expect(names).toEqual(expect.arrayContaining([expectedName, 'make_report']));
      await expect(win.locator('#ai-ask-always')).toBeHidden();
    };
    await exercise({ ...fixture, mock, rpc, send, wire, offer, idle, card, thread });
  } finally {
    try {
      if (fixture) await fixture.app.close();
    } finally {
      if (fixture) await fs.rm(fixture.profile, { recursive: true, force: true, maxRetries: 5 });
      await mock.close();
    }
  }
}

test('sidebar chat proposes native task changes through a streaming model tool', async () => {
  const due = tomorrow();
  await withSidebar(body => {
    const latest = currentUserText(body);
    if (latest.includes(ADD)) return toolReply('manage_tasks', { action: 'add', title: 'alpha inbox review', date: due, time: '07:00', priority: 'high' });
    if (latest.includes(DENY)) return toolReply('manage_tasks', { action: 'add', title: 'alpha declined item', date: due, priority: 'high' });
    if (latest.includes(LIST_TASKS)) return toolReply('manage_tasks', { action: 'list' });
    if (latest.includes(COMPLETE_TASK)) return toolReply('manage_tasks', { action: 'complete', title: 'alpha inbox review' });
    if (latest.includes(REOPEN_TASK)) return toolReply('manage_tasks', { action: 'reopen', title: 'alpha inbox review' });
    return 'Standing by.';
  }, async ({ win, rpc, offer, idle, card, thread, mock }) => {
    expect(await rpc('dex:tasks-list')).toEqual([]);
    await offer(ADD, 'manage_tasks');
    await expect(card).toContainText('alpha inbox review');
    await expect(card).toContainText(due);
    await expect(card).toContainText('07:00');
    await expect(card).toContainText(/high priority/i);
    expect(await rpc('dex:tasks-list')).toEqual([]);
    await win.click('#ai-ask-yes');
    await idle();
    await expect(thread).toContainText(/added.*alpha inbox review/i);
    const saved = await rpc('dex:tasks-list');
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ title: 'alpha inbox review', priority: 'high', hasTime: true, done: false });
    expect(new Date(saved[0].dueMs).getHours()).toBe(7);
    expect(new Date(saved[0].dueMs).getMinutes()).toBe(0);

    await offer(DENY, 'manage_tasks');
    await expect(card).toContainText('alpha declined item');
    await win.click('#ai-ask-no');
    await idle();
    expect(await rpc('dex:tasks-list')).toEqual(saved);

    for (const [phrase, receipt, done] of [
      [LIST_TASKS, /Your open tasks:.*alpha inbox review/s, false],
      [COMPLETE_TASK, /Completed alpha inbox review/i, true],
      [REOPEN_TASK, /Reopened alpha inbox review/i, false],
    ]) {
      await offer(phrase, 'manage_tasks');
      await expect(card).toContainText(/only tasks in this account/i);
      await win.click('#ai-ask-yes');
      await idle();
      await expect(thread).toContainText(receipt);
      const rows = await rpc('dex:tasks-list');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id: saved[0].id, title: saved[0].title, dueMs: saved[0].dueMs, priority: saved[0].priority, done,
      });
    }
    expect(JSON.stringify(mock.requests)).not.toContain('Your open tasks:');
  });
});

test('sidebar chat uses the native focus clock, blocking, and audio controls', async () => {
  await withSidebar(body => {
    const latest = currentUserText(body);
    if (latest.includes(TIMER)) return toolReply('control_pomodoro', { action: 'start', phase: 'work', workMin: 40, breakMin: 10, sites: 'youtube.com,facebook.com' });
    if (latest.includes(AUDIO)) return toolReply('control_pomodoro', { action: 'configure', sound: 'rain', volume: 25 });
    const control = TIMER_CONTROLS.find(([phrase]) => latest.includes(phrase));
    if (control) return toolReply('control_pomodoro', {
      action: control[1], ...(['block', 'unblock'].includes(control[1]) ? { sites: 'news.example' } : {}),
    });
    return 'Standing by.';
  }, async ({ win, rpc, offer, idle, card, thread }) => {
    const before = await rpc('dex:pomo-state');
    await offer(TIMER, 'control_pomodoro');
    await expect(card).toContainText(/40 min work, 10 min break/i);
    await expect(card).toContainText('youtube.com');
    await expect(card).toContainText('facebook.com');
    expect(await rpc('dex:pomo-state')).toEqual(before);
    await win.click('#ai-ask-yes');
    await idle();
    await expect(thread).toContainText(/work phase is running/i);
    const started = await rpc('dex:pomo-state');
    expect(started).toMatchObject({ phase: 'work', running: true, workMin: 40, breakMin: 10, blocking: true });
    expect(started.blocklist).toEqual(expect.arrayContaining(['youtube.com', 'facebook.com']));
    const remaining = started.remainMs;
    expect(remaining).toBeGreaterThan(39 * 60000);
    await expect.poll(async () => (await rpc('dex:pomo-state')).remainMs, { timeout: 6000 }).toBeLessThan(remaining);
    const act = async (i) => {
      await offer(TIMER_CONTROLS[i][0], 'control_pomodoro');
      await win.click('#ai-ask-yes');
      await idle();
      return rpc('dex:pomo-state');
    };
    const paused = await act(0);
    expect(paused).toMatchObject({ phase: 'work', running: false });
    expect(await act(1)).toEqual(paused);
    await expect(thread).toContainText(/work phase is paused.*Work-phase blocklist:.*youtube\.com/s);
    expect(await act(2)).toMatchObject({ phase: 'work', running: true });
    expect(await act(3)).toMatchObject({ phase: 'break', running: false, remainMs: 600000, blocking: false });
    expect(await act(4)).toEqual(before);
    expect((await act(5)).blocklist).toContain('news.example');
    expect(await act(6)).toEqual(before);

    await offer(AUDIO, 'control_pomodoro');
    await expect(card).toContainText(/rain, volume 25%/i);
    await win.click('#ai-ask-no');
    await idle();
    expect(await rpc('dex:pomo-state')).toEqual(before);
    await offer(AUDIO, 'control_pomodoro');
    await win.click('#ai-ask-yes');
    await idle();
    expect(await rpc('dex:pomo-state')).toMatchObject({ sound: 'rain', volume: 25, phase: 'idle' });
  });
});

test('Dexi recovers a missed Tasks or Timer proposal without reporting invented success', async () => {
  const task = 'Could you make a new task called order my keyboard, high priority, due tomorrow at 7 am?';
  const timer = 'Could you start the Focus Timer with 40 minutes of work and a 10-minute break?';
  await withSidebar(body => {
    const latest = currentUserText(body);
    if (body.stream && (latest.includes(task) || latest.includes(timer))) return 'I already took care of it.';
    if (latest === task) return toolReply('manage_tasks', { action:'add', title:'order my keyboard', date:tomorrow(), time:'07:00', priority:'high' });
    if (latest === timer) return toolReply('control_pomodoro', { action:'start', phase:'work', workMin:40, breakMin:10 });
    return 'Standing by.';
  }, async ({ win, rpc, offer, idle, card, thread, mock }) => {
    await offer(task, 'manage_tasks');
    await expect(card).toContainText('order my keyboard');
    await expect(thread).not.toContainText('I already took care of it.');
    expect(await rpc('dex:tasks-list')).toEqual([]);
    await win.click('#ai-ask-yes');
    await idle();
    const [created] = await rpc('dex:tasks-list');
    expect(created).toMatchObject({ title:'order my keyboard', priority:'high', hasTime:true });
    expect(new Date(created.dueMs).getHours()).toBe(7);

    await offer(timer, 'control_pomodoro');
    await expect(card).toContainText('40 min work, 10 min break');
    await expect(thread).not.toContainText('I already took care of it.');
    expect((await rpc('dex:pomo-state')).phase).toBe('idle');
    await win.click('#ai-ask-yes');
    await idle();
    expect(await rpc('dex:pomo-state')).toMatchObject({ phase:'work', running:true, workMin:40, breakMin:10 });
    const onlyDirect = mock.requests.filter(({ body }) => !body.stream && [task,timer].includes(currentUserText(body)));
    expect(onlyDirect).toHaveLength(2);
    expect(onlyDirect.map(({body}) => body.messages.filter(m => m.role === 'user').map(textContent))).toEqual([[task],[timer]]);
    await expect(thread).not.toContainText('I already took care of it.');
  });
});

test('ordinary sidebar chat calls the real Calculator and Unit converter', async () => {
  const requests = [
    { question: 'What do 12.5 packs at 8 dollars each cost?', tool: 'use_browser_calculator',
      args: { operation: 'multiply', left: 12.5, right: 8 }, detail: '12.5 × 8', receipt: '12.5 × 8 = 100' },
    { question: 'The recipe says 72 Fahrenheit; what is that in Celsius?', tool: 'convert_browser_units',
      args: { kind: 'Temperature', amount: 72, from: '°F', to: '°C' }, detail: '72 °F to °C', receipt: '72 °F = 22.2222222222 °C' },
  ];
  await withSidebar(body => {
    const request = requests.find(item => currentUserText(body).includes(item.question));
    return request ? toolReply(request.tool, request.args) : 'Standing by.';
  }, async ({ win, offer, idle, card, thread, mock }) => {
    for (const { question, tool, detail, receipt } of requests) {
      await offer(question, tool);
      await expect(card).toContainText(detail);
      await expect(thread).not.toContainText(receipt);
      await win.click('#ai-ask-yes');
      await idle();
      await expect(thread).toContainText(receipt);
    }
    expect(JSON.stringify(mock.requests)).not.toContain('22.2222222222');
  });
});

test('ordinary sidebar chat checks the local World clock and allows cancel', async () => {
  const question = 'What time is it right now in Sydney?';
  const receipt = /Sydney:.*[0-9]+:[0-9]{2}/;
  await withSidebar(body => currentUserText(body).includes(question)
    ? toolReply('read_world_clock', { zone: 'Australia/Sydney' }) : 'Standing by.',
  async ({ win, offer, idle, card, thread, mock }) => {
    await offer(question, 'read_world_clock');
    await expect(card).toContainText('using this device’s clock');
    await win.click('#ai-ask-no');
    await idle();
    await expect(thread).not.toContainText(receipt);
    await offer(question, 'read_world_clock');
    await win.click('#ai-ask-yes');
    await idle();
    await expect(thread).toContainText(receipt);
    expect(mock.requests.filter(({ body }) => body.stream)).toHaveLength(2);
    expect(JSON.stringify(mock.requests)).not.toMatch(receipt);
  });
});

test('Dexi Text tools count the exact literal and do not accept model-supplied text', async () => {
  const query = 'How many words and lines are in this text?';
  const sample = '\n```text\n  Alpha 🧪\nß  \n\n```';
  const exact = query + sample;
  const altered = 'Please count the characters in this text.' + sample;
  const receipt = '3 words · 14 characters · 3 lines';
  await withSidebar(body => {
    const latest = currentUserText(body);
    if (latest.includes(query)) return toolReply('count_browser_text', {});
    if (latest.includes(altered)) return toolReply('count_browser_text', { text:'model replacement' });
    return 'Standing by.';
  }, async ({ win, send, offer, idle, card, thread, mock }) => {
    await send(altered);
    await idle();
    await expect(card).toBeHidden();
    await expect(thread).not.toContainText(receipt);
    await offer(exact, 'count_browser_text');
    await expect(card).toContainText('Count your text?');
    await win.click('#ai-ask-yes');
    await idle();
    await expect(thread).toContainText(receipt);
    expect(JSON.stringify(mock.requests)).not.toContain(receipt);
  });
});

test('ordinary sidebar chat rolls a die or flips a coin only after confirmation', async () => {
  const roll = 'Could you roll a 20-sided die?';
  const flip = 'Could you flip a coin for me?';
  await withSidebar(body => currentUserText(body).includes(roll)
    ? toolReply('use_dice_and_coin', { action:'roll', sides:20 })
    : toolReply('use_dice_and_coin', { action:'flip' }), async ({ win, offer, idle, card, thread, mock }) => {
    await offer(roll, 'use_dice_and_coin');
    await expect(card).toContainText('Roll a 20-sided die once');
    await win.click('#ai-ask-no');
    await idle();
    await expect(thread).not.toContainText('d20 roll:');
    await offer(roll, 'use_dice_and_coin');
    await win.click('#ai-ask-yes');
    await idle();
    await expect(thread).toContainText('d20 roll:');
    await expect(thread.locator('strong').filter({ hasText: /^(?:20|1[0-9]|[1-9])$/ })).toHaveCount(1);
    await offer(flip, 'use_dice_and_coin');
    await expect(card).toContainText('Flip a coin once');
    await win.click('#ai-ask-yes');
    await idle();
    await expect(thread).toContainText(/Coin flip: (?:Heads|Tails)/);
    expect(JSON.stringify(mock.requests)).not.toMatch(/d20 roll:|Coin flip:/);
  });
});

test('Dexi opens built-in browser pages after exact approval, without reading their contents', async ({}, testInfo) => {
  const query = 'Could you bring up my reading list?';
  await withSidebar(body => currentUserText(body).includes(query)
    ? toolReply('open_browser_page', { page: 'reading' }) : 'Standing by.',
  async ({ app, win, rpc, offer, idle, card, thread, mock }) => {
    const initial = (await rpc('dex:get-state')).tabs.map(t => t.id);
    expect(initial.length).toBeGreaterThan(0);
    await rpc('dex:settings-save', { theme: 'dark' });
    await expect(win.locator('html')).toHaveAttribute('data-theme', 'dark');
    await offer(query, 'open_browser_page');
    await expect(card).toContainText('Open Reading List?');
    await expect(card).toHaveAttribute('aria-describedby', 'ai-ask-desc');
    await expect(card).toHaveAttribute('data-presentation', 'browser-action');
    const cancel = win.locator('#ai-ask-no');
    const runOnce = win.locator('#ai-ask-yes');
    const answer = win.locator('#ai-ask-text');
    await expect(answer).toBeHidden();
    await expect(cancel).toBeFocused();
    await card.screenshot({ path:testInfo.outputPath('appearance-browser-action-dark.png'), animations:'disabled' });
    await win.keyboard.press('Escape');
    await idle();
    await expect(win.locator('#ai-input')).toBeFocused();
    expect((await rpc('dex:get-state')).tabs.map(t => t.id)).toEqual(initial);

    await rpc('dex:settings-save', { theme: 'light' });
    await expect(win.locator('html')).toHaveAttribute('data-theme', 'light');
    await offer(query, 'open_browser_page');
    await expect(cancel).toBeFocused();
    await expect(answer).toBeHidden();
    await card.screenshot({ path:testInfo.outputPath('appearance-browser-action-light.png'), animations:'disabled' });
    await win.keyboard.press('Tab');
    await expect(runOnce).toBeFocused();
    await win.keyboard.press('Enter');
    await idle();
    await expect(thread).toContainText('Opened Dexerion Reading List.');
    const state = await rpc('dex:get-state');
    expect(state.tabs.find(t => t.id === state.active)?.url).toBe('dexerion://reading');
    expect(state.tabs.map(t => t.id)).toEqual(expect.arrayContaining(initial));
    await expect.poll(() => app.evaluate(({ webContents }) => {
      const page = webContents.getAllWebContents().find(wc => wc.getURL() === 'dexerion://reading');
      return page?.executeJavaScript('document.querySelector("h1")?.textContent') ?? null;
    })).toBe('Reading list');
    expect(JSON.stringify(mock.requests)).not.toContain('Opened Dexerion Reading List.');
  });
});

test('a structured make_report call still opens a report artifact', async () => {
  await withSidebar(body => {
    const latest = currentUserText(body);
    if (latest.includes('<skill-result skill="make_report"')) {
      return 'Your checklist is ready.\n\n```dex-artifact\n' + JSON.stringify({
        kind: 'report', title: REPORT_TITLE, theme: 'clean',
        blocks: [{ type: 'paragraph', text: 'Verify both installers before publishing.' }],
      }) + '\n```';
    }
    if (latest.includes(REPORT)) return toolReply('make_report', { preset: 'standard', theme: 'clean' });
    return 'Standing by.';
  }, async ({ win, send, wire, idle, card, thread, rpc }) => {
    await send(REPORT);
    await expect(card).toBeVisible({ timeout: 30000 });
    expect(wire(REPORT).tools?.some(tool => tool.function?.name === 'make_report')).toBe(true);
    await expect(card).toContainText(/make a report/i);
    await win.click('#ai-ask-yes');
    await idle();
    const artifact = thread.locator('.dxa-card[data-kind="report"]');
    await expect(artifact).toBeVisible();
    await expect(artifact).toContainText(REPORT_TITLE);
    const chats = await rpc('dex:ai-chats-list');
    const chat = await rpc('dex:ai-chat-open', chats[0].id);
    expect(chat.messages.at(-1).artifact).toMatchObject({ kind: 'report', title: REPORT_TITLE });
    expect(await rpc('dex:ai-skill-log')).toEqual(expect.arrayContaining([
      expect.objectContaining({ skill: 'make_report', ok: true }),
    ]));
  });
});

test('the native Stopwatch tool and the sidebar widget control the same clock', async () => {
  await withSidebar(body => {
    const latest = currentUserText(body);
    if (latest.includes(STOPWATCH_PAUSE)) return toolReply('manage_stopwatch', { action: 'pause' });
    if (latest.includes(STOPWATCH_RESUME)) return toolReply('manage_stopwatch', { action: 'start' });
    return 'Standing by.';
  }, async ({ win, rpc, offer, idle, card, thread }) => {
    const focusBefore = await rpc('dex:pomo-state');
    await expect.poll(() => win.evaluate(() => window.DexSidebarToolSettings?.apply({ stopwatch: 'popup' }))).toBe(true);
    const icon = win.getByRole('button', { name: 'Open Stopwatch', exact: true });
    const panel = win.getByRole('dialog', { name: 'Stopwatch', exact: true });
    const display = panel.getByLabel('Elapsed time');
    const open = async () => { await icon.click(); await expect(panel).toBeVisible(); };
    const close = async () => {
      await panel.getByRole('button', { name: 'Close sidebar tool' }).click();
      await expect(panel).toBeHidden();
    };

    await open();
    await panel.getByRole('button', { name: 'Start', exact: true }).click();
    await expect(display).not.toHaveText('00:00:00');
    await close();
    await offer(STOPWATCH_PAUSE, 'manage_stopwatch');
    await expect(card).toContainText('Pause the Stopwatch?');
    await win.click('#ai-ask-no');
    await idle();
    await open();
    await expect(panel.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
    await close();

    await offer(STOPWATCH_PAUSE, 'manage_stopwatch');
    await win.click('#ai-ask-yes');
    await idle();
    await expect(thread).toContainText('The Stopwatch is stopped at');
    await open();
    await expect(panel.getByRole('button', { name: 'Start', exact: true })).toBeVisible();
    await expect(display).not.toHaveText('00:00:00');
    const paused = await display.textContent();
    await close();

    await offer(STOPWATCH_RESUME, 'manage_stopwatch');
    await win.click('#ai-ask-yes');
    await idle();
    await expect(thread).toContainText('The Stopwatch is running at');
    await open();
    await expect(panel.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
    await expect(display).not.toHaveText(paused);
    await panel.getByRole('button', { name: 'Reset', exact: true }).click();
    await expect(display).toHaveText('00:00:00');
    expect(await rpc('dex:pomo-state')).toEqual(focusBefore);
  });
});

test('Quick Notes appends and reads the actual scratchpad without overwriting a draft or sharing stored notes', async () => {
  const original = 'alpha older-note fixture marker';
  const draft = 'unsaved widget draft fixture marker';
  const addition = 'Pick up batteries';
  await withSidebar(body => {
    const latest = currentUserText(body);
    if (latest.includes(APPEND_QUICK_NOTE)) return toolReply('manage_quick_notes', { action: 'append', text: addition });
    if (latest.includes(READ_QUICK_NOTE)) return toolReply('manage_quick_notes', { action: 'read' });
    return 'Standing by.';
  }, async ({ win, rpc, offer, send, idle, card, thread, mock }) => {
    await win.evaluate(text => localStorage.setItem('dexerion.sidebarTools.notes.v1', text), original);
    await expect.poll(() => win.evaluate(() => window.DexSidebarToolSettings?.apply({ notes: 'popup' }))).toBe(true);
    const icon = win.getByRole('button', { name: 'Open Quick notes', exact: true });
    const panel = win.getByRole('dialog', { name: 'Quick notes', exact: true });
    const editor = panel.getByLabel('Local notes', { exact: true });
    const open = async () => { await icon.click(); await expect(panel).toBeVisible(); };
    const close = async () => {
      await panel.getByRole('button', { name: 'Close sidebar tool' }).click();
      await expect(panel).toBeHidden();
    };
    await open();
    await expect(editor).toHaveValue(original);
    await editor.fill(draft);
    await close();

    await offer(APPEND_QUICK_NOTE, 'manage_quick_notes');
    await expect(card).toContainText(addition);
    await expect(card).not.toContainText(original);
    await win.click('#ai-ask-no');
    await idle();
    expect((await rpc('dex:quick-notes', { action: 'read' })).note.text).toBe(original);

    await offer(APPEND_QUICK_NOTE, 'manage_quick_notes');
    await win.click('#ai-ask-yes');
    await idle();
    await expect(thread).toContainText('Added to this account’s Quick Notes.');
    expect((await rpc('dex:quick-notes', { action: 'read' })).note.text).toBe(original + '\n' + addition);

    await open();
    await expect(panel.getByLabel('Notes status')).toContainText('Your draft is still here.');
    await expect(editor).toHaveValue(draft);
    await expect(panel.getByRole('button', { name: 'Save note', exact: true })).toBeDisabled();
    await panel.getByRole('button', { name: 'Discard draft and load saved note', exact: true }).click();
    await expect(editor).toHaveValue(original + '\n' + addition);
    await close();

    await offer(READ_QUICK_NOTE, 'manage_quick_notes');
    await expect(card).toContainText('not sent to the AI provider');
    await win.click('#ai-ask-yes');
    await idle();
    await expect(thread.locator('code')).toHaveText(original + '\n' + addition);
    await send('Thanks for checking those local notes.');
    await idle();
    await expect(thread).toContainText('Standing by.');
    expect(JSON.stringify(mock.requests)).not.toContain(original);
    expect(JSON.stringify(mock.requests)).not.toContain(draft);
  });
});

test('history results stay in Dexerion and settings use exact one-time approvals', async () => {
  await withSidebar(body => {
    const latest = currentUserText(body);
    if (latest.includes(HISTORY)) return toolReply('read_history', { query: 'alpha-audit' });
    if (latest.includes(OPEN_SETTINGS)) return toolReply('manage_browser_settings', { action: 'open' });
    if (latest.includes(CHECK_THEME)) return toolReply('manage_browser_settings', { action: 'get_theme' });
    if (latest.includes(APPEARANCE)) return toolReply('manage_browser_settings', { action: 'set_theme', theme: 'light' });
    return 'Standing by.';
  }, async ({ app, win, rpc, offer, idle, card, thread, mock }) => {
    const url = mock.url.replace(/\/v1$/, '') + '/article/alpha-audit?key=local-history-query-proof#local-history-fragment-proof';
    const tab = await rpc('dex:new-tab', url, false);
    expect(tab).toBeTruthy();
    await expect.poll(async () => (await rpc('dex:history', 'alpha-audit')).some(row => row.url.includes('local-history-query-proof'))).toBe(true);

    await offer(HISTORY, 'read_history');
    await expect(card).toContainText(/search your browsing history/i);
    await expect(card).toContainText(/alpha-audit/i);
    await win.click('#ai-ask-no');
    await idle();
    await expect(thread).not.toContainText('Browsing history matches');

    await offer(HISTORY, 'read_history');
    await win.click('#ai-ask-yes');
    await idle();
    // Chromium may record the committed URL before the page title is ready.
    await expect(thread).toContainText(/Browsing history matches.*127\.0\.0\.1/s);
    await expect(thread).not.toContainText(/local-history-(query|fragment)-proof/);
    const links = await thread.locator('a').evaluateAll(nodes => nodes.map(node => node.href));
    expect(links.some(link => /local-history-(query|fragment)-proof/.test(link))).toBe(false);
    expect(JSON.stringify(mock.requests)).not.toMatch(/Browsing history matches|Example Domain|local-history-(query|fragment)-proof/);

    await rpc('dex:settings-save', { theme: 'dark' });
    await expect(win.locator('html')).toHaveAttribute('data-theme', 'dark');
    const initial = await rpc('dex:settings');

    await offer(OPEN_SETTINGS, 'manage_browser_settings');
    await expect(card).toContainText(/open dexerion settings/i);
    await win.click('#ai-ask-yes');
    await idle();
    await expect(thread).toContainText('Opened browser Settings.');
    const settingsUrl = 'dexerion://settings';
    await expect.poll(async () => {
      const state = await rpc('dex:get-state');
      return state.tabs.find(item => item.id === state.active)?.url;
    }).toBe(settingsUrl);
    const settingsTheme = () => app.evaluate(({ webContents }, url) => {
      const page = webContents.getAllWebContents().find(wc => wc.getURL() === url);
      return page?.executeJavaScript('document.documentElement.dataset.theme') ?? null;
    }, settingsUrl);
    await expect.poll(settingsTheme).toBe('dark');

    await offer(CHECK_THEME, 'manage_browser_settings');
    await expect(card).toContainText(/check the browser.s appearance/i);
    await win.click('#ai-ask-yes');
    await idle();
    await expect(thread).toContainText('Dexerion is in Dark mode.');
    expect(await rpc('dex:settings')).toEqual(initial);

    await offer(APPEARANCE, 'manage_browser_settings');
    await expect(card).toContainText(/switch dexerion to light mode/i);
    await win.click('#ai-ask-no');
    await idle();
    await expect(win.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect.poll(settingsTheme).toBe('dark');
    expect(await rpc('dex:settings')).toEqual(initial);

    await offer(APPEARANCE, 'manage_browser_settings');
    await expect(card).toContainText(/switch dexerion to light mode/i);
    expect((await rpc('dex:settings')).theme).toBe('dark');
    await win.click('#ai-ask-yes');
    await idle();
    await expect(win.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect.poll(settingsTheme).toBe('light');
    expect(await rpc('dex:settings')).toEqual({ ...initial, theme: 'light' });
    expect(JSON.stringify(mock.requests)).not.toMatch(/Dexerion is in Dark mode/);
    expect(JSON.stringify(mock.requests)).not.toMatch(/Browsing history matches|Example Domain|local-history-(query|fragment)-proof/);
  });
});
