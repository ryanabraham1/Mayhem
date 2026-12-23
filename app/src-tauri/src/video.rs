//! Match videos for Studio's video pane: YouTube links and The Blue Alliance's match videos, downloaded
//! with yt-dlp the way AdvantageScope gets them (its src/main/electron/VideoProcessor.ts runs the yt-dlp
//! release binary that youtube-dl-exec fetches from yt-dlp's GitHub releases). Studio plays the file in a
//! <video> element, so the download is kept as a video file instead of being split into frames.
//!
//! yt-dlp is kept under the app's local data folder (yt-dlp/<release asset>), checked against the
//! release's SHA2-256SUMS, and downloaded on first use; a yt-dlp on the PATH is used when GitHub can't be
//! reached. Downloads go to the app's cache folder (videos/<job>), one folder per download.

use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};
use tauri::Manager;

const RELEASE: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/";
/// yt-dlp release binaries are 10–40 MB.
const MAX_YTDLP: u64 = 200 * 1024 * 1024;
/// Downloads older than this are removed when a new one starts (AdvantageScope clears its cache on quit).
const KEEP: Duration = Duration::from_secs(24 * 3600);
static YTDLP_LOCK: Mutex<()> = Mutex::new(());

/// yt-dlp's release asset for this computer (standalone builds: no Python needed).
pub fn asset_name() -> Option<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => Some("yt-dlp.exe"),
        ("windows", "x86") => Some("yt-dlp_x86.exe"),
        ("windows", "aarch64") => Some("yt-dlp_arm64.exe"),
        ("macos", _) => Some("yt-dlp_macos"),
        ("linux", "x86_64") => Some("yt-dlp_linux"),
        ("linux", "aarch64") => Some("yt-dlp_linux_aarch64"),
        ("linux", "arm") => Some("yt-dlp_linux_armv7l"),
        _ => None,
    }
}

/// The 11-character video id in a YouTube link (watch?v=, youtu.be/, /embed/, /shorts/, /live/), as
/// AdvantageScope's getVideoId reads it.
pub fn video_id(url: &str) -> Option<String> {
    let url = url.trim();
    let valid = |id: &str| id.len() == 11 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    let take = |rest: &str| rest.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect::<String>();
    if !(url.contains("youtube.com") || url.contains("youtu.be")) {
        return if valid(url) { Some(url.to_string()) } else { None };
    }
    for marker in ["youtu.be/", "/embed/", "/shorts/", "/live/", "/v/", "/e/"] {
        if let Some(at) = url.find(marker) {
            let id = take(&url[at + marker.len()..]);
            if valid(&id) {
                return Some(id);
            }
        }
    }
    for marker in ["?v=", "&v="] {
        if let Some(at) = url.find(marker) {
            let id = take(&url[at + marker.len()..]);
            if valid(&id) {
                return Some(id);
            }
        }
    }
    None
}

/// The percentage in a line of yt-dlp's progress output ("[download]  42.3% of …").
pub fn progress_of(line: &str) -> Option<f64> {
    let at = line.find('%')?;
    let start = line[..at].rfind(|c: char| !(c.is_ascii_digit() || c == '.')).map(|i| i + 1).unwrap_or(0);
    line[start..at].parse::<f64>().ok().filter(|p| (0.0..=100.0).contains(p)).map(|p| p / 100.0)
}

/// The SHA-256 a SHA2-256SUMS file lists for an asset.
pub fn listed_sha256(sums: &str, asset: &str) -> Option<String> {
    sums.lines().find_map(|l| {
        let mut parts = l.split_whitespace();
        let hash = parts.next()?;
        let name = parts.next()?.trim_start_matches('*');
        (name == asset && hash.len() == 64).then(|| hash.to_ascii_lowercase())
    })
}

/// A path under The Blue Alliance's API that Studio may ask for: events/<year>, event/<key>, match/<key>.
pub fn tba_path_ok(path: &str) -> bool {
    let parts: Vec<&str> = path.split('/').collect();
    let word = |s: &str| !s.is_empty() && s.len() <= 40 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    parts.len() == 2 && matches!(parts[0], "events" | "event" | "match") && word(parts[1])
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

fn client(timeout: u64) -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .user_agent("Mayhem")
        .timeout(Duration::from_secs(timeout))
        .https_only(true)
        .build()
        .map_err(|_| "Could not start an internet connection.".into())
}

fn runs(program: &Path) -> bool {
    Command::new(program).arg("--version").stdout(Stdio::null()).stderr(Stdio::null()).status().map(|s| s.success()).unwrap_or(false)
}

/// Downloads the release asset into `dir`, checked against SHA2-256SUMS, and makes it runnable.
fn install(dir: &Path, asset: &str) -> Result<PathBuf, String> {
    fs::create_dir_all(dir).map_err(|e| format!("Could not make the yt-dlp folder: {e}"))?;
    let sums = client(20)?
        .get(format!("{RELEASE}SHA2-256SUMS"))
        .send()
        .and_then(|r| r.error_for_status())
        .and_then(|r| r.text())
        .map_err(|_| "Could not reach GitHub to get yt-dlp, which downloads YouTube videos. Check the internet connection and try again.".to_string())?;
    let expected = listed_sha256(&sums, asset).ok_or("yt-dlp's release has no build for this computer.")?;
    let response = client(600)?.get(format!("{RELEASE}{asset}")).send().map_err(|_| "Could not download yt-dlp. Check the internet connection and try again.".to_string())?;
    if !response.status().is_success() {
        return Err(format!("Could not download yt-dlp ({}).", response.status().as_u16()));
    }
    if response.content_length().unwrap_or(0) > MAX_YTDLP {
        return Err("The yt-dlp download is far bigger than expected; it was not saved.".into());
    }
    let bytes = response.bytes().map_err(|_| "The yt-dlp download was interrupted. Try again.".to_string())?;
    if sha256_hex(&bytes) != expected {
        return Err("The yt-dlp download did not match its published checksum, so it was not used. Try again.".into());
    }
    let temp = dir.join(format!("{asset}-temp"));
    fs::write(&temp, &bytes).map_err(|e| format!("Could not save yt-dlp: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&temp, fs::Permissions::from_mode(0o755)).map_err(|e| format!("Could not make yt-dlp runnable: {e}"))?;
    }
    let path = dir.join(asset);
    fs::rename(&temp, &path).map_err(|e| format!("Could not save yt-dlp: {e}"))?;
    Ok(path)
}

/// yt-dlp to run: the stored release build, else a fresh download, else one on the PATH.
fn ytdlp(dir: &Path) -> Result<PathBuf, String> {
    let _lock = YTDLP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let asset = asset_name().ok_or("yt-dlp is not made for this kind of computer, so YouTube videos can't be downloaded here. Open a video file instead.")?;
    let stored = dir.join(asset);
    if stored.is_file() && runs(&stored) {
        return Ok(stored);
    }
    match install(dir, asset) {
        Ok(path) => Ok(path),
        Err(e) => {
            let system = PathBuf::from(if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" });
            if runs(&system) { Ok(system) } else { Err(e) }
        }
    }
}

#[derive(Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct VideoJob {
    /// "starting" (getting yt-dlp), "downloading", "done", "error" or "cancelled".
    state: String,
    /// 0–1 while downloading.
    progress: f64,
    detail: Option<String>,
    /// Size of the downloaded file, when done.
    bytes: Option<u64>,
    #[serde(skip)]
    path: Option<PathBuf>,
}

struct Job {
    status: Arc<Mutex<VideoJob>>,
    child: Arc<Mutex<Option<Child>>>,
}

static JOBS: Mutex<Option<HashMap<String, Job>>> = Mutex::new(None);

fn with_jobs<T>(f: impl FnOnce(&mut HashMap<String, Job>) -> T) -> T {
    let mut jobs = JOBS.lock().unwrap_or_else(|e| e.into_inner());
    f(jobs.get_or_insert_with(HashMap::new))
}

/// Removes downloads older than a day.
fn prune(cache: &Path) {
    let Ok(entries) = fs::read_dir(cache) else { return };
    for e in entries.flatten() {
        let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| SystemTime::now().duration_since(t).ok()).map(|age| age > KEEP).unwrap_or(false);
        if old {
            let _ = fs::remove_dir_all(e.path());
        }
    }
}

/// The video file yt-dlp left in a job folder.
fn downloaded(dir: &Path) -> Option<PathBuf> {
    fs::read_dir(dir)
        .ok()?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|x| x.to_str()).map(|x| ["mp4", "webm", "mkv", "mov", "m4v"].contains(&x)).unwrap_or(false))
        .max_by_key(|p| fs::metadata(p).map(|m| m.len()).unwrap_or(0))
}

/// The yt-dlp arguments for a download: the best single file up to 1080p, H.264 MP4 first (every webview
/// plays it), no audio merging (Studio plays video without sound, as AdvantageScope does).
pub fn download_args(id: &str, out: &Path) -> Vec<String> {
    vec![
        "--no-playlist".into(),
        "--no-warnings".into(),
        "--no-check-certificates".into(),
        "--force-ipv4".into(),
        "--newline".into(),
        "--no-part".into(),
        "-f".into(),
        "bv*[vcodec^=avc1][height<=1080][ext=mp4]/b[vcodec^=avc1][height<=1080]/bv*[height<=1080][ext=mp4]/b[height<=1080][ext=mp4]/b[height<=1080]/b".into(),
        "-o".into(),
        out.join("video.%(ext)s").to_string_lossy().to_string(),
        format!("https://www.youtube.com/watch?v={id}"),
    ]
}

/// Changes a job, unless it was cancelled. Returns whether it still runs.
fn advance(status: &Mutex<VideoJob>, change: impl FnOnce(&mut VideoJob)) -> bool {
    let mut job = status.lock().unwrap_or_else(|e| e.into_inner());
    if job.state == "cancelled" {
        return false;
    }
    change(&mut job);
    true
}

/// Ends yt-dlp and the programs it started: its release build unpacks itself and downloads in a
/// second process, which outlives the first one.
fn stop(child: &mut Child) {
    let id = child.id().to_string();
    #[cfg(unix)]
    let _ = Command::new("kill").args(["-KILL", "--", &format!("-{id}")]).stderr(Stdio::null()).status();
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = Command::new("taskkill").args(["/T", "/F", "/PID", &id]).creation_flags(CREATE_NO_WINDOW).stdout(Stdio::null()).stderr(Stdio::null()).status();
    }
    let _ = child.kill();
}

/// Runs yt-dlp for one job until it ends or is cancelled (which removes what it wrote).
fn download(program: Result<PathBuf, String>, id: &str, dir: &Path, status: &Mutex<VideoJob>, child: &Mutex<Option<Child>>) {
    let fail = |message: String| {
        advance(status, |j| {
            j.state = "error".into();
            j.detail = Some(message);
        });
    };
    let clean = || {
        let _ = fs::remove_dir_all(dir);
    };
    let program = match program {
        Ok(p) => p,
        Err(e) => return fail(e),
    };
    if !advance(status, |j| j.state = "downloading".into()) {
        return clean();
    }
    let mut command = Command::new(&program);
    command.args(download_args(id, dir)).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0); // for `stop`
    let mut process = match command.spawn() {
        Ok(c) => c,
        Err(e) => return fail(format!("Could not run yt-dlp: {e}")),
    };
    let stdout = process.stdout.take();
    let stderr = process.stderr.take();
    *child.lock().unwrap_or_else(|e| e.into_inner()) = Some(process);
    // Cancelled while it was starting: there was nothing to stop yet.
    if !advance(status, |_| {}) {
        if let Some(c) = child.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
            stop(c);
        }
    }
    let errors = Arc::new(Mutex::new(String::new()));
    let err_reader = stderr.map(|s| {
        let errors = errors.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(s).lines().map_while(Result::ok) {
                if line.contains("ERROR") {
                    *errors.lock().unwrap_or_else(|e| e.into_inner()) = line;
                }
            }
        })
    });
    if let Some(out) = stdout {
        for line in BufReader::new(out).lines().map_while(Result::ok) {
            if let Some(p) = progress_of(&line).filter(|_| line.contains("[download]")) {
                advance(status, |j| j.progress = j.progress.max(p.min(0.999)));
            }
        }
    }
    if let Some(r) = err_reader {
        let _ = r.join();
    }
    let exit = child.lock().unwrap_or_else(|e| e.into_inner()).take().map(|mut c| c.wait());
    match (exit, downloaded(dir)) {
        (Some(Ok(code)), Some(file)) if code.success() => {
            let bytes = fs::metadata(&file).map(|m| m.len()).ok();
            advance(status, |j| {
                j.state = "done".into();
                j.progress = 1.0;
                j.bytes = bytes;
                j.path = Some(file);
            });
        }
        _ => {
            let said = errors.lock().unwrap_or_else(|e| e.into_inner()).trim().trim_start_matches("ERROR:").trim().chars().take(300).collect::<String>();
            fail(if said.is_empty() {
                "yt-dlp could not download this video. YouTube changes often; try again later, or download the video yourself and open the file.".into()
            } else {
                format!("yt-dlp could not download this video: {said}")
            })
        }
    }
    if !advance(status, |_| {}) {
        clean();
    }
}

/// Starts downloading a YouTube video (a link or an 11-character id). Poll video_status with the job id.
#[tauri::command]
pub fn video_download(app: tauri::AppHandle, url: String) -> Result<String, String> {
    let id = video_id(&url).ok_or("That is not a YouTube link. Copy the video's address (youtube.com/watch?v=… or youtu.be/…) and try again.")?;
    let data = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("yt-dlp");
    let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("videos");
    prune(&cache);
    let mut random = [0u8; 6];
    getrandom::fill(&mut random).map_err(|e| e.to_string())?;
    let job = format!("{id}-{}", random.iter().map(|b| format!("{b:02x}")).collect::<String>());
    let dir = cache.join(&job);
    fs::create_dir_all(&dir).map_err(|e| format!("Could not make a folder for the video: {e}"))?;
    let status = Arc::new(Mutex::new(VideoJob { state: "starting".into(), ..Default::default() }));
    let child: Arc<Mutex<Option<Child>>> = Arc::new(Mutex::new(None));
    with_jobs(|jobs| jobs.insert(job.clone(), Job { status: status.clone(), child: child.clone() }));
    std::thread::spawn(move || download(ytdlp(&data), &id, &dir, &status, &child));
    Ok(job)
}

/// How a download is going.
#[tauri::command]
pub fn video_status(job: String) -> Result<VideoJob, String> {
    with_jobs(|jobs| jobs.get(&job).map(|j| j.status.lock().unwrap_or_else(|e| e.into_inner()).clone())).ok_or_else(|| "That video download is gone; start it again.".into())
}

/// Stops a download and removes what it wrote.
#[tauri::command]
pub fn video_cancel(job: String) -> Result<(), String> {
    with_jobs(|jobs| {
        if let Some(j) = jobs.get(&job) {
            j.status.lock().unwrap_or_else(|e| e.into_inner()).state = "cancelled".into();
            if let Some(c) = j.child.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
                stop(c);
            }
        }
    });
    Ok(())
}

/// The downloaded video's bytes.
#[tauri::command]
pub async fn video_read(job: String) -> Result<tauri::ipc::Response, String> {
    let path = with_jobs(|jobs| jobs.get(&job).and_then(|j| j.status.lock().unwrap_or_else(|e| e.into_inner()).path.clone())).ok_or("That video isn't downloaded (yet).")?;
    tauri::async_runtime::spawn_blocking(move || fs::read(&path).map(tauri::ipc::Response::new).map_err(|e| format!("Could not read the downloaded video: {e}")))
        .await
        .map_err(|e| e.to_string())?
}

/// A GET on The Blue Alliance's API (events/<year>, event/<key> or match/<key>) with the person's API key.
#[tauri::command]
pub async fn tba_get(path: String, key: String) -> Result<String, String> {
    if !tba_path_ok(&path) {
        return Err("Studio only asks The Blue Alliance for events and matches.".into());
    }
    if key.trim().is_empty() {
        return Err("Add a TBA API key first (thebluealliance.com/account).".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let response = client(10)?
            .get(format!("https://www.thebluealliance.com/api/v3/{path}"))
            .header("X-TBA-Auth-Key", key.trim())
            .send()
            .map_err(|_| "Could not reach The Blue Alliance. Check the internet connection.".to_string())?;
        match response.status().as_u16() {
            200 => response.text().map_err(|_| "The Blue Alliance's answer could not be read.".into()),
            401 => Err("The Blue Alliance did not accept the TBA API key. Copy it again from thebluealliance.com/account.".into()),
            404 => Err("The Blue Alliance has no record of this match.".into()),
            code => Err(format!("The Blue Alliance did not answer ({code}). Try again later.")),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// YouTube videos' titles (from YouTube's oEmbed), to choose between a match's videos.
#[tauri::command]
pub async fn video_titles(ids: Vec<String>) -> Result<Vec<Option<String>>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let http = client(8)?;
        Ok(ids
            .iter()
            .map(|id| {
                let id = video_id(id)?;
                let text = http.get(format!("https://www.youtube.com/oembed?format=json&url=https://www.youtube.com/watch?v={id}")).send().ok()?.error_for_status().ok()?.text().ok()?;
                serde_json::from_str::<serde_json::Value>(&text).ok()?.get("title")?.as_str().map(String::from)
            })
            .collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_video_ids_from_youtube_links() {
        assert_eq!(video_id("https://www.youtube.com/watch?v=dQw4w9WgXcQ").as_deref(), Some("dQw4w9WgXcQ"));
        assert_eq!(video_id("https://youtube.com/watch?feature=share&v=dQw4w9WgXcQ&t=30").as_deref(), Some("dQw4w9WgXcQ"));
        assert_eq!(video_id("https://youtu.be/dQw4w9WgXcQ?t=12").as_deref(), Some("dQw4w9WgXcQ"));
        assert_eq!(video_id("https://www.youtube.com/embed/dQw4w9WgXcQ").as_deref(), Some("dQw4w9WgXcQ"));
        assert_eq!(video_id("https://www.youtube.com/live/dQw4w9WgXcQ?si=x").as_deref(), Some("dQw4w9WgXcQ"));
        assert_eq!(video_id("dQw4w9WgXcQ").as_deref(), Some("dQw4w9WgXcQ"));
        assert_eq!(video_id("https://vimeo.com/123"), None);
        assert_eq!(video_id("https://www.youtube.com/watch?v=short"), None);
        assert_eq!(video_id("rm -rf /"), None);
    }

    #[test]
    fn reads_download_progress() {
        assert_eq!(progress_of("[download]  42.5% of   81.94MiB at    5.20MiB/s ETA 00:09"), Some(0.425));
        assert_eq!(progress_of("[download] 100% of   81.94MiB in 00:00:15"), Some(1.0));
        assert_eq!(progress_of("[youtube] dQw4w9WgXcQ: Downloading webpage"), None);
    }

    #[test]
    fn finds_the_listed_checksum() {
        let sums = "aaaa  yt-dlp\nbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb  yt-dlp_linux\nCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC *yt-dlp.exe\n";
        assert_eq!(listed_sha256(sums, "yt-dlp_linux").unwrap(), "b".repeat(64));
        assert_eq!(listed_sha256(sums, "yt-dlp.exe").unwrap(), "c".repeat(64));
        assert_eq!(listed_sha256(sums, "yt-dlp"), None);
        assert_eq!(listed_sha256(sums, "yt-dlp_macos"), None);
    }

    #[test]
    fn only_asks_tba_for_events_and_matches() {
        assert!(tba_path_ok("events/2024"));
        assert!(tba_path_ok("event/2024mndu"));
        assert!(tba_path_ok("match/2024mndu_qm12"));
        assert!(!tba_path_ok("team/frc3256"));
        assert!(!tba_path_ok("match/../../x"));
        assert!(!tba_path_ok("match/2024?x=1"));
        assert!(!tba_path_ok("events"));
    }

    #[test]
    fn downloads_one_file_with_h264_first() {
        let args = download_args("dQw4w9WgXcQ", Path::new("/tmp/v"));
        assert!(args.iter().any(|a| a.starts_with("bv*[vcodec^=avc1][height<=1080]")));
        assert_eq!(args.last().unwrap(), "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
        assert!(args.contains(&"--no-playlist".to_string()));
    }

    #[test]
    fn has_a_build_for_this_computer() {
        assert!(asset_name().is_some());
    }

    #[test]
    fn finds_the_downloaded_file() {
        let dir = std::env::temp_dir().join(format!("mayhem-video-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("video.mp4"), b"1234").unwrap();
        fs::write(dir.join("video.info.json"), b"{}").unwrap();
        assert_eq!(downloaded(&dir).unwrap(), dir.join("video.mp4"));
        fs::remove_dir_all(&dir).unwrap();
    }

    /// A yt-dlp stand-in (`script`) in its own job folder.
    #[cfg(unix)]
    fn fake(name: &str, script: &str) -> (PathBuf, PathBuf) {
        use std::os::unix::fs::PermissionsExt;
        let base = std::env::temp_dir().join(format!("mayhem-video-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let job = base.join("job");
        fs::create_dir_all(&job).unwrap();
        let program = base.join("yt-dlp");
        fs::write(&program, format!("#!/bin/sh\n{script}\n")).unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
        (program, job)
    }

    #[cfg(unix)]
    #[test]
    fn a_download_cancelled_before_it_starts_stays_cancelled() {
        let (program, job) = fake("early", "for out; do case \"$out\" in *video.*) echo v > \"${out%.*}.mp4\";; esac; done");
        // It works when nobody cancels.
        let status = Mutex::new(VideoJob { state: "starting".into(), ..Default::default() });
        download(Ok(program.clone()), "dQw4w9WgXcQ", &job, &status, &Mutex::new(None));
        assert_eq!(status.lock().unwrap().state, "done", "{:?}", status.lock().unwrap().detail);
        for got in [Ok(program), Err("Could not reach GitHub".to_string())] {
            let status = Mutex::new(VideoJob { state: "cancelled".into(), ..Default::default() });
            download(got, "dQw4w9WgXcQ", &job, &status, &Mutex::new(None));
            assert_eq!(status.lock().unwrap().state, "cancelled");
            assert!(!job.join("video.mp4").exists());
        }
        fs::remove_dir_all(job.parent().unwrap()).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn cancelling_stops_the_process_that_downloads() {
        // Like yt-dlp's release build: the program run is a parent, the work happens in its child.
        let (program, job) = fake("tree", "sleep 20 &\nwait");
        let status = Arc::new(Mutex::new(VideoJob { state: "starting".into(), ..Default::default() }));
        let child = Arc::new(Mutex::new(None));
        let started = std::time::Instant::now();
        let running = {
            let (status, child, job) = (status.clone(), child.clone(), job.clone());
            std::thread::spawn(move || download(Ok(program), "dQw4w9WgXcQ", &job, &status, &child))
        };
        with_jobs(|jobs| jobs.insert("tree".into(), Job { status: status.clone(), child: child.clone() }));
        while child.lock().unwrap().is_none() {
            std::thread::sleep(Duration::from_millis(5));
        }
        std::thread::sleep(Duration::from_millis(200));
        video_cancel("tree".into()).unwrap();
        running.join().unwrap();
        assert!(started.elapsed() < Duration::from_secs(10), "the child kept running for {:?}", started.elapsed());
        assert!(!job.exists());
        fs::remove_dir_all(job.parent().unwrap()).unwrap();
    }
}
