# Dexerion S1 evidence catalogue

Reviewed 29 November 2026 (Sydney). Start with [the release decisions and journeys](S1_FEATURE_DECISIONS.md); this file is the reference index behind them. **209 distinct documents** were mapped to an S1 decision or test. **206** were reviewed using passages returned by opening the primary document/PDF; **3**, clearly marked †, used substantive indexed passages from the issuing publisher/author when the direct page fetch failed. Reading a passage does not mean a cover-to-cover paper review. Search results used only for discovery, language mirrors, alternate versions of the same paper, and uninspected leads are not counted. The catalogue includes independently useful API and accessibility criteria from the same publisher; 209 is **not** a count of independent organizations or empirical trials.

## Evidence grades and limits

* **S — specification or formal guidance** (8): check the linked document’s publication status. A Working Group Note or draft is not a W3C Recommendation. The UAAG and privacy principles documents are used as design guidance; no compliance claim is made.
* **T — technical, authoring or security guidance** (128): from the body, framework maintainer, platform technical team or named reference project. Includes W3C’s informative Understanding/APG documents and MDN’s maintained API explanations. Technical requirements apply only to the versions and platforms that implement them; latest/master is not proof about Dexerion’s pinned dependencies.
* **P — product-owner documentation** (56): evidence of the documented behavior of that product, not proof of demand, superiority or the same behavior in Dexerion. Release notes and privacy notices are vendor claims, not independently audited.
* **R — original research or authors’ primary research report** (17): directional evidence for what deserves testing; methods, samples, products and dates vary. Older browsing studies justify protecting user journeys, not numerical forecasts about today's audience.

For transfer to S1: give the most weight to a relevant contract **verified in the exact candidate build**; competing product behavior and published studies shape priorities but never substitute for this proof. The item after “S1” is an inference/recommendation, not a quote, publisher endorsement, or measured outcome.

## Index by topic

- Accessible shell and controls: 34
- Browser host and extension boundaries: 20
- Extension compatibility: 18
- Everyday browser workflows: 35
- Privacy, action authority and trust: 34
- Responsiveness and resource measurement: 25
- Signed distribution and staged recovery: 12
- User studies and interaction design: 17
- Test practice and user-agent accessibility: 9
- Native task and timer behavior: 5

## Accessible shell and controls

**S001 · T** [Understanding Success Criterion 2.1.1: Keyboard](https://www.w3.org/WAI/WCAG22/Understanding/keyboard.html) — Most actions must have a keyboard route; inherently path-dependent input is the exception. **S1:** Verify every non-path-dependent sidebar and settings action without a mouse.

**S002 · T** [Understanding Success Criterion 2.1.2: No Keyboard Trap](https://www.w3.org/WAI/WCAG22/Understanding/no-keyboard-trap.html) — Keyboard users must also be able to exit a component they can enter. **S1:** Allow focus to leave the bookmark editor, task panel and timer controls using only keys.

**S003 · T** [Understanding Success Criterion 2.4.3: Focus Order](https://www.w3.org/WAI/WCAG22/Understanding/focus-order.html) — Sequential focus order needs to preserve meaning and operability. **S1:** Follow a coherent traversal order through sidebar, page and dialogs after the UI port.

**S004 · T** [Understanding Success Criterion 2.4.7: Focus Visible](https://www.w3.org/WAI/WCAG22/Understanding/focus-visible.html) — A visible indicator identifies the control that currently has keyboard focus. **S1:** Keep a visible focus indicator for icon-only actions in each theme.

**S005 · T** [Understanding Success Criterion 2.4.11: Focus Not Obscured (Minimum)](https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum.html) — Under the minimum criterion, author-created content must not completely obscure a focused control. **S1:** Open popovers and sticky headers must not entirely cover the currently focused control.

**S006 · T** [Understanding Success Criterion 1.4.3: Contrast (Minimum)](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) — Text contrast is assessed against the actual background; exceptions and thresholds depend on the content. **S1:** Measure bookmark titles, hints and settings copy against their actual backgrounds.

**S007 · T** [Understanding Success Criterion 1.4.11: Non-text Contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html) — Graphical objects and state indicators have contrast requirements distinct from those for text. **S1:** Check affordances and selected/focus states separately from text contrast.

**S008 · T** [Understanding Success Criterion 1.4.1: Use of Color](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html) — Color alone cannot be the sole means of conveying information. **S1:** Do not communicate overdue tasks, timer state or selected tabs through teal alone.

**S009 · T** [Understanding Success Criterion 1.4.4: Resize Text](https://www.w3.org/WAI/WCAG22/Understanding/resize-text.html) — Text must remain usable when enlarged; controls and labels count. **S1:** At 200% text size keep settings labels and the task/timer controls usable.

**S010 · T** [Understanding Success Criterion 1.4.10: Reflow](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html) — Enlarging content should not require scrolling in both dimensions for ordinary reflowable material. **S1:** Narrow the sidebar and enlarge text; long titles must not hide their controls.

**S011 · T** [Understanding Success Criterion 2.5.8: Target Size (Minimum)](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html) — The minimum pointer target criterion includes size, spacing and specific exceptions. **S1:** Measure compact sidebar buttons and evaluate spacing exceptions, not just icon glyph size.

**S012 · T** [Understanding Success Criterion 2.5.7: Dragging Movements](https://www.w3.org/WAI/WCAG22/Understanding/dragging-movements.html) — A drag interaction needs an accessible single-pointer alternative unless an exception applies. **S1:** Offer a non-drag way to reorder a bookmark or move a tab where that action exists.

**S013 · T** [Understanding Success Criterion 2.5.2: Pointer Cancellation](https://www.w3.org/WAI/WCAG22/Understanding/pointer-cancellation.html) — Designing for cancellation helps users recover from an inaccurate pointer press. **S1:** Click then move away from delete or stop before release; accidental presses should not commit early.

**S014 · T** [Understanding Success Criterion 2.5.3: Label in Name](https://www.w3.org/WAI/WCAG22/Understanding/label-in-name.html) — A visible control label belongs in its accessible name. **S1:** Spoken labels such as “Start timer” should match visible controls.

**S015 · T** [Understanding Success Criterion 4.1.2: Name, Role, Value](https://www.w3.org/WAI/WCAG22/Understanding/name-role-value.html) — Assistive technology needs programmatic access to names, roles, values and state changes. **S1:** Expose the checked state of tasks and expanded state of bookmark folders to assistive technology.

**S016 · T** [Understanding Success Criterion 4.1.3: Status Messages](https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html) — Relevant status changes should be available to assistive technology without a focus shift. **S1:** Announce task creation or timer completion without stealing focus or announcing every tick.

**S017 · T** [Understanding Success Criterion 3.3.2: Labels or Instructions](https://www.w3.org/WAI/WCAG22/Understanding/labels-or-instructions.html) — Inputs require labels or instructions for the user to complete them. **S1:** Make clear whether the timer duration field takes minutes and which task fields are required.

**S018 · T** [Understanding Success Criterion 3.3.1: Error Identification](https://www.w3.org/WAI/WCAG22/Understanding/error-identification.html) — Detected input errors must identify the problem in text. **S1:** An invalid timer duration or empty task must expose a specific error rather than silently doing nothing.

**S019 · T** [Understanding Success Criterion 3.2.1: On Focus](https://www.w3.org/WAI/WCAG22/Understanding/on-focus.html) — Merely receiving focus should not initiate an unexpected context change. **S1:** Moving focus across tab or bookmark controls should not unexpectedly commit an action.

**S020 · T** [Understanding Success Criterion 3.2.2: On Input](https://www.w3.org/WAI/WCAG22/Understanding/on-input.html) — Changing a control's value should not cause an unannounced change of context. **S1:** Changing font size must not navigate away or submit an unrelated settings form.

**S021 · T** [Understanding Success Criterion 2.2.1: Timing Adjustable](https://www.w3.org/WAI/WCAG22/Understanding/timing-adjustable.html) — Content-imposed time limits have adjustability requirements with defined exceptions. **S1:** Do not use the user-chosen Pomodoro duration as a reason to expire unsaved task edits.

**S022 · T** [Tabs Pattern | APG](https://www.w3.org/WAI/ARIA/apg/patterns/tabs/) — The tabs pattern recommends automatic activation only when panel display has no perceptible delay. **S1:** Separate focused and selected tabs; avoid auto-activation that blocks on waking a suspended renderer.

**S023 · T** [Toolbar Pattern | APG](https://www.w3.org/WAI/ARIA/apg/patterns/toolbar/) — Composite toolbars can use arrow keys among their controls and a predictable entry point. **S1:** Use coherent arrow navigation in any composite toolbar rather than forcing Tab through every item.

**S024 · T** [Tree View Pattern | APG](https://www.w3.org/WAI/ARIA/apg/patterns/treeview/) — Tree widgets distinguish navigating a hierarchy, expansion and item selection. **S1:** If folders are exposed as a tree, verify left/right expansion and focus versus selection.

**S025 · T** [Dialog (Modal) Pattern | APG](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/) — Modal dialogs move focus inside, contain it, and ordinarily return it when dismissed. **S1:** Check initial focus, constrained traversal, Escape and restoration for the wake-tabs prompt.

**S026 · T** [Menu Button Pattern | APG](https://www.w3.org/WAI/ARIA/apg/patterns/menu-button/) — A menu button exposes a menu and its expanded state and has defined keyboard actions. **S1:** Test keyboard opening, expanded state and transfer of focus into the bookmark action menu.

**S027 · T** [Combobox Pattern | APG](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/) — An editable combobox has distinct text entry, popup navigation and selection behavior. **S1:** Preserve arrow selection, Escape and typed input in search or an editable suggestions popup.

**S028 · T** [Disclosure (Show/Hide) Pattern | APG](https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/) — A disclosure pairs a trigger with the content whose collapsed or expanded state it controls. **S1:** Expose expanded state and a keyboard trigger when the task panel is collapsible.

**S029 · T** [Checkbox Pattern | APG](https://www.w3.org/WAI/ARIA/apg/patterns/checkbox/) — Space changes a focused checkbox's value. **S1:** A task's completion state must be operable by Space and readable as checked or unchecked.

**S030 · T** [Spinbutton Pattern | APG](https://www.w3.org/WAI/ARIA/apg/patterns/spinbutton/) — A numerical stepper exposes its value and keyboard increments. **S1:** Validate arrow increments and accessible min/max/current value if the timer has a numeric stepper.

**S031 · T** [Alert and Message Dialogs Pattern | APG](https://www.w3.org/WAI/ARIA/apg/patterns/alertdialog/) — Alert dialogs interrupt the current flow to obtain a response about something important. **S1:** Reserve interrupting confirmation dialogs for decisions that truly require attention.

**S032 · T** [Listbox Pattern | APG](https://www.w3.org/WAI/ARIA/apg/patterns/listbox/) — Listbox focus and selection depend on the selection model rather than being interchangeable. **S1:** In a font list, distinguish the highlighted option from the applied preference.

**S033 · T** [Tooltip Pattern | APG](https://www.w3.org/WAI/ARIA/apg/patterns/tooltip/) — A tooltip conveys supplementary information on focus or hover and is dismissible. **S1:** An icon tooltip must not replace the accessible name or trap focus.

**S034 · T** [Button Pattern | APG](https://www.w3.org/WAI/ARIA/apg/patterns/button/) — A command button and a stateful toggle button have different semantics. **S1:** Retain activation semantics through styling, including the distinction between a toggle and a command.


## Browser host and extension boundaries

**S035 · T** [Chrome Extension Support](https://www.electronjs.org/docs/latest/api/extensions) — Electron documents only partial Chrome extension support, per-session loading, unpacked input and no automatic restoration across exits. **S1:** Limit release claims to exercised APIs and browser versions; unpacked, per-session installation is not blanket Chrome Web Store support.

**S036 · T** [Class: Extensions](https://www.electronjs.org/docs/latest/api/extensions-api) — The session extension API exposes installation/readiness/removal events. **S1:** Exercise extension load, unload, readiness and session scoping; a visible icon is not proof an extension works.

**S037 · T** [Security](https://www.electronjs.org/docs/latest/tutorial/security) — Electron's own security checklist treats remote page content, permissions, navigation and IPC as distinct boundaries. **S1:** Protect untrusted website content behind an allowlisted bridge and permission checks before accepting a UI port.

**S038 · T** [Process Sandboxing](https://www.electronjs.org/docs/latest/tutorial/sandbox) — Chromium's sandbox limits renderer and other child processes; it is not equivalent to removing a JavaScript feature. **S1:** Keep renderer sandbox boundaries intact when comparing functionality across branches.

**S039 · T** [Context Isolation](https://www.electronjs.org/docs/latest/tutorial/context-isolation) — Context isolation separates the preload environment from the webpage and does not automatically make a broadly exposed API safe. **S1:** Expose narrow named operations rather than a general-purpose privileged bridge.

**S040 · T** [Performance](https://www.electronjs.org/docs/latest/tutorial/performance) — Electron recommends measuring startup and avoiding or postponing expensive work on the critical path. **S1:** Profile startup and expensive synchronous work before applying speculative backend rewrites.

**S041 · T** [Process Model](https://www.electronjs.org/docs/latest/tutorial/process-model) — Electron separates the main process, renderers and other services; their responsibilities differ. **S1:** Include browser, renderer and utility processes in measurements; one renderer is not a browser total.

**S042 · T** [webContents](https://www.electronjs.org/docs/latest/api/web-contents) — Web contents have navigation, destruction and renderer-failure lifecycle events. **S1:** Test navigation, crashed/render-process-gone and destruction paths without retaining dead views.

**S043 · T** [session](https://www.electronjs.org/docs/latest/api/session) — A session owns cookies/storage and permission behavior separately from an individual page view. **S1:** Check storage isolation, permission handlers and storage-clearing paths per session.

**S044 · T** [WebContentsView](https://www.electronjs.org/docs/latest/api/web-contents-view) — A WebContentsView is a view associated with web contents and a set of web preferences. **S1:** Retest stacking, resize and focus when porting a sidebar around embedded page views.

**S045 · T** [BrowserWindow](https://www.electronjs.org/docs/latest/api/browser-window) — Whether a window or its contents are background-throttled can alter timers and visibility behavior. **S1:** Test readiness, visibility and background throttling rather than forcing every page active.

**S046 · T** [contextBridge](https://www.electronjs.org/docs/latest/api/context-bridge) — The context bridge copies or proxies a limited set of supported values across isolated contexts. **S1:** Keep data crossing the preload bridge limited to explicitly declared operations and serializable inputs.

**S047 · T** [ipcMain](https://www.electronjs.org/docs/latest/api/ipc-main) — Main-process IPC supports message listeners and invoke/handle calls that can return a result. **S1:** Distinguish fire-and-forget events from calls that require acknowledged success, particularly task creation.

**S048 · T** [safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage) — Local secret storage depends on the OS backend; Linux configurations can offer a weaker fallback. **S1:** Do not describe local token encryption as equally strong on every OS backend; expose clear failure handling.

**S049 · T** [Class: DownloadItem](https://www.electronjs.org/docs/latest/api/download-item) — Downloads distinguish terminal completion/cancellation from interruption and expose lifecycle events. **S1:** Verify pause, cancellation, completion and dangerous path handling across the UI change.

**S050 · T** [powerMonitor](https://www.electronjs.org/docs/latest/api/power-monitor) — Power-monitor events distinguish OS suspend/resume and supported lock/idle states. **S1:** Test suspend/resume and lock transitions for timers, idle logic and updater retry.

**S051 · T** [process](https://www.electronjs.org/docs/latest/api/process) — Process-level memory accounting and available fields depend on the host platform. **S1:** Separate OS-dependent process memory figures; select and label one consistent family per comparison.

**S052 · T** [ProcessMetric Object](https://www.electronjs.org/docs/latest/api/structures/process-metric) — Electron's process metrics attach resource measurements to a process ID and process type. **S1:** Identify CPU and memory by process type and check OS-specific fields rather than looking only at the window renderer.

**S053 · T** [Accessibility](https://www.electronjs.org/docs/latest/tutorial/accessibility) — Electron supports accessibility trees and OS assistive technologies, with support affected by system state. **S1:** Manually verify the desktop app with an accessibility client rather than relying only on renderer unit tests.

**S054 · T** [net](https://www.electronjs.org/docs/latest/api/net) — Electron's net API uses Chromium's networking stack rather than Node's standard HTTP implementation. **S1:** Use the expected Chromium session/proxy/network behavior in update and download smoke tests.


## Extension compatibility

**S055 · T** [The "activeTab" permission | Chrome Extensions](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) — Chrome grants a temporary capability for the active tab after an explicit user gesture. **S1:** A toolbar click's temporary access is not permanent host access; test both granted and ungranted origins.

**S056 · T** [Declare permissions | Chrome Extensions](https://developer.chrome.com/docs/extensions/develop/concepts/declare-permissions) — Chrome distinguishes host permissions from other API permissions and offers optional permissions. **S1:** Keep host, required and optional permissions distinct in comparisons.

**S057 · T** [Content scripts](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts) — Content scripts run under specified match and execution rules and have isolated execution contexts. **S1:** Test actual page injection, match scope and isolation, not just a successful installation.

**S058 · T** [The extension service worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle) — Chrome extension service workers can be terminated and later restarted in response to events. **S1:** Refresh extension state after worker suspension; a permanently alive background script is an invalid assumption.

**S059 · T** [Match patterns](https://developer.chrome.com/docs/extensions/develop/concepts/match-patterns) — Match patterns have explicit scheme, hostname and path structure. **S1:** Include positive and negative scheme/host/path cases for injected extensions.

**S060 · T** [browser.storage | API](https://developer.chrome.com/docs/extensions/reference/api/storage) — The extension storage API defines different storage areas, persistence and quotas. **S1:** Test persistence across browser restarts and distinguish local from unavailable sync behavior.

**S061 · T** [browser.action | API](https://developer.chrome.com/docs/extensions/reference/api/action) — An extension action can have a popup, icon, badge and tab-specific state. **S1:** Verify toolbar icon, popup, badge and per-tab updates separately.

**S062 · T** [browser.permissions | API](https://developer.chrome.com/docs/extensions/reference/api/permissions) — Optional extension permissions can be requested and checked at runtime. **S1:** Test runtime optional grant, denial and removal using the host's actual support.

**S063 · T** [browser.tabs | API](https://developer.chrome.com/docs/extensions/reference/api/tabs) — Tab APIs expose operations and metadata subject to permissions. **S1:** Verify tab identifiers, activation ordering and permission-limited metadata on common extensions.

**S064 · T** [browser.runtime | API](https://developer.chrome.com/docs/extensions/reference/api/runtime) — Extension runtime APIs cover messaging, lifecycle events and connection management. **S1:** Exercise messaging, error paths and disconnects independently of content-script injection.

**S065 · T** [browser.scripting | API](https://developer.chrome.com/docs/extensions/reference/api/scripting) — Programmatic injection requires scripting access and permission for its target. **S1:** Test programmatic injection in a permitted ordinary page and confirm rejection on restricted pages.

**S066 · T** [browser.commands | API](https://developer.chrome.com/docs/extensions/reference/api/commands) — A shortcut can conflict with another extension or the host platform. **S1:** Check registered extension shortcuts against browser and OS shortcut conflicts.

**S067 · T** [browser.declarativeNetRequest | API](https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest) — Declarative request rules filter traffic without an extension intercepting the body of each request. **S1:** Treat declarative request filtering as its own compatibility class; do not infer support from basic extension UI.

**S068 · T** [browser.bookmarks | API](https://developer.chrome.com/docs/extensions/reference/api/bookmarks) — Chrome's bookmark API distinguishes tree nodes, events and protected top-level folders. **S1:** Check bookmark API event delivery when a user moves/removes a folder in the native sidebar.

**S069 · T** [browser.contextMenus | API](https://developer.chrome.com/docs/extensions/reference/api/contextMenus) — Menu items have context-dependent visibility and explicit click callbacks. **S1:** Verify right-click menu registration, visibility conditions and callback delivery.

**S070 · T** [browser.downloads | API](https://developer.chrome.com/docs/extensions/reference/api/downloads) — The downloads API exposes a download lifecycle and progress events to permitted extensions. **S1:** An extension that needs download callbacks is a separate test case from basic installation.

**S071 · T** [browser.sidePanel | API](https://developer.chrome.com/docs/extensions/reference/api/sidePanel) — Chrome's sidePanel is an extension API backed by a side panel surface; certain openings require a gesture. **S1:** Do not claim compatibility with Chrome's extension sidebar solely because Dexerion has its own sidebar.

**S072 · T** [Manifest - Incognito | Chrome Extensions](https://developer.chrome.com/docs/extensions/reference/manifest/incognito) — Chrome defines split and spanning modes for extensions in incognito windows. **S1:** Explicitly check extension access and private-session isolation instead of inheriting regular-profile grants.


## Everyday browser workflows

**S073 · P** [How Do I Export My Data from Arc? – Arc Help Center](https://resources.arc.net/hc/en-us/articles/25583851606039-How-Do-I-Export-My-Data-from-Arc) — Arc exports Spaces, folders and saved sidebar links; its Markdown link list is not a browser bookmark backup. **S1:** Protect exportable favorites, pinned items and folder hierarchy; a list of links is not a complete profile backup.

**S074 · P** [Glance](https://docs.zen-browser.app/user-manual/glance) — Zen's Glance is a temporary page preview that can be dismissed to return to the source. **S1:** Keep quick previews if already integrated, but do not add a new Glance-style overlay on release night.

**S075 · P** [Keyboard Shortcuts](https://docs.zen-browser.app/user-manual/shortcuts) — Zen publishes editable browser shortcuts as an alternative to pointer navigation. **S1:** Preserve established user shortcuts and test Windows bindings before introducing new ones.

**S076 · P** [Compact Mode](https://docs.zen-browser.app/user-manual/compact-mode) — Zen's compact mode can hide the tab sidebar until the user deliberately reveals it. **S1:** Compact mode hides chrome; defer layout-mode expansion rather than risking unreachable sidebar controls.

**S077 · P** [Window Sync & Recovery](https://docs.zen-browser.app/user-manual/window-sync) — Zen distinguishes recovery/synchronization between same-device windows from cross-device syncing. **S1:** Treat recovery after a window closes as a separate scenario from normal workspace switching.

**S078 · P** [Workspaces](https://docs.zen-browser.app/user-manual/workspaces) — Zen workspaces group tabs by activity and allow switching between sets. **S1:** Test that switching between workspaces restores the correct active tab and pinned entries.

**S079 · P** [Split View](https://docs.zen-browser.app/user-manual/split-view) — Zen allows multiple views to remain visible in a split and documents keyboard shortcuts for them. **S1:** Retest independent navigation, close and resize for split tabs; a successful single-pane smoke is insufficient.

**S080 · P** [Bookmarks](https://docs.zen-browser.app/user-manual/bookmarks) — Zen distinguishes bookmarking selected tabs into folders from merely keeping tabs open. **S1:** Keep bookmarks distinct from pinned or workspace tabs during migration and removal.

**S081 · P** [Dia Browser | Conversations, Context, and Chat](https://www.diabrowser.com/release-notes/1-6-0-conversations-context-chat) — Dia's chat release makes context available across surfaces through explicit attachment or mention routes. **S1:** Let people select or identify the context Dexi uses, rather than silently broadening a chat to unrelated pages.

**S082 · P** [Dia Browser | Organize your Tabs](https://www.diabrowser.com/release-notes/1-9-0-tab-groups) — Dia implements tab groups with add/remove and collapse/expand paths. **S1:** Keep explicit tab organization when importing styling; do not attach cosmetic groups without restoring membership.

**S083 · P** [Dia Browser | Everything in Its Place](https://www.diabrowser.com/release-notes/1-33-0-tab-performance) — Dia attributes improved tab navigation to bookkeeping and off-critical-path cleanup; this is vendor reporting, not comparative measurement. **S1:** Measure active tab switching under multi-tab load instead of declaring the sidebar faster because it looks lighter.

**S084 · P** [Workspaces](https://help.vivaldi.com/desktop/tabs/workspaces/) — Vivaldi lets users create an empty workspace or move an existing set of tabs into one. **S1:** Verify workspace membership across restart; presentation changes should not silently move tabs.

**S085 · P** [Tab Stacks](https://help.vivaldi.com/desktop/tabs/tab-stacks/) — Vivaldi tab stacks group tabs that can still be managed through other browser surfaces. **S1:** Preserve pre-existing grouped-tab behavior; do not multiply grouping concepts solely for parity.

**S086 · P** [Windows Panel](https://help.vivaldi.com/desktop/tabs/window-panel/) — Vivaldi's Windows Panel exposes a tree across multiple windows and their tabs. **S1:** Ensure sidebar actions target the selected window and tab, particularly in multi-window profiles.

**S087 · P** [Saved Sessions](https://help.vivaldi.com/desktop/tabs/session-management/) — Vivaldi defines sessions as named sets of tabs that can be saved and reopened later. **S1:** Distinguish saving a durable session from grouping currently open tabs.

**S088 · P** [Reading List Panel](https://help.vivaldi.com/desktop/panels/reading-list-panel/) — Vivaldi's Reading List is intended for temporary reading, rather than long-lived bookmark storage. **S1:** Reading-later status is not the same as a bookmark folder; only advertise the former if persisted and tested.

**S089 · P** [Quick Commands](https://help.vivaldi.com/desktop/shortcuts/quick-commands/) — Vivaldi Quick Commands can find open tabs, history and commands from one interface. **S1:** Keep a keyboard route for finding an existing action, but defer broad new command search.

**S090 · P** [Import and export browser data](https://help.vivaldi.com/desktop/tools/import-and-export-browser-data/) — Vivaldi documents import/export and transfer of whole profiles as different operations. **S1:** Test migrations with folders, Unicode and duplicate titles rather than only flat sample links.

**S091 · P** [Tab Selection](https://help.vivaldi.com/desktop/tabs/tab-selection/) — Vivaldi lets an explicitly selected set of tabs be stacked, tiled, bookmarked or pinned. **S1:** Limit bulk actions to the explicitly selected tabs; verify what scope is applied.

**S092 · P** [Bookmarks](https://help.vivaldi.com/desktop/bookmarks-speed-dial/bookmarks/) — Vivaldi bookmarks have destinations and folders reachable from the panel and bar. **S1:** Round-trip bookmark folders and order through create, rename, move and restart.

**S093 · P** [Tab Tiling in Vivaldi](https://help.vivaldi.com/desktop/tabs/tab-tiling/) — Vivaldi tab tiling presents multiple pages together rather than replacing the selected page. **S1:** When split view already exists, preserve the geometry of adjacent pages while showing or hiding the sidebar.

**S094 · P** [Chrome keyboard shortcuts - Computer - Google Chrome Help](https://support.google.com/chrome/answer/157179) — Chrome documents shortcuts for tabs, windows, the address bar and other focused controls. **S1:** Test standard navigation, tab recovery and address-bar shortcuts across foreground focus contexts.

**S095 · P** [Manage tabs in Chrome - Computer - Google Chrome Help](https://support.google.com/chrome/answer/2391819?hl=en&co=GENIE.Platform%3DDesktop) — Desktop Chrome documents opening, rearranging, grouping and switching browser tabs. **S1:** Test tab order and group state after moving, closing and recovering a tab.

**S096 · P · † indexed passage** [Use profiles in Safari on Mac](https://support.apple.com/en-gb/105100) — Safari profiles separate history, cookies, website data and other profile-specific items. **S1:** Treat a work grouping and a separate browsing identity as different things: clearly define what cookies/history are shared.

**S097 · P** [Tab groups in Firefox](https://support.mozilla.org/en-US/kb/tab-groups) — Firefox groups combine live tabs under labels and distinguish active or saved groups. **S1:** If groups can be saved or closed, test restoration separately from bookmark persistence.

**S098 · P** [Restore previous session - Configure when Firefox shows your most recent tabs and windows](https://support.mozilla.org/en-US/kb/restore-previous-session) — Firefox can restore regular sessions and pinned tabs, but intentionally excludes private sessions. **S1:** Restore normal tabs and pins after restart without resurrecting private windows or leaking their URLs.

**S099 · P** [Export Firefox bookmarks to an HTML file to back up or transfer bookmarks](https://support.mozilla.org/en-US/kb/export-firefox-bookmarks-to-backup-or-transfer) — Firefox offers an HTML export for bookmarks that can be imported elsewhere. **S1:** Use portable HTML bookmark export as a recovery path where implemented; do not label it a full settings backup.

**S100 · P** [Recover lost or missing Bookmarks](https://support.mozilla.org/en-US/kb/recover-lost-or-missing-bookmarks) — An apparently missing bookmark collection can actually be hidden or belong to a different profile. **S1:** Check real migration loss scenarios: the database can be intact even when a UI hides a toolbar or switches profile.

**S101 · P** [Restore bookmarks from backup or move them to another computer](https://support.mozilla.org/en-US/kb/restore-bookmarks-from-backup-or-move-them) — Firefox explicitly distinguishes replacing a bookmark collection from merging imported bookmarks. **S1:** Distinguish destructive restore from additive import; confirm intended behavior before replacing a user's collection.

**S102 · P** [Import Bookmarks from an HTML file](https://support.mozilla.org/en-US/kb/import-bookmarks-html-file) — Firefox's HTML import adds bookmarks to the library from a file. **S1:** Test importing nested HTML into an existing library without unexpected deletion.

**S186 · P** [Firefox Reader View for clutter-free web pages](https://support.mozilla.org/en-US/kb/firefox-reader-view-clutter-free-web-pages) — Firefox offers a simplified reader layout on supported pages and lets users adjust appearance. **S1:** Offer Reader only on supported articles and preserve reading preferences; do not claim universal page extraction.

**S187 · P** [Allow or block media autoplay in Firefox](https://support.mozilla.org/en-US/kb/block-autoplay) — Firefox can apply site-specific autoplay decisions in addition to a global choice. **S1:** A global autoplay choice and a per-site exception must survive a UI-only port independently.

**S188 · P** [Control your music, videos, and more - Google Chrome Help](https://support.google.com/chrome/answer/9692215) — Chrome allows media to continue while the user controls it from another tab or a separate picture-in-picture surface. **S1:** Treat media and picture-in-picture as active work even if their source tab is hidden.

**S189 · P** [Change text, image & video sizes (zoom) - Computer - Google Chrome Help](https://support.google.com/chrome/answer/96810?hl=en&co=GENIE.Platform%3DDesktop) — Chrome desktop distinguishes changing text/font size from zooming an entire page. **S1:** Keep page zoom independent from the shell or content font-size selector and label the scope in settings.

**S190 · T** [Watch video using Picture-in-Picture | Blog](https://developer.chrome.com/blog/watch-video-using-picture-in-picture) — The Chrome Picture-in-Picture guide describes entering and exiting the mode and tracking the active video. **S1:** Retest entering and leaving picture-in-picture and reattaching video to its original tab.


## Privacy, action authority and trust

**S103 · P** [Manage Enhanced Tracking Protection exceptions](https://support.mozilla.org/en-US/kb/manage-enhanced-tracking-protection-exceptions) — Firefox documents compatibility exceptions in tracking protection and controls for managing them. **S1:** Provide a path to reverse site-specific exceptions; avoid equating an exception on one site with global disablement.

**S104 · P** [Enhanced Tracking Protection in Firefox for desktop](https://support.mozilla.org/en-US/kb/enhanced-tracking-protection-firefox-desktop) — Stronger browser tracking protection can affect how embedded website content behaves. **S1:** Evaluate privacy protection with functional sites, not a tracker-block counter alone; stronger settings may affect compatibility.

**S105 · P** [Private Browsing - Use Firefox without saving history](https://support.mozilla.org/en-US/kb/private-browsing-use-firefox-without-history) — Private Browsing limits local traces but does not hide activity from all websites or networks. **S1:** Explain private browsing as local-history protection, not anonymity to sites or networks.

**S106 · P** [Brave Shields - Blocking Ads, Trackers & more | Brave](https://brave.com/shields/) — Brave exposes different shielding behavior for a site and describes several forms of tracking prevention. **S1:** Prefer per-site controls and observable compatibility behavior over an unexplained universal privacy switch.

**S107 · T** [Ephemeral third-party site storage | Brave](https://brave.com/privacy-updates/7-ephemeral-storage/) — Brave describes ephemeral third-party storage as a different tradeoff from blanket third-party blocking. **S1:** Retest third-party sign-in and embedded content if storage isolation changes; avoid experimenting with storage policy during a UI merge.

**S108 · T** [Debouncing | Brave](https://brave.com/privacy-updates/11-debouncing/) — Brave's bounce-tracking protections can modify navigation through intermediaries, including some affiliate links. **S1:** Do not rewrite affiliate or navigation URLs to imitate a competing feature without an explicit compatibility and privacy decision.

**S109 · T** [Forgetful Browsing | Brave](https://brave.com/privacy-updates/25-forgetful-browsing/) — Brave documents per-site “forgetful” behavior for discarding first-party site data. **S1:** Keep per-site ephemeral data controls separate from normal persistence; avoid unexpectedly clearing authenticated sessions.

**S110 · T** [Partitioning network-state for privacy | Brave](https://brave.com/privacy-updates/14-partitioning-network-state/) — Brave treats network-state partitioning separately from ordinary DOM storage or cookie partitioning. **S1:** Do not infer network-state privacy from cookie separation alone; stronger partitioning is its own engineering lane.

**S111 · P** [How to manage your camera and microphone permissions with Firefox](https://support.mozilla.org/en-US/kb/how-manage-your-camera-and-microphone-permissions) — Firefox documents permission prompts and user controls for stored site-specific camera and microphone decisions. **S1:** Let the user review and revoke site media grants; test denial and subsequent retry.

**S112 · P** [Site Permissions panel](https://support.mozilla.org/en-US/kb/site-permissions-panel) — Firefox's site permission panel can clear a site decision, returning it to the default. **S1:** Distinguish a browser-global default from an individual site's override.

**S113 · P** [Manage optional permissions for Firefox extensions](https://support.mozilla.org/en-US/kb/manage-optional-permissions-extensions) — Firefox distinguishes optional extension permissions needed when specific features are exercised. **S1:** Test add-on optional permissions independently from ordinary site permissions.

**S114 · P** [Dia Browser Privacy Policy](https://www.diabrowser.com/privacy) — Dia's policy distinguishes categories and uses of data rather than promising that everything remains local. **S1:** Document what tab or chat data leaves the device, for what purpose, and which S1 settings actually control it.

**S115 · P** [Dia Browser | Security](https://www.diabrowser.com/security) — Dia describes controls over local chat, history and synchronized data. **S1:** Communicate context-sharing boundaries separately from ordinary browser history and permissions.

**S116 · T** [LLM03:2026 Excessive Agency - OWASP Gen AI Security Project](https://genai.owasp.org/llm2026/llm032026-excessive-agency/) — OWASP attributes excessive agency to overly broad functionality, permissions or autonomy. **S1:** Bound Dexi to typed, least-privilege task and timer actions; use user intent, not just free-form model text, to authorize mutation.

**S117 · T** [LLM01:2026 Prompt Injection - OWASP Gen AI Security Project](https://genai.owasp.org/llm2026/llm012026-prompt-injection/) — OWASP identifies indirect instructions in retrieved content as a risk for model-integrated applications. **S1:** Page and extension text are untrusted data, not authorization to start timers or create tasks.

**S118 · T** [LLM10:2026 Improper Output Handling - OWASP Gen AI Security Project](https://genai.owasp.org/llm2026/llm102026-improper-output-handling/) — OWASP recommends validating model outputs before downstream systems interpret or act on them. **S1:** Validate tool outputs and inputs against a narrow schema before touching native state.

**S119 · T** [LLM02:2026 Sensitive Information Disclosure - OWASP Gen AI Security Project](https://genai.owasp.org/llm2026/llm022026-sensitive-information-disclosure/) — OWASP identifies unauthorized disclosure through application outputs and integrations as a distinct risk. **S1:** Default-deny private or unrelated page context and avoid copying sensitive data into logs.

**S120 · T** [Guidelines for Human-AI Interaction - Microsoft HAX Toolkit](https://www.microsoft.com/en-us/haxtoolkit/ai-guidelines/) — The HAX guidelines emphasize setting expectations, resolving uncertainty and making correction efficient. **S1:** Acknowledge ambiguous commands, enable correction and state what the tool actually did.

**S155 · T** [Tracking Prevention in WebKit | WebKit](https://webkit.org/tracking-prevention/) — WebKit describes multiple independent tracking defenses and conditions for third-party storage access. **S1:** Distinguish storage partitioning, tracking classification and browser policy; do not market all as private browsing.

**S156 · T** [Tracking Prevention Policy | WebKit](https://webkit.org/tracking-prevention-policy/) — WebKit's policy acknowledges compatibility concerns in the design of tracking prevention. **S1:** Explain managed privacy exceptions and their compatibility consequences rather than treating all blocking as equivalent.

**S157 · T** [Updates to the Storage Access API | WebKit](https://webkit.org/blog/11545/updates-to-the-storage-access-api/) — WebKit documents a user-interaction-dependent flow for granting embedded origins access to storage. **S1:** Test an embedded sign-in flow that requests storage access via user interaction.

**S158 · T** [Site Isolation](https://www.chromium.org/Home/chromium-security/site-isolation/) — Chromium site isolation places cross-site documents into separate processes under its platform policy. **S1:** Leave isolation protections intact; reducing the number of processes is not a worthwhile win if cross-site separation is weakened.

**S159 · S** [Permissions](https://www.w3.org/TR/permissions/) — The Permissions specification models availability, prompting and permission states for powerful features. **S1:** Test the full prompt, grant and denial progression for a site permission, including revocation.

**S160 · S** [Permissions Policy](https://www.w3.org/TR/permissions-policy/) — Permissions Policy lets embedder and document policies constrain web-platform features. **S1:** A top-level site policy may restrict embedded content independently of a stored user grant.

**S161 · S** [Screen Capture](https://www.w3.org/TR/2026/WD-screen-capture-20260716/) — Screen Capture exposes a user-selected display or window as media tracks, distinct from simply rendering a visible page. **S1:** Do not classify screen capture as idle when deciding whether it is safe to suspend a tab.

**S162 · S** [Privacy Principles](https://www.w3.org/TR/privacy-principles/) — W3C's privacy principles distinguish data minimization and meaningful user control from mere notice. **S1:** Minimize the tab data exposed to a model; be clear about why a datum is needed and who receives it.

**S163 · P** [Browse InPrivate in Microsoft Edge](https://support.microsoft.com/en-gb/edge/browse-inprivate-in-microsoft-edge) — Microsoft documents InPrivate's limits, including retained downloads and what activity may remain externally visible. **S1:** Do not promise private windows erase downloads or outbound disclosures; test and explain the exact boundary.

**S164 · P** [Change and customize sync settings in Microsoft Edge](https://support.microsoft.com/en-us/edge/change-and-customize-sync-settings-in-microsoft-edge) — Microsoft Edge lists syncable data types and requires explicit sign-in/sync configuration. **S1:** Separate local persistence from cross-device syncing in wording and QA; a settings toggle alone proves neither.

**S165 · P · † indexed passage** [Customize settings for each website in Safari on Mac - Apple Support (IE)](https://support.apple.com/en-ie/guide/safari/ibrw7f78f7fe/mac) — Safari permits website-specific settings, including page zoom and treatment of site features. **S1:** If an individual site can override Reader, autoplay or media settings, preserve those choices during migration.

**S205 · T** [Permissions request chip | Blog](https://developer.chrome.com/blog/permissions-chip/) — Chrome's permission-chip design draws on observed prompts that were frequently ignored. **S1:** Ask for notification permission in context; do not attach an unrelated prompt to first launch.

**S206 · T** [One-time permissions in Chrome | Blog](https://developer.chrome.com/blog/one-time-permissions) — Chrome distinguishes one-time and more persistent site grants. **S1:** Keep “allow once” distinct from permanent grants if that scope already exists.

**S207 · P** [Extensions in Private Browsing](https://support.mozilla.org/en-US/kb/extensions-private-browsing) — Firefox lets users choose whether extensions run in private windows. **S1:** Exercise explicit approval to run an extension in private windows.

**S208 · P** [About permission request messages for Firefox extensions](https://support.mozilla.org/en-US/kb/permission-request-messages-firefox-extensions) — Firefox documents the information and capabilities that requested extension permissions can expose. **S1:** Explain extension access in terms users can act on before granting it.

**S209 · P** [Why are some add-ons not allowed on sites restricted by Mozilla?](https://support.mozilla.org/en-US/kb/quarantined-domains) — Firefox imposes restrictions on extension execution for certain sites independently of ordinary extension installation. **S1:** Verify that restricted/internal surfaces remain restricted even for otherwise permitted add-ons.


## Responsiveness and resource measurement

**S121 · P** [Personalize Chrome performance - Google Chrome Help](https://support.google.com/chrome/answer/12929150) — Chrome can deactivate inactive tabs and reload them on return; user settings and site exceptions matter. **S1:** Retain active-use exceptions and report browser performance settings alongside results; inactive-tab gains do not establish universal wins.

**S122 · T** [Microsoft Edge Browser Policy Documentation SleepingTabsEnabled | Microsoft Learn](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-policies/sleepingtabsenabled) — Edge uses activity heuristics to avoid sleeping useful background work and allows site exclusions. **S1:** Protect audio, streaming and useful background activity; compare against Edge's real default sleep settings.

**S123 · T** [Fix High CPU or memory usage in Microsoft Edge browser - Microsoft Edge | Microsoft Learn](https://learn.microsoft.com/en-us/troubleshoot/microsoft-edge/performance/edge-high-cpu-memory) — Microsoft recommends inspecting per-process Browser Task Manager data and isolating sources of high usage. **S1:** Compare process-tree and per-tab diagnostics under an explicitly specified workload.

**S124 · P** [Memory Saver](https://help.vivaldi.com/desktop/tabs/memory-saver/) — Vivaldi can reclaim memory by hibernating idle tabs, which later need restoring. **S1:** Measure memory and the cost of returning to a hibernated tab as paired outcomes.

**S125 · T** [Page Lifecycle API | Web Platform](https://developer.chrome.com/docs/web-platform/page-lifecycle-api) — The Page Lifecycle guidance distinguishes hidden, frozen, discarded and restored documents. **S1:** Treat hidden, frozen and discarded as different states; exercise restoring the right page after a discard.

**S126 · T** [Back/forward cache | Articles | web.dev](https://web.dev/articles/bfcache) — The back/forward cache can restore a page snapshot on history navigation without a full fresh load. **S1:** Keep back/forward restoration and scroll/form state under test after changes to navigation listeners.

**S127 · T** [What developers need to know about Chrome's Memory and Energy Saver modes | Blog](https://developer.chrome.com/blog/memory-and-energy-saver-mode) — Chrome distinguishes discarding inactive content for memory from its energy-saving behavior. **S1:** Read or wake sleeping tabs only when needed and accepted; recognize that activation may reload a discarded page.

**S128 · T** [Introducing the JetStream 3 Benchmark Suite | WebKit](https://webkit.org/blog/17899/introducing-the-jetstream-3-benchmark-suite/) — JetStream measures JavaScript and WebAssembly workloads; it is a throughput/latency suite, not an OS resource meter. **S1:** Use a JS/WebAssembly throughput workload only for that comparison; it is not a RAM or startup benchmark.

**S129 · T** [Speedometer 3.0: The Best Way Yet to Measure Browser Performance | WebKit](https://webkit.org/blog/15131/speedometer-3-0-the-best-way-yet-to-measure-browser-performance/) — Speedometer combines web-app workloads to characterize responsiveness, not total resident memory. **S1:** Measure end-to-end web-app responsiveness separately from browser-shell and process-tree metrics.

**S130 · T** [Announcing MotionMark 1.3 | WebKit](https://webkit.org/blog/14908/motionmark-1-3/) — MotionMark exercises graphics rendering under load and is a benchmark, not a direct GPU utilization reading. **S1:** Use a graphics benchmark for rendering throughput and do not substitute its score for GPU memory or energy measurements.

**S131 · T** [Chromium Docs - MemoryInfra](https://chromium.googlesource.com/chromium/src/%2B/HEAD/docs/memory-infra/README.md) — Chromium's memory tracing distinguishes private, proportional, resident and other memory definitions. **S1:** Use proportional/private accounting where appropriate and label platform and accounting method to avoid summing shared pages repeatedly.

**S132 · T** [Chromium Docs - Memory Benchmarks](https://chromium.googlesource.com/chromium/src/%2B/main/docs/memory-infra/memory_benchmarks.md) — Chromium documents different memory benchmarks and what runtime scenarios they cover. **S1:** Take controlled lifecycle snapshots rather than cherry-picking a transient minimum.

**S133 · T** [Interaction to Next Paint (INP) | web.dev](https://web.dev/articles/inp) — INP measures an interaction through to a subsequent paint, not only the event-handler runtime. **S1:** Measure the delay until an interaction is painted, not just handler execution time.

**S134 · T** [Why lab and field data can be different (and what to do about it) | Articles | web.dev](https://web.dev/articles/lab-and-field-data-differences) — Controlled lab measurements and real-user field measurements can diverge for systematic reasons. **S1:** Separate controlled bench evidence from typical-user claims and disclose the tested device/site profiles.

**S175 · T** [Animations and performance | Articles | web.dev](https://web.dev/articles/animations-and-performance/) — Different animation properties traverse different amounts of the rendering pipeline. **S1:** Measure animation cost on a modest device; a visually similar transition may stress a different rendering pipeline.

**S176 · T** [Optimize long tasks | web.dev](https://web.dev/articles/optimize-long-tasks) — Long-running main-thread tasks can delay user input and other work; task splitting can improve responsiveness. **S1:** Break or avoid long main-thread tasks in startup and sidebar interaction paths based on a trace.

**S177 · T** [Avoid large, complex layouts and layout thrashing | web.dev](https://web.dev/articles/avoid-large-complex-layouts-and-layout-thrashing) — Forced synchronous layout and interleaving layout reads and writes can worsen interaction latency. **S1:** Check layout thrashing in large bookmark trees and tab lists before pursuing a C++ port.

**S178 · T** [Page Visibility API - Web APIs | MDN](https://developer.mozilla.org/en-US/docs/Web/API/Page_Visibility_API) — The Page Visibility API signals when a document is hidden or visible. **S1:** Hidden is not closed: update animation and polling based on visibility without losing state.

**S179 · T** [Window: setTimeout() method - Web APIs | MDN](https://developer.mozilla.org/en-US/docs/Web/API/Window/setTimeout) — Timer callbacks may occur later than scheduled, particularly in background contexts. **S1:** Do not calculate elapsed Pomodoro time by decrementing once per timer callback; background callbacks can be delayed.

**S180 · T** [Performance: now() method - Web APIs | MDN](https://developer.mozilla.org/en-US/docs/Web/API/Performance/now) — A monotonic timestamp differs from wall time, and ticking during OS sleep has implementation caveats. **S1:** Choose the clock for the requirement and test suspend behavior per platform, rather than assuming monotonic means identical across sleep.

**S200 · T** [Recording for Resource-based Analysis | Microsoft Learn](https://learn.microsoft.com/en-us/windows-hardware/test/wpt/recording-for-resource-based-analysis) — Microsoft describes distinct Windows Performance Recorder profiles for different categories of resource analysis. **S1:** Use a tracing configuration that matches the question: CPU, graphics, power and memory are distinct recordings.

**S201 · T** [Reference sets | Microsoft Learn](https://learn.microsoft.com/en-us/windows-hardware/test/wpt/wpa-reference-set) — Microsoft defines a reference set as memory touched over the scenario, rather than all process allocations. **S1:** A working-set footprint is specific to interval and workload; do not equate every private byte with memory actively referenced.

**S202 · S** [Event Timing API](https://www.w3.org/TR/event-timing/) — The Event Timing specification represents input-related events and groups related events into interactions. **S1:** Include input delay and rendering before the next frame when profiling interaction responsiveness.

**S203 · S** [Navigation Timing](https://www.w3.org/TR/navigation-timing/) — Navigation Timing exposes document-level navigation milestones rather than desktop process startup. **S1:** Track navigation landmarks separately from the time it takes the desktop process to become ready.

**S204 · S** [Paint Timing](https://www.w3.org/TR/2025/WD-paint-timing-20251020/) — Paint Timing distinguishes rendering of the first pixels from the first contentful rendering. **S1:** First paint and first contentful paint answer questions different from time to usable sidebar.


## Signed distribution and staged recovery

**S135 · T** [electron-builder: Auto Update](https://github.com/electron-userland/electron-builder/blob/master/website/docs/features/auto-update.md) — electron-builder's update guide describes build metadata, provider-specific publication and installed-client behavior. **S1:** Check the precise updater and release provider version used by S1; generated metadata and published artifacts must match the selected channel.

**S136 · T** [electron-builder: Windows Code Signing](https://github.com/electron-userland/electron-builder/blob/master/website/docs/features/code-signing/code-signing-win.md) — Windows code signing identifies a publisher for installer/executable signing, distinct from the updater's metadata protocol. **S1:** Keep Windows publisher signing separate from update authenticity and document the first-install trust experience.

**S137 · T** [electron-builder: Signed Update Manifests](https://github.com/electron-userland/electron-builder/blob/master/website/docs/features/signed-update-manifests.md) — Upstream electron-builder documents signed manifests as an additional defense beyond verifying an artifact checksum. **S1:** Bind release metadata to a pinned key and verify downloaded bytes independently; upstream master does not prove the pinned S1 dependency has this feature.

**S138 · T** [electron-builder: Key Rotation](https://github.com/electron-userland/electron-builder/blob/master/website/docs/features/key-rotation.md) — The upstream rotation guide treats trust continuity for already-installed versions as an explicit deployment problem. **S1:** Design a trusted overlap/rotation procedure before replacing a key that installed clients already trust.

**S139 · T** [Roles and metadata | TUF](https://theupdateframework.io/docs/metadata/) — TUF assigns metadata roles and binds target identifiers, hashes and lengths to trusted metadata. **S1:** Separate authority, target identity and freshness when reviewing the updater contract.

**S140 · T** [Security | TUF](https://theupdateframework.io/docs/security/) — TUF's security model addresses old metadata, inconsistent repositories and compromised trust components, not just bit flips. **S1:** Include replay, stale metadata, downgrade and interrupted download checks; do not claim full TUF compatibility for a custom manifest.

**S166 · T** [Verifying the integrity of a release - GitHub Docs](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/secure-your-dependencies/verify-release-integrity) — GitHub documents release and asset integrity verification; this is distinct from an app's own on-device installer checks. **S1:** Independently verify the GitHub-hosted release and its assets as a separate check from the in-app updater's trust chain.

**S167 · T** [Immutable releases - GitHub Docs](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases) — An immutable GitHub release protects attached assets and the associated tag from post-release alteration. **S1:** Consider immutable release assets and tags; changing assets in place complicates audit and reproducibility.

**S168 · T** [Best practices for securing your build system - GitHub Docs](https://docs.github.com/en/code-security/tutorials/implement-supply-chain-best-practices/securing-builds) — GitHub's build guidance treats credentials, build workflow integrity and signing as distinct controls. **S1:** Limit the release workflow's privilege; refuse untrusted PR code access to signing credentials.

**S169 · T** [Artifact attestations - GitHub Docs](https://docs.github.com/en/actions/concepts/security/artifact-attestations) — GitHub attestations can establish artifact provenance; they are not alone a desktop update mechanism. **S1:** Build provenance can document how a binary was built; it is not a substitute for installed-client verification.

**S191 · T** [Managing releases in a repository - GitHub Docs](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository) — GitHub distinguishes a draft release and its assets from publication; immutable release assembly has a recommended order. **S1:** Use a private/staged fixture or draft while testing; preparing S1 is not authorization to publish a public release.

**S192 · T** [SP 800-218, Secure Software Development Framework (SSDF) Version 1.1: Recommendations for Mitigating the Risk of Software Vulnerabilities | CSRC](https://csrc.nist.gov/pubs/sp/800/218/final) — NIST SSDF includes protecting software releases and mechanisms to verify their integrity. **S1:** Protect and archive release integrity information with the build; do not ask users to transmit private credentials for support.


## User studies and interaction design

**S141 · R** [From Tabs to Structures: Understanding and Supporting Web Page Management – Human Aspects of Software Engineering Lab, University of Zurich](https://hasel.dev/from-tabs-to-structures/) — A Zurich lab study found substantial variation in tab habits and investigated support for moving between temporary tabs and structured collections. **S1:** Compare persistent structures with transient tabs before adding another organizing surface; research is a direction, not proof of fit.

**S142 · R** [When Browsing Gets Cluttered: Exploring and Modeling Browsing Clutter](https://acris.aalto.fi/ws/portalfiles/portal/107553048/SCI_Ma_etal_CHI_2023.pdf) — A contextual study and survey of browsing clutter examined how navigation, organization and attention interact. **S1:** Browsing clutter has interacting cognitive and interface causes, so prioritize findability and recovery, not simply fewer visible tabs.

**S143 · R** [A study of tabbed browsing among mozilla firefox users](https://www.dgp.toronto.edu/~ravin/papers/chi2010_tabbedbrowsing.pdf) — Firefox-use logging and interviews examined why users maintain more than one tab, not just how many tabs remain open. **S1:** Test real parallel browsing patterns and backtracking before simplifying navigation to a single active tab.

**S144 · R** [Tabs.do: Task-Centric Browser Tab Management](https://lxieyang.github.io/assets/files/pubs/tabsdo-uist-2021/tabsdo-uist-2021.pdf) — The Tabs.do researchers tested organizing tabs around real tasks rather than a flat list of pages. **S1:** Evaluate whether named workspaces and native tasks already cover a task-centered workflow before introducing another tab manager.

**S145 · R** [Parallel Browsing Behavior on the Web - Microsoft Research](https://www.microsoft.com/en-us/research/publication/parallel-browsing-behavior-on-the-web/) — The researchers examined concurrent threads of web browsing, distinguishing them from purely linear navigation. **S1:** Treat background tabs as potential work context, not evidence of abandonment.

**S146 · R** [When the Tab Comes Due: Challenges in the Cost Structure of Browser Tab Usage](https://josephcc.com/paper/233987809) — Tab-cost research identifies competing reasons to leave a page open and to close it. **S1:** Tabs can function as reminders and saved context; do not close them silently to improve idle-memory measurements.

**S147 · R** [Keeping Found Things Found on the Web - Microsoft Research](https://www.microsoft.com/en-us/research/publication/keeping-found-things-found-web/) — An observational study found users employed methods beyond bookmarks to retain the relevance and reminder value of saved information. **S1:** Bookmarking alone may not remind users why something matters; keep bookmarks and explicit actionable tasks distinct.

**S148 · R** [Large Scale Analysis of Web Revisitation Patterns - Microsoft Research](https://www.microsoft.com/en-us/research/publication/large-scale-analysis-of-web-revisitation-patterns/) — Large-scale revisit logs and a survey showed people revisit pages on different schedules for different reasons. **S1:** People return to pages over different timescales; preserve both history and durable saved links.

**S149 · R · † indexed passage** [How People Revisit Web Pages: Empirical Findings and Implications for the Design of History Systems](https://grouplab.cpsc.ucalgary.ca/grouplab/uploads/Publications/Publications/1997-RevisitWeb.IJHCS.pdf) — A longitudinal web history study examined retrieval of previously visited pages and the cost of rebuilding a navigation path. **S1:** Protect straightforward backward navigation and history retrieval during sidebar porting; this older study is directional only.

**S150 · R** [Stuff I've Seen: A System for Personal Information Retrieval and Re-Use - Microsoft Research](https://www.microsoft.com/en-us/research/publication/stuff-ive-seen-a-system-for-personal-information-retrieval-and-re-use/) — A prototype and user study examined contextual clues for finding previously seen information. **S1:** Stable titles and contextual retrieval cues matter for finding previously seen items; do not auto-rename user bookmarks without consent.

**S151 · R** [Understanding is a Two-Way Street: User-Initiated Repair on Agent Responses and Hearing in Conversational Interfaces for PACM HCI - IBM Research](https://research.ibm.com/publications/understanding-is-a-two-way-street-user-initiated-repair-on-agent-responses-and-hearing-in-conversational-interfaces) — IBM researchers studied how users initiate repair when a conversational interface misunderstood something. **S1:** Support correction after a misunderstood assistant response rather than requiring users to learn a fixed command phrase.

**S152 · R** [Heuristic Evaluation of Conversational Agents](https://www.speechinteraction.org/CHI2021/papers/Heuristic%20Evaluation%20of%20Conversational%20Agents.pdf) — The conversational-agent study adapted and evaluated usability heuristics on conversational interfaces. **S1:** Evaluate the conversation flow, not just intent-label accuracy, when testing Dexi's actions.

**S153 · R** [[2309.14459] Bridging the Gulf of Envisioning: Cognitive Design Challenges in LLM Interfaces](https://arxiv.org/abs/2309.14459) — An LLM interface study found difficulties calibrating what a prompt-based system can do and how to communicate the intended task. **S1:** Avoid making users guess magic phrases; surface supported examples and clear limits without treating examples as the grammar.

**S154 · R** [Measuring the Privacy vs. Compatibility Trade-off in Preventing Third-Party Stateful Tracking](https://brave.com/research/files/storage-policies-www-2022.pdf) — The authors measured privacy and compatibility tradeoffs for third-party state and provide examples of broken widgets. **S1:** Browser tracking protections can trade off with real compatibility; retest logins and embedded widgets before changing defaults.

**S197 · R** [Understanding effort regulation: Comparing ‘Pomodoro’ breaks and self‐regulated breaks - Biwer - 2023 - British Journal of Educational Psychology - Wiley Online Library](https://bpspsychub.onlinelibrary.wiley.com/doi/10.1111/bjep.12593) — A one-day study compared self-regulated and systematic break schedules for students; its setting limits broad generalization. **S1:** Do not impose a focus schedule or promise productivity gains for everyone; preserve user-selected durations and the ability to stop.

**S198 · R** [Investigating the Effectiveness of Self-Regulated, Pomodoro, and Flowtime Break-Taking Techniques Among Students - PubMed](https://pubmed.ncbi.nlm.nih.gov/40723645/) — A separate short student intervention compared self-regulated, Pomodoro and Flowtime methods and did not establish a universal best schedule. **S1:** Treat Pomodoro and other break strategies as alternatives, not an evidence-backed mandate to add all modes.

**S199 · R** [Alice in Warningland: A Large-Scale Field Study of Browser Security Warning Effectiveness](https://research.google/pubs/alice-in-warningland-a-large-scale-field-study-of-browser-security-warning-effectiveness/) — A field study of browser warnings found user decisions varied depending on how warnings were presented. **S1:** Warning design changes behavior; distinguish an actionable update-authentication failure from a routine update notice.


## Test practice and user-agent accessibility

**S170 · T** [Easy Checks – A First Review of Web Accessibility | Web Accessibility Initiative (WAI) | W3C](https://www.w3.org/WAI/test-evaluate/preliminary/) — W3C's Easy Checks are a first inspection intended to uncover common accessibility problems, not a comprehensive audit. **S1:** Run manual first-pass keyboard, focus, zoom and contrast checks, then deeper assistive technology testing.

**S171 · S** [User Agent Accessibility Guidelines (UAAG) 2.0](https://www.w3.org/TR/UAAG20/) — UAAG describes accessibility of user agents, including their UI and access to rendered material; it is a Working Group Note. **S1:** Treat browser chrome, rendered content and user preferences as distinct accessibility surfaces; UAAG 2.0 is a W3C note, not a certification.

**S172 · T** [Trace viewer | Playwright](https://playwright.dev/docs/trace-viewer-intro) — Playwright traces retain actions, snapshots, logs and other diagnostic context to inspect a failing test. **S1:** Save traces for the updater dialog, task creation, timer and sidebar migration to distinguish automation errors from product failures.

**S173 · T** [Accessibility testing | Playwright](https://playwright.dev/docs/accessibility-testing) — Playwright notes that automated accessibility checks cannot identify every accessibility issue. **S1:** Combine automated accessibility scans with keyboard and screen-reader checks; passing automated scans does not establish accessibility.

**S174 · T** [Best Practices | Playwright](https://playwright.dev/docs/best-practices) — Playwright recommends isolated tests centered on user-visible behavior. **S1:** Exercise user-visible outcomes and isolated app state rather than tightly coupled CSS selectors.

**S193 · T** [Involving Users in Evaluating Web Accessibility | Web Accessibility Initiative (WAI) | W3C](https://www.w3.org/WAI/test-evaluate/involving-users/) — W3C recommends including disabled users in accessibility evaluation in addition to conformance review. **S1:** Real assistive-technology users can identify issues automated and standards-based checks miss; recommend a pre-release pilot.

**S194 · T** [Website Accessibility Conformance Evaluation Methodology (WCAG-EM) 1.0](https://www.w3.org/WAI/ER/conformance/ED-methodology-20131129) — WCAG-EM describes scoping, sampling and reporting a web evaluation; it is not an automatic certification. **S1:** Document evaluation scope, representative user flows and which complete processes were actually tested.

**S195 · T** [prefers-reduced-motion CSS media feature - CSS | MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/%40media/prefers-reduced-motion) — Reduced-motion preferences can signal a user request for less nonessential movement. **S1:** Check reduced-motion mode in the ported UI without making timer or update state invisible.

**S196 · T** [forced-colors CSS media feature - CSS | MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/%40media/forced-colors) — In forced-colors mode the user agent can substitute system colors for authored styling. **S1:** Use Windows forced-colors mode to verify visible focus outlines, selected-state indicators and task checkboxes.


## Native task and timer behavior

**S181 · P** [Add due dates and reminders in Microsoft To Do](https://support.microsoft.com/en-us/todo/add-due-dates-and-reminders-in-microsoft-to-do) — Microsoft To Do distinguishes when work is due from when the user should receive a reminder. **S1:** A due date and a reminder are distinct: a task with a due date must not implicitly send an unrequested notification.

**S182 · P** [Smart Due Date, Reminder Recognition in Microsoft To Do](https://support.microsoft.com/en-us/todo/smart-due-date-reminder-recognition-in-microsoft-to-do) — Microsoft To Do extracts some dates/reminders from typed task text and shows the interpretation. **S1:** Recognize varied task phrasing; when a date was parsed, expose that interpretation so it can be corrected.

**S183 · P** [Add steps, importance, notes, tags, and categories to your tasks](https://support.microsoft.com/en-us/todo/add-steps-importance-notes-tags-and-categories-to-your-tasks) — Microsoft To Do treats steps, notes and categories as additional task attributes rather than the task title itself. **S1:** Preserve the original user's task text even when optional metadata is not recognized; do not invent unsupported fields.

**S184 · P** [Focus: Stay on Task Without Distractions in Windows](https://support.microsoft.com/en-us/windows/experience/focus-stay-on-task-without-distractions-in-windows) — Windows focus sessions can notify at completion and can be ended before the scheduled end. **S1:** Treat focus sessions, break timing and notifications as separate states; ending a session must not erase tasks.

**S185 · P** [Set timers in Clock on Mac - Apple Support](https://support.apple.com/guide/clock-mac/set-timers-apdw3d5aebf9/1.1/mac/27) — Apple Clock lets a user pause and resume a running timer and select how it ends. **S1:** Test pause, resume, cancel and finish independently with manual and Dexi entry paths.


## Reproducibility

The companion [CSV](S1_SOURCE_CATALOGUE.csv) contains the same records with stable identifiers, canonical source links, review method, evidence grade, observation and S1 use. The only locale-limited links kept are the source actually reviewed where no directly retrievable canonical US version was available. All entries were screened for relevance to a concrete release journey; multiple references that reach similar conclusions are **not** counted as independent experimental corroboration. The browser feature comparisons in the decision memo describe an implementation choice, not a claim of validated superiority.
