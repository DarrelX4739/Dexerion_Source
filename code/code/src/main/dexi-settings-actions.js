'use strict';

const uiZoom = require('./ui-zoom');
const { DEFAULT_ACCENT, DEFAULT_THEME, appearancePatch } = require('./appearance');
const { validSize, normalizeSize } = require('./text-size');
const { parseTheme } = require('./dexi-theme-actions');

const BASE = 'dexerion://settings?source=dexi';
const SECTIONS = Object.freeze({
  general: ['Settings', ''],
  appearance: ['Appearance', 'appearance'],
  sidebar: ['Sidebar', 'sidebar'],
  search: ['Search', 'search'],
  startup: ['Startup and setup', 'startup'],
  performance: ['Performance', 'performance'],
  downloads: ['Downloads', 'downloads'],
  default_browser: ['Default browser', 'default-browser'],
  privacy: ['Privacy', 'privacy'],
  updates: ['Auto Update', 'auto-update'],
  about: ['About', 'about'],
});
const ACCENTS = Object.freeze({
  sc_teal: ['SC Teal', DEFAULT_ACCENT],
  dexerion_blue: ['Dexerion blue', '#35c4ff'],
  violet: ['Violet', '#8b7bff'],
  mint: ['Mint', '#3ddc84'],
  amber: ['Amber', '#ffb020'],
  rose: ['Rose', '#ff6b9d'],
});
const SECTION_ALIASES = Object.freeze({
  appearance:'appearance', theme:'appearance', 'font size':'appearance', 'text size':'appearance',
  sidebar:'sidebar', 'tab sidebar':'sidebar',
  search:'search', 'search engine':'search',
  startup:'startup', 'startup and setup':'startup', 'session restore':'startup',
  performance:'performance', 'memory saver':'performance',
  downloads:'downloads', download:'downloads',
  'default browser':'default_browser', privacy:'privacy',
  updates:'updates', 'auto update':'updates', 'automatic updates':'updates',
  about:'about', 'about dexerion':'about',
});
const ACCENT_ALIASES = Object.freeze({
  'sc teal':'sc_teal', 'default teal':'sc_teal', 'dexerion blue':'dexerion_blue',
  violet:'violet', mint:'mint', amber:'amber', rose:'rose',
});

const has = (entries, name) => typeof name === 'string' && Object.hasOwn(entries, name);
const ok = text => ({ok:true, model:'dexi-local', text});
const failed = error => ({ok:false, error});

// The model describes an operation, never a settings key, URL, script or
// generic patch. Reject additional and irrelevant fields even when the
// provider enforces its own JSON schema.
function settingsAction(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args) || !Object.hasOwn(args, 'action')) return null;
  const keys = Object.keys(args);
  const only = (...allowed) => keys.every(key => key === 'action' || allowed.includes(key));
  switch (args.action) {
    case 'open':
      return only('section') && (!Object.hasOwn(args,'section') || has(SECTIONS,args.section))
        ? 'settings_open:' + (Object.hasOwn(args,'section') ? args.section : 'general') : null;
    case 'status':
      return only() ? 'settings_status' : null;
    case 'set_theme':
      return only('theme') && Object.hasOwn(args,'theme') && (args.theme === 'light' || args.theme === 'dark') ? args.theme + '_theme' : null;
    case 'set_accent':
      return only('accent') && Object.hasOwn(args,'accent') && has(ACCENTS,args.accent) ? 'settings_accent:' + args.accent : null;
    case 'set_font_size':
      return only('size') && Object.hasOwn(args,'size') && validSize(args.size) ? 'settings_size:' + args.size : null;
    default:
      return null;
  }
}

function parseSettings(text) {
  if (typeof text !== 'string' || text.length > 160 || /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(text)) return null;
  const t = text.trim().toLowerCase()
    .replace(/^(?:(?:could you|would you|can you|please|dexi[,]?) +){1,3}/,'')
    .replace(/(?:,? +please)?[.!?]?$/,'').trim();
  if (/^(?:what (?:are|is)|what['’]s|tell me) (?:my |the )?(?:(?:browser|dexerion) )?appearance(?: settings)?$/.test(t) ||
      /^(?:show|list) (?:me )?(?:my |the )?(?:browser|dexerion) appearance (?:preferences|values)$/.test(t))
    return 'settings_status';
  const theme = parseTheme(t);
  if (theme) return theme;
  const accent = /^(?:set|change|switch) (?:my |the )?(?:(?:browser|dexerion) )?accent(?: colou?r)? to ([a-z ]+)$/.exec(t) ||
    /^use ([a-z ]+) as (?:my |the )?(?:(?:browser|dexerion) )?accent(?: colou?r)?$/.exec(t);
  if (accent && has(ACCENT_ALIASES,accent[1])) return settingsAction({action:'set_accent',accent:ACCENT_ALIASES[accent[1]]});
  if (/^reset (?:my |the )?(?:(?:browser|dexerion) )?accent(?: colou?r)?$/.test(t))
    return settingsAction({action:'set_accent',accent:'sc_teal'});
  const size = /^(?:set|change|switch) (?:my |the )?(?:(?:browser|dexerion) )?(?:font|text) size to (small|medium|large)$/.exec(t);
  if (size) return settingsAction({action:'set_font_size',size:size[1]});

  const open = /^(?:open|show(?: me)?|go to|take me to|jump to) (?:my |the )?(.+)$/.exec(t);
  if (!open) return null;
  if (/^(?:browser|dexerion) settings$/.test(open[1])) return settingsAction({action:'open'});
  // Do not compete with other tools on phrases like “open downloads” or
  // “show sidebar”. Require “settings” for a named settings destination.
  const section = /^(?:(?:browser|dexerion) )?settings *(?:>|→|in) *(.+)$/.exec(open[1])?.[1] ||
    /^(?:(?:browser|dexerion) )?(.+) settings$/.exec(open[1])?.[1];
  return has(SECTION_ALIASES,section) ? settingsAction({action:'open',section:SECTION_ALIASES[section]}) : null;
}

function summarySettingsAction(action) {
  if (typeof action !== 'string') return null;
  if (action === 'settings_status') return 'Read only the current browser colour mode, highlight colour and text size';
  if (action === 'light_theme' || action === 'dark_theme') return 'Switch the browser to ' + action.split('_')[0] + ' mode';
  const [kind,value,...extra] = action.split(':');
  if (extra.length) return null;
  if (kind === 'settings_open' && has(SECTIONS,value))
    return value === 'general' ? 'Open browser Settings' : 'Open ' + SECTIONS[value][0] + ' in browser Settings';
  if (kind === 'settings_accent' && has(ACCENTS,value)) return 'Change the browser accent to ' + ACCENTS[value][0];
  if (kind === 'settings_size' && validSize(value)) return 'Set the browser text size to ' + value;
  return null;
}

function runSettings(st, action, deps) {
  if (!st || st.private || st.preview) return failed('Browser settings are available only in a regular profile window.');
  const summary = summarySettingsAction(action);
  if (!summary) return failed('That browser setting is not supported.');
  const { settings, openSettings, saveSettingsPatch, publishAppearance, publishFontSize } = deps;
  const [kind,value] = action.split(':');
  if (kind === 'settings_open') {
    const [label,anchor] = SECTIONS[value];
    if (!openSettings(st,BASE + (anchor ? '#' + anchor : ''))) return failed('Could not open browser Settings.');
    return ok(anchor ? 'Opened ' + label + ' in browser Settings.' : 'Opened browser Settings.');
  }
  const appearance = appearancePatch(settings);
  const theme = appearance.theme || DEFAULT_THEME;
  const accent = appearance.accent || DEFAULT_ACCENT;
  const size = normalizeSize(settings?.fontSize);
  if (action === 'settings_status') {
    const colour = Object.values(ACCENTS).find(([,hex])=>hex === accent)?.[0] || accent;
    return ok('Browser appearance: ' + theme + ' mode, ' + colour + ' accent, ' + size + ' text.');
  }
  let patch, publish, result;
  if (kind === 'settings_size') {
    if (size === value && (settings?.uiZoom === undefined ||
        settings.uiZoom === uiZoom.fromSettings({ fontSize: value })))
      return ok('Browser text size is already ' + size + '.');
    patch = {fontSize:value};
    publish = () => publishFontSize(value);
    result = 'Set browser text size to ' + value + '.';
  } else if (kind === 'settings_accent') {
    const [label,hex] = ACCENTS[value];
    if (accent === hex) return ok('The browser accent is already ' + label + '.');
    patch = {accent:hex};
    publish = () => publishAppearance();
    result = 'Changed the browser accent to ' + label + '.';
  } else {
    const next = action === 'light_theme' ? 'light' : 'dark';
    if (theme === next) return ok('Dexerion is already in ' + next + ' mode.');
    patch = {theme:next};
    publish = () => publishAppearance();
    result = 'Switched all Dexerion windows to ' + next + ' mode.';
  }
  if (!saveSettingsPatch(patch)) return failed('Could not save browser appearance. No change was applied.');
  try { publish(); }
  catch { return ok(result + ' It was saved, but some open views may need to be refreshed.'); }
  return ok(result);
}

module.exports = {settingsAction, parseSettings, summarySettingsAction, runSettings};
