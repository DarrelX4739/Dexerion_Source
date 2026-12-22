'use strict';

// settings-finder.js expands fragment links on startup. Match only the
// initialized Settings document, never a link to another page with this hash.
module.exports = function settingsSection(id) {
  if (!/^[a-z][a-z-]*$/.test(id)) throw new TypeError('Invalid Settings section');
  return ['dexerion://settings','dexerion://settings/']
    .map(base => '.settings-links a[href="'+base+'#'+id+'"]')
    .join(', ');
};
