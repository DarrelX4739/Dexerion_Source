#!/usr/bin/env bash
set -euo pipefail
lane=$(dirname "$(realpath "$0")")
app=$1
wrapper=$2
asar=$3
root=$4
[[ $HOME == "$root/home" && -n "$DISPLAY" && $EUID != 0 ]]
out="$root/evidence"
timeout 420 python3 -B "$lane/drive.py" "$app" "$wrapper" "$asar" "$out"
export APPIMAGE_EXTRACT_AND_RUN=1
export DEX_E2E_PACKAGED_EXECUTABLE="$HOME/.local/opt/Dexerion/Dexerion.AppImage"
export DEXERION_INSTALLED_APPIMAGE="$DEX_E2E_PACKAGED_EXECUTABLE"
cd "$root/tests"
if ! timeout 1500 node node_modules/@playwright/test/cli.js test >"$root/results.json" 2>"$root/playwright.stderr"; then
  echo 'HOLD installed Playwright suite failed'
  exit 1
fi
node "$lane/suite.cjs" receipt "$root/results.json" "$out/tests.json"
python3 -B "$lane/finish.py" "$out" "$wrapper" "$DEX_E2E_PACKAGED_EXECUTABLE"
