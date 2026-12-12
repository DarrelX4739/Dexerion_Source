'use strict';

// This scales Dexerion's own renderer documents, not a tab's Electron zoom
// factor or the existing website reading-size preference.
const FACTORS = Object.freeze([.80, .84, .88, .92, .96, 1, 1.05, 1.10, 1.16, 1.24, 1.32]);
const DEFAULT_LEVEL = 5;
const LEGACY_LEVEL = Object.freeze({ small: 5, medium: 8, large: 10 });
function validLevel(value) {
  return Number.isInteger(value) && value >= 0 && value < FACTORS.length;
}
function level(value) { return validLevel(value) ? value : DEFAULT_LEVEL; }
function scale(value) { return FACTORS[level(value)]; }
function fromSettings(raw) {
  if (validLevel(raw?.uiZoom)) return raw.uiZoom;
  return typeof raw?.fontSize === 'string' && Object.hasOwn(LEGACY_LEVEL, raw.fontSize)
    ? LEGACY_LEVEL[raw.fontSize] : DEFAULT_LEVEL;
}

// Earlier releases could persist the default width while changing an
// unrelated Dexi preference. Existing custom widths are still in UI units.
function assistantSavedWidth(prefs, fallback = 540, min = 320, max = 720) {
  const width = Number(prefs?.width), revision = Number(prefs?.widthSizeVersion);
  const oldDefault = (width === 432 && !(revision >= 3)) || (width === 480 && !(revision >= 2));
  return !oldDefault && prefs?.width != null && Number.isFinite(width)
    ? Math.max(min, Math.min(max, Math.round(width)))
    : fallback;
}

// Same physical-DIP caps as the non-default shell CSS. Saved width is in
// unscaled UI units; never persist a viewport cap or change the site zoom.
function assistantWidth(zoom, saved, total, rail, min = 320, max = 720) {
  const f = scale(zoom), lo = min * f, hi = max * f, preferred = Math.max(lo, Math.min(hi, saved * f));
  if (!(total > 0)) return Math.round(preferred);
  const available = Math.max(0, total - rail);
  // Preserve the stock page reserve when it fits. On very small/expanded
  // windows share the remainder; never give every remaining pixel to Dexi.
  const page = Math.min(176, available * .43);
  const cap = total > 650 && total <= 1100 ? Math.max(lo, total * .52) : preferred;
  return Math.round(Math.min(preferred, cap, Math.max(0, available - page)));
}
function decorateHtml(html, value) {
  return html.replace(/<html(?=[\s>])/i, tag => tag + ' data-ui-zoom="' + level(value) + '"');
}
function suggestionHeight(zoom, rows, remaining, width) {
  const f = scale(zoom);
  const height = Math.max(0, Math.min(Math.round((36 * rows + 12) * f), remaining));
  return height < Math.round(48 * f) || width < Math.round(90 * f) ? 0 : height;
}
module.exports = { suggestionHeight, decorateHtml, FACTORS, DEFAULT_LEVEL, validLevel, level, scale, fromSettings, assistantSavedWidth, assistantWidth };
