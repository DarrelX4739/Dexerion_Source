'use strict';
// Verify an actual browser PID found by the disposable native smoke test.
// Only selected fixture identity is reported; never dump a process environment.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function inspect({cmdline, environ, configHome, image, asar, title, expectedTitle, sameBuild}) {
  assert(/^about:blank#branded-setup-[A-Za-z0-9]{8} — Dexerion$/.test(expectedTitle) && title === expectedTitle,
    'Browser did not restore the unique disposable profile tab');
  const args = cmdline.split('\0').filter(Boolean);
  const executable = args[0] || '';
  assert(path.isAbsolute(executable) && path.basename(executable) === 'dexerion-bin', 'Not the packaged browser executable');
  assert(!args.some(arg => /^(--type=|--no-sandbox(?:=|$)|--disable-(?:namespace-sandbox|seccomp-filter-sandbox|setuid-sandbox)(?:=|$))/.test(arg)), 'Not the sandboxed browser main process');
  if (environ !== null) {
    const fields = environ.split('\0');
    // APPIMAGE and XDG_CONFIG_HOME are corroboration when exposed. HOME
    // may be rewritten by the runtime and is not the browser profile path.
    const configs = fields.filter(field => field.startsWith('XDG_CONFIG_HOME='));
    assert(configs.length === 0 || (configs.length === 1 && configs[0] === 'XDG_CONFIG_HOME=' + configHome),
      'Browser reported a different profile root');
    const images = fields.filter(field => field.startsWith('APPIMAGE='));
    assert(images.length === 0 || (images.length === 1 && images[0] === 'APPIMAGE=' + image), 'Browser reported a different installed image');
  }
  assert(sameBuild(asar, path.join(path.dirname(executable), 'resources', 'app.asar')), 'Visible browser did not contain the exact packaged archive');
}

if (require.main === module) {
  try {
    const [pid, image, asar, title, expectedTitle] = process.argv.slice(2);
    assert(/^[1-9][0-9]*$/.test(pid) && path.isAbsolute(image) && path.isAbsolute(asar));
    const dir = '/proc/' + pid;
    let environ = null;
    try { environ = fs.readFileSync(dir + '/environ', 'utf8'); }
    catch (error) { if (!['EACCES', 'EPERM'].includes(error.code)) throw error; }
    inspect({
      cmdline: fs.readFileSync(dir + '/cmdline', 'utf8'), environ, image,
      configHome: process.env.XDG_CONFIG_HOME, asar, title, expectedTitle,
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
