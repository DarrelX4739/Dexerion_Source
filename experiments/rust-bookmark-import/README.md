# Detached bookmark structure experiment

Rust owns text scanning only. It reads decoded UTF-16 code units and produces
a bounded sequence of offsets, spans, and folder ordinals. The original app
parser remains unchanged. This directory is **not** imported by the browser
or its packaging. No files, links, user profile, UI, or installer are involved.

Only fixture-based native execution and stock parity are proposed here:

```sh
node experiments/rust-bookmark-import/verify-bookmark-structure.cjs --source-only
cargo test --manifest-path experiments/rust-bookmark-import/Cargo.toml --locked --offline
cargo build --manifest-path experiments/rust-bookmark-import/Cargo.toml --locked --offline --release --bin scan-bookmark-structure
node experiments/rust-bookmark-import/verify-bookmark-structure.cjs experiments/rust-bookmark-import/target/release/scan-bookmark-structure bookmark-structure-evidence.json
```

Add `.exe` to the local binary path on Windows. Run from the repository root.
There are no dependencies beyond the Rust standard library and Node. The
local source-only pass does not compile or run Rust; run compiler + exact
differential tests before reporting any Rust parity. No Wasm adapter or
browser regression performance result is in this stage.

## Boundary

- Apply the original JavaScript UTF-8 byte length guard before transferring
  text. Rust sees only the decoded code units and rejects more than 10 Mi
  units; UTF-16 code units and visible spans preserve Unicode/surrogate
  positions, including truncation at the legacy fixed code-unit limit.
- The scanner retains one active capture and one pending heading. It emits
  ordered provisional link/folder records; a folder appears only when
  consumed by a list open. An input decline discards the entire output.
- ABI is little endian: `DXBS`, version 1, zero status, input units,
  record count, span count, folder count, zero reserved word (32 bytes);
  records are 36 bytes; span entries are two u32 values. Null parent is
  `0xffffffff`; parents denote only an earlier folder ordinal. Rust has
  separate parser budgets and a 12 MiB output ceiling. This ceiling is
  **not** a total process-memory bound; the native fixture transport
  presently allocates local input and output copies.
- The fixture adapter validates counts/lengths/offsets/parent and capture
  ordering before materializing original data. It uses the exact Git-blob
  pinned stock `attributes()`, `decode()` and limits; stock code is not
  amended to export private helpers. Byte/data input to those helpers is
  never used as executable code. A malformed packet, transport error,
  unsupported input or deliberate scanner decline invokes the original
  `parseBookmarkFile(raw)` once with the entire unchanged input. Packet
  shape by itself cannot prove absence of omitted records.
- Valid short non-ASCII pseudo-tag names deliberately decline to stock
  rather than try to reproduce V8's exact case mapping. Unclosed accepted
  tag spellings already return the original stock unknown token, and long
  pseudo-names consume their full quote-aware tag without classification.
  Raw closing probes use ECMAScript whitespace, not Unicode's broader Rust
  whitespace class; Node stock attributes use their original ASCII lexer.
- Merge, URL validation, canonical identities, account ownership,
  storage, authorization, installer, IPC and profile data are out of scope.
- Next evidence if results warrant: pinned exact Windows/Linux native and
  Wasm tests, followed by matched stock-main, identical stock-JS worker and
  Wasm+stock-finalizer worker comparisons. Include end-to-end elapsed time
  and memory from the same inputs before any discussion of a browser path.
