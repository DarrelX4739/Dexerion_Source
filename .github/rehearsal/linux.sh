#!/usr/bin/env bash
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${GITHUB_REF:-}" == refs/heads/mock && -n "${DISPLAY:-}" ]]
root=$(realpath "$1")
[[ "$root" == "$RUNNER_TEMP/"* ]]
dir=$(cd -- "$(dirname -- "$0")" && pwd)
export HOME="$root/home" XDG_CACHE_HOME="$root/cache"
export XDG_CONFIG_HOME="$HOME/.config" XDG_DATA_HOME="$HOME/.local/share" XDG_RUNTIME_DIR="$root/runtime"
mkdir -m 700 "$HOME" "$XDG_RUNTIME_DIR"
mkdir "$XDG_CONFIG_HOME"
profile="$XDG_CONFIG_HOME/Dexerion"
folder="$HOME/.local/opt/Dexerion"
image="$folder/Dexerion.AppImage"
a="$root/a/Dexerion-Setup-Linux-x64.run"
b="$root/b/Dexerion-Setup-Linux-x64.run"
node "$dir/profile-fixture.cjs" seed "$profile"
openbox --sm-disable > "$root/openbox.log" 2>&1 &
wm=$!
trap 'kill "$wm" 2>/dev/null || true' EXIT

browser_pid() {
  FIXTURE_IMAGE="$image" node - <<'NODE'
const fs=require('node:fs');
for(const id of fs.readdirSync('/proc').filter(n=>/^\d+$/.test(n))){
  try {
    const env=fs.readFileSync('/proc/'+id+'/environ','utf8').split('\0');
    if(env.includes('HOME='+process.env.HOME) && env.includes('APPIMAGE='+process.env.FIXTURE_IMAGE) &&
       fs.readlinkSync('/proc/'+id+'/exe').endsWith('/dexerion-bin') &&
       !fs.readFileSync('/proc/'+id+'/cmdline','utf8').includes('--type=')){
      console.log(id);process.exit(0);
    }
  }catch{}
}
process.exit(1);
NODE
}
wait_browser() {
  for ((t=0;t<180;t++)); do
    if browser_pid >/dev/null; then return; fi
    sleep 1
  done
  echo 'Expected actual browser relaunch from the disposable AppImage.'
  return 1
}
close_browser() {
  local pid
  pid=$(browser_pid)
  local windows
  windows=$(xdotool search --onlyvisible --pid "$pid") || true
  if [[ -n "$windows" ]]; then
    local last
    last=$(tail -1 <<< "$windows")
    xdotool windowactivate --sync "$last" key Alt+F4
    for ((t=0;t<20;t++)); do if ! browser_pid >/dev/null; then return; fi; sleep 1; done
  fi
  kill -TERM "$pid"
  for ((t=0;t<20;t++)); do if ! browser_pid >/dev/null; then return; fi; sleep 1; done
  return 1
}
manual_install() {
  local setup=$1 expected=$2 window
  "$setup" > "$root/manual-setup.log" 2>&1 & local setup_pid=$!
  if ! window=$(timeout 90s xdotool search --sync --onlyvisible --name '^Dexerion Setup$' | head -1); then
    cat "$root/manual-setup.log"; kill "$setup_pid" 2>/dev/null || true; return 1
  fi
  xdotool windowactivate --sync "$window"
  # Focus is intentionally on the primary button at Welcome, Options, and Ready.
  sleep 1
  xdotool key --clearmodifiers Return; sleep 1
  xdotool key --clearmodifiers Return; sleep 1
  xdotool key --clearmodifiers Return
  for ((t=0;t<120;t++)); do
    if [[ -f "$image" ]] && cmp -s "$expected" "$image"; then break; fi
    sleep 1
  done
  if ! cmp "$expected" "$image"; then cat "$root/manual-setup.log"; kill "$setup_pid" 2>/dev/null || true; return 1; fi
  sleep 2
  xdotool key --clearmodifiers Return
  wait "$setup_pid"
  wait_browser
}
manual_install "$a" "$root/a/browser.AppImage"
node "$dir/profile-fixture.cjs" verify "$profile"
close_browser
echo 'Clean install: actual Linux branded Setup launched build A.'
node "$dir/exercise-update.cjs" exercise "$root/keys" "$b" "$root/a/update-build-info.json" "$root/b/update-build-info.json" "$image" "$root/controller-profile"
wait_browser
cmp "$root/b/browser.AppImage" "$image"
node "$dir/profile-fixture.cjs" verify "$profile"
close_browser
echo 'Staged A-to-B Linux update relaunched the exact build B with the profile intact.'
manual_install "$a" "$root/a/browser.AppImage"
node "$dir/profile-fixture.cjs" verify "$profile"
close_browser
echo 'Recovery: reinstalling the known build A preserved the profile.'
grep -qx 'Dexerion package installer v1' "$folder/.dexerion-setup"
desktop="$XDG_DATA_HOME/applications/com.dexerion.browser.desktop"
grep -qx 'X-Dexerion-Setup=1' "$desktop"
rm -- "$image" "$folder/.dexerion-setup" "$folder/Dexerion.png" "$desktop"
rmdir "$folder"
node "$dir/profile-fixture.cjs" verify "$profile"
echo 'Documented Linux uninstall removed only Setup-owned files and preserved the profile.'
