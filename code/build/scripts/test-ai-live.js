'use strict';
// Opt-in provider smoke. Synthetic prompts and in-memory state only. No
// Electron profile, real browser records, release access or automatic writes.
const assert = require('node:assert/strict');
const providers = require('../../code/src/main/ai-providers');
const skills = require('../../code/src/main/ai-skills');
const { SYSTEM_PROMPT, currentDateLine } = require('../../code/src/main/ai-prompts');
const { createTurn } = require('../../code/src/main/dexi-conversation-turn');
const { createPomodoro, createDexiPomodoro } = require('../../code/src/main/pomodoro');

const cases = [
  { id: 'task-intent', prompt: 'I need to check the trumpet reeds by tomorrow at noon. Put that on my list?',
    tool: 'manage_tasks', action: 'add', verify: ({ tasks }) => {
      assert.equal(tasks.length, 1);
      assert.match(tasks[0].title, /reeds/i);
      assert.equal(tasks[0].time, '12:00');
    } },
  { id: 'task-local-clock', prompt: 'Make me a task due at 12 30 pm today, call it attend music info session at e39',
    tool: 'manage_tasks', action: 'add', verify: ({ tasks }) => {
      assert.equal(tasks.length, 1);
      assert.match(tasks[0].title, /music info session at e39/i);
      assert.equal(tasks[0].time, '12:30');
    } },
  { id: 'task-negation', prompt: 'Please do not add a task to pack the music folder tomorrow.' },
  { id: 'timer-pause', prompt: 'Freeze my focus timer while I answer the door.',
    tool: 'control_pomodoro', action: 'pause', running: true, verify: ({ timer }) => {
      assert.equal(timer.state().phase, 'work');
      assert.equal(timer.state().running, false);
    } },
  { id: 'timer-resume', prompt: 'Pick up where I left off on my focus session.',
    tool: 'control_pomodoro', action: 'resume', running: false, verify: ({ timer }) => {
      assert.equal(timer.state().phase, 'work');
      assert.equal(timer.state().running, true);
    } },
];

async function runCase(item, chat, at = Date.now()) {
  const tasks = [], confirmations = [];
  const timer = createPomodoro({ profile: { data: { settings: {} }, saveSoon() {} }, onChange() {} });
  try {
    if (item.running !== undefined) {
      timer.startSession('work', { workMin: 20 });
      if (!item.running) timer.pause();
    }
    const message = { id: 'synthetic', role: 'user', text: item.prompt, createdAt: at };
    const turn = createTurn({
      owner: {}, account: 'synthetic', chat: 'synthetic', messageId: message.id,
      live: () => true, turns: () => [message], allowed: true, browser: {},
      tasks: (action, input) => {
        assert.equal(action, 'add');
        const row = { ...input, id: 'synthetic' };
        tasks.push(row);
        return row;
      },
      timer, basic: createDexiPomodoro(timer), now: () => at, emit() {},
      confirm: async (name, proposal) => {
        assert.equal(tasks.length, 0);
        if (item.running !== undefined) assert.equal(timer.state().running, item.running);
        confirmations.push({ name, proposal });
        return true; // only disposable test state
      },
    });
    assert.equal(turn.offer(), true);
    const reply = await chat({
      system: [SYSTEM_PROMPT, currentDateLine(new Date(at)), turn.suffix].join('\n\n'),
      messages: [{ role: 'user', content: item.prompt }], tools: skills.toolDefinitions(),
    });
    const calls = reply?.toolCalls || [];
    if (!item.tool) {
      assert.equal(calls.length, 0, 'The model made a tool call for an explicit non-action');
      assert.equal(await turn.localTool(reply), null);
      assert.equal(tasks.length + confirmations.length, 0);
      return;
    }
    assert.equal(calls.length, 1, 'Expected exactly one actual function call');
    assert.equal(calls[0].name, item.tool);
    assert.equal(calls[0].input?.action, item.action);
    await turn.localTool(reply);
    assert.equal(confirmations.length, 1, 'Expected a locally validated confirmation');
    item.verify({ tasks, timer });
  } finally {
    timer.reset();
  }
}

async function main(env = process.env) {
  const provider = env.DEX_LIVE_PROVIDER || 'nim';
  const info = providers.providerOf(provider);
  const apiKey = env.DEX_LIVE_API_KEY;
  const model = env.DEX_LIVE_MODEL || info?.defaultModel;
  if (!info || !apiKey || !model || (provider === 'nim' && process.env.DEX_AI_TEST === '1')) {
    console.error('Live smoke not run. Set DEX_LIVE_API_KEY, DEX_LIVE_PROVIDER and, if needed, DEX_LIVE_MODEL in a trusted shell. Do not paste keys into chat.');
    return 2;
  }
  let failed = 0;
  for (const item of cases) {
    try {
      await runCase(item, args => providers.chat(provider, {
        ...args, apiKey, model, stream: true, maxTokens: 2048, temperature: 0,
        signal: AbortSignal.timeout(45000),
        fetch: (url, opts) => fetch(url, { ...opts, redirect: 'error' }),
      }));
      console.log('PASS ' + item.id);
    } catch {
      // Provider errors and assertions may include response text: never print it.
      console.error('FAIL ' + item.id + ' (provider or tool validation)');
      failed++;
    }
  }
  return failed ? 1 : 0;
}

if (require.main === module) main().then(code => { process.exitCode = code; });
module.exports = { cases, runCase };
