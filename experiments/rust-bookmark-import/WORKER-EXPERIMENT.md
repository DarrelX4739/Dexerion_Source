# Compare an isolated Rust scan to an identical JavaScript Worker

This patch applies after source prototype v1 and fixture correction v1a. It
does not change the native Rust scanner, stock app parser, or shipping
anything. The fixture worker reads the exact compiled experiment asset only.
Inputs are local synthetic strings, not user imports, paths, URLs or profiles.

## Reproduce and qualify

1. Run the v1 native parity suite with the v1a fixture correction before
   timing. All 295 cases must match with the expected routes: 224 compiled,
   70 conservative scanner declines, and one stock UTF-8 admission guard.
2. Build and test the standalone Wasm target:

```sh
cargo test --manifest-path experiments/rust-bookmark-import/wasm-bridge/Cargo.toml --locked --offline
cargo build --manifest-path experiments/rust-bookmark-import/wasm-bridge/Cargo.toml --locked --offline --release --target wasm32-unknown-unknown
WASM=experiments/rust-bookmark-import/wasm-bridge/target/wasm32-unknown-unknown/release/dex_bookmark_structure_wasm.wasm
# Provide the actual SHA-256 from the fresh trusted build receipt.
node experiments/rust-bookmark-import/verify-bookmark-structure.cjs --wasm "$WASM" "$TRUSTED_SHA256" bookmark-wasm-parity.json
node experiments/rust-bookmark-import/benchmark-bookmark-worker.cjs "$WASM" "$TRUSTED_SHA256" bookmark-worker-triplets.json
```

Windows may use the same cargo command, then set an equivalent PowerShell
variable and pass the lowercase digest from Get-FileHash. The local
`--source-only` and `--self-test` commands intentionally execute no Rust.

## What is measured, and what it does not prove

- One main/synchronous stock arm, one stock Worker, one Wasm Worker. A
  single balanced order per block and no simultaneous requests; 24 warm
  and 12 fresh-worker pairs consistently across ordinary and Unicode/noisy
  500, 5,000, and 20,000-link fixture families. Each result is cloned in
  full and compared to the stock digest. Rust results that silently fall
  back are a failed measurement. The ordinary corpus matches the
  independent baseline recipes.
- Warm includes dispatch, copying, worker parsing, full validation and JS
  materialization, and response cloning. First-worker includes read/hash/
  compile on Rust and full first result; OS caches are not flushed. Source
  requirements include stock exact tokenizer/decoder references. Timed
  kernel-only numbers are not acceptance criteria.
- Report process CPU, process-wide sampled RSS (not true peak/per-worker),
  per-lane sampled heap, Wasm linear size (not RSS), wall p50/p95, and
  maximum 2 ms heartbeat gap and first immediate. End-to-end wrapper
  fields include the worker's parse phase. No live browser or UI
  responsiveness, file IO, merge, or cross-browser performance is tested.
- The Rust worker uses one aligned owned UTF-16 slab, reused to encode
  offsets and spans while re-resolving its ArrayBuffer after allocations.
  JS writes original code units into that slab and materializes stock
  output synchronously before the owned result is cleared. Offsets never
  leave that request. The only value exchanged between threads is the
  full stock-shaped JS object and count/timing diagnostics.
- Runtime trusts only an exact compiled test digest; host rejects imports,
  nonaligned/invalid offsets, bounds and lexical inconsistencies, and
  quarantines a malformed/trapped module. A conservative scanner decline
  uses the original entire string exactly once. These guards are not a
  proof against every semantic omission; rely on independent differential
  tests. Clearing the slab is not a forensic wipe; linear memory may
  remain at high water and must be included in measurements.

No Rust path should ship or be called a performance gain unless exact
parity and the matched stock Worker comparison support that. No thresholds
or guarantees follow for Edge, UI, launch, or production auto-updates.
