// Dexerion branding module — single place to reskin later.
const path = require('path');

const BRAND = {
  name: 'Dexerion',
  tagline: 'A real browser, from scratch.',
  // Supplied logo (do not replace with Chrome branding).
  logoPng: path.join(__dirname, '../../assets/logo.png'),
  searchPlaceholder: 'Search Dexerion or type a URL',
  newTabTitle: 'New Tab — Dexerion',
  aboutText: 'Dexerion V1 — standalone Chromium-based desktop browser.',
};

function releaseIdentity(version, chromium) {
  const numeric = typeof version === 'string' &&
    /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(version) ? version : null;
  const release = numeric ? 'S' + numeric : null;
  return Object.freeze({
    name: release ? BRAND.name + ' ' + release : BRAND.name,
    version: numeric,
    chromium: typeof chromium === 'string' && /^\d+(?:\.\d+){1,3}$/.test(chromium) ? chromium : null,
  });
}

module.exports = { BRAND, releaseIdentity };
