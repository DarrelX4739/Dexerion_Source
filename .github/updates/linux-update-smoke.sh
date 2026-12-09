#!/usr/bin/env bash
# Hosted runner only: install into an isolated home, start the real new
# wizard with --update, and observe the exact replacement browser relaunch.
set -euo pipefail
[[ "${CI:-}" == true && -n "${RUNNER_TEMP:-}" && $# == 3 && -n "${DISPLAY:-}" ]]
setup=$(realpath "$1")
new_image=$(realpath "$2")
new_asar=$(realpath "$3")
script_dir=$(cd -- "$(dirname -- "$0")" && pwd -P)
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
# Restore a deterministic, non-network tab from a disposable profile. Do not
# confuse a fresh tour, update wizard or unrelated X11 window with the browser.
printf '%s\n' '{"autoUpdate":false,"welcomeDaily":false,"onboardingDecision":"finished","restoreSession":true}' > "$XDG_CONFIG_HOME/Dexerion/settings.json"
nonce=${root##*.}
[[ "$nonce" =~ ^[A-Za-z0-9]{8}$ ]]
fixture_url="about:blank#branded-setup-$nonce"
expected_window="$fixture_url — Dexerion"
printf '{"windows":[{"accountId":"default","activeIndex":0,"tabs":[{"url":"%s","title":"Branded Setup smoke"}],"groups":[]}]}\n' \
  "$fixture_url" > "$XDG_CONFIG_HOME/Dexerion/tabs.json"
# Parent already exited by the time extraction finishes, as on a real upgrade.
sleep 1 & parent=$!
wait "$parent"
image="$dest/Dexerion.AppImage"
# Dedicated Xvfb display: start the window manager before Setup.
openbox --sm-disable >"$root/openbox.log" 2>&1 &
wm=$!
"$setup" --update "$parent" "$image" >"$root/upgrade.log" 2>&1 & setup_pid=$!
trap 'kill "$wm" 2>/dev/null || true; if kill -0 "$setup_pid" 2>/dev/null; then kill "$setup_pid" 2>/dev/null || true; fi' EXIT
success=false
for ((i=0; i<95; i++)); do
  if ! kill -0 "$setup_pid" 2>/dev/null; then wait "$setup_pid" || { cat "$root/upgrade.log"; exit 1; }; fi
  while IFS= read -r wid; do
    pid=$(xdotool getwindowpid "$wid" 2>/dev/null) || continue
    [[ "$pid" =~ ^[1-9][0-9]*$ ]] || continue
    title=$(xdotool getwindowname "$wid" 2>/dev/null) || continue
    [[ "$title" == "$expected_window" ]] || continue
    if node "$script_dir/inspect-linux-upgrade-launch.cjs" "$pid" "$image" "$new_asar" "$title" "$expected_window" >"$root/witness.log" 2>&1; then
      cat "$root/witness.log"
      success=true
      break
    fi
  done < <(timeout 3s xdotool search --onlyvisible --name '^(Dexerion|.* — Dexerion)$' 2>/dev/null || true)
  [[ "$success" == true ]] && break
  sleep 1
done
[[ "$success" == true ]] || {
  cat "$root/upgrade.log"
  [[ ! -f "$root/witness.log" ]] || tail -n 4 "$root/witness.log"
  echo 'Windows seen on the disposable display:'
  timeout 3s xdotool search --onlyvisible --name '.' getwindowname %@ 2>/dev/null | head -20 || true
  if cmp -s "$new_image" "$image"; then echo 'Updated AppImage bytes are present; no matching browser window was verified.'; fi
  echo 'Updated browser did not visibly relaunch on the isolated display.'
  exit 1
}
cmp "$new_image" "$image"
grep -qx 'do not replace' "$XDG_CONFIG_HOME/Dexerion/profile-sentinel"
[[ -f "$XDG_DATA_HOME/applications/com.dexerion.browser.desktop" ]]
echo 'Linux upgrade: exact AppImage replaced and visibly relaunched from custom path; sentinel preserved.'
