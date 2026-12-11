#!/usr/bin/env bash
# Entry inside a dedicated GitHub-hosted Ubuntu ephemeral unit. Never run on
# the personal laptop or a shared display. No privilege in this script.
set -euo pipefail
test "$(id -u)" -ne 0
test -z "${DISPLAY:-}"
kit="$(cd -- "$(dirname -- "$0")" && pwd -P)"
exe="$1"
output="$2"
mode="$3"
source_sha="$4"
version="$5"
test "$mode" = smoke || test "$mode" = run || test "$mode" = diagnose
[[ "$source_sha" =~ ^[0-9a-f]{40}$ ]]
test -d "$output"
test -O "$output"
control="$(awk -F: '$1 == "0" && $2 == "" { print $3 }' /proc/self/cgroup)"
[[ "$control" =~ ^/system.slice/dexerion-bench-[0-9]+-[0-9]+\.service/supervisor$ ]]
export BENCHMARK_CGROUP_PARENT="/sys/fs/cgroup${control%/supervisor}"
export BENCHMARK_DX_EXE="$exe" BENCHMARK_OUT="$output" BENCHMARK_MODE="$mode"
export BENCHMARK_TREE="$source_sha" BENCHMARK_VERSION="$version" BENCHMARK_KIT="$kit"
# Running display and fixture within the transient private network unit isolates
# this synthetic trial from Internet fetches and existing browser sessions.
xvfb-run -a -s '-screen 0 1440x1024x24 -nolisten tcp -dpi 96' bash -euo pipefail -c '
  openbox >"$BENCHMARK_OUT/window-manager.log" 2>&1 &
  wm=$!
  trap "kill $wm 2>/dev/null || true" EXIT
  sleep 1
  python3 "$BENCHMARK_KIT/pin_hosted_inputs.py"
  if [ "$BENCHMARK_MODE" = diagnose ]; then
    python3 "$BENCHMARK_KIT/run_triad.py" diagnose --confirm-isolated-display --config "$BENCHMARK_OUT/manifest.json" --out "$BENCHMARK_OUT/diagnose"
    exit
  fi
  python3 "$BENCHMARK_KIT/run_triad.py" doctor --config "$BENCHMARK_OUT/manifest.json" | tee "$BENCHMARK_OUT/doctor.json"
  python3 "$BENCHMARK_KIT/run_triad.py" smoke --confirm-isolated-display --config "$BENCHMARK_OUT/manifest.json" --out "$BENCHMARK_OUT/smoke"
  if [ "$BENCHMARK_MODE" = run ]; then
    python3 "$BENCHMARK_KIT/run_triad.py" run --confirm-isolated-display --config "$BENCHMARK_OUT/manifest.json" --out "$BENCHMARK_OUT/current"
  fi
'
