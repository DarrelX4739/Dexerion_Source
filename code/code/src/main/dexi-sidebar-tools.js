'use strict';

const { validateTaskSkill } = require('./dexi-native-intents');
const { validatePomodoroSkill, describePomodoroSkill } = require('./dexi-pomodoro-skill');
const stopwatchTool = require('./dexi-stopwatch-tool');
const quickNotes = require('./quick-notes-ipc');

const { calculate, convert, numberText, textCounts, diceSides, randomOutcome, worldClockCities, worldClockFormatter } = require('../renderer/sidebar-tools');
const worldClockZones = Object.freeze(Object.keys(worldClockCities));
const UTILITY_TOOLS = new Set(['use_browser_calculator', 'convert_browser_units', 'read_world_clock', 'use_dice_and_coin']);
const browserPages = Object.freeze({
  history: 'History',
  bookmarks: 'Bookmarks',
  downloads: 'Downloads',
  extensions: 'Extensions',
  reading: 'Reading List',
  sessions: 'Saved Sessions',
  'recently-closed': 'Recently Closed',
  privacy: 'Privacy',
});
const browserPageIds = Object.freeze(Object.keys(browserPages));
const LOCAL_TOOLS = new Set(['count_browser_text', 'manage_tasks', 'control_pomodoro', 'manage_stopwatch', 'manage_quick_notes', 'read_history', 'manage_browser_settings', 'open_browser_page', ...UTILITY_TOOLS]);
const arithmetic = { add: ['+', '+'], subtract: ['-', '−'], multiply: ['*', '×'], divide: ['/', '÷'] };
const MAX_REQUEST_AGE = 120_000;
const isLocalTool = name => LOCAL_TOOLS.has(name);
const exactKeys = (args, keys) => args && typeof args === 'object' && !Array.isArray(args)
  && Object.keys(args).every(key => keys.includes(key));

function freshMessage(message, now = Date.now()) {
  const age = now - message?.createdAt;
  return message?.role === 'user' && message.model !== 'dexi-local' &&
    typeof message.text === 'string' && !!message.text.trim() &&
    Number.isFinite(age) && age >= 0 && age <= MAX_REQUEST_AGE &&
    !message.context && !message.images?.length && !message.replyTo && !message.forwardedFrom &&
    !message.artifact && !message.search;
}

function calendarDay(input) {
  if (typeof input !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input)) return null;
  const at = Date.parse(input + 'T00:00:00Z');
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === input ? input : null;
}

// Read from the trusted current message, not from a model's transcription.
function literalForTextCount(message) {
  if (typeof message !== 'string' || message.length > 21000) return null;
  const fence = /^(.*?)\r?\n```(?:text|plaintext)?[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/iu.exec(message);
  const quote = /^(.*?)(?:“([^”]*)”|"([^"\r\n]*)")[.!?]?[ \t]*$/u.exec(message);
  const split = /^([^:\r\n]{1,280}):(?:\r?\n| )([\s\S]+)$/u.exec(message);
  if (!fence && quote && /["“”]/u.test(quote[1])) return null;
  const literal = fence || quote || split;
  if (!literal || !/\b(?:count(?:ing)?|how many|number of)\b/i.test(literal[1]) ||
      !/\b(?:words?|characters?|lines?|text|letters?)\b/i.test(literal[1])) return null;
  const body = literal[2] ?? literal[3];
  if (!body || body.length > 20000 || (!fence && /```/.test(body)) ||
      (fence && /(?:^|[\r\n])```/u.test(body))) return null;
  return body;
}

function describe(name, args, currentText) {
  if (name === 'manage_quick_notes') return quickNotes.describe(args);
  if (name === 'manage_stopwatch') return stopwatchTool.describe(args);
  if (name === 'count_browser_text') {
    if (!exactKeys(args, [])) return null;
    const text = literalForTextCount(currentText);
    if (text === null) return null;
    return { command: { text }, title: 'Count your text?',
      detail: 'Count words, characters, and lines in the text you supplied. Text tools uses exactly what’s in this message.' };
  }
  if (UTILITY_TOOLS.has(name)) {
    const command = utilityArguments(name, args);
    if (!command) return null;
    if (name === 'use_dice_and_coin') return { command, title: 'Use Dexerion Dice and coin?',
      detail: command.action === 'flip' ? 'Flip a coin once on this device.'
        : 'Roll a ' + command.sides + '-sided die once on this device.' };
    if (name === 'read_world_clock') return { command, title: 'Check the World clock?',
      detail: 'Show the current time in ' + worldClockCities[command.zone] + ' using this device’s clock.' };
    const calculator = name === 'use_browser_calculator';
    return { command, title: calculator ? 'Use Dexerion Calculator?' : 'Use Dexerion Unit converter?',
      detail: calculator ? `Calculate ${command.left} ${arithmetic[command.operation][1]} ${command.right} on this device.`
        : `Convert ${command.amount} ${command.from} to ${command.to} on this device.` };
  }
  if (name === 'open_browser_page') {
    const page = exactKeys(args, ['page']) && browserPageFor(args.page);
    if (!page) return null;
    const { label } = page;
    return {
      command: { page: args.page },
      title: 'Open ' + label + '?',
      detail: 'Open Dexerion’s ' + label + ' page in a tab. No page contents are sent to the AI provider.',
    };
  }
  if (name === 'manage_tasks') {
    const command = validateTaskSkill(args);
    if (!command) return null;
    const { action, input } = command;
    const title = action === 'list' ? 'Show your open tasks?'
      : ({ add: 'Add', complete: 'Complete', reopen: 'Reopen' }[action] + ' task: ' + input.title + '?');
    const due = action !== 'add' ? '' : 'Due ' + input.date + (input.time ? ' at ' + input.time : '')
      + (input.priority ? ', ' + input.priority + ' priority' : '') + '. ';
    return { command, title, detail: due + 'Only tasks in this account are used. Task data stays in Dexerion.' };
  }
  if (name === 'control_pomodoro') {
    const command = validatePomodoroSkill(args);
    return command ? { command, ...describePomodoroSkill(command) } : null;
  }
  if (name === 'read_history') {
    if (!exactKeys(args, ['query', 'after', 'before']) || typeof args.query !== 'string') return null;
    const query = args.query.trim();
    if (!query || query.length > 300 || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(query)) return null;
    const after = args.after === undefined ? null : calendarDay(args.after);
    const before = args.before === undefined ? null : calendarDay(args.before);
    if ((args.after !== undefined && !after) || (args.before !== undefined && !before) ||
        (after && before && after > before)) return null;
    const dates = [after && 'from ' + after, before && 'through ' + before].filter(Boolean).join(' ');
    return { command: { query, after, before }, title: 'Search your browsing history?',
      detail: 'Find “' + query + '”' + (dates ? ' ' + dates : '') + '. Up to 10 results from this account appear here, without sharing history with the AI provider.' };
  }
  if (name === 'manage_browser_settings') {
    if (!exactKeys(args, ['action', 'theme'])) return null;
    if (args.action === 'open' && args.theme === undefined) {
      return { command: { action: 'open' }, title: 'Open Dexerion settings?',
        detail: 'Open browser Settings in a tab. No settings are changed.' };
    }
    if (args.action === 'get_theme' && args.theme === undefined) {
      return { command: { action: 'get_theme' }, title: 'Check the browser’s appearance?',
        detail: 'Show the current Light or Dark mode in this chat. No other settings are read.' };
    }
    if (args.action === 'set_theme' && ['light', 'dark'].includes(args.theme)) {
      return { command: { action: 'set_theme', theme: args.theme }, title: 'Switch Dexerion to ' + args.theme + ' mode?',
        detail: 'Save the appearance for Dexerion’s windows. This does not change website preferences.' };
    }
  }
  return null;
}

function browserPageFor(page) {
  if (typeof page !== 'string' || !Object.hasOwn(browserPages, page)) return null;
  return { label: browserPages[page], url: 'dexerion://' + page };
}

function utilityArguments(name, args) {
  if (name === 'use_dice_and_coin') {
    if (!exactKeys(args, ['action', 'sides'])) return null;
    if (args.action === 'flip' && args.sides === undefined) return { action: 'flip' };
    if (args.action === 'roll' && (args.sides === undefined || diceSides.includes(args.sides))) {
      return { action: 'roll', sides: args.sides ?? 6 };
    }
    return null;
  }
  if (name === 'read_world_clock') {
    return exactKeys(args, ['zone']) && typeof args.zone === 'string' && Object.hasOwn(worldClockCities, args.zone)
      ? { zone: args.zone } : null;
  }
  if (name === 'use_browser_calculator') {
    if (!exactKeys(args, ['operation', 'left', 'right']) || !Number.isFinite(args.left) ||
        !Number.isFinite(args.right) || typeof args.operation !== 'string' || !Object.hasOwn(arithmetic, args.operation)) return null;
    return { operation: args.operation, left: args.left, right: args.right };
  }
  if (name === 'convert_browser_units') {
    if (!exactKeys(args, ['amount', 'kind', 'from', 'to']) || !Number.isFinite(args.amount) ||
        !['Length', 'Mass', 'Temperature'].includes(args.kind) ||
        typeof args.from !== 'string' || typeof args.to !== 'string' ||
        convert(0, args.kind, args.from, args.to) === null) return null;
    return { amount: args.amount, kind: args.kind, from: args.from, to: args.to };
  }
  return null;
}

function runUtility(name, args, now = new Date()) {
  const command = utilityArguments(name, args);
  if (!command) return { ok: false, error: 'That utility request is not supported.' };
  if (name === 'use_dice_and_coin') {
    const outcome = randomOutcome(command.action, command.sides);
    const result = command.action === 'flip' ? `Coin flip: **${outcome}**` : `d${command.sides} roll: **${outcome}**`;
    return { ok: true, result, summary: 'Used Dexerion Dice and coin' };
  }
  if (name === 'read_world_clock') {
    const { zone } = command;
    return { ok: true, result: `${worldClockCities[zone]}: **${worldClockFormatter(zone).format(now)}**`,
      summary: 'Used Dexerion World clock' };
  }
  if (name === 'use_browser_calculator') {
    const { left, operation, right } = command;
    if (operation === 'divide' && right === 0) return { ok: false, error: 'Cannot divide by zero.' };
    const [op, symbol] = arithmetic[operation];
    const value = calculate(left, right, op);
    if (value === null) return { ok: false, error: 'The calculation is outside the supported numeric range.' };
    return { ok: true, result: `${left} ${symbol} ${right} = **${numberText(value)}**`, summary: 'Used Dexerion Calculator' };
  }
  const { amount, kind, from, to } = command;
  const value = convert(amount, kind, from, to);
  return Number.isFinite(value)
    ? { ok: true, result: `${amount} ${from} = **${numberText(value)} ${to}**`, summary: 'Used Dexerion Unit converter' }
    : { ok: false, error: 'The conversion is outside the supported numeric range.' };
}

function runTextCount(command) {
  const { words, characters, lines } = textCounts(command.text);
  const count = (n, label) => n + ' ' + label + (n === 1 ? '' : 's');
  return { ok: true, result: [count(words, 'word'), count(characters, 'character'), count(lines, 'line')].join(' · '),
    summary: 'Used Dexerion Text tools' };
}

function historyMatches(history, { query, after, before }) {
  function localMidnight(day) {
    if (!day) return null;
    const [year, month, date] = day.split('-').map(Number);
    const midnight = new Date(0);
    midnight.setFullYear(year, month - 1, date);
    midnight.setHours(0, 0, 0, 0);
    return midnight;
  }
  const from = localMidnight(after);
  const end = localMidnight(before);
  if (end) end.setDate(end.getDate() + 1);
  const needle = query.toLowerCase();
  const hits = [];
  for (const row of Array.isArray(history) ? history : []) {
    const at = Number(row?.at);
    if ((from || end) && (!Number.isFinite(at) || (from && at < +from) || (end && at >= +end))) continue;
    let url;
    try { url = new URL(row?.url); } catch { continue; }
    if (!['http:', 'https:'].includes(url.protocol)) continue;
    // History results are local, but still omit credentials, query strings and fragments.
    const rawTitle = String(row?.title || '').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim();
    // Chromium's fallback title for an untitled page can be the URL without
    // its scheme. Do not treat that fallback as a user-visible page title.
    let isUrlTitle = rawTitle === row?.url || /^[a-z][a-z0-9+.-]*:\/\//i.test(rawTitle);
    if (!isUrlTitle && rawTitle && !/\s/.test(rawTitle)) {
      try {
        const titleUrl = new URL(url.protocol + '//' + rawTitle);
        isUrlTitle = titleUrl.host === url.host && titleUrl.pathname === url.pathname;
      } catch {}
    }
    url.username = ''; url.password = ''; url.search = ''; url.hash = '';
    const label = isUrlTitle ? url.hostname : rawTitle.slice(0, 180);
    if (!(label + ' ' + url.href).toLowerCase().includes(needle)) continue;
    hits.push({ title: label || url.hostname, host: url.hostname, href: url.href });
    if (hits.length === 10) break;
  }
  return hits;
}

module.exports = { freshMessage, isLocalTool, describe, historyMatches, runUtility, runTextCount, browserPageFor, browserPageIds, worldClockZones };
