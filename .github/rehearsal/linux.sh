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
browser_window() {
  xdotool search --onlyvisible --name ' — Dexerion$' 2>/dev/null | head -1
}
browser_pid() {
  local w
  w=$(browser_window) || return 1
  [[ -n "$w" ]] && xdotool getwindowpid "$w"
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
verify_update_ui() {
  local window expected label
  window=${2:-}
  [[ -n "$window" ]] || window=$(browser_window)
  expected=$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1])).build' "$root/$1/update-build-info.json")
  label=$(node -p 'const i=JSON.parse(require("node:fs").readFileSync(process.argv[1])); "Dexerion S" + i.version' "$root/$1/update-build-info.json")
  # This calls the running packaged main process via real Settings, not the
  # protocol fixture. A disabled or wrong-version installation cannot pass.
  # Keep the original tab and do not click Check for updates.
  xdotool windowactivate --sync "$window" key --clearmodifiers ctrl+t
  sleep 1
  xdotool key --clearmodifiers ctrl+l
  xdotool type --clearmodifiers 'dexerion://settings?section=auto-update'
  xdotool key Return
  for ((t=0;t<20;t++)); do
    sleep 1
    printf '' | xclip -selection clipboard -in
    xdotool mousemove --window "$window" 650 250 click 1 key --clearmodifiers ctrl+a ctrl+c
    sleep 0.2
    local copied
    copied=$(timeout 2s xclip -selection clipboard -out 2>/dev/null) || true
    if grep -Fq "Installed: $label (build $expected)" <<< "$copied"; then
      echo "Real packaged Auto Update reports Installed: $label (build $expected)."
      xdotool key --clearmodifiers Escape ctrl+w
      return
    fi
    if grep -Fq 'Automatic updates aren’t available for this build.' <<< "$copied"; then
      echo 'Real packaged Auto Update reports that this installed build is ineligible.'
      return 1
    fi
  done
  echo "Could not verify updater enrollment for $label in real Settings."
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
  local pid='' window='' next='' t
  # Openbox can replace or drop an X11 window between search, PID lookup
  # and activation while Chromium is shutting down. Re-resolve on BadWindow
  # rather than failing the whole install/update rehearsal at that race.
  for ((t=0;t<12;t++)); do
    window=$(browser_window) || window=''
    if [[ -z "$window" ]]; then
      sleep 0.25
      if ! browser_window >/dev/null; then return 0; fi
      continue
    fi
    next=$(xdotool getwindowpid "$window" 2>/dev/null) || continue
    [[ "$next" =~ ^[0-9]+$ ]] || continue
    pid=$next
    if timeout 3s xdotool windowactivate --sync "$window" key --clearmodifiers Alt+F4 2>/dev/null; then break; fi
    sleep 0.25
  done
  for ((t=0;t<20;t++)); do if ! browser_window >/dev/null; then return 0; fi; sleep 1; done
  # Fallback is limited to the current browser on the dedicated test display.
  # Do not signal a stale PID obtained before X11 changed its active window.
  next=$(browser_pid 2>/dev/null) || return 1
  [[ -n "$pid" && "$next" == "$pid" ]] || return 1
  kill -TERM "$pid" || return 1
  for ((t=0;t<20;t++)); do if ! browser_window >/dev/null; then return 0; fi; sleep 1; done
  return 1
}
notice_window() {
  local pid=$1 parent=$2 window props relation native_pid
  # Xdotool's one-byte wildcard does not reliably match the typographic
  # apostrophe. Match the exact UTF-8 title, then independently verify owner.
  while IFS= read -r window; do
    [[ "$(xdotool getwindowname "$window" 2>/dev/null)" == 'What’s New' ]] || continue
    props=$(xprop -id "$window" _NET_WM_PID WM_TRANSIENT_FOR 2>/dev/null) || continue
    relation=$(sed -n 's/^WM_TRANSIENT_FOR.*# 0x\([0-9a-fA-F]*\).*$/\1/p' <<< "$props")
    native_pid=$(sed -n 's/^_NET_WM_PID.* = \([0-9]*\).*$/\1/p' <<< "$props")
    if [[ "$native_pid" == "$pid" ]] || [[ "$relation" =~ ^[0-9a-fA-F]+$ && "$((16#$relation))" == "$parent" ]]; then
      printf '%s\n' "$window"
      return
    fi
  done < <(xdotool search --onlyvisible --name 'New$' 2>/dev/null || true)
  return 1
}
notice_disk_version() {
  node -e '
    const fs=require("node:fs");
    try { process.stdout.write(JSON.parse(fs.readFileSync(process.argv[1],"utf8")).whatsNewSeenVersion || ""); }
    catch (e) { if (e.code !== "ENOENT") throw e; }
  ' "$1/settings.json"
}
notice_build_version() {
  node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1])).version' "$root/$1/update-build-info.json"
}
verify_release_notice() {
  local expected=$1 mode=$2 dirpath=${3:-$profile} pid parent dialog t
  parent=$(browser_window)
  pid=$(xdotool getwindowpid "$parent")
  # If opening in the background initially, focus the actual browser first.
  # A dialog that already exists retains focus and is not obscured.
  if ! notice_window "$pid" "$parent" >/dev/null; then
    xdotool windowactivate --sync "$parent"
  fi
  if [[ "$mode" == show ]]; then
    for ((t=0;t<30;t++)); do
      dialog=$(notice_window "$pid" "$parent") || true
      if [[ -n "$dialog" ]]; then break; fi
      sleep 0.5
    done
    if [[ -z "$dialog" ]]; then
      echo "Missing native What's New for $expected; expected browser PID=$pid and display window=$parent, saved S$(notice_disk_version "$dirpath")."
      xdotool search --onlyvisible --name '.*' getwindowname %@ || true
      return 1
    fi
    [[ "$(notice_disk_version "$dirpath")" != "$expected" ]]
    # Real OS keyboard input dismisses the owned native dialog. Escape is
    # the native cancelId, the same harmless action as Got it.
    xdotool windowactivate --sync "$dialog" key --clearmodifiers Escape
    for ((t=0;t<20;t++)); do
      if ! notice_window "$pid" "$parent" >/dev/null && [[ "$(notice_disk_version "$dirpath")" == "$expected" ]]; then
        echo "Dismissed native What's New for S$expected; version persisted."
        return
      fi
      sleep 0.25
    done
    echo "Native What's New did not close or persist S$expected."; return 1
  fi
  for ((t=0;t<10;t++)); do
    if notice_window "$pid" "$parent" >/dev/null; then
      echo "Unexpected native What's New during $mode."; return 1
    fi
    sleep 0.3
  done
  [[ "$(notice_disk_version "$dirpath")" == "$expected" ]]
  echo "No repeated native What's New during $mode; retained '$expected'."
}
launch_installed() {
  APPIMAGE_EXTRACT_AND_RUN=1 DEXERION_INSTALLED_APPIMAGE="$image" \
    "$image" "$@" >"$root/notice-browser.log" 2>&1 &
  wait_browser
}
setup_window() {
  local setup_pid=$1 window owner parent
  # A native window can disappear during X11 tree enumeration. Treat lookup
  # as a snapshot, and only use a window owned by this invocation's runtime.
  while IFS= read -r window; do
    [[ "$window" =~ ^[0-9]+$ ]] || continue
    owner=$(xdotool getwindowpid "$window" 2>/dev/null) || continue
    [[ "$owner" =~ ^[0-9]+$ ]] || continue
    parent=$(awk '$1 == "PPid:" {print $2; exit}' "/proc/$owner/status" 2>/dev/null) || continue
    [[ "$owner" == "$setup_pid" || "$parent" == "$setup_pid" ]] || continue
    [[ "$(xdotool getwindowname "$window" 2>/dev/null)" == 'Dexerion Setup' ]] || continue
    printf '%s %s\n' "$window" "$owner"
    return
  done < <(timeout 3s xdotool search --onlyvisible --name '^Dexerion Setup$' 2>/dev/null || true)
  return 1
}
setup_return() {
  local setup_pid=$1 phase=$2 window owner candidate deadline=$((SECONDS + 60))
  # Do not send a global Return after Setup has closed and the browser has
  # taken focus: it can acknowledge What's New before the test observes it.
  while ((SECONDS < deadline)); do
    kill -0 "$setup_pid" 2>/dev/null || return 1
    if candidate=$(setup_window "$setup_pid"); then
      read -r window owner <<< "$candidate"
      if timeout 2s xdotool windowactivate --sync "$window" 2>/dev/null &&
         [[ "$(xdotool getactivewindow 2>/dev/null)" == "$window" &&
            "$(setup_window "$setup_pid")" == "$candidate" ]]; then
        # Never retry input itself: Return may already have advanced the UI.
        xdotool key --clearmodifiers Return
        return
      fi
    fi
    sleep 0.25
  done
  echo "Timed out waiting for the owned Dexerion Setup window at $phase." >&2
  return 1
}
manual_install() {
  local setup=$1 expected=$2 t
  "$setup" > "$root/manual-setup.log" 2>&1 & local setup_pid=$!
  if ! setup_return "$setup_pid" Welcome; then
    cat "$root/manual-setup.log"; kill "$setup_pid" 2>/dev/null || true; return 1
  fi
  # Focus is intentionally on the primary button at Welcome, Options, and Ready.
  sleep 1
  setup_return "$setup_pid" Options
  for ((t=0;t<120;t++)); do
    if [[ -f "$image" ]] && cmp -s "$expected" "$image"; then break; fi
    sleep 1
  done
  if ! cmp "$expected" "$image"; then cat "$root/manual-setup.log"; kill "$setup_pid" 2>/dev/null || true; return 1; fi
  sleep 2
  setup_return "$setup_pid" Finish
  wait "$setup_pid"
  echo 'Manual Setup wrote the exact installed AppImage and closed; checking the actual browser handoff.'
  wait_browser
}
manual_install "$a" "$root/a/browser.AppImage"
verify_release_notice "$(notice_build_version a)" show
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
  verify_release_notice "$(notice_build_version "$to")" show
  verify_update_ui "$to"
  node "$dir/profile-fixture.cjs" verify "$profile"
  close_browser
  echo "Staged Linux update $from → $to relaunched the exact replacement and retained the profile."
}
apply_update a b "$b"
apply_update b c "$c"
launch_installed
verify_release_notice "$(notice_build_version c)" same-version-restart
close_browser
manual_install "$a" "$root/a/browser.AppImage"
verify_release_notice "$(notice_build_version c)" recovery-downgrade
verify_update_ui a
node "$dir/profile-fixture.cjs" verify "$profile"
close_browser
echo 'Recovery: reinstalling the known build A preserved the profile.'
link_profile="$root/notice-link-profile"
mkdir "$link_profile"
printf '%s\n' '{"autoUpdate":false,"welcomeDaily":true}' > "$link_profile/settings.json"
printf '%s\n' '<title>Release notice deep link fixture</title><p>Local synthetic content</p>' > "$root/notice-link.html"
launch_installed "--user-data-dir=$link_profile" "$root/notice-link.html"
for ((t=0;t<20;t++)); do
  if xdotool search --all --onlyvisible --pid "$(browser_pid)" --name '^Release notice deep link fixture — Dexerion$' >/dev/null; then break; fi
  sleep 0.3
done
((t < 20)) || { echo "Packaged browser did not keep the explicit local destination in front."; exit 1; }
verify_release_notice '' deep-link "$link_profile"
close_browser
grep -qx 'Dexerion package installer v1' "$folder/.dexerion-setup"
desktop="$XDG_DATA_HOME/applications/com.dexerion.browser.desktop"
grep -qx 'X-Dexerion-Setup=1' "$desktop"
if [[ "${DEX_VERIFY_INSTALLED_DESKTOP_LINKS:-}" == true ]]; then
  # Reuse the entry exactly as Setup registered it. Run the diagnostic on a
  # fresh display/session and profile, outside the required update assertions.
  echo '[installed-desktop-link] begin'
  if timeout --signal=TERM --kill-after=5s 80s \
      xvfb-run -a -s '-screen 0 1280x900x24' dbus-run-session -- \
      env DEX_INSTALLED_LINK_RECEIPTS_ONLY=1 \
      node "$dir/../packaging/test-desktop-links.cjs" "$desktop"; then
    echo '[installed-desktop-link] observed pass'
  else
    code=$?
    echo "[installed-desktop-link] optional check did not pass (exit $code)"
  fi
fi
rm -- "$image" "$folder/.dexerion-setup" "$folder/Dexerion.png" "$desktop"
rmdir "$folder"
node "$dir/profile-fixture.cjs" verify "$profile"
echo 'Documented Linux uninstall removed only Setup-owned files and preserved the profile.'
