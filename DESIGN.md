# Dexerion design

## Browser chrome

### Browser dialogs and tab menus

Release highlights live in Settings → About and stay tied to the bundled
release. Browser confirmations, permission requests and errors use the
shared surface, type and focus tokens. Destructive confirmations focus
Cancel and site permission prompts focus Deny. The tab context menu uses
the existing Dexerion menu surface, with pointer and keyboard access to
the same actions. File pickers and other system services keep their
platform UI.

Dexi uses the shared neutral surface for routine approvals, capabilities and
questions. Destructive confirmations retain a warning treatment and initially
focus the decline action. Escape dismisses the prompt, and Skip discards a
draft answer. The sidebar menu supports arrow keys, Home, End and Escape.
On compact Settings pages, a search with several matches opens the section
list. Enter opens the active match and moves focus to its heading.
Settings separates a saved provider key from a successful connection test
and keeps retry available after an error.

The webpage is the main surface. The vertical rail works as its index. The selected tab has one filled row, a stronger title and a short, squared accent mark on the page edge. Group membership has a separate thin leading seam in the existing group color. Use disclosure, the group name and the count to keep group structure readable independently of color. Keep New Tab visible while scrolling, with a label in the expanded default rail and its icon in the compact rail.

Use dark monochrome surfaces, restrained borders and SC Teal (#1F6F6B) for intentional product branding. Use the original logo on the dark Welcome page. Keep saved accent and skin selection semantics. A selected tab and keyboard focus remain legible with a low-contrast saved accent or in grayscale.

The toolbar uses separate 32px buttons and a recessed persistent address field. Keep control order and popup anchors on their existing elements. The fork retains its toolbar layout so the in-window suggestion panel is not clipped by a scrolling toolbar. Keep the wider layout and each alternate skin's established sizing. Use solid menu and editor surfaces, square swatches with a visible selection ring, and distinct drag indicators. A solid horizontal rule shows insertion and a dashed rectangle shows grouping. Keep the native click and drag handlers as the source of these states.

Dexi marks the existing AI toolbar button and the empty conversation. The button uses a head crop and the empty conversation uses a full idle pose from the supplied Dexi Robot Pixel Art Sprite Atlas. Both assets are static, retaining the original expression and teal details. Keep the accessible name on the control and the image decorative. The primary Dexerion mark remains the product logo.

## References

- Use stable sidebar hierarchy and explicit disclosure. [Arc tour](https://www.youtube.com/watch?v=sKUdS1LUzhs) · [Arc pinned tabs](https://resources.arc.net/hc/en-us/articles/19231060187159-Pinned-Tabs-Tabs-you-want-to-stick-around)
- Keep content central and preserve a stable chrome footprint. [Zen Compact Mode](https://docs.zen-browser.app/user-manual/compact-mode)
- Keep navigation and tab actions readable and discoverable. [Dia changelog](https://www.diabrowser.com/changelog) · [Opera vertical tabs](https://blogs.opera.com/news/2026/09/opera-turns-vertical-tabs-upside-down/)
- Preserve familiar location and search, plus established keyboard routes. [Safari Search](https://support.apple.com/guide/safari/search-sfria1042d31/mac) · [Chrome shortcuts](https://support.google.com/chrome/answer/157179) · [Edge shortcuts](https://support.microsoft.com/en-us/edge/keyboard-shortcuts-in-microsoft-edge)
- Give grouping a cue distinct from moving between rows. [Vivaldi tab stacks](https://help.vivaldi.com/desktop/tabs/tab-stacks/)

## Review gates

1. Capture the exact baseline with at least 15 mixed tabs. Measure complete rows before scrolling on expanded, compact and short views.
2. Inspect matched rail and branded-page captures. Preserve full-row hit targets and test long and duplicate titles, loading, sleeping and pinned fixtures.
3. Launch address, menu, toolbar and editor states. Check independent controls, swatches and bookmark height.
4. Check normal text at 4.5:1 and meaningful focus indicators at 3:1. Test keyboard, mouse, reorder versus grouping, light and alternate skins, reduced motion and forced colors. Use 1200×800, 760×510, 600×390 and 480px where supported. The fork uses a 48px compact rail or a configurable expanded rail (176–300px, capped in narrow windows).
5. Run matched repeated baseline and candidate measurements for startup, New Tab, tab switching, rail expansion, long-list scrolling, drag and idle CPU/memory. Review visual evidence independently. Record separately any native window, popup, accelerators or performance gate that the renderer fixture cannot exercise.

## UI-DD review history

Base `cfe8aca4edd3f8e2a2c7548357c40bca4a2d79e1` restored the prior browser presentation. Astra High established the approved direction and captured the first two visual milestones. Darrel directed the implementation to continue on GPT-6.2 Sol for this task to conserve usage. The original UI-DD baseline used a 248px positioning allowance for the group editor beside a 204px rail and can lose keyboard focus when group disclosure rebuilds the list. Keep those baseline observations separate from candidate regressions.

## UI-DD-test group editor and AI identity

The native page begins at the rail width reported by the shell. Keep the group editor inside that rail with 8px side insets, wrap the nine colours in two rows, and keep it anchored when the list moves. Opening group options temporarily expands the rail without changing the saved preference. Preserve Enter to save and Escape to cancel. On the default 30px tab, the page-side mark is 2×12px and follows the saved accent. Row fill and title weight retain selection in grayscale, and forced colors use the system Highlight.

The sidebar shows a white person outline on the current accent disk for the user and the approved Dexi face for the assistant. Reply previews use the same artwork. In AI Search, the header and answer use the face, including while the answer is being prepared. The full-body idle pose fits the existing 54px hero mark. The composer keeps its existing face. All artwork is static.

## Beta: immediate content on New Tab

Keep the page's entrance and tile hover affordances, but do not stagger individual bookmark or task rows by their position in the library. These are usable controls, not decoration. A person who scrolls straight to a late item, tabs into it, or keeps it focused through a bookmark refresh must be able to see it immediately. This also applies when reduced motion is selected.

On intermediate-width New Tab pages, keep the clock and quote in the scrolling column. On wide pages their fixed corner rail reserves clear space before the bookmarks. A scroll into a long library must not leave the quote drawn over a card; keep existing quote visibility settings on narrow pages.

## Beta: use S-Release as the shell baseline

Use the neutral rail and flat toolbar from S-Release `c6f5918`. The connection
indicator and URL belong inside one recessed field; keyboard focus rings the
whole field. Normal tabs start at the top of the rail, and the selected row
uses a neutral fill and a page-edge accent. The saved pin grid and inline
Focus/Tasks remain in place. Keep the workspace, sidebar settings and pin
controls accessible together below the tools, instead of reserving two rows
above the tab list. The initial expanded width is 204px as in S-Release;
existing saved widths take priority. Beta retains its second address row
where necessary to keep long origins and enlarged text clear of native window
caption controls. Alternate skins use their own address-field presentation.

On a Settings surface of at least 980px, use the S-Release section index
beside the controls. Smaller pages keep a single column and a closed Sections
disclosure. Links jump within the existing page, preserve back navigation and
focus the heading. The Beta settings finder filters both the cards and the
index; it does not replace controls, hide other sections permanently or
require a reload. Keep old S-Release section links and Beta fragment links.

## UI_Test: a common visual language for Light and Dark

Alpha `0017c68` is the read-only baseline. Prefer a single recessed primary
field, ruled lists instead of a card per item, and consistent outline icons.
Keep selected, focused and hovered states distinguishable. Retain the
Dexerion logo, original type, SC Teal, native toolbar geometry, and existing
skin choices. The options menu keeps the original command order, shortcuts
and control names.

New Tab keeps Search primary without sacrificing the daily quote or the
three-row Tasks viewport. The compact default page uses a shared left edge
for the masthead, search and lists. The wide desktop page stays centered.
When the corner reading rail cannot fit, Today sits between the masthead
and Search with the full clock, date and quote. Search remains the primary
action and stays above the fold at normal compact sizes; if the quote wraps
in a very narrow pane, the page can scroll rather than cutting it off.
Settings and library pages use the same muted
text and dividing rules; AI Search follows the current browser theme.
Extensions brings installed items forward by shortening the setup sections,
keeps disabled names legible, and reserves the filled accent for the main
Store entry point without hiding permissions or recovery actions.
Files uses the same flat Library rows, with readable artifact types and
visible Open/Chat actions; the report document's own design is unchanged.
These are presentation changes, not new browser or assistant actions.

Reference principles: [Dia](https://www.diabrowser.com/changelog/windows)
for precise field alignment and visible focus; [Zen](https://docs.zen-browser.app/user-manual/compact-mode)
for space without hidden controls; [Arc](https://resources.arc.net/hc/en-us/articles/20498417809815-Arc-for-macOS-2022-Release-Notes)
for a clear pin boundary; [Safari](https://support.apple.com/guide/safari/ibrw1012/mac)
for familiar toolbar hierarchy; [Linear](https://linear.app/now/behind-the-latest-design-refresh)
for fewer ornamental layers and shared tokens.

Matched Light and Dark captures use the pinned Electron 44.11.6 Linux
source runtime, disposable profiles and synthetic content. The cloud
capture runner provides an external, test-only singleton shim. This evidence
does not qualify installed Windows, live providers, or release performance.
At an unusually narrow native page width, a compact fallback keeps both
search actions reachable even when the existing sidebar uses most of the
window. The full desktop layout is not intended for that remaining width.
