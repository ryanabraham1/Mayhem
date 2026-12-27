//! Robot log IO stays off the UI and control threads. No shell command interpolation.
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

/// Largest log read from disk or downloaded from the robot.
const MAX_LOG: u64 = 512 * 1024 * 1024;
/// Largest file the team website stores (its bucket limit, `MAX_LOG_BYTES` in 3256-Tools). Uploads are
/// compacted and gzipped (log_compact.rs), so logs up to `MAX_LOG` fit once packed.
const MAX_CLOUD_LOG: u64 = 250 * 1024 * 1024;
/// Upload limit when the UI doesn't give one (Robot › Team upload › Largest upload).
const DEFAULT_UPLOAD_LIMIT: u64 = 50 * 1024 * 1024;
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RemoteLog {
    name: String,
    path: String,
    size: u64,
}
pub(crate) fn valid_host(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 253
        && !host.starts_with('-')
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
}
fn valid_remote(path: &str) -> bool {
    path.starts_with('/')
        && !path.contains("..")
        && path
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/._-".contains(&b))
}
/// How long one SFTP session may take: 45 s, plus a second for each MB it moves, so a log up to
/// `MAX_LOG` arrives over any link of 1 MB/s or more.
fn transfer_limit(bytes: u64) -> Duration {
    Duration::from_secs(45 + bytes / 1_000_000)
}
/// The account robot code runs as: `lvuser`, without a password, on a roboRIO; `systemcore`, whose
/// password is the same on every robot, on SystemCore (WPILib 2027).
#[derive(Clone, Copy, PartialEq, Debug)]
enum Account {
    RoboRio,
    SystemCore,
}
/// The password every SystemCore ships with (WPILib's own deploys use it too).
const SYSTEMCORE_PASSWORD: &str = "systemcore";
/// Set when ssh starts this program to ask for the password (SSH_ASKPASS) instead of the app.
const ASKPASS: &str = "MAYHEM_SSH_ASKPASS";
/// Answers ssh's password prompt when this process was started for that. Called first thing in `main`.
pub fn answer_askpass() -> bool {
    let asked = std::env::var_os(ASKPASS).is_some();
    if asked {
        println!("{SYSTEMCORE_PASSWORD}");
    }
    asked
}
/// The accounts to try for a file on the robot, likeliest first. USB sticks are `/u` on both robots.
fn accounts(path: &str) -> &'static [Account] {
    if path.starts_with("/home/lvuser") {
        &[Account::RoboRio]
    } else if path.starts_with("/home/systemcore") {
        &[Account::SystemCore]
    } else {
        &[Account::RoboRio, Account::SystemCore]
    }
}
/// Whether SFTP failed because the robot doesn't have that account (it is the other kind of robot).
/// A SystemCore at the address a roboRIO had shows as a changed host key.
pub(crate) fn refused_login(error: &str) -> bool {
    error.contains("Permission denied (") || error.contains("Host key verification failed") || error.contains("Too many authentication failures")
}
/// Runs SFTP commands on `path`'s robot that move about `bytes` of files.
pub(crate) fn batch(host: &str, commands: &str, path: &str, bytes: u64) -> Result<String, String> {
    let mut result = Err(String::new());
    for &account in accounts(path) {
        result = batch_as(account, host, commands, bytes);
        if !result.as_ref().is_err_and(|e| refused_login(e)) {
            break;
        }
    }
    result
}
/// The SFTP client, set up to sign in to `host` as `account`.
fn sftp(account: Account, host: &str) -> Command {
    let mut command = Command::new("sftp");
    match account {
        Account::RoboRio => {
            command.arg("-oBatchMode=yes");
        }
        Account::SystemCore => {
            // `-b` turns password prompts off unless BatchMode was given before it.
            command.args(["-oBatchMode=no", "-oNumberOfPasswordPrompts=1"]);
            // The address may have been a roboRIO's before: its key is remembered under its own name.
            command.arg(format!("-oHostKeyAlias={host}.systemcore"));
            if let Ok(program) = std::env::current_exe() {
                command.env("SSH_ASKPASS", program).env("SSH_ASKPASS_REQUIRE", "force").env(ASKPASS, "1");
                // Before OpenSSH 8.4, askpass was used only with a display set.
                if std::env::var_os("DISPLAY").is_none() {
                    command.env("DISPLAY", ":0");
                }
            }
        }
    }
    let user = if account == Account::RoboRio { "lvuser" } else { "systemcore" };
    command.args([
            "-oConnectTimeout=5",
            // An unplugged robot ends the session in 15 s, however long the transfer may take.
            "-oServerAliveInterval=5",
            "-oServerAliveCountMax=3",
            "-oStrictHostKeyChecking=accept-new",
            "-b",
            "-",
            &format!("{user}@{host}"),
        ]);
    command
}
fn batch_as(account: Account, host: &str, commands: &str, bytes: u64) -> Result<String, String> {
    if !valid_host(host) {
        return Err("Use a robot hostname or IPv4 address.".into());
    }
    let mut child = sftp(account, host)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            format!("Could not start OpenSSH SFTP: {e}. Install OpenSSH or import logs manually.")
        })?;
    let stdout = child.stdout.take().ok_or("Missing SFTP stdout")?;
    let stderr = child.stderr.take().ok_or("Missing SFTP stderr")?;
    let reader = thread::spawn(move || {
        let mut output = String::new();
        let _ = stdout.take(4 * 1024 * 1024).read_to_string(&mut output);
        output
    });
    let errors = thread::spawn(move || {
        let mut output = String::new();
        let _ = stderr.take(64 * 1024).read_to_string(&mut output);
        output
    });
    if let Some(mut stdin) = child.stdin.take() {
        if let Err(e) = stdin.write_all(commands.as_bytes()) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(e.to_string());
        }
    }
    let deadline = Instant::now() + transfer_limit(bytes);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => (),
            Err(e) => return Err(e.to_string()),
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Robot transfer timed out. Reconnect Ethernet and retry.".into());
        }
        thread::sleep(Duration::from_millis(30));
    };
    let output = reader.join().unwrap_or_default();
    let errors = errors.join().unwrap_or_default();
    if !status.success() {
        return Err(format!("Robot SFTP failed: {}", errors.trim()));
    }
    Ok(output)
}
fn listing(host: &str, directory: &str) -> Result<Vec<RemoteLog>, String> {
    if !valid_remote(directory) {
        return Err("Use an absolute robot directory containing letters, digits, slashes, dots, underscores, or hyphens.".into());
    }
    let output = batch(host, &format!("-ls -ln {directory}/*.wpilog\n"), directory, 0)?;
    let mut logs = Vec::new();
    for line in output
        .lines()
        .filter(|line| line.starts_with('-') && !line.starts_with("-ls"))
    {
        let fields: Vec<_> = line.split_whitespace().collect();
        if fields.len() < 9 {
            continue;
        }
        let Ok(size) = fields[4].parse::<u64>() else {
            continue;
        };
        let path = fields[8..].join(" ");
        let path = if path.starts_with('/') {
            path
        } else {
            format!("{directory}/{path}")
        };
        if !valid_remote(&path) || !path.ends_with(".wpilog") {
            continue;
        }
        let name = Path::new(&path)
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        logs.push(RemoteLog { name, path, size });
    }
    Ok(logs)
}
#[tauri::command]
pub async fn list_robot_logs(host: String, directory: String) -> Result<Vec<RemoteLog>, String> {
    tauri::async_runtime::spawn_blocking(move || listing(&host, &directory))
        .await
        .map_err(|e| e.to_string())?
}
/// WPILOG files in a local folder and its direct subfolders (simulation output, USB sticks).
fn local_listing(directory: &Path) -> Result<Vec<RemoteLog>, String> {
    if !directory.is_dir() {
        return Err(format!("{} is not a folder.", directory.display()));
    }
    let mut logs = Vec::new();
    let mut folders = vec![(directory.to_path_buf(), 0)];
    while let Some((folder, depth)) = folders.pop() {
        let Ok(entries) = fs::read_dir(&folder) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(meta) = entry.metadata() else { continue };
            if meta.is_dir() && depth < 1 {
                folders.push((path, depth + 1));
            } else if meta.is_file()
                && path.extension().and_then(|e| e.to_str()) == Some("wpilog")
            {
                logs.push(RemoteLog {
                    name: entry.file_name().to_string_lossy().into_owned(),
                    path: path.to_string_lossy().into_owned(),
                    size: meta.len(),
                });
            }
        }
    }
    logs.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(logs)
}
#[tauri::command]
pub async fn list_local_logs(directory: String) -> Result<Vec<RemoteLog>, String> {
    tauri::async_runtime::spawn_blocking(move || local_listing(Path::new(&directory)))
        .await
        .map_err(|e| e.to_string())?
}
fn log_file(path: &str) -> Result<PathBuf, String> {
    let path = fs::canonicalize(path).map_err(|e| e.to_string())?;
    if !path.is_file()
        || !matches!(
            path.extension().and_then(|e| e.to_str()),
            Some("wpilog") | Some("json")
        )
    {
        return Err("Select a WPILOG or recording JSON file.".into());
    }
    if fs::metadata(&path).map_err(|e| e.to_string())?.len() > MAX_LOG {
        return Err("Log exceeds the current 512 MB limit.".into());
    }
    Ok(path)
}
/// A log Studio can open: WPILOG (optionally gzipped), Driver Station, CSV, RLOG, REVLOG, Hoot, or a recording JSON.
fn readable_log_file(path: &str) -> Result<PathBuf, String> {
    let path = fs::canonicalize(path).map_err(|e| e.to_string())?;
    let extension = path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase);
    if !path.is_file()
        || !matches!(
            extension.as_deref(),
            Some("wpilog" | "json" | "gz" | "dslog" | "dsevents" | "csv" | "rlog" | "revlog" | "hoot")
        )
    {
        return Err("Select a robot log: WPILOG, Driver Station (.dslog, .dsevents), CSV, RLOG, REVLOG or Hoot.".into());
    }
    if fs::metadata(&path).map_err(|e| e.to_string())?.len() > MAX_LOG {
        return Err("Log exceeds the current 512 MB limit.".into());
    }
    Ok(path)
}
fn archive_file(source: &Path, directory: &Path, expected_hash: &str) -> Result<PathBuf, String> {
    use sha2::{Digest, Sha256};
    if expected_hash.len() != 64
        || !expected_hash
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err("Invalid recording hash".into());
    }
    fs::create_dir_all(directory).map_err(|e| e.to_string())?;
    let extension = source
        .extension()
        .and_then(|s| s.to_str())
        .ok_or("Missing recording extension")?;
    let target = directory.join(format!("{expected_hash}.{extension}"));
    if source == target {
        return Ok(target);
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_nanos();
    let temporary = directory.join(format!("{expected_hash}-{stamp}.partial"));
    let result = (|| {
        let mut input = fs::File::open(source).map_err(|e| e.to_string())?;
        let mut output = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)
            .map_err(|e| e.to_string())?;
        let mut hasher = Sha256::new();
        let mut chunk = [0u8; 65536];
        let mut total = 0u64;
        loop {
            let n = input.read(&mut chunk).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            total += n as u64;
            if total > MAX_LOG {
                return Err("Log exceeds the 512 MB limit".into());
            }
            hasher.update(&chunk[..n]);
            output.write_all(&chunk[..n]).map_err(|e| e.to_string())?;
        }
        if format!("{:x}", hasher.finalize()) != expected_hash {
            return Err(
                "Recording changed while being imported. Retry after it finishes writing.".into(),
            );
        }
        output.sync_all().map_err(|e| e.to_string())?;
        drop(output);
        fs::rename(&temporary, &target).map_err(|e| e.to_string())?;
        Ok(target)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}
#[tauri::command]
pub async fn archive_log_file(
    app: tauri::AppHandle,
    path: String,
    expected_hash: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let source = log_file(&path)?;
        let directory = app
            .path()
            .app_local_data_dir()
            .map_err(|e| e.to_string())?
            .join("recordings");
        archive_file(&source, &directory, &expected_hash).map(|p| p.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}
/** Delete `path` only when it is a log file directly inside `directory` (Mayhem's own copy). */
fn delete_library_copy(path: &Path, directory: &Path) -> Result<(), String> {
    let Ok(file) = fs::canonicalize(path) else {
        return Ok(()); // Already gone.
    };
    let Ok(directory) = fs::canonicalize(directory) else {
        return Err("Mayhem only deletes recordings saved in its own library folder.".into());
    };
    if file.parent() != Some(directory.as_path())
        || !matches!(file.extension().and_then(|e| e.to_str()), Some("wpilog") | Some("json"))
        || !file.is_file()
    {
        return Err("Mayhem only deletes recordings saved in its own library folder.".into());
    }
    fs::remove_file(&file).map_err(|e| format!("Could not delete the recording file: {e}"))
}
/** Delete Mayhem's saved copy of a recording. Original files elsewhere are never touched. */
#[tauri::command]
pub async fn delete_library_file(app: tauri::AppHandle, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let directory = app
            .path()
            .app_local_data_dir()
            .map_err(|e| e.to_string())?
            .join("recordings");
        delete_library_copy(Path::new(&path), &directory)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn read_log_file(path: String) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = readable_log_file(&path)?;
        fs::read(path)
            .map(tauri::ipc::Response::new)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn download_robot_log(
    app: tauri::AppHandle,
    host: String,
    remote: String,
    expected_size: u64,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !valid_remote(&remote) || !remote.ends_with(".wpilog") || expected_size > MAX_LOG { return Err("Invalid robot log path or unsupported log size.".into()); }
        let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("logs");
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let name = Path::new(&remote).file_name().ok_or("Missing filename")?.to_string_lossy();
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|e| e.to_string())?.as_nanos();
        let target = dir.join(format!("{stamp}-{name}")); let partial = target.with_extension("partial");
        let escaped = partial.to_string_lossy().replace('\\', "\\\\").replace('"', "\\\"");
        let result = batch(&host, &format!("get {remote} \"{escaped}\"\n"), &remote, expected_size);
        if let Err(e) = result { let _ = fs::remove_file(&partial); return Err(e); }
        let size = fs::metadata(&partial).map_err(|e| e.to_string())?.len();
        let parent = Path::new(&remote).parent().ok_or("Missing directory")?.to_string_lossy();
        let check = listing(&host, &parent);
        let stable = check.as_ref().ok().and_then(|logs| logs.iter().find(|l| l.path == remote)).map(|l| l.size == size && size == expected_size).unwrap_or(false);
        if !stable { let _ = fs::remove_file(&partial); return Err("The log changed during transfer. Wait until recording stops, refresh the list, and retry.".into()); }
        fs::rename(&partial, &target).map_err(|e| e.to_string())?;
        Ok(target.to_string_lossy().into_owned())
    }).await.map_err(|e| e.to_string())?
}
/** Show a library recording in Finder / Explorer / the file manager, selected where supported. */
#[tauri::command]
pub async fn reveal_log_file(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = log_file(&path)?;
        #[cfg(target_os = "macos")]
        let mut command = {
            let mut c = Command::new("open");
            c.arg("-R").arg(&path);
            c
        };
        #[cfg(target_os = "windows")]
        let mut command = {
            let mut c = Command::new("explorer");
            c.arg(format!("/select,{}", path.display()));
            c
        };
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        let mut command = {
            let mut c = Command::new("xdg-open");
            c.arg(path.parent().ok_or("Missing folder")?);
            c
        };
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("Could not open the file manager: {e}"))?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
pub(crate) fn team_site(site: &str) -> Result<reqwest::Url, String> {
    let site = reqwest::Url::parse(site).map_err(|_| "Invalid team website URL")?;
    if site.scheme() != "https"
        || site.host_str().is_none()
        || !site.username().is_empty()
        || site.password().is_some()
    {
        return Err("Use an HTTPS team website URL.".into());
    }
    Ok(site)
}
fn valid_hash(hash: &str) -> bool {
    hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
/** A cloud recording's name as a plain local filename: no directories or control characters. */
fn safe_log_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let cleaned: String = base
        .chars()
        .filter(|c| !c.is_control())
        .map(|c| if c.is_ascii_alphanumeric() || "._- ()".contains(c) { c } else { '_' })
        .take(120)
        .collect();
    let cleaned = cleaned.trim_start_matches('.').trim().to_string();
    let stem = if cleaned.is_empty() { "team-log".to_string() } else { cleaned };
    if stem.to_ascii_lowercase().ends_with(".wpilog") { stem } else { format!("{stem}.wpilog") }
}
fn read_denied(status: reqwest::StatusCode) -> String {
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        "The team website refused this computer's sign-in. It may have been revoked: sign out and choose Sign in with 3256 Tools again.".into()
    } else {
        format!("The team log library is unavailable ({}).", status.as_u16())
    }
}
pub(crate) fn team_client(timeout: u64) -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(timeout))
        .build()
        .map_err(|_| "Could not initialize cloud connection".into())
}
#[derive(Deserialize)]
struct LibraryDevice {
    name: String,
}
/// Longest folder name the team website stores (robot_logs.folder).
const MAX_FOLDER: usize = 80;
/** A folder name from the website, or None if it isn't one the website would store. */
fn safe_folder(folder: Option<String>) -> Option<String> {
    folder.filter(|f| {
        !f.is_empty()
            && f.chars().count() <= MAX_FOLDER
            && !f.chars().any(char::is_control)
            && !f.starts_with('/')
            && !f.ends_with('/')
            && !f.contains("//")
    })
}
#[derive(Deserialize)]
struct LibraryRow {
    sha256: String,
    name: String,
    size: u64,
    created_at: String,
    #[serde(default)]
    device: Option<LibraryDevice>,
    /// The folder it is filed in (sites with folders), e.g. "Week 2/Quals".
    #[serde(default)]
    folder: Option<String>,
    /// SHA-256 of the full recording this light copy was made from (sites with compaction).
    #[serde(default)]
    source_sha256: Option<String>,
    #[serde(default)]
    source_size: Option<u64>,
    #[serde(default)]
    stored_size: Option<u64>,
}
#[derive(Deserialize, Serialize, Debug, PartialEq)]
pub struct LibraryFolder {
    name: String,
    /// Recordings directly in it.
    count: u64,
}
#[derive(Deserialize)]
struct LibraryPage {
    logs: Vec<LibraryRow>,
    next: Option<String>,
    /// Every folder in use (sites with folders).
    #[serde(default)]
    folders: Vec<LibraryFolder>,
}
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TeamLog {
    sha256: String,
    name: String,
    size: u64,
    uploaded: String,
    device: Option<String>,
    /// The full recording's SHA-256 (a local library id) when this is a compacted copy.
    source: Option<String>,
    /// The full recording's size, and what the website stores.
    source_size: Option<u64>,
    stored_size: Option<u64>,
    /// The folder it is filed in, or None when unfiled.
    folder: Option<String>,
}
#[derive(Serialize, Debug)]
pub struct TeamLogPage {
    logs: Vec<TeamLog>,
    next: Option<String>,
    folders: Vec<LibraryFolder>,
}
/** Keep only well-formed rows; the website is trusted for access, not for filenames or sizes. */
fn team_page(page: LibraryPage) -> TeamLogPage {
    TeamLogPage {
        logs: page
            .logs
            .into_iter()
            .filter(|row| valid_hash(&row.sha256) && row.size > 0 && row.size <= MAX_LOG)
            .map(|row| TeamLog {
                name: safe_log_name(&row.name),
                sha256: row.sha256,
                size: row.size,
                uploaded: row.created_at,
                device: row.device.map(|d| d.name),
                source: row.source_sha256.filter(|h| valid_hash(h)),
                source_size: row.source_size,
                stored_size: row.stored_size,
                folder: safe_folder(row.folder),
            })
            .collect(),
        next: page.next,
        folders: page
            .folders
            .into_iter()
            .filter(|f| safe_folder(Some(f.name.clone())).is_some())
            .collect(),
    }
}
type DashboardBody = serde_json::Map<String, serde_json::Value>;

fn dashboard_request(
    site: reqwest::Url,
    token: &str,
    body: Option<DashboardBody>,
) -> Result<serde_json::Value, String> {
    let endpoint = site.join("/api/robot-logs/dashboards").map_err(|e| e.to_string())?;
    let client = team_client(30)?;
    let request = match body {
        Some(data) => client.post(endpoint).json(&data),
        None => client.get(endpoint),
    };
    let response = request
        .bearer_auth(token)
        .send()
        .map_err(|_| "Could not reach the team website")?;
    // Conflicts and other API errors carry JSON that Studio needs to resolve the sync.
    response.json().map_err(|_| "Invalid dashboard response from team website".into())
}

#[tauri::command]
pub async fn team_dashboards(
    app: tauri::AppHandle,
    site: String,
    body: Option<DashboardBody>,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let token = crate::team_auth::bearer(&app, &site, None)?;
        dashboard_request(team_site(&site)?, &token, body)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn list_team_logs(
    app: tauri::AppHandle,
    site: String,
    token: Option<String>,
    before: Option<String>,
    folder: Option<String>,
) -> Result<TeamLogPage, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let token = crate::team_auth::bearer(&app, &site, token)?;
        let mut endpoint = team_site(&site)?.join("/api/robot-logs").map_err(|e| e.to_string())?;
        if let Some(before) = before.filter(|b| !b.is_empty()) {
            endpoint.query_pairs_mut().append_pair("before", &before);
        }
        // One folder's recordings (not its subfolders'), for a folder whose older ones aren't loaded.
        if let Some(folder) = folder.filter(|f| !f.is_empty()) {
            endpoint.query_pairs_mut().append_pair("folder", &folder);
        }
        let response = team_client(30)?
            .get(endpoint)
            .bearer_auth(&token)
            .send()
            .map_err(|_| "Could not reach the team website")?;
        if !response.status().is_success() {
            return Err(read_denied(response.status()));
        }
        let page: LibraryPage = response.json().map_err(|_| "Invalid response from team website")?;
        Ok(team_page(page))
    })
    .await
    .map_err(|e| e.to_string())?
}
/** A folder change on the website: `path` is /api/robot-logs (move recordings) or /api/robot-logs/folders (rename). */
fn folder_request(site: reqwest::Url, token: &str, path: &str, body: serde_json::Value) -> Result<serde_json::Value, String> {
    let endpoint = site.join(path).map_err(|e| e.to_string())?;
    let response = team_client(30)?
        .patch(endpoint)
        .bearer_auth(token)
        .json(&body)
        .send()
        .map_err(|_| "Could not reach the team website")?;
    let status = response.status();
    if status.is_success() {
        return response.json().map_err(|_| "Invalid response from team website".into());
    }
    let message = response.json::<SiteError>().ok().and_then(|e| e.error);
    Err(match (status.as_u16(), message) {
        (401 | 403, _) => read_denied(status),
        (404 | 405, None) => "The team website doesn't have folders yet. Ask an admin to update it.".into(),
        (_, Some(message)) => message,
        (code, None) => format!("The team website refused the change ({code})."),
    })
}
/** Files team recordings into `folder`, or out of their folder with None. At most 100 at a time. */
#[tauri::command]
pub async fn move_team_logs(
    app: tauri::AppHandle,
    site: String,
    token: Option<String>,
    ids: Vec<String>,
    folder: Option<String>,
) -> Result<serde_json::Value, String> {
    if ids.is_empty() || ids.len() > 100 || !ids.iter().all(|id| valid_hash(id)) {
        return Err("Expected 1 to 100 recording IDs".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let token = crate::team_auth::bearer(&app, &site, token)?;
        folder_request(team_site(&site)?, &token, "/api/robot-logs", serde_json::json!({ "ids": ids, "folder": folder }))
    })
    .await
    .map_err(|e| e.to_string())?
}
/** Renames a team folder (and the folders inside it); `to: None` deletes it, leaving its recordings unfiled. */
#[tauri::command]
pub async fn rename_team_log_folder(
    app: tauri::AppHandle,
    site: String,
    token: Option<String>,
    from: String,
    to: Option<String>,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let token = crate::team_auth::bearer(&app, &site, token)?;
        folder_request(team_site(&site)?, &token, "/api/robot-logs/folders", serde_json::json!({ "from": from, "to": to }))
    })
    .await
    .map_err(|e| e.to_string())?
}
#[derive(Deserialize)]
struct SignedFile {
    url: String,
}
/// Fails a read once more than `left` bytes came through, with `message` as the error.
struct Capped<R> {
    inner: R,
    left: u64,
    message: &'static str,
}
impl<R: Read> Read for Capped<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.inner.read(buf)?;
        if n as u64 > self.left {
            return Err(std::io::Error::other(self.message));
        }
        self.left -= n as u64;
        Ok(n)
    }
}
const GZIP_MAGIC: [u8; 2] = [0x1f, 0x8b];
/** Save a team-library download to `partial`, returning the recording's size and SHA-256. The website stores
 * gzipped logs (older uploads are plain WPILOG); either way `partial` gets the original WPILOG. At most
 * `MAX_CLOUD_LOG` bytes are downloaded and `MAX_LOG` written. */
fn save_verified(source: impl Read, partial: &Path) -> Result<(u64, String), String> {
    use sha2::{Digest, Sha256};
    let mut source = Capped { inner: source, left: MAX_CLOUD_LOG, message: "Cloud recording is larger than 250 MB." };
    let mut head = Vec::with_capacity(2);
    while head.len() < 2 {
        let mut byte = [0u8; 1];
        match source.read(&mut byte) {
            Ok(0) => break,
            Ok(_) => head.push(byte[0]),
            Err(e) => return Err(read_failure(&e)),
        }
    }
    let gzipped = head == GZIP_MAGIC;
    let stream = std::io::Cursor::new(head).chain(source);
    let mut reader: Box<dyn Read> = if gzipped {
        Box::new(Capped {
            inner: flate2::read::GzDecoder::new(stream),
            left: MAX_LOG,
            message: "Cloud recording is larger than 512 MB once unpacked.",
        })
    } else {
        Box::new(stream)
    };
    let mut file = fs::File::create(partial).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut chunk = [0u8; 65536];
    let mut size = 0u64;
    loop {
        let n = reader.read(&mut chunk).map_err(|e| read_failure(&e))?;
        if n == 0 {
            break;
        }
        size += n as u64;
        hasher.update(&chunk[..n]);
        file.write_all(&chunk[..n]).map_err(|e| e.to_string())?;
    }
    file.sync_all().map_err(|e| e.to_string())?;
    Ok((size, format!("{:x}", hasher.finalize())))
}
fn read_failure(e: &std::io::Error) -> String {
    match e.kind() {
        std::io::ErrorKind::Other => e.to_string(),
        std::io::ErrorKind::InvalidData | std::io::ErrorKind::InvalidInput | std::io::ErrorKind::UnexpectedEof => {
            "The downloaded recording is damaged. Try again.".into()
        }
        _ => "The download was interrupted. Try again.".into(),
    }
}
/** Gzip `bytes`. */
fn gzip(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut encoder = flate2::write::GzEncoder::new(Vec::with_capacity(bytes.len() / 4), flate2::Compression::default());
    encoder.write_all(bytes).map_err(|e| e.to_string())?;
    encoder.finish().map_err(|e| e.to_string())
}
/** How much detail a team upload keeps (Robot › Team upload › Upload detail). */
fn upload_options(detail: Option<&str>) -> crate::log_compact::Options {
    use crate::log_compact::Options;
    match detail {
        Some("full") => Options::default(),
        Some("light") => Options { max_rate_hz: Some(50), thin_all: true },
        _ => Options { max_rate_hz: Some(100), thin_all: false },
    }
}
/** The copy of a recording the website stores: compacted (log_compact.rs), then gzipped. */
struct Packed {
    /// The compacted WPILOG; its SHA-256 is the team library's id for it.
    log: Vec<u8>,
    hash: String,
    gz: Vec<u8>,
}
fn pack(original: &[u8], detail: Option<&str>) -> Result<Packed, String> {
    use sha2::{Digest, Sha256};
    let (log, _) = crate::log_compact::compact(original, upload_options(detail))?;
    let gz = gzip(&log)?;
    Ok(Packed { hash: format!("{:x}", Sha256::digest(&log)), log, gz })
}
fn megabytes(bytes: u64) -> String {
    let mb = bytes as f64 / 1_000_000.0;
    if mb >= 10.0 { format!("{mb:.0} MB") } else { format!("{mb:.1} MB") }
}
/** Download one team recording into Mayhem's incoming folder after checking its SHA-256. */
#[tauri::command]
pub async fn download_team_log(
    app: tauri::AppHandle,
    site: String,
    token: Option<String>,
    sha256: String,
    name: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let token = crate::team_auth::bearer(&app, &site, token)?;
        if !valid_hash(&sha256) {
            return Err("Invalid recording ID".into());
        }
        let endpoint = team_site(&site)?
            .join(&format!("/api/robot-logs/{sha256}/file"))
            .map_err(|e| e.to_string())?;
        let client = team_client(180)?;
        let response = client
            .get(endpoint)
            .bearer_auth(&token)
            .send()
            .map_err(|_| "Could not reach the team website")?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Err("That recording is no longer in the team library.".into());
        }
        if !response.status().is_success() {
            return Err(read_denied(response.status()));
        }
        let signed: SignedFile = response.json().map_err(|_| "Invalid response from team website")?;
        let url = reqwest::Url::parse(&signed.url).map_err(|_| "Invalid download URL")?;
        if url.scheme() != "https" {
            return Err("Download URL must use HTTPS".into());
        }
        let file = client.get(url).send().map_err(|_| "Cloud download failed. Try again.")?;
        if !file.status().is_success() {
            return Err(format!("Cloud download failed ({})", file.status().as_u16()));
        }
        let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("logs");
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|e| e.to_string())?.as_nanos();
        let target = dir.join(format!("{stamp}-{}", safe_log_name(&name)));
        let partial = target.with_extension("partial");
        let saved = save_verified(file, &partial);
        match saved {
            Ok((_, hash)) if hash == sha256 => {
                fs::rename(&partial, &target).map_err(|e| e.to_string())?;
                Ok(target.to_string_lossy().into_owned())
            }
            Ok(_) => {
                let _ = fs::remove_file(&partial);
                Err("The downloaded recording failed its integrity check. Try again.".into())
            }
            Err(e) => {
                let _ = fs::remove_file(&partial);
                Err(e)
            }
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UploadPlan {
    upload_url: Option<String>,
    already_uploaded: Option<bool>,
    /// The website takes the gzipped file (sites from before compression leave this out).
    compressed: Option<bool>,
    /// The library id, when the site already had this recording under another one.
    sha256: Option<String>,
}
#[derive(Deserialize)]
struct SiteError {
    #[serde(default)]
    error: Option<String>,
}
/** What an upload sent: the recording's size, what the website stores, and where to open it. */
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Uploaded {
    url: String,
    /// The team library's id for the stored copy.
    sha256: String,
    size: u64,
    stored_size: u64,
    already_uploaded: bool,
}
// A Tauri command's arguments are the fields of the object the app sends.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn upload_team_log(
    app: tauri::AppHandle,
    path: String,
    site: String,
    token: Option<String>,
    name: String,
    expected_hash: String,
    detail: Option<String>,
    max_bytes: Option<u64>,
    folder: Option<String>,
) -> Result<Uploaded, String> {
    tauri::async_runtime::spawn_blocking(move || {
        use sha2::{Digest, Sha256};
        let token = crate::team_auth::bearer(&app, &site, token)?;
        let path = log_file(&path)?;
        if path.extension().and_then(|e| e.to_str()) != Some("wpilog") {
            return Err("Cloud sharing currently accepts WPILOG files.".into());
        }
        let site = team_site(&site)?;
        let endpoint = site.join("/api/robot-logs").map_err(|e| e.to_string())?;
        let original = fs::read(&path).map_err(|e| e.to_string())?;
        if format!("{:x}", Sha256::digest(&original)) != expected_hash {
            return Err(
                "The local file changed after import. Reimport it before uploading.".into(),
            );
        }
        let size = original.len() as u64;
        let packed = pack(&original, detail.as_deref())?;
        drop(original);
        let stored_size = packed.gz.len() as u64;
        let limit = max_bytes.filter(|&m| m > 0).unwrap_or(DEFAULT_UPLOAD_LIMIT).min(MAX_CLOUD_LOG);
        if stored_size > limit {
            return Err(format!(
                "{name} is {} even compacted (from {}), over the {} upload limit. Choose Light upload detail or raise Largest upload in Robot › Team upload.",
                megabytes(stored_size), megabytes(size), megabytes(limit)
            ));
        }
        let client = team_client(180)?;
        let request = client
            .post(endpoint.clone())
            .bearer_auth(&token)
            .json(&serde_json::json!({
                "name": name,
                "size": packed.log.len(),
                "sha256": packed.hash,
                "storedSize": stored_size,
                "encoding": "gzip",
                "sourceSha256": expected_hash,
                "sourceSize": size,
                // A new recording goes into this folder (Robot › Team upload › Upload folder).
                "folder": folder.filter(|f| !f.trim().is_empty()),
            }))
            .send()
            .map_err(|_| "Could not reach the team website")?;
        if !request.status().is_success() {
            let status = request.status();
            let message = request.json::<SiteError>().ok().and_then(|e| e.error);
            return Err(match (status.as_u16(), message) {
                (401 | 403, _) => read_denied(status),
                (_, Some(message)) => format!("The team website refused the upload: {message}"),
                (code, None) => format!("Team upload request failed ({code})."),
            });
        }
        let plan: UploadPlan = request
            .json()
            .map_err(|_| "Invalid response from team website")?;
        let hash = plan.sha256.filter(|h| valid_hash(h)).unwrap_or(packed.hash.clone());
        let already_uploaded = plan.already_uploaded == Some(true);
        if !already_uploaded {
            let upload = reqwest::Url::parse(&plan.upload_url.ok_or("No upload URL returned")?)
                .map_err(|_| "Invalid upload URL")?;
            if upload.scheme() != "https" {
                return Err("Upload URL must use HTTPS".into());
            }
            // A website from before compression stores (and serves) the plain WPILOG.
            let body = if plan.compressed == Some(true) {
                packed.gz
            } else if (packed.log.len() as u64) <= MAX_CLOUD_LOG {
                packed.log
            } else {
                return Err("This log is over 250 MB. Update the team website so it accepts compressed uploads.".into());
            };
            let response = client
                .put(upload)
                .header("content-type", "application/octet-stream")
                .body(body)
                .send()
                .map_err(|_| "Cloud file transfer failed; the queue will retry")?;
            if !response.status().is_success() {
                return Err(format!(
                    "Storage upload failed ({})",
                    response.status().as_u16()
                ));
            }
            let response = client
                .post(endpoint)
                .bearer_auth(&token)
                .json(&serde_json::json!({"complete":true,"sha256":hash}))
                .send()
                .map_err(|_| "Could not confirm cloud upload")?;
            if !response.status().is_success() {
                return Err(format!(
                    "Cloud confirmation failed ({})",
                    response.status().as_u16()
                ));
            }
        }
        Ok(Uploaded {
            url: site
                .join(&format!("/logs?log={hash}"))
                .map_err(|e| e.to_string())?
                .to_string(),
            sha256: hash,
            size,
            stored_size,
            already_uploaded,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn each_robot_is_signed_in_to_with_its_own_account() {
        assert_eq!(accounts("/home/lvuser/wpilogs"), [Account::RoboRio]);
        assert_eq!(accounts("/home/systemcore/logs/a.wpilog"), [Account::SystemCore]);
        assert_eq!(accounts("/u/logs"), [Account::RoboRio, Account::SystemCore]);
        let args = |account| sftp(account, "10.32.56.2").get_args().map(|a| a.to_string_lossy().into_owned()).collect::<Vec<_>>();
        let (rio, core) = (args(Account::RoboRio), args(Account::SystemCore));
        assert_eq!(rio.last().unwrap(), "lvuser@10.32.56.2");
        assert_eq!(core.last().unwrap(), "systemcore@10.32.56.2");
        assert!(rio.contains(&"-oBatchMode=yes".to_string()));
        // Before -b, which would otherwise turn the password off.
        let at = |a: &str| core.iter().position(|x| x == a).unwrap();
        assert!(at("-oBatchMode=no") < at("-b"));
        assert!(sftp(Account::SystemCore, "h").get_envs().any(|(k, v)| k == "SSH_ASKPASS_REQUIRE" && v == Some("force".as_ref())));
    }
    #[test]
    fn only_a_refused_login_means_the_other_robot() {
        assert!(refused_login("Robot SFTP failed: lvuser@10.32.56.2: Permission denied (publickey,password)."));
        assert!(refused_login("Host key verification failed.\r\nConnection closed"));
        assert!(!refused_login("remote open(\"/home/lvuser/x\"): Permission denied"));
        assert!(!refused_login("ssh: connect to host 10.32.56.2 port 22: Connection timed out"));
    }
    #[test]
    fn dashboard_requests_preserve_json_on_conflicts_and_do_not_follow_redirects() {
        use std::io::{BufRead, BufReader, Read, Write};
        use std::net::TcpListener;
        for (method, status, json) in [
            ("GET", "200 OK", r#"{"dashboards":[]}"#),
            ("POST", "409 Conflict", r#"{"error":"conflict"}"#),
            ("GET", "302 Found", r#"{"error":"redirect"}"#),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let site = format!("http://{}/ignored?query", listener.local_addr().unwrap());
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(&stream);
                let mut headers = String::new();
                while !headers.ends_with("\r\n\r\n") {
                    assert_ne!(reader.read_line(&mut headers).unwrap(), 0);
                }
                assert!(headers.starts_with(&format!("{method} /api/robot-logs/dashboards HTTP/1.1\r\n")));
                assert!(headers.to_lowercase().contains("authorization: bearer test-token\r\n"));
                if method == "POST" {
                    let mut data = [0; 2];
                    reader.read_exact(&mut data).unwrap();
                    assert_eq!(&data, b"{}");
                }
                write!(stream, "HTTP/1.1 {status}\r\nLocation: /elsewhere\r\nContent-Length: {}\r\n\r\n{json}", json.len()).unwrap();
            });
            let body = (method == "POST").then(DashboardBody::new);
            let result = dashboard_request(site.parse().unwrap(), "test-token", body);
            server.join().unwrap();
            assert_eq!(result.unwrap(), serde_json::from_str::<serde_json::Value>(json).unwrap());
        }
    }

    #[test]
    fn archived_recordings_are_verified_and_keep_the_source() {
        use sha2::{Digest, Sha256};
        let root = std::env::temp_dir().join(format!("mayhem-archive-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let source = root.join("original.wpilog");
        fs::write(&source, b"WPILOG test recording").unwrap();
        let hash = format!("{:x}", Sha256::digest(b"WPILOG test recording"));
        let target = archive_file(&source, &root.join("saved"), &hash).unwrap();
        assert_eq!(fs::read(&target).unwrap(), fs::read(&source).unwrap());
        fs::write(&source, b"changed").unwrap();
        assert!(archive_file(&source, &root.join("saved"), &hash).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"WPILOG test recording");
        assert_eq!(fs::read_dir(root.join("saved")).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn local_folders_list_wpilogs_one_level_deep() {
        let root = std::env::temp_dir().join(format!("mayhem-local-{}", std::process::id()));
        let nested = root.join("match1");
        let deeper = nested.join("too-deep");
        fs::create_dir_all(&deeper).unwrap();
        fs::write(root.join("a.wpilog"), b"1").unwrap();
        fs::write(nested.join("b.wpilog"), b"22").unwrap();
        fs::write(nested.join("notes.txt"), b"x").unwrap();
        fs::write(deeper.join("c.wpilog"), b"333").unwrap();
        let logs = local_listing(&root).unwrap();
        let names: Vec<_> = logs.iter().map(|l| l.name.as_str()).collect();
        assert_eq!(names, ["a.wpilog", "b.wpilog"]);
        assert_eq!(logs[1].size, 2);
        assert!(local_listing(&root.join("missing")).is_err());
        let _ = fs::remove_dir_all(&root);
    }
    #[test]
    fn team_library_folders_are_kept_only_when_the_website_could_store_them() {
        let page: LibraryPage = serde_json::from_value(serde_json::json!({
            "logs": [
                {"sha256": "a".repeat(64), "name": "Q1.wpilog", "size": 10, "created_at": "2026-12-14T00:00:00Z", "folder": "Week 2/Quals"},
                {"sha256": "b".repeat(64), "name": "Q2.wpilog", "size": 10, "created_at": "2026-12-14T00:00:00Z", "folder": "/etc"},
                {"sha256": "c".repeat(64), "name": "Q3.wpilog", "size": 10, "created_at": "2026-12-14T00:00:00Z", "folder": "x".repeat(81)},
                {"sha256": "d".repeat(64), "name": "Q4.wpilog", "size": 10, "created_at": "2026-12-14T00:00:00Z"}
            ],
            "next": null,
            "folders": [{"name": "Week 2/Quals", "count": 3}, {"name": "a//b", "count": 1}]
        }))
        .unwrap();
        let page = team_page(page);
        let folders: Vec<_> = page.logs.iter().map(|l| l.folder.as_deref()).collect();
        assert_eq!(folders, [Some("Week 2/Quals"), None, None, None]);
        assert_eq!(page.folders, [LibraryFolder { name: "Week 2/Quals".into(), count: 3 }]);
        // A website from before folders sends neither.
        let old: LibraryPage = serde_json::from_value(serde_json::json!({"logs": [], "next": null})).unwrap();
        assert!(team_page(old).folders.is_empty());
    }
    #[test]
    fn folder_changes_are_patch_requests_that_report_the_websites_reason() {
        use std::io::{BufRead, BufReader, Read, Write};
        use std::net::TcpListener;
        for (path, body, status, reply, expected) in [
            ("/api/robot-logs", serde_json::json!({"ids": ["a".repeat(64)], "folder": "Week 2"}), "200 OK", r#"{"moved":1,"folder":"Week 2"}"#, Ok(())),
            ("/api/robot-logs/folders", serde_json::json!({"from": "Week 2", "to": null}), "200 OK", r#"{"moved":4}"#, Ok(())),
            ("/api/robot-logs/folders", serde_json::json!({"from": "A", "to": "B"}), "400 Bad Request", r#"{"error":"A folder inside \"A\" would be longer than 80 characters."}"#, Err("A folder inside \"A\" would be longer than 80 characters.")),
            ("/api/robot-logs", serde_json::json!({"ids": [], "folder": null}), "405 Method Not Allowed", "", Err("The team website doesn't have folders yet. Ask an admin to update it.")),
            ("/api/robot-logs", serde_json::json!({"ids": [], "folder": null}), "401 Unauthorized", r#"{"error":"no"}"#, Err("The team website refused this computer's sign-in. It may have been revoked: sign out and choose Sign in with 3256 Tools again.")),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let site = format!("http://{}/", listener.local_addr().unwrap());
            let sent = body.to_string();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(&stream);
                let mut headers = String::new();
                while !headers.ends_with("\r\n\r\n") {
                    assert_ne!(reader.read_line(&mut headers).unwrap(), 0);
                }
                assert!(headers.starts_with(&format!("PATCH {path} HTTP/1.1\r\n")), "{headers}");
                assert!(headers.to_lowercase().contains("authorization: bearer test-token\r\n"));
                let mut data = vec![0; sent.len()];
                reader.read_exact(&mut data).unwrap();
                assert_eq!(String::from_utf8(data).unwrap(), sent);
                write!(stream, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{reply}", reply.len()).unwrap();
            });
            let result = folder_request(site.parse().unwrap(), "test-token", path, body);
            server.join().unwrap();
            match expected {
                Ok(()) => assert_eq!(result.unwrap(), serde_json::from_str::<serde_json::Value>(reply).unwrap()),
                Err(message) => assert_eq!(result.unwrap_err(), message),
            }
        }
    }
    #[test]
    fn team_library_rows_are_sanitized() {
        let page: LibraryPage = serde_json::from_value(serde_json::json!({
            "logs": [
                {"sha256": "a".repeat(64), "name": "../../etc/passwd", "size": 10, "created_at": "2026-11-11T00:00:00Z", "device": {"name": "Pit laptop"}},
                {"sha256": "not-a-hash", "name": "x.wpilog", "size": 10, "created_at": "2026-11-11T00:00:00Z"},
                {"sha256": "b".repeat(64), "name": "match 3.wpilog", "size": MAX_LOG + 1, "created_at": "2026-11-11T00:00:00Z"},
                {"sha256": "c".repeat(64), "name": "Q12.wpilog", "size": 20, "created_at": "2026-11-10T00:00:00Z", "device": null}
            ],
            "next": null
        }))
        .unwrap();
        let page = team_page(page);
        assert_eq!(page.logs.len(), 2);
        assert_eq!(page.logs[0].name, "passwd.wpilog");
        assert_eq!(page.logs[0].device.as_deref(), Some("Pit laptop"));
        assert_eq!(page.logs[1].name, "Q12.wpilog");
        assert_eq!(page.logs[1].device, None);
        assert_eq!(safe_log_name(".."), "team-log.wpilog");
        assert_eq!(safe_log_name("C:\\logs\\a;b.WPILOG"), "a_b.WPILOG");
        assert!(team_site("http://example.com").is_err());
        assert!(team_site("https://user:pw@example.com").is_err());
    }
    #[test]
    fn uploads_are_compacted_gzipped_copies_that_download_as_the_compacted_log() {
        use crate::log_compact::tests::Writer;
        let mut w = Writer::new();
        w.start(1, "/Robot/Voltage", "double");
        w.start(2, "/Robot/Mode", "string");
        for i in 0..5000u64 {
            w.double(1, i * 20_000, if i % 500 < 3 { 6.8 } else { 12.5 });
            w.record(2, i * 20_000, if i < 2500 { b"auto" } else { b"teleop" });
        }
        let original = w.0;
        let packed = pack(&original, None).unwrap();
        assert!(packed.gz.len() * 20 < original.len(), "{} -> {}", original.len(), packed.gz.len());
        // The website keys the copy by the compacted log's hash; a download gives back exactly that log.
        let root = std::env::temp_dir().join(format!("mayhem-pack-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let (size, hash) = save_verified(&packed.gz[..], &root.join("a.partial")).unwrap();
        assert_eq!((size, hash.as_str()), (packed.log.len() as u64, packed.hash.as_str()));
        assert_eq!(fs::read(root.join("a.partial")).unwrap(), packed.log);
        // Packing is deterministic, so a re-upload finds the same library entry.
        assert_eq!(pack(&original, None).unwrap().hash, packed.hash);
        assert_ne!(pack(&original, Some("light")).unwrap().hash, pack(&original, Some("full")).unwrap().hash.replace('0', "x"));
        assert!(pack(b"not a wpilog", None).is_err());
        assert_eq!(megabytes(108_431_407), "108 MB");
        assert_eq!(megabytes(4_700_000), "4.7 MB");
        let _ = fs::remove_dir_all(&root);
    }
    #[test]
    fn gzip_downloads_stop_at_the_unpacked_limit() {
        // About 520 MB of zeros compresses to well under a megabyte.
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        let block = vec![0u8; 1 << 20];
        for _ in 0..(MAX_LOG / (1 << 20) + 8) {
            gz.write_all(&block).unwrap();
        }
        let packed = gz.finish().unwrap();
        let partial = std::env::temp_dir().join(format!("mayhem-bomb-{}.partial", std::process::id()));
        let err = save_verified(&packed[..], &partial).unwrap_err();
        assert!(err.contains("512 MB"), "{err}");
        let _ = fs::remove_file(partial);
    }
    #[test]
    fn team_downloads_are_hashed_and_bounded() {
        use sha2::{Digest, Sha256};
        let root = std::env::temp_dir().join(format!("mayhem-team-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let partial = root.join("a.partial");
        let (size, hash) = save_verified(&b"WPILOG cloud"[..], &partial).unwrap();
        assert_eq!(size, 12);
        assert_eq!(hash, format!("{:x}", Sha256::digest(b"WPILOG cloud")));
        assert_eq!(fs::read(&partial).unwrap(), b"WPILOG cloud");
        let huge = std::io::repeat(0).take(MAX_CLOUD_LOG + 1);
        assert!(save_verified(huge, &root.join("b.partial")).is_err());
        // Gzipped uploads come back as the original WPILOG, hashed as such.
        let original = b"WPILOG cloud recording, compressed on upload".repeat(50);
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        gz.write_all(&original).unwrap();
        let packed = gz.finish().unwrap();
        assert!(packed.len() < original.len());
        let (size, hash) = save_verified(&packed[..], &root.join("c.partial")).unwrap();
        assert_eq!(size, original.len() as u64);
        assert_eq!(hash, format!("{:x}", Sha256::digest(&original)));
        assert_eq!(fs::read(root.join("c.partial")).unwrap(), original);
        // A damaged archive is reported, not saved as a recording.
        let err = save_verified(&packed[..packed.len() - 9], &root.join("d.partial")).unwrap_err();
        assert!(err.contains("damaged"), "{err}");
        let _ = fs::remove_dir_all(&root);
    }
    #[test]
    fn deleting_only_removes_files_inside_the_library_folder() {
        let root = std::env::temp_dir().join(format!("mayhem-delete-{}", std::process::id()));
        let library = root.join("recordings");
        fs::create_dir_all(&library).unwrap();
        let saved = library.join("abc.wpilog");
        let original = root.join("original.wpilog");
        let other = library.join("notes.txt");
        fs::write(&saved, b"1").unwrap();
        fs::write(&original, b"2").unwrap();
        fs::write(&other, b"3").unwrap();
        assert!(delete_library_copy(&original, &library).is_err());
        assert!(original.exists(), "originals outside the library are never deleted");
        assert!(delete_library_copy(&library.join("../original.wpilog"), &library).is_err());
        assert!(original.exists());
        assert!(delete_library_copy(&other, &library).is_err());
        assert!(delete_library_copy(&saved, &library).is_ok());
        assert!(!saved.exists());
        assert!(delete_library_copy(&saved, &library).is_ok(), "already deleted is fine");
        let _ = fs::remove_dir_all(&root);
    }
    #[test]
    fn robot_paths_cannot_be_commands() {
        assert!(valid_host("roborio-3256-frc.local"));
        assert!(valid_host("10.32.56.2"));
        assert!(!valid_host("-oProxyCommand=bad"));
        assert!(!valid_host("robot\nquit"));
        assert!(valid_remote("/home/lvuser/logs/WPILib_a.wpilog"));
        assert!(!valid_remote("/logs/a\nrm /x"));
        assert!(!valid_remote("/logs/../other"));
    }
    #[test]
    fn the_largest_log_has_time_to_arrive() {
        assert!(transfer_limit(MAX_LOG) > Duration::from_secs(MAX_LOG / 1_000_000));
        assert_eq!(transfer_limit(0), Duration::from_secs(45));
    }
}
