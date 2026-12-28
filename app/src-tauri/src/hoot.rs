//! CTRE Hoot logs (.hoot): converted to WPILOG with CTRE's owlet tool, the way AdvantageScope does it
//! (its src/main/electron/owletDownload.ts and owletInterface.ts). Hoot is a closed format; owlet is
//! CTRE's converter, one build per log "compliancy" (byte 70 of the file). The build a log needs is
//! downloaded on first use from CTRE's redistribution index, checked against the index's SHA-1, and
//! kept under the app's local data folder (owlet/owlet-<version>-C<compliancy>).
//!
//! Studio's file picker has no path, so hoot_convert takes the log's bytes as the raw request body;
//! the desktop's own file opens can send `{ "path": … }` instead. The person accepts CTRE's licence
//! in the app before the first conversion (app/src/suite/studio/hoot.tsx, accept_ctre_license), and
//! hoot_convert refuses until they have.
//!
//! owlet starts a new WPILOG file each time one reaches 1 GB. Unlike AdvantageScope, which opens
//! only the first, the parts are joined into one log without the records that repeat a signal's
//! previous value (log_merge.rs): a 1 GB conversion of a 34 MB sim log becomes 25 MB.
use serde::{Deserialize, Serialize};
use sha1::{Digest, Sha1};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::Manager;

use crate::log_merge::{self, Merge};

const INDEX_URL: &str = "https://redist.ctr-electronics.com/index.json";
/// Where the compliancy byte is in a Hoot file.
const COMPLIANCY_AT: usize = 70;
/// The oldest compliancy owlet reads (Phoenix 2024).
const MIN_COMPLIANCY: u8 = 6;
/// owlet builds are ~30 MB; anything far bigger is not one.
const MAX_OWLET: u64 = 256 * 1024 * 1024;
/// The largest log Studio opens (MAX_STUDIO_BYTES in app/src/studio/store.ts).
const MAX_OUTPUT: u64 = 1024 * 1024 * 1024;
/// Recorded in the app's local data folder when the person accepts CTRE's license.
const LICENSE_FILE: &str = "ctre-license-accepted";
pub const LICENSE_URL: &str = "https://raw.githubusercontent.com/CrossTheRoadElec/Phoenix-Releases/refs/heads/master/CTRE_LICENSE.txt";
pub const LICENSE_REQUIRED: &str = "Hoot log files cannot be decoded without agreeing to CTRE's end user license agreement.";
/// Conversion folders left by a crash are removed after this long.
const STALE: Duration = Duration::from_secs(24 * 3600);

/// One download or check at a time, so two conversions never write the same owlet file.
static OWLET_LOCK: Mutex<()> = Mutex::new(());

/// The log's compliancy (which owlet build reads it), from the first bytes of the file.
pub fn compliancy(head: &[u8]) -> Result<u8, String> {
    let value = *head.get(COMPLIANCY_AT).ok_or("The Hoot log file could not be opened: it is too short to be a Hoot log.")?;
    if value < MIN_COMPLIANCY {
        return Err("The Hoot log file is too old to be decoded. Hoot logs must be produced by Phoenix 2024 or later.".into());
    }
    Ok(value)
}

#[derive(Deserialize)]
struct Index {
    #[serde(rename = "JsonVersion")]
    json_version: String,
    #[serde(rename = "Tools")]
    tools: Vec<Tool>,
}
#[derive(Deserialize)]
struct Tool {
    #[serde(rename = "Name")]
    name: String,
    #[serde(rename = "Items")]
    items: Vec<Item>,
}
/// Only owlet's items are used; other tools' entries may leave fields out (CTRE's index lists tools
/// with no compliancy), so every field is optional.
#[derive(Deserialize)]
struct Item {
    #[serde(rename = "Version", default)]
    version: String,
    #[serde(rename = "Compliancy", default)]
    compliancy: Option<u32>,
    #[serde(rename = "Urls", default)]
    urls: HashMap<String, serde_json::Value>,
}

/// An owlet build to use: its version, download URL and expected SHA-1 (hex).
#[derive(Debug, PartialEq)]
pub struct Build {
    pub version: String,
    pub compliancy: u8,
    pub url: String,
    pub sha1: String,
}

/// owlet's platform key in CTRE's index for this computer (AdvantageScope's getOwletPlatform).
pub fn platform() -> Option<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", _) => Some("macosuniversal"),
        ("windows", _) => Some("windowsx86-64"),
        ("linux", "x86_64") => Some("linuxx86-64"),
        ("linux", "aarch64") => Some("linuxarm64"),
        _ => None,
    }
}

/// Compares dotted version numbers numerically ("26.10.0" > "26.9.1").
fn compare_versions(a: &str, b: &str) -> std::cmp::Ordering {
    let parts = |v: &str| v.split(['.', '-']).map(|p| p.parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
    let (a, b) = (parts(a), parts(b));
    for i in 0..a.len().max(b.len()) {
        let ord = a.get(i).unwrap_or(&0).cmp(b.get(i).unwrap_or(&0));
        if ord.is_ne() {
            return ord;
        }
    }
    std::cmp::Ordering::Equal
}

/// The newest owlet build for a compliancy on a platform, from CTRE's index JSON.
pub fn choose(index: &str, compliancy: u8, platform: &str) -> Result<Build, String> {
    let index: Index = serde_json::from_str(index).map_err(|_| "CTRE's download index could not be read.".to_string())?;
    if index.json_version != "1.0.0.0" {
        return Err(format!("CTRE's download index has a format this version of Mayhem doesn't know ({}). Update Mayhem.", index.json_version));
    }
    let owlet = index.tools.iter().find(|t| t.name == "owlet").ok_or("CTRE's download index has no owlet converter.")?;
    let sha1_key = format!("{platform}-sha1");
    owlet
        .items
        .iter()
        .filter_map(|i| {
            let url = i.urls.get(platform)?.as_str()?;
            let sha1 = i.urls.get(&sha1_key)?.as_str()?;
            (i.compliancy == Some(compliancy as u32)).then(|| Build { version: i.version.clone(), compliancy, url: url.into(), sha1: sha1.to_lowercase() })
        })
        .max_by(|a, b| compare_versions(&a.version, &b.version))
        .ok_or_else(|| format!("The Hoot log cannot be decoded: CTRE has no owlet converter for this log's version (compliancy {compliancy}) on this computer."))
}

pub fn sha1_hex(bytes: &[u8]) -> String {
    Sha1::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

/// The file name a build is stored under (AdvantageScope's names: owlet-<version>-C<compliancy>).
pub fn file_name(version: &str, compliancy: u8) -> String {
    format!("owlet-{version}-C{compliancy}{}", if cfg!(windows) { ".exe" } else { "" })
}

/// The compliancy a stored owlet file is for, from its name (`-temp` downloads are not builds).
fn stored_compliancy(name: &str) -> Option<u8> {
    let stem = name.strip_suffix(".exe").unwrap_or(name);
    if !stem.starts_with("owlet-") || stem.ends_with("-temp") {
        return None;
    }
    stem.rsplit_once("-C")?.1.parse().ok()
}

/// A stored build for a compliancy, if one was downloaded before.
fn stored(dir: &Path, compliancy: u8) -> Option<PathBuf> {
    let mut found: Vec<PathBuf> = fs::read_dir(dir).ok()?.flatten().filter(|e| stored_compliancy(&e.file_name().to_string_lossy()) == Some(compliancy)).map(|e| e.path()).collect();
    found.sort();
    found.pop()
}

fn client(timeout: u64) -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .user_agent("Mayhem")
        .timeout(Duration::from_secs(timeout))
        .https_only(true)
        .build()
        .map_err(|_| "Could not start a connection to CTRE's download server.".into())
}

fn fetch_index() -> Result<String, String> {
    let response = client(15)?.get(INDEX_URL).send().map_err(|_| "Could not reach CTRE's download server to get the owlet converter. Check the internet connection and try again.".to_string())?;
    if !response.status().is_success() {
        return Err(format!("CTRE's download server did not answer ({}). Try again later.", response.status().as_u16()));
    }
    response.text().map_err(|_| "CTRE's download index could not be read.".into())
}

/// Downloads a build into `dir`, checks its SHA-1, makes it runnable, and replaces older builds of
/// the same compliancy. Returns its path.
fn install(dir: &Path, build: &Build) -> Result<PathBuf, String> {
    fs::create_dir_all(dir).map_err(|e| format!("Could not make the owlet folder: {e}"))?;
    let url = reqwest::Url::parse(&build.url).map_err(|_| "CTRE's download index has a bad owlet link.")?;
    if url.scheme() != "https" {
        return Err("CTRE's download index has a bad owlet link.".into());
    }
    let response = client(300)?.get(url).send().map_err(|_| "Could not download CTRE's owlet converter. Check the internet connection and try again.".to_string())?;
    if !response.status().is_success() {
        return Err(format!("Could not download CTRE's owlet converter ({}).", response.status().as_u16()));
    }
    if response.content_length().unwrap_or(0) > MAX_OWLET {
        return Err("CTRE's owlet download is far bigger than expected; it was not saved.".into());
    }
    let bytes = response.bytes().map_err(|_| "The owlet download was interrupted. Try again.".to_string())?;
    if sha1_hex(&bytes) != build.sha1 {
        return Err("The owlet download did not match CTRE's checksum, so it was not used. Try again.".into());
    }
    let name = file_name(&build.version, build.compliancy);
    let temp = dir.join(format!("{}-temp", name.trim_end_matches(".exe")));
    fs::write(&temp, &bytes).map_err(|e| format!("Could not save owlet: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&temp, fs::Permissions::from_mode(0o755)).map_err(|e| format!("Could not make owlet runnable: {e}"))?;
    }
    if let Ok(entries) = fs::read_dir(dir) {
        for e in entries.flatten() {
            if stored_compliancy(&e.file_name().to_string_lossy()) == Some(build.compliancy) {
                let _ = fs::remove_file(e.path());
            }
        }
    }
    let path = dir.join(name);
    fs::rename(&temp, &path).map_err(|e| format!("Could not save owlet: {e}"))?;
    Ok(path)
}

/// The owlet build for a compliancy: the newest one CTRE lists (downloaded when it isn't stored or
/// doesn't match its checksum), or the stored one when CTRE's server can't be reached.
pub fn owlet_for(dir: &Path, compliancy: u8, index: impl FnOnce() -> Result<String, String>) -> Result<PathBuf, String> {
    let _lock = OWLET_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let platform = platform().ok_or("CTRE's owlet converter is not made for this kind of computer, so Hoot logs can't be decoded here.")?;
    let offline = stored(dir, compliancy);
    let index = match index() {
        Ok(text) => text,
        Err(e) => return offline.ok_or(e),
    };
    let build = choose(&index, compliancy, platform)?;
    let path = dir.join(file_name(&build.version, compliancy));
    if fs::read(&path).map(|b| sha1_hex(&b) == build.sha1).unwrap_or(false) {
        return Ok(path);
    }
    install(dir, &build)
}

/// A conversion's folder in `base`, removed with everything in it when dropped. It lives on disk (the
/// app's cache folder), not in the system temp folder, which is often memory (tmpfs) and owlet's
/// output can be gigabytes.
struct TempDir(PathBuf);
impl TempDir {
    fn new(base: &Path) -> Result<Self, String> {
        let mut random = [0u8; 8];
        getrandom::fill(&mut random).map_err(|e| e.to_string())?;
        let dir = base.join(format!("mayhem-hoot-{}", random.iter().map(|b| format!("{b:02x}")).collect::<String>()));
        fs::create_dir_all(&dir).map_err(|e| format!("Could not make a folder for the conversion: {e}"))?;
        Ok(Self(dir))
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Removes conversion folders in `base` older than `age` (left behind if the app was killed).
fn remove_stale(base: &Path, age: Duration) {
    for entry in fs::read_dir(base).into_iter().flatten().flatten() {
        let old = entry.metadata().and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|e| e >= age));
        if old && entry.file_name().to_string_lossy().starts_with("mayhem-hoot-") {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

/// Whether the person accepted CTRE's license (recorded in `dir`, the app's local data folder).
fn license_accepted(dir: &Path) -> bool {
    dir.join(LICENSE_FILE).is_file()
}

fn accept_license(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("Could not record the license agreement: {e}"))?;
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    fs::write(dir.join(LICENSE_FILE), format!("Accepted {LICENSE_URL} at unix time {at}.\n")).map_err(|e| format!("Could not record the license agreement: {e}"))
}

/// owlet's output as one WPILOG (its parts joined, repeated values dropped), and what the join did.
pub struct Converted {
    pub wpilog: PathBuf,
    pub merge: Merge,
}

/// Converts a Hoot file with owlet (`owlet in.hoot owlet.wpilog -f wpilog`) in `dir`, then joins the
/// files owlet wrote (owlet.wpilog, owlet.2.wpilog, …) into `dir/converted.wpilog`.
pub fn convert_with(owlet: &Path, hoot: &Path, dir: &Path) -> Result<Converted, String> {
    let first = dir.join("owlet.wpilog");
    let run = Command::new(owlet).arg(hoot).arg(&first).args(["-f", "wpilog"]).output().map_err(|e| format!("Could not run CTRE's owlet converter: {e}"))?;
    if !run.status.success() {
        // owlet draws a progress bar on stdout; its last line is the reason.
        let said = String::from_utf8_lossy(if run.stderr.is_empty() { &run.stdout } else { &run.stderr }).trim().lines().last().unwrap_or("").chars().take(300).collect::<String>();
        return Err(format!("CTRE's owlet converter could not convert this Hoot log{}", if said.is_empty() { ".".into() } else { format!(": {said}") }));
    }
    if !first.is_file() {
        return Err("CTRE's owlet converter finished but wrote no WPILOG.".into());
    }
    let wpilog = dir.join("converted.wpilog");
    let merge = log_merge::merge(&log_merge::parts_of(&first), &wpilog, true)?;
    if merge.bytes_out > MAX_OUTPUT {
        let _ = fs::remove_file(&wpilog);
        return Err(format!(
            "This Hoot log converts to {:.1} GB of WPILOG even without repeated values; Studio opens logs up to 1 GB.",
            merge.bytes_out as f64 / 1e9
        ));
    }
    Ok(Converted { wpilog, merge })
}

/// Whether every device in the log is Pro-licensed (`owlet in.hoot --check-pro`; "NOT" means some aren't).
pub fn check_pro_with(owlet: &Path, hoot: &Path) -> Result<bool, String> {
    let run = Command::new(owlet).arg(hoot).arg("--check-pro").output().map_err(|e| format!("Could not run CTRE's owlet converter: {e}"))?;
    if !run.status.success() {
        return Err("CTRE's owlet converter could not check this Hoot log's licensing.".into());
    }
    Ok(!String::from_utf8_lossy(&run.stdout).contains("NOT"))
}

/// convert_with and check_pro_with at once: the licence check reads the whole log too, so it runs
/// beside the conversion instead of before it. The check's answer is None if owlet couldn't tell.
pub fn convert_and_check(owlet: &Path, hoot: &Path, dir: &Path) -> (Option<bool>, Result<Converted, String>) {
    std::thread::scope(|s| {
        let check = s.spawn(|| check_pro_with(owlet, hoot).ok());
        let converted = convert_with(owlet, hoot, dir);
        (check.join().ok().flatten(), converted)
    })
}

/// The Hoot file a request names: written into `temp` when the body is the log's bytes.
fn input(request: &tauri::ipc::Request<'_>, temp: &TempDir) -> Result<PathBuf, String> {
    match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => {
            let path = temp.0.join("log.hoot");
            fs::write(&path, bytes).map_err(|e| format!("Could not save the Hoot log for conversion: {e}"))?;
            Ok(path)
        }
        tauri::ipc::InvokeBody::Json(value) => {
            let path = value.get("path").and_then(|p| p.as_str()).ok_or("Send the Hoot log's bytes or its path.")?;
            Ok(PathBuf::from(path))
        }
    }
}

fn data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path().app_local_data_dir().map_err(|e| e.to_string())
}

fn owlet_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join("owlet"))
}

/// Whether the person has accepted CTRE's license (asked before the first Hoot conversion).
#[tauri::command]
pub fn ctre_license_accepted(app: tauri::AppHandle) -> Result<bool, String> {
    Ok(license_accepted(&data_dir(&app)?))
}

/// Records that the person accepted CTRE's license, after reading it in the app's dialog.
#[tauri::command]
pub fn accept_ctre_license(app: tauri::AppHandle) -> Result<(), String> {
    accept_license(&data_dir(&app)?)
}

fn read_compliancy(path: &Path) -> Result<u8, String> {
    use std::io::Read;
    let mut head = Vec::with_capacity(COMPLIANCY_AT + 1);
    fs::File::open(path)
        .and_then(|f| f.take(COMPLIANCY_AT as u64 + 1).read_to_end(&mut head))
        .map_err(|_| "The Hoot log file could not be opened.".to_string())?;
    compliancy(&head)
}

/// Conversions waiting for the app to take their WPILOG (hoot_output), by id. Their folders are
/// removed when taken, or after ten minutes if never taken.
static WAITING: Mutex<Vec<(String, TempDir, PathBuf, Instant)>> = Mutex::new(Vec::new());
const UNCLAIMED: Duration = Duration::from_secs(600);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HootResult {
    /// Pass to hoot_output for the WPILOG.
    id: String,
    /// Size of the WPILOG.
    bytes: u64,
    /// Size of what owlet wrote, before repeated values were dropped.
    source_bytes: u64,
    /// Bytes of owlet's output that could not be read as records (skipped; normally 0).
    skipped_bytes: u64,
    /// Whether every device is Pro-licensed (fewer signals are logged for the others); null if owlet couldn't tell.
    all_pro: Option<bool>,
}

/// Converts a Hoot log (raw body: its bytes; or `{ path }`) with CTRE's owlet, downloading the build
/// it needs on first use, and checks whether its devices are Pro-licensed. The WPILOG is then taken
/// with hoot_output.
#[tauri::command]
pub async fn hoot_convert(app: tauri::AppHandle, request: tauri::ipc::Request<'_>) -> Result<HootResult, String> {
    if !license_accepted(&data_dir(&app)?) {
        return Err(LICENSE_REQUIRED.into());
    }
    let base = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("hoot");
    fs::create_dir_all(&base).map_err(|e| format!("Could not make a folder for the conversion: {e}"))?;
    remove_stale(&base, STALE);
    let temp = TempDir::new(&base)?;
    let hoot = input(&request, &temp)?;
    let dir = owlet_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let owlet = owlet_for(&dir, read_compliancy(&hoot)?, fetch_index)?;
        let (all_pro, converted) = convert_and_check(&owlet, &hoot, &temp.0);
        let converted = converted?;
        let _ = fs::remove_file(temp.0.join("log.hoot"));
        let Merge { bytes_out: bytes, bytes_in: source_bytes, skipped_bytes, .. } = converted.merge;
        let id = temp.0.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let mut waiting = WAITING.lock().unwrap_or_else(|e| e.into_inner());
        waiting.retain(|(_, _, _, at)| at.elapsed() < UNCLAIMED);
        waiting.push((id.clone(), temp, converted.wpilog, Instant::now()));
        Ok(HootResult { id, bytes, source_bytes, skipped_bytes, all_pro })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The WPILOG a conversion wrote; its folder is removed.
#[tauri::command]
pub async fn hoot_output(id: String) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let taken = {
            let mut waiting = WAITING.lock().unwrap_or_else(|e| e.into_inner());
            let at = waiting.iter().position(|(i, _, _, _)| *i == id).ok_or("That Hoot conversion is gone; open the log again.")?;
            let (_, folder, wpilog, _) = waiting.remove(at);
            (folder, wpilog)
        };
        fs::read(&taken.1).map(tauri::ipc::Response::new).map_err(|e| format!("Could not read the converted log: {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    const INDEX: &str = r#"{"JsonVersion":"1.0.0.0","LatestChannel":"2026","ChannelCompliancy":[],"Tools":[
        {"Name":"phoenix-diagnostic-server","Items":[{"Version":"99.0.0","Compliancy":19,"Urls":{"linuxx86-64":"https://x/y","linuxx86-64-sha1":"00"}}]},
        {"Name":"caniv","Items":[{"Version":"1.0.0","Urls":{"linuxx86-64":"https://x/z"}}]},
        {"Name":"owlet","Items":[
            {"Version":"26.9.1","Compliancy":19,"Urls":{"linuxx86-64":"https://redist/26.9.1","linuxx86-64-sha1":"AAAA"}},
            {"Version":"26.10.0","Compliancy":19,"Urls":{"linuxx86-64":"https://redist/26.10.0","linuxx86-64-sha1":"BBBB","macosuniversal":"https://redist/mac"}},
            {"Version":"26.70.0","Compliancy":21,"Urls":{"linuxx86-64":"https://redist/26.70.0","linuxx86-64-sha1":"cccc"}},
            {"Version":"27.0.0","Compliancy":19,"Urls":{"windowsx86-64":"https://redist/win","windowsx86-64-sha1":"dddd"}}
        ]}]}"#;

    #[test]
    fn reads_the_compliancy_byte() {
        let mut head = vec![0u8; 80];
        head[70] = 19;
        assert_eq!(compliancy(&head), Ok(19));
        head[70] = 5;
        assert!(compliancy(&head).unwrap_err().contains("Phoenix 2024 or later"));
        assert!(compliancy(&head[..70]).unwrap_err().contains("too short"));
    }

    #[test]
    fn chooses_the_newest_build_for_the_compliancy_and_platform() {
        let build = choose(INDEX, 19, "linuxx86-64").unwrap();
        assert_eq!(build, Build { version: "26.10.0".into(), compliancy: 19, url: "https://redist/26.10.0".into(), sha1: "bbbb".into() });
        assert_eq!(choose(INDEX, 21, "linuxx86-64").unwrap().version, "26.70.0");
        assert_eq!(choose(INDEX, 19, "windowsx86-64").unwrap().version, "27.0.0");
        // A build without a checksum for the platform is never used.
        assert!(choose(INDEX, 19, "macosuniversal").unwrap_err().contains("compliancy 19"));
        assert!(choose(INDEX, 6, "linuxx86-64").is_err());
        assert!(choose(r#"{"JsonVersion":"2.0.0.0","Tools":[]}"#, 19, "linuxx86-64").unwrap_err().contains("Update Mayhem"));
    }

    #[test]
    fn hashes_with_sha1() {
        assert_eq!(sha1_hex(b"abc"), "a9993e364706816aba3e25717850c26c9cd0d89d");
        assert_eq!(sha1_hex(b""), "da39a3ee5e6b4b0d3255bfef95601890afd80709");
    }

    #[test]
    fn names_stored_builds_by_compliancy() {
        assert_eq!(stored_compliancy("owlet-26.10.0-C19"), Some(19));
        assert_eq!(stored_compliancy("owlet-26.10.0-C19.exe"), Some(19));
        assert_eq!(stored_compliancy("owlet-26.10.0-C1"), Some(1));
        assert_eq!(stored_compliancy("owlet-26.10.0-C19-temp"), None);
        assert_eq!(stored_compliancy("notes.txt"), None);
    }

    #[test]
    fn uses_a_stored_build_when_ctre_is_unreachable_and_rechecks_it_otherwise() {
        let dir = std::env::temp_dir().join(format!("mayhem-owlet-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        assert!(owlet_for(&dir, 19, || Err("offline".into())).unwrap_err().contains("offline"));
        let stored_path = dir.join(file_name("26.10.0", 19));
        fs::write(&stored_path, b"abc").unwrap();
        fs::write(dir.join(file_name("26.70.0", 21)), b"other").unwrap();
        assert_eq!(owlet_for(&dir, 19, || Err("offline".into())).unwrap(), stored_path);
        if let Some(p) = platform() {
            // Online, a stored build whose checksum matches the index is used without downloading.
            let index = format!(r#"{{"JsonVersion":"1.0.0.0","Tools":[{{"Name":"owlet","Items":[{{"Version":"26.10.0","Compliancy":19,"Urls":{{"{p}":"https://example.invalid/owlet","{p}-sha1":"{}"}}}}]}}]}}"#, sha1_hex(b"abc"));
            assert_eq!(owlet_for(&dir, 19, || Ok(index)).unwrap(), stored_path);
        }
        fs::remove_dir_all(&dir).unwrap();
    }

    fn scratch() -> TempDir {
        TempDir::new(&std::env::temp_dir()).unwrap()
    }

    /// A stand-in owlet: a shell script that answers --check-pro from the log's text, and "converts"
    /// by copying the WPILOG parts the test left next to the log (<log>.part1, <log>.part2, …), named
    /// as owlet names them; it fails when the log says BAD.
    #[cfg(unix)]
    #[test]
    fn runs_owlet_and_joins_its_output() {
        use crate::log_compact::tests::Writer;
        use std::os::unix::fs::PermissionsExt;
        let temp = scratch();
        let owlet = temp.0.join("owlet-test");
        fs::write(
            &owlet,
            "#!/bin/sh\nif [ \"$2\" = --check-pro ]; then grep -q NONPRO \"$1\" && echo 'hoot file is NOT Pro-licensed' || echo 'hoot file is Pro-licensed'; exit 0; fi\n\
             grep -q BAD \"$1\" && { echo 'Progress: [ 50%]'; echo 'Could not read to end of input file'; exit 1; }\n\
             cp \"$1.part1\" \"$2\"; n=2; while [ -f \"$1.part$n\" ]; do cp \"$1.part$n\" \"${2%.wpilog}.$n.wpilog\"; n=$((n+1)); done; exit 0\n",
        )
        .unwrap();
        fs::set_permissions(&owlet, fs::Permissions::from_mode(0o755)).unwrap();
        let log = |name: &str, text: &str, parts: &[Vec<u8>]| {
            let path = temp.0.join(name);
            fs::write(&path, text).unwrap();
            for (i, part) in parts.iter().enumerate() {
                fs::write(temp.0.join(format!("{name}.part{}", i + 1)), part).unwrap();
            }
            path
        };
        assert_eq!(check_pro_with(&owlet, &log("pro.hoot", "x", &[])), Ok(true));
        assert_eq!(check_pro_with(&owlet, &log("nonpro.hoot", "NONPRO", &[])), Ok(false));

        // Two parts, as owlet writes past 1 GB: joined, the repeat in the second dropped.
        let mut first = Writer::new();
        first.start(1, "Phoenix6/TalonFX-1/Position", "double");
        first.double(1, 10, 0.5);
        let mut second = Writer::new();
        second.start(1, "Phoenix6/TalonFX-1/Position", "double");
        second.double(1, 20, 0.5);
        second.double(1, 30, 0.5);
        second.double(1, 40, 0.75);
        let out = scratch();
        let converted = convert_with(&owlet, &log("big.hoot", "x", &[first.0.clone(), second.0]), &out.0).unwrap();
        let merge = converted.merge;
        assert_eq!((merge.parts, merge.records, merge.kept, merge.restarts, merge.skipped_bytes), (2, 6, 3, 1, 0), "{merge:?}");
        assert_eq!(fs::metadata(&converted.wpilog).unwrap().len(), merge.bytes_out);
        let names: Vec<String> = fs::read_dir(&out.0).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().to_string()).collect();
        assert_eq!(names, ["converted.wpilog"], "owlet's parts are removed once joined");

        let one = scratch();
        assert_eq!(convert_with(&owlet, &log("one.hoot", "x", &[first.0]), &one.0).unwrap().merge.parts, 1);
        let bad = scratch();
        assert_eq!(convert_with(&owlet, &log("bad.hoot", "BAD", &[]), &bad.0).err().unwrap(), "CTRE's owlet converter could not convert this Hoot log: Could not read to end of input file");
        let dir = out.0.clone();
        drop(out);
        assert!(!dir.exists(), "conversion folders are removed");
    }

    /// owlet's licence check runs beside the conversion: with a stand-in that takes a second for each,
    /// both finish in well under the two seconds they'd take one after the other.
    #[cfg(unix)]
    #[test]
    fn checks_the_licence_while_converting() {
        use crate::log_compact::tests::Writer;
        use std::os::unix::fs::PermissionsExt;
        let temp = scratch();
        let owlet = temp.0.join("owlet-slow");
        fs::write(&owlet, "#!/bin/sh\nsleep 1\nif [ \"$2\" = --check-pro ]; then echo 'hoot file is NOT Pro-licensed'; exit 0; fi\ncp \"$1.part1\" \"$2\"\n").unwrap();
        fs::set_permissions(&owlet, fs::Permissions::from_mode(0o755)).unwrap();
        let hoot = temp.0.join("slow.hoot");
        fs::write(&hoot, "x").unwrap();
        let mut part = Writer::new();
        part.start(1, "Phoenix6/TalonFX-1/Position", "double");
        part.double(1, 10, 0.5);
        fs::write(temp.0.join("slow.hoot.part1"), &part.0).unwrap();
        let out = scratch();
        let started = Instant::now();
        let (all_pro, converted) = convert_and_check(&owlet, &hoot, &out.0);
        assert!(started.elapsed() < Duration::from_millis(1800), "took {:?}", started.elapsed());
        assert_eq!(all_pro, Some(false));
        assert_eq!(converted.unwrap().merge.kept, 2, "the signal's start record and its value");
    }

    #[test]
    fn records_the_ctre_license_agreement() {
        let dir = scratch();
        assert!(!license_accepted(&dir.0));
        accept_license(&dir.0.join("data")).unwrap();
        assert!(license_accepted(&dir.0.join("data")));
        assert!(fs::read_to_string(dir.0.join("data").join(LICENSE_FILE)).unwrap().contains(LICENSE_URL));
    }

    #[test]
    fn removes_conversion_folders_a_crash_left_behind() {
        let base = scratch();
        let left = TempDir::new(&base.0).unwrap();
        let kept = base.0.join("other");
        fs::create_dir_all(&kept).unwrap();
        let path = left.0.clone();
        std::mem::forget(left); // as if the app was killed mid-conversion
        remove_stale(&base.0, Duration::from_secs(3600));
        assert!(path.exists(), "a recent conversion is left alone");
        remove_stale(&base.0, Duration::ZERO);
        assert!(!path.exists() && kept.exists());
    }

    /// Converts a real Hoot log with the real owlet from CTRE (downloaded on first run):
    /// MAYHEM_HOOT=<file.hoot> cargo test -j 2 hoot::tests::converts_a_real_hoot_log -- --ignored --nocapture
    /// Works on disk next to the log (owlet's output can be gigabytes); the joined WPILOG is written
    /// there as <file>.wpilog.
    #[test]
    #[ignore]
    fn converts_a_real_hoot_log() {
        let hoot = PathBuf::from(std::env::var("MAYHEM_HOOT").expect("set MAYHEM_HOOT to a .hoot file"));
        let owlet = owlet_for(&std::env::temp_dir().join("mayhem-owlet-real"), read_compliancy(&hoot).unwrap(), fetch_index).unwrap();
        let pro = check_pro_with(&owlet, &hoot).unwrap();
        let temp = TempDir::new(hoot.parent().unwrap()).unwrap();
        let started = Instant::now();
        let converted = convert_with(&owlet, &hoot, &temp.0).unwrap();
        let took = started.elapsed();
        let wpilog = hoot.with_extension("wpilog");
        fs::rename(&converted.wpilog, &wpilog).unwrap();
        let mut head = [0u8; 6];
        use std::io::Read;
        fs::File::open(&wpilog).unwrap().read_exact(&mut head).unwrap();
        assert_eq!(&head, b"WPILOG");
        assert_eq!(converted.merge.skipped_bytes, 0);
        eprintln!("owlet {} · all devices Pro: {pro} · owlet + join {:.1} s · {:?}", owlet.display(), took.as_secs_f64(), converted.merge);
        drop(temp);
    }
}
