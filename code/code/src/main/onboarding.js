'use strict';

const { appearancePatch } = require('./appearance');
const uiZoom = require('./ui-zoom');
const TOUR_URL = 'dexerion://onboarding';
const TOOL_IDS = Object.freeze(['timer', 'notes']);

function needsOnboarding(settings) {
  return settings?.onboardingDecision !== 'skipped' && settings?.onboardingDecision !== 'finished';
}

function isOnboardingUrl(url) {
  return /^dexerion:\/\/onboarding(?:[/?#]|$)/i.test(String(url || ''));
}

function tourToolPatch(patch) {
  const tools = {};
  for (const id of TOOL_IDS) {
    if (['off', 'inline', 'popup'].includes(patch?.[id])) tools[id] = patch[id];
  }
  return tools;
}

function onboardingPreferences(settings, engines) {
  return {
    searchEngine: Object.hasOwn(engines, settings.searchEngine) ? settings.searchEngine : 'google',
    searchEngines: Object.entries(engines).map(([id, { name }]) => ({ id, name })),
    uiZoom: uiZoom.fromSettings(settings),
    elementScales: uiZoom.FACTORS,
  };
}

function onboardingPatch(action, input, engines) {
  if (action === 'skip') return { decision: 'skipped', appearance: {}, preferences: {}, tools: {} };
  if (action !== 'finish') throw new Error('Unknown setup action');
  const preferences = {};
  const { searchEngine, uiZoom: elementSize } = input?.preferences || {};
  if (typeof searchEngine === 'string' && Object.hasOwn(engines, searchEngine)) preferences.searchEngine = searchEngine;
  if (uiZoom.validLevel(elementSize)) preferences.uiZoom = elementSize;
  return {
    decision: 'finished',
    appearance: appearancePatch(input?.appearance),
    preferences,
    tools: tourToolPatch(input?.tools),
  };
}

module.exports = { TOUR_URL, needsOnboarding, isOnboardingUrl, tourToolPatch, onboardingPreferences, onboardingPatch };
