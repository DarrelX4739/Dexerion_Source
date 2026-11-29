# Dexerion S1.0.1: major upgrade plan and gates

S1 was branched at `2f28f88dd7c63db868aae31d6512b13b4ec26f45`. Only S1.0.1 is writable for this assignment. The earlier [usability foundation](S1_0_1_UPGRADES.md) is not the full major upgrade. No public release, tag, stable-update/signing change, merge or other branch write. Development is entirely on cloud infrastructure. Use Codex Cloud (GPT-6.2 Sol High if verifiable) only for the final, read-only review of a frozen candidate after our own full implementation and verification. There is no artificial four-hour deadline.

## Research and product choices

The [source register](research/s101/README.md) distinguishes 80 individually reviewed new sources, 1,298 programmatically screened issue bodies and 94 discovery-only leads. Retain evidence classes and do not equate issue frequency to market preference.

- Re-find rather than reorganise automatically: [Chrome explicit search scopes](https://blog.google/products-and-platforms/products/chrome/search-your-tabs-bookmarks-and-history-in-the-chrome-address-bar/), [Firefox View](https://support.mozilla.org/en-US/kb/how-set-tab-pickup-firefox-view), and [Safari Recently Closed](https://support.apple.com/guide/safari/ibrw1009/mac). Prioritise exact local IDs, predictable visible scopes, and actions that never duplicate an open tab.
- Professional workflows without resident chrome or automation: [Vivaldi Quick Commands](https://help.vivaldi.com/desktop/shortcuts/quick-commands/) and [Saved Sessions](https://help.vivaldi.com/desktop/tabs/session-management/). Separate commands from addresses, require explicit save/restore, and don't introduce command chains, remote sync or unrequested persistence.
- A queue is not a second set of permanent bookmarks: [Safari Reading List](https://support.apple.com/guide/safari/sfri35905/mac) separates unread/finished and makes marking reversible. Dexerion stores only explicit links. No page scraping or offline copy unless separately scoped.
- Preserve profile boundaries: [Safari Profiles](https://support.apple.com/en-us/105100) demonstrates that groups, history and favourites can be scoped separately. Read Later, Recently Closed, session snapshots, and task links must remain local to the current Dexerion profile. No access to credentials, cross-profile merge, provider call, or hidden automatic wake.
- The same dimensions matter for drawers and lists: [WAI dialog](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/), [combobox](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/), and [focus not obscured](https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum.html). Use real desktop focus alongside visual snapshots. Destructive file deletion stays distinct from record removal, as documented by [Firefox Downloads](https://support.mozilla.org/en-US/kb/where-find-and-manage-downloaded-files-firefox).
- Dexerion-specific value: Tasks already ranks by due date and priority, so contextual links should support the next existing task, not replace the list or change ranking. S1's original identity, Geist, SC Teal, timer, report editing, rail overflow, three tasks plus starred pages and theme choices remain parity gates.

## Ten features and 20 version gates

A version is an integrated development candidate, **not** a release tag or a label pasted on a commit. A row counts only after its four distinct behaviors are implemented and its regression + visual evidence is recorded with tested SHA. Early foundation behavior can qualify only once counted against these explicit gates. New features may evolve across two candidates; do not double-count a behavior.

| Candidate | Feature | Four separately testable improvements |
|---|---|---|
| V01 | Tab Finder | Window-local lookup by tab; distinct title and domain rows; group-term matching; activate by original stable ID without opening a duplicate. |
| V02 | Tab Finder | Open/escape with native focus return; cap rendered results but search the full list; keyboard browse with group rail recovery; reduced-motion and forced-color selection. |
| V03 | Command Launcher | Menu-accessible launcher independent of search; named read-only command catalogue; keyboard/pointer activation; aliases for common browsing and Dexerion actions. |
| V04 | Command Launcher | Commands grouped by intent; display actual shortcuts; no actions run merely by typing or during IME; match states distinctly (zero results, search, exact match) with safe focus recovery. |
| V05 | Saved Sessions | Save a named current-window snapshot explicitly; store accepted web links only; show tab count and date; let users inspect snapshot before restoring. |
| V06 | Saved Sessions | Restore into a new window without replacing existing tabs; defer inactive loads via existing session machinery; rename without changing tabs; remove with explicit confirmation and no effect on open tabs. |
| V07 | Reading Queue | Save the active web page; deduplicate canonical links without crossing profiles; show unread/finished sections; explicitly mark finished or unread. |
| V08 | Reading Queue | Search by title/site; reopen original source through ordinary navigation; remove a queue item without deleting a bookmark; empty/error and narrow-window focus/fallback. |
| V09 | Recently Closed | Browse an existing history of explicitly closed web tabs; preserve correct order and durable entry identity; choose a non-latest tab to reopen; retain Ctrl+Shift+T for the last closed tab. |
| V10 | Recently Closed | Search history independently of closed-tab list; show closure dates and disambiguate duplicate titles; clear one entry without clearing browser history; benign handling of expired, corrupt or stale entries without reopening the wrong tab. |
| V11 | Transfer Centre | Filename search; source/domain search; status filters for active/complete/retryable; stable focus while progress ticks. |
| V12 | Transfer Centre | Distinguish known/unknown progress; show live status totals without announcing every byte; prioritise transfers that need attention; confirm complete Delete, Cancel, Pause/Resume, Retry and Launch Location semantics on fixtures. |
| V13 | Settings Finder | Discover by human aliases; match destinations by actual controls; preserve deep links and history; focus selected control without applying a change. |
| V14 | Settings Finder | Escape and focus recovery in compact Settings; keep sections reachable at fractional scale; omit unavailable/sensitive control data; zero-state recovery and original three sizes/dark/light regression. |
| V15 | Bookmark Library | Search across existing folders; match domain or URL; distinguish empty from no-results; preserve folder actions without losing query. |
| V16 | Bookmark Library | Filter to a folder without moving items; sort display by title or host without changing bookmark-bar order; offer exact folder context for duplicates; handle stale snapshot/load failures with keyboard recovery. |
| V17 | Shortcut Reference | Browse actual supported shortcuts inside browser; group by job; support OS-appropriate glyphs and plain-text names; search command label and key names. |
| V18 | Shortcut Reference | Deep-link to a command section; allow copying a chord as text without simulating it; reveal unavailable/mismatched-platform chords clearly; guard keyboard flow, alternate themes and short window overlap. |
| V19 | Task References | Explicitly attach the active site to the selected existing task; persist link metadata per account; cap and deduplicate links; open only when selected. |
| V20 | Task References + final integration | View task references without editing scheduling; remove a reference without deleting the task; preserve task sort/three-task New Tab and Pomodoro state; branch-level keyboard and scale recovery checks across persisted links after restart. |

## Owner-added scope: AI sidebar evidence quality

Treat this as an additional browser improvement, not a replacement for any of the ten features or a reason to call more milestone versions complete. [Chrome’s shared-tab controls](https://support.google.com/chrome/answer/16283624) show the value of displaying the current source and letting the person stop sharing. [Edge’s browser-context controls](https://support.microsoft.com/en-us/edge/copilot/how-context-clues-work-copilot-edge) distinguish a lightweight label from providing content for an answer. [Dia’s security notes](https://www.diabrowser.com/security) make provider-bound content an explicit category. Dexerion keeps its existing opt-in page setting and separate all-tabs consent, with no browsing-history context added.

Acceptance: the source label follows the active tab without extracting content; capture only on a sidebar send that uses page context; include short meaningful selections already allowed by the selection setting; prioritize matching portions of long pages under the existing character limit; refuse stale documents and disabled sites; preserve the explicit Full page option; prove the exact outgoing evidence and absence of unrelated tabs through a loopback mock. The ranking check is lexical, not a promise of semantic completeness.

## Required checks

Every candidate: clean branch-only diff; test each of the four behavior changes, negative cases and baseline regression; run unit/static/source verification and the relevant production renderer integration using temporary fixtures. Inspect captured screenshots at the actual state being changed and at a narrow viewport. Store reproducible commands, exact candidate SHA, inputs, pass/fail, and limitations in the test ledger. If a gate can't run, keep that version pending. Avoid counting a test assertion, a cosmetic rename or documentation alone as an improvement.

Before public-release recommendation: true native Windows/Linux window focus and stacking, profile compatibility and restart, profile isolation, update/installer rehearsal and signing readiness without promoting or releasing anything; verify boundaries instead of weakening them. Record any inherited issues or independent S1 movements. Final immutable-candidate read-only Codex review comes after the expanded upgrade has passed our own gates, never before; fix or disclose genuine blockers. A working browser build does not itself authorize publication.
