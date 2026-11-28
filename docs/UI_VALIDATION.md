# Dexerion desktop UI: verification and handoff

**Development branch:** `dev-T`. **UI baseline:** `9bc9ce06ab515ffc3fe9095c179672e27aaa8d71` (includes the separate updater). **Final tested product code:** `ee43e855518504f329486918f2c79ce6bb48788a`. This is a development candidate, not a signed release or a claim that an installed OS window passed testing.

## What changed and why

| Surface | Decision | What remains intact |
| --- | --- | --- |
| Vertical rail | Give the workspace their tab rows back. Keep the selected row neutral, its page-edge mark distinct from the group seam, and its 24px close target aligned. The timer displays its time and three labeled monochrome transport controls; settings live behind one disclosure. | Original tab binding, drag targets, sorting, tab scrolling, sticky New Tab, all work/break/sound/volume/blocklist settings and timer actions. |
| Toolbar and groups | Keep every action rather than shrink the current site into a scheme. Reserve legible origin width on short windows; focus reveals a complete overflow button. Refit the editor beside the page boundary. Present nine group colors via a click/keyboard/hover disclosure. | Original navigation order, URL editing, focus return, saved group colors, menu handlers, extension controls and browser canvas. |
| First-party pages | Preserve the original New Tab composition and type; refine borders and reading order, not its identity. Index 11 Settings sections, reuse disclosure in Appearance/report design, use row-based Library surfaces. Give the assistant key setup an unobscured action and a readable link. | Clock, daily quote, original logo/fonts, search, Starred access, ranked tasks, existing theme choices, Dexi artwork, report creation and all settings destinations. Existing saved colors are not overwritten with the fresh-profile SC Teal default. |
| Typography | Small is the original appearance. Medium and Large resize first-party type without changing page zoom. On websites they enlarge **supported, inheriting reading text**, not the entire page. A separate, conservative user-origin rule for plain text preserves its monospace presentation. | Site-authored sizes and stored zoom, browser input/caret, CSS-hidden text and print. Closed or discarded tabs are not woken just to change a setting. |

The prior [plan](../plan.md) was committed separately at `7ec5d22`. The [evidence ledger](research/browser-ui-evidence.tsv) has **545 distinct URLs**, split across 395 issue-body observations, 129 product/help/technical sources and 21 first-person accounts. It is targeted qualitative evidence, **not 545 customer reviews** or evidence of prevalence. It includes contrary preferences; for example, density complaints can reflect either overcrowding or a preference for smaller controls. See the plan for original-source examples, selection method and limitations.

## Matched evidence

All comparisons show actual Dexerion renderer/preload code in **sandboxed offscreen Electron 44.4.5, Chromium 152.0.7977.130**, with deterministic synthetic data and a synthetic article. No installed Windows/Linux window or personal profile is depicted. Screen geometry, data, article and original type are matched; differences in caret, scrollbar/antialias timing or the fixture article's paint are not claimed as product changes.

- [Desktop rail and timer](research/visuals/Dexerion-Desktop-Before-After.png)
- [Short-window rail, timer and sticky New Tab](research/visuals/Dexerion-Short-Window-Before-After.png)
- [Original New Tab](research/visuals/Dexerion-New-Tab-Before-After.png)
- [Settings navigation](research/visuals/Dexerion-Settings-Before-After.png)
- [Narrow address field at Small, Medium and Large](research/visuals/Dexerion-Narrow-Address-Type-Comparison.png)

| Matched window, seeded grouped workspace | Complete tab rows, before → after | Final rail width |
| --- | --- | --- |
| 1200 × 800, expanded | 7 → **13** | 204px |
| 1200 × 800, compact | 16 → **16** | 48px |
| 760 × 510, expanded | 4 → **7** | 204px |
| 600 × 390, expanded | 2 → **4** | 190px |
| 480 × 390, expanded | 2 → **4** | 168px |

Toolbar height remained **52px**; bookmark bar **30px**. The page kept its space on desktop; small-window rail contraction intentionally gives some width to the *page*.

**Independent critique → fixes.** Initial images showed clipped timer settings, an address bar that exposed only a scheme fragment, insufficient compact active-mark contrast, and a low-contrast no-key setup link. Review also revealed an overlapping assistant action and two simultaneous group disclosure glyphs at Large. Subsequent exact renders caught a last-menu keyboard focus edge clipping by 9px. All material chrome findings were corrected and rerendered. A native Astra Extra High reviewer approved the targeted corrected chrome at fixture scope, not as OS release certification. On the final code, the reviewer independently confirmed the revised Settings help wraps cleanly at Small/Large, the compact gutter is pixel-identical to the previously approved version, and the settled report palette is unchanged apart from a one-pixel edge strip. The compact active mark measured approximately 8.8:1 against its selected-row surface in the examined default render; this is not a claim that every color pair in every theme has been accessibility-audited.

**Final scope:** 42 candidate PNGs, 32 recorded cases, 12 grouped interaction checks, zero renderer errors. Development-mode warnings from the synthetic fixture are logged; this is not a separate application security audit. In six 480/600 × 390 Small/Medium/Large cases, the full test origin (`https://fieldnotes.example`) fits, the closed timer settings key stays inside its scrollport, 11 native Tab inputs reach the whole final menu button, and Ctrl+L returns to an identifiable location. This does not promise full visibility for arbitrarily long origins. The complete evidence archive includes 20 baseline PNGs and the candidate's individual captures/manifests. Use the settled `report-sidebar-colours.png` rather than the transitional closed-state frame when judging report design.

### Interaction and identity checks

- A live 96-tab rail, three groups and six extension controls scroll to the last tab while New Tab stays fixed. Group palette, 9 real colors, two-stage Escape and focus return were exercised at short Small/Large. A trusted synthetic pointer drag reached the pre-existing `dex:tab-drop` route. Actual persistence in the OS application and multi-monitor popup placement were **not** inferred. This is **96 live tabs**, not a change to the existing restored-session cap or an assertion of a pinned-tab feature. Bookmarks on the bar were present.
- Two independent renderer views kept their focus, rail mode and group editor local. The real preload, renderer event handlers, synthetic main-state delivery and hit targets were exercised, **not** cross-window OS activation or final persistence of a native drag.
- New Tab retains clock, original quote, logo, central search, six synthetic Starred links and three top-ranked rows in an internally scrollable task list; the fixture has eight tasks. Larger windows use the original composition. On a short screen the whole task panel may require scrolling the **page**; three rows then fit **within that panel**. Separate browser stress: 13 resizes/theme/forced-color/long-note cases kept exactly three complete ranked task rows; seven breakpoints (320–1200px) displayed all 100 original quotations without horizontal overflow and reached/opened bookmark 96. Empty Starred at 1200px and 480px retained the hint, quote and keyboard-reachable search. The priority algorithm is byte-identical to baseline: `4645b62e36f70b423e90ef0f95202835d56329aecc8cb80f915e09340d78f52e`.
- Dark, light, an existing alternate skin, reduced motion and forced colors were rendered. Generated report design opens the existing editor and keyboard selection sends the original change. The assistant's no-key state was checked, not a live model request. Library, Downloads, Bookmarks, History and Welcome renders used controlled data; 15 internal HTML page templates retain shared appearance bootstrap.
- Four Settings viewport widths (1200, 760, 480, 360) accepted native radio-key selection and external settings updates. At Large, the three choices measured 67 × 30, 86 × 30 and 69 × 30 CSS pixels. No horizontal overflow in these Settings cases.

## Font sizing: what is supported

**Dexerion:** Small leaves original typography alone; Medium/Large apply a screen-only glyph adjustment to this product's audited chrome and internal pages. Existing font families are retained. The segmented controls are native radios with actual labels, keyboard navigation and persisted settings. Reopening a profile restores the chosen value.

**Regular websites:** Only the *top-level HTML document's inheriting semantic reading text* (ordinary paragraphs, list items, descriptions, captions and block quotes) participates. Inline links inside eligible prose read with the sentence. Normal user-origin CSS yields to site-specified sizes including inline and layered author rules. Prose containing controls, editable UI, media, custom elements, nested blocks or typical empty icon placeholders is skipped. HTTP(S) `text/plain` documents also resize. These rules are screen-only. No reading DOM scan, mutation observer, browser flag, debugger, site zoom, extension permission or re-navigation is introduced. Existing site CSS/zoom are not rewritten.

**Not supported:** overriding arbitrary author-fixed text, web-app divs, nested browsing contexts, PDF/canvas text, closed component internals, and sites disallowing the styling path. Native iframe and browser security boundaries remain unchanged; the product deliberately does **not** emulate user origin with a stronger author stylesheet in a frame. Text-associated generated graphics or opaque component artwork expressed in local font units can reflow with eligible prose. An embedded image in ordinary markup is excluded with its surrounding block; this is not a promise that arbitrary third-party visual code is invariant. Existing per-site zoom remains available independently. If universal website text sizing is a release requirement, this gate remains **open**. Prefer a supported, screen-only browser-engine capability with a verified zero-size, print, media and frame contract over restoring a generic CSS override.

**Why not the first implementation?** A universal `font-size-adjust` rule passed its positive-text tests but exposed real Chromium author-hidden 0px content in generated and shadow scenarios. A desktop Blink flag changed previously inert author percentages at Small, including print in disabled-script frames. Native minimum-font preferences skipped true zeros and preserved ordinary em images but changed real print output and applied only to new views; native default sizes also changed font-relative artwork. Leaf-only and late author-layer rules could expose hidden content or style a sentence inconsistently. These were rejected, not left on as hidden fallbacks. [Documented Electron preferences](https://www.electronjs.org/docs/latest/api/structures/web-preferences) · [Blink font builder](https://chromium.googlesource.com/chromium/src/+/HEAD/third_party/blink/renderer/core/css/resolver/font_builder.cc) · [CSS cascade origins](https://www.w3.org/TR/css-cascade-5/).

**Pinned runtime test:** Small → Medium → Large → Small measured **233.875 → 271.141 → 308.594 → 233.875 CSS px** on the same mixed sentence. A `text/plain` file retained its monospace face and measured **13 → 15.08 → 17.16 → 13px**. Fixed/relative text explicitly declared by a site, layered/inline/inherited zeros, zero pseudo/closed-shadow text, normal 48px em/rem artwork, input value/selection, 100%/125% independent zoom, strict CSP and unstyled nested frames retained their controls. A second account view was torn down and rebuilt; a separate Electron process restored Large. Four real PDF word bounding boxes matched their baseline; this is not a general PDF engine certification.

## Performance: matched measurements, not a speed claim

Ten paired fresh-context AB/BA runs used the same 96-tab synthetic workspace in a separate sandboxed Chromium 158 renderer harness. They compare original `9bc9ce0` and frozen `ee43e85`. This is **not** a measure of installed cold startup, full-process RSS, GPU, battery drain, or Windows frame presentation.

| Metric | Observed paired median candidate change |
| --- | --- |
| Shell first contentful paint | −16ms; absolute medians 164ms before / 160ms after. The previous sample's slowdown did not recur; ranges overlap considerably. |
| 96-tab wheel-to-paint opportunity | +0.07ms |
| Selection-to-paint opportunity | +8.35ms (9 of 10 slower); below one nominal 60Hz frame, not an equivalence claim |
| Full title-refresh-to-paint opportunity | −0.05ms |
| Style calculation for ten forced 96-tab title rebuilds | **+11.20ms total** (9 of 10 slower); layout −5.91ms; combined style + layout paired +6.44ms total. This one metric triggered the screening threshold. |
| New Tab search/tasks ready | +1.15ms; three full ranked rows visible on the first observed paint in 10/10 candidate and 0/10 baseline |
| Closed / open assistant idle | +0.85 / +0.26ms renderer-busy time per 4.2s window; no additional settled style/layout/JS duration |

Served shell responses grew by **20,642 uncompressed bytes (1.32%)**. A separate native Electron document with 4,557 elements exercised 12 Small/Medium/Large triplets and 144 dynamic insertion/layout checks; paired Large vs Small median **+0.075ms**. Initial Medium installation **plus a synchronous measurement** took 151ms once in this unusually dense document; warm choice + read medians were 60–64ms. This is not an estimate of normal per-navigation overhead. Fresh default Small never installs the website rule. Keep target-machine testing before release. Complete raw data, source and harness SHA-256s, order, ranges and thresholds are in the standalone evidence pack.

## Reproduce the local gates

From the repository root with the pinned development dependencies installed:

```sh
npm --prefix code/build run verify
node code/build/scripts/test-polish-unit.js
node code/build/scripts/test-nextgen-unit.js
node code/build/scripts/test-adaptive-power.js
node --test code/build/scripts/test-updater.cjs
npm --prefix code/build run test:text-size
npm --prefix code/build run test:text-size:electron
npm --prefix code/build run test:text-size:ui -- --browser /path/to/chromium --output /tmp/dex-settings-qa
npm --prefix code/build run test:ui:native -- --ref ee43e855518504f329486918f2c79ce6bb48788a --output /tmp/dex-ui-after
```

The native smoke uses a unique disposable profile, checks the runtime sandbox and never contacts real websites. The stricter sandboxed diagnostic is not a claim about every production WebContentsView preference or the native main window. On a separate dependency install, set `DEX_TEXT_TEST_ELECTRON` or `DEX_UI_TEST_ELECTRON` to that installed Electron binary. To reproduce baseline images pass an archived `9bc9ce0:code/code` folder via `--source` with `--baseline`. PDF geometry requires Poppler's `pdftotext`; the test reports that individual check as skipped if unavailable.

**Checks at the frozen code:** source verifier parsed 79 files and passed all tracked version contracts; 22 polish, 10 next-generation, 8 adaptive-power, 11 updater and 5 font-unit checks passed. Two independent exact-Electron font process phases passed; four-width picker and offscreen chrome interaction suites passed. The app packaged offline as Linux x64 **unpacked**, using existing Electron dependencies; 16 selected runtime files in the resulting ASAR matched source bytes. App ASAR: **63,160,509 bytes**, versus baseline **63,122,206** (+38,303 bytes, about 0.061%). The five comparison images in this documentation are **not** included in the shipped app. This UI test is not a native Windows installer run or a test of a live signed update feed; see [updater handoff](AUTO_UPDATE.md).

## Remaining release gates

Run the actual installed, signed app on Windows and Linux with a display: new and upgraded profile, native window chrome and display scaling, OS hit-testing and focus, alternate-monitor popup placement, drag persistence, fullscreen, and a cold-start replay. Test live signed updater/installer handoff with the release trust configuration before enabling it. No real customer data, Windows system install, release publication, protected-branch change or production account was needed for these checks.
