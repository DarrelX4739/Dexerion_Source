# Dexerion extension support

Dexerion can load Chrome extensions, but accepting a manifest or opening a
popup does **not** mean every feature works. Electron implements a
[subset of the Chrome extension APIs](https://www.electronjs.org/docs/latest/api/extensions)
and does not guarantee compatibility with arbitrary Chrome Web Store items.
Manifest V3 support depends on the individual APIs the extension uses.
Legacy Manifest V2 support also depends on the embedded Chromium version.

## Installing and managing extensions

- Use **Load unpacked** on `dexerion://extensions` for a local folder
  containing a manifest. Dexerion keeps its own copy in the profile; **Reload**
  copies developer edits over. Reloading a disabled extension does not enable it.
- The manager also accepts supported ZIP or CRX packages and attempts to
  fetch Chrome Web Store items through Google's update service. A blocked
  download, sign-in requirement or licensing check can prevent installation.
  If the publisher provides a trusted unpacked folder or package, use the
  local installer; this does not add missing APIs.
- Enabled extensions load in persistent browser sessions. The toolbar can
  open a manifest-declared popup. An extension without a popup gets a
  Dexerion action menu, **not** full Chrome toolbar action-event semantics.
- After a failed load, the manager shows the error. For an unpacked extension,
  correct the source and choose **Reload**, or **Remove** the broken record.

## Known differences from Chrome

- Extension-provided context-menu items are not merged into Dexerion's
  custom page menu. There is no docked Chrome extension side panel.
- Electron implements only some `chrome.tabs` methods and query fields.
  An extension that depends on an unimplemented tab, identity, or other
  browser service may install but fail when that feature is used.
- Dexerion’s page/content-world `storage.sync` compatibility bridge uses
  local storage; it does not sync settings to a Google account. Worker
  behavior depends on the native Electron API. See the
  [Chrome storage API](https://developer.chrome.com/docs/extensions/reference/api/storage)
  for the Chrome contract, not a list of Dexerion guarantees.

## What the tests cover

- `code/build/scripts/test-extension-compat.cjs`: actual manager-page actions
  against simulated persistent extension engines; disabled reload, failed
  reload, repair/removal, recovery after restart, and change events in the
  actual injected storage bridge source.
- `code/build/e2e/extension-compat.spec.js`: real Dexerion using a disposable
  profile and a synthetic MV3 extension, with a declared popup, runtime
  messages, a service worker and local settings. No store traffic or real
  third-party extensions are needed.
- The bundled `test-extensions/hello-mv3` is a minimal manifest-only
  **loader fixture**, not evidence for popup, content-script or worker
  compatibility. A specific store extension needs its own install and
  behavior test on the target runtime.
