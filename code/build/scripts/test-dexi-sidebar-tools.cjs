'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const tools = require('../../code/src/main/dexi-sidebar-tools');
const { createSkillLoop } = require('../../code/src/main/ai-skill-loop');
const aiSkills = require('../../code/src/main/ai-skills');
const { toolDefinitions } = aiSkills;

test('browser tools are real registry functions and require exact, actionable parameters', () => {
  for (const name of ['make_report', 'manage_tasks', 'control_pomodoro', 'read_history', 'manage_browser_settings',
    'use_browser_calculator', 'convert_browser_units', 'open_browser_page']) {
    assert.ok(toolDefinitions().some(tool => tool.type === 'function' && tool.function.name === name));
  }
  assert.equal(tools.describe('manage_tasks', { action: 'add', title: 'Call Mum', date: '2026-02-30' }), null);
  const task = tools.describe('manage_tasks', { action: 'add', title: 'Call Mum', date: '2026-12-01', time: '07:00', priority: 'high' });
  assert.match(task.detail, /2026-12-01 at 07:00, high priority/);
  assert.equal(tools.describe('control_pomodoro', { action: 'start', workMin: 400 }), null);
  const timer = tools.describe('control_pomodoro', { action: 'start', workMin: 40, breakMin: 10, sound: 'rain', volume: 25, sites: 'youtube.com,facebook.com' });
  assert.match(timer.detail, /40 min work, 10 min break, Rain, volume 25%/);
  assert.match(timer.detail, /youtube\.com, facebook\.com/);
});

test('built-in page navigation is a closed set and never accepts provider URLs or arbitrary arguments', () => {
  const name = 'open_browser_page';
  const entry = toolDefinitions().find(x => x.function.name === name).function;
  assert.ok(tools.isLocalTool(name));
  assert.deepEqual(entry.parameters.properties.page.enum, [
    'history', 'bookmarks', 'downloads', 'extensions', 'reading', 'sessions', 'recently-closed', 'privacy',
  ]);
  for (const page of entry.parameters.properties.page.enum) {
    assert.deepEqual(tools.describe(name, { page }).command, { page });
    assert.equal(tools.browserPageFor(page).url, 'dexerion://' + page);
  }
  for (const page of ['file:///tmp/example', 'https://example.com', 'constructor', 'history?token=secret', 'history#clear', 'accounts']) {
    assert.equal(tools.describe(name, { page }), null);
    assert.equal(tools.browserPageFor(page), null);
  }
  assert.equal(tools.describe(name, { page: 'history', action: 'delete' }), null);
});

test('built-in numeric utilities use the sidebar calculation functions without evaluating expressions', () => {
  const calculator = 'use_browser_calculator', units = 'convert_browser_units';
  assert.ok(tools.isLocalTool(calculator) && tools.isLocalTool(units));
  const multiply = { operation: 'multiply', left: -12.5, right: 8 };
  assert.match(tools.describe(calculator, multiply).detail, /-12.5 × 8/);
  assert.equal(tools.runUtility(calculator, multiply).result, '-12.5 × 8 = **-100**');
  assert.equal(tools.describe(calculator, { ...multiply, expression: '12 * 8' }), null);
  assert.equal(tools.describe(calculator, { ...multiply, operation: '__proto__' }), null);
  assert.equal(tools.describe(calculator, { ...multiply, left: '12' }), null);
  assert.equal(tools.runUtility(calculator, { operation: 'divide', left: 1, right: 0 }).error, 'Cannot divide by zero.');
  assert.equal(tools.runUtility(calculator, { operation: 'multiply', left: 1e308, right: 100 }).ok, false);
  const temperature = { kind: 'Temperature', amount: 72, from: '°F', to: '°C' };
  assert.equal(tools.runUtility(units, temperature).result, '72 °F = **22.2222222222 °C**');
  assert.equal(tools.describe(units, { ...temperature, to: 'kg' }), null);
  assert.equal(tools.describe(units, { kind: 'constructor', amount: 1, from: 'length', to: 'name' }), null);
  assert.equal(tools.runUtility(units, { kind: 'Length', amount: 1e308, from: 'km', to: 'cm' }).ok, false);
});

test('World clock uses the exact widget cities and clock formatter across DST and date rollover', () => {
  const name = 'read_world_clock';
  const { worldClockFormatter } = require('../../code/src/renderer/sidebar-tools');
  const schema = toolDefinitions().find(x => x.function.name === name).function.parameters;
  assert.ok(tools.isLocalTool(name));
  assert.equal(schema.properties.zone.enum.length, 8);
  assert.match(tools.describe(name, { zone: 'Australia/Sydney' }).detail, /Sydney/);
  for (const at of ['2026-01-01T22:30Z', '2026-07-01T22:30Z']) {
    const instant = new Date(at);
    assert.equal(tools.runUtility(name, { zone: 'Australia/Sydney' }, instant).result,
      'Sydney: **' + worldClockFormatter('Australia/Sydney').format(instant) + '**');
  }
  const date = new Date('2026-01-01T22:30Z');
  const day = zone => worldClockFormatter(zone, 'en-AU').formatToParts(date).find(p => p.type === 'weekday').value;
  assert.equal(day('Australia/Sydney'), 'Fri');
  assert.equal(day('America/Los_Angeles'), 'Thu');
  for (const args of [{ zone: 'EST' }, { zone: 'constructor' }, { zone: 'Asia/Paris' },
    { zone: 'UTC', command: 'launch' }, {}, { zone: 0 }]) {
    assert.equal(tools.describe(name, args), null);
    assert.equal(tools.runUtility(name, args).ok, false);
  }
});

test('Text tools count the current literal without accepting a model transcription', () => {
  const skill = 'count_browser_text';
  const raw = '  Alpha 🧪\r\nß  \n';
  const msg = 'Could you count the words and characters?\r\n```text\r\n' + raw + '\r\n```';
  const proposal = tools.describe(skill, {}, msg);
  assert.ok(tools.isLocalTool(skill));
  assert.deepEqual(proposal.command, { text: raw });
  assert.equal(tools.runTextCount(proposal.command).result, '3 words · 15 characters · 3 lines');
  assert.equal(tools.describe(skill, { text: raw.trim() }, msg), null);
  assert.equal(tools.describe(skill, {}, 'Please count the words in the previous message.'), null);
  assert.equal(tools.describe(skill, {}, 'Summarize: how many words is not an instruction'), null);
  assert.equal(tools.describe(skill, {}, 'Could you count lines:\n\nTitle')?.command.text, '\nTitle');
  assert.equal(tools.describe(skill, {}, 'How many letters are in “ 🧪 ”?')?.command.text, ' 🧪 ');
  assert.equal(tools.describe(skill, {}, 'How many lines?\n```\nx\n```\n```\ny\n```'), null);
});

test('Dice and coin share widget choices and report only one local result', () => {
  const skill = 'use_dice_and_coin';
  const { diceSides, randomOutcome } = require('../../code/src/renderer/sidebar-tools');
  assert.ok(tools.isLocalTool(skill));
  for (const sides of diceSides) {
    assert.equal(randomOutcome('roll', sides, () => 0), 1);
    assert.equal(randomOutcome('roll', sides, () => .9999), sides);
    assert.match(tools.runUtility(skill, { action:'roll', sides }).result, new RegExp('^d' + sides + ' roll:'));
  }
  assert.equal(randomOutcome('flip', undefined, () => .4999), 'Heads');
  assert.equal(randomOutcome('flip', undefined, () => .5), 'Tails');
  assert.match(tools.runUtility(skill, { action:'flip' }).result, /Coin flip: \*\*(Heads|Tails)\*\*/);
  assert.deepEqual(tools.describe(skill, { action:'roll' }).command, { action:'roll', sides:6 });
  for (const args of [{ action:'roll', sides:7 }, { action:'roll', sides:null }, { action:'flip', sides:6 },
    { action:'flip', result:'Heads' }, { action:'roll', sides:20, count:2 }]) assert.equal(tools.describe(skill, args), null);
});

test('local eligibility rejects stale, synthetic, embedded or forwarded chat text', () => {
  const now = Date.now();
  const message = { role: 'user', text: 'Please do this', createdAt: now - 1 };
  assert.equal(tools.freshMessage(message, now), true);
  for (const patch of [{ createdAt: now - 120001 }, { createdAt: now + 1 }, { role: 'model' }, { model: 'dexi-local' },
    { context: {} }, { replyTo: 'm' }, { forwardedFrom: 'm' }, { search: {} }, { artifact: {} }, { images: [{}] }]) {
    assert.equal(tools.freshMessage({ ...message, ...patch }, now), false, JSON.stringify(patch));
  }
});

test('history uses local inclusive days, caps results, and excludes URL credentials and private URL data', () => {
  const proposal = tools.describe('read_history', { query: 'example', after: '2026-12-01', before: '2026-12-01' });
  assert.ok(proposal);
  assert.equal(tools.describe('read_history', { query: 'example', after: '2026-02-30' }), null);
  assert.equal(tools.describe('read_history', { query: 'example', after: '2026-12-02', before: '2026-12-01' }), null);
  const at = new Date(2026, 11, 1, 23, 59).getTime();
  const url = 'https://user:pass@example.test/foo?token=secret#private';
  const history = [
    { url: 'file:///tmp/example', title: 'example', at },
    { url: 'https://example.test/too-late', at: new Date(2026, 11, 2).getTime() },
    { url, title: url, at },
    { url: 'http://127.0.0.1:35189/example?key=secret#private', title: '127.0.0.1:35189/example?key=secret#private', at },
    ...Array.from({ length: 14 }, () => ({ url: 'https://example.test/ok', title: 'Example', at })),
  ];
  const hits = tools.historyMatches(history, proposal.command);
  assert.equal(hits.length, 10);
  assert.deepEqual(hits[0], { title: 'example.test', host: 'example.test', href: 'https://example.test/foo' });
  assert.deepEqual(hits[1], { title: '127.0.0.1', host: '127.0.0.1', href: 'http://127.0.0.1:35189/example' });
  assert.equal(hits[2].title, 'Example');
  assert.doesNotMatch(JSON.stringify(hits), /token|secret|private|too-late|file:/);
});

test('settings scope is deliberately limited to open, get theme and exact light/dark changes', () => {
  assert.deepEqual(tools.describe('manage_browser_settings', { action: 'set_theme', theme: 'light' }).command, { action: 'set_theme', theme: 'light' });
  for (const input of [{ action: 'set_theme', theme: 'system' }, { action: 'set_theme' },
    { action: 'get_theme', theme: 'dark' }, { action: 'open', path: 'file:///somewhere' },
    { action: 'set_theme', theme: 'dark', permission: 'allow' }, { action: 'get_token' }]) {
    assert.equal(tools.describe('manage_browser_settings', input), null);
  }
});

for (const allow of [true, false]) {
  test('one local structured proposal has no provider follow-up or private log data (approval=' + allow + ')', async () => {
    let turns = 0, asked = 0, dispatches = 0;
    const observed = [];
    const audit = [];
    const loop = createSkillLoop({
      turn: async () => {
        turns++;
        return { text: '', toolCalls: [{ id: 'tool1', name: 'read_history', input: { query: 'private search' } }] };
      },
      staysLocal: tools.isLocalTool,
      ask: async entry => {
        asked++;
        assert.equal(entry.via, 'tool');
        assert.equal(entry.args.query, 'private search');
        return { allow, scope: allow ? 'once' : 'deny' };
      },
      dispatch: async () => { dispatches++; return { ok: true, result: 'local data', summary: 'History checked' }; },
      emit: event => observed.push(event),
      record: row => audit.push(row),
    });
    const result = await loop.run([{ role: 'user', text: 'Find what I read' }]);
    assert.equal(result.last.model, 'dexi-local');
    assert.equal(result.text, allow ? 'local data' : 'The browser action was not run.');
    assert.equal(turns, 1);
    assert.equal(asked, 1);
    assert.equal(dispatches, Number(allow));
    assert.doesNotMatch(JSON.stringify([observed, audit]), /private search|local data/);
  });
}

// Exercise the actual main IPC handler (not a copy of its policy), with an
// in-memory shell and provider. Native Electron behavior is a separate E2E gate.
function sidebarHarness({ tool = 'manage_tasks', input = { action: 'list' }, allow = true, whileApproving,
  messageText = 'Could you see what I have left to do?', streamReply, resolveTool } = {}) {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const src = fs.readFileSync(path.join(__dirname, '../../code/src/main/browser.js'), 'utf8');
  const runLocal = src.slice(src.indexOf('  function runLocalSidebarTool('), src.indexOf('  const nativePreviews'));
  const handler = src.slice(src.indexOf("  ipcMain.handle('dex:ai-send'"), src.indexOf("  ipcMain.handle('dex:ai-stop'"));
  const A = { history: [], memory: [] };
  const message = { id: 'message1', text: messageText, role: 'user', createdAt: Date.now() };
  const receipt = new WeakMap();
  const sender = { isDestroyed: () => false, send() {} };
  const shell = { sender, senderFrame: { url: 'file:///shell.html' } };
  const st = { id: 1, accountId: 'ada', tabs: new Map() };
  const events = { reads: 0, asks: 0, provider: [], recovery: [], logs: [], opened: [], settingsWrites: 0 };
  const settings = { theme: 'dark', otherPreference: true };
  const box = {
    require: require('node:module').createRequire(path.join(__dirname, '../../code/src/main/browser.js')),
    ipcMain: { handle(channel, fn) { assert.equal(channel, 'dex:ai-send'); box.send = fn; } },
    isTabReadShell: e => e.sender === sender && e.senderFrame === shell.senderFrame,
    Aof: () => ({ st, A }), freshSidebarSends: receipt, activeSidebarSends: new WeakMap(),
    ai: {
      parseMemoryCommand: () => null, cancel() {},
      stream: async (id, msgs, _paint, options) => {
        events.provider.push({ id, msgs, tools: options.tools?.map(t => t.function.name) || [] });
        return streamReply || { model: 'fake-provider', text: '', toolCalls: [{ id: 'call1', name: tool, input }] };
      },
      proposeNative: async (request, signal) => { events.recovery.push(request); return resolveTool?.(request, signal, box); },
    },
    injectContexts: messages => messages,
    makeChunkBatcher: () => ({ push() {}, flush() {} }),
    chatStore: () => ({ find: () => ({ messages: [box.lastMessage] }) }),
    clearSkillAsks() {}, askSkill: async (_st, entry, card) => {
      events.asks++;
      assert.equal(entry.tier, 2);
      assert.equal(card.once, true);
      assert.equal(Object.keys(entry.args).length, 0);
      whileApproving?.(box);
      return { allow };
    },
    dexiTasks: (accountId) => {
      assert.equal(accountId, 'ada');
      events.reads++;
      return [{ title: 'private task', done: false }];
    },
    difficultyOf: () => 'medium', memRevs: new Map(), setImmediate() { throw Error('Local action must not enter memory learning'); },
    S: { settings },
    saveBrowserSettings: patch => { events.settingsWrites++; return Object.assign(settings, patch); },
    newTab: (window, url, background) => { events.opened.push({ window, url, background }); },
    sidebarTools: tools,
    consentTabs: { COMPARE: /never match/ },
    siteIntent: { detectSiteIntent: () => null }, reportIntent: { detectReportIntent: () => null },
    aiSkillLoop: { createSkillLoop }, skills: aiSkills, AbortController,
    naturalNative: require('../../code/src/main/dexi-natural-request'),
    approvals: { record: row => events.logs.push(row) },
    lastMessage: message,
  };
  vm.runInNewContext(runLocal + handler, box);
  receipt.set(st, { accountId: st.accountId, chatId: 'chat1', message, frame: shell.senderFrame });
  const send = (overrides = {}, event = shell) => box.send(event, {
    reqId: 'r1', chatId: 'chat1', messages: [message], freshMessageId: message.id, ...overrides,
  });
  return { events, send, st, box, shell, message, settings };
}

test('main supplies the current authenticated literal to Text tools and never ships the result back', async () => {
  const messageText = 'How many lines do you see here?\n```\n  Alpha 🧪\nß  \n\n```';
  const tool = 'count_browser_text';
  const valid = sidebarHarness({ messageText, tool, input: {} });
  const actual = await valid.send();
  assert.equal(actual.model, 'dexi-local');
  assert.equal(actual.text, '3 words · 14 characters · 3 lines');
  assert.equal(valid.events.asks, 1);
  assert.equal(valid.events.provider.length, 1);
  assert.ok(!JSON.stringify(valid.events).includes(actual.text));
  const altered = sidebarHarness({ messageText, tool, input: { text: 'model replacement' } });
  assert.notEqual((await altered.send()).text, actual.text);
  assert.equal(altered.events.asks, 0);
});

test('main retries a missed native proposal once and returns a truthful local result', async () => {
  const messageText = 'Could you show my open tasks?';
  const proposal = { toolCalls: [{ id: 'recover1', name:'manage_tasks', input:{ action:'list' } }] };
  const setup = { messageText, streamReply: { text:'I cannot use your task app.' }, resolveTool: () => proposal };
  const h = sidebarHarness(setup);
  const result = await h.send();
  assert.equal(result.model, 'dexi-local');
  assert.match(result.text, /private task/);
  assert.deepEqual(h.events.recovery[0].messages, [{ role:'user', content:messageText }]);
  assert.deepEqual(h.events.recovery[0].tools.map(t => t.function.name), ['manage_tasks', 'clarify_native']);
  assert.equal(h.events.provider.length, 1);
  assert.equal(h.events.recovery.length, 1);
  assert.equal(h.events.asks, 1);
  assert.equal(h.events.reads, 1);
  assert.doesNotMatch(JSON.stringify(h.events), /private task/);

  const denied = sidebarHarness({ ...setup, allow:false });
  assert.equal((await denied.send()).text, 'The browser action was not run.');
  assert.equal(denied.events.reads, 0);
  const stale = sidebarHarness({ ...setup, resolveTool: (_request, _signal, box) => {
    box.lastMessage = { id:'replacement' };
    return proposal;
  }});
  assert.equal((await stale.send()).cancelled, true);
  assert.equal(stale.events.asks, 0);
  assert.equal(stale.events.reads, 0);
});

test('failed recovery and an ambiguous task never use the store', async () => {
  const messageText = 'Could you add a task for me tomorrow?';
  const streamReply = { text:'I already added it.' };
  const unclear = sidebarHarness({ messageText, streamReply, resolveTool: () => ({
    toolCalls: [{ name:'clarify_native', input:{ reason:'title' } }],
  }) });
  assert.match((await unclear.send()).text, /What is the task title/);
  assert.equal(unclear.events.asks, 0);
  assert.equal(unclear.events.reads, 0);
  const timeout = sidebarHarness({ messageText, streamReply, resolveTool: () => { throw Error('Provider unavailable'); } });
  assert.match((await timeout.send()).text, /Nothing was changed/);
  assert.equal(timeout.events.asks, 0);
  assert.equal(timeout.events.reads, 0);
});

test('main regular-send path advertises tools only for a fresh authenticated input and never replays a receipt', async () => {
  const harness = sidebarHarness();
  const expected = await harness.send();
  assert.equal(expected.model, 'dexi-local');
  assert.match(expected.text, /private task/);
  assert.equal(harness.events.reads, 1);
  assert.equal(harness.events.asks, 1);
  assert.ok(harness.events.provider[0].tools.includes('manage_tasks'));
  assert.equal(harness.events.provider.length, 1);
  assert.doesNotMatch(JSON.stringify(harness.events), /private task/);

  assert.match((await harness.send({ reqId: 'r2' })).text, /not run/i);
  assert.equal(harness.events.asks, 1);
  assert.equal(harness.events.reads, 1);
  assert.ok(!harness.events.provider[1].tools.includes('manage_tasks'));
});

test('main regular-send blocks wrong window, private profile, page context, or a substituted tail', async () => {
  const cases = [
    h => h.send({}, { ...h.shell, senderFrame: {} }),
    h => { h.st.private = true; return h.send(); },
    h => h.send({ pageContext: 'content of active page' }),
    h => h.send({ messages: [{ ...h.message, text: 'not what was submitted' }] }),
  ];
  for (const run of cases) {
    const h = sidebarHarness();
    assert.match((await run(h)).text, /not run/i);
    assert.equal(h.events.asks, 0);
    assert.equal(h.events.reads, 0);
    assert.ok(!h.events.provider[0].tools.includes('manage_tasks'));
  }
});

test('main regular-send cancels a stale or refused action immediately before dispatch', async () => {
  for (const options of [{ allow: false }, { whileApproving: box => { box.lastMessage = { id: 'message2' }; } },
    { whileApproving: box => { box.activeSidebarSends = new WeakMap(); } }]) {
    const h = sidebarHarness(options);
    assert.match((await h.send()).text, /not run/i);
    assert.equal(h.events.asks, 1);
    assert.equal(h.events.reads, 0);
  }
});


test('Settings tools open or read without writes, and only change the theme after approval', async () => {
  const baseline = { theme: 'dark', otherPreference: true };
  const build = (input, allow = true) => sidebarHarness({ tool: 'manage_browser_settings', input, allow });
  const open = build({ action: 'open' });
  assert.match((await open.send()).text, /Opened browser Settings/);
  assert.deepEqual(open.events.opened, [{ window: 1, url: 'dexerion://settings', background: false }]);
  assert.equal(open.events.settingsWrites, 0);

  const get = build({ action: 'get_theme' });
  assert.match((await get.send()).text, /Dark mode/);
  assert.deepEqual(get.settings, baseline);
  assert.equal(get.events.settingsWrites, 0);
  assert.equal(get.events.provider.length, 1);
  assert.doesNotMatch(JSON.stringify(get.events.provider), /Dexerion is in/);

  const set = { action: 'set_theme', theme: 'light' };
  const refused = build(set, false);
  assert.match((await refused.send()).text, /not run/);
  assert.deepEqual(refused.settings, baseline);
  assert.equal(refused.events.settingsWrites, 0);

  const accepted = build(set);
  assert.match((await accepted.send()).text, /Light mode/);
  assert.deepEqual(accepted.settings, { ...baseline, theme: 'light' });
  assert.equal(accepted.events.settingsWrites, 1);
});
