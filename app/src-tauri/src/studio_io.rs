//! Studio's file and network helpers on the desktop: saving an export where the person chose in the save
//! dialog, and reaching a robot's Phoenix 6 diagnostics server (port 1250), which sends no CORS headers, so
//! the webview can't fetch it itself.

use std::fs;
use std::time::Duration;

/// Export formats Studio writes.
const SAVE_EXTENSIONS: [&str; 6] = ["csv", "wpilog", "mcap", "txt", "json", "log"];
const MAX_SAVE: usize = 2 * 1024 * 1024 * 1024 - 1;

/// Splits a save request's raw body: u32 (LE) path length, the path (UTF-8), then the file's bytes.
fn split_save(body: &[u8]) -> Result<(String, &[u8]), String> {
    if body.len() < 4 {
        return Err("Nothing to save.".into());
    }
    let len = u32::from_le_bytes([body[0], body[1], body[2], body[3]]) as usize;
    if body.len() < 4 + len || len == 0 {
        return Err("The save request has no file name.".into());
    }
    let path = std::str::from_utf8(&body[4..4 + len]).map_err(|_| "The file name is not valid text.")?.to_string();
    let lower = path.to_lowercase();
    if !SAVE_EXTENSIONS.iter().any(|e| lower.ends_with(&format!(".{e}"))) {
        return Err(format!("Studio saves exports as {} files.", SAVE_EXTENSIONS.join(", .")));
    }
    let data = &body[4 + len..];
    if data.len() > MAX_SAVE {
        return Err("The export is larger than 2 GB.".into());
    }
    Ok((path, data))
}

/// Saves an export (raw body: see split_save) at the path the save dialog returned.
#[tauri::command]
pub async fn studio_save_file(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let body = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => bytes.clone(),
        tauri::ipc::InvokeBody::Json(_) => return Err("Send the export's bytes.".into()),
    };
    tauri::async_runtime::spawn_blocking(move || {
        let (path, data) = split_save(&body)?;
        fs::write(&path, data).map_err(|e| format!("Could not save {path}: {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The diagnostics server's URL for a robot address (host or host:port; port 1250 unless given) and a
/// query (`action=getdevices`, …). Only the diagnostics API's own actions are allowed.
fn phoenix_url(address: &str, query: &str) -> Result<String, String> {
    let address = address.trim();
    if address.is_empty() || address.contains('/') || address.contains('@') || address.contains(' ') {
        return Err("That is not a robot address.".into());
    }
    if !(query.starts_with("action=getdevices") || query.starts_with("action=getsignals&") || query.starts_with("action=plotpro&")) || query.contains('#') {
        return Err("Studio only asks the diagnostics server for devices, signals and plot data.".into());
    }
    let has_port = address.rsplit_once(':').map(|(_, p)| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit())).unwrap_or(false);
    let host = if has_port { address.to_string() } else { format!("{address}:1250") };
    Ok(format!("http://{host}/?{query}"))
}

/// One request to a Phoenix 6 diagnostics server; returns its JSON text.
#[tauri::command]
pub async fn phoenix_request(address: String, query: String, timeout_ms: Option<u64>) -> Result<String, String> {
    let url = phoenix_url(&address, &query)?;
    let timeout = Duration::from_millis(timeout_ms.unwrap_or(3000).clamp(20, 10_000));
    tauri::async_runtime::spawn_blocking(move || {
        let client = reqwest::blocking::Client::builder().timeout(timeout).build().map_err(|e| e.to_string())?;
        let response = client.get(&url).send().map_err(|_| format!("No Phoenix diagnostics server answered at {address}."))?;
        if !response.status().is_success() {
            return Err(format!("The diagnostics server answered {}.", response.status()));
        }
        response.text().map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body(path: &str, data: &[u8]) -> Vec<u8> {
        let mut out = (path.len() as u32).to_le_bytes().to_vec();
        out.extend_from_slice(path.as_bytes());
        out.extend_from_slice(data);
        out
    }

    #[test]
    fn splits_a_save_request() {
        let b = body("/tmp/out.csv", b"Timestamp,Key,Value\n");
        let (path, data) = split_save(&b).unwrap();
        assert_eq!(path, "/tmp/out.csv");
        assert_eq!(data, b"Timestamp,Key,Value\n");
    }

    #[test]
    fn refuses_other_file_kinds_and_short_bodies() {
        assert!(split_save(&body("/tmp/evil.sh", b"x")).is_err());
        assert!(split_save(&[1, 0]).is_err());
        assert!(split_save(&[200, 0, 0, 0, b'a']).is_err());
        assert!(split_save(&body("/tmp/x.MCAP", b"")).is_ok());
    }

    #[test]
    fn builds_diagnostics_urls_on_port_1250_unless_given() {
        assert_eq!(phoenix_url("10.32.56.2", "action=getdevices").unwrap(), "http://10.32.56.2:1250/?action=getdevices");
        assert_eq!(phoenix_url("127.0.0.1:5999", "action=plotpro&id=1").unwrap(), "http://127.0.0.1:5999/?action=plotpro&id=1");
        assert!(phoenix_url("evil.com/x", "action=getdevices").is_err());
        assert!(phoenix_url("10.0.0.2", "action=reboot").is_err());
        assert!(phoenix_url("user@host", "action=getdevices").is_err());
    }
}
