#!/usr/bin/env bash
# Use a new path outside the app checkout on a disposable supported Linux account.
set -euo pipefail
umask 077
[[ $# == 5 && "$EUID" != 0 && ( "$1" == hosted || "$1" == local ) ]]
lane=$(dirname "$(realpath "$0")")
mode=$1
app=$(realpath "$2")
wrapper=$(realpath "$3")
root=$(realpath -m "$4")
deps=$(realpath "$5")
dist="$app/code/build/dist"
image="$dist/Dexerion-1.0.0-x86_64.AppImage"
asar="$dist/linux-unpacked/resources/app.asar"
[[ ! -e "$root" && "$root" != "$app"/* && -x "$wrapper" ]]
for tool in node xvfb-run Xvfb xauth gio python3 unshare timeout; do command -v "$tool" >/dev/null; done
unshare --user --map-root-user --pid --fork true
unshare -Ur true
mkdir -m 700 "$root"
out="$root/evidence"
mkdir -m 700 "$out" "$root"/{home,tmp,runtime}
python3 -B "$lane/check.py" "$mode" "$app" "$wrapper" "$image" "$asar" "$out/package.json"
node "$lane/suite.cjs" stage "$app/code/build" "$root/tests"
# No inherited provider, Actions or account environment inside the display.
env -i PATH="$PATH" HOME="$root/home" TMPDIR="$root/tmp" LANG=C.UTF-8 \
  XDG_RUNTIME_DIR="$root/runtime" XDG_CONFIG_HOME="$root/home/.config" \
  XDG_CACHE_HOME="$root/home/.cache" XDG_DATA_HOME="$root/home/.local/share" \
  PYTHONPATH="$deps" PYTHONDONTWRITEBYTECODE=1 \
  xvfb-run -a -s '-screen 0 1280x900x24 -nolisten tcp' bash "$lane/inside.sh" \
    "$app" "$wrapper" "$asar" "$root"
