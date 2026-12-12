# Website editor scroll repaint fixture

The editor's highlighted text sits beneath a native textarea. Smooth scrolling must move the colours and the line numbers with the cursor without recreating every visible token on every scroll event. The scroll work is scheduled once per animation frame; the fixture deliberately delivers one handler per frame.

Install the existing dependencies in `code/build`, then run:

    node experiments/site-editor-scroll/measure.cjs

To compare another revision's renderer, pass the path to that revision's `code/code/assets/site-editor.js`. Use the same installed dependencies for both. This script exercises the actual editor JS and a 1,200-line JS source, 600px-high editor, 160 horizontal/small vertical scroll frames, four repetitions. It counts highlight subtree replacements and span allocations and records wall-clock milliseconds in Node/jsdom; it does **not** measure Chromium frame time, paint cost, Windows, Linux desktop CPU/RAM/GPU, battery, or Edge.

Cloud fixture on the initial editor (`55ee958`): **160 replacements / 16,640 new spans** per repetition; 276.6–413.4ms. Candidate with viewport reuse: **6 replacements / 624 spans** per repetition; 20.4–68.7ms. Both still move the visible layer on all scroll frames. A separate regression test checks node reuse, synchronized scroll offsets, and draft behaviour.
