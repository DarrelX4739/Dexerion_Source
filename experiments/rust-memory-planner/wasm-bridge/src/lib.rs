// Rust-only test for a possible in-process boundary. No shipping app depends
// on this module. Wasm imports no filesystem, browser, process or network API.
#![deny(unsafe_code)]

use dex_memory_planner_shadow::{ordered_groups, Tab, MAX_ROWS};
use std::cell::RefCell;

const STRIDE: usize = 24;
const END: u32 = u32::MAX;

#[derive(Default)]
struct Work {
    raw: Vec<u8>,
    output: Vec<u32>,
}

thread_local! {
    static WORK: RefCell<Work> = RefCell::default();
}

fn parse_row(b: &[u8]) -> Option<Tab> {
    let group = u32::from_le_bytes(b[0..4].try_into().ok()?);
    let eligible = match u32::from_le_bytes(b[4..8].try_into().ok()?) {
        0 => false,
        1 => true,
        _ => return None,
    };
    let ts = f64::from_le_bytes(b[8..16].try_into().ok()?);
    let memory_mib = f64::from_le_bytes(b[16..24].try_into().ok()?);
    if !ts.is_finite() || ts.fract() != 0.0 || ts.abs() > 9_007_199_254_740_991.0 {
        return None;
    }
    Some(Tab { group, eligible, last_active_ms: ts as i64, memory_mib })
}

// Only the exported names require an attribute allowance. All Rust logic
// remains safe. JS writes within the bounded input byte allocation.
#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn dx_abi_version() -> u32 {
    1
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn dx_reserve_rows(count: u32) -> usize {
    if count == 0 || count as usize > MAX_ROWS {
        return 0;
    }
    WORK.with(|w| {
        let mut w = w.borrow_mut();
        let len = count as usize * STRIDE;
        let more = len.saturating_sub(w.raw.len());
        w.output.clear();
        if w.raw.try_reserve(more).is_err() {
            return 0;
        }
        w.raw.resize(len, 0);
        w.raw.as_ptr() as usize
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn dx_run() -> i32 {
    WORK.with(|work| {
        let mut work = work.borrow_mut();
        work.output.clear();
        let Some(tabs) = work.raw.chunks_exact(STRIDE).map(parse_row).collect::<Option<Vec<_>>>() else {
            return -1;
        };
        let Ok(groups) = ordered_groups(&tabs) else {
            return -1;
        };
        work.output.reserve(tabs.len() + groups.len());
        for g in groups {
            work.output.extend(g.into_iter().map(|i| i as u32));
            work.output.push(END);
        }
        work.output.len() as i32
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn dx_result_address() -> usize {
    WORK.with(|w| w.borrow().output.as_ptr() as usize)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn row_format_keeps_eligibility_exact() {
        let mut a = [0u8;STRIDE];
        a[0..4].copy_from_slice(&31u32.to_le_bytes());
        a[4..8].copy_from_slice(&1u32.to_le_bytes());
        a[8..16].copy_from_slice(&1_799_999_999_991f64.to_le_bytes());
        a[16..24].copy_from_slice(&31.875f64.to_le_bytes());
        let t = parse_row(&a).unwrap();
        assert_eq!(t.group,31);
        assert!(t.eligible);
        assert_eq!(t.last_active_ms,1_799_999_999_991);
        assert_eq!(t.memory_mib,31.875);
        a[4] = 2;
        assert!(parse_row(&a).is_none());
    }
    #[test]
    fn rejects_fractional_timestamps_and_unbounded_allocations() {
        let mut a = [0u8;STRIDE];
        a[8..16].copy_from_slice(&42.5f64.to_le_bytes());
        assert!(parse_row(&a).is_none());
        assert_eq!(dx_reserve_rows(MAX_ROWS as u32+1),0);
        assert_eq!(dx_reserve_rows(0),0);
    }
}
