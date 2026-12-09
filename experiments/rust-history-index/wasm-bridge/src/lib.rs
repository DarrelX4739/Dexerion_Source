// Standalone in-process experiment. This crate must not be wired into site
// content or the branded product solely to improve the Rust line count.
#![deny(unsafe_code)]
use dex_history_index::{
    HistoryIndex, MAX_SUGGEST_CODE_UNITS, MAX_SUGGEST_HITS, MAX_SUGGEST_QUERY_UNITS, MAX_SUGGEST_ROWS,
};
use std::cell::RefCell;

const ERASE: u32 = u32::MAX;
const WORDS_PER_ROW: usize = 8;

#[derive(Default)]
struct State {
    pending: Vec<u8>,
    rows: usize,
    code_units: usize,
    query: Vec<u8>,
    output: Vec<u32>,
    index: Option<(HistoryIndex, Vec<u32>)>,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::default();
}

fn units(bytes: &[u8]) -> Vec<u16> {
    bytes.chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]])).collect()
}

fn decode_index(b: &[u8], rows: usize, code_units: usize) -> Result<(HistoryIndex, Vec<u32>), &'static str> {
    if rows > MAX_SUGGEST_ROWS || code_units > MAX_SUGGEST_CODE_UNITS {
        return Err("history suggestion snapshot exceeds bounds");
    }
    let table_size = rows * WORDS_PER_ROW;
    if b.len() != table_size + code_units * 2 {
        return Err("history suggestion snapshot byte count differs");
    }
    let mut ends = Vec::with_capacity(rows);
    let mut ids = Vec::with_capacity(rows);
    for r in b[..table_size].chunks_exact(WORDS_PER_ROW) {
        ends.push(u32::from_le_bytes([r[0],r[1],r[2],r[3]]) as usize);
        let id = u32::from_le_bytes([r[4],r[5],r[6],r[7]]);
        // IDs are deduplicated over this snapshot, never borrowed from a profile.
        if id as usize >= rows {
            return Err("raw URL key outside history suggestion snapshot");
        }
        ids.push(id);
    }
    let words = units(&b[table_size..]);
    Ok((HistoryIndex::from_flat(words, ends)?, ids))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn dx_history_abi_version() -> u32 {
    1
}

// Reset before reserving so a partial/rejected upload has no stale results.
#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn dx_history_reserve_index(rows: u32, code_units: u32) -> usize {
    STATE.with(|s| {
        let mut s = s.borrow_mut();
        *s = State::default();
        let rows = rows as usize;
        let code_units = code_units as usize;
        if rows == 0 || rows > MAX_SUGGEST_ROWS || code_units > MAX_SUGGEST_CODE_UNITS {
            return 0;
        }
        let sz = rows * WORDS_PER_ROW + code_units * 2;
        if s.pending.try_reserve_exact(sz).is_err() {
            return 0;
        }
        s.pending.resize(sz, 0);
        s.rows = rows;
        s.code_units = code_units;
        s.pending.as_mut_ptr() as usize
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn dx_history_commit_index() -> i32 {
    STATE.with(|s| {
        let mut s = s.borrow_mut();
        if s.pending.is_empty() {
            return -1;
        }
        let raw = std::mem::take(&mut s.pending);
        let decoded = decode_index(&raw, s.rows, s.code_units);
        match decoded {
            Ok(index) => { s.index = Some(index); 0 },
            Err(_) => { *s = State::default(); -1 },
        }
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn dx_history_reserve_query(nonempty_units: u32) -> usize {
    STATE.with(|s| {
        let mut s = s.borrow_mut();
        s.query.clear();
        s.output.clear();
        let count = nonempty_units as usize;
        if s.index.is_none() || count == 0 || count > MAX_SUGGEST_QUERY_UNITS {
            return 0;
        }
        if s.query.try_reserve_exact(count * 2).is_err() {
            return 0;
        }
        s.query.resize(count * 2, 0);
        s.query.as_mut_ptr() as usize
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn dx_history_match(wanted: u32, excluded_url: u32) -> i32 {
    STATE.with(|s| {
        let mut s = s.borrow_mut();
        s.output.clear();
        if s.query.is_empty() || wanted as usize > MAX_SUGGEST_HITS
            || (excluded_url != ERASE && excluded_url as usize >= s.rows) {
            s.query.clear();
            return -1;
        }
        let needle = units(&s.query);
        s.query.clear();
        let Some((index, ids)) = s.index.as_ref() else { return -1; };
        let excluded = if excluded_url == ERASE { None } else { Some(excluded_url) };
        let found = index.matching_unique_suggestions(&needle, ids, excluded, wanted as usize);
        let Ok(found) = found else { return -1; };
        s.output.extend(found.into_iter().map(|i| i as u32));
        s.output.len() as i32
    })
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn dx_history_result() -> usize {
    STATE.with(|s| s.borrow().output.as_ptr() as usize)
}

// Not a secure wipe; the host destroys an instance on account/history
// invalidation, and must not hand the old memory to a new owner.
#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn dx_history_clear() {
    STATE.with(|s| *s.borrow_mut() = State::default());
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_index_boundary_and_u16_input() {
        let b = [1,0,0,0,0,0,0,0,0,0xd8];
        let (index, ids) = decode_index(&b, 1, 1).unwrap();
        assert_eq!(index.matching_unique_suggestions(&[0xd800], &ids, None, 1).unwrap(), vec![0]);
        assert!(decode_index(&b[..9], 1, 1).is_err());
        assert!(decode_index(&[1,0,0,0,1,0,0,0,0,0xd8], 1, 1).is_err());
        assert!(decode_index(&[2,0,0,0,0,0,0,0,0,0xd8], 1, 1).is_err());
    }

    #[test]
    fn clear_and_uncommitted_state_cannot_replay_previous_results() {
        dx_history_clear();
        assert_eq!(dx_history_reserve_query(1), 0);
        assert_eq!(dx_history_match(1, ERASE), -1);
        assert_eq!(dx_history_commit_index(), -1);
        assert_eq!(dx_history_reserve_index(501, 1), 0);
        assert_eq!(dx_history_reserve_index(1, 160_001), 0);
        assert_ne!(dx_history_reserve_index(1, 1), 0);
        assert_eq!(dx_history_reserve_query(1), 0);
        // The row's end is zero before trusted fixture upload and disagrees
        // with the declared 1 code unit, so commit must not establish a cache.
        assert_eq!(dx_history_commit_index(), -1);
        assert_eq!(dx_history_reserve_query(1), 0);
    }
}
