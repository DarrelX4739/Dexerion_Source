'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { cases, runCase } = require('./test-ai-live');
const call = (name, input) => ({ toolCalls: [{ name, input }] });
const at = new Date(2032, 4, 1, 20).getTime();

test('the opt-in live smoke sends synthetic prompts and requires locally verified tool outcomes', async () => {
  const replies = [
    call('manage_tasks', { action: 'add', title: 'Check the trumpet reeds', time: '12:00' }),
    call('manage_tasks', { action: 'add', title: 'attend music info session at e39', time: '12:30' }),
    { text: 'Nothing added.', toolCalls: [] },
    call('control_pomodoro', { action: 'pause' }),
    call('control_pomodoro', { action: 'resume' }),
  ];
  assert.equal(cases.length, replies.length);
  for (const [i, item] of cases.entries()) {
    await runCase(item, async ({ system, messages, tools }) => {
      assert.deepEqual(messages, [{ role: 'user', content: item.prompt }]);
      assert.match(system, /no slash command/i);
      assert.ok(['manage_tasks', 'control_pomodoro', 'make_report', 'make_site']
        .every(name => tools.some(tool => tool.function.name === name)));
      return replies[i];
    }, at);
  }
  await assert.rejects(runCase(cases[0], async () => ({ text: 'Done.' }), at), /actual function call/);
  await assert.rejects(runCase(cases[2], async () => replies[0], at), /explicit non-action/);
  await assert.rejects(runCase(cases[0], async () =>
    call('manage_tasks', { action: 'add', title: 'Check the trumpet reeds', time: '11:30' }), at),
  /locally validated confirmation/);
});
