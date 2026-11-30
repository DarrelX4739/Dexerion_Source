'use strict';
const { expect } = require('@playwright/test');

async function openWorkspacePicker(win) {
  await win.locator('#omnibox').press('Control+k');
  const commands = win.locator('#command-dialog[open]');
  await commands.locator('#command-query').fill('Workspaces');
  await commands.getByRole('option', { name: /Manage saved workspaces/ }).click();
  const picker = win.getByRole('dialog', { name: 'Workspaces' });
  await expect(picker).toBeVisible();
  return picker;
}

module.exports = { openWorkspacePicker };
