# Meet Dexerion S1

Dexerion S1 is a Chromium-based desktop browser for Windows and Linux x64.
Open **Settings → About** to confirm the release: **Dexerion S1.0.0** is version
`1.0.0`. The first maintenance versions are **S1.0.1** and **S1.0.2**.
The installed browser also shows a short **What’s New** summary once for an
unseen release on a normal launch.

## Organise a session and stay in it

- Keep research together in tab groups. Restore your previous session with
  its groups and selected tab, including when you close a window while its
  saved session is still loading.
- Use **Snip** to capture a region or record a clip. Discarding or retaking an
  image releases the old preview so it doesn't linger or replace the new one.
- Ask **Dexi** to add a dated task, list open tasks, or complete or reopen a
  task. You can also start, pause, resume or stop the Pomodoro focus timer.
  These commands work without an AI provider key.
- With an optional configured provider, research with linked sources,
  attach a PDF, and build reports or export a standalone HTML site. Online
  AI sends your request and the context you choose to share to that provider.

## How Dexerion does less in the background

- On session restore, Dexerion loads the selected page first and waits to
  load the others until you select them.
- **Memory Saver** can sleep eligible background tabs under memory pressure.
  The active tab and audible tabs stay awake. Dexerion also avoids sleeping
  tabs when it detects unsaved edits or cannot safely check for drafts.
  Selecting a slept tab reloads its page.
- Hidden tab views do not need to composite when detached. Some background
  checks run less often while the browser is idle, and preview caches have
  memory budgets. Resource use still depends on the site, tab count, hardware
  and settings; these are design choices, not a guaranteed percentage saving.

## Compatibility and protection

- Website views and popups are sandboxed. Sensitive site permissions prompt
  for consent, and saved passwords and provider keys use secure OS-backed
  storage where supported.
- Manage supported Chromium extensions. Support is evolving and not
  identical to Chrome; see the [extension guide](../code/code/EXTENSIONS.md).
- The S1 update flow is designed to keep your existing profile in place.
  Legacy Windows users need a one-time manual install of an authenticated
  S1 build before automatic updates are available. See the
  [S1 release guide](S1_RELEASE.md) for update and recovery details.
