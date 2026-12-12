# Auto Update

**Supported:** Windows x64 registered per-user and all-users installs, and Linux
x64 installations created by Dexerion's branded AppImage installer (including
custom locations in the user's home). This is not an updater for arbitrary
portable executables, distro-managed packages, developer builds, or macOS.

## Browser behavior
On the first restored window, an enrolled browser checks one small metadata file
after the UI is ready. There is no persistent polling service. Disable startup
checks under **Settings → Auto Update**, or choose **Check for updates** manually.
An update must be newer, correctly signed, unexpired, and suitable for the
platform. Choosing **Not now** downloads nothing. **Update now** opens download
progress, with cancel available before the browser exits. After verifying the
entire installer, Dexerion requests a normal quit so tabs can protect unsaved
work. The external branded Setup waits for the old browser, updates the existing
installation in place and opens the verified new browser. Machine-wide Windows
installations can require a normal UAC approval. No updater removes user profiles.

After a normal launch of a new installed release, **What’s New** appears on
the first visible browser window. **Got it** or Escape closes it and saves a
version high-water mark for that profile. The same release does not reopen
it on restart, and reinstalling an older release does not lower that mark.
Launching directly into a link or local file does not cover that destination;
if the notice is still new, it can appear on the next normal launch. This is
separate from the recurring Welcome page and does not change update consent
or verification.

An unsigned/unconfigured build shows that the channel is unavailable. Offline
startup is quiet; manual failures are shown in Settings. A download or signature
failure does not launch an installer. If the native installation fails, read the
wizard's message before restarting. A user can reinstall a known-good authentic
installer into the original location without erasing the profile.

## One-time release preparation (owner/release administrator)
1. On a trusted signing machine, generate a dedicated Ed25519 keypair. The public
   part is PEM SubjectPublicKeyInfo (`BEGIN PUBLIC KEY`). The private part is PEM
   PKCS#8 (`BEGIN PRIVATE KEY`). Do not paste private keys into chat, upload them
   as workflow artifacts, or commit them to this repository.
2. Set repository **Actions variable** `DEX_UPDATE_PUBLIC_KEY` to the public PEM.
   Configure the protected **dexerion-stable-updates** environment to allow only
   the protected `main` branch; restrict release administrators and select
   required reviewers according to release policy. Set **environment secret**
   `DEX_UPDATE_SIGNING_KEY` to the matching private PEM. Do not override the
   build public key with an environment variable of the same name.
3. The default Windows policy requires
   [trusted Windows publisher signing](WINDOWS_SIGNING.md). For an approved
   certificate-free GitHub Setup route, set the protected environment variable
   `DEX_WINDOWS_RELEASE_POLICY=dexerion-manifest` only after the native
   rehearsal passes and the release operator accepts that Windows may warn
   or block the installer. This policy does **not** change the updater's
   Ed25519 verification, asset hash, rollback rules, consent, GitHub download
   names or installer URLs. Leave it unset to keep the default policy.
   Review the workflow, protect changes to release code and required checks, and
   allow the publication job `contents:write` in the canonical repository. Other
   jobs have read permissions; they never receive the private key. A configured
   production key is not required for branch or protocol testing.
4. After separate review and an authorized merge, main builds stamp the public
   key, commit SHA and monotonic Actions sequence inside each `app.asar`. The
   first stable signing-enabled release must be installed **once manually** by
   legacy users. Already-installed old versions have no updater to receive a
   notification. Manually reinstalling an unsigned branch rehearsal does not
   enroll a user. Never publish a trial release merely to test this feature.

## Stable rollback protection

The protected publisher checks GitHub's current **Latest** release before
signing and again immediately before promotion. An enrolled channel must
have its canonical Ed25519-signed manifest; the release tag and both
published assets must match it. The new commit, numeric version and build
sequence must advance. A previously expired but authentic manifest still
provides a rollback floor. Missing, invalid, re-signed-with-another-key or
older/equal versions leave the existing Latest untouched; consult the
release run and preserve the existing signed release while investigating.

The first signed S1 release is the sole exception: a release operator must
explicitly set the protected environment variable
`DEX_ALLOW_S1_LEGACY_BOOTSTRAP=true`. Bootstrap only admits package version
`1.0.0` from the pinned historical release and installer digest, and only
when release history contains no prior stable Dexerion build. Delete the
bootstrap approval variable after enrollment. A missing or unexpected
Latest is not a fresh install and is not allowed by this exception.
Certificate or Ed25519 key rollover requires separately verified migration;
do not delete release history or repoint Latest to bypass this check.

## What gets published
A push to `main` builds and smoke-tests the exact pushed commit on Windows
and Linux. Earlier commits in the same push are not rebuilt and cannot delay
or block the candidate. Only the current main tip can publish; `dev-T` and
manual workflow runs build artifacts but never publish a release.
The protected publisher waits for both OS checks, revalidates same-run source
provenance and file hashes, and signs metadata with expiration bounded at 90 days.
The public release title is **Dexerion S1.0.0** for package version `1.0.0`.
Assets in the uniquely tagged stable release:
* `Dexerion-Setup-Branded.exe`
* `Main_Exe_Dexerion.exe` (byte-identical Windows compatibility download;
  retains the legacy `/releases/latest/download/` link)
* `Dexerion-Setup-Linux-x64.run`
* `dexerion-update.json` (Ed25519 envelope over exact signed bytes)

The client constructs its own canonical GitHub Release URL, checks permitted
HTTPS redirects, signed size and SHA-256, and rejects stale, replayed older,
wrong-platform and malformed candidates. The update signature is **not**
Windows Authenticode: SmartScreen policy still applies. The stable channel is
the canonical repository's latest stable release. Do not mark unrelated,
legacy or unsigned releases as “latest”. Do not delete installer assets that
are referenced by active signatures.

Affiliate links pinned to the old `v1.0.0` tag do not move automatically.
Before promoting, verify the real campaign destination with the link owner;
retarget an owned redirect if necessary without changing its attribution.

Before promotion, the publisher verifies the complete draft asset list against
the signed manifest and this exact build. Both platform installers, the Windows
compatibility download and the metadata file must have the expected size and
SHA-256; missing, incomplete, duplicate or unexpected assets fail closed.

A failed upload leaves an unpublished draft; inspect the same-run artifacts,
fix the cause and rerun. Never promote an incomplete draft manually. Publishing
checks the current main tip again immediately before promotion. Build number is
`workflow run number × 256 + zero-based commit index`, not the display SemVer;
preserve the workflow identity/run-number sequence across future migrations.
Re-running the same build doesn't force reinstall. If no newer main commit
ships for 90 days, manual checks report an unavailable/expired feed, not a false
“up to date”. To reestablish service, publish a tested, signed, newer main build.
Changing or losing an embedded key is a trust migration: use a properly
authenticated transition signed with the old trust root or manually install a
new trusted build. Never silently trust a key supplied by a download server.

## Versioned S1 progression

The user-facing labels **Dexerion S1.0.0**, **Dexerion S1.0.1** and **Dexerion
S1.0.2** are derived from package versions `1.0.0`, `1.0.1` and `1.0.2`
respectively. Keep `code/build/package.json` and its lockfile in sync. Do
not use the display label as the package version or as an update identifier.

For versioned builds, set `DEX_UPDATE_VERSION` to the package version of the
**exact source being packaged** in stamp and sign steps. Package the stamped
identity, then compare both platform identity sidecars with the expected one
before signing. This adds a `version` field to the existing schema-1 payload;
it is covered by the same Ed25519 signature as the build, source and asset
hashes. The embedded identity's version must match the installed package.
The base64 envelope, channel, canonical asset names and URL format are
unchanged. Omit the variable entirely for legacy, versionless stamps.

A versioned client accepts an update only when both the signed build number
and version increase, the source differs, and all existing trust/platform
checks pass. Rebuilding a version with a higher build number alone does not
replace it; issue a new patch version for an installed fix. Never reset build
numbers when changing product labels or cutover workflow. Allocate production
S1 build numbers on the existing protected stable publisher's monotonic
sequence, not a rehearsal workflow's unrelated sequence. Older signed clients
without a stamped version remain compatible, using their existing build
comparison. Versioned clients reject new versionless metadata. A client
without an embedded public key cannot enroll through a Settings check: install
a separately authenticated signing-enabled S1 baseline manually to enroll.

Exercise the three stages with an isolated throwaway key, staging installer
pairs and disposable profiles. Verify that accepting the first update
installs `1.0.1` without altering the profile; then confirm the same for
`1.0.2`. Verify opt-out/decline/cancel, replay of the preceding version,
and tampering before any stable rollout. A later launch may skip the
intermediate version if the current signed feed already points at `1.0.2`;
each installer is complete. Do not publish public releases, change the
stable feed or use a production signing key for this rehearsal.

## Rehearsal and validation
* `node --test code/build/scripts/test-updater.cjs .github/packaging/linux-installer/install.test.cjs .github/packaging/linux-launcher.test.cjs`
  checks ephemeral-key signing, rollback prevention, tampering, download bounds,
  error cleanup, consent/defer, opt-out, graceful handoff and install preservation.
* With `code/build` dependencies and its Playwright Chromium installed, run
  `node code/build/scripts/test-updater-ui.cjs --output /tmp/dexerion-update-qa`.
  Optionally supply `--browser /path/to/chromium`. The renderer transport is a
  deterministic fixture and never calls release infrastructure.
* The Windows and Linux workflow jobs additionally build their native package,
  validate embedded payload/application bytes and run actual branded upgrade
  and relaunch checks with disposable fixtures. The Windows smoke runs only
  inside Actions; no verification step operates on an owner's computer.
* A `dev-T` push or manual run never signs with a production key, publishes or
  replaces a release, or contacts installed browsers. Before production rollout,
  supplement CI with a staging rehearsal on both OSes using separate throwaway
  credentials/builds; verify actual startup consent, download, quit/relaunch and
  preservation of a populated disposable profile before promoting.

### Progress layout

The browser's download dialog shows the updater's existing byte percentage. The
Windows and Linux Setup screens instead show four completed installation stages:
destination checks, payload preparation, application installation, and final
verification/registration. A stage percentage is not a byte or time estimate
and can hold while the platform installer works. A failed install never reports
completion. The renderer leaves reduced-motion users with the same progress and
a still Dexi pose. All three views use the same seven-frame right-facing Dexi strip
from the project owner's original mascot atlas.
The percentage is on the left. The bar and mascot glide right in sync between
confirmed checkpoints, and reduced motion disables that interpolation.
