'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);

// Inspect the exact artifact before wrapping it in Setup or signing its
// update metadata. Executing the runtime's extract command does not start
// Dexerion. A builder upgrade that changes staging precedence must fail CI.
async function verify(appImage) {
  const image = path.resolve(appImage);
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dex-appimage-launcher-'));
  try {
    for (const name of ['AppRun', '*.desktop']) {
      await run(image, ['--appimage-extract', name], { cwd: tmp, timeout: 30000 });
    }
    const dir = path.join(tmp, 'squashfs-root');
    const launcher = path.join(dir, 'AppRun');
    const stat = await fs.lstat(launcher);
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o755 ||
        !(await fs.readFile(launcher)).equals(await fs.readFile(path.join(__dirname, 'appimage-launcher.sh')))) {
      throw Error('Packed AppRun does not match the checked-in sandbox-preserving launcher');
    }
    const names = (await fs.readdir(dir)).filter(name => name.endsWith('.desktop'));
    if (names.length !== 1) throw Error('Expected one root AppImage desktop entry');
    const desktop = await fs.readFile(path.join(dir, names[0]), 'utf8');
    const commands = desktop.split(/\r?\n/).filter(line => line.startsWith('Exec='));
    if (commands.length !== 1 || commands[0] !== 'Exec=AppRun %U') {
      throw Error('Packed AppImage desktop entry must invoke AppRun with no extra switches');
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

if (require.main === module) {
  if (process.argv.length !== 3) {
    console.error('Usage: node check-appimage-launcher.cjs <Dexerion.AppImage>');
    process.exitCode = 1;
  } else {
    verify(process.argv[2]).then(() => console.log('Verified packed AppRun and desktop entry.'), error => {
      console.error(error.message);
      process.exitCode = 1;
    });
  }
}
module.exports = { verify };
