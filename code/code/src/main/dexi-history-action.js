'use strict';

const history = "(?:(?:my|the|this profile's) )?(?:(?:browsing|browser|dexerion) )?history";
const verb = '(?:clear|delete|erase|wipe|remove)';
const clearHistory = new RegExp('^(?:' +
  verb + ' (?:all (?:of )?)?' + history + '(?: completely)?|' +
  verb + ' (?:everything|all (?:entries|visits|pages)) (?:from|in) ' + history + '|' +
  '(?:go (?:in|into|to)|open) ' + history + ' and ' + verb + ' (?:everything|it(?: all)?|all (?:of )?it)' +
  ')$');

// This is an explicit typed request, never an interpretation of model output,
// a bare "clear everything", or a request to manage cookies or conversations.
function parseHistoryClear(raw) {
  if (typeof raw !== 'string' || raw.length > 220 ||
      /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(raw)) return false;
  const t = raw.trim().toLowerCase().replace(/ +/g, ' ')
    .replace(/^(?:ok(?:ay)?[,.]? )?/, '')
    .replace(/^(?:(?:(?:can|could|would) you(?: please)?|please|dexi,?) ){0,3}/, '')
    .replace(/(?:,? please)?[?!.]?$/, '').trim();
  return clearHistory.test(t);
}

const consentCopy = Object.freeze({
  label: 'Clear browsing history', what: 'Clear all browsing history?',
  desc: 'Permanently removes visited pages and top sites from this Dexerion profile on this device. It keeps bookmarks, cookies, passwords, open tabs and Dexi chats.',
  why: '', yes: 'Clear history', no: 'Keep history',
});
const done = text => ({ok:true, model:'dexi-local', text});
const failed = error => ({ok:false, error});

// The caller consumes the message once and binds live() to the submitting
// window, frame, account, chat, message and request. Recheck after the card.
async function runHistoryClear({live, confirm, clear}) {
  if (!live()) return failed('This history request expired. No history was cleared.');
  try {
    if (await confirm(consentCopy) !== true) return done('Browsing history was not cleared.');
    if (!live()) return failed('This history request expired. No history was cleared.');
    const result = clear();
    if (result?.ok === true) return done('Cleared browsing history and top sites for this Dexerion profile.');
    if (result?.partial === true) return failed('Visited pages were cleared, but top sites could not be cleared. You can try again.');
    return failed('Could not clear this profile’s browsing history. No history was changed.');
  } catch {
    return failed('Could not complete the history request.');
  }
}

module.exports = {parseHistoryClear, runHistoryClear};
