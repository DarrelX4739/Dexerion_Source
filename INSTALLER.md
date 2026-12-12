# Dexerion installers

## Legacy Windows v1.0.0 — not this Beta

[Main_Exe_Dexerion.exe](https://github.com/DarrelX4739/Dexerion_Source/releases/download/v1.0.0/Main_Exe_Dexerion.exe)
and [its expected hashes](installer/FINAL_HASHES.txt) belong to the original
Windows x64 release only. If GitHub’s **Latest** still points to this tag, it
does not offer this Beta, a Linux stable installer, or an update-enrolled
S1 installer.

## Verify the Beta candidate without publishing

The [Beta desktop integration workflow](.github/workflows/dexerion-s100-integration.yml)
runs the source browser on Windows and Linux. The [staged update rehearsal](.github/workflows/dexerion-mock-updates.yml)
builds the exact candidate, installs it in a disposable profile, and upgrades it
through two maintenance versions. It also checks failed update attempts,
profile preservation, recovery, and uninstall. Windows additionally exercises
migration from the checksum-matched legacy installer. These rehearsal jobs
use disposable signing material and do not publish any release or live update.

A green source run is not a green installer run. Use only an approved Windows
x64 or Linux x64 package for the exact Beta commit under review. For either
build route, match the full source commit, platform and app version to the
approved candidate, and verify the installer’s SHA-256 against the checksum
in the approved build record or its matching checksum file.

- **GitHub Actions package:** Match the workflow run and its full head commit,
  and verify the version and build number in the embedded update identity.
- **Private local package:** Use the approved local build receipt instead of
  an Actions run. For a local Windows build, retain `build-provenance.json`
  and the matching installer `.sha256` file together. Record the actual embedded
  update identity, including its build number when present. If none is embedded,
  record that explicitly and use the package for manual review only, not as
  evidence of enrollment in the production update channel.

Do not install if the package or required provenance is missing, or if any
required identity or checksum differs. The legacy installer and older
prereleases are not substitutes.

The [branded installer workflow](.github/workflows/release.yml) can create
test artifacts on manual dispatch without publishing a stable release.
Signed-in readers of the public repository can download those artifacts
until they expire. Treat an Actions upload as publicly downloadable, not
private review storage. Manual Beta builds do not enroll the production
update channel.

## Public installer and update channel

Stable publishing is a separate, protected action. The branded installer
workflow can sign and publish only from an approved push to `main` if the
repository has the stable update public key configured. There is no
manual-dispatch publish checkbox. Before publishing, it checks installer
provenance, SHA-256 checksums, the previous stable version, and the configured
Windows release policy. It signs the update manifest with the stable signing
key in the protected release environment. The installer names on that
channel are `Dexerion-Setup-Branded.exe` (also published under the compatible
`Main_Exe_Dexerion.exe` filename) and `Dexerion-Setup-Linux-x64.run`.

Windows publisher signing and Dexerion update signing are separate. The
default Windows policy requires an approved Authenticode publisher. The
explicit `dexerion-manifest` policy allows a Windows installer without
trusted publisher signing, but the browser still requires a Dexerion-signed
manifest and verifies the exact installer size and SHA-256. Windows may warn
about an unknown publisher or block that installer under device policy. A
staged rehearsal does not prove that production credentials or the live feed
are configured, and does not authorize publication.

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

Older standalone AppImage and Debian downloads may predate this launcher. Existing
downloads do not change. To test the same workaround with an existing AppImage
on Kubuntu with XWayland:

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

Assets are uploaded to a draft and verified before stable publication. If a run
fails after draft creation, keep it unpublished and use the protected workflow
to resume with the same approved source, rather than publishing a partial draft.
