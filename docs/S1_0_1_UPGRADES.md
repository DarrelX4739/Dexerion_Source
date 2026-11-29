# S1.0.1 browser usability sprint

Baseline: S1 commit `2f28f88dd7c63db868aae31d6512b13b4ec26f45`. All implementation belongs solely on S1.0.1. This is branch work, not a release or a request to change the stable channel.

## Ten upgrades

| # | Upgrade | Acceptance |
|---|---|---|
| 1 | Find an open tab | Search the current window's tabs by title, domain, URL and group. Select by pointer or arrows + Enter without creating a duplicate. A shortcut and a menu entry expose the same command. Escape returns focus. Search is local; hovering/typing does not wake tabs. |
| 2 | Keyboard-ready browser menu | Expanded state is truthful. Keyboard focus enters the menu; arrows/Home/End work; Escape returns to the menu button. About is an actual button and existing actions still work. |
| 3 | Predictable tab-rail focus | Move through visible tabs and group headers with rail arrow/Home/End keys, even when the active tab is inside a collapsed group. Keep focus through ordinary title/loading updates; retain click, close, drag and overflow. |
| 4 | Reachable group editor | Clamp and scroll the panel inside a short window; actions and colour choices remain reachable. Restore the group trigger on keyboard dismiss/commit where it still exists. |
| 5 | Search bookmarks | Match titles, domains and URLs across both existing folders with explicit empty and no-results states; keep existing move/open/remove actions. |
| 6 | Find a download | Filter by query and status while downloads update; retain existing file operations and stable keyboard focus. |
| 7 | Reliable history search | Keep the newest query authoritative when older requests resolve later; preserve deletion/error paths and meaningful lists. |
| 8 | Search settings | Discover existing controls by human terms without changing preferences; choose a result to route to and identify the correct control. |
| 9 | Narrow Settings navigation | Keep the existing section links and deep routes; clarify keyboard dismissal, focus and scroll when the index collapses. |
| 10 | Reduced-motion browser chrome | Respect the platform preference in actual rail width sequencing and popup reveal, not just visual transition declarations. Existing controls should become usable promptly. |

## Evidence used to set scope

- [Chrome: manage tabs](https://support.google.com/chrome/answer/2391819) and [Vivaldi: tab switching](https://help.vivaldi.com/desktop/tabs/tab-features/): an explicit tab lookup can identify already-open destinations; this sprint uses a local window scope and does not take Dexerion AI's existing shortcut.
- [Firefox: sidebar](https://support.mozilla.org/en-US/kb/use-sidebar-access-tools-and-vertical-tabs) and [Firefox: tab groups](https://support.mozilla.org/en-US/kb/tab-groups): preserve a route to tabs and groups as list geometry changes.
- [WAI dialog pattern](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/) and [WAI combobox pattern](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/): label controls clearly, keep edit keys native, manage result selection and return focus after dismissal.
- [Chrome: productivity changes](https://blog.google/products-and-platforms/products/chrome/new-chrome-productivity-features/) and the branch's [existing qualitative evidence](research/browser-ui-evidence.tsv): preserve title room, close hit targets and predictable rail geometry instead of adding decorative chrome.
