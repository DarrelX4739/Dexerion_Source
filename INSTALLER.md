# Installer download

The Windows installer is hosted as a GitHub Release asset because it (124.8 MiB)
exceeds GitHub's 100 MiB limit for files stored directly in Git.

- **Download:** [Main_Exe_Dexerion.exe](https://github.com/DarrelX4739/Dexerion_Source/releases/download/v1.0.0/Main_Exe_Dexerion.exe)
- **Expected hashes:** [`installer/FINAL_HASHES.txt`](installer/FINAL_HASHES.txt)

The original installer file remains on the local machine; only this link and the
hash file are stored in the repository.

## Current branded installers and updates

The **Build branded Windows and Linux installers** workflow packages the original
application using a custom Windows x64 Setup and a custom Linux x64 AppImage
installer. Each first-parent commit in a push to `main` is built; `dev-T` builds
are isolated rehearsals. A manual run produces test artifacts and **never**
publishes a stable release. Downloadable workflow artifacts are retained for
14 days. Only a tested main tip may be promoted to a signed update.

See [Auto Update: installation, trust and release operations](docs/AUTO_UPDATE.md)
for the real artifact names, bootstrap and signing requirements, supported
platforms, protections, smoke tests and recovery. The historical download above
is not silently replaced and cannot acquire the update feature by itself.

## Linux / Kubuntu launch compatibility

The release workflow adds a Linux-only launcher **outside the application
archive**. It does not edit application source, patch JavaScript during the
build, or change the contents of `app.asar`. The original native executable is
preserved as `dexerion-bin`; the `dexerion` entry point launches it with the
original arguments.

On a Wayland session with XWayland available (`DISPLAY` is set), the launcher
adds `--ozone-platform=x11`. This is a packaging-level workaround for KDE/KWin
focus and positioning differences affecting Electron's separate suggestion
windows. Native X11 sessions and Wayland sessions without XWayland retain the
original backend selection. Windows packaging is unchanged. Sandboxing and GPU
acceleration are not disabled.

An explicit `--ozone-platform=wayland`, `--ozone-platform=x11`, or
`--ozone-platform=auto` argument overrides this default. Close all running
Dexerion instances before comparing backends; an existing instance retains its
original backend.

A new AppImage or Debian package must be built from a branch containing this
workflow change to include the launcher. Existing downloads do not change. To
test the same workaround with an existing AppImage on Kubuntu with XWayland:

```sh
./Dexerion-VERSION-x64.AppImage --ozone-platform=x11
```

Launcher tests run in the Linux release job and can also be run from the root:

```sh
node --test .github/packaging/linux-launcher.test.cjs
```

These tests check backend selection, argument forwarding, symlink launches,
exit status, and preservation of the native executable and application archive.
They do not replace testing the resulting AppImage on a Kubuntu desktop; the
reported popup behavior has not been reproduced in this build environment.

The signed update publisher stages both custom installers and the manifest in a draft before promotion. See the recovery procedure in the Auto Update guide.
