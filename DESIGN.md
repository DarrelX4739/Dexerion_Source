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

### Guided setup

First Welcome offers **Start setup** beside **Start Browsing**. It never
redirects into setup, and Settings still opens the same tour on demand.
Use one leading edge, the existing page palette, and a stable footer for
Theme, Accent colour, Default search engine, optional NVIDIA NIM, and Sizing,
followed by the existing sidebar-tool and shortcut steps. A setting can be
previewed without committing it. The theme preview includes the sidebar and
address bar while that setup tab is active; another tab or window uses the
saved theme. Theme, accent and Sizing each preview a sample New Tab and its left sidebar.
Sizing shows levels 0 to 10 in the sample without resizing the tour or
affecting websites. The NIM
step has its own Skip and opens the existing Assistant settings when asked;
the tour itself does not accept a key. Finish saves the choices changed in
the tour. Back retains previews and Skip setup discards them. A failed save
keeps the chosen values and lets the user retry.

New Tab uses a small cursive quote in its existing top-left position. The
crest, clock and search are about 25% larger on spacious screens, with
short- and narrow-window safeguards. Search stays centered, and the
task column and separate website zoom are unchanged.

Use dark monochrome surfaces, restrained borders and SC Teal (#1F6F6B) for intentional product branding. Use the original logo on the dark Welcome page. Keep saved accent and skin selection semantics. A selected tab and keyboard focus remain legible with a low-contrast saved accent or in grayscale.

The sidebar includes Focus timer, Tasks, Quick notes, Stopwatch and Now
Playing. Focus timer and Tasks retain their existing presentation.
Stopwatch uses a scalable elapsed-time readout and explicit status; audio
controls are scoped to browser tabs in the current window. The sidebar
does not include Calculator, World clock, Dice and coin, Text tools or
Unit converter. Removing those panels does not change Dexi’s skills.

Dexi defaults to 540 logical pixels on roomy windows. Older stored defaults
follow the new size, and resized widths still save per account. Keep existing
narrow-window page reserves. Conversation typography grows within Dexi and
still follows Sizing; tab chrome, report previews and website zoom do not.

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

## Installed-build New Tab and responsive layout

The December 7 reference shows the compact 48px rail, a single 52px toolbar
and Dexi open alongside a 1152px-wide New Tab. Keep its 74px logo,
620×54px search field, three-column Starred cards and lower-right Tasks.
The default New Tab now shares one leading edge between its crest, search,
Dexi action and Starred shelf. On a wide desktop, Today sits above the
crest, with the clock and quote alongside one another. A saved rail width, text size, theme
or Dexi width still applies when a window opens.

When the native page is at most 1100px wide or 540px tall, place Today after
search and its AI action. The quote can then wrap without moving search
below the fold. At heights up to 540px use a shorter masthead. Below 261px,
show “Search” in the empty field and keep its full accessible name. The
responsive layout and wide Settings finder draw on UI_Test at `788515a`.
The default light theme uses the same launch, Library, Settings and Dexi
component geometry as the dark theme.

The Windows Electron check used disposable profiles and synthetic bookmarks.
Before the left-alignment change, search was at (266, 296) at 1152×970.
At 712×419 the dark-theme search moved from y=383 to y=160. At 161px
the bookmark grid fit the page without horizontal scrolling. Keyboard
activation of the Settings finder continued to move focus to its heading.


### Compact pinned pages

At 48px, saved items share one pin button instead of individual rail rows.
The button shows the active pin's icon, pin mark and existing accent, and still
opens the vertical list. The list stays inside the native rail, with pins before
saved-only stars. Opening and moving focus do not load pages. Unpin returns
the same tab to the normal list without deleting its saved bookmark. The
expanded grid and the browser's guarded sleeping policy are unchanged.

## Review: Tab Search and tabs with the same title

Use the existing Tab Search from the expanded rail footer without moving
Workspaces. The menu and shortcut remain available with the 48px rail.
Escape cancels a search with or without a typed query, returns keyboard
focus to the source, and does not pick a result. Selecting a result puts
focus on the chosen tab. Holding Escape does not dismiss a second layer.

On the narrow expanded rail, distinguish duplicate ordinary tab titles with
a small stable number rather than clipping both the title and the website.
The wide rail can add the hostname; assistive technology gets the hostname
and number at all widths. Saved pins and dormant tabs retain their existing
activation and sleep rules.

When the window is 650px wide or less and Dexi is open, leave 176px for
the page when the current rail and the assistant's 320px resize floor
allow it. Match the rendered panel edge to the native page edge. This is
a temporary docking limit, not a change to the saved assistant width.
A covering Report or Website still owns its preview and gives Chat its
focus and draft back on exit.

## Approved centered New Tab and bookmark access

The New Tab uses a centered wordmark, local clock and search. Tasks sit
directly below search, and the quote starts at the top left. The original
tracked uppercase Geist wordmark is back, with two small, static washes of
the saved accent fading into a neutral surface in each theme. Forced colours
suppress the washes. The profile control has its own space at the right
edge of the toolbar. Duplicate tabs no longer show numbered badges;
wide rails retain a hostname hint and assistive names remain distinct.

The removed New Tab shelf and toolbar star are presentation only. Keep the
sidebar's starred shortcuts, pinned tabs, optional bookmarks bar and
Bookmarks library. Options → Library offers **Toggle bookmark for this
page**; the existing bookmark shortcut still works. A deliberate choice
from the options menu must not be filtered as a duplicate keyboard event,
even during successive tab switches. Exercise the real native popup and
its accessible role, label, focus and hit target on both desktop platforms.

### Pinned section and Search cleanup

Unpin moves the same tab into the normal rail without closing or waking it.
The tab's saved shortcut no longer reappears as a pin-looking tile, including
after restart. The underlying bookmark and folder are retained; explicitly
pinning that page again restores the shortcut. The compact and expanded rails
share that rule. The separate Search with Dexerion AI surface and its Settings
entry are retired; regular browser search, Dexi chat and its Web Search tool,
and citations in existing chat history remain.

## Review: Dexi status and Snip

The established Dexi face stays visible independently of hover-only message
actions. A finished tool call shows an accessible check mark only on verified
completion; failures and unconfirmed history never get a success mark.

Snip reserves the browser's whole content surface for capture controls.
Area and Window capture the same frozen, window-owned composition, including
address bar, tab rail, current content and Dexi sidebar. Nothing is captured
from other apps or monitors. The toolbar starts at the bottom and can move out
of a selection. Full page still scrolls the current tab only; video recording
still leaves the rest of the window interactive, with a compact Stop strip.

New Tab shows the local weekday/date alongside the time, on the same baseline
and in the same display font. An unobtrusive middle dot separates the two.
The quote stays top-left, now in the same display family at a readable size.

The scaled New Tab keeps the same center column and upper-left quote. At
desktop sizes the wordmark is 38px, stamp 78px, date and clock 21px, quote
21.5px, attribution 15px, and search 768 × 67px when room permits. Task rows
and their controls scale with search. Short and very narrow windows still
use smaller, matching typography rather than clipping. The tab rail is
60px compact and 256px by default expanded, with larger visible labels,
favicons, Pin, New Tab and tool controls. Existing custom drawer widths
continue to be literal settings; the legacy 204px default opens at 256px.

In Auto, hovering over the pin area or any other rail area expands it.
A pointer-down already in progress completes before an Auto transition; a
deliberately open compact pin tray and the explicit Compact mode are stable.

## Orbit type and scale rebalance

Darrel approved the more distinctive Dexerion Sans Orbit specimen. This
locally bundled Geist derivative changes the shared UI and display families,
retaining the coloured surfaces, original icon artwork, Geist Mono, report
reading type, website styling and non-Latin/system fallbacks. Use 385 for
routine text, 460 for medium and 530 for headings. Retain a visible hierarchy
without a heavy wordmark or sidebar.

The earlier enlarged New Tab brand, clock, quote, search, tasks and rail
controls are approximately 90% of the preceding review build. The compact
rail is 54px, expanded default 230px, and default Dexi 432px. The last shipped
default values migrate once; saved nondefault widths and widths explicitly
selected after this revision remain literal. Keep the 320px Dexi floor and
its 176px page reserve, focus targets and native view placement. The default
toolbar controls, address field, shared body type and settings row type grow
by roughly 10%, with responsive breakpoints and input behavior preserved.
