# S1.0.1 browser research: evidence and source register

This register supports the [ten-upgrade plan](../../S1_0_1_UPGRADES.md). It covers actual browser affordances, observed failure modes and keyboard/accessibility standards. No vendor's artwork or chrome was copied. User issue reports are first-person evidence of a scenario, not evidence of prevalence or proof it still reproduces. Official documentation describes intended behavior. Browser help, public first-party tracker reports and research are different evidence classes.

## Counts

| Exclusive bucket | Unique canonical URLs |
|---|---:|
| New individually reviewed and interpreted | 80 |
| New public issue bodies fetched and screened programmatically, not individually reviewed | 1,298 |
| New discovery-only leads (not read as supporting evidence) | 94 |
| **New distinct sources** | **1,472** |
| Prior evidence on S1, linked below and not counted as new | 545 |
| Total distinct across both | 2,017 |

**The 1,000-source goal was met for breadth, not for individual review:** 1,378 new records received at least a topical body screen or an individual interpretation. Eighty received new individual review. The implementation rests on the individual evidence and testing, not on the size of the index.

The table counts the union, not TSV row totals. Lowercase hosts, remove an initial `www.`, trim trailing path slash and ignore query/fragment; additionally lowercase GitHub paths. Then remove the prior ledger from all new buckets and give individual review precedence, then body screening, then discovery. Forty interpreted public-tracker reports are also in the machine-screened registers. The functional research lane overlaps with the UI and prior ledgers; overlapping URLs are counted once. No personal profile attributes or body dumps are included.

- [Prior S1 evidence](../browser-ui-evidence.tsv): 545 observations, including Dia, Arc, Zen, Safari, Firefox, Vivaldi and Brave.
- [UI review notes](reviewed-ui.tsv): 66 newly interpreted sources; Chrome, Edge and Opera supplement the prior browser coverage.
- [Functional source register](function-sources.tsv): 19 reviewed and 125 indexed across browser help, standards and research before cross-lane deduplication.
- [Search method](search-method.tsv) and `screened-*.tsv`: 31 GitHub issue queries, 1,755 result rows, 1,339 unique and relevant reports kept in the UI issue-body index. Exclusions: previously recorded or repeated links, thin reports, title/body topic mismatch, explicitly mobile-only reports and unrelated material. The screened reports are not individually adjudicated. Public issue bodies, sometimes capped at 6,500 characters, supported topic classification rather than quoted conclusions.

## What guided the upgrade choices

1. **Tab re-finding is not reorganisation.** [Chrome's address-bar scopes](https://blog.google/products-and-platforms/products/chrome/search-your-tabs-bookmarks-and-history-in-the-chrome-address-bar/), [Firefox View](https://support.mozilla.org/en-US/kb/how-set-tab-pickup-firefox-view) and [Vivaldi tab switching](https://help.vivaldi.com/desktop/tabs/tab-features/) make a visible distinction between finding an open tab and visiting a history/bookmark record. Dexerion's menu command searches only serialised state for this window, selects by ID, and does not complement its results with remote search.
2. **Keep focus and selected state separate.** The [WAI dialog](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/) and [combobox](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/) patterns inform keyboard traversal, explicit acceptance and focus restoration. [Floorp #1390](https://github.com/Floorp-Projects/Floorp/issues/1390) and [qutebrowser #8750](https://github.com/qutebrowser/qutebrowser/issues/8750) motivate verifying where the *next* key goes after dismissal.
3. **Protect the existing rail and close-target geometry.** [Google's desktop Chrome productivity release](https://blog.google/products-and-platforms/products/chrome/new-chrome-productivity-features/) frames vertical tabs as a response to illegible titles. [Zen #16439](https://github.com/zen-browser/desktop/issues/16439) motivates real view-edge tests during quick expand/collapse rather than changing browser geometry from screenshots alone.
4. **Preserve labels that communicate side effects.** [Mozilla's Downloads guide](https://support.mozilla.org/en-US/kb/where-find-and-manage-downloaded-files-firefox) distinguishes removing a record from deleting a file. Dexerion retains its confirmed Delete operation and its existing Pause/Resume/Retry/Open behavior, rather than renaming file deletion as mere record cleanup.
5. **Settings search should reveal, not change.** [Vivaldi's Settings](https://help.vivaldi.com/desktop/appearance-customization/settings/) and [Safari's Settings categories](https://support.apple.com/guide/safari/sfria1042d31/mac) motivate a focused input that lands users in the existing section without toggling anything. Preserve location history, aliases for user terms and deep links; exclude values, credential contents and input text.
6. **Keep SC Teal exact and reserve it for meaningful states.** [W3C focus appearance](https://www.w3.org/WAI/WCAG22/Understanding/focus-appearance) and [target size](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum) are test references, not certification claims. Test bright/dark/forced colors, actual pointer hit targets and keyboard focus. Do not turn button fills, gradients or rounded cards into a substitute for hierarchy.

Richer session restore, private cross-window suggestions, bookmarks synchronisation, automatically archiving tabs and copying a competitor's sidebar were deliberately not added.

## Deeper review for the major upgrade

The [major recovery and performance addendum](major-recovery-research.md) and [evidence ledger](major-recovery-sources.tsv) cover 51 body-level reviews and one discovery-only lead. After deduplication against prior ledgers and links in the major plan, 38 reviewed sources and one unreviewed lead are genuinely new. Some others deepen an already listed source, so do not mechanically add row counts. This pushes the conservative count of new individual reviews to **at least 118**; the 1,000-plus body-screened figure is still not a count of all individually reviewed sources.
