# Dexerion S1 release guide

Dexerion S1 is the name shown in the browser menu and **Settings → About** for
version `1.0.0`. The first two maintenance versions are **Dexerion S1.0.1** and
**Dexerion S1.0.2**. This name does not change the `Dexerion` profile folder,
application identifiers, installer locations, or default-browser registration.

## Install or recover

- Use the Windows x64 branded Setup or the Linux x64 branded installer from the
  project's official [releases](https://github.com/DarrelX4739/Dexerion_Source/releases).
  Install only a release advertised for your operating system. macOS, Windows
  ARM64, portable builds, and distro-managed packages are not part of the S1
  automatic-update support.
- Back up your Dexerion profile before updating or reinstalling. On Windows it
  is normally `%APPDATA%\Dexerion`; on Linux it is normally
  `$XDG_CONFIG_HOME/Dexerion` (or `~/.config/Dexerion`). A profile can include
  sensitive data. Keep that backup private. Some saved credentials depend on
  your original OS keychain and may not be recoverable on another account.
- Legacy Windows installs from the original `v1.0.0` release need a one-time
  manual install of an authenticated, update-enabled S1 release. When an eligible
  update is offered, choose **Update now** or **Not now** in
  **Settings → Auto Update**. Closing or declining does not initiate a new install.
- If an install fails, keep the existing profile. Manually reinstall a known-good,
  official installer into the same location. The automatic updater will not
  downgrade the browser. See the [updater runbook](AUTO_UPDATE.md).

## Browser behavior and limits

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
