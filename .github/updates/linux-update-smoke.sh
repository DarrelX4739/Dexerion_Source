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
trap 'if kill -0 "$setup_pid" 2>/dev/null; then kill "$setup_pid" 2>/dev/null || true; fi' EXIT
success=false
for ((i=0; i<240; i++)); do
  if ! kill -0 "$setup_pid" 2>/dev/null; then wait "$setup_pid" || { cat "$root/upgrade.log"; exit 1; }; fi
  # The fresh browser main process is the launched AppImage's Chromium app;
  # match APPIMAGE AND the isolated HOME, not an unrelated runner process.
  if IMAGE="$image" node - <<'NODE'
const fs=require('node:fs');
const found=fs.readdirSync('/proc').filter(n=>/^\d+$/.test(n)).some(n=>{
  try {
    const env=fs.readFileSync('/proc/'+n+'/environ','utf8').split('\0');
    const exe=fs.readlinkSync('/proc/'+n+'/exe');
    return exe.endsWith('/dexerion-bin') && env.includes('HOME='+process.env.HOME) &&
      env.includes('APPIMAGE='+process.env.IMAGE) && !fs.readFileSync('/proc/'+n+'/cmdline','utf8').includes('--type=');
  } catch {return false;}
});
process.exitCode=found?0:1;
NODE
  then success=true; break; fi
  sleep 1
done
[[ "$success" == true ]] || { cat "$root/upgrade.log"; echo 'Updated browser did not relaunch'; exit 1; }
cmp "$new_image" "$image"
grep -qx 'do not replace' "$XDG_CONFIG_HOME/Dexerion/profile-sentinel"
[[ -f "$XDG_DATA_HOME/applications/com.dexerion.browser.desktop" ]]
echo 'Linux upgrade: exact AppImage replaced and relaunched from custom path; sentinel preserved.'
