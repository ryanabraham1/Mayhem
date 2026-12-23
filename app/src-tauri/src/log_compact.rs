//! A light copy of a WPILOG for the team website: same format, much smaller.
//!
//! WPILOG values hold until an entry's next record, so a record that repeats the entry's previous
//! value adds nothing a viewer can show; those are dropped. Each entry keeps its first and last
//! record, so its time span (and the log's duration) is unchanged. Optionally, numeric signals
//! logged faster than `max_rate_hz` keep only the lowest, highest and last value of each
//! 1/`max_rate_hz` window, so peaks and brownout dips survive. Control records (start, finish,
//! metadata), the header and schemas are always kept, so the result opens in AdvantageScope,
//! Mayhem Studio and the team site's viewer.
use std::collections::HashMap;

/// What the compactor did, for the upload summary and tests.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Compaction {
    pub records: u64,
    pub kept: u64,
    pub repeats: u64,
    /// Overwritten by the same signal at the same timestamp, so never visible.
    pub superseded: u64,
    pub thinned: u64,
}

struct Record {
    entry: u32,
    time: u64,
    /// The whole record, header included.
    start: usize,
    /// The payload.
    payload: usize,
    end: usize,
}

/// Iterates the records after the header, failing on a malformed or truncated one.
fn records(bytes: &[u8]) -> Result<(usize, impl Iterator<Item = Result<Record, String>> + '_), String> {
    if bytes.len() < 12 || &bytes[..6] != b"WPILOG" {
        return Err("This file is not a WPILOG recording.".into());
    }
    if u16::from_le_bytes([bytes[6], bytes[7]]) != 0x0100 {
        return Err("Unsupported WPILOG version.".into());
    }
    let header = 12usize
        .checked_add(u32::from_le_bytes(bytes[8..12].try_into().unwrap()) as usize)
        .filter(|&h| h <= bytes.len())
        .ok_or("Truncated WPILOG header.")?;
    let mut offset = header;
    let iter = std::iter::from_fn(move || {
        if offset >= bytes.len() {
            return None;
        }
        let start = offset;
        let flags = bytes[offset];
        let read = |at: &mut usize, n: usize| -> Option<u64> {
            let slice = bytes.get(*at..*at + n)?;
            *at += n;
            Some(slice.iter().rev().fold(0u64, |acc, &b| (acc << 8) | b as u64))
        };
        let mut at = offset + 1;
        let parsed = (|| {
            let entry = read(&mut at, (flags & 3) as usize + 1)? as u32;
            let size = read(&mut at, ((flags >> 2) & 3) as usize + 1)? as usize;
            let time = read(&mut at, ((flags >> 4) & 7) as usize + 1)?;
            let end = at.checked_add(size).filter(|&e| e <= bytes.len())?;
            Some(Record { entry, time, start, payload: at, end })
        })();
        match parsed {
            Some(record) => {
                offset = record.end;
                Some(Ok(record))
            }
            None => {
                offset = bytes.len();
                Some(Err("The recording ends in an incomplete record. Wait for it to finish writing.".into()))
            }
        }
    });
    Ok((header, iter))
}

fn le_u32(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
}

/// A start record's entry id, name and type.
pub(crate) fn start_record(payload: &[u8]) -> Option<(u32, &[u8], &[u8])> {
    if payload.first() != Some(&0) {
        return None;
    }
    let entry = le_u32(payload, 1)?;
    let name_len = le_u32(payload, 5)? as usize;
    let name = payload.get(9..9 + name_len)?;
    let type_at = 9 + name_len;
    let type_len = le_u32(payload, type_at)? as usize;
    let kind = payload.get(type_at + 4..type_at + 4 + type_len)?;
    Some((entry, name, kind))
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Kind {
    Double,
    Float,
    Int,
    /// Deduplicated only: a short pulse can matter.
    Flag,
    /// Structs, arrays, strings: deduplicated; a value overwritten at the same timestamp is dropped,
    /// and light uploads thin them.
    Other,
    /// Kept whole: schemas, and text streams where a repeated line is a new event.
    Keep,
}

pub(crate) fn kind_of(name: &[u8], kind: &[u8]) -> Kind {
    let lower = String::from_utf8_lossy(name).to_ascii_lowercase();
    match kind {
        b"double" => Kind::Double,
        b"float" => Kind::Float,
        b"int64" => Kind::Int,
        b"boolean" => Kind::Flag,
        b"structschema" => Kind::Keep,
        k if k.starts_with(b"proto:FileDescriptor") => Kind::Keep,
        b"string" | b"json" | b"raw"
            if ["console", "message", "event", "print", "stdout", "stderr"]
                .iter()
                .any(|w| lower.contains(w)) =>
        {
            Kind::Keep
        }
        _ => Kind::Other,
    }
}

fn number(kind: Kind, payload: &[u8]) -> Option<f64> {
    match (kind, payload.len()) {
        (Kind::Double, 8) => Some(f64::from_le_bytes(payload.try_into().ok()?)),
        (Kind::Float, 4) => Some(f32::from_le_bytes(payload.try_into().ok()?) as f64),
        (Kind::Int, 8) => Some(i64::from_le_bytes(payload.try_into().ok()?) as f64),
        _ => None,
    }
}

/// One signal, from its start record to its finish record.
struct Entry {
    kind: Kind,
    /// Index of the entry's last data record.
    last: usize,
    first_time: u64,
    last_time: u64,
    count: u64,
    bytes: u64,
    /// Index and time of the entry's latest data record so far.
    latest: Option<(usize, u64)>,
    /// Its timestamps go backwards somewhere. The record before one in the file is then not the one
    /// before it in time, so none can be called a repeat.
    backwards: bool,
}

/// The current rate-cap window of one entry: indices of its lowest, highest and last record.
struct Window {
    slot: u64,
    min: (f64, usize),
    max: (f64, usize),
    last: usize,
}

/// Records averaging more than this (game-piece arrays, vision targets) count as bulky.
const BULKY_BYTES: u64 = 1024;
/// The rate light uploads keep bulky signals at.
const BULKY_HZ: u64 = 10;

/// How much detail an upload keeps.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Options {
    /// Numeric signals faster than this keep each window's lowest, highest and last value.
    /// `None` (or 0) keeps every rate.
    pub max_rate_hz: Option<u32>,
    /// Light upload: also thin other fast signals (poses, arrays, structs, strings) to that rate,
    /// and bulky ones (over 1 KB a record) to 10 Hz, keeping the last value of each window.
    /// Booleans, event streams (console, messages) and schemas are never thinned.
    pub thin_all: bool,
}

/// Compact a WPILOG. Default options only drop values a viewer can never show.
pub fn compact(bytes: &[u8], options: Options) -> Result<(Vec<u8>, Compaction), String> {
    // Pass 1: what each data record belongs to. Entry ids can be reused after a finish record,
    // so records are tied to a "generation" of the entry.
    let mut generations: Vec<Entry> = Vec::new();
    let mut active: HashMap<u32, usize> = HashMap::new();
    let mut owner: Vec<u32> = Vec::new(); // generation + 1 per record; 0 for control and orphans
    let mut superseded: Vec<bool> = Vec::new();
    let (header, iter) = records(bytes)?;
    for (index, record) in iter.enumerate() {
        let record = record?;
        let payload = &bytes[record.payload..record.end];
        superseded.push(false);
        if record.entry == 0 {
            owner.push(0);
            if let Some((entry, name, kind)) = start_record(payload) {
                let kind = kind_of(name, kind);
                generations.push(Entry { kind, last: usize::MAX, first_time: u64::MAX, last_time: 0, count: 0, bytes: 0, latest: None, backwards: false });
                active.insert(entry, generations.len() - 1);
            } else if payload.first() == Some(&1) {
                if let Some(entry) = le_u32(payload, 1) {
                    active.remove(&entry);
                }
            }
            continue;
        }
        let Some(&generation) = active.get(&record.entry) else {
            owner.push(0);
            continue;
        };
        owner.push(generation as u32 + 1);
        let entry = &mut generations[generation];
        entry.last = index;
        entry.first_time = entry.first_time.min(record.time);
        entry.last_time = entry.last_time.max(record.time);
        entry.count += 1;
        entry.bytes += payload.len() as u64;
        // A struct or array overwritten at the same timestamp (sim substeps) holds for no time at all.
        if entry.kind == Kind::Other {
            if let Some((previous, time)) = entry.latest {
                superseded[previous] = time == record.time;
            }
        }
        entry.backwards |= entry.latest.is_some_and(|(_, time)| record.time < time);
        entry.latest = Some((index, record.time));
    }

    // Which signals are thinned, and to what window (microseconds). Only signals actually faster
    // than their cap are touched.
    let cap = options.max_rate_hz.filter(|&hz| hz > 0).map(|hz| hz as u64);
    let windows_of: Vec<Option<u64>> = generations
        .iter()
        .map(|e| {
            let hz = match e.kind {
                Kind::Double | Kind::Float | Kind::Int => cap?,
                Kind::Other if options.thin_all => {
                    let bulky = e.count > 0 && e.bytes / e.count > BULKY_BYTES;
                    if bulky { cap.map_or(BULKY_HZ, |c| c.min(BULKY_HZ)) } else { cap? }
                }
                _ => return None,
            };
            let span = e.last_time.checked_sub(e.first_time).filter(|&s| s > 0)?;
            ((e.count - 1) as f64 / (span as f64 / 1e6) > hz as f64).then(|| (1_000_000 / hz).max(1))
        })
        .collect();

    // Pass 2: per window of each thinned signal, keep the lowest, highest and last value (numbers)
    // or the last value (everything else).
    let mut thinned: Vec<bool> = vec![false; owner.len()];
    if windows_of.iter().any(Option::is_some) {
        let mut windows: HashMap<usize, Window> = HashMap::new();
        let close = |w: Window, thinned: &mut Vec<bool>| {
            for i in [w.min.1, w.max.1, w.last] {
                thinned[i] = false;
            }
        };
        let (_, iter) = records(bytes)?;
        for (index, record) in iter.enumerate() {
            let record = record?;
            let Some(g) = owner[index].checked_sub(1).map(|g| g as usize) else { continue };
            let Some(width) = windows_of[g] else { continue };
            let entry = &generations[g];
            let value = match number(entry.kind, &bytes[record.payload..record.end]) {
                Some(v) if v.is_nan() => continue, // Always kept.
                Some(v) => Some(v),
                None => None,
            };
            thinned[index] = true;
            let slot = record.time / width;
            match (windows.get_mut(&g), value) {
                (Some(w), None) if w.slot == slot => (w.min.1, w.max.1, w.last) = (index, index, index),
                (Some(w), Some(value)) if w.slot == slot => {
                    if value < w.min.0 {
                        w.min = (value, index);
                    }
                    if value > w.max.0 {
                        w.max = (value, index);
                    }
                    w.last = index;
                }
                _ => {
                    let v = value.unwrap_or(0.0);
                    let fresh = Window { slot, min: (v, index), max: (v, index), last: index };
                    if let Some(w) = windows.insert(g, fresh) {
                        close(w, &mut thinned);
                    }
                }
            }
        }
        for (_, w) in windows.drain() {
            close(w, &mut thinned);
        }
    }

    // Pass 3: copy the header and every record that still says something.
    let mut out = Vec::with_capacity(bytes.len() / 4);
    out.extend_from_slice(&bytes[..header]);
    let mut previous: HashMap<usize, (usize, usize)> = HashMap::new();
    let mut stats = Compaction::default();
    let (_, iter) = records(bytes)?;
    for (index, record) in iter.enumerate() {
        let record = record?;
        stats.records += 1;
        let keep = match owner[index].checked_sub(1).map(|g| g as usize) {
            None => true,
            Some(g) => {
                let entry = &generations[g];
                let payload = &bytes[record.payload..record.end];
                let last = index == entry.last;
                let repeat = entry.kind != Kind::Keep
                    && !entry.backwards
                    && previous.get(&g).is_some_and(|&(a, b)| &bytes[a..b] == payload);
                if last {
                    true
                } else if repeat {
                    stats.repeats += 1;
                    false
                } else if superseded[index] {
                    stats.superseded += 1;
                    false
                } else if thinned[index] {
                    stats.thinned += 1;
                    false
                } else {
                    true
                }
            }
        };
        if keep {
            if let Some(g) = owner[index].checked_sub(1) {
                previous.insert(g as usize, (record.payload, record.end));
            }
            stats.kept += 1;
            out.extend_from_slice(&bytes[record.start..record.end]);
        }
    }
    Ok((out, stats))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// Writes WPILOGs for tests: fixed-width headers (4-byte id, 4-byte size, 8-byte time).
    pub struct Writer(pub Vec<u8>);
    impl Writer {
        pub fn new() -> Self {
            let mut b = b"WPILOG".to_vec();
            b.extend_from_slice(&0x0100u16.to_le_bytes());
            let extra = b"test header";
            b.extend_from_slice(&(extra.len() as u32).to_le_bytes());
            b.extend_from_slice(extra);
            Writer(b)
        }
        pub fn record(&mut self, entry: u32, time: u64, payload: &[u8]) {
            self.0.push(0b0111_1111);
            self.0.extend_from_slice(&entry.to_le_bytes());
            self.0.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            self.0.extend_from_slice(&time.to_le_bytes());
            self.0.extend_from_slice(payload);
        }
        pub fn start(&mut self, entry: u32, name: &str, kind: &str) {
            let mut p = vec![0u8];
            p.extend_from_slice(&entry.to_le_bytes());
            for s in [name, kind, "{\"source\":\"test\"}"] {
                p.extend_from_slice(&(s.len() as u32).to_le_bytes());
                p.extend_from_slice(s.as_bytes());
            }
            self.record(0, 0, &p);
        }
        pub fn double(&mut self, entry: u32, time: u64, value: f64) {
            self.record(entry, time, &value.to_le_bytes());
        }
    }

    /// Every data record as (entry, time, payload), and the control records, in order.
    fn parse(bytes: &[u8]) -> (Vec<(u32, u64, Vec<u8>)>, Vec<Vec<u8>>) {
        let (_, iter) = records(bytes).unwrap();
        let mut data = Vec::new();
        let mut control = Vec::new();
        for r in iter {
            let r = r.unwrap();
            let payload = bytes[r.payload..r.end].to_vec();
            if r.entry == 0 {
                control.push(payload);
            } else {
                data.push((r.entry, r.time, payload));
            }
        }
        (data, control)
    }

    /// The value an entry holds at `time`: its latest record at or before it.
    fn value_at(data: &[(u32, u64, Vec<u8>)], entry: u32, time: u64) -> Option<Vec<u8>> {
        data.iter().filter(|(e, t, _)| *e == entry && *t <= time).last().map(|(_, _, p)| p.clone())
    }

    #[test]
    fn repeated_values_are_dropped_without_changing_any_value() {
        let mut w = Writer::new();
        w.start(1, "/Robot/Voltage", "double");
        w.start(2, "/Robot/Enabled", "boolean");
        w.start(3, "/Robot/Mode", "string");
        w.start(4, "console", "string");
        w.start(5, "/.schema/struct:Pose2d", "structschema");
        w.record(5, 1, b"Translation2d translation;Rotation2d rotation");
        for i in 0..1000u64 {
            let t = 1_000 + i * 20_000; // 50 Hz
            w.double(1, t, if (200..260).contains(&i) { 7.1 } else { 12.4 });
            w.record(2, t, &[(i >= 100) as u8]);
            w.record(3, t, if i < 500 { b"auto" } else { b"teleop" });
            w.record(4, t, b"same line printed again");
        }
        let original = w.0;
        let (packed, stats) = compact(&original, Options::default()).unwrap();
        assert!(packed.len() * 2 < original.len(), "{} -> {}", original.len(), packed.len());
        assert_eq!(packed[..23], original[..23], "header and extra header are unchanged");
        let (before, control_before) = parse(&original);
        let (after, control_after) = parse(&packed);
        assert_eq!(control_after, control_before, "start/finish/metadata records are all kept");
        // Every entry holds the same value at every timestamp of the original.
        for (entry, time, _) in &before {
            assert_eq!(value_at(&after, *entry, *time), value_at(&before, *entry, *time), "entry {entry} at {time}");
        }
        // Console lines and schemas are events, not state: all kept.
        assert_eq!(after.iter().filter(|r| r.0 == 4).count(), 1000);
        assert_eq!(after.iter().filter(|r| r.0 == 5).count(), 1);
        // First and last record of each entry survive, so the time span is unchanged.
        for entry in 1..=3 {
            let times: Vec<_> = after.iter().filter(|r| r.0 == entry).map(|r| r.1).collect();
            assert_eq!(times.first(), Some(&1_000));
            assert_eq!(times.last(), Some(&(1_000 + 999 * 20_000)));
        }
        assert_eq!(stats.records, stats.kept + stats.repeats + stats.superseded);
        assert_eq!(stats.thinned, 0);
    }

    #[test]
    fn a_late_record_still_starts_its_value_at_its_own_time() {
        let mut w = Writer::new();
        w.start(1, "/Vision/Distance", "double");
        for (time, value) in [(10, 1.0), (30, 2.0), (20, 2.0), (40, 3.0)] {
            w.double(1, time, value);
        }
        // Readers sort by time, so 2.0 holds from 20.
        let (packed, _) = compact(&w.0, Options::default()).unwrap();
        assert_eq!(parse(&packed).0, parse(&w.0).0);
    }

    #[test]
    fn rate_cap_keeps_each_windows_min_and_max() {
        let mut w = Writer::new();
        w.start(1, "/PDH/Current", "double");
        w.start(2, "/Slow", "double");
        // 1 kHz with a one-sample spike and a one-sample dip, capped at 100 Hz.
        let value = |i: u64| match i {
            333 => 250.0,
            777 => -3.0,
            _ => (i as f64 * 0.37).sin() * 10.0 + 20.0,
        };
        for i in 0..2000u64 {
            w.double(1, i * 1_000, value(i));
            if i % 20 == 0 {
                w.double(2, i * 1_000, i as f64); // 50 Hz: never thinned
            }
        }
        let original = w.0;
        let (packed, stats) = compact(&original, Options { max_rate_hz: Some(100), thin_all: false }).unwrap();
        let (before, _) = parse(&original);
        let (after, _) = parse(&packed);
        assert!(stats.thinned > 1000, "{stats:?}");
        assert_eq!(after.iter().filter(|r| r.0 == 2).count(), 100, "slower signals are untouched");
        let fast: Vec<(u64, f64)> = after
            .iter()
            .filter(|r| r.0 == 1)
            .map(|r| (r.1, f64::from_le_bytes(r.2[..].try_into().unwrap())))
            .collect();
        assert!(fast.len() <= 3 * 200, "{}", fast.len());
        // Per 10 ms window: the same minimum and maximum, and the same value at the window's end.
        for slot in 0..200u64 {
            let window = |data: &Vec<(u64, f64)>| {
                let v: Vec<f64> = data.iter().filter(|(t, _)| t / 10_000 == slot).map(|r| r.1).collect();
                (v.iter().cloned().fold(f64::MAX, f64::min), v.iter().cloned().fold(f64::MIN, f64::max), *v.last().unwrap())
            };
            let original: Vec<(u64, f64)> = before
                .iter()
                .filter(|r| r.0 == 1)
                .map(|r| (r.1, f64::from_le_bytes(r.2[..].try_into().unwrap())))
                .collect();
            assert_eq!(window(&fast), window(&original), "window {slot}");
        }
        assert!(fast.iter().any(|r| r.1 == 250.0) && fast.iter().any(|r| r.1 == -3.0), "spike and dip survive");
    }

    #[test]
    fn light_mode_thins_fast_arrays_to_each_windows_last_value() {
        let mut w = Writer::new();
        w.start(1, "/Sim/GamePieces", "struct:Translation3d[]");
        w.start(2, "/RealOutputs/Console", "string");
        w.start(3, "/Mode", "string");
        for i in 0..1000u64 {
            let t = i * 2_000; // 500 Hz
            let pieces: Vec<u8> = (0..24).map(|k| (i as u8).wrapping_add(k)).collect();
            w.record(1, t, &pieces);
            w.record(2, t, format!("line {}", i % 3).as_bytes());
            if i % 10 == 0 {
                w.record(3, t, format!("mode {i}").as_bytes()); // 50 Hz: never thinned
            }
        }
        let original = w.0;
        let (lossless, _) = compact(&original, Options { max_rate_hz: Some(100), thin_all: false }).unwrap();
        let (light, stats) = compact(&original, Options { max_rate_hz: Some(100), thin_all: true }).unwrap();
        assert_eq!(parse(&lossless).0.iter().filter(|r| r.0 == 1).count(), 1000, "arrays are only thinned when asked");
        let (before, _) = parse(&original);
        let (after, _) = parse(&light);
        assert_eq!(after.iter().filter(|r| r.0 == 1).count(), 200, "{stats:?}");
        assert_eq!(after.iter().filter(|r| r.0 == 2).count(), 1000, "event streams are never thinned");
        assert_eq!(after.iter().filter(|r| r.0 == 3).count(), 100);
        // At the end of every 10 ms window the arrays hold exactly what the original held.
        for slot in 0..100u64 {
            let end = slot * 10_000 + 9_999;
            assert_eq!(value_at(&after, 1, end), value_at(&before, 1, end), "window {slot}");
        }
    }

    #[test]
    fn values_overwritten_at_the_same_timestamp_are_dropped() {
        let mut w = Writer::new();
        w.start(1, "/Sim/Pieces", "struct:Translation3d[]");
        w.start(2, "/Voltage", "double");
        w.start(3, "/Brownout", "boolean");
        for i in 0..100u64 {
            for step in 0..5u8 {
                w.record(1, i * 20_000, &[i as u8, step, 7, 7]); // sim substeps share a timestamp
                w.double(2, i * 20_000, 12.0 - step as f64); // numbers keep every sample (a dip counts)
                w.record(3, i * 20_000, &[(step == 2) as u8]); // so do flags (a pulse counts)
            }
        }
        let (packed, stats) = compact(&w.0, Options::default()).unwrap();
        let (before, _) = parse(&w.0);
        let (after, _) = parse(&packed);
        assert_eq!(after.iter().filter(|r| r.0 == 1).count(), 100, "{stats:?}");
        assert_eq!(stats.superseded, 400);
        assert_eq!(after.iter().filter(|r| r.0 == 2).count(), 500);
        assert_eq!(after.iter().filter(|r| r.0 == 3 && r.2 == [1]).count(), 100, "every pulse survives");
        for (entry, time, _) in &before {
            assert_eq!(value_at(&after, *entry, *time), value_at(&before, *entry, *time));
        }
    }

    #[test]
    fn reused_entry_ids_and_bad_files() {
        let mut w = Writer::new();
        w.start(1, "/A", "double");
        w.double(1, 10, 1.0);
        w.double(1, 20, 1.0);
        let mut finish = vec![1u8];
        finish.extend_from_slice(&1u32.to_le_bytes());
        w.record(0, 30, &finish);
        w.start(1, "/B", "double");
        w.double(1, 40, 1.0); // Same bytes, different signal: kept.
        let (packed, _) = compact(&w.0, Options::default()).unwrap();
        let (after, control) = parse(&packed);
        assert_eq!(control.len(), 3);
        assert_eq!(after.iter().map(|r| r.1).collect::<Vec<_>>(), [10, 20, 40]);
        assert!(compact(b"not a log at all", Options::default()).is_err());
        let mut truncated = w.0.clone();
        truncated.truncate(truncated.len() - 3);
        assert!(compact(&truncated, Options::default()).unwrap_err().contains("incomplete"));
    }
}

/// `MAYHEM_COMPACT_SAMPLE=<path.wpilog> cargo test --release measure_sample -- --ignored --nocapture`
#[cfg(test)]
#[test]
#[ignore]
fn measure_sample() {
    use std::io::Write as _;
    let path = std::env::var("MAYHEM_COMPACT_SAMPLE").expect("MAYHEM_COMPACT_SAMPLE");
    let bytes = std::fs::read(&path).unwrap();
    let gzip = |b: &[u8]| {
        let mut e = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        e.write_all(b).unwrap();
        e.finish().unwrap().len()
    };
    let mb = |n: usize| n as f64 / 1e6;
    let started = std::time::Instant::now();
    let plain = gzip(&bytes);
    println!("original {:.1} MB, gzip only {:.1} MB ({:?})", mb(bytes.len()), mb(plain), started.elapsed());
    for (max_rate_hz, thin_all) in [(None, false), (Some(100), false), (Some(100), true), (Some(50), true)] {
        let started = std::time::Instant::now();
        let (out, stats) = compact(&bytes, Options { max_rate_hz, thin_all }).unwrap();
        let compacted = started.elapsed();
        let packed = gzip(&out);
        println!(
            "cap {max_rate_hz:?} thin_all {thin_all}: compacted {:.1} MB, gzipped {:.1} MB ({:.0}x smaller); {stats:?}; compact {compacted:?}, total {:?}",
            mb(out.len()), mb(packed), bytes.len() as f64 / packed as f64, started.elapsed()
        );
    }
}
