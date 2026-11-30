# Alpha to S1 acceptance

Use this checklist against an exact `alpha` commit. A clean unit run or an installer opening is not a release verdict.

## Sidebar tools

| Area | What to verify in a disposable profile |
| --- | --- |
| Reports | Ask for a report in the regular sidebar. An approved structured call produces the existing report artifact and it can be reopened. |
| Tasks | In ordinary language, add an item with a due date, time and priority. The approval shows the exact values. Denial and retry do not write it. The accepted item appears in the existing Tasks surface and survives relaunch. |
| Focus Timer | Ask for a 40-minute work phase, a 10-minute break, sound and blocked sites. Check the live countdown and site blocking during work, that temporary values do not overwrite defaults, and that approved default changes persist. |
| History | Search for a specific page. Confirm the visible one-time approval and local, account-scoped results. No browsing history is sent to the provider; query strings or fragments from stored URLs are not included in results. |
| Settings | Ask to open browser Settings, read the current theme, and change Light/Dark mode. Denial leaves every setting intact. An approved theme change updates both the open window and internal pages without changing unrelated preferences. |
| Calculator and Unit converter | Use natural language for a two-number calculation and a temperature conversion. Dexi displays the exact operation before running it. The visible result uses the same calculation and formatting as the manual sidebar tools; the result does not go back to the provider. |
| Stopwatch, Dice/Coin, Quick Notes | Ask Dexi to start and pause the existing stopwatch, then check the widget shows the same elapsed time. Request a d20 roll and cancel a coin toss. Read and append Quick Notes after separate approvals; the read result stays local, the saved note is isolated by account, and an open unsaved draft survives an append. |
| Built-in pages | Ask Dexi to open Reading List or another supported browser page. Refusing does not change tabs; approving opens the named page without replacing another tab, reading contents or changing any setting. |
| Boundaries | Browser data tools run only from a fresh, direct standard sidebar message. Never reuse a prior confirmation, use private-window data, or provide a generic settings mutation. Offline keyboard shortcuts are a separate optional path. |

For an unmistakably direct Tasks or Focus Timer request, simulate a provider that answers without the required function call. Dexi should make at most one narrowly scoped request to recover that proposal, without passing local state back, and use the same one-time approval and actual browser result. If the provider still cannot prepare a valid action, Dexi must say that no action happened.

Run the focused tests with `cd code/build && npm run test:skills`. The Windows and Linux desktop integration jobs also exercise real Electron using a local provider fixture. Those runs are separate from live-provider quality checks.

## Browser chrome and generated websites

- Expand and collapse the rail with the pointer and keyboard. Compact mode should not expose tab or bookmark rows. An open saved bookmark should stay a live tab but occupy only its saved tile; normal tabs should remain scrollable at high counts. Confirm that the existing Workspaces actions remain reachable from the command palette.
- Use two ordinary tabs, including cross-origin embedded HTML media. Starting newly audible media should pause the previous audible tab, without muting it or automatically resuming it. A muted background video should not displace the current tab. Check the pause/resume affordance with the mouse and keyboard. Embedded players, Web Audio, custom media engines and private windows may require their own playback controls.
- Generate a site in the sidebar and choose **Open Code**. The browser editor, not the chat, should show editable, highlighted source. Toggle **Wrap lines** on a long line without changing source or making the document dirty. Select a different file, make a change, and check that **Preview** shows saved output only. Save, reopen, and check that the change persists and Preview updates. Run the existing in-chat page links and export scenarios too. Generated previews must never receive browser-native privileges or unrestricted network access.
- For UI changes, compare Light and Dark screenshots of the actual desktop at primary and compact widths. Verify labels, keyboard focus, window scaling and usable controls, rather than treating an artifact screenshot as proof.

## Release evidence

1. Run `npm test` in `code/build` on the exact candidate, then verify native desktop jobs on Windows and Linux for that same SHA. Obtain matched light/dark screenshots at wide and narrow windows and verify keyboard focus is visible in both.
2. Verify that the staged updater jobs built the exact candidate. On both target platforms, check a clean install and launch, then install over a supported predecessor with seeded bookmarks, tasks, settings and credentials and verify data retention and relaunch.
3. Confirm the approved production signing and update trust path against the final artifacts. A rehearsal certificate or manifest-only run does not establish publicly trusted Windows Authenticode signing. Document the publishing decision separately.
4. Separately run both branded installers, including a custom-path Linux update. Verify the exact installed bytes, a real visible relaunch without sandbox bypass, profile retention and the expected version. Check release-version and installer metadata, artifact digest, and update provenance. Do not merge, tag, publish, or change another branch as part of this checklist.
