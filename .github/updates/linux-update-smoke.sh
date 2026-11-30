#!/usr/bin/env bash
# Hosted runner only: install into an isolated home, start the real new
# wizard with --update, and observe the exact replacement browser relaunch.
set -euo pipefail
[[ "${CI:-}" == true && -n "${RUNNER_TEMP:-}" && $# == 2 ]]
[[ -n "${DISPLAY:-}" ]]
command -v xdotool >/dev/null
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

# This uses a dedicated Xvfb instance. Reject unrelated pre-existing
# browser windows before trusting a PID reported by a new X window.
browser_windows() { xdotool search --onlyvisible --name ' — Dexerion$' 2>/dev/null || true; }
[[ -z "$(browser_windows)" ]]
(
  cd "$root"
  timeout 30s "$new_image" --appimage-extract resources/app.asar
) >"$root/expected-asar.log" 2>&1 || { cat "$root/expected-asar.log"; exit 1; }
expected_asar="$root/squashfs-root/resources/app.asar"
[[ -s "$expected_asar" ]]

# Parent already exited by the time extraction finishes, as on a real upgrade.
sleep 1 & parent=$!
wait "$parent"
image="$dest/Dexerion.AppImage"
"$setup" --update "$parent" "$image" >"$root/upgrade.log" 2>&1 & setup_pid=$!
trap 'if kill -0 "$setup_pid" 2>/dev/null; then kill "$setup_pid" 2>/dev/null || true; fi' EXIT
verify_browser() {
  PID="$1" IMAGE="$image" EXPECTED_ASAR="$expected_asar" node - <<'NODE'
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const proc = '/proc/' + process.env.PID;
function optional(read) {
  try { return read(); }
  catch (error) { if (!['EPERM', 'EACCES'].includes(error.code)) throw error; }
}
try {
  const [program, ...args] = fs.readFileSync(proc + '/cmdline', 'utf8').split('\0');
  assert(path.isAbsolute(program) && path.basename(program) === 'dexerion-bin', 'Visible PID is not the packaged browser');
  assert(!args.some(arg => arg.startsWith('--type=')), 'Visible PID is not the browser main process');
  assert(!args.some(arg => /^(--no-sandbox|--disable-seccomp-filter-sandbox|--disable-namespace-sandbox|--disable-setuid-sandbox)(?:=|$)/.test(arg)),
    'Packaged browser started with a Chromium sandbox bypass');
  const exe = optional(() => fs.readlinkSync(proc + '/exe'));
  if (exe) assert.equal(fs.realpathSync(exe), fs.realpathSync(program), 'Visible PID executable does not match its launch');
  const env = optional(() => fs.readFileSync(proc + '/environ', 'utf8').split('\0'));
  const appImage = env?.find(item => item.startsWith('APPIMAGE='))?.slice('APPIMAGE='.length);
  if (env) {
    assert(env.includes('HOME=' + process.env.HOME), 'Visible PID uses a different home');
    assert(appImage, 'Visible PID has no APPIMAGE identity in its readable environment');
    assert.equal(fs.realpathSync(appImage), fs.realpathSync(process.env.IMAGE), 'Visible PID launched a different AppImage');
  }
  // Chromium can make /proc/<pid>/exe and environ unreadable. The visible
  // main PID must still be running the exact application bytes on this
  // otherwise empty display, not merely a process with the right name.
  const asar = path.join(path.dirname(program), 'resources', 'app.asar');
  assert.equal(spawnSync('cmp', ['-s', '--', process.env.EXPECTED_ASAR, asar]).status, 0,
    'Visible browser payload differs from the packaged AppImage');
  console.log('Verified visible packaged browser (APPIMAGE metadata ' + (appImage ? 'matched' : 'unavailable') + ').');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
NODE
}

success=false
setup_done=false
last_check='No visible Dexerion browser with a valid live PID.'
for ((i=0; i<240; i++)); do
  if [[ "$setup_done" == false ]] && ! kill -0 "$setup_pid" 2>/dev/null; then
    wait "$setup_pid" || { cat "$root/upgrade.log"; exit 1; }
    setup_done=true
  fi
  if [[ "$setup_done" == true ]]; then
    while IFS= read -r window; do
      [[ "$window" =~ ^[1-9][0-9]*$ ]] || continue
      pid=$(xdotool getwindowpid "$window" 2>/dev/null) || continue
      [[ "$pid" =~ ^[1-9][0-9]*$ ]] && kill -0 "$pid" 2>/dev/null || continue
      if last_check=$(verify_browser "$pid" 2>&1); then
        success=true
        break 2
      fi
    done < <(browser_windows)
  fi
  sleep 1
done
if [[ "$success" != true ]]; then
  cat "$root/upgrade.log"
  printf 'Updated browser relaunch not verified. Setup exited: %s. Last observation: %s\n' "$setup_done" "$last_check" >&2
  if [[ -f "$image" ]]; then sha256sum "$new_image" "$image" >&2; fi
  exit 1
fi
cmp "$new_image" "$image"
grep -qx 'do not replace' "$XDG_CONFIG_HOME/Dexerion/profile-sentinel"
[[ -f "$XDG_DATA_HOME/applications/com.dexerion.browser.desktop" ]]
printf '%s\n' "$last_check"
echo 'Linux upgrade: exact AppImage replaced and relaunched from custom path; sentinel preserved.'
