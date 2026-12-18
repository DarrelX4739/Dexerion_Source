#!/bin/bash
set -euo pipefail
umask 077
export LC_ALL=C PATH=/usr/bin:/bin
hold() { printf 'DEX_SETUP_PREFLIGHT_HOLD %s\n' "$1"; exit 1; }
[[ $# == 0 ]] || hold unexpected-arguments
[[ -n "${RUNNER_TEMP:-}" && "$RUNNER_TEMP" == /* ]] || hold runner-temp
[[ -d "$RUNNER_TEMP" && -O "$RUNNER_TEMP" && ! -L "$RUNNER_TEMP" && -w "$RUNNER_TEMP" ]] || hold runner-temp
temp_real="$(/usr/bin/realpath -e -- "$RUNNER_TEMP" 2>/dev/null)" || hold runner-temp
[[ "$temp_real" == "$RUNNER_TEMP" && "$temp_real" != / ]] || hold runner-temp
scratch="$(/usr/bin/mktemp -d -- "$temp_real/dex-preflight.XXXXXXXX" 2>/dev/null)" || hold runner-temp
trap '/usr/bin/rm -rf -- "$scratch" 2>/dev/null || :' EXIT
/bin/bash --noprofile --norc -c ': >"$1" && : >"$2"' _ "$scratch/receipt" "$scratch/detail" 2>/dev/null || hold runner-temp
[[ "$UID" != 0 && "$UID" == "$EUID" ]] || hold caller
gid="$(/usr/bin/id -g 2>/dev/null)" || hold caller
[[ "$gid" =~ ^[1-9][0-9]*$ ]] || hold caller
for exe in bwrap python3 bash unshare readlink timeout Xvfb xauth xdpyinfo ip awk stat od tr mkdir env sleep; do
  [[ -f "/usr/bin/$exe" && -x "/usr/bin/$exe" ]] || hold prerequisite
done
/usr/bin/env -i LC_ALL=C /usr/bin/python3 -I - >/dev/null 2>"$scratch/detail" <<'PY' || hold bwrap-provenance
import errno, os, stat
# The newly spawned unprivileged probe may use only a system-installed bwrap.
for path in ("/usr", "/usr/bin"):
    item = os.lstat(path)
    if not stat.S_ISDIR(item.st_mode) or item.st_uid != 0 or item.st_mode & 0o022:
        raise SystemExit(1)
path = "/usr/bin/bwrap"
with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), "rb") as obj:
    s = os.fstat(obj.fileno())
    if not stat.S_ISREG(s.st_mode) or s.st_uid != 0 or s.st_mode & 0o6022:
        raise SystemExit(1)
    try:
        os.getxattr(obj.fileno(), "security.capability")
    except OSError as exc:
        if exc.errno != errno.ENODATA:
            raise
    else:
        raise SystemExit(1)
PY
outer=()
for ns in user pid net ipc mnt; do
  val="$(/usr/bin/readlink "/proc/self/ns/$ns" 2>/dev/null)" || hold namespace-identifiers
  [[ "$val" == "$ns:["*"]" ]] || hold namespace-identifiers
  outer+=("$val")
done
runtime=(--ro-bind /usr /usr)
for dir in bin lib lib64 sbin; do
  [[ -L "/$dir" && "$(/usr/bin/readlink "/$dir")" == "usr/$dir" ]] || hold system-layout
  runtime+=(--symlink "usr/$dir" "/$dir")
done
runtime+=(--dir /etc --ro-bind-try /etc/fonts /etc/fonts --ro-bind-try /etc/ld.so.cache /etc/ld.so.cache)
printf 'DEX_SETUP_PREFLIGHT_OK system-tools\n'
# bwrap, unlike unshare+exec(mount), completes namespace mounts before exec;
# verify actual child credentials, rather than trusting a CLI option alone.
status=0
/usr/bin/env -i PATH=/usr/bin:/bin LC_ALL=C \
  /usr/bin/timeout --kill-after=5s 40s /usr/bin/bwrap \
  --unshare-user --unshare-net --unshare-ipc --unshare-pid --unshare-uts --cap-drop ALL \
  --die-with-parent --new-session --clearenv \
  "${runtime[@]}" --proc /proc --dev /dev --perms 1777 --tmpfs /dev/shm \
  --perms 1777 --tmpfs /tmp --dir /run --chdir /tmp \
  --setenv PATH /usr/bin:/bin --setenv LC_ALL C \
  /usr/bin/bash --noprofile --norc -s -- "$UID" "$gid" "${outer[@]}" \
  >"$scratch/receipt" 2>"$scratch/detail" <<'INNER' || status=$?
set -euo pipefail
umask 077
[[ $# == 7 && "$UID" != 0 && "$UID" == "$EUID" && "$UID" == "$1" && "$(id -g)" == "$2" ]]
shift 2
for ns in user pid net ipc mnt; do
  val="$(readlink "/proc/self/ns/$ns")"
  [[ "$val" == "$ns:["*"]" && "$val" != "$1" ]]
  shift
done
[[ "$(ip -o link show | awk -F ': ' '{print $2}')" == lo ]]
route4="$(ip -o -4 route show default)"
route6="$(ip -o -6 route show default)"
[[ -z "$route4" && -z "$route6" ]]
printf 'namespace\n'
[[ "$(stat -f -c %T /tmp)" == tmpfs && "$(stat -f -c %T /dev/shm)" == tmpfs ]]
[[ ! -e /tmp/.X11-unix && ! -e /tmp/.X91-lock && ! -e /run/dbus ]]
mkdir -m 1777 /tmp/.X11-unix
mkdir -m 0700 /tmp/isolated /tmp/isolated/home /tmp/isolated/temp /tmp/isolated/run \
  /tmp/isolated/config /tmp/isolated/cache /tmp/isolated/data /tmp/isolated/state
printf 'private-tmpfs\n'
# Inspect the actual shell PID rather than the awk process's /proc/self.
awk '
  /^Cap(Inh|Prm|Eff|Bnd|Amb):/ { if ($2 !~ /^0+$/) bad=1; caps[$1]++ }
  /^NoNewPrivs:/ { if ($2 != 1) bad=1; nnp++ }
  END { if (bad || nnp != 1 || length(caps) != 5) exit 1; for (c in caps) if (caps[c]!=1) exit 1 }
' "/proc/$$/status"
printf 'capability-drop\n'
u="$(readlink /proc/self/ns/user)"
p="$(readlink /proc/self/ns/pid)"
n="$(readlink /proc/self/ns/net)"
timeout --kill-after=1s 6s \
  unshare --user --map-user="$UID" --map-group="$(id -g)" --pid --fork --net --kill-child \
  /usr/bin/bash --noprofile --norc -c '
    set -euo pipefail
    [[ "$UID" != 0 && "$UID" == "$EUID" && "$UID" == "$1" ]]
    [[ "$(readlink /proc/self/ns/user)" != "$2" ]]
    [[ "$(readlink /proc/self/ns/pid)" != "$3" ]]
    [[ "$(readlink /proc/self/ns/net)" != "$4" ]]
  ' _ "$UID" "$u" "$p" "$n"
printf 'nested-namespace\n'
export HOME=/tmp/isolated/home TMPDIR=/tmp/isolated/temp XDG_RUNTIME_DIR=/tmp/isolated/run
export XDG_CONFIG_HOME=/tmp/isolated/config XDG_CACHE_HOME=/tmp/isolated/cache
export XDG_DATA_HOME=/tmp/isolated/data XDG_STATE_HOME=/tmp/isolated/state
export DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/isolated/run/nonexistent-session-bus
export DBUS_SYSTEM_BUS_ADDRESS=unix:path=/tmp/isolated/run/nonexistent-system-bus
[[ ! -e "$XDG_RUNTIME_DIR/nonexistent-session-bus" && ! -e "$XDG_RUNTIME_DIR/nonexistent-system-bus" ]]
[[ ! -e /var/run/dbus/system_bus_socket && ! -e /run/dbus/system_bus_socket ]]
export DISPLAY=:91
auth="$XDG_RUNTIME_DIR/Xauthority"
: > "$auth"
# Feed the authorization command over stdin so the private cookie isn't in argv.
cookie="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
[[ "$cookie" =~ ^[0-9a-f]{32}$ ]]
printf 'add %s MIT-MAGIC-COOKIE-1 %s\n' "$DISPLAY" "$cookie" | xauth -q -f "$auth"
unset cookie
Xvfb "$DISPLAY" -screen 0 1280x800x24 -nolisten tcp -noreset -auth "$auth" \
  >"$XDG_RUNTIME_DIR/xvfb.log" 2>&1 &
xvfb=$!
# Namespace PID1 teardown handles any processes not reaped by normal cleanup.
trap 'kill "$xvfb" 2>/dev/null || :; wait "$xvfb" 2>/dev/null || :' EXIT
for attempt in 1 2 3 4 5 6; do
  kill -0 "$xvfb"
  if XAUTHORITY="$auth" timeout --kill-after=1s 1s xdpyinfo >/dev/null 2>&1; then break; fi
  [[ "$attempt" != 6 ]]
  sleep 0.2
done
[[ -S /tmp/.X11-unix/X91 ]]
# Direct ordinary X11 client opening with an empty auth body. Demand a valid
# protocol refusal, not just an exit code, absent server, or client timeout.
python3 -I - <<'PY'
import socket, struct
with socket.socket(socket.AF_UNIX) as client:
    client.settimeout(2)
    client.connect("/tmp/.X11-unix/X91")
    client.sendall(struct.pack("<BBHHHHH", ord("l"), 0, 11, 0, 0, 0, 0))
    with client.makefile("rb") as out:
        header = out.read(8)
        if len(header) != 8:
            raise SystemExit(1)
        status, reason_length, major, minor, words = struct.unpack("<BBHHH", header)
        if status != 0 or major != 11 or minor != 0 or not (1 <= reason_length <= words * 4 <= 1024):
            raise SystemExit(1)
        message = out.read(words * 4)
        if len(message) != words * 4:
            raise SystemExit(1)
PY
printf 'xauth-negative\n'
XAUTHORITY="$auth" timeout --kill-after=1s 3s xdpyinfo >/dev/null
kill -0 "$xvfb"
printf 'xauth-positive\n'
INNER
# Only an ordered, exact allowlist of symbolic receipts may enter workflow logs.
expected=(namespace private-tmpfs capability-drop nested-namespace xauth-negative xauth-positive)
index=0
while IFS= read -r line; do
  [[ "$line" == "${expected[index]:-}" && -n "$line" ]] || hold unexpected-receipt
  printf 'DEX_SETUP_PREFLIGHT_OK %s\n' "$line"
  ((index+=1))
done <"$scratch/receipt"
[[ "$status" == 0 && "$index" == "${#expected[@]}" ]] || hold "${expected[index]:-teardown}"
printf 'DEX_SETUP_PREFLIGHT_PASS host-capability-only\n'
