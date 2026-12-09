#!/usr/bin/env bash
# Hosted runner only: install into an isolated home, start the real new
# wizard with --update, and observe the exact replacement browser relaunch.
set -euo pipefail
[[ "${CI:-}" == true && -n "${RUNNER_TEMP:-}" && $# == 2 ]]
setup=$(realpath "$1")
new_image=$(realpath "$2")
root=$(mktemp -d "$RUNNER_TEMP/dexerion-upgrade.XXXXXXXX")
export HOME="$root/home" XDG_CACHE_HOME="$root/cache" XDG_CONFIG_HOME="$root/home/.config" XDG_DATA_HOME="$root/home/.local/share"
export XDG_RUNTIME_DIR="$root/run"
mkdir -m 700 -p "$HOME" "$XDG_RUNTIME_DIR" "$XDG_CONFIG_HOME"
# Fixture represents an old installation at a non-default path with its real
# marker and a sentinel profile. Its fake old image must be replaced, never run.
dest="$HOME/Custom install/Dexerion"
mkdir -p "$dest" "$XDG_CONFIG_HOME/Dexerion"
printf 'Dexerion package installer v1\n' > "$dest/.dexerion-setup"
printf 'old image\n' > "$dest/Dexerion.AppImage"
printf 'do not replace\n' > "$XDG_CONFIG_HOME/Dexerion/profile-sentinel"
chmod 755 "$dest/Dexerion.AppImage"
# Parent already exited by the time extraction finishes, as on a real upgrade.
sleep 1 & parent=$!
wait "$parent"
image="$dest/Dexerion.AppImage"
"$setup" --update "$parent" "$image" >"$root/upgrade.log" 2>&1 & setup_pid=$!
# This check runs on its own Xvfb display. An Electron process can be
# non-dumpable in a correctly sandboxed launch, so /proc's exe and
# environment are not reliable primary evidence of the window appearing.
openbox --sm-disable >"$root/openbox.log" 2>&1 &
wm=$!
trap 'kill "$wm" 2>/dev/null || true; if kill -0 "$setup_pid" 2>/dev/null; then kill "$setup_pid" 2>/dev/null || true; fi' EXIT
success=false
for ((i=0; i<95; i++)); do
  if ! kill -0 "$setup_pid" 2>/dev/null; then wait "$setup_pid" || { cat "$root/upgrade.log"; exit 1; }; fi
  # Match the actual browser on this display, not the updating wizard. The
  # exact installed bytes and profile are cross-checked before claiming success.
  while IFS= read -r wid; do
    pid=$(xdotool getwindowpid "$wid" 2>/dev/null) || continue
    [[ "$pid" =~ ^[1-9][0-9]*$ ]] || continue
    if IMAGE="$image" PID="$pid" node - <<'NODE'
const fs = require('node:fs');
const dir = '/proc/' + process.env.PID;
const args = fs.readFileSync(dir + '/cmdline', 'utf8').split('\0').filter(Boolean);
if (!args[0]?.endsWith('/dexerion-bin') || args.some(x => /^(--type=|--no-sandbox(?:=|$)|--disable-(?:namespace-sandbox|seccomp-filter-sandbox|setuid-sandbox)(?:=|$))/.test(x))) process.exit(1);
try {
  const env = fs.readFileSync(dir + '/environ', 'utf8').split('\0');
  if (!env.includes('HOME=' + process.env.HOME) || !env.includes('APPIMAGE=' + process.env.IMAGE)) process.exit(1);
} catch (error) {
  if (!['EACCES','EPERM'].includes(error.code)) throw error;
  console.log('Native browser window witnessed; Linux restricts reading its sandboxed environment.');
}
NODE
    then success=true; break; fi
  done < <(xdotool search --onlyvisible --name ' — Dexerion$' 2>/dev/null || true)
  [[ "$success" == true ]] && break
  sleep 1
done
[[ "$success" == true ]] || {
  cat "$root/upgrade.log"
  if cmp -s "$new_image" "$image"; then echo 'Updated AppImage bytes are present; no matching browser window was observed.'; fi
  echo 'Updated browser did not visibly relaunch on the isolated display.'
  exit 1
}
cmp "$new_image" "$image"
grep -qx 'do not replace' "$XDG_CONFIG_HOME/Dexerion/profile-sentinel"
[[ -f "$XDG_DATA_HOME/applications/com.dexerion.browser.desktop" ]]
echo 'Linux upgrade: exact AppImage replaced and visibly relaunched from custom path; sentinel preserved.'
