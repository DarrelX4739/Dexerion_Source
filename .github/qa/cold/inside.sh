#!/usr/bin/env bash
set -euo pipefail
lane=$(dirname "$(realpath "$0")")
app=$1
wrapper=$2
asar=$3
root=$4
[[ $HOME == "$root/home" && -n "$DISPLAY" && $EUID != 0 ]]
out="$root/evidence"
mkdir "$root/frames"
timeout 420 python3 -B "$lane/drive.py" "$app" "$wrapper" "$asar" "$out"
export APPIMAGE_EXTRACT_AND_RUN=1
export DEX_E2E_PACKAGED_EXECUTABLE="$HOME/.local/opt/Dexerion/Dexerion.AppImage"
export DEXERION_INSTALLED_APPIMAGE="$DEX_E2E_PACKAGED_EXECUTABLE"
cd "$root/tests"
export QA_PROGRESS="$root/progress.json"
export CAPTURE_OUT="$root/frames" SHOT="$lane/shot.py"
capture=0
timeout -k 10 210 node tour.cjs >"$root/capture.stdout" 2>"$root/capture.stderr" || capture=$?
printf '%s\n' "$capture" > "$root/capture.exit"
rc=0
timeout -k 15 1500 node node_modules/@playwright/test/cli.js test >"$root/results.json" 2>"$root/playwright.stderr" || rc=$?
printf '%s\n' "$rc" > "$root/suite.exit"
diag=0
node "$lane/reporter.cjs" "$QA_PROGRESS" "$rc" "$root/diagnostics.json" || diag=$?
if ((rc)); then exit "$rc"; fi
if ((diag)); then exit "$diag"; fi
node "$lane/suite.cjs" receipt "$root/results.json" "$out/tests.json"
python3 -B "$lane/finish.py" "$out" "$wrapper" "$DEX_E2E_PACKAGED_EXECUTABLE"
exit "$capture"
