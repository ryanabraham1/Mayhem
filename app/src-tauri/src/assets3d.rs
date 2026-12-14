//! 3D fields and robots: the models AdvantageScope keeps (its userAssets and autoAssets folders),
//! the ones Mayhem downloaded from AdvantageScope's asset releases into its own folder (for people
//! without AdvantageScope), read-only, and saving a recorded replay video.
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{Emitter, Manager};

/// Where AdvantageScope downloads its field and robot models from (its src/main/github.ts).
const ASSETS_RELEASE: &str = "https://api.github.com/repos/Mechanical-Advantage/AdvantageScopeAssets/releases/tags/default-assets-v2";
/// A downloaded asset zip: the biggest default asset is ~18 MB.
const MAX_ZIP: u64 = 96 * 1024 * 1024;
/// All of one asset's files, unpacked: the 2026 field's model is ~18 MB.
const MAX_UNPACKED: u64 = 320 * 1024 * 1024;

fn ascope_roots() -> Vec<PathBuf> {
    let base = if cfg!(target_os = "macos") {
        std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Application Support/AdvantageScope"))
    } else if cfg!(target_os = "windows") {
        std::env::var_os("APPDATA").map(|a| PathBuf::from(a).join("AdvantageScope"))
    } else {
        std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config/AdvantageScope"))
    };
    base.map(|b| vec![b.join("userAssets"), b.join("autoAssets")]).unwrap_or_default()
}

/// Mayhem's own copy of AdvantageScope's assets (what the Download button fetched).
fn mayhem_assets(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("advantagescope-assets"))
}

fn roots(app: &tauri::AppHandle) -> Vec<PathBuf> {
    let mut all = ascope_roots();
    if let Ok(dir) = mayhem_assets(app) {
        all.push(dir);
    }
    all
}

#[derive(Serialize)]
pub struct Asset {
    /// "robot" or "field".
    kind: String,
    name: String,
    dir: String,
    /// From AdvantageScope's userAssets: the team's own model (its robot CAD), not a stock one.
    user: bool,
    /// config.json text.
    config: String,
    /// model.glb, model_0.glb, … present in the folder.
    models: Vec<String>,
}

fn read_asset(dir: &Path, user: bool) -> Option<Asset> {
    let name = dir.file_name()?.to_string_lossy().to_string();
    let kind = if name.starts_with("Robot_") { "robot" } else if name.starts_with("Field3d_") { "field" } else { return None };
    let config = fs::read_to_string(dir.join("config.json")).ok()?;
    let mut models: Vec<String> = fs::read_dir(dir)
        .map(|it| it.flatten().map(|e| e.file_name().to_string_lossy().to_string()).filter(|n| n.starts_with("model") && n.ends_with(".glb")).collect())
        .unwrap_or_default();
    models.sort();
    Some(Asset { kind: kind.into(), name, dir: dir.display().to_string(), user, config, models })
}

#[tauri::command]
pub async fn ascope_assets(app: tauri::AppHandle) -> Result<Vec<Asset>, String> {
    let roots = roots(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let mut out = Vec::new();
        for root in roots {
            let user = root.ends_with("userAssets");
            let Ok(entries) = fs::read_dir(&root) else { continue };
            for entry in entries.flatten() {
                // Half-finished downloads and saves (Name_download…, Name_saving…, Name_old…) are not assets.
                if is_partial(&entry.file_name().to_string_lossy()) {
                    continue;
                }
                out.extend(read_asset(&entry.path(), user));
            }
        }
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// One model file from an AdvantageScope asset folder.
#[tauri::command]
pub async fn ascope_model(app: tauri::AppHandle, path: String) -> Result<tauri::ipc::Response, String> {
    let roots = roots(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let path = fs::canonicalize(&path).map_err(|e| e.to_string())?;
        let allowed = roots.iter().filter_map(|r| fs::canonicalize(r).ok()).any(|r| path.starts_with(r));
        if !allowed || path.extension().map_or(true, |e| e != "glb") {
            return Err("Only AdvantageScope model files can be read.".into());
        }
        fs::read(path).map(tauri::ipc::Response::new).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// A field or robot model AdvantageScope's asset release offers.
#[derive(Serialize, Debug, PartialEq)]
pub struct Downloadable {
    /// The asset folder's name, e.g. Field3d_2026FRCFieldV2.
    name: String,
    /// Size of the download (the zip), bytes.
    size: u64,
}

#[derive(Deserialize)]
struct ReleaseAsset {
    name: String,
    size: u64,
    browser_download_url: String,
}
#[derive(Deserialize)]
struct Release {
    assets: Vec<ReleaseAsset>,
}

/// Field3d_… and Robot_… folder names: letters and digits after the prefix, nothing a path could use.
fn valid_asset_name(name: &str) -> bool {
    let rest = name.strip_prefix("Field3d_").or_else(|| name.strip_prefix("Robot_"));
    rest.is_some_and(|r| !r.is_empty() && r.len() <= 80 && r.bytes().all(|b| b.is_ascii_alphanumeric()))
}

/// The release's 3D models that are safe to fetch: known names, a GitHub https link, a sane size.
fn downloadable(release: &Release) -> Vec<(Downloadable, String)> {
    release
        .assets
        .iter()
        .filter_map(|a| {
            let name = a.name.strip_suffix(".zip")?;
            let url = reqwest::Url::parse(&a.browser_download_url).ok()?;
            (valid_asset_name(name) && a.size <= MAX_ZIP && url.scheme() == "https" && url.host_str() == Some("github.com"))
                .then(|| (Downloadable { name: name.into(), size: a.size }, a.browser_download_url.clone()))
        })
        .collect()
}

fn github_client(timeout: u64) -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .user_agent("Mayhem")
        .timeout(Duration::from_secs(timeout))
        // GitHub sends release downloads on to its file host; never to plain http.
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() > 5 || attempt.url().scheme() != "https" {
                attempt.error("refused redirect")
            } else {
                attempt.follow()
            }
        }))
        .https_only(true)
        .build()
        .map_err(|_| "Could not start a connection to GitHub.".into())
}

fn release() -> Result<Release, String> {
    let offline = "Could not reach GitHub to get the 3D models. Check the internet connection and try again.";
    let response = github_client(20)?.get(ASSETS_RELEASE).header("Accept", "application/vnd.github+json").send().map_err(|_| offline)?;
    if !response.status().is_success() {
        return Err(format!("GitHub did not list the 3D models ({}). Try again later.", response.status().as_u16()));
    }
    response.json::<Release>().map_err(|_| "GitHub sent an unexpected asset list.".into())
}

/// The field and robot models that can be downloaded (from AdvantageScope's asset release).
#[tauri::command]
pub async fn ascope_downloads() -> Result<Vec<Downloadable>, String> {
    tauri::async_runtime::spawn_blocking(|| Ok(downloadable(&release()?).into_iter().map(|(d, _)| d).collect()))
        .await
        .map_err(|e| e.to_string())?
}

/// Unpacks an asset zip's config.json and model*.glb files (nothing else, no folders) into `dir`.
fn unpack(zip: &[u8], dir: &Path) -> Result<(), String> {
    let bad = "The downloaded 3D model is damaged. Try again.";
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(zip)).map_err(|_| bad)?;
    let mut total = 0u64;
    let mut found_config = false;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    for i in 0..archive.len() {
        let mut file = archive.by_index(i).map_err(|_| bad)?;
        let name = file.name().to_string();
        let model = name.starts_with("model") && name.ends_with(".glb") && name[5..name.len() - 4].chars().all(|c| c == '_' || c.is_ascii_digit());
        if !file.is_file() || !(name == "config.json" || model) {
            continue;
        }
        let mut bytes = Vec::new();
        // Read at most what is left of the budget (+1 to notice going over), whatever the header claims.
        (&mut file).take(MAX_UNPACKED - total + 1).read_to_end(&mut bytes).map_err(|_| bad)?;
        total += bytes.len() as u64;
        if total > MAX_UNPACKED {
            return Err("The downloaded 3D model is too big.".into());
        }
        found_config |= name == "config.json";
        fs::write(dir.join(&name), bytes).map_err(|e| e.to_string())?;
    }
    if !found_config {
        return Err(bad.into());
    }
    Ok(())
}

fn is_partial(name: &str) -> bool {
    name.contains("_download")
}

#[derive(Serialize, Clone)]
struct Progress {
    name: String,
    received: u64,
    total: u64,
}

/// Downloads one field or robot model from AdvantageScope's asset release into Mayhem's folder,
/// reporting progress as `ascope-download` events. Already there: returns it without downloading.
#[tauri::command]
pub async fn ascope_download(app: tauri::AppHandle, name: String) -> Result<Asset, String> {
    if !valid_asset_name(&name) {
        return Err("Unknown 3D model.".into());
    }
    let root = mayhem_assets(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let target = root.join(&name);
        if let Some(asset) = read_asset(&target, false) {
            return Ok(asset);
        }
        let (info, url) = downloadable(&release()?).into_iter().find(|(d, _)| d.name == name).ok_or("That 3D model is no longer offered.")?;
        let failed = "The download stopped. Check the internet connection and try again.";
        let mut response = github_client(600)?.get(url).send().map_err(|_| failed)?;
        if !response.status().is_success() {
            return Err(format!("GitHub refused the download ({}).", response.status().as_u16()));
        }
        let mut zip = Vec::with_capacity(info.size as usize);
        let mut chunk = vec![0u8; 256 * 1024];
        let mut last = 0u64;
        loop {
            let n = response.read(&mut chunk).map_err(|_| failed)?;
            if n == 0 {
                break;
            }
            zip.extend_from_slice(&chunk[..n]);
            if zip.len() as u64 > MAX_ZIP {
                return Err("The 3D model download is too big.".into());
            }
            let received = zip.len() as u64;
            if received - last >= 512 * 1024 {
                last = received;
                let _ = app.emit("ascope-download", Progress { name: name.clone(), received, total: info.size });
            }
        }
        // Unpack beside the target and rename, so a half-finished download is never read as an asset.
        let partial = root.join(format!("{name}_download{}", std::process::id()));
        let _ = fs::remove_dir_all(&partial);
        if let Err(e) = unpack(&zip, &partial) {
            let _ = fs::remove_dir_all(&partial);
            return Err(e);
        }
        if fs::rename(&partial, &target).is_err() {
            // Another download of the same model finished first.
            let _ = fs::remove_dir_all(&partial);
        }
        read_asset(&target, false).ok_or_else(|| "The downloaded 3D model could not be read.".into())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Saves a recorded replay where the person chose (a .webm from the save dialog).
#[tauri::command]
pub async fn save_replay_video(path: String, bytes: Vec<u8>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let lower = path.to_lowercase();
        if !(lower.ends_with(".webm") || lower.ends_with(".mp4")) || bytes.len() > 512 * 1024 * 1024 {
            return Err("Save the video as a .webm or .mp4 file.".into());
        }
        fs::write(&path, bytes).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn zip_of(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut out = std::io::Cursor::new(Vec::new());
        let mut w = zip::ZipWriter::new(&mut out);
        let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        for (name, bytes) in files {
            w.start_file(*name, opts).unwrap();
            w.write_all(bytes).unwrap();
        }
        w.finish().unwrap();
        out.into_inner()
    }

    #[test]
    fn asset_names_are_plain_folders() {
        assert!(valid_asset_name("Field3d_2026FRCFieldV2"));
        assert!(valid_asset_name("Robot_2026FRCKitBotV2"));
        for bad in ["Field3d_", "Field3d_../x", "Robot_a/b", "Joystick_PS4ControllerV3", "Field2d_2026FRCFieldV2", "Robot_x y"] {
            assert!(!valid_asset_name(bad), "{bad}");
        }
    }

    #[test]
    fn only_github_https_3d_models_are_offered() {
        let release: Release = serde_json::from_value(serde_json::json!({ "assets": [
            { "name": "Field3d_2026FRCFieldV2.zip", "size": 4872257, "browser_download_url": "https://github.com/M/A/releases/download/t/Field3d_2026FRCFieldV2.zip" },
            { "name": "Field2d_2026FRCFieldV2.zip", "size": 10, "browser_download_url": "https://github.com/M/A/releases/download/t/Field2d.zip" },
            { "name": "Robot_HugeV1.zip", "size": MAX_ZIP + 1, "browser_download_url": "https://github.com/M/A/releases/download/t/Robot_HugeV1.zip" },
            { "name": "Robot_PlainV1.zip", "size": 10, "browser_download_url": "http://github.com/M/A/releases/download/t/Robot_PlainV1.zip" },
            { "name": "Robot_ElsewhereV1.zip", "size": 10, "browser_download_url": "https://example.com/Robot_ElsewhereV1.zip" }
        ]}))
        .unwrap();
        let names: Vec<_> = downloadable(&release).into_iter().map(|(d, _)| d).collect();
        assert_eq!(names, vec![Downloadable { name: "Field3d_2026FRCFieldV2".into(), size: 4872257 }]);
    }

    #[test]
    fn unpacks_only_config_and_models() {
        let dir = std::env::temp_dir().join(format!("mayhem-assets3d-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let zip = zip_of(&[("config.json", b"{}"), ("model.glb", b"glb"), ("model_0.glb", b"part"), ("../evil.glb", b"x"), ("sub/model.glb", b"x"), ("notes.txt", b"x")]);
        unpack(&zip, &dir).unwrap();
        let mut names: Vec<_> = fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
        names.sort();
        assert_eq!(names, vec!["config.json", "model.glb", "model_0.glb"]);
        assert!(!dir.parent().unwrap().join("evil.glb").exists());
        let asset = read_asset(&dir, false);
        assert!(asset.is_none(), "folder name is not Field3d_/Robot_");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn refuses_a_zip_without_config_or_damaged() {
        let dir = std::env::temp_dir().join(format!("mayhem-assets3d-bad-{}", std::process::id()));
        assert!(unpack(&zip_of(&[("model.glb", b"glb")]), &dir).is_err());
        assert!(unpack(b"not a zip", &dir).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    /// Reaches the real GitHub release: `cargo test -- --ignored real_release`.
    #[test]
    #[ignore]
    fn real_release_lists_and_unpacks_the_2026_field() {
        let list = downloadable(&release().unwrap());
        let (field, url) = list.iter().find(|(d, _)| d.name.starts_with("Field3d_2026FRCField")).expect("2026 field offered");
        assert!(field.size > 1_000_000);
        let mut zip = Vec::new();
        github_client(600).unwrap().get(url).send().unwrap().read_to_end(&mut zip).unwrap();
        let dir = std::env::temp_dir().join(format!("mayhem-real-{}", std::process::id())).join(&field.name);
        unpack(&zip, &dir).unwrap();
        let asset = read_asset(&dir, false).unwrap();
        assert_eq!(asset.kind, "field");
        assert!(asset.models.contains(&"model.glb".to_string()));
        fs::remove_dir_all(dir.parent().unwrap()).unwrap();
    }
}
