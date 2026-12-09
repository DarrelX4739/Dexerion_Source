// Independent experiment; the shipping JavaScript parser remains authoritative.
#![forbid(unsafe_code)]

pub const INPUT_UNITS: usize = 10 * 1024 * 1024;
pub const OUTPUT_BYTES: usize = 12 * 1024 * 1024;
const TEXT_UNITS: usize = 16_384;
const TOKENS: usize = 350_000;
const INERT_DEPTH: usize = 24;
const LIST_DEPTH: usize = INERT_DEPTH + 4;
const FOLDERS: usize = 2_000 + 4;
const RECORDS: usize = TOKENS / 2 + FOLDERS;
const SPANS: usize = 2 * TOKENS;
const NONE: u32 = u32::MAX;
const ABI_MAGIC: u32 = u32::from_le_bytes(*b"DXBS");
const ABI_VERSION: u32 = 1;
const HEADER_BYTES: usize = 32;
const RECORD_BYTES: usize = 36;
const SPAN_BYTES: usize = 8;

#[derive(Debug, PartialEq, Eq)]
pub enum Declined {
    Input, Tokens, InertDepth, ListDepth, Folders, Output, NonAsciiTagName, Allocation,
}

fn push<T>(items: &mut Vec<T>, item: T) -> Result<(), Declined> {
    items.try_reserve(1).map_err(|_| Declined::Allocation)?;
    items.push(item);
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Kind { Folder = 1, Link = 2 }

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Span { pub start: u32, pub length: u32 }

#[derive(Debug, PartialEq, Eq)]
pub struct Record {
    pub kind: Kind,
    pub attrs_start: u32,
    pub attrs_end: u32,
    pub first_span: u32,
    pub span_count: u32,
    pub parent: Option<u32>,
    pub capture_open_end: u32,
    pub capture_close_at: u32,
    pub emit_at: u32,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Scan {
    input_units: usize,
    pub records: Vec<Record>,
    pub spans: Vec<Span>,
    pub folder_count: usize,
}

fn wire_size(records: usize, spans: usize) -> Result<usize, Declined> {
    if records > RECORDS || spans > SPANS {
        return Err(Declined::Output);
    }
    HEADER_BYTES.checked_add(records.checked_mul(RECORD_BYTES).ok_or(Declined::Output)?)
        .and_then(|size| size.checked_add(spans.checked_mul(SPAN_BYTES)?))
        .filter(|&size| size <= OUTPUT_BYTES).ok_or(Declined::Output)
}

impl Scan {
    fn emit(&mut self, captured: Closed, emit_at: usize) -> Result<(), Declined> {
        let c = captured.capture;
        wire_size(self.records.len() + 1, self.spans.len() + c.spans.len())?;
        self.spans.try_reserve(c.spans.len()).map_err(|_| Declined::Allocation)?;
        let record = Record {
            kind: c.kind, attrs_start: c.attrs_start as u32, attrs_end: c.attrs_end as u32,
            first_span: self.spans.len() as u32, span_count: c.spans.len() as u32,
            parent: captured.parent, capture_open_end: c.open_end as u32,
            capture_close_at: captured.close_at as u32, emit_at: emit_at as u32,
        };
        push(&mut self.records, record)?;
        self.spans.extend(c.spans);
        Ok(())
    }

    /// Bounded offsets/counts only; the original host retains its text.
    pub fn encode(&self) -> Result<Vec<u8>, Declined> {
        let len = wire_size(self.records.len(), self.spans.len())?;
        let mut result = Vec::new();
        result.try_reserve_exact(len).map_err(|_| Declined::Allocation)?;
        let mut write = |v: u32| result.extend_from_slice(&v.to_le_bytes());
        for v in [ABI_MAGIC, ABI_VERSION, 0, self.input_units as u32,
            self.records.len() as u32, self.spans.len() as u32, self.folder_count as u32, 0] { write(v); }
        for r in &self.records {
            for v in [r.kind as u32, r.attrs_start, r.attrs_end, r.first_span, r.span_count,
                r.parent.unwrap_or(NONE), r.capture_open_end, r.capture_close_at, r.emit_at] { write(v); }
        }
        for s in &self.spans { write(s.start); write(s.length); }
        debug_assert_eq!(len, result.len());
        Ok(result)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Name { Other, A, H3, Dl, Dt, Plaintext, Script, Style, Iframe, Textarea, Xmp, Template, Noscript, Object, Svg, Math }

const NAMES: &[(&[u8], Name)] = &[
    (b"a", Name::A), (b"h3", Name::H3), (b"dl", Name::Dl), (b"dt", Name::Dt),
    (b"plaintext", Name::Plaintext), (b"script", Name::Script), (b"style", Name::Style),
    (b"iframe", Name::Iframe), (b"textarea", Name::Textarea), (b"xmp", Name::Xmp),
    (b"template", Name::Template), (b"noscript", Name::Noscript), (b"object", Name::Object),
    (b"svg", Name::Svg), (b"math", Name::Math),
];

impl Name {
    fn raw(self) -> Option<&'static [u8]> {
        match self {
            Self::Script => Some(b"script"), Self::Style => Some(b"style"),
            Self::Iframe => Some(b"iframe"), Self::Textarea => Some(b"textarea"),
            Self::Xmp => Some(b"xmp"), _ => None,
        }
    }
    fn inert(self) -> bool { matches!(self, Self::Template | Self::Noscript | Self::Object | Self::Svg | Self::Math) }
}

fn white(c: u16) -> bool { matches!(c, 9 | 10 | 12 | 13 | 32) }
fn raw_white(c: u16) -> bool {
    matches!(c, 0x0009..=0x000d | 0x0020 | 0x00a0 | 0x1680 | 0x2000..=0x200a |
        0x2028 | 0x2029 | 0x202f | 0x205f | 0x3000 | 0xfeff)
}
fn initial(c: u16) -> bool { matches!(c, 65..=90 | 97..=122 | 33 | 63) }
fn lower(c: u16) -> u16 { if (65..=90).contains(&c) { c + 32 } else { c } }
fn eq_lower(s: &[u16], bytes: &[u8]) -> bool {
    s.len() == bytes.len() && s.iter().zip(bytes).all(|(&c, &b)| lower(c) == u16::from(b))
}
fn begins(s: &[u16], ascii: &[u8]) -> bool {
    s.len() >= ascii.len() && s.iter().zip(ascii).all(|(&c, &b)| c == u16::from(b))
}

struct Tag { start: usize, attrs_start: usize, attrs_end: usize, end: usize, closing: bool, complete: bool }

fn tag_at(input: &[u16], at: usize) -> Option<Tag> {
    let mut cursor = at + 1;
    let closing = input.get(cursor) == Some(&47);
    if closing { cursor += 1; }
    let start = cursor;
    if !input.get(cursor).copied().map(initial).unwrap_or(false) { return None; }
    while cursor < input.len() && !white(input[cursor]) && !matches!(input[cursor], 47 | 62) { cursor += 1; }
    let attrs_start = cursor;
    let mut quote = None;
    while cursor < input.len() {
        let c = input[cursor];
        match quote {
            Some(q) if c == q => quote = None,
            None if matches!(c, 34 | 39) => quote = Some(c),
            None if c == 62 => return Some(Tag { start, attrs_start, attrs_end: cursor, end: cursor + 1, closing, complete: true }),
            _ => {},
        }
        cursor += 1;
    }
    Some(Tag { start, attrs_start, attrs_end: cursor, end: cursor, closing, complete: false })
}

fn tag_name(input: &[u16], tag: &Tag) -> Result<Name, Declined> {
    if !tag.complete || tag.attrs_start - tag.start > 32 { return Ok(Name::Other); }
    let text = &input[tag.start..tag.attrs_start];
    // ECMAScript's full lowercase mapping is retained in the stock fallback.
    if text.iter().any(|&c| c > 127) { return Err(Declined::NonAsciiTagName); }
    Ok(NAMES.iter().find(|(ascii, _)| eq_lower(text, ascii)).map_or(Name::Other, |(_, name)| *name))
}

fn raw_end(input: &[u16], mut cursor: usize, name: &[u8]) -> usize {
    while let Some(i) = input[cursor..].iter().position(|&c| c == 60) {
        let at = cursor + i;
        if begins(&input[at..], b"</") {
            let start = at + 2;
            let end = start + name.len();
            if end < input.len() && eq_lower(&input[start..end], name) && (matches!(input[end], 47 | 62) || raw_white(input[end])) {
                // Stock only uses the closing tag's end here, never its name.
                return tag_at(input, at).map_or(input.len(), |tag| tag.end);
            }
        }
        cursor = at + 1;
    }
    input.len()
}

struct Capture {
    kind: Kind, attrs_start: usize, attrs_end: usize, open_end: usize, text_len: usize, spans: Vec<Span>,
}
impl Capture {
    fn append(&mut self, from: usize, to: usize) -> Result<(), Declined> {
        let len = (to - from).min(TEXT_UNITS - self.text_len);
        if len == 0 { return Ok(()); }
        self.text_len += len;
        if let Some(last) = self.spans.last_mut() {
            if (last.start + last.length) as usize == from {
                last.length += len as u32;
                return Ok(());
            }
        }
        push(&mut self.spans, Span { start: from as u32, length: len as u32 })
    }
}

struct Closed { capture: Capture, close_at: usize, parent: Option<u32> }

fn append(capture: &mut Option<Capture>, inert: &[Name], from: usize, to: usize) -> Result<(), Declined> {
    if inert.is_empty() {
        if let Some(capture) = capture { capture.append(from, to)?; }
    }
    Ok(())
}

/// Scans decoded, bounded UTF-16 as data. Host must apply the stock UTF-8 byte
/// cap before encoding; unsupported structure declines the entire input.
pub fn scan(input: &[u16]) -> Result<Scan, Declined> {
    if input.len() > INPUT_UNITS { return Err(Declined::Input); }
    let mut out = Scan { input_units: input.len(), records: Vec::new(), spans: Vec::new(), folder_count: 0 };
    let (mut cursor, mut tokens) = (0, 0);
    let mut capture = None;
    let mut pending = None;
    let mut lists = Vec::new();
    let mut inert = Vec::new();
    while cursor < input.len() {
        tokens += 1;
        if tokens > TOKENS { return Err(Declined::Tokens); }
        let Some(relative_at) = input[cursor..].iter().position(|&c| c == 60) else { break; };
        let at = cursor + relative_at;
        append(&mut capture, &inert, cursor, at)?;
        if begins(&input[at..], b"<!--") {
            cursor = input[at + 4..].windows(3).position(|x| begins(x, b"-->"))
                .map_or(input.len(), |end| at + 4 + end + 3);
            continue;
        }
        let Some(tag) = tag_at(input, at) else {
            append(&mut capture, &inert, at, at + 1)?;
            cursor = at + 1;
            continue;
        };
        cursor = tag.end;
        let name = tag_name(input, &tag)?;
        if !tag.closing && name == Name::Plaintext { break; }
        if !tag.closing {
            if let Some(raw) = name.raw() {
                cursor = raw_end(input, cursor, raw);
                continue;
            }
        }
        if !inert.is_empty() || name.inert() {
            if !tag.closing && name.inert() {
                if inert.len() >= INERT_DEPTH { return Err(Declined::InertDepth); }
                push(&mut inert, name)?;
            } else if tag.closing && inert.last() == Some(&name) {
                inert.pop();
            }
            continue;
        }
        let parent = lists.last().copied().flatten();
        if let Some(kind) = match name { Name::A => Some(Kind::Link), Name::H3 => Some(Kind::Folder), _ => None } {
            if !tag.closing {
                if kind == Kind::Link { pending = None; }
                capture = Some(Capture {
                    kind, attrs_start: tag.attrs_start, attrs_end: tag.attrs_end, open_end: cursor,
                    text_len: 0, spans: Vec::new(),
                });
            } else if capture.as_ref().map(|c| c.kind) == Some(kind) {
                let closed = Closed { capture: capture.take().expect("matching active capture"), close_at: at, parent };
                if kind == Kind::Folder { pending = Some(closed); }
                else { out.emit(closed, at)?; }
            }
        } else if name == Name::Dl {
            capture = None;
            if tag.closing {
                lists.pop();
            } else if let Some(folder) = pending.take() {
                if out.folder_count >= FOLDERS { return Err(Declined::Folders); }
                push(&mut lists, Some(out.folder_count as u32))?;
                out.emit(folder, at)?;
                out.folder_count += 1;
            } else {
                push(&mut lists, parent)?;
            }
            if lists.len() > LIST_DEPTH { return Err(Declined::ListDepth); }
            pending = None;
        } else if name == Name::Dt && !tag.closing {
            capture = None;
            pending = None;
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn scan_text(s: &str) -> Result<Scan, Declined> { scan(&s.encode_utf16().collect::<Vec<_>>()) }
    fn visible(s: &str, packet: &Scan, record: usize) -> Vec<u16> {
        let input = s.encode_utf16().collect::<Vec<_>>();
        let r = &packet.records[record];
        packet.spans[r.first_span as usize..(r.first_span + r.span_count) as usize].iter()
            .flat_map(|s| input[s.start as usize..(s.start + s.length) as usize].iter().copied()).collect()
    }
    #[test]
    fn structure_parents_emit_order_and_visible_spans() {
        let html = "<DL><H3 personal_toolbar_folder='true'>F&amp;🚀</H3><DL><DL><a href='x>y'>pre<!--gap--><b>fix</b><bad>y</bad>< 3</A></DL><H3>Later</H3><DL><a>Provisional</a></DL></DL></DL><a>root</a>";
        let p = scan_text(html).unwrap();
        assert_eq!(p.records.iter().map(|r| (r.kind, r.parent)).collect::<Vec<_>>(),
            [(Kind::Folder,None),(Kind::Link,Some(0)),(Kind::Folder,Some(0)),(Kind::Link,Some(1)),(Kind::Link,None)]);
        assert_eq!(p.folder_count, 2);
        assert_eq!(String::from_utf16(&visible(html, &p, 0)).unwrap(), "F&amp;🚀");
        assert_eq!(String::from_utf16(&visible(html, &p, 1)).unwrap(), "prefixy< 3");
        assert!(p.records[0].capture_close_at < p.records[0].emit_at);
        assert_eq!(p.records[1].capture_close_at, p.records[1].emit_at);
        assert_eq!(p.encode().unwrap().len(), 32 + p.records.len() * 36 + p.spans.len() * 8);
    }
    #[test]
    fn raw_and_inert_boundaries_preserve_visible_text() {
        let html = "<a>first<script>bad</script\u{85}><a>still bad</a></SCRIPT\u{a0}>second<template><svg></template>bad</svg>bad</template>third</a>";
        let p = scan_text(html).unwrap();
        assert_eq!(p.records.len(), 1);
        assert_eq!(String::from_utf16(&visible(html, &p, 0)).unwrap(), "firstsecondthird");
    }
    #[test]
    fn resets_and_plaintext_follow_stock_decisions() {
        let p = scan_text("<H3>lost</H3><DT><DL><a>early<H3>replace</H3></A><a>y</a><H3>none</H3><a>z</a></DL><plaintext><a>ignored</a>").unwrap();
        assert_eq!(p.records.len(), 2);
        assert_eq!(p.folder_count, 0);
        assert_eq!(p.records[0].parent, None);
    }
    #[test]
    fn capped_text_can_end_inside_a_surrogate_pair() {
        let html = format!("<a>{}🚀z</a>", "a".repeat(TEXT_UNITS - 1));
        let p = scan_text(&html).unwrap();
        let v = visible(&html, &p, 0);
        assert_eq!(v.len(), TEXT_UNITS);
        assert!((0xd800..=0xdbff).contains(v.last().unwrap()));
        assert_eq!(p.spans.len(), 1);
    }
    #[test]
    fn declines_entire_input_on_guards_instead_of_partial_output() {
        assert_eq!(scan_text(&"<svg>".repeat(25)), Err(Declined::InertDepth));
        assert_eq!(scan_text(&"<DL>".repeat(29)), Err(Declined::ListDepth));
        assert_eq!(scan_text(&"<H3>a</H3><DL></DL>".repeat(2_005)), Err(Declined::Folders));
        assert_eq!(scan_text("<a>x</a><Aö>"), Err(Declined::NonAsciiTagName));
        assert_eq!(scan_text(&("<br>".repeat(TOKENS) + "x")), Err(Declined::Tokens));
        assert_eq!(wire_size(RECORDS + 1, 0), Err(Declined::Output));
        assert_eq!(wire_size(0, SPANS + 1), Err(Declined::Output));
        assert!(scan_text(&format!("<{}ö>", "x".repeat(32))).is_ok());
    }
    #[test]
    fn valid_empty_packet_not_a_decline() {
        let p = scan_text("plain text").unwrap();
        let bytes = p.encode().unwrap();
        assert_eq!(bytes.len(), HEADER_BYTES);
        assert_eq!(&bytes[0..4], b"DXBS");
        assert!(p.records.is_empty());
    }
}
