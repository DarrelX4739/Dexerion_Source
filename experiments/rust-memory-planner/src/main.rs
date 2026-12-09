#![forbid(unsafe_code)]
use dex_memory_planner_shadow::{ordered_groups,Tab,MAX_ROWS};
use std::io::{self,BufRead,Write};
use std::time::Instant;

fn parse_row(row: &str) -> Result<Tab, &'static str> {
    let mut fields=row.split_ascii_whitespace();
    let group=fields.next().and_then(|s|s.parse().ok()).ok_or("group")?;
    let last_active_ms=fields.next().and_then(|s|s.parse().ok()).ok_or("time")?;
    let memory_mib=fields.next().and_then(|s|s.parse().ok()).ok_or("memory")?;
    let eligible=match fields.next() { Some("0")=>false,Some("1")=>true,_=>return Err("eligibility") };
    if fields.next().is_some() { return Err("extra row data"); }
    Ok(Tab{group,last_active_ms,memory_mib,eligible})
}

fn run() -> Result<(),Box<dyn std::error::Error>> {
    let stdin=io::stdin();
    let mut input=stdin.lock().lines();
    let mut out=io::BufWriter::new(io::stdout().lock());
    while let Some(size)=input.next() {
        let count:usize=size?.parse()?;
        if count>MAX_ROWS {return Err("too many rows".into());}
        let rows:Vec<Tab>=(0..count).map(|_| {
            let s=input.next().ok_or("truncated rows")??;
            parse_row(&s).map_err(Into::into)
        }).collect::<Result<_,Box<dyn std::error::Error>>>()?;
        let start=Instant::now();
        let ranked=ordered_groups(&rows)?;
        write!(out,"{}",start.elapsed().as_nanos())?;
        for group in ranked {
            write!(out,"|")?;
            for (i,tab) in group.iter().enumerate() {
                if i>0 {write!(out,",")?;}
                write!(out,"{tab}")?;
            }
        }
        writeln!(out)?;
    }
    out.flush()?;
    Ok(())
}
fn main() {
    if let Err(e)=run() {eprintln!("shadow input rejected: {e}");std::process::exit(1);}
}
