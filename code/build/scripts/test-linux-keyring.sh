#!/usr/bin/env bash
# A real, disposable OS secret store for Linux hosted tests that save mock keys.
# Never modify the runner's login keyring or accept an insecure product fallback.
set -euo pipefail
if [[ "${GITHUB_ACTIONS:-}" != true || "${RUNNER_OS:-}" != Linux || $# -eq 0 ]]; then
  echo 'Expected a Linux hosted test command.' >&2
  exit 1
fi
store="$(mktemp -d "${RUNNER_TEMP:?}/dex-keyring.XXXXXX")"
trap 'rm -rf -- "$store"' EXIT
mkdir -m 700 "$store/data" "$store/runtime"
export XDG_DATA_HOME="$store/data" XDG_RUNTIME_DIR="$store/runtime" XDG_CURRENT_DESKTOP=GNOME
export DEX_TEST_OS_KEYRING=1
unset GNOME_KEYRING_CONTROL GNOME_KEYRING_PID
dbus-run-session -- bash -euo pipefail -c '
  # Only this disposable DBus session can see the fixture keyring.
  fixture_password="$(openssl rand -hex 24)"
  printf "%s" "$fixture_password" |
    timeout 15s gnome-keyring-daemon --daemonize --replace --unlock --components=secrets >/dev/null
  unset fixture_password
  printf "%s" dexerion-ci-only |
    timeout 15s secret-tool store --label="Dexerion CI keyring self-check" app dexerion-test check ready
  test "$(timeout 15s secret-tool lookup app dexerion-test check ready)" = dexerion-ci-only
  timeout 15s secret-tool clear app dexerion-test check ready
  "$@"
' dex-keyring "$@"
