//! "Sign in with 3256 Tools": how Mayhem gets a robot-log token from the team website without
//! anyone pasting one. An OAuth-style authorization code flow with PKCE for native apps (RFC 8252):
//!
//! 1. `team_sign_in_start` listens on a one-shot loopback port (127.0.0.1, random port) and returns
//!    `<site>/connect/mayhem?state=…&code_challenge=…&code_challenge_method=S256&redirect_uri=…`
//!    for the UI to open in the system browser.
//! 2. The teammate signs in there (the site's own Google sign-in) and approves. The site redirects
//!    the browser to `http://127.0.0.1:<port>/callback?code=…&state=…`; the code is single-use,
//!    lives five minutes and is bound to the challenge.
//! 3. `team_sign_in_finish` takes that one request, checks `state`, and trades code + verifier at
//!    `<site>/api/robot-logs/token` for a revocable device token for robot logs and approved Studio dashboard access.
//!
//! The token never reaches the web view: it is kept in `team-account.json` in Mayhem's data folder
//! (owner-only, 0600 on macOS and Linux) and read here when logs.rs talks to the website.
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::{Duration, Instant},
};
use tauri::Manager;

use crate::logs::{team_client, team_site};

/// How long Mayhem waits for the browser to come back (time to sign in with Google included).
const SIGN_IN_WAIT: Duration = Duration::from_secs(10 * 60);
const ACCOUNT_FILE: &str = "team-account.json";

/// Who this computer is signed in as. Never includes the token.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub site: String,
    /// This computer, as listed in the site's Connected devices.
    pub device: String,
    /// The teammate who approved it; empty for a pasted token.
    pub name: String,
    pub email: String,
    pub team: String,
    /// "sign-in" or "token" (pasted, for robots and CI).
    pub method: String,
}

#[derive(Serialize, Deserialize)]
struct Stored {
    #[serde(flatten)]
    account: Account,
    token: String,
}

/// The site's origin, the form accounts are stored under.
fn origin(site: &str) -> Result<String, String> {
    Ok(team_site(site)?.origin().ascii_serialization())
}

fn account_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_local_data_dir().map_err(|e| e.to_string())?.join(ACCOUNT_FILE))
}

fn read_stored(path: &Path) -> Option<Stored> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

/// Write the account file readable by this user only, replacing it atomically.
fn write_stored(path: &Path, stored: &Stored) -> Result<(), String> {
    let dir = path.parent().ok_or("Missing data folder")?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let temporary = dir.join(format!("{ACCOUNT_FILE}.{}.partial", std::process::id()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let result = (|| {
        let mut file = options.open(&temporary).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(fs::Permissions::from_mode(0o600)).map_err(|e| e.to_string())?;
        }
        file.write_all(&serde_json::to_vec(stored).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        fs::rename(&temporary, path).map_err(|e| e.to_string())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result.map_err(|e| format!("Could not save the sign-in on this computer: {e}"))
}

/// The token for `site`, when this computer is signed in to it.
pub fn token_for(app: &tauri::AppHandle, site: &str) -> Option<String> {
    let stored = read_stored(&account_path(app).ok()?)?;
    (stored.account.site == origin(site).ok()?).then_some(stored.token)
}

/// The request's bearer token: an explicit one (old callers), else this computer's sign-in.
pub fn bearer(app: &tauri::AppHandle, site: &str, token: Option<String>) -> Result<String, String> {
    token
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .or_else(|| token_for(app, site))
        .ok_or_else(|| "Sign in with 3256 Tools to use the team cloud.".into())
}

fn random(bytes: usize) -> Result<String, String> {
    let mut buffer = vec![0u8; bytes];
    getrandom::fill(&mut buffer).map_err(|e| format!("No secure randomness available: {e}"))?;
    Ok(base64url(&buffer))
}

fn base64url(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity(bytes.len() * 4 / 3 + 3);
    for chunk in bytes.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |acc, (i, &b)| acc | (b as u32) << (16 - 8 * i));
        for i in 0..=chunk.len() {
            out.push(ALPHABET[(n >> (18 - 6 * i) & 63) as usize] as char);
        }
    }
    out
}

fn challenge(verifier: &str) -> String {
    use sha2::{Digest, Sha256};
    base64url(&Sha256::digest(verifier.as_bytes()))
}

/// A friendly name for this computer, e.g. "Ryan's MacBook Pro", shown on the site's device list.
fn computer_name() -> String {
    let command = |program: &str, args: &[&str]| {
        std::process::Command::new(program)
            .args(args)
            .stdin(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
    };
    #[cfg(target_os = "macos")]
    let name = command("scutil", &["--get", "ComputerName"]);
    #[cfg(target_os = "windows")]
    let name = std::env::var("COMPUTERNAME").ok();
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let name = fs::read_to_string("/etc/hostname").ok().or_else(|| command("hostname", &[]));
    let _ = command;
    let name: String = name.unwrap_or_default().chars().filter(|c| !c.is_control()).take(50).collect();
    let name = name.trim();
    format!("Mayhem on {}", if name.is_empty() { "this computer" } else { name })
}

/// A sign-in waiting for the browser.
struct Pending {
    id: u64,
    site: reqwest::Url,
    listener: TcpListener,
    redirect: String,
    state: String,
    verifier: String,
}
static PENDING: Mutex<Option<Pending>> = Mutex::new(None);
/// Bumped to stop a sign-in that is waiting (Cancel, or a new sign-in).
static CURRENT: AtomicU64 = AtomicU64::new(0);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignInStart {
    url: String,
}

fn start(site: &str, device: Option<String>) -> Result<(Pending, String), String> {
    let site = team_site(site)?;
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| format!("Could not listen for the sign-in: {e}"))?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let redirect = format!("http://127.0.0.1:{port}/callback");
    let state = random(24)?;
    let verifier = random(48)?;
    let mut url = site.join("/connect/mayhem").map_err(|e| e.to_string())?;
    let device = device.filter(|d| !d.trim().is_empty()).unwrap_or_else(computer_name);
    url.query_pairs_mut()
        .append_pair("client", "mayhem")
        .append_pair("state", &state)
        .append_pair("code_challenge", &challenge(&verifier))
        .append_pair("code_challenge_method", "S256")
        .append_pair("redirect_uri", &redirect)
        .append_pair("device", &device);
    let id = CURRENT.fetch_add(1, Ordering::SeqCst) + 1;
    Ok((Pending { id, site, listener, redirect, state, verifier }, url.to_string()))
}

/// Start signing in: returns the team-site page to open in the browser.
#[tauri::command]
pub async fn team_sign_in_start(site: String, device: Option<String>) -> Result<SignInStart, String> {
    let (pending, url) = start(&site, device)?;
    *PENDING.lock().map_err(|e| e.to_string())? = Some(pending);
    Ok(SignInStart { url })
}

/// Stop a sign-in that is waiting for the browser.
#[tauri::command]
pub fn team_sign_in_cancel() {
    CURRENT.fetch_add(1, Ordering::SeqCst);
    if let Ok(mut pending) = PENDING.lock() {
        *pending = None;
    }
}

/// What the browser brought back to the loopback port.
#[derive(Debug, PartialEq)]
enum Callback {
    Code(String),
    Denied,
    /// Not our callback (a favicon request, a wrong state): answer and keep waiting.
    Ignore,
}

/// Parse one HTTP request line, e.g. `GET /callback?code=…&state=… HTTP/1.1`.
fn callback(request: &str, state: &str) -> Callback {
    let Some(target) = request.lines().next().and_then(|line| {
        let mut parts = line.split(' ');
        (parts.next() == Some("GET")).then(|| parts.next()).flatten()
    }) else {
        return Callback::Ignore;
    };
    let Ok(url) = reqwest::Url::parse(&format!("http://127.0.0.1{target}")) else { return Callback::Ignore };
    if url.path() != "/callback" {
        return Callback::Ignore;
    }
    let query = |key: &str| url.query_pairs().find(|(k, _)| k == key).map(|(_, v)| v.into_owned());
    if query("state").as_deref() != Some(state) {
        return Callback::Ignore;
    }
    match (query("code"), query("error")) {
        (Some(code), None) if !code.is_empty() && code.len() <= 200 => Callback::Code(code),
        _ => Callback::Denied,
    }
}

fn respond(mut stream: &TcpStream, status: &str, title: &str, message: &str) {
    let body = format!(
        "<!doctype html><meta charset=utf-8><meta name=viewport content=\"width=device-width\"><title>{title}</title>\
         <body style=\"font:16px system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;line-height:1.5\">\
         <h1 style=\"font-size:1.4rem\">{title}</h1><p>{message}</p></body>"
    );
    let _ = write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.flush();
}

/// Read one request's head (at most 8 KB, a couple of seconds).
fn read_request(stream: &mut TcpStream) -> String {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 1024];
    while buffer.len() < 8192 && !buffer.windows(4).any(|w| w == b"\r\n\r\n") {
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(n) => buffer.extend_from_slice(&chunk[..n]),
        }
    }
    String::from_utf8_lossy(&buffer).into_owned()
}

#[derive(Deserialize)]
struct Grant {
    token: String,
    device: GrantDevice,
    #[serde(default)]
    account: Option<GrantAccount>,
    #[serde(default)]
    team: Option<String>,
}
#[derive(Deserialize)]
struct GrantDevice {
    name: String,
}
#[derive(Deserialize)]
struct GrantAccount {
    name: String,
    email: String,
}
#[derive(Deserialize)]
struct Refusal {
    #[serde(default)]
    message: Option<String>,
    #[serde(default)]
    error: Option<String>,
}

fn exchange(site: &reqwest::Url, code: &str, verifier: &str, redirect: &str) -> Result<Stored, String> {
    let endpoint = site.join("/api/robot-logs/token").map_err(|e| e.to_string())?;
    let response = team_client(30)?
        .post(endpoint)
        .json(&serde_json::json!({ "grantType": "authorization_code", "code": code, "codeVerifier": verifier, "redirectUri": redirect }))
        .send()
        .map_err(|_| "Could not reach the team website to finish signing in.")?;
    if !response.status().is_success() {
        let status = response.status().as_u16();
        let refusal: Option<Refusal> = response.json().ok();
        return Err(refusal
            .and_then(|r| r.message.or(r.error))
            .map(|m| format!("The team website refused the sign-in: {m}"))
            .unwrap_or_else(|| format!("The team website refused the sign-in ({status}). Try again.")));
    }
    let grant: Grant = response.json().map_err(|_| "Invalid response from the team website.")?;
    let account = grant.account.unwrap_or(GrantAccount { name: String::new(), email: String::new() });
    Ok(Stored {
        token: grant.token,
        account: Account {
            site: site.origin().ascii_serialization(),
            device: grant.device.name,
            name: account.name,
            email: account.email,
            team: grant.team.unwrap_or_else(|| "3256".into()),
            method: "sign-in".into(),
        },
    })
}

/// Wait for the browser to come back to the loopback port, then trade the code for a token.
fn finish(pending: Pending, deadline: Instant, path: &Path) -> Result<Account, String> {
    loop {
        if CURRENT.load(Ordering::SeqCst) != pending.id {
            return Err("Sign-in cancelled.".into());
        }
        if Instant::now() >= deadline {
            return Err("Sign-in timed out. Choose Sign in with 3256 Tools to try again.".into());
        }
        let mut stream = match pending.listener.accept() {
            Ok((stream, _)) => stream,
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(100));
                continue;
            }
            Err(e) => return Err(format!("Sign-in listener failed: {e}")),
        };
        match callback(&read_request(&mut stream), &pending.state) {
            Callback::Ignore => respond(&stream, "404 Not Found", "Not found", "This address only finishes a Mayhem sign-in."),
            Callback::Denied => {
                respond(&stream, "200 OK", "Sign-in cancelled", "Mayhem was not connected. You can close this tab.");
                return Err("Sign-in was cancelled on the team website.".into());
            }
            Callback::Code(code) => {
                let result = exchange(&pending.site, &code, &pending.verifier, &pending.redirect)
                    .and_then(|stored| write_stored(path, &stored).map(|_| stored.account));
                match &result {
                    Ok(account) => respond(
                        &stream,
                        "200 OK",
                        "Mayhem is signed in",
                        &format!(
                            "{} can now read and upload robot logs for team {}. You can close this tab and return to Mayhem.",
                            html_escape(&account.device),
                            html_escape(&account.team)
                        ),
                    ),
                    Err(e) => respond(&stream, "200 OK", "Sign-in failed", &html_escape(e)),
                }
                return result;
            }
        }
    }
}

fn html_escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// Finish the sign-in started by `team_sign_in_start`, once the teammate approves in the browser.
#[tauri::command]
pub async fn team_sign_in_finish(app: tauri::AppHandle) -> Result<Account, String> {
    let pending = PENDING
        .lock()
        .map_err(|e| e.to_string())?
        .take()
        .ok_or("Choose Sign in with 3256 Tools first.")?;
    let path = account_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || finish(pending, Instant::now() + SIGN_IN_WAIT, &path))
        .await
        .map_err(|e| e.to_string())?
}

/// Who this computer is signed in to `site` as, if anyone.
#[tauri::command]
pub async fn team_account(app: tauri::AppHandle, site: String) -> Result<Option<Account>, String> {
    let path = account_path(&app)?;
    let origin = origin(&site)?;
    Ok(read_stored(&path).map(|s| s.account).filter(|a| a.site == origin))
}

#[derive(Deserialize)]
struct Session {
    device: GrantDevice,
    #[serde(default)]
    account: Option<GrantAccount>,
    #[serde(default)]
    team: Option<String>,
}

/// Advanced: use a device token created on the site (robots, CI, or a site without sign-in).
/// It is checked with the site, then kept like a sign-in.
#[tauri::command]
pub async fn team_use_token(app: tauri::AppHandle, site: String, token: String) -> Result<Account, String> {
    let path = account_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let site = team_site(&site)?;
        let token = token.trim().to_string();
        if !token.starts_with("mhm_") {
            return Err("Device tokens start with mhm_. Create one on the team site's Logs › Connect Mayhem.".into());
        }
        let response = team_client(30)?
            .get(site.join("/api/robot-logs/session").map_err(|e| e.to_string())?)
            .bearer_auth(&token)
            .send()
            .map_err(|_| "Could not reach the team website.")?;
        let status = response.status();
        // Sites from before sign-in have no session route; the token is then checked on first use.
        let session: Option<Session> = if status == reqwest::StatusCode::NOT_FOUND {
            None
        } else if status.is_success() {
            Some(response.json().map_err(|_| "Invalid response from the team website.")?)
        } else {
            return Err("The team website refused this device token. Check it hasn't been revoked.".into());
        };
        let account = session.as_ref().and_then(|s| s.account.as_ref());
        let stored = Stored {
            token,
            account: Account {
                site: site.origin().ascii_serialization(),
                device: session.as_ref().map_or_else(|| "Device token".into(), |s| s.device.name.clone()),
                name: account.map_or_else(String::new, |a| a.name.clone()),
                email: account.map_or_else(String::new, |a| a.email.clone()),
                team: session.and_then(|s| s.team).unwrap_or_else(|| "3256".into()),
                method: "token".into(),
            },
        };
        write_stored(&path, &stored)?;
        Ok(stored.account)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Sign out: revoke this computer's token on the site (best effort) and forget it here.
#[tauri::command]
pub async fn team_sign_out(app: tauri::AppHandle) -> Result<(), String> {
    let path = account_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(stored) = read_stored(&path) {
            if let Ok(site) = team_site(&stored.account.site) {
                if let (Ok(endpoint), Ok(client)) = (site.join("/api/robot-logs/session"), team_client(15)) {
                    let _ = client.delete(endpoint).bearer_auth(&stored.token).send();
                }
            }
        }
        match fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("Could not remove the sign-in from this computer: {e}")),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// A unique number for test folders.
#[cfg(test)]
fn stamp() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
}

#[cfg(test)]
mod tests {
    use super::*;
    /// Starting a sign-in cancels the one before it, so these tests take turns.
    static TURN: Mutex<()> = Mutex::new(());

    #[test]
    fn pkce_challenge_is_unpadded_base64url_sha256() {
        // S256 = unpadded base64url(SHA-256(verifier)); the team site's test checks the same pair.
        assert_eq!(
            challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r2wlZtE5WFFPGk"),
            "-il2H7gJJZHEmWvRTRAe3jv72DGEdp-447n8xllGyLs"
        );
        assert_eq!(base64url(b"f"), "Zg");
        assert_eq!(base64url(b"fo"), "Zm8");
        assert_eq!(base64url(b"foo"), "Zm9v");
        assert_eq!(base64url(&[0xfb, 0xff]), "-_8");
        let a = random(48).unwrap();
        assert_eq!(a.len(), 64);
        assert_ne!(a, random(48).unwrap());
    }

    #[test]
    fn sign_in_url_and_callback_checks() {
        let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        let (pending, url) = start("https://tools.example", Some("Pit laptop".into())).unwrap();
        let url = reqwest::Url::parse(&url).unwrap();
        assert_eq!(url.path(), "/connect/mayhem");
        let q = |k: &str| url.query_pairs().find(|(key, _)| key == k).unwrap().1.into_owned();
        assert_eq!(q("code_challenge"), challenge(&pending.verifier));
        assert_eq!(q("code_challenge_method"), "S256");
        assert_eq!(q("state"), pending.state);
        assert_eq!(q("device"), "Pit laptop");
        let port = pending.listener.local_addr().unwrap().port();
        assert_eq!(q("redirect_uri"), format!("http://127.0.0.1:{port}/callback"));
        assert!(pending.listener.local_addr().unwrap().ip().is_loopback());
        assert!(start("http://tools.example", None).is_err(), "HTTPS only");

        let state = &pending.state;
        assert_eq!(callback(&format!("GET /callback?code=abc&state={state} HTTP/1.1\r\n"), state), Callback::Code("abc".into()));
        assert_eq!(callback(&format!("GET /callback?error=access_denied&state={state} HTTP/1.1\r\n"), state), Callback::Denied);
        assert_eq!(callback("GET /callback?code=abc&state=forged HTTP/1.1\r\n", state), Callback::Ignore);
        assert_eq!(callback(&format!("GET /favicon.ico?state={state} HTTP/1.1\r\n"), state), Callback::Ignore);
        assert_eq!(callback(&format!("POST /callback?code=abc&state={state} HTTP/1.1\r\n"), state), Callback::Ignore);
    }

    #[test]
    fn loopback_ignores_strangers_and_stops_on_cancel() {
        let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        let (pending, _) = start("https://tools.example", Some("x".into())).unwrap();
        let port = pending.listener.local_addr().unwrap().port();
        let state = pending.state.clone();
        let path = std::env::temp_dir().join(format!("mayhem-account-{}", stamp())).join(ACCOUNT_FILE);
        let id = pending.id;
        let client = std::thread::spawn(move || {
            // A stray request is answered 404 and doesn't end the sign-in; then the user cancels on the site.
            let get = |target: &str| {
                let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
                write!(s, "GET {target} HTTP/1.1\r\nHost: x\r\n\r\n").unwrap();
                let mut reply = String::new();
                let _ = s.read_to_string(&mut reply);
                reply
            };
            let stray = get("/callback?code=abc&state=forged");
            let denied = get(&format!("/callback?error=access_denied&state={state}"));
            (stray, denied)
        });
        let err = finish(pending, Instant::now() + Duration::from_secs(10), &path).unwrap_err();
        let (stray, denied) = client.join().unwrap();
        assert!(stray.starts_with("HTTP/1.1 404"), "{stray}");
        assert!(denied.contains("Sign-in cancelled"), "{denied}");
        assert!(err.contains("cancelled"), "{err}");
        assert!(!path.exists(), "nothing is stored without a token");
        // Cancel from Mayhem stops a waiting sign-in.
        let (pending, _) = start("https://tools.example", Some("x".into())).unwrap();
        assert_ne!(pending.id, id);
        team_sign_in_cancel();
        assert!(finish(pending, Instant::now() + Duration::from_secs(10), &path).unwrap_err().contains("cancelled"));
    }

    #[test]
    fn the_account_file_is_private_and_holds_the_token() {
        let dir = std::env::temp_dir().join(format!("mayhem-account-{}", stamp()));
        let path = dir.join(ACCOUNT_FILE);
        let account = Account {
            site: "https://tools.example".into(),
            device: "Mayhem on Pit laptop".into(),
            name: "Sam".into(),
            email: "sam@example.com".into(),
            team: "3256".into(),
            method: "sign-in".into(),
        };
        write_stored(&path, &Stored { account: account.clone(), token: "mhm_secret".into() }).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
        let stored = read_stored(&path).unwrap();
        assert_eq!(stored.token, "mhm_secret");
        assert_eq!(stored.account, account);
        assert!(!serde_json::to_string(&account).unwrap().contains("mhm_"), "the UI's view has no token");
        assert_eq!(origin("https://tools.example/logs/").unwrap(), "https://tools.example");
        let _ = fs::remove_dir_all(dir);
    }
}
