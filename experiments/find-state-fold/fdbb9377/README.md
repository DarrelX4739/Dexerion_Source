# Find state fold, exact recovered S1.0.0 source

This development-only trial is based on installer source fdbb93771dcf2d526afbf259eaaa011b6c43df31, tree 68a002f34cd8147739257db3ad81bd23fc3ecb3c. The default is off. The original source is preserved in the parent commit.

The experiment folds Find's active-tab guard into the existing shell callback after normal render, leaving all main sends and Dexi's own observer unchanged. It does not alter timer, query, UI, installer, or update behavior by default.

Run `node experiments/find-state-fold/fdbb9377/paired-test.cjs` for the offline regression. For exact source-object checks, the runner also accepts stock, candidate-off, and disposable candidate-on shell file paths, in that order. All three were syntax-checked. Nineteen paired offline behavior checks passed. In that model the enabled arm had 48 full-state callback deliveries rather than 72, with 24 main sends in each arm. Exact recovered stock, default-off, and test-only on versions each passed 1,072 source/unit tests with 0 failures and 4 skips on the managed Linux host; the virtual-clock fixtures are not installed Electron/Windows tests.

Do not enable by default or claim lower CPU/GPU/RAM until installed parity and normal-use performance are independently measured. No changes to the favicon retry and focus path.
