# Dexerion S1 release guide

Dexerion S1.0.0 is the name shown in the browser menu and **Settings → About** for
version `1.0.0`. The first two maintenance versions are **Dexerion S1.0.1** and
**Dexerion S1.0.2**. This name does not change the `Dexerion` profile folder,
application identifiers, installer locations, or default-browser registration.

## Install or recover

- For a published stable S1 release, use the branded installer advertised for
  your platform on the official [releases](https://github.com/DarrelX4739/Dexerion_Source/releases)
  page. If **Latest** still points to the original Windows-only `v1.0.0` release,
  it is not this Beta or an update-enrolled stable S1 installer.
- For a Beta review, follow the [exact-package checklist](../INSTALLER.md#verify-the-beta-candidate-without-publishing).
  If no approved package was supplied for your platform, stop. macOS, Windows
  ARM64, portable builds and distro-managed packages are not supported by the
  S1 automatic updater.
- Back up your Dexerion profile before updating or reinstalling. On Windows it
  is normally `%APPDATA%\Dexerion`; on Linux it is normally
  `$XDG_CONFIG_HOME/Dexerion` (or `~/.config/Dexerion`). A profile can include
  sensitive data. Keep that backup private. Some saved credentials depend on
  your original OS keychain and may not be recoverable on another account.
- Legacy Windows installs from the original `v1.0.0` release need a one-time
  manual install of an authenticated, update-enabled S1.0.0 release. When an eligible
  update is offered, choose **Update now** or **Not now** in
  **Settings → Auto Update**. Closing or declining does not initiate a new install.
- If an install fails, keep the existing profile. Manually reinstall a known-good,
  official installer into the same location. The automatic updater will not
  downgrade the browser. See the [updater runbook](AUTO_UPDATE.md).

## Stable Windows update policies (release operators)

Every supported automatic update requires the Dexerion Ed25519 signature and
the exact signed installer bytes. A Windows publisher certificate is a separate
choice, not a prerequisite for that cryptographic update check.

**GitHub installer without a Windows certificate.** Follow the
[updater runbook](AUTO_UPDATE.md) for the protected `dexerion-manifest`
policy. This admits only measured Windows build receipts for the exact reviewed
source, tooling, dependency lock, and installer bytes. It does not claim a
verified Windows publisher; SmartScreen may warn and managed PCs may block the
installer. Legacy installs still require manual first enrollment. Do not change
policy, expose the release key, or publish to test this route.

**Default: pinned Windows publisher.** Leave the release policy unset or set
it to `authenticode` to require **both** the Ed25519 manifest and trusted
Windows signatures. For this route:

1. Provision an approved, publicly trusted Windows code-signing provider and
   timestamp service. Integrate it with the protected release build. The
   [Windows signing operator guide](WINDOWS_SIGNING.md) describes an explicit
   signing hook, but the main workflow is not wired to a production signer
   until you choose and provision one. Do not push for a public release until
   that integration is verified. Never place a private key in source,
   developer profiles, branch jobs or build artifacts.
2. Sign and timestamp the application executable **before** building NSIS, the
   NSIS installer **before** embedding it in branded Setup, and branded Setup
   **before** its final SHA-256 and provenance are recorded. Signing the outer
   installer later does not fix the embedded payloads.
3. In the protected `dexerion-stable-updates` environment set
   `DEX_WINDOWS_PUBLISHER_SHA256` to the 64-hex SHA-256 fingerprint of the
   approved public signing certificate (not its common 40-hex SHA-1 thumbprint).
   Review certificate rollover before promoting a new signer.
4. The publisher checks exact file hashes, Windows trust, an embedded
   Authenticode signature, the pinned publisher and a timestamp for **all three**
   executables before signing the update manifest. Missing receipts, untrusted
   test certificates, missing configuration or unsigned artifacts block
   publication. Branch rehearsals remain intentionally unsigned/test-signed and
   do not enroll the public channel. Passing this gate does not promise a
   particular SmartScreen reputation or replace final human release approval.

## Browser behavior and limits

- Dexerion has no Safe Browsing reputation service for phishing sites, malware
  URLs, or downloads.
- Chromium extension compatibility is not identical to Chrome. See the
  [extension support notes](../code/code/EXTENSIONS.md) for supported APIs and
  known limits. Test extensions you rely on before switching.
- Dexerion's font setting adjusts browser controls but cannot guarantee that all
  website text, images, PDFs, or extension surfaces follow it.
- AI settings are optional. When you use AI, the configured provider receives
  the request and any page, file, image, or other context you supply for that
  action. The provider's terms and privacy policy apply. Do not include sensitive
  data unless you intend to send it. Saved passwords and AI keys require a secure
  OS keychain; on Linux, a plaintext-only backend is not sufficient.
- See [third-party notices](../code/code/THIRD_PARTY.md) for the packaged dependencies and
  [security reporting](../SECURITY.md) for how to report a security issue.
