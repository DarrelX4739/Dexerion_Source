'use strict';
const { test, expect } = require('@playwright/test');
const { launchDexerion, closeFixtureApp } = require('./app');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

test('compact sidebar keeps both tools and swaps idle Focus for a stacked running clock', async ({}, info) => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'dex-s1mock-sidebar-'));
  let run;
  try {
    run = await launchDexerion({ profile, attempts: 1, chromiumSandbox: true, matchShell: true });
    const { win } = run;
    const invoke = (name, ...args) => win.evaluate(([name, args]) => window.dexerion.invoke(name, ...args), [name, args]);
    const start = win.locator('#rm-start');
    const timer = win.getByRole('timer');
    await expect(win.getByRole('button', { name: 'Open tasks', exact: true })).toBeVisible();
    await expect(start).toBeVisible();
    await expect(timer).toBeHidden();
    await invoke('dex:pomo-configure', { workMin: 40, breakMin: 10, sound: 'off' });
    // Invoke the same native action from the compact button. Avoid focusing
    // it in this test: focusing intentionally expands the rail.
    await start.evaluate(el => el.click());
    await expect.poll(() => invoke('dex:pomo-state')).toMatchObject({ phase: 'work', running: true, workMin: 40, breakMin: 10 });
    await expect(timer).toBeVisible();
    await expect(start).toBeHidden();
    const reading = await timer.evaluate(node => {
      const [min, sec] = [...node.children].map(el => el.getBoundingClientRect());
      return { stacked: min.bottom <= sec.top, centered: Math.abs(min.x + min.width / 2 - sec.x - sec.width / 2) <= 1 };
    });
    expect(reading).toEqual({ stacked: true, centered: true });
    await expect(win.getByRole('button', { name: 'Open tasks', exact: true })).toBeVisible();
    await win.locator('#tabstrip').screenshot({ path: info.outputPath('compact-focus-running.png'), animations: 'disabled' });
    await invoke('dex:pomo-reset');
    await expect(start).toBeVisible();
    await expect(timer).toBeHidden();
  } finally {
    try { if (run) await closeFixtureApp(run.app, 'Sidebar fixture cleanup'); }
    finally { await fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); }
  }
});
