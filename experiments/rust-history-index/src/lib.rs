#![forbid(unsafe_code)]

/// In-memory shadow of Dexerion's history search. The caller supplies exact
/// JS-lowercased UTF-16, including any lone surrogates in existing data.
/// No URLs, IDs, account data, or results leave the browser process in use.
pub struct HistoryIndex {
    words: Vec<u16>,
    ends: Vec<usize>,
}
const MAX_ROWS: usize = 5000;
const MAX_CODE_UNITS: usize = 2_000_000;

impl HistoryIndex {
    pub fn from_flat(words: Vec<u16>, ends: Vec<usize>) -> Result<Self, &'static str> {
        if words.len() > MAX_CODE_UNITS || ends.len() > MAX_ROWS {
            return Err("history index too large for the optional Rust path");
        }
        if ends.last().copied().unwrap_or(0) != words.len()
            || ends.windows(2).any(|x| x[0] > x[1]) {
            return Err("invalid history row boundaries");
        }
        Ok(Self { words, ends })
    }

    /// Indices are returned in original (newest first) order; duplicates are
    /// preserved. A caller can cap at a positive, already-normalized page size.
    pub fn matching_rows(&self, needle: &[u16], cap: usize) -> Vec<usize> {
        let mut rows = Vec::new();
        if cap == 0 {
            return rows;
        }
        let mut from = 0usize;
        for (i, &to) in self.ends.iter().enumerate() {
            let item = &self.words[from..to];
            from = to;
            if contains_exact(item, needle) {
                rows.push(i);
                if rows.len() == cap {
                    break;
                }
            }
        }
        rows
    }
}

fn contains_exact(text: &[u16], needle: &[u16]) -> bool {
    if needle.is_empty() {
        return true;
    }
    let Some(last) = text.len().checked_sub(needle.len()) else {
        return false;
    };
    let (first, suffix) = needle.split_first().unwrap();
    for (i, &code) in text[..=last].iter().enumerate() {
        if code == *first && text[i + 1..].starts_with(suffix) {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make(lines: &[&str]) -> HistoryIndex {
        let mut words = Vec::new();
        let mut ends = Vec::new();
        for line in lines {
            words.extend(line.encode_utf16());
            ends.push(words.len());
        }
        HistoryIndex::from_flat(words, ends).unwrap()
    }

    #[test]
    fn stable_order_cross_field_matches_and_duplicates() {
        let index = make(&["notes https://a.test", "empty", "notes https://a.test", "notesdrive", " notes"]);
        assert_eq!(index.matching_rows(&"notes https://".encode_utf16().collect::<Vec<_>>(), 5), vec![0,2]);
        assert_eq!(index.matching_rows(&"notes".encode_utf16().collect::<Vec<_>>(), 3), vec![0,2,3]);
        assert_eq!(index.matching_rows(&[], 2), vec![0,1]);
        assert!(index.matching_rows(&[], 0).is_empty());
    }

    #[test]
    fn never_joins_across_rows_and_handles_degenerate_rows() {
        let index = make(&["abc", "", "def", "abcx", ""]);
        assert!(index.matching_rows(&"cde".encode_utf16().collect::<Vec<_>>(), 9).is_empty());
        assert_eq!(index.matching_rows(&[b'x' as u16], 3), vec![3]);
        assert_eq!(index.matching_rows(&[], 9), vec![0,1,2,3,4]);
    }

    #[test]
    fn exact_code_units_including_surrogates() {
        let index = HistoryIndex::from_flat(vec![0xd800, 0xfffd, 0xd83d, 0xde80], vec![1,2,4]).unwrap();
        assert_eq!(index.matching_rows(&[0xd800], 4), vec![0]);
        assert_eq!(index.matching_rows(&[0xfffd], 4), vec![1]);
        assert_eq!(index.matching_rows(&[0xd83d,0xde80], 4), vec![2]);
        assert_eq!(index.matching_rows(&[0xde80], 4), vec![2]);
    }

    #[test]
    fn rejects_inconsistent_or_oversize_offsets() {
        assert!(HistoryIndex::from_flat(vec![1], vec![]).is_err());
        assert!(HistoryIndex::from_flat(vec![1,2], vec![2,1,2]).is_err());
        assert!(HistoryIndex::from_flat(vec![], vec![0; 5001]).is_err());
    }
}
