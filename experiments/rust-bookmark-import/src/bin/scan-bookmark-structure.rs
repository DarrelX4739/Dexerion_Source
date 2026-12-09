use dex_bookmark_structure::{scan, INPUT_UNITS};
use std::io::{self, Read, Write};

fn main() -> io::Result<()> {
    // Fixture stdin is decoded UTF-16LE, not a file path or a profile. Silence
    // means full stock fallback, while valid empty has a 32-byte header.
    let max = (2 * INPUT_UNITS) as u64;
    let mut bytes = Vec::new();
    io::stdin().take(max + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > max || bytes.len() % 2 != 0 { return Ok(()); }
    let mut units = Vec::new();
    if units.try_reserve_exact(bytes.len() / 2).is_err() { return Ok(()); }
    units.extend(bytes.chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]])));
    drop(bytes);
    if let Ok(scan) = scan(&units) {
        if let Ok(result) = scan.encode() { io::stdout().write_all(&result)?; }
    }
    Ok(())
}
