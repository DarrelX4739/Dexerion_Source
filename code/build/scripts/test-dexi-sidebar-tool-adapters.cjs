'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { chat } = require('../../code/src/main/ai-providers');
const { createSkillLoop } = require('../../code/src/main/ai-skill-loop');
const { toolDefinitions } = require('../../code/src/main/ai-skills');
const { createPomodoro, createDexiPomodoro } = require('../../code/src/main/pomodoro');
const { executePomodoroSkill } = require('../../code/src/main/dexi-pomodoro-skill');
const { runNativeIntent } = require('../../code/src/main/dexi-native-intents');
const local = require('../../code/src/main/dexi-sidebar-tools');

const task = { title: 'Call Mum', date: '2026-12-01', time: '07:00', priority: 'high' };
const cases = [
  ['manage_tasks', { action: 'add', ...task }],
  ['control_pomodoro', { action: 'start', workMin: 40, breakMin: 10, sound: 'rain', volume: 25, sites: 'youtube.com,facebook.com' }],
  ['read_history', { query: 'example' }],
  ['manage_browser_settings', { action: 'set_theme', theme: 'light' }],
  ['use_browser_calculator', { operation: 'multiply', left: 12.5, right: 8 }],
  ['convert_browser_units', { kind: 'Temperature', amount: 72, from: '°F', to: '°C' }],
];
const numeric = new Set(['use_browser_calculator', 'convert_browser_units']);

function sse(frames, done = false) {
  return new Response(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join('')
    + (done ? 'data: [DONE]\n\n' : ''), { headers: { 'content-type': 'text/event-stream' } });
}

// These tests exercise the actual streaming provider codecs and skill loop.
// The provider fetch, approval dialog and account store are local fixtures;
// no live provider, Electron process or credentials are needed.
for (const provider of ['nim', 'openai', 'gemini']) {
  for (const [name, args] of cases) {
    test(provider + ' streaming ' + name + ' proposal finishes locally after one approval', async () => {
      const timer = createPomodoro({ profile: { data: { settings: {} } } });
      const wireRequests = [];
      const emitted = [];
      const records = [];
      let approvals = 0;
      let dispatches = 0;
      let confirmed;
      let theme = 'dark';
      const loop = createSkillLoop({
        turn: messages => chat(provider, {
          apiKey: 'fixture-only', model: 'fixture-model', stream: true, maxTokens: 400,
          messages: messages.map(row => ({ role: row.role, content: row.text })),
          tools: toolDefinitions(),
          fetch: async (url, init) => {
            const wire = JSON.parse(init.body);
            wireRequests.push(wire);
            if (provider === 'gemini') {
              assert.match(url, /streamGenerateContent\?alt=sse$/);
              assert.ok(wire.tools[0].functionDeclarations.some(tool => tool.name === name));
              return sse([{ candidates: [{ content: { parts: [{ functionCall: { name, args } }] } }] }]);
            }
            assert.equal(wire.stream, true);
            assert.ok(wire.tools.some(tool => tool.function.name === name));
            const encoded = JSON.stringify(args);
            // The adapters must stitch partial OpenAI-compatible function args.
            return sse([encoded.slice(0, 13), encoded.slice(13)].map((fragment, index) => ({
              choices: [{ delta: { tool_calls: [{
                index: 0,
                ...(index === 0 ? { id: 'fixture-call' } : {}),
                function: { ...(index === 0 ? { name } : {}), arguments: fragment },
              }] } }],
            })), true);
          },
        }),
        staysLocal: local.isLocalTool,
        ask: async entry => {
          approvals++;
          assert.equal(entry.via, 'tool');
          assert.equal(entry.tier, numeric.has(name) ? 1 : 2);
          assert.deepEqual(entry.args, args);
          assert.equal(dispatches, 0);
          confirmed = local.describe(entry.skill, entry.args);
          assert.ok(confirmed?.title);
          return { allow: true, scope: 'once' };
        },
        dispatch: async entry => {
          assert.equal(entry.skill, name);
          dispatches++;
          const command = confirmed.command;
          if (numeric.has(name)) return local.runUtility(name, command);
          if (name === 'manage_tasks') {
            return { ok: true, result: runNativeIntent(command, {
              tasks(action, input) {
                assert.equal(action, 'add');
                assert.deepEqual(input, task);
                return { title: input.title };
              },
            }) };
          }
          if (name === 'control_pomodoro') return executePomodoroSkill(command, timer, createDexiPomodoro(timer));
          if (name === 'read_history') {
            const [match] = local.historyMatches([{
              title: 'Example local-only fixture', url: 'https://example.test/page?unused=private', at: Date.now(),
            }], command);
            return { ok: true, result: match.title };
          }
          theme = command.theme;
          return { ok: true, result: 'Theme: ' + theme };
        },
        record: row => records.push(row),
        emit: event => emitted.push(event),
      });

      try {
        const reply = await loop.run([{ role: 'user', text: 'The fixture user has requested this action.' }]);
        assert.equal(reply.last.model, 'dexi-local');
        assert.equal(wireRequests.length, 1);
        assert.equal(approvals, 1);
        assert.equal(dispatches, 1);
        assert.deepEqual(records.map(record => record.args), ['']);
        assert.doesNotMatch(JSON.stringify([wireRequests, records, emitted]),
          /local-only fixture|Call Mum|youtube\.com,facebook\.com/);
        if (name === 'manage_tasks') assert.match(reply.text, /Added .*Call Mum/);
        if (name === 'control_pomodoro') {
          assert.match(reply.text, /work phase is running/);
          const state = timer.state();
          assert.equal(state.workMin, 40);
          assert.equal(state.breakMin, 10);
          assert.equal(state.sound, 'rain');
          assert.equal(state.volume, 25);
          assert.deepEqual(state.blocklist, ['youtube.com', 'facebook.com']);
        }
        if (name === 'read_history') assert.equal(reply.text, 'Example local-only fixture');
        if (name === 'manage_browser_settings') assert.equal(theme, 'light');
        if (name === 'use_browser_calculator') assert.equal(reply.text, '12.5 × 8 = **100**');
        if (name === 'convert_browser_units') assert.equal(reply.text, '72 °F = **22.2222222222 °C**');
      } finally {
        timer.reset();
      }
    });
  }
}
