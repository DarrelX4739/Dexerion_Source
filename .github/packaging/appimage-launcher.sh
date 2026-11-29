#!/bin/sh
# AppImage-only entry point: never retry with a weaker Chromium sandbox.
set -eu

sandbox_required() {
  printf '%s\n' 'Dexerion AppImage requires a non-root Linux desktop with util-linux (unshare) and unprivileged user namespaces permitted by its kernel and security policy. Use a supported system or ask your administrator for an application-specific policy. Dexerion will not start without its sandbox.' >&2
  exit 1
}
if [ -n "${APPIMAGE_EXIT_AFTER_INSTALL:-}" ]; then
  exit 0
fi

# Treat environment and command-line attempts to weaken the sandbox as an
# error. Do not let an accidental desktop Exec override reach Electron.
if [ -n "${ELECTRON_DISABLE_SANDBOX:-}" ]; then
  sandbox_required
fi
for arg do
  case "$arg" in
    --) break ;;
    --no-sandbox|--no-sandbox=*|--disable-namespace-sandbox|--disable-namespace-sandbox=*|--disable-seccomp-filter-sandbox|--disable-seccomp-filter-sandbox=*|--disable-setuid-sandbox|--disable-setuid-sandbox=*)
      sandbox_required ;;
  esac
done

# An AppImage cannot install a setuid helper. Use the kernel capability rather
# than a distro name/sysctl so restricted containers fail closed too. Chromium
# still enforces its own checks; this is a preflight, not the sandbox itself.
uid=$(id -u) || sandbox_required
if [ "$uid" = 0 ] || ! unshare -Ur true >/dev/null 2>&1; then
  sandbox_required
fi

# Some extract-and-run runtimes do not pass the installed image's identity
# through to AppRun. Accept a Setup handoff only for our real managed files:
# an owner-owned, materialized path below HOME plus an exact installer marker.
managed_image() {
  hint=$1
  home=$(realpath -e -- "${HOME:-}" 2>/dev/null) || return 1
  [ -d "$home" ] && [ "$(stat -c '%u' -- "$home" 2>/dev/null)" = "$uid" ] || return 1
  case "$hint" in
    *[[:cntrl:]]*) return 1 ;;
    "$home"/*/Dexerion.AppImage) ;;
    *) return 1 ;;
  esac
  [ "$(realpath -e -- "$hint" 2>/dev/null)" = "$hint" ] || return 1
  [ ! -L "$hint" ] && [ -f "$hint" ] && [ -x "$hint" ] &&
    [ "$(stat -c '%u:%h' -- "$hint" 2>/dev/null)" = "$uid:1" ] || return 1
  directory=${hint%/*}
  marker="$directory/.dexerion-setup"
  while [ "$directory" != "$home" ]; do
    [ ! -L "$directory" ] && [ -d "$directory" ] &&
      [ "$(stat -c '%u' -- "$directory" 2>/dev/null)" = "$uid" ] || return 1
    directory=${directory%/*}
  done
  [ ! -L "$marker" ] && [ -f "$marker" ] &&
    [ "$(stat -c '%u:%h' -- "$marker" 2>/dev/null)" = "$uid:1" ] || return 1
  printf '%s\n' 'Dexerion package installer v1' | cmp -s -- "$marker" -
}
if [ -n "${DEXERION_INSTALLED_APPIMAGE:-}" ] && managed_image "$DEXERION_INSTALLED_APPIMAGE"; then
  export APPIMAGE="$DEXERION_INSTALLED_APPIMAGE"
fi
unset DEXERION_INSTALLED_APPIMAGE

# The AppImage runtime normally sets APPDIR; fallback only locates a
# manually extracted copy. A portable launch retains the runtime's APPIMAGE.
if [ -z "${APPDIR:-}" ]; then
  APPDIR=$(dirname -- "$(readlink -f -- "$0")")
fi
export PATH="$APPDIR:$APPDIR/usr/sbin${PATH:+:$PATH}"
export XDG_DATA_DIRS="$APPDIR/usr/share/${XDG_DATA_DIRS:+:$XDG_DATA_DIRS}:/usr/share/gnome:/usr/local/share/:/usr/share/"
export LD_LIBRARY_PATH="$APPDIR/usr/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
export GSETTINGS_SCHEMA_DIR="$APPDIR/usr/share/glib-2.0/schemas${GSETTINGS_SCHEMA_DIR:+:$GSETTINGS_SCHEMA_DIR}"

exec "$APPDIR/dexerion" "$@"
