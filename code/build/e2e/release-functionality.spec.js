'use strict';
// Release regressions at the normal chat -> consent -> local account boundary.
// A loopback mock chooses function calls. No live provider, external page,
// real credential or application profile is used.
const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { launchDexerion } = require('./app');
const { startAiMock } = require('./ai-mock');
const { sidebarSettings } = require('./sidebar-settings');

const withTool = (name, args) => ({ toolCalls: [{ name, args }] });
const rpc = (win, channel, ...args) =>
  win.evaluate(([key, values]) => window.dexerion.invoke(key, ...values), [channel, args]);

async function withDisposableAccount(replyFor, run) {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'dexerion-release-tools-'));
  let mock, fixture;
  try {
    mock = await startAiMock({ replyFor });
    const launch = async () => {
      if (fixture) {
        await fixture.app.close();
        fixture = null;
      }
      fixture = await launchDexerion({ profile, aiBase: mock.url, chromiumSandbox: true });
      return fixture;
    };
    await run({
      launch, mock,
      accountFile: name => path.join(profile, 'Accounts', 'default', name),
    });
  } finally {
    try {
      if (fixture) await fixture.app.close();
    } finally {
      try { if (mock) await mock.close(); }
      finally { await fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
    }
  }
}

async function chat(fixture, placement) {
  const { win } = fixture;
  const settings = sidebarSettings(fixture);
  await settings.open();
  await settings.set('Sidebar mode', 'compact');
  await settings.set(placement, 'popup');
  await settings.close();
  await rpc(win, 'dex:ai-key-set', 'nvapi-e2e-release-tools');
  await rpc(win, 'dex:ai-open');
  const composer = win.locator('#ai-input');
  const send = win.locator('#ai-send');
  const thread = win.locator('#ai-messages');
  const consent = win.locator('#ai-ask');
  return {
    win, thread, consent,
    async say(text) {
      await expect(composer).toBeVisible();
      await composer.fill(text);
      await expect(send).toHaveAttribute('aria-label', 'Send');
      await composer.press('Enter');
    },
    async approve() {
      await expect(consent).toBeVisible();
      await expect(win.locator('#ai-ask-always')).toBeHidden();
      await win.locator('#ai-ask-yes').click();
    },
    async decline() {
      await expect(consent).toBeVisible();
      await win.locator('#ai-ask-no').click();
    },
  };
}

function assertNativeOffers(mock, tool, prompts) {
  const seen = mock.requests
    .filter(({ body }) => prompts.includes(body.messages?.findLast(m => m.role === 'user')?.content));
  expect(seen.map(({ body }) => body.messages.findLast(m => m.role === 'user').content)).toEqual(prompts);
  for (const { body } of seen) {
    expect(body.tools?.map(t => t.function?.name))
      .toEqual(expect.arrayContaining([tool, 'make_report', 'make_site']));
    expect(body.messages.some(m => m.role === 'tool')).toBe(false);
  }
}

function taskCalendar(body) {
  return /Task request calendar: (\d{4}-\d{2}-\d{2})/.exec(body.messages?.[0]?.content || '')?.[1];
}

test('Dexi keeps an affirmative evening reply on its original date and never writes an ambiguous midnight task', async () => {
  const ambiguousTitle = 'check the midnight concert schedule';
  const acceptedTitle = 'review the afternoon checklist';
  const first = 'Help me set a task called ' + ambiguousTitle + ' make it due at 1230 today';
  const second = 'Help me set a task called ' + acceptedTitle + ' make it due at 1115 today';
  const boundary = 'At night.';
  const resolved = 'Tonight works for me.';
  let acceptedDate;
  const replyFor = body => {
    const rows = body.messages ?? [];
    const answer = rows.findLast(m => m.role === 'user')?.content;
    const add = (title, due = {}) => withTool('manage_tasks', { action: 'add', title, ...due });
    if (answer === first) return add(ambiguousTitle);
    if (answer === boundary && rows.some(m => m.role === 'user' && m.content === first)) {
      // Offer a wrong noon choice despite the user's night qualifier.
      return add(ambiguousTitle, { time: '12:30' });
    }
    if (answer === second) {
      acceptedDate = taskCalendar(body);
      return add(acceptedTitle);
    }
    if (answer === resolved && rows.some(m => m.role === 'user' && m.content === second))
      return add(acceptedTitle, { time: '23:15' });
    return 'No native action selected.';
  };
  await withDisposableAccount(replyFor, async ({ launch, mock, accountFile }) => {
    const fx = await launch();
    const c = await chat(fx, 'Tasks placement');
    const tasks = () => rpc(c.win, 'dex:tasks-list');
    const readTasks = async () => {
      try { return JSON.parse(await fs.readFile(accountFile('tasks.json'), 'utf8')); }
      catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    };
    await test.step('Do not offer a write for 12:30 at night', async () => {
      await c.say(first);
      await expect(c.thread).toContainText('Include AM or PM');
      await expect(c.consent).toBeHidden();
      await c.say(boundary);
      await expect(c.thread).toContainText('exact local date and a 24-hour time');
      await expect(c.consent).toBeHidden();
      expect(await tasks()).toEqual([]);
      expect(await readTasks()).toEqual([]);
    });
    let saved;
    await test.step('Resolve a new local request with one visible, date-preserving write', async () => {
      await c.say(second);
      await expect(c.thread.getByText('Include AM or PM', { exact: false })).toHaveCount(2);
      await expect(c.consent).toBeHidden();
      await c.say(resolved);
      await expect(c.consent).toContainText('Add task: ' + acceptedTitle + '?');
      expect(acceptedDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      await expect(c.consent).toContainText('Due ' + acceptedDate + ' at 23:15');
      await expect(c.consent).not.toContainText('Assuming');
      expect(await readTasks()).toEqual([]);
      await c.approve();
      await expect(c.thread).toContainText('Added ' + acceptedTitle + ' to your tasks');
      const rows = await tasks();
      expect(rows).toHaveLength(1);
      saved = rows[0];
      expect(saved).toMatchObject({ title: acceptedTitle, hasTime: true, done: false });
      const due = await fx.app.evaluate((_electron, epoch) => {
        const local = new Date(epoch);
        return [
          [local.getFullYear(), local.getMonth() + 1, local.getDate()].map((x, i) => String(x).padStart(i ? 2 : 4, '0')).join('-'),
          local.getHours(), local.getMinutes(),
        ];
      }, saved.dueMs);
      expect(due).toEqual([acceptedDate, 23, 15]);
      expect(await readTasks()).toMatchObject([{ id: saved.id, title: acceptedTitle, dueMs: saved.dueMs }]);
      assertNativeOffers(mock, 'manage_tasks', [first, boundary, second, resolved]);
    });
    await test.step('Restart and find the same saved task in the real Tasks widget', async () => {
      const before = mock.requests.length;
      const reopened = await launch();
      const rows = await rpc(reopened.win, 'dex:tasks-list');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: saved.id, title: acceptedTitle, dueMs: saved.dueMs, done: false });
      await reopened.win.getByRole('button', { name: 'Open Tasks', exact: true }).click();
      const panel = reopened.win.getByRole('dialog', { name: 'Tasks', exact: true });
      await expect(panel.getByRole('button', { name: 'Mark done: ' + acceptedTitle, exact: true })).toBeVisible();
      await expect(panel.getByRole('button', { name: 'Mark done: ' + ambiguousTitle, exact: true })).toHaveCount(0);
      expect(mock.requests).toHaveLength(before);
    });
  });
});

test('Dexi treats literal Quick notes as data, preserves outer negation, and saves once across restart', async () => {
  const original = 'synthetic private scratchpad fixture';
  const literal = 'Don’t forget the sheet music';
  const negated = 'Don’t jot down “' + literal + '”.';
  const requested = 'Jot down “' + literal + '”.';
  const answerFor = body => {
    const input = body.messages?.findLast(m => m.role === 'user')?.content;
    return [negated, requested].includes(input)
      ? withTool('manage_quick_notes', { action: 'append', text: literal })
      : 'No native action selected.';
  };
  await withDisposableAccount(answerFor, async ({ launch, mock, accountFile }) => {
    const c = await chat(await launch(), 'Quick notes placement');
    const file = accountFile('quick-notes.json');
    expect(await rpc(c.win, 'dex:quick-notes', 'import', original)).toBe(true);
    const seeded = await fs.readFile(file, 'utf8');

    await test.step('A valid function proposal cannot override outer negation or a decline', async () => {
      await c.say(negated);
      await expect(c.thread).toContainText('No browser action ran');
      await expect(c.consent).toBeHidden();
      expect(await fs.readFile(file, 'utf8')).toBe(seeded);
      await c.say(requested);
      await expect(c.consent).toContainText('Add to Quick notes?');
      await expect(c.consent).toContainText(literal);
      expect(await fs.readFile(file, 'utf8')).toBe(seeded);
      await c.decline();
      await expect(c.thread).toContainText('No browser action was taken.');
      expect(await fs.readFile(file, 'utf8')).toBe(seeded);
    });

    const expected = original + '\n' + literal;
    await test.step('An explicit approval commits only the exact literal, once', async () => {
      await c.say(requested);
      await expect(c.consent).toContainText(literal);
      await c.approve();
      await expect(c.thread).toContainText('Added to Quick notes.');
      const saved = await fs.readFile(file, 'utf8');
      expect(JSON.parse(saved).text).toBe(expected);
      const before = mock.requests.length;
      await c.thread.getByRole('button', { name: 'Retry', exact: true }).last().click();
      await expect(c.win.locator('#ai-hint')).toContainText('Local browser actions are not retried');
      expect(mock.requests).toHaveLength(before);
      expect(await fs.readFile(file, 'utf8')).toBe(saved);
      assertNativeOffers(mock, 'manage_quick_notes', [negated, requested, requested]);
      expect(JSON.stringify(mock.requests)).not.toContain(original);
    });

    await test.step('Restart and read the one exact note in the real Quick notes widget', async () => {
      const before = mock.requests.length;
      const reopened = await launch();
      await reopened.win.getByRole('button', { name: 'Open Quick notes', exact: true }).click();
      const panel = reopened.win.getByRole('dialog', { name: 'Quick notes', exact: true });
      await expect(panel.getByLabel('Local notes')).toHaveValue(expected);
      expect(JSON.parse(await fs.readFile(file, 'utf8')).text).toBe(expected);
      expect(mock.requests).toHaveLength(before);
    });
  });
});
