//! Joins the WPILOG files a converter split one log into (CTRE's owlet starts `out.2.wpilog`, … each
//! time a file reaches 1 GB) into a single WPILOG, streaming with bounded memory.
//!
//! The parts share entry ids: a later part repeats some start records and relies on earlier parts for
//! the rest. Repeated identical start records are dropped, so each entry is started once. Like
//! log_compact.rs, a data record that repeats its entry's previous value is dropped, which is
//! lossless for viewing because a WPILOG value holds until the entry's next record. AdvantageScope
//! drops the same records when it reads a log (LogField.putData). Each entry's last record is kept,
//! so its time span (and the log's duration) is unchanged. Schemas and text streams (console,
//! events) are kept whole. An entry whose timestamps ever go backwards is kept whole too, because
//! dropping a repeat there could change the value shown after the out-of-order record. A first
//! pass finds those entries.
//!
//! owlet 26 writes the start records it repeats in a new part while data is still being logged, and
//! a few data records can land inside a start record (after its type, before its metadata), which
//! leaves the rest of the part unreadable as written. Such a start record is found by the records
//! after it not reading as records, and put back together: its payload is split at the point where
//! a run of well-formed data records was inserted, and the records after it read cleanly again.
//! Damage that can't be repaired skips the rest of that part, which the result reports.

use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{self, File};
use std::io::{BufWriter, Read, Write};
use std::path::{Path, PathBuf};

use crate::log_compact::{kind_of, start_record, Kind};

const BUFFER: usize = 4 << 20;
/// How many records after a repair must read cleanly for it to be accepted.
const CHAIN: usize = 16;

/// What the merge did.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Merge {
    pub parts: u32,
    pub bytes_in: u64,
    pub bytes_out: u64,
    pub records: u64,
    pub kept: u64,
    /// Data records that repeated their entry's previous value.
    pub repeats: u64,
    /// Start records a later part repeated for an entry already started.
    pub restarts: u64,
    /// Start records put back together around data records written inside them.
    pub repaired: u64,
    /// Bytes that could not be read as records (the rest of a damaged part), skipped.
    pub skipped_bytes: u64,
}

/// One record: its header and payload in `bytes`, the payload from `payload` on.
#[derive(Default)]
struct Record {
    entry: u32,
    time: u64,
    bytes: Vec<u8>,
    payload: usize,
}

struct Header {
    entry: u32,
    size: usize,
    time: u64,
    /// Header length, flags byte included.
    len: usize,
}

fn le_u32(bytes: &[u8], at: usize) -> Option<usize> {
    Some(u32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?) as usize)
}

/// Whether a control record's payload is well formed: start, finish or set-metadata, lengths adding up.
fn control_ok(payload: &[u8]) -> bool {
    match payload.first() {
        Some(0) => (|| {
            let name = le_u32(payload, 5)?;
            let kind = le_u32(payload, 9 + name)?;
            let metadata = le_u32(payload, 13 + name + kind)?;
            Some(17 + name + kind + metadata == payload.len())
        })()
        .unwrap_or(false),
        Some(1) => payload.len() == 5,
        Some(2) => le_u32(payload, 5).is_some_and(|n| 9 + n == payload.len()),
        _ => false,
    }
}

/// A WPILOG read front to back through a window that grows only as far as the reader looks ahead.
struct Part {
    file: File,
    name: String,
    buf: Vec<u8>,
    /// Where the unread bytes start in `buf`.
    at: usize,
    eof: bool,
    /// The file's size, and how much of it has been read into `buf`.
    size: u64,
    read: u64,
    /// Records found inside a repaired start record, handed out next.
    queued: VecDeque<Record>,
}

impl Part {
    /// Opens a WPILOG and reads its header (returned whole).
    fn open(path: &Path) -> Result<(Self, Vec<u8>), String> {
        let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let file = File::open(path).map_err(|e| format!("Could not open {name}: {e}"))?;
        let size = file.metadata().map_err(|e| format!("Could not open {name}: {e}"))?.len();
        let mut part = Part { file, name, buf: Vec::new(), at: 0, eof: false, size, read: 0, queued: VecDeque::new() };
        let not_wpilog = format!("{} is not a WPILOG recording.", part.name);
        if !part.fill(12)? || &part.buf[..6] != b"WPILOG" {
            return Err(not_wpilog);
        }
        if u16::from_le_bytes([part.buf[6], part.buf[7]]) != 0x0100 {
            return Err(format!("{} has an unsupported WPILOG version.", part.name));
        }
        let len = 12 + u32::from_le_bytes(part.buf[8..12].try_into().unwrap()) as usize;
        if !part.fill(len)? {
            return Err(format!("{} has a truncated header.", part.name));
        }
        let header = part.buf[..len].to_vec();
        part.at = len;
        Ok((part, header))
    }

    /// Makes `need` unread bytes available if the file has them (never reading past a size it lacks).
    fn fill(&mut self, need: usize) -> Result<bool, String> {
        if (need as u64) > (self.buf.len() - self.at) as u64 + self.size.saturating_sub(self.read) {
            return Ok(false);
        }
        while self.buf.len() - self.at < need && !self.eof {
            if self.at >= BUFFER {
                self.buf.drain(..self.at);
                self.at = 0;
            }
            let have = self.buf.len();
            let want = (need - (have - self.at)).max(BUFFER);
            self.buf.resize(have + want, 0);
            let read = self.file.read(&mut self.buf[have..]).map_err(|e| format!("Could not read {}: {e}", self.name))?;
            self.buf.truncate(have + read);
            self.read += read as u64;
            self.eof = read == 0;
        }
        Ok(self.buf.len() - self.at >= need)
    }

    fn unread(&self) -> &[u8] {
        &self.buf[self.at..]
    }

    /// The header of the record `at` bytes ahead, if the file holds it.
    fn header(&mut self, at: usize) -> Result<Option<Header>, String> {
        if !self.fill(at + 1)? {
            return Ok(None);
        }
        let flags = self.unread()[at];
        let widths = [(flags & 3) as usize + 1, ((flags >> 2) & 3) as usize + 1, ((flags >> 4) & 7) as usize + 1];
        let len = 1 + widths.iter().sum::<usize>();
        if !self.fill(at + len)? {
            return Ok(None);
        }
        let head = &self.unread()[at + 1..at + len];
        let field = |from: usize, n: usize| head[from..from + n].iter().rev().fold(0u64, |acc, &b| (acc << 8) | b as u64);
        Ok(Some(Header { entry: field(0, widths[0]) as u32, size: field(widths[0], widths[1]) as usize, time: field(widths[0] + widths[1], widths[2]), len }))
    }

    /// The record `at` bytes ahead if it is well formed: flags in range, payload in the file, a
    /// control record that adds up, or data for an entry that was started. Returns it and its end.
    fn check(&mut self, at: usize, known: &HashSet<u32>, data_only: bool) -> Result<Option<(Header, usize)>, String> {
        let Some(h) = self.header(at)? else { return Ok(None) };
        let end = at + h.len + h.size;
        if self.unread()[at] & 0x80 != 0 || !self.fill(end)? {
            return Ok(None);
        }
        let ok = if h.entry == 0 { !data_only && control_ok(&self.unread()[at + h.len..end]) } else { known.contains(&h.entry) };
        Ok(ok.then_some((h, end)))
    }

    /// Whether the records from `at` read cleanly: `CHAIN` of them, or to the end of the file. With
    /// `until_start`, reaching a start record also counts (that one is checked in its turn).
    fn reads_cleanly(&mut self, mut at: usize, known: &HashSet<u32>, until_start: bool) -> Result<bool, String> {
        let mut started = Vec::new();
        for _ in 0..CHAIN {
            if !self.fill(at + 1)? {
                return Ok(true);
            }
            let Some(h) = self.header(at)? else { return Ok(false) };
            let known_here = |id: u32| known.contains(&id) || started.contains(&id);
            let end = at + h.len + h.size;
            if self.unread()[at] & 0x80 != 0 || !self.fill(end)? {
                return Ok(false);
            }
            let payload = &self.unread()[at + h.len..end];
            if h.entry == 0 {
                // A start record is checked in its turn (it may be the damaged one).
                if until_start && payload.first() == Some(&0) {
                    return Ok(true);
                }
                if !control_ok(payload) {
                    return Ok(false);
                }
                if payload[0] == 0 {
                    started.push(u32::from_le_bytes(payload[1..5].try_into().unwrap()));
                }
            } else if !known_here(h.entry) {
                return Ok(false);
            }
            at = end;
        }
        Ok(true)
    }

    /// Puts back together the start record at the front whose payload (`size` bytes after a
    /// `len`-byte header) has data records written inside it. Returns the start record, the records
    /// found inside it, and where the next record begins.
    fn repair(&mut self, h: &Header, known: &HashSet<u32>) -> Result<Option<(Record, Vec<Record>, usize)>, String> {
        let payload = h.len;
        for split in 1..h.size {
            let mut at = payload + split;
            let mut inside = Vec::new();
            while let Some((data, end)) = self.check(at, known, true)? {
                inside.push((data, at, end));
                at = end;
                let rest = h.size - split;
                if !self.fill(at + rest)? {
                    break;
                }
                let mut start = self.unread()[payload..payload + split].to_vec();
                start.extend_from_slice(&self.unread()[at..at + rest]);
                if control_ok(&start) && self.reads_cleanly(at + rest, known, false)? {
                    // The start record, rewritten with fixed-width fields, then the records found inside it.
                    let mut bytes = vec![0x7c, 0];
                    bytes.extend_from_slice(&(start.len() as u32).to_le_bytes());
                    bytes.extend_from_slice(&h.time.to_le_bytes());
                    bytes.extend_from_slice(&start);
                    let start = Record { entry: 0, time: h.time, payload: 14, bytes };
                    let records = inside
                        .iter()
                        .map(|(d, from, to)| Record { entry: d.entry, time: d.time, payload: d.len, bytes: self.unread()[*from..*to].to_vec() })
                        .collect();
                    return Ok(Some((start, records, at + rest)));
                }
            }
        }
        Ok(None)
    }

    /// Reads the next record into `record`: false at the end of the file. `known`: entry ids started
    /// so far (this part's starts are added). Damage that can't be repaired skips the rest of the
    /// part, adding its size to `skipped`.
    fn next(&mut self, record: &mut Record, known: &mut HashSet<u32>, repaired: &mut u64, skipped: &mut u64) -> Result<bool, String> {
        if let Some(queued) = self.queued.pop_front() {
            *record = queued;
            return Ok(true);
        }
        if !self.fill(1)? {
            return Ok(false);
        }
        let checked = self.check(0, known, false)?;
        // A start record (by its first payload byte), well formed or not.
        let start = match self.header(0)? {
            Some(h) if h.entry == 0 && self.unread()[0] & 0x80 == 0 && self.fill(h.len + 5)? && self.unread()[h.len] == 0 => Some(h),
            _ => None,
        };
        if let Some(h) = &start {
            // Its own data usually follows it.
            known.insert(u32::from_le_bytes(self.unread()[h.len + 1..h.len + 5].try_into().unwrap()));
            let damaged = match &checked {
                Some((_, end)) => !self.reads_cleanly(*end, known, true)?,
                None => true,
            };
            if damaged {
                if let Some((start, inside, next)) = self.repair(h, known)? {
                    *repaired += 1;
                    self.queued.extend(inside);
                    *record = start;
                    self.at += next;
                    return Ok(true);
                }
            }
        }
        let Some((h, end)) = checked else {
            // Not a record: skip what is left of this part.
            *skipped += self.unread().len() as u64 + self.size.saturating_sub(self.read);
            self.at = self.buf.len();
            self.eof = true;
            return Ok(false);
        };
        record.entry = h.entry;
        record.time = h.time;
        record.payload = h.len;
        record.bytes.clear();
        record.bytes.extend_from_slice(&self.unread()[..end]);
        self.at += end;
        Ok(true)
    }
}

/// One signal from its start record to its finish record (ids can be reused after a finish).
struct Generation {
    start: Vec<u8>,
    kind: Kind,
}

/// What a control record did to the entries.
enum Control {
    /// A start record repeating the one already in force: dropped.
    Restart,
    /// A new entry, possibly replacing the generation that had this id.
    Start(Option<usize>),
    Finish(Option<usize>),
    Other,
}

#[derive(Default)]
struct Entries {
    generations: Vec<Generation>,
    active: HashMap<u32, usize>,
}

impl Entries {
    fn control(&mut self, payload: &[u8]) -> Control {
        match payload.first() {
            Some(0) => {
                let Some((id, name, kind)) = start_record(payload) else { return Control::Other };
                if self.active.get(&id).is_some_and(|&g| self.generations[g].start == payload) {
                    return Control::Restart;
                }
                let kind = kind_of(name, kind);
                self.generations.push(Generation { start: payload.to_vec(), kind });
                Control::Start(self.active.insert(id, self.generations.len() - 1))
            }
            Some(1) => Control::Finish(payload.get(1..5).and_then(|b| self.active.remove(&u32::from_le_bytes(b.try_into().unwrap())))),
            _ => Control::Other,
        }
    }
}

/// The parts of a split WPILOG, in order: `first`, then `<stem>.2.<ext>`, `<stem>.3.<ext>`, … while they exist.
pub fn parts_of(first: &Path) -> Vec<PathBuf> {
    let stem = first.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let ext = first.extension().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let mut parts = vec![first.to_path_buf()];
    parts.extend((2..).map(|n| first.with_file_name(format!("{stem}.{n}.{ext}"))).take_while(|p| p.is_file()));
    parts
}

/// Joins `parts` into `out` (see the module comment). `remove_parts`: delete each part once it is
/// copied, so the disk holds little more than one log at a time.
pub fn merge(parts: &[PathBuf], out: &Path, remove_parts: bool) -> Result<Merge, String> {
    let mut stats = Merge { parts: parts.len() as u32, ..Merge::default() };
    let mut record = Record::default();

    // Pass 1: which entries ever go back in time. Both passes read the parts the same way.
    let mut entries = Entries::default();
    let (mut known, mut repaired, mut skipped) = (HashSet::new(), 0, 0);
    let mut backwards: Vec<bool> = Vec::new();
    let mut last_time: Vec<u64> = Vec::new();
    for path in parts {
        let (mut part, _) = Part::open(path)?;
        stats.bytes_in += fs::metadata(path).map(|m| m.len()).unwrap_or(0);
        while part.next(&mut record, &mut known, &mut repaired, &mut skipped)? {
            if record.entry == 0 {
                if let Control::Start(_) = entries.control(&record.bytes[record.payload..]) {
                    backwards.push(false);
                    last_time.push(0);
                }
            } else if let Some(&g) = entries.active.get(&record.entry) {
                backwards[g] |= record.time < last_time[g];
                last_time[g] = record.time;
            }
        }
    }

    // Pass 2: copy what says something.
    let file = File::create(out).map_err(|e| format!("Could not write the merged log: {e}"))?;
    let mut writer = BufWriter::with_capacity(BUFFER, file);
    let write_err = |e: std::io::Error| format!("Could not write the merged log: {e}");
    let mut entries = Entries::default();
    let mut known = HashSet::new();
    // Per generation: the last value written, and the latest repeat held back (written if it is the entry's last record).
    let mut previous: Vec<Option<Vec<u8>>> = Vec::new();
    let mut held: Vec<Option<(u64, Vec<u8>)>> = Vec::new();
    // A held repeat turned out to be its entry's last record: written after all.
    let flush = |g: usize, held: &mut Vec<Option<(u64, Vec<u8>)>>, writer: &mut BufWriter<File>, stats: &mut Merge| -> Result<(), String> {
        if let Some((_, bytes)) = held[g].take() {
            writer.write_all(&bytes).map_err(write_err)?;
            stats.repeats -= 1;
            stats.kept += 1;
            stats.bytes_out += bytes.len() as u64;
        }
        Ok(())
    };
    for (i, path) in parts.iter().enumerate() {
        let (mut part, header) = Part::open(path)?;
        if i == 0 {
            writer.write_all(&header).map_err(write_err)?;
            stats.bytes_out += header.len() as u64;
        }
        while part.next(&mut record, &mut known, &mut stats.repaired, &mut stats.skipped_bytes)? {
            stats.records += 1;
            let payload = &record.bytes[record.payload..];
            if record.entry == 0 {
                match entries.control(payload) {
                    Control::Restart => {
                        stats.restarts += 1;
                        continue;
                    }
                    Control::Start(replaced) => {
                        if let Some(g) = replaced {
                            flush(g, &mut held, &mut writer, &mut stats)?;
                        }
                        previous.push(None);
                        held.push(None);
                    }
                    Control::Finish(Some(g)) => flush(g, &mut held, &mut writer, &mut stats)?,
                    _ => {}
                }
            } else if let Some(&g) = entries.active.get(&record.entry) {
                let dedupe = !backwards[g] && entries.generations[g].kind != Kind::Keep;
                if dedupe && previous[g].as_deref() == Some(payload) {
                    stats.repeats += 1;
                    match &mut held[g] {
                        Some((time, bytes)) => {
                            *time = record.time;
                            bytes.clear();
                            bytes.extend_from_slice(&record.bytes);
                        }
                        slot => *slot = Some((record.time, record.bytes.clone())),
                    }
                    continue;
                }
                held[g] = None;
                match &mut previous[g] {
                    Some(value) => {
                        value.clear();
                        value.extend_from_slice(payload);
                    }
                    slot => *slot = Some(payload.to_vec()),
                }
            }
            writer.write_all(&record.bytes).map_err(write_err)?;
            stats.kept += 1;
            stats.bytes_out += record.bytes.len() as u64;
        }
        if remove_parts {
            drop(part);
            let _ = fs::remove_file(path);
        }
    }
    // Each entry's last record, if it was a repeat, in time order.
    let mut last: Vec<usize> = (0..held.len()).filter(|&g| held[g].is_some()).collect();
    last.sort_by_key(|&g| held[g].as_ref().map(|(t, _)| *t));
    for g in last {
        flush(g, &mut held, &mut writer, &mut stats)?;
    }
    writer.flush().map_err(write_err)?;
    Ok(stats)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::log_compact::tests::Writer;

    /// Every record of a WPILOG as (entry, time, payload).
    fn read(path: &Path) -> Vec<(u32, u64, Vec<u8>)> {
        let (mut part, _) = Part::open(path).unwrap();
        let mut record = Record::default();
        let mut out = Vec::new();
        let (mut known, mut repaired, mut skipped) = (HashSet::new(), 0, 0);
        while part.next(&mut record, &mut known, &mut repaired, &mut skipped).unwrap() {
            out.push((record.entry, record.time, record.bytes[record.payload..].to_vec()));
        }
        out
    }

    /// The entry id an entry name was started with, and that entry's (time, payload) records.
    fn series(records: &[(u32, u64, Vec<u8>)], name: &str) -> Vec<(u64, Vec<u8>)> {
        let id = records.iter().find_map(|(e, _, p)| (*e == 0).then(|| start_record(p)).flatten().filter(|(_, n, _)| *n == name.as_bytes()).map(|(id, _, _)| id)).unwrap();
        records.iter().filter(|(e, _, _)| *e == id).map(|(_, t, p)| (*t, p.clone())).collect()
    }

    /// The value at `time`: the latest record at or before it (records in time order).
    fn value_at(series: &[(u64, Vec<u8>)], time: u64) -> Option<Vec<u8>> {
        series.iter().filter(|(t, _)| *t <= time).last().map(|(_, p)| p.clone())
    }

    fn temp() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mayhem-merge-test-{}-{:?}", std::process::id(), std::thread::current().id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Two parts as owlet writes them: the second repeats some start records (same ids) and relies on
    /// the first for the rest.
    fn split_log(dir: &Path) -> (Vec<PathBuf>, Vec<(u32, u64, Vec<u8>)>) {
        let mut a = Writer::new();
        a.start(1, "Phoenix6/TalonFX-1/Position", "double");
        a.start(2, "Phoenix6/TalonFX-1/ControlMode", "string");
        a.start(3, "console", "string");
        a.start(4, "/.schema/struct:Pose2d", "structschema");
        a.record(4, 1, b"Translation2d translation;Rotation2d rotation");
        let mut b = Writer::new();
        b.start(1, "Phoenix6/TalonFX-1/Position", "double");
        let mut all = Vec::new();
        for i in 0..400u64 {
            let t = 1_000 + i * 10_000;
            let w = if i < 200 { &mut a } else { &mut b };
            let position = if (50..60).contains(&i) || (250..270).contains(&i) { 0.5 + i as f64 } else { 0.0 };
            let mode = if i < 300 { "Disabled" } else { "Enabled" };
            w.double(1, t, position);
            w.record(2, t, mode.as_bytes());
            w.record(3, t, b"same line printed again");
            all.push((1, t, position.to_le_bytes().to_vec()));
            all.push((2, t, mode.as_bytes().to_vec()));
            all.push((3, t, b"same line printed again".to_vec()));
        }
        let first = dir.join("owlet.wpilog");
        fs::write(&first, &a.0).unwrap();
        fs::write(dir.join("owlet.2.wpilog"), &b.0).unwrap();
        fs::write(dir.join("owlet.4.wpilog"), &b.0).unwrap(); // not part of the run: 3 is missing
        (parts_of(&first), all)
    }

    #[test]
    fn merges_split_parts_with_each_entry_started_once_and_every_value_kept() {
        let dir = temp();
        let (parts, all) = split_log(&dir);
        assert_eq!(parts.len(), 2, "parts are numbered from 2 without gaps");
        let out = dir.join("merged.wpilog");
        let stats = merge(&parts, &out, true).unwrap();
        assert!(!parts[0].exists() && !parts[1].exists(), "parts are removed once copied");
        let merged = read(&out);

        // One start per entry, with the ids the parts used, and the schema kept.
        let starts: Vec<u32> = merged.iter().filter(|(e, _, _)| *e == 0).filter_map(|(_, _, p)| start_record(p).map(|(id, _, _)| id)).collect();
        assert_eq!(starts, [1, 2, 3, 4]);
        assert_eq!(stats.restarts, 1);
        assert_eq!(series(&merged, "/.schema/struct:Pose2d").len(), 1);

        // Every entry holds the same value at every time of the original, across the part boundary.
        for name in ["Phoenix6/TalonFX-1/Position", "Phoenix6/TalonFX-1/ControlMode", "console"] {
            let id = series(&merged, name);
            let entry = match name { "Phoenix6/TalonFX-1/Position" => 1, "Phoenix6/TalonFX-1/ControlMode" => 2, _ => 3 };
            let original: Vec<(u64, Vec<u8>)> = all.iter().filter(|(e, _, _)| *e == entry).map(|(_, t, p)| (*t, p.clone())).collect();
            for (t, _) in &original {
                assert_eq!(value_at(&id, *t), value_at(&original, *t), "{name} at {t}");
            }
            // Each entry keeps its last record, so the log is as long as before.
            assert_eq!(id.last().unwrap().0, original.last().unwrap().0, "{name} ends where it did");
        }

        // Repeats are gone: Position changes 1 + 10 + 1 + 20 + 1 times plus its last record; a mode
        // has two values plus its last; console lines are events, all kept.
        assert_eq!(series(&merged, "Phoenix6/TalonFX-1/Position").len(), 1 + 10 + 1 + 20 + 1 + 1);
        assert_eq!(series(&merged, "Phoenix6/TalonFX-1/ControlMode").len(), 3);
        assert_eq!(series(&merged, "console").len(), 400);
        assert_eq!(stats.records - stats.kept, stats.repeats + stats.restarts);
        assert_eq!(stats.bytes_out, fs::metadata(&out).unwrap().len());
        assert_eq!(fs::read(&out).unwrap()[..23], Writer::new().0[..23], "the first part's header is kept");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn an_entry_that_goes_back_in_time_is_kept_whole() {
        let dir = temp();
        let mut w = Writer::new();
        w.start(1, "late", "double");
        w.start(2, "steady", "double");
        for (t, v) in [(10, 1.0), (30, 1.0), (20, 2.0), (40, 2.0)] {
            w.double(1, t, v);
        }
        for t in [10, 20, 30, 40] {
            w.double(2, t, 5.0);
        }
        let first = dir.join("one.wpilog");
        fs::write(&first, &w.0).unwrap();
        let out = dir.join("merged.wpilog");
        let stats = merge(&parts_of(&first), &out, false).unwrap();
        let merged = read(&out);
        assert_eq!(series(&merged, "late").len(), 4, "out-of-order entry untouched");
        assert_eq!(series(&merged, "steady").iter().map(|(t, _)| *t).collect::<Vec<_>>(), [10, 40], "first and last kept");
        assert_eq!(stats.repeats, 2);
        assert!(first.exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_reused_id_starts_a_new_entry_and_finish_keeps_the_last_value() {
        let dir = temp();
        let mut w = Writer::new();
        w.start(1, "first", "double");
        for t in [10, 20, 30] {
            w.double(1, t, 3.0);
        }
        let mut finish = vec![1u8];
        finish.extend_from_slice(&1u32.to_le_bytes());
        w.record(0, 35, &finish);
        w.start(1, "second", "double");
        for t in [40, 50] {
            w.double(1, t, 3.0);
        }
        let first = dir.join("reuse.wpilog");
        fs::write(&first, &w.0).unwrap();
        let out = dir.join("merged.wpilog");
        merge(&parts_of(&first), &out, false).unwrap();
        let merged = read(&out);
        let times: Vec<(u32, u64)> = merged.iter().map(|(e, t, _)| (*e, *t)).collect();
        // first: 10 and its last record 30 (before the finish); second starts afresh at 40 and ends at 50.
        assert_eq!(times, [(0, 0), (1, 10), (1, 30), (0, 35), (0, 0), (1, 40), (1, 50)]);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn refuses_a_file_that_is_not_a_wpilog() {
        let dir = temp();
        let bad = dir.join("bad.wpilog");
        fs::write(&bad, b"not a log at all").unwrap();
        assert!(merge(&[bad], &dir.join("o.wpilog"), false).unwrap_err().contains("not a WPILOG"));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn skips_and_reports_the_rest_of_a_damaged_part_and_reads_the_next() {
        let dir = temp();
        // Part 1 is cut off in its last record; part 2 has bytes that aren't records in the middle.
        let mut a = Writer::new();
        a.start(1, "x", "double");
        a.double(1, 10, 1.0);
        a.double(1, 20, 2.0);
        fs::write(dir.join("cut.wpilog"), &a.0[..a.0.len() - 3]).unwrap();
        let mut b = Writer::new();
        b.double(1, 30, 3.0);
        b.0.extend_from_slice(&[0xff; 40]);
        b.double(1, 40, 4.0);
        fs::write(dir.join("cut.2.wpilog"), &b.0).unwrap();
        let mut c = Writer::new();
        c.double(1, 50, 5.0);
        fs::write(dir.join("cut.3.wpilog"), &c.0).unwrap();
        let out = dir.join("merged.wpilog");
        let stats = merge(&parts_of(&dir.join("cut.wpilog")), &out, false).unwrap();
        let times: Vec<u64> = series(&read(&out), "x").iter().map(|(t, _)| *t).collect();
        assert_eq!(times, [10, 30, 50], "what can be read is kept; the rest of each damaged part is skipped");
        assert_eq!(stats.skipped_bytes, (17 + 8 - 3) + 40 + 17 + 8);
        fs::remove_dir_all(&dir).unwrap();
    }

    /// The bytes of records written with `Writer`, without its file header.
    fn records_only(w: Writer) -> Vec<u8> {
        w.0[Writer::new().0.len()..].to_vec()
    }

    #[test]
    fn repairs_a_start_record_with_data_written_inside_it_as_owlet_writes_new_parts() {
        // owlet's damage: after the metadata length. Also: before it, where the lengths don't add up.
        let lengths = 1 + 4 + 4 + "Phoenix6/Pigeon2-1/Version".len() + 4 + "double".len();
        for split in [lengths + 4, lengths] {
            repairs_a_start_record_split_at(split);
        }
    }

    fn repairs_a_start_record_split_at(metadata_at: usize) {
        let dir = temp();
        let mut a = Writer::new();
        a.start(1, "Phoenix6/Pigeon2-1/Yaw", "double");
        a.start(2, "Phoenix6/Pigeon2-1/Version", "double");
        a.start(3, "Phoenix6/TalonFX-1/ControlMode", "string");
        a.double(1, 10, 1.0);
        a.double(2, 10, 26.0);
        a.record(3, 10, b"Disabled");
        fs::write(dir.join("owlet.wpilog"), &a.0).unwrap();

        // Part 2: owlet repeats the start records, but two data records land inside the one for
        // entry 2, between its type and its metadata.
        let mut b = Writer::new();
        b.start(1, "Phoenix6/Pigeon2-1/Yaw", "double");
        let mut start = Writer::new();
        start.start(2, "Phoenix6/Pigeon2-1/Version", "double");
        let start = records_only(start);
        let (head, payload) = start.split_at(17);
        b.0.extend_from_slice(head);
        b.0.extend_from_slice(&payload[..metadata_at]);
        let mut inside = Writer::new();
        inside.double(1, 20, 2.0);
        inside.record(3, 20, b"Enabled");
        b.0.extend_from_slice(&records_only(inside));
        b.0.extend_from_slice(&payload[metadata_at..]);
        b.start(3, "Phoenix6/TalonFX-1/ControlMode", "string");
        for t in [30, 40] {
            b.double(1, t, t as f64);
            b.double(2, t, 26.0);
        }
        fs::write(dir.join("owlet.2.wpilog"), &b.0).unwrap();

        let parts = parts_of(&dir.join("owlet.wpilog"));
        let out = dir.join("merged.wpilog");
        let stats = merge(&parts, &out, false).unwrap();
        assert_eq!((stats.repaired, stats.skipped_bytes, stats.restarts), (1, 0, 3), "{stats:?}");
        let merged = read(&out);
        let values = |name: &str| series(&merged, name).into_iter().map(|(t, p)| (t, p)).collect::<Vec<_>>();
        assert_eq!(values("Phoenix6/Pigeon2-1/Yaw").iter().map(|(t, _)| *t).collect::<Vec<_>>(), [10, 20, 30, 40]);
        assert_eq!(values("Phoenix6/TalonFX-1/ControlMode"), [(10, b"Disabled".to_vec()), (20, b"Enabled".to_vec())]);
        assert_eq!(values("Phoenix6/Pigeon2-1/Version").iter().map(|(t, _)| *t).collect::<Vec<_>>(), [10, 40], "first and last");
        assert_eq!(verify(&parts, &out), 3 + 2 + 4);
        fs::remove_dir_all(&dir).unwrap();
    }

    /// Checks that `merged` holds exactly the records of `parts` minus repeats: per entry, every
    /// original record either is the merged log's next record of that entry or repeats the value
    /// before it, and nothing of the merged log is left over. Returns the records checked.
    fn verify(parts: &[PathBuf], merged: &Path) -> u64 {
        // The merged log, per entry name (ids are the same in both).
        let mut by_entry: HashMap<u32, Vec<(u64, Vec<u8>)>> = HashMap::new();
        for (entry, time, payload) in read(merged) {
            if entry != 0 {
                by_entry.entry(entry).or_default().push((time, payload));
            }
        }
        let mut cursor: HashMap<u32, usize> = HashMap::new();
        let mut last: HashMap<u32, Vec<u8>> = HashMap::new();
        let mut record = Record::default();
        let (mut known, mut repaired, mut skipped) = (HashSet::new(), 0, 0);
        let mut checked = 0;
        for path in parts {
            let (mut part, _) = Part::open(path).unwrap();
            while part.next(&mut record, &mut known, &mut repaired, &mut skipped).unwrap() {
                if record.entry == 0 {
                    continue;
                }
                checked += 1;
                let payload = &record.bytes[record.payload..];
                let at = cursor.entry(record.entry).or_default();
                let kept = by_entry.get(&record.entry).and_then(|v| v.get(*at));
                if kept.is_some_and(|(t, p)| *t == record.time && p == payload) {
                    *at += 1;
                    last.insert(record.entry, payload.to_vec());
                } else {
                    assert_eq!(last.get(&record.entry).map(Vec::as_slice), Some(payload), "entry {} at {} was dropped but changes the value", record.entry, record.time);
                }
            }
        }
        for (entry, values) in &by_entry {
            assert_eq!(cursor.get(entry).copied().unwrap_or(0), values.len(), "entry {entry} has records the original doesn't");
        }
        assert_eq!(skipped, 0);
        checked
    }

    /// `MAYHEM_MERGE_PARTS=<first part .wpilog> cargo test --release merge_real_parts -- --ignored --nocapture`
    /// (the parts are kept; the merged log is written next to them as `<stem>.merged.wpilog` and checked).
    #[test]
    #[ignore]
    fn merge_real_parts() {
        let Some(first) = std::env::var_os("MAYHEM_MERGE_PARTS").map(PathBuf::from) else { return };
        let out = first.with_extension("merged.wpilog");
        let started = std::time::Instant::now();
        let parts = parts_of(&first);
        let stats = merge(&parts, &out, false).unwrap();
        println!("{stats:?} in {:.1} s", started.elapsed().as_secs_f64());
        println!("verified {} data records", verify(&parts, &out));
    }
}
