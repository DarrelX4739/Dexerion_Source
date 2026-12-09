// Standalone fixture ABI. No OS APIs, imports, or app/profile objects.
#![deny(unsafe_code)]

use dex_bookmark_structure::{scan, Scan, INPUT_UNITS, OUTPUT_BYTES};
use std::cell::RefCell;

#[derive(Default, PartialEq, Eq)]
enum Phase {
    #[default]
    Idle,
    Input,
    Output,
}

#[derive(Default)]
struct State {
    // The same owned, aligned linear-memory region holds the input OR the
    // result. Offsets are exposed only to the trusted local test worker.
    slab: Vec<u16>,
    phase: Phase,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::default();
}

fn overwrite_with_packet(state: &mut State, scanned: Scan, input_len: usize) -> Option<usize> {
    let bytes = 32usize.checked_add(scanned.records.len().checked_mul(36)?)?
        .checked_add(scanned.spans.len().checked_mul(8)?)?;
    if bytes > OUTPUT_BYTES { return None; }

    state.slab.clear();
    state.slab.try_reserve_exact(bytes / 2).ok()?;
    let mut push = |word: u32| {
        state.slab.push(word as u16);
        state.slab.push((word >> 16) as u16);
    };
    for word in [
        u32::from_le_bytes(*b"DXBS"), 1, 0, input_len as u32,
        scanned.records.len() as u32, scanned.spans.len() as u32,
        scanned.folder_count as u32, 0,
    ] {
        push(word);
    }
    for r in scanned.records {
        for word in [
            r.kind as u32, r.attrs_start, r.attrs_end, r.first_span, r.span_count,
            r.parent.unwrap_or(u32::MAX), r.capture_open_end, r.capture_close_at, r.emit_at,
        ] {
            push(word);
        }
    }
    for s in scanned.spans { push(s.start); push(s.length); }
    assert_eq!(bytes, state.slab.len() * 2);
    state.phase = Phase::Output;
    Some(bytes)
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn dx_bookmark_abi_version() -> u32 { 1 }

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn dx_bookmark_reserve_index(units: u32) -> usize {
    STATE.with(|slot| {
        let mut state = slot.borrow_mut();
        *state = State::default();
        let units = units as usize;
        if units > INPUT_UNITS || state.slab.try_reserve_exact(units).is_err() { return 0; }
        state.slab.resize(units, 0);
        state.phase = Phase::Input;
        if units == 0 { 0 } else { state.slab.as_mut_ptr() as usize }
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn dx_bookmark_scan() -> i32 {
    STATE.with(|slot| {
        let mut state = slot.borrow_mut();
        if state.phase != Phase::Input { *state = State::default(); return -1; }
        let input_len = state.slab.len();
        if let Ok(scanned) = scan(&state.slab) {
            if let Some(bytes) = overwrite_with_packet(&mut state, scanned, input_len) {
                return bytes as i32;
            }
        }
        *state = State::default();
        0
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn dx_bookmark_result() -> usize {
    STATE.with(|slot| {
        let state = slot.borrow();
        if state.phase == Phase::Output { state.slab.as_ptr() as usize } else { 0 }
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn dx_bookmark_clear() {
    STATE.with(|slot| *slot.borrow_mut() = State::default());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_bytes_match_native_packet() {
        let source: Vec<u16> = "<H3>Nested</H3><DL><a href=x>Hello 🚀</a></DL>".encode_utf16().collect();
        let native = scan(&source).unwrap().encode().unwrap();
        let mut state = State { phase: Phase::Input, slab: source.clone() };
        let bytes = overwrite_with_packet(&mut state, scan(&source).unwrap(), source.len()).unwrap();
        assert_eq!(bytes, native.len());
        let mut recoded = Vec::new();
        for word in state.slab { recoded.extend_from_slice(&word.to_le_bytes()); }
        assert_eq!(native, recoded);
    }

    #[test]
    fn empty_valid_then_no_stale_result_after_rejection() {
        dx_bookmark_clear();
        assert_eq!(dx_bookmark_scan(), -1);
        assert_eq!(dx_bookmark_reserve_index(0), 0);
        assert_eq!(dx_bookmark_scan(), 32);
        assert_ne!(dx_bookmark_result(), 0);
        assert_eq!(dx_bookmark_reserve_index((INPUT_UNITS + 1) as u32), 0);
        assert_eq!(dx_bookmark_result(), 0);
        assert_eq!(dx_bookmark_scan(), -1);
        assert_eq!(dx_bookmark_reserve_index(1), STATE.with(|slot| slot.borrow().slab.as_ptr() as usize));
        assert_eq!(dx_bookmark_scan(), 32);
        dx_bookmark_clear();
        assert_eq!(dx_bookmark_result(), 0);
    }
}
