// Test-only stand-in for Electron's keychain. The random key exists only in
// the test process; no production module imports this fixture.
'use strict';
const crypto = require('node:crypto');
function syntheticKeyring() {
  const key = crypto.randomBytes(32);
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString(text) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]);
    },
    decryptString(buf) {
      const cipher = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
      cipher.setAuthTag(buf.subarray(12, 28));
      return Buffer.concat([cipher.update(buf.subarray(28)), cipher.final()]).toString('utf8');
    },
  };
}
module.exports = { syntheticKeyring };
