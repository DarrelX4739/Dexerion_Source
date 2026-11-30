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
| Built-in pages | Ask Dexi to open Reading List or another supported browser page. Refusing does not change tabs; approving opens the named page without replacing another tab, reading contents or changing any setting. |
| Boundaries | Browser data tools run only from a fresh, direct standard sidebar message. Never reuse a prior confirmation, use private-window data, or provide a generic settings mutation. Offline keyboard shortcuts are a separate optional path. |

For an unmistakably direct Tasks or Focus Timer request, simulate a provider that answers without the required function call. Dexi should make at most one narrowly scoped request to recover that proposal, without passing local state back, and use the same one-time approval and actual browser result. If the provider still cannot prepare a valid action, Dexi must say that no action happened.

Run the focused tests with `cd code/build && npm run test:skills`. The Windows and Linux desktop integration jobs also exercise real Electron using a local provider fixture. Those runs are separate from live-provider quality checks.

## Release evidence

1. Run `npm test` in `code/build` on the exact candidate, then verify native desktop jobs on Windows and Linux for that same SHA. Obtain matched light/dark screenshots at wide and narrow windows and verify keyboard focus is visible in both.
2. Verify that the staged updater jobs built the exact candidate. On both target platforms, check a clean install and launch, then install over a supported predecessor with seeded bookmarks, tasks, settings and credentials and verify data retention and relaunch.
3. Confirm the approved production signing and update trust path against the final artifacts. A rehearsal certificate or manifest-only run does not establish publicly trusted Windows Authenticode signing. Document the publishing decision separately.
4. Check release-version and installer metadata, artifact digest, and update provenance. Do not merge, tag, publish, or change another branch as part of this checklist.
