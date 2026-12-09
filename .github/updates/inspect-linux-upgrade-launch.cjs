'use strict';
// Verify an actual browser PID found by the disposable native smoke test.
// Only selected fixture identity is reported; never dump a process environment.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function inspect({cmdline, environ, home, image, asar, sameBuild}) {
  const args = cmdline.split('\0').filter(Boolean);
  const executable = args[0] || '';
  assert(path.isAbsolute(executable) && path.basename(executable) === 'dexerion-bin', 'Not the packaged browser executable');
  assert(!args.some(arg => /^(--type=|--no-sandbox(?:=|$)|--disable-(?:namespace-sandbox|seccomp-filter-sandbox|setuid-sandbox)(?:=|$))/.test(arg)), 'Not the sandboxed browser main process');
  if (environ !== null) {
    const fields = environ.split('\0');
    assert(fields.includes('HOME=' + home), 'Browser opened outside the isolated home');
    const images = fields.filter(field => field.startsWith('APPIMAGE='));
    assert(images.length === 0 || (images.length === 1 && images[0] === 'APPIMAGE=' + image), 'Browser reported a different installed image');
  }
  assert(sameBuild(asar, path.join(path.dirname(executable), 'resources', 'app.asar')), 'Visible browser did not contain the exact packaged archive');
}

if (require.main === module) {
  try {
    const [pid, image, asar] = process.argv.slice(2);
    assert(/^[1-9][0-9]*$/.test(pid) && path.isAbsolute(image) && path.isAbsolute(asar));
    const dir = '/proc/' + pid;
    let environ = null;
    try { environ = fs.readFileSync(dir + '/environ', 'utf8'); }
    catch (error) { if (!['EACCES', 'EPERM'].includes(error.code)) throw error; }
    inspect({
      cmdline: fs.readFileSync(dir + '/cmdline', 'utf8'), environ, image,
      home: process.env.HOME, asar,
      sameBuild: (declared, visible) => fs.readFileSync(declared).equals(fs.readFileSync(visible))
    });
    console.log('Native browser window verified against the exact packaged archive.');
  } catch (error) {
    // Use a closed set of reasons to avoid emitting host process paths.
    console.error(error.code === 'ERR_ASSERTION' ? error.message : 'Native process metadata not readable (' + (error.code || 'unknown') + ').');
    process.exitCode = 1;
  }
}
module.exports = {inspect};
