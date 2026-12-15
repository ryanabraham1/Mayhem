//! Camera recordings from Orion vision coprocessors (github.com/ryanabraham1/orion-vision): list what an
//! Orion recorded over its HTTP API (port 5800), have it convert a recording to H.264 MP4 (the webview can't
//! play its Motion JPEG MKV), and copy the MP4s with their frame-time sidecars into
//! `<app local data>/cameras/<device>__<recording id>/` (two Orions recording the same match name their
//! recordings alike, so the folder carries which Orion it came from). Studio plays them from there through the asset protocol
//! (tauri.conf.json allows only that folder), lined up with robot logs by the robot time Orion stamps on
//! every frame (app/src/suite/cameras.ts).

use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::Manager;

const ORION_PORT: u16 = 5800;
/// What `recording.json` in a downloaded recording's folder is called; it is written last, so a folder
/// without it is an unfinished download.
const RECORD: &str = "recording.json";

/// `http://<host>:<port>/api/v1` for what the person typed: `orion.local`, `10.32.56.11`, `orion.local:5801`,
/// or the dashboard's own address (`http://orion.local:5800/…`).
pub fn api_base(host: &str) -> Result<String, String> {
    let mut h = host.trim();
    for scheme in ["http://", "https://"] {
        if h.get(..scheme.len()).is_some_and(|start| start.eq_ignore_ascii_case(scheme)) {
            h = &h[scheme.len()..];
        }
    }
    let h = h.split('/').next().unwrap_or("");
    let ok = !h.is_empty() && h.len() <= 253 && h.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '_'));
    if !ok {
        return Err(format!("\"{}\" is not an Orion address. Use its name or IP address, e.g. orion.local or 10.32.56.11.", host.trim()));
    }
    let with_port = match h.rsplit_once(':') {
        Some((name, port)) if !name.is_empty() && port.parse::<u16>().is_ok() => h.to_string(),
        Some(_) => return Err(format!("\"{h}\" has a bad port number.")),
        None => format!("{h}:{ORION_PORT}"),
    };
    Ok(format!("http://{with_port}/api/v1"))
}

/// A device name as a folder name: what can't be in one becomes `-`.
pub fn device_key(device: &str) -> String {
    let key: String = device.trim().chars().take(64).map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') { c } else { '-' }).collect();
    let key = key.trim_start_matches('.');
    if key.is_empty() { "orion".into() } else { key.into() }
}

/// The folder a downloaded recording lives in: `<device>__<recording id>`.
pub fn local_key(device: &str, id: &str) -> String {
    format!("{}__{id}", device_key(device))
}

/// A recording id or file name Orion gave: one plain path component, so it can't reach outside its folder.
pub fn safe_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 200 && !name.starts_with('.') && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

fn client(timeout: Option<u64>) -> Result<reqwest::blocking::Client, String> {
    // Orion serves plain HTTP on the robot network; it has no certificate to check.
    reqwest::blocking::Client::builder()
        .user_agent("Mayhem")
        .connect_timeout(Duration::from_secs(5))
        .timeout(timeout.map(Duration::from_secs))
        .build()
        .map_err(|_| "Could not start a network connection.".into())
}

fn unreachable(base: &str, e: reqwest::Error) -> String {
    let host = base.trim_start_matches("http://").trim_end_matches("/api/v1");
    if e.is_timeout() || e.is_connect() {
        format!("Can't reach Orion at {host}. Is it on, and is this computer on the robot's network?")
    } else {
        format!("Orion at {host} didn't answer properly: {e}")
    }
}

/// Orion's error body is `{ "error": code, "message": text }`.
fn orion_error(status: reqwest::StatusCode, body: &str) -> String {
    let message = serde_json::from_str::<Value>(body).ok().and_then(|v| v.get("message").and_then(Value::as_str).map(str::to_string));
    message.unwrap_or_else(|| format!("Orion answered {status}."))
}

fn get_text(base: &str, path: &str) -> Result<String, String> {
    let res = client(Some(15))?.get(format!("{base}/{path}")).send().map_err(|e| unreachable(base, e))?;
    let status = res.status();
    let body = res.text().map_err(|e| unreachable(base, e))?;
    if status.is_success() { Ok(body) } else { Err(orion_error(status, &body)) }
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

/// The recordings on an Orion (`GET /recordings`), as Orion's JSON (`Recording[]`, docs/API.md there).
#[tauri::command]
pub async fn orion_recordings(host: String) -> Result<String, String> {
    let base = api_base(&host)?;
    blocking(move || get_text(&base, "recordings")).await
}

/// An Orion's cameras (`GET /cameras`), as Orion's JSON (`Camera[]`, each with its `id` and `config.nickname`):
/// the live Cameras view plays each one's `stream.mjpg`.
#[tauri::command]
pub async fn orion_cameras(host: String) -> Result<String, String> {
    let base = api_base(&host)?;
    blocking(move || get_text(&base, "cameras")).await
}

/// Asks an Orion to convert a recording's videos to MP4 (`POST /recordings/{id}/export`); returns its
/// `ExportState` JSON. Orion converts one recording at a time, and not while it is recording.
#[tauri::command]
pub async fn orion_export(host: String, id: String) -> Result<String, String> {
    let base = api_base(&host)?;
    if !safe_name(&id) {
        return Err("That is not an Orion recording id.".into());
    }
    blocking(move || {
        let res = client(Some(15))?
            .post(format!("{base}/recordings/{id}/export"))
            .header("content-type", "application/json")
            .body("{}")
            .send()
            .map_err(|e| unreachable(&base, e))?;
        let status = res.status();
        let body = res.text().map_err(|e| unreachable(&base, e))?;
        if status.is_success() { Ok(body) } else { Err(orion_error(status, &body)) }
    })
    .await
}

/// An Orion's MP4 conversion job (`GET /export`), as its `ExportState` JSON.
#[tauri::command]
pub async fn orion_export_state(host: String) -> Result<String, String> {
    let base = api_base(&host)?;
    blocking(move || get_text(&base, "export")).await
}

#[derive(Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CameraJob {
    /// "downloading", "done", "error" or "cancelled".
    state: String,
    /// Bytes copied so far (Orion doesn't say how big its MP4s are before sending them).
    done_bytes: u64,
    detail: Option<String>,
}

struct Job {
    status: Arc<Mutex<CameraJob>>,
    cancel: Arc<AtomicBool>,
}

static JOBS: Mutex<Option<HashMap<String, Job>>> = Mutex::new(None);
static NEXT_JOB: AtomicU64 = AtomicU64::new(1);

fn with_jobs<T>(f: impl FnOnce(&mut HashMap<String, Job>) -> T) -> T {
    let mut jobs = JOBS.lock().unwrap_or_else(|e| e.into_inner());
    f(jobs.get_or_insert_with(HashMap::new))
}

fn cameras_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("cameras"))
}

/// The files to copy for one recording: each camera's MP4, its frame-time CSV and its sidecar JSON.
/// Fails when a camera has no MP4 yet (convert it on the Orion first) or a name isn't a plain file name.
pub fn files_to_copy(recording: &Value) -> Result<(String, Vec<String>), String> {
    let id = recording.get("id").and_then(Value::as_str).ok_or("The recording has no id.")?.to_string();
    if !safe_name(&id) {
        return Err("That is not an Orion recording id.".into());
    }
    let files = recording.get("files").and_then(Value::as_array).ok_or("The recording lists no videos.")?;
    let mut out = Vec::new();
    for f in files {
        let camera = f.get("camera").and_then(Value::as_str).unwrap_or("camera");
        let mp4 = f.get("mp4").and_then(Value::as_str).ok_or_else(|| format!("Camera {camera} has no MP4 yet; Orion has to convert it first."))?;
        out.push(mp4.to_string());
        for key in ["index", "meta"] {
            if let Some(name) = f.get(key).and_then(Value::as_str).filter(|n| !n.is_empty()) {
                out.push(name.to_string());
            }
        }
    }
    if out.is_empty() {
        return Err("The recording lists no videos.".into());
    }
    if let Some(bad) = out.iter().find(|n| !safe_name(n)) {
        return Err(format!("Orion named a file \"{bad}\", which Mayhem won't write."));
    }
    Ok((id, out))
}

fn copy_file(client: &reqwest::blocking::Client, base: &str, id: &str, name: &str, dest: &Path, status: &Mutex<CameraJob>, cancel: &AtomicBool) -> Result<(), String> {
    let mut res = client.get(format!("{base}/recordings/{id}/files/{name}")).send().map_err(|e| unreachable(base, e))?;
    if !res.status().is_success() {
        let s = res.status();
        return Err(format!("Orion wouldn't send {name}: {}", orion_error(s, &res.text().unwrap_or_default())));
    }
    let mut out = fs::File::create(dest).map_err(|e| format!("Could not write {name}: {e}"))?;
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err("cancelled".into());
        }
        let n = res.read(&mut buf).map_err(|e| format!("The download of {name} broke off: {e}"))?;
        if n == 0 {
            break;
        }
        out.write_all(&buf[..n]).map_err(|e| format!("Could not write {name}: {e}"))?;
        status.lock().unwrap_or_else(|e| e.into_inner()).done_bytes += n as u64;
    }
    out.sync_all().map_err(|e| format!("Could not write {name}: {e}"))
}

/// Starts copying a recording (Orion's `Recording` JSON, every camera already converted to MP4) from the
/// Orion at `host` (named `device`: its NetworkTables name, or the address typed) into the cameras folder;
/// returns a job id for `camera_job`.
#[tauri::command]
pub fn camera_download(app: tauri::AppHandle, host: String, device: String, recording: String) -> Result<String, String> {
    let base = api_base(&host)?;
    let mut rec: Value = serde_json::from_str(&recording).map_err(|_| "That is not an Orion recording.")?;
    let (id, names) = files_to_copy(&rec)?;
    let root = cameras_dir(&app)?;
    let key = local_key(&device, &id);
    let job = format!("cam{}", NEXT_JOB.fetch_add(1, Ordering::Relaxed));
    let status = Arc::new(Mutex::new(CameraJob { state: "downloading".into(), ..Default::default() }));
    let cancel = Arc::new(AtomicBool::new(false));
    with_jobs(|jobs| jobs.insert(job.clone(), Job { status: status.clone(), cancel: cancel.clone() }));
    std::thread::spawn(move || {
        let part = root.join(format!("{key}.part"));
        let result = (|| -> Result<(), String> {
            let _ = fs::remove_dir_all(&part);
            fs::create_dir_all(&part).map_err(|e| format!("Could not make the cameras folder: {e}"))?;
            let client = client(None)?;
            for name in &names {
                copy_file(&client, &base, &id, name, &part.join(name), &status, &cancel)?;
            }
            // Where it came from and when, beside Orion's own description of it.
            if let Some(obj) = rec.as_object_mut() {
                obj.insert("host".into(), Value::String(host.trim().to_string()));
                obj.insert("device".into(), Value::String(device.trim().to_string()));
                let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
                obj.insert("downloadedAt".into(), Value::from(now));
            }
            fs::write(part.join(RECORD), serde_json::to_vec_pretty(&rec).unwrap_or_default()).map_err(|e| format!("Could not write {RECORD}: {e}"))?;
            let done = root.join(&key);
            let _ = fs::remove_dir_all(&done);
            fs::rename(&part, &done).map_err(|e| format!("Could not finish the download: {e}"))
        })();
        let mut s = status.lock().unwrap_or_else(|e| e.into_inner());
        match result {
            Ok(()) => s.state = "done".into(),
            Err(e) => {
                let _ = fs::remove_dir_all(&part);
                if cancel.load(Ordering::Relaxed) {
                    s.state = "cancelled".into();
                } else {
                    s.state = "error".into();
                    s.detail = Some(e);
                }
            }
        }
    });
    Ok(job)
}

#[tauri::command]
pub fn camera_job(job: String) -> Result<CameraJob, String> {
    with_jobs(|jobs| jobs.get(&job).map(|j| j.status.lock().unwrap_or_else(|e| e.into_inner()).clone())).ok_or_else(|| "No such download.".to_string())
}

#[tauri::command]
pub fn camera_cancel(job: String) -> Result<(), String> {
    with_jobs(|jobs| {
        if let Some(j) = jobs.get(&job) {
            j.cancel.store(true, Ordering::Relaxed);
        }
    });
    Ok(())
}

/// The recordings in a cameras folder: each folder's `recording.json` with `dir`, the folder's full path.
pub fn list_in(root: &Path) -> Vec<Value> {
    let Ok(entries) = fs::read_dir(root) else { return Vec::new() };
    let mut out = Vec::new();
    for e in entries.flatten() {
        let dir = e.path();
        if dir.extension().is_some_and(|x| x == "part") {
            continue;
        }
        let Ok(text) = fs::read_to_string(dir.join(RECORD)) else { continue };
        let Ok(mut rec) = serde_json::from_str::<Value>(&text) else { continue };
        if let Some(obj) = rec.as_object_mut() {
            obj.insert("dir".into(), Value::String(dir.to_string_lossy().into_owned()));
            obj.insert("key".into(), Value::String(e.file_name().to_string_lossy().into_owned()));
            out.push(rec);
        }
    }
    out
}

/// The camera recordings downloaded to this computer.
#[tauri::command]
pub async fn camera_list(app: tauri::AppHandle) -> Result<Vec<Value>, String> {
    let root = cameras_dir(&app)?;
    blocking(move || Ok(list_in(&root))).await
}

/// Each frame's video time in microseconds (its capture time minus the first frame's), by frame index,
/// from a `<camera>.frames.csv` Orion wrote (`frame_index, capture_mono_us, …`).
pub fn frame_times(csv: &str) -> Vec<i64> {
    let mut lines = csv.lines();
    let header: Vec<&str> = lines.next().unwrap_or("").split(',').map(str::trim).collect();
    let (Some(fi), Some(mi)) = (header.iter().position(|h| *h == "frame_index"), header.iter().position(|h| *h == "capture_mono_us")) else { return Vec::new() };
    let mut out: Vec<i64> = Vec::new();
    let mut first: Option<i64> = None;
    for line in lines {
        let cols: Vec<&str> = line.split(',').map(str::trim).collect();
        let (Some(Ok(index)), Some(Ok(mono))) = (cols.get(fi).map(|c| c.parse::<usize>()), cols.get(mi).map(|c| c.parse::<i64>())) else { continue };
        let t0 = *first.get_or_insert(mono);
        if index >= out.len() {
            out.resize(index + 1, -1);
        }
        out[index] = mono - t0;
    }
    out
}

/// The video time of each frame of one downloaded camera (folder `key`, see `frame_times`), for lining a recording up
/// from the `frame_index` values a robot log captured when Orion wasn't time-synced.
#[tauri::command]
pub async fn camera_frame_times(app: tauri::AppHandle, key: String, index: String) -> Result<Vec<i64>, String> {
    if !safe_name(&key) || !safe_name(&index) {
        return Err("That is not a downloaded camera recording.".into());
    }
    let path = cameras_dir(&app)?.join(&key).join(&index);
    blocking(move || fs::read_to_string(&path).map(|t| frame_times(&t)).map_err(|e| format!("Could not read {index}: {e}"))).await
}

/// Deletes a downloaded camera recording (its folder, `key`) from this computer; the Orion keeps its copy.
#[tauri::command]
pub async fn camera_delete(app: tauri::AppHandle, key: String) -> Result<(), String> {
    if !safe_name(&key) {
        return Err("That is not a downloaded camera recording.".into());
    }
    let dir = cameras_dir(&app)?.join(&key);
    blocking(move || match fs::remove_dir_all(&dir) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("Could not delete it: {e}")),
        _ => Ok(()),
    })
    .await
}

/// The URL scheme Studio plays downloaded camera videos through: `mayhem-camera://localhost/<id>%2F<file>`
/// (`http://mayhem-camera.localhost/…` on Windows), what `convertFileSrc("<id>/<file>", "mayhem-camera")`
/// gives. It serves only files inside the cameras folder, with byte ranges so the player can seek.
pub const SCHEME: &str = "mayhem-camera";
/// The most one ranged answer carries; the player asks again for the rest.
const MAX_CHUNK: u64 = 4 * 1024 * 1024;

/// `%xx` escapes decoded (convertFileSrc encodes the whole path as one URI component).
pub fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = |c: u8| (c as char).to_digit(16);
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The bytes a `Range` header asks for in a file of `len` bytes, as `(first, last)` inclusive and capped at
/// `MAX_CHUNK`: `None` for no header (the whole file), `Err` when it can't be satisfied. One range only.
pub fn byte_range(header: Option<&str>, len: u64) -> Result<Option<(u64, u64)>, ()> {
    let Some(h) = header else { return Ok(None) };
    let spec = h.trim().strip_prefix("bytes=").ok_or(())?;
    let (a, b) = spec.split(',').next().unwrap_or("").trim().split_once('-').ok_or(())?;
    let (first, last) = match (a.trim(), b.trim()) {
        ("", suffix) => {
            let n: u64 = suffix.parse().map_err(|_| ())?;
            if n == 0 || len == 0 {
                return Err(());
            }
            (len.saturating_sub(n), len - 1)
        }
        (from, "") => (from.parse().map_err(|_| ())?, len.saturating_sub(1)),
        (from, to) => (from.parse().map_err(|_| ())?, to.parse::<u64>().map_err(|_| ())?.min(len.saturating_sub(1))),
    };
    if len == 0 || first >= len || last < first {
        return Err(());
    }
    Ok(Some((first, last.min(first + MAX_CHUNK - 1))))
}

fn content_type(name: &str) -> &'static str {
    match name.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
        "mp4" | "m4v" => "video/mp4",
        "csv" => "text/csv",
        "json" => "application/json",
        _ => "application/octet-stream",
    }
}

type HttpResponse = tauri::http::Response<Vec<u8>>;

fn answer(status: u16, headers: &[(&str, String)], body: Vec<u8>) -> HttpResponse {
    let mut b = tauri::http::Response::builder().status(status).header("Access-Control-Allow-Origin", "*");
    for (k, v) in headers {
        b = b.header(*k, v.as_str());
    }
    b.body(body).unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
}

/// One request on the camera scheme, answered from `root` (the cameras folder).
pub fn serve(root: &Path, path: &str, range: Option<&str>) -> HttpResponse {
    let decoded = percent_decode(path.trim_start_matches('/'));
    let Some((id, name)) = decoded.split_once('/') else { return answer(404, &[], Vec::new()) };
    if !safe_name(id) || !safe_name(name) || name == RECORD {
        return answer(404, &[], Vec::new());
    }
    let file_path = root.join(id).join(name);
    let Ok(mut file) = fs::File::open(&file_path) else { return answer(404, &[], Vec::new()) };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let kind = ("Content-Type", content_type(name).to_string());
    match byte_range(range, len) {
        Err(()) => answer(416, &[("Content-Range", format!("bytes */{len}"))], Vec::new()),
        Ok(None) => {
            let mut body = Vec::new();
            match file.read_to_end(&mut body) {
                Ok(_) => answer(200, &[kind, ("Accept-Ranges", "bytes".into()), ("Content-Length", len.to_string())], body),
                Err(_) => answer(500, &[], Vec::new()),
            }
        }
        Ok(Some((first, last))) => {
            use std::io::{Seek, SeekFrom};
            let count = last + 1 - first;
            let mut body = Vec::with_capacity(count as usize);
            let read = file.seek(SeekFrom::Start(first)).and_then(|_| (&mut file).take(count).read_to_end(&mut body));
            match read {
                Ok(_) => answer(206, &[kind, ("Accept-Ranges", "bytes".into()), ("Content-Range", format!("bytes {first}-{last}/{len}")), ("Content-Length", count.to_string())], body),
                Err(_) => answer(500, &[], Vec::new()),
            }
        }
    }
}

/// The scheme handler `lib.rs` registers: reads off the webview's thread.
pub fn protocol(app: &tauri::AppHandle, request: tauri::http::Request<Vec<u8>>, responder: tauri::UriSchemeResponder) {
    let root = cameras_dir(app);
    let path = request.uri().path().to_string();
    let range = request.headers().get("range").and_then(|v| v.to_str().ok()).map(str::to_string);
    std::thread::spawn(move || {
        let response = match root {
            Ok(root) => serve(&root, &path, range.as_deref()),
            Err(_) => answer(500, &[], Vec::new()),
        };
        responder.respond(response);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_orion_addresses() {
        assert_eq!(api_base("orion.local").unwrap(), "http://orion.local:5800/api/v1");
        assert_eq!(api_base(" 10.32.56.11 ").unwrap(), "http://10.32.56.11:5800/api/v1");
        assert_eq!(api_base("orion.local:5801").unwrap(), "http://orion.local:5801/api/v1");
        assert_eq!(api_base("http://orion-front.local:5800/cameras").unwrap(), "http://orion-front.local:5800/api/v1");
        assert!(api_base("").is_err());
        assert!(api_base("orion.local:99999").is_err());
        assert!(api_base("evil host/../x").is_err());
        assert!(api_base("a@b").is_err());
    }

    #[test]
    fn only_plain_file_names() {
        assert!(safe_name("20261203-141502_2027casj_qm42"));
        assert!(safe_name("front.frames.csv"));
        for bad in ["", "..", ".hidden", "a/b", "a\\b", "c:x", "x y"] {
            assert!(!safe_name(bad), "{bad}");
        }
    }

    #[test]
    fn copies_each_cameras_mp4_and_sidecars() {
        let rec = json!({ "id": "r1", "files": [
            { "camera": "front", "video": "front.mkv", "mp4": "front.mp4", "index": "front.frames.csv", "meta": "front.json" },
            { "camera": "back", "video": "back.mkv", "mp4": "back.mp4", "index": "back.frames.csv", "meta": "" },
        ]});
        let (id, files) = files_to_copy(&rec).unwrap();
        assert_eq!(id, "r1");
        assert_eq!(files, ["front.mp4", "front.frames.csv", "front.json", "back.mp4", "back.frames.csv"]);
        let unconverted = json!({ "id": "r1", "files": [{ "camera": "front", "mp4": null }] });
        assert!(files_to_copy(&unconverted).unwrap_err().contains("front"));
        let escaping = json!({ "id": "r1", "files": [{ "camera": "front", "mp4": "../../x.mp4" }] });
        assert!(files_to_copy(&escaping).is_err());
        assert!(files_to_copy(&json!({ "id": "../r", "files": [] })).is_err());
    }

    #[test]
    fn reads_frame_times_by_index() {
        let csv = "frame_index,capture_mono_us,capture_server_us,synced,exposure_us,num_tags,file_offset\n0,1000000,5,1,100,0,0\n1,1020000,5,1,100,0,10\n3,1060000,5,1,100,0,20\n";
        assert_eq!(frame_times(csv), vec![0, 20000, -1, 60000]);
        assert!(frame_times("nothing,here\n1,2\n").is_empty());
    }

    #[test]
    fn keeps_each_orions_recordings_apart() {
        assert_eq!(local_key("front", "20261203-140130_2026casj_qm42"), "front__20261203-140130_2026casj_qm42");
        assert_eq!(local_key("10.32.56.11:5800", "r1"), "10.32.56.11-5800__r1");
        assert_eq!(local_key("../x y", "r1"), "-x-y__r1");
        assert_eq!(local_key("", "r1"), "orion__r1");
        assert!(safe_name(&local_key("orion.local", "20261203-140130")));
    }

    #[test]
    fn decodes_the_camera_url_path() {
        assert_eq!(percent_decode("r1%2Ffront.mp4"), "r1/front.mp4");
        assert_eq!(percent_decode("a%2"), "a%2");
        assert_eq!(percent_decode("%zz"), "%zz");
    }

    #[test]
    fn answers_byte_ranges() {
        assert_eq!(byte_range(None, 100), Ok(None));
        assert_eq!(byte_range(Some("bytes=0-"), 100), Ok(Some((0, 99))));
        assert_eq!(byte_range(Some("bytes=10-19"), 100), Ok(Some((10, 19))));
        assert_eq!(byte_range(Some("bytes=90-500"), 100), Ok(Some((90, 99))));
        assert_eq!(byte_range(Some("bytes=-10"), 100), Ok(Some((90, 99))));
        assert_eq!(byte_range(Some("bytes=0-"), 3 * MAX_CHUNK), Ok(Some((0, MAX_CHUNK - 1))));
        assert_eq!(byte_range(Some("bytes=100-"), 100), Err(()));
        assert_eq!(byte_range(Some("bytes=5-2"), 100), Err(()));
        assert_eq!(byte_range(Some("items=0-1"), 100), Err(()));
        assert_eq!(byte_range(Some("bytes=0-"), 0), Err(()));
    }

    #[test]
    fn serves_only_files_inside_the_cameras_folder() {
        let root = std::env::temp_dir().join(format!("mayhem-camera-serve-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("r1")).unwrap();
        fs::write(root.join("r1").join("front.mp4"), b"0123456789").unwrap();
        fs::write(root.join("secret.txt"), b"no").unwrap();
        let whole = serve(&root, "/r1%2Ffront.mp4", None);
        assert_eq!(whole.status(), 200);
        assert_eq!(whole.body(), b"0123456789");
        assert_eq!(whole.headers()["content-type"], "video/mp4");
        let part = serve(&root, "/r1%2Ffront.mp4", Some("bytes=2-4"));
        assert_eq!(part.status(), 206);
        assert_eq!(part.body(), b"234");
        assert_eq!(part.headers()["content-range"], "bytes 2-4/10");
        assert_eq!(serve(&root, "/r1%2Ffront.mp4", Some("bytes=50-")).status(), 416);
        for bad in ["/r1%2F..%2F..%2Fsecret.txt", "/..%2Fsecret.txt", "/secret.txt", "/r1%2Fmissing.mp4", "/r1%2Frecording.json"] {
            assert_eq!(serve(&root, bad, None).status(), 404, "{bad}");
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn lists_only_finished_downloads() {
        let root = std::env::temp_dir().join(format!("mayhem-cameras-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("done")).unwrap();
        fs::write(root.join("done").join(RECORD), r#"{"id":"done","files":[]}"#).unwrap();
        fs::create_dir_all(root.join("half.part")).unwrap();
        fs::write(root.join("half.part").join(RECORD), r#"{"id":"half"}"#).unwrap();
        fs::create_dir_all(root.join("empty")).unwrap();
        let listed = list_in(&root);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0]["id"], "done");
        assert_eq!(listed[0]["key"], "done");
        assert!(listed[0]["dir"].as_str().unwrap().ends_with("done"));
        let _ = fs::remove_dir_all(&root);
    }
}
