#![forbid(unsafe_code)]
// Stream synthetic fixtures across one process for a true JS/Rust parity
// check. This debug executable is not built into the browser or installer.
use std::io::{self, BufRead, Write};
use dex_history_index::{HistoryIndex, MAX_SUGGEST_CODE_UNITS, MAX_SUGGEST_QUERY_UNITS, MAX_SUGGEST_ROWS};

fn decode(raw: &str, limit: usize) -> Result<Vec<u16>, &'static str> {
    if !raw.is_ascii() || raw.len() % 4 != 0 || raw.len() / 4 > limit {
        return Err("invalid bounded UTF-16 hex fixture");
    }
    (0..raw.len()).step_by(4)
        .map(|i| u16::from_str_radix(&raw[i..i+4], 16).map_err(|_| "bad fixture code unit"))
        .collect()
}

fn run() -> Result<(), Box<dyn std::error::Error>> {
    let input = io::stdin();
    let mut lines = input.lock().lines();
    let mut out = io::BufWriter::new(io::stdout().lock());
    while let Some(line) = lines.next() {
        let header = line?;
        let mut cols = header.split_ascii_whitespace();
        let rows: usize = cols.next().ok_or("missing row count")?.parse()?;
        let wanted: usize = cols.next().ok_or("missing result count")?.parse()?;
        let excluded = match cols.next().ok_or("missing excluded URL column")? {
            "-" => None,
            other => Some(other.parse()?),
        };
        if rows > MAX_SUGGEST_ROWS || cols.next().is_some() {
            return Err("invalid bounded fixture header".into());
        }
        let needle = decode(&lines.next().ok_or("missing needle contents")??, MAX_SUGGEST_QUERY_UNITS)?;
        let mut words = Vec::new();
        let mut ends = Vec::with_capacity(rows);
        let mut ids = Vec::with_capacity(rows);
        for _ in 0..rows {
            let line = lines.next().ok_or("missing synthetic history row")??;
            let (id, raw) = line.split_once('|').ok_or("missing raw URL ID separator")?;
            ids.push(id.parse()?);
            let mut units = decode(raw, MAX_SUGGEST_CODE_UNITS - words.len())?;
            words.append(&mut units);
            ends.push(words.len());
        }
        let index = HistoryIndex::from_flat(words, ends)?;
        let result = index.matching_unique_suggestions(&needle, &ids, excluded, wanted)?;
        for idx in result {
            write!(out, "{idx} ")?;
        }
        writeln!(out)?;
    }
    out.flush()?;
    Ok(())
}

fn main() {
    if let Err(err) = run() {
        eprintln!("fixture rejected: {err}");
        std::process::exit(1);
    }
}
