#!/usr/bin/env bash
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${CI:-}" == true && "${GITHUB_REF:-}" == refs/heads/S1.0.1 &&
   "${GITHUB_EVENT_NAME:-}" == push && "${REHEARSAL_SOURCE:-}" =~ ^[a-f0-9]{40}$ &&
   "${GITHUB_SHA:-}" == "$REHEARSAL_SOURCE" && -n "${RUNNER_TEMP:-}" && -n "${GITHUB_WORKSPACE:-}" ]]
cd "$GITHUB_WORKSPACE"
[[ $(git rev-parse HEAD) == "$REHEARSAL_SOURCE" ]]
evidence="$RUNNER_TEMP/s101-packaging-evidence"
stage="$RUNNER_TEMP/s101-linux-package"
setup="$stage/Dexerion-Setup-Linux-x64.run"
engine='.github/packaging/linux-installer'

build() {
  [[ ! -e "$stage" ]]
  mkdir -- "$stage"
  node --test .github/packaging/linux-launcher.test.cjs "$engine/install.test.cjs"
  (
    cd code/build
    # Only the derived, untracked build config differs from release packaging.
    # No updater build identity, release token or production signature is read.
    node <<'NODE'
const path = require('node:path');
const fs = require('node:fs');
const config = require('./electron-builder.json');
config.directories = { ...config.directories, output: process.env.RUNNER_TEMP + '/s101-linux-package/builder' };
config.extraMetadata = { ...config.extraMetadata, author: 'Dexerion' };
config.linux = {
  target: ['AppImage'], artifactName: 'Dexerion-${version}-${arch}.${ext}',
  icon: '../code/assets/logo.png', category: 'Network', executableName: 'dexerion',
  desktop: { entry: { StartupWMClass: 'Dexerion' } },
};
config.afterPack = path.resolve('../../.github/packaging/after-pack.cjs');
fs.writeFileSync(path.join(process.env.RUNNER_TEMP, 's101-linux-package/electron-builder.rehearsal.json'), JSON.stringify(config));
NODE
    npx --no-install electron-builder --linux AppImage --x64 --config "$stage/electron-builder.rehearsal.json" --publish never
  )
  shopt -s nullglob
  local payloads=( "$stage"/builder/*.AppImage )
  [[ ${#payloads[@]} -eq 1 ]]
  node .github/packaging/check-appimage-launcher.cjs "${payloads[0]}"
  node "$engine/build.cjs" --runtime "$stage/builder/linux-unpacked" --payload "${payloads[0]}" \
    --logo code/code/assets/logo.png --output "$setup"
  chmod +x -- "$setup"
  "$setup" --verify
  xvfb-run -a -s '-screen 0 1280x900x24' "$setup" --smoke-test
  # Create the receipt from exact binary files. Keep only hashes, not binaries.
  cp -- "${payloads[0]}" "$stage/browser.AppImage"
  (
    cd "$stage"
    sha256sum Dexerion-Setup-Linux-x64.run browser.AppImage > "$evidence/installer.sha256"
    sha256sum --check "$evidence/installer.sha256"
  )
  SHA_ASAR=$(sha256sum "$stage/builder/linux-unpacked/resources/app.asar" | cut -d' ' -f1) node - <<'NODE' > "$evidence/build-provenance.json"
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const appRequire = require('node:module').createRequire(path.resolve('code/build/package.json'));
const { extractFile } = appRequire('@electron/asar');
const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const stage = process.env.RUNNER_TEMP + '/s101-linux-package/';
const lock = require('./code/build/package-lock.json');
const archive = stage + 'builder/linux-unpacked/resources/app.asar';
const checkedApplicationFiles = {};
for (const item of ['main.js', 'preload.js', 'src/main/profile.js', 'src/main/browser.js', 'src/renderer/shell.css', 'assets/page-theme.css']) {
  const packed = extractFile(archive, item);
  if (!packed.equals(fs.readFileSync('code/code/' + item))) throw Error('Packaged source mismatch: ' + item);
  checkedApplicationFiles[item] = crypto.createHash('sha256').update(packed).digest('hex');
}
console.log(JSON.stringify({ platform: 'linux-x64', sourceCommit: process.env.REHEARSAL_SOURCE, toolingCommit: process.env.REHEARSAL_SOURCE,
  unsignedPreview: true, node: process.version, electron: lock.packages['node_modules/electron'].version,
  electronBuilder: lock.packages['node_modules/electron-builder'].version,
  appAsarSha256: process.env.SHA_ASAR, artifactSha256: digest(stage + 'Dexerion-Setup-Linux-x64.run'),
  appImageSha256: digest(stage + 'browser.AppImage'),
  lockSha256: digest('code/build/package-lock.json'), checkedApplicationFiles }, null, 2));
NODE
  git diff --exit-code
}
exercise() {
  [[ -n "${DISPLAY:-}" ]]
  local root
  root=$(mktemp -d -- "$RUNNER_TEMP/s101-linux-install.XXXXXXXX")
  export HOME="$root/home" XDG_CONFIG_HOME="$root/home/.config" XDG_DATA_HOME="$root/home/.local/share"
  export XDG_RUNTIME_DIR="$root/runtime" XDG_CACHE_HOME="$root/cache"
  export DEX_AI_TEST=1
  mkdir -m 700 -- "$HOME" "$XDG_RUNTIME_DIR"
  local profile="$XDG_CONFIG_HOME/Dexerion"
  local target="$HOME/.local/opt/Dexerion"
  local image="$target/Dexerion.AppImage"
  [[ ! -e "$target" && ! -e "$profile" ]]
  mkdir -p -- "$profile"
  printf '%s\n' '{"autoUpdate":false,"restoreSession":true,"welcomeDaily":false}' > "$profile/settings.json"
  openbox --sm-disable >"$evidence/window-manager.log" 2>&1 &
  local wm=$!
  # Bind only our known PID values while the function locals still exist.
  trap "kill $wm 2>/dev/null || true" EXIT
  for ((n=0;n<30;n++)); do
    if xprop -root _NET_SUPPORTING_WM_CHECK | grep -q 'window id # 0x'; then break; fi
    sleep 0.25
  done
  xprop -root _NET_SUPPORTING_WM_CHECK | grep 'window id # 0x'
  "$setup" >"$evidence/installer-run.log" 2>&1 &
  local wizard=$!
  trap "kill $wizard $wm 2>/dev/null || true" EXIT
  local win
  win=$(timeout 90s xdotool search --sync --onlyvisible --name '^Dexerion Setup$' | head -1)
  xdotool windowactivate --sync "$win"
  sleep 1
  import -window "$win" "$evidence/setup-welcome.png"
  # Existing real Setup flow: Continue and install to the exact default folder.
  xdotool key --clearmodifiers Return
  sleep 1
  import -window "$win" "$evidence/setup-options.png"
  xdotool key --clearmodifiers Return
  for ((n=0;n<120;n++)); do
    if [[ -x "$image" ]] && cmp -s -- "$stage/browser.AppImage" "$image"; then break; fi
    kill -0 "$wizard"
    sleep 1
  done
  cmp -- "$stage/browser.AppImage" "$image"
  grep -qx 'Dexerion package installer v1' "$target/.dexerion-setup"
  grep -qx 'X-Dexerion-Setup=1' "$XDG_DATA_HOME/applications/com.dexerion.browser.desktop"
  # Wait for Setup to expose Ready after final integrity checks.
  sleep 3
  import -window "$win" "$evidence/setup-ready.png"
  xdotool key --clearmodifiers Return
  for ((n=0;n<40;n++)); do
    if ! kill -0 "$wizard" 2>/dev/null; then break; fi
    sleep 1
  done
  if kill -0 "$wizard" 2>/dev/null; then
    echo 'The branded installer did not exit after Finish.' >&2
    return 1
  fi
  wait "$wizard"
  trap "kill $wm 2>/dev/null || true" EXIT
  # Observe the branded Finish handoff, then close the first window so
  # Playwright can launch and restart the same installed app and profile.
  local browser
  browser=$(timeout 75s xdotool search --sync --onlyvisible --name ' — Dexerion$' | head -1)
  import -window "$browser" "$evidence/setup-finish-browser.png"
  xdotool windowactivate --sync "$browser"
  # The X server may retire the window before key-up. Only ignore that race
  # when our targeted window is already gone; later probes must still pass.
  if ! xdotool key Alt+F4 2>"$evidence/window-close.log" &&
      xdotool getwindowname "$browser" >/dev/null 2>&1; then
    echo 'Failed to send Close to the installed browser.' >&2
    return 1
  fi
  for ((n=0;n<40;n++)); do
    if ! xdotool search --onlyvisible --name ' — Dexerion$' >/dev/null; then break; fi
    sleep 1
  done
  if xdotool search --onlyvisible --name ' — Dexerion$' >/dev/null; then
    echo 'The installed browser window did not close for the restart check.' >&2
    return 1
  fi
  # The process writes the profile after its last window closes.
  sleep 4
  local expected
  expected=$(node -p 'require(process.argv[1]).appAsarSha256' "$evidence/build-provenance.json")
  node .github/s101-rehearsal/installed-app.cjs "$image" "$profile" "$expected" | tee "$evidence/browser-smoke.log"
}

case "${1:-}" in
  build) build ;;
  exercise) exercise ;;
  *) echo 'Usage: linux.sh build|exercise (hosted S1.0.1 push only)' >&2; exit 2 ;;
esac
