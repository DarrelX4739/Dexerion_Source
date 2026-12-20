#!/usr/bin/env bash
set -euo pipefail
[[ "$EUID" != 0 && "$RUNNER_ENVIRONMENT" == github-hosted ]]
cd code/build
npm ci --include=dev --ignore-scripts --no-audit --no-fund
node <<'NODE'
const path = require('node:path');
const fs = require('node:fs');
const config = require('./electron-builder.json');
config.directories = { ...config.directories, output: 'dist' };
config.extraMetadata = { ...config.extraMetadata, author: 'Dexerion',
  homepage: 'https://github.com/' + process.env.GITHUB_REPOSITORY };
config.linux = {
  target: ['AppImage'],
  artifactName: 'Dexerion-${version}-${arch}.${ext}',
  icon: '../code/assets/logo.png',
  category: 'Network',
  executableName: 'dexerion',
  desktop: { entry: { StartupWMClass: 'Dexerion' } },
};
config.publish = null;
config.afterPack = path.resolve('../../.github/packaging/after-pack.cjs');
fs.writeFileSync(path.join(process.env.RUNNER_TEMP,'cold.json'), JSON.stringify(config, null, 2));
NODE
node node_modules/electron-builder/cli.js --linux AppImage --x64 --config "$RUNNER_TEMP/cold.json" --publish never
image=dist/Dexerion-1.0.0-x86_64.AppImage
node ../../.github/packaging/check-appimage-launcher.cjs "$image"
node ../../.github/packaging/linux-installer/build.cjs --runtime dist/linux-unpacked --payload "$image" \
  --output "$RUNNER_TEMP/Dexerion-QA-854d834.run" --arch x64
