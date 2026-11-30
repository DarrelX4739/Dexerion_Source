#!/usr/bin/env bash
set -euo pipefail
dir=$(cd -- "$(dirname -- "$0")" && pwd)
node "$dir/hosted-ref.cjs"
[[ -n "${DISPLAY:-}" ]]
root=$(realpath "$1")
[[ "$root" == "$RUNNER_TEMP/"* ]]
export HOME="$root/home" XDG_CACHE_HOME="$root/cache"
export XDG_CONFIG_HOME="$HOME/.config" XDG_DATA_HOME="$HOME/.local/share" XDG_RUNTIME_DIR="$root/runtime"
mkdir -m 700 "$HOME" "$XDG_RUNTIME_DIR"
mkdir "$XDG_CONFIG_HOME"
profile="$XDG_CONFIG_HOME/Dexerion"
folder="$HOME/.local/opt/Dexerion"
image="$folder/Dexerion.AppImage"
a="$root/a/Dexerion-Setup-Linux-x64.run"
b="$root/b/Dexerion-Setup-Linux-x64.run"
c="$root/c/Dexerion-Setup-Linux-x64.run"
node "$dir/profile-fixture.cjs" seed "$profile"
openbox --sm-disable > "$root/openbox.log" 2>&1 &
wm=$!
trap 'kill "$wm" 2>/dev/null || true' EXIT

# Do not depend on /proc/<pid>/exe or environment being readable: some
# Chromium configurations deliberately make that metadata inaccessible.
# No other browser runs on this rehearsal's dedicated Xvfb display.
visible_window() {
  local w pid
  # XQueryTree can race a disappearing window. Do not select an XID unless
  # it still belongs to a live process; avoid a pipefail/SIGPIPE from head.
  while IFS= read -r w; do
    [[ "$w" =~ ^[1-9][0-9]*$ ]] || continue
    pid=$(xdotool getwindowpid "$w" 2>/dev/null) || continue
    if [[ "$pid" =~ ^[1-9][0-9]*$ ]] && kill -0 "$pid" 2>/dev/null; then
      printf '%s\n' "$w"
      return
    fi
  done < <(xdotool search --onlyvisible --name "$1" 2>/dev/null || true)
  return 1
}
browser_window() { visible_window ' — Dexerion$'; }
browser_pid() {
  local w
  w=$(browser_window) || return 1
  xdotool getwindowpid "$w" 2>/dev/null
}
inspect_launch() {
  local pid=${1:-}
  [[ -n "$pid" ]] || pid=$(browser_pid)
  [[ "$pid" =~ ^[0-9]+$ ]]
  PID="$pid" EXPECTED_APPIMAGE="$image" node - <<'NODE'
const assert=require('node:assert/strict'),fs=require('node:fs'),base='/proc/'+process.env.PID;
const args=fs.readFileSync(base+'/cmdline','utf8').split('\0').filter(Boolean);
const program=require('node:path').basename(args[0] || '') || '(empty)';
assert(args[0]?.endsWith('/dexerion-bin'), 'Expected the launched AppImage browser; PID '+process.env.PID+' reported argv[0] basename '+JSON.stringify(program));
assert(!args.some(arg=>/^(--no-sandbox|--disable-seccomp-filter-sandbox|--disable-namespace-sandbox|--disable-setuid-sandbox)(?:=|$)/.test(arg)),
  'Packaged browser started with a Chromium sandbox bypass');
assert(!args.some(arg=>arg.startsWith('--type=')), 'Expected the visible browser main process');
let actual;
try {
  const env = fs.readFileSync(base+'/environ','utf8');
  actual = env.split('\0').find(item=>item.startsWith('APPIMAGE='))?.slice('APPIMAGE='.length);
} catch(e) {
  if(!['EACCES','EPERM'].includes(e.code)) throw e;
}
if (actual) assert.equal(fs.realpathSync(actual), fs.realpathSync(process.env.EXPECTED_APPIMAGE));
console.log('Visible native browser launched without a Chromium sandbox bypass; Linux exposed APPIMAGE:', Boolean(actual));
NODE
}
read_clipboard() {
  timeout 2s xclip -selection clipboard -out 2>/dev/null
}
open_update_settings() {
  local target='dexerion://settings#auto-update' address
  timeout 2s xdotool windowactivate --sync "$1" key --clearmodifiers ctrl+l || return 1
  sleep 0.2
  xdotool type --clearmodifiers --delay 10 "$target" || return 1
  # Never submit a partial local URL into the default search engine.
  printf '' | xclip -selection clipboard -in || return 1
  xdotool key --clearmodifiers ctrl+a ctrl+c || return 1
  sleep 0.2
  address=$(read_clipboard) || return 1
  [[ "$address" == "$target" ]] || return 1
  xdotool key --clearmodifiers Return
}
verify_update_ui() {
  local window pid current expected label title geometry width height copied observation='no current browser window'
  window=${2:-}
  [[ -n "$window" ]] || window=$(browser_window) || return 1
  pid=$(xdotool getwindowpid "$window" 2>/dev/null) || return 1
  expected=$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1])).build' "$root/$1/update-build-info.json")
  label=$(node -p 'const i=JSON.parse(require("node:fs").readFileSync(process.argv[1])); "Dexerion S" + i.version' "$root/$1/update-build-info.json")
  # This calls the running packaged main process via real Settings, not the
  # protocol fixture. A disabled or wrong-version installation cannot pass.
  # Keep the original tab and do not click Check for updates.
  timeout 2s xdotool windowactivate --sync "$window" key --clearmodifiers ctrl+t || return 1
  for ((t=0;t<20;t++)); do
    sleep 1
    current=$(xdotool getwindowpid "$window" 2>/dev/null) || continue
    if [[ "$current" != "$pid" ]]; then
      echo "The browser window changed process while verifying $label."
      return 1
    fi
    title=$(xdotool getwindowname "$window" 2>/dev/null) || continue
    if [[ ! "$title" =~ ^Settings(\ —\ Dexerion)+$ ]]; then
      observation='Settings did not become the active tab'
      if [[ "$title" =~ ^New\ Tab(\ —\ Dexerion)+$ ]]; then
        observation='new tab ready; Settings navigation not observed'
        # Retry the same tab if the first native key sequence lost focus.
        if ((t % 4 == 0)); then
          open_update_settings "$window" || observation='local Settings address could not be confirmed'
        fi
      fi
      continue
    fi
    geometry=$(xdotool getwindowgeometry --shell "$window" 2>/dev/null) || continue
    width=$(sed -nE 's/^WIDTH=([0-9]+)$/\1/p' <<< "$geometry")
    height=$(sed -nE 's/^HEIGHT=([0-9]+)$/\1/p' <<< "$geometry")
    [[ "$width" =~ ^[0-9]+$ && "$height" =~ ^[0-9]+$ ]] && ((width > 320 && height > 300)) || continue
    # Focus a non-interactive page gutter, not a Settings input or toggle.
    printf '' | xclip -selection clipboard -in
    xdotool mousemove --window "$window" "$((width - 24))" "$((height / 2))" \
      click --clearmodifiers 1 key --clearmodifiers ctrl+a ctrl+c 2>/dev/null || continue
    sleep 0.2
    copied=$(read_clipboard) || continue
    observation='Settings active; no enrollment status copied'
    if grep -Fq "Installed: $label (build $expected)" <<< "$copied"; then
      [[ "$(xdotool getwindowpid "$window" 2>/dev/null)" == "$pid" ]] || continue
      xdotool key --clearmodifiers Escape ctrl+w || return 1
      echo "Real packaged Auto Update reports Installed: $label (build $expected)."
      return
    fi
    if grep -Fq 'Automatic updates aren’t available for this build.' <<< "$copied"; then
      echo 'Real packaged Auto Update reports that this installed build is ineligible.'
      return 1
    fi
    if grep -Fq 'Update settings are unavailable.' <<< "$copied"; then
      echo 'Real packaged Auto Update could not load its Settings state.'
      return 1
    fi
    if grep -Eq 'Installed: Dexerion S[0-9.]+ \(build [0-9]+\)' <<< "$copied"; then
      echo "Real packaged Auto Update reports a different installed version or build than $label (build $expected)."
      return 1
    fi
  done
  echo "Could not verify updater enrollment for $label in real Settings: $observation."
  return 1
}

wait_browser() {
  for ((t=0;t<40;t++)); do
    if browser_pid >/dev/null; then inspect_launch; return; fi
    sleep 1
  done
  echo 'Expected actual browser relaunch from the disposable AppImage.'
  if [[ -x "$image" ]]; then
    sha256sum "$image"
    # The native Setup deliberately detaches without logging child output.
    # Boot the exact installed bytes directly to distinguish a packaged boot
    # failure from a Setup handoff or a process-matching failure.
    timeout --signal=TERM --kill-after=5s 20s env APPIMAGE_EXTRACT_AND_RUN=1 "$image" >"$root/direct-browser.log" 2>&1 &
    local diag=$!
    sleep 12
    if browser_pid >/dev/null; then
      echo 'Direct launch found a live matching payload process.'
      inspect_launch || true
    else
      echo 'Direct launch did not match an installed browser process; visible windows:'
      xdotool search --onlyvisible --name 'Dexerion' getwindowname %@ || true
    fi
    wait "$diag" || true
    sed -n '1,80p' "$root/direct-browser.log"
    (cd "$root" && "$image" --appimage-extract AppRun && sed -n '1,150p' squashfs-root/AppRun) || true
  fi
  return 1
}
close_browser() {
  local pid
  pid=$(browser_pid)
  local windows
  windows=$(browser_window) || true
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
  local setup=$1 expected=$2 window deadline
  "$setup" > "$root/manual-setup.log" 2>&1 & local setup_pid=$!
  deadline=$((SECONDS + 90))
  # Retry window discovery within the original budget if XQueryTree sees a
  # transient window disappear while Openbox hands over focus.
  until window=$(visible_window '^Dexerion Setup$') &&
        timeout 2s xdotool windowactivate --sync "$window" 2>/dev/null; do
    if ((SECONDS >= deadline)) || ! kill -0 "$setup_pid" 2>/dev/null; then
      cat "$root/manual-setup.log"
      echo 'Could not find and focus the actual Dexerion Setup window.'
      kill "$setup_pid" 2>/dev/null || true
      return 1
    fi
    sleep 1
  done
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
  echo 'Manual Setup wrote the exact installed AppImage and closed; checking the actual browser handoff.'
  wait_browser
}
manual_install "$a" "$root/a/browser.AppImage"
verify_update_ui a
node "$dir/profile-fixture.cjs" verify "$profile"
close_browser
echo 'Clean install: actual Linux branded Setup launched build A.'

# Replay the native installer-spawn failure against the actual installed A.
# The Node inspector is bound to an ephemeral loopback port only on this
# disposable runner and is not used in ordinary or distributed launches.
rehearse_failed_handoff() {
  local pid next window port endpoint="" runtime_parent candidate="" last="" stable=0
  port=$(node -e 'const s=require("node:net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close();});')
  [[ "$port" =~ ^[1-9][0-9]{0,4}$ ]]
  APPIMAGE_EXTRACT_AND_RUN=1 DEXERION_INSTALLED_APPIMAGE="$image" \
    "$image" --inspect=127.0.0.1:"$port" --user-data-dir="$profile" >"$root/relaunch-extract.log" 2>"$root/relaunch-browser.log" &
  runtime_parent=$!
  wait_browser
  pid=$(browser_pid)
  for ((t=0;t<30;t++)); do
    endpoint=$(sed -nE 's/^Debugger listening on (ws:\/\/127\.0\.0\.1:[0-9]+\/[a-f0-9-]+)$/\1/p' "$root/relaunch-browser.log" | head -1)
    [[ -z "$endpoint" ]] || break
    sleep 1
  done
  [[ -n "$endpoint" ]] || { cat "$root/relaunch-browser.log"; return 1; }
  node "$dir/linux-relaunch.cjs" exercise "$endpoint" "$image" "$profile" "$root/relaunch-receipt"
  # Identify a fresh process only after the original AppImage runtime exits.
  # Keep the exact X window and PID together through inspection and Settings.
  window=""
  next=""
  for ((t=0;t<55;t++)); do
    if ! kill -0 "$runtime_parent" 2>/dev/null; then
      window=$(browser_window || true)
      next=""
      if [[ -n "$window" ]]; then next=$(xdotool getwindowpid "$window" 2>/dev/null || true); fi
      if [[ "$next" =~ ^[0-9]+$ && "$next" != "$pid" && -r "/proc/$next/stat" ]] && kill -0 "$next" 2>/dev/null; then
        candidate="$window:$next"
        if [[ "$candidate" == "$last" ]]; then stable=$((stable+1)); else last=$candidate; stable=1; fi
        if ((stable >= 3)); then break; fi
      else
        last=""
        stable=0
      fi
    fi
    sleep 1
  done
  if ((stable < 3)); then
    echo "Expected a stable new Linux window after AppImage runtime PID $runtime_parent ended; original browser PID $pid, last candidate ${candidate:-none}."
    cat "$root/relaunch-browser.log" "$root/relaunch-receipt"
    return 1
  fi
  wait "$runtime_parent" || true
  grep -Fxq "{\"pid\":$pid}" "$root/relaunch-receipt"
  grep -Fxq '{"message":"The updater could not open."}' "$root/relaunch-receipt"
  test "$(wc -l < "$root/relaunch-receipt")" -eq 2
  cmp "$root/a/browser.AppImage" "$image"
  test "$(xdotool getwindowpid "$window")" = "$next"
  # Electron can rewrite argv[0] to Dexerion after boot; the live process
  # remains the authority for its original executable and active flags.
  node "$dir/linux-relaunch.cjs" verify "$port" "$image" "$profile" "$next"
  verify_update_ui a "$window"
  node "$dir/profile-fixture.cjs" verify "$profile"
  close_browser
  echo 'Linux failed handoff: real launch rejection reopened the exact installed AppImage and same profile.'
}
rehearse_failed_handoff

node "$dir/exercise-update.cjs" seal "$root/keys" \
  "$b" "$root/b/update-build-info.json" "$root/b/sealed.json" \
  "$c" "$root/c/update-build-info.json" "$root/c/sealed.json"
apply_update() {
  local from=$1 to=$2 setup=$3
  node "$dir/exercise-update.cjs" exercise "$root/$to/sealed.json" "$setup" \
    "$root/$from/update-build-info.json" "$root/$to/update-build-info.json" "$image" "$root/controller-profile"
  wait_browser
  cmp "$root/$to/browser.AppImage" "$image"
  verify_update_ui "$to"
  node "$dir/profile-fixture.cjs" verify "$profile"
  close_browser
  echo "Staged Linux update $from → $to relaunched the exact replacement and retained the profile."
}
apply_update a b "$b"
apply_update b c "$c"
manual_install "$a" "$root/a/browser.AppImage"
verify_update_ui a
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
