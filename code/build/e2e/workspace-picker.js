'use strict';
const { expect } = require('@playwright/test');

async function openWorkspacePicker(win) {
  await win.keyboard.press('Control+k');
  const commands = win.getByRole('dialog', { name: 'Command palette' });
  await commands.getByRole('combobox').fill('Workspaces');
  await commands.getByRole('option', { name: /Manage saved workspaces/ }).click();
  const picker = win.getByRole('dialog', { name: 'Workspaces' });
  await expect(picker).toBeVisible();
  return picker;
}

module.exports = { openWorkspacePicker };
