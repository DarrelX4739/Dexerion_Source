# Find state callback experiment

This is a source-only, default-off experiment against the older Dexerion review commit `03041ec909d6161566ff7fff9562bfe20503c3cb`. It does not modify the shipped shell, alter the UI or change updater or installer behavior. Do not apply it to a different revision without inspecting the current code and retesting.

The patch preserves the main-process state sends. The experimental path handles Find's active-tab check inside the existing shell callback after render, preserving its earlier registration boundary. Dexi keeps its separate subscriber.

## Offline evidence

Exact stock shell blob: `89de4c2280f9e83ce6e2135892a39c33f13e4b1e`. Patch SHA-256: `0a9042506cca19c1b8b10bcfa4c7514e3165b466768b3b4d22b4d4e46602a39d`. Runner SHA-256: `2c9c750b7a955b407d2e1a566baaf4d47c4aea221587abe0744bda1114a0e611`.

Run the model with Node: `node experiments/find-state-fold/find-virtual-clock-fixture.cjs`. To assert the exact whole-file identities as well, pass paths to three disposable shell JavaScript files: original stock, patched with the experiment disabled, and that patched file with the single local experiment constant enabled for testing. Fully reversing the patch recovers stock byte-for-byte. This mode was run with Node v24.24.0: 19 paired behavior checks passed, including virtual typing delay, pending results, Find navigation, mock focus/selection traces and tab switching. Main sends were 24 per arm; modeled full-state callback deliveries were 72 stock, 72 disabled, and 48 enabled.

The model does not measure installed browser CPU, GPU, RAM, IPC bytes, visible focus, or Electron bridge behavior. Keep the experiment disabled until qualified native testing on an exact current build preserves the user-visible behavior and shows a worthwhile improvement.
