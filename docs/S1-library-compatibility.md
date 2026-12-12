# S1 Library integration notes

This pass uses the Chibbit-based S1 candidate `ddb7ded` as its base and reads the
S1.0.1/S1-mock feature source at `8ca6eae15078898ae3dd2d933907b58be7d6eb05`.
It does not replace the shell, startup restore, bookmark store or Reading List.

| Feature | S1 result |
| --- | --- |
| Individual bookmark actions | The Library and New Tab use the visible row’s root, nested folder, id and URL. A stale or indistinguishable row is rejected. The toolbar star keeps its URL-wide semantics. |
| Recently Closed | The existing oldest-first `closed-tabs.json` and reopen shortcut remain in place. The new Library page can distinguish two closures of the same URL and present recent HTTP(S) entries. Links longer than 8 KiB are not truncated. Legacy records acquire stable IDs; malformed or unreadable files are not overwritten by the dedicated writer. |
| Saved Sessions | Uses the S1.0.1 `saved-sessions.json` format. Save includes eligible websites in the current workspace plus shared pins, not hidden workspaces. It does not wake tabs. Restoring opens a separate window in the same account; the snapshot does not retain workspace/group placement or pin status. Startup/crash restore remains separate. |
| Read Later | Chibbit's single `dexerion://reading` reading list keeps its title, UI, existing folder/file, 8 KiB URL limit and fragment-insensitive deduplication. It now rejects recognizable credentials on new saves, reports failed disk writes, and rejects stale/ambiguous item actions. The upstream queue uses a different key, limits, URL identity and read state. We **did not** silently merge, delete or replace its separate `read-later.json`, nor introduce a second shelf. |

## Release checks

In `code/build`, exercise the actual models, account storage and shipped DOMs:

```sh
node --test scripts/test-browser-parity.js scripts/test-browser-parity-pages.js scripts/test-account-profile-preservation.cjs scripts/test-s1-library-integration.cjs scripts/test-recently-closed.cjs scripts/test-saved-sessions.cjs scripts/test-library-page-dom.cjs
node scripts/verify-all.js
```

The disposable-profile Electron specs `e2e/library-pages.spec.js`,
`e2e/bookmark-bar.spec.js` and `e2e/browser-parity.spec.js` exercise the native
binding and disk behavior. The DOM suite is not a substitute for those native
tests or for inspecting the actual rendered UI on a desktop runner.
