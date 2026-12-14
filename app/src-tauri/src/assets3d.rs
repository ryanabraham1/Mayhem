//! 3D views: the robot and field models AdvantageScope keeps (its userAssets and autoAssets
//! folders), read-only; the season's field from AdvantageScope's asset release when this computer
//! has no copy; and saving a recorded replay video.
use serde::Serialize;
use std::{fs, io::Read, path::PathBuf, time::Duration};

/// Where Mayhem keeps the field models it downloaded itself (AdvantageScope's own folders are
/// only read).
fn downloaded() -> PathBuf {
    crate::review_sim::home().join(".mayhem/advantagescope-assets")
}

fn roots() -> Vec<PathBuf> {
    let base = if cfg!(target_os = "macos") {
        std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Application Support/AdvantageScope"))
    } else if cfg!(target_os = "windows") {
        std::env::var_os("APPDATA").map(|a| PathBuf::from(a).join("AdvantageScope"))
    } else {
        std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config/AdvantageScope"))
    };
    let mut out = base.map(|b| vec![b.join("userAssets"), b.join("autoAssets")]).unwrap_or_default();
    out.push(downloaded());
    out
}

/// Where a robot repo keeps its AdvantageScope robot model, committed with the code
/// (`tools/sim/advantagescope/Robot_<name>/`), so every computer with the code has it.
const REPO_ASSETS: &str = "tools/sim/advantagescope";

#[derive(Serialize)]
pub struct Asset {
    /// "robot" or "field".
    kind: String,
    name: String,
    dir: String,
    /// config.json text.
    config: String,
    /// model.glb, model_0.glb, … present in the folder.
    models: Vec<String>,
    /// From the robot repo itself: the team's own robot.
    team: bool,
}

fn list_assets(root: &std::path::Path, team: bool, out: &mut Vec<Asset>) {
    let Ok(entries) = fs::read_dir(root) else { return };
    for entry in entries.flatten() {
        let dir = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let kind = if name.starts_with("Robot_") { "robot" } else if name.starts_with("Field3d_") { "field" } else { continue };
        let Ok(config) = fs::read_to_string(dir.join("config.json")) else { continue };
        let mut models: Vec<String> = fs::read_dir(&dir)
            .map(|it| it.flatten().map(|e| e.file_name().to_string_lossy().to_string()).filter(|n| n.starts_with("model") && n.ends_with(".glb")).collect())
            .unwrap_or_default();
        models.sort();
        out.push(Asset { kind: kind.into(), name, dir: dir.display().to_string(), config, models, team });
    }
}

/// The 3D models on this computer: the robot repo's own (`repo`), then AdvantageScope's folders
/// and the fields Mayhem downloaded.
#[tauri::command]
pub async fn ascope_assets(repo: Option<String>) -> Result<Vec<Asset>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut out = Vec::new();
        if let Some(repo) = repo.filter(|r| !r.is_empty()) {
            list_assets(&PathBuf::from(repo).join(REPO_ASSETS), true, &mut out);
        }
        for root in roots() {
            list_assets(&root, false, &mut out);
        }
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// A model file Mayhem may read: in AdvantageScope's folders, or in a robot repo's
/// `tools/sim/advantagescope/<asset>/`.
fn model_allowed(path: &std::path::Path) -> bool {
    if path.extension().map_or(true, |e| e != "glb") {
        return false;
    }
    let in_repo = path.parent().and_then(|asset| asset.parent()).is_some_and(|root| root.ends_with(REPO_ASSETS));
    in_repo || roots().iter().filter_map(|r| fs::canonicalize(r).ok()).any(|r| path.starts_with(r))
}

/// One model file from an AdvantageScope asset folder.
#[tauri::command]
pub async fn ascope_model(path: String) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = fs::canonicalize(&path).map_err(|e| e.to_string())?;
        if !model_allowed(&path) {
            return Err("Only AdvantageScope model files can be read.".into());
        }
        fs::read(path).map(tauri::ipc::Response::new).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// AdvantageScope's published assets: one zip per asset (config.json and its model files).
const RELEASE: &str = "https://github.com/Mechanical-Advantage/AdvantageScopeAssets/releases/download/archive-v1/";
const MAX_ASSET_BYTES: usize = 256 * 1024 * 1024;

/// A field asset's name as AdvantageScope publishes it: `Field3d_2026FRCFieldV2`.
fn field_name_ok(name: &str) -> bool {
    name.len() < 80 && name.strip_prefix("Field3d_").is_some_and(|rest| !rest.is_empty() && rest.chars().all(|c| c.is_ascii_alphanumeric()))
}

fn has_field(name: &str) -> bool {
    roots().iter().any(|r| r.join(name).join("config.json").is_file() && r.join(name).join("model.glb").is_file())
}

/// The files in a zip archive (stored or deflated, no folders), by name. AdvantageScope's asset
/// zips are flat: config.json, model.glb, model_0.glb…
fn unzip(bytes: &[u8]) -> Result<Vec<(String, Vec<u8>)>, String> {
    let bad = || "The downloaded asset is not a valid zip file.".to_string();
    let u16_at = |at: usize| bytes.get(at..at + 2).map(|b| u16::from_le_bytes([b[0], b[1]]) as usize).ok_or_else(bad);
    let u32_at = |at: usize| bytes.get(at..at + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize).ok_or_else(bad);
    // The end-of-central-directory record: the last 22 bytes, before a comment of up to 64 kB.
    let end = (0..=bytes.len().saturating_sub(22)).rev().take(65_536 + 22).find(|&i| bytes[i..].starts_with(&[0x50, 0x4b, 0x05, 0x06])).ok_or_else(bad)?;
    let (count, mut at) = (u16_at(end + 10)?, u32_at(end + 16)?);
    let mut out = Vec::new();
    for _ in 0..count {
        if u32_at(at)? != 0x0201_4b50 {
            return Err(bad());
        }
        let (method, packed, size) = (u16_at(at + 10)?, u32_at(at + 20)?, u32_at(at + 24)?);
        let (name_len, extra_len, comment_len, local) = (u16_at(at + 28)?, u16_at(at + 30)?, u16_at(at + 32)?, u32_at(at + 42)?);
        let name = String::from_utf8(bytes.get(at + 46..at + 46 + name_len).ok_or_else(bad)?.to_vec()).map_err(|_| bad())?;
        at += 46 + name_len + extra_len + comment_len;
        if name.ends_with('/') {
            continue;
        }
        // Plain file names only: no folders, drive letters (`C:x`) or hidden files.
        if name.is_empty() || name.starts_with('.') || !name.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c)) {
            return Err(format!("The downloaded asset has an unexpected file: {name}"));
        }
        if u32_at(local)? != 0x0403_4b50 {
            return Err(bad());
        }
        let start = local + 30 + u16_at(local + 26)? + u16_at(local + 28)?;
        let data = bytes.get(start..start + packed).ok_or_else(bad)?;
        let file = match method {
            0 => data.to_vec(),
            8 => {
                let mut file = Vec::with_capacity(size);
                flate2::read::DeflateDecoder::new(data).take(MAX_ASSET_BYTES as u64).read_to_end(&mut file).map_err(|_| bad())?;
                file
            }
            _ => return Err(format!("The downloaded asset uses an unsupported compression ({method}).")),
        };
        if file.len() != size {
            return Err(bad());
        }
        out.push((name, file));
    }
    Ok(out)
}

/// Writes an asset's files as `<dir>/<name>/`, all at once (a half-written folder is never seen).
fn install(dir: &std::path::Path, name: &str, files: &[(String, Vec<u8>)]) -> Result<(), String> {
    if !files.iter().any(|(f, _)| f == "config.json") || !files.iter().any(|(f, _)| f == "model.glb") {
        return Err(format!("The downloaded {name} has no config.json or model.glb."));
    }
    let partial = dir.join(format!("{name}.partial"));
    let _ = fs::remove_dir_all(&partial);
    fs::create_dir_all(&partial).map_err(|e| e.to_string())?;
    for (file, bytes) in files {
        fs::write(partial.join(file), bytes).map_err(|e| e.to_string())?;
    }
    let target = dir.join(name);
    let _ = fs::remove_dir_all(&target);
    fs::rename(&partial, &target).map_err(|e| e.to_string())
}

/// Gets a season's field model (e.g. `Field3d_2026FRCFieldV2`) from AdvantageScope's asset
/// release, the way AdvantageScope itself does, unless this computer already has it.
#[tauri::command]
pub async fn ascope_fetch_field(name: String) -> Result<(), String> {
    if !field_name_ok(&name) {
        return Err(format!("{name} is not an AdvantageScope field asset."));
    }
    tauri::async_runtime::spawn_blocking(move || {
        if has_field(&name) {
            return Ok(());
        }
        let client = reqwest::blocking::Client::builder().timeout(Duration::from_secs(600)).user_agent("Mayhem").build().map_err(|e| e.to_string())?;
        let reply = client.get(format!("{RELEASE}{name}.zip")).send().map_err(|e| format!("Could not download the field model ({name}): {e}"))?;
        if !reply.status().is_success() {
            return Err(format!("Could not download the field model ({name}): HTTP {}", reply.status().as_u16()));
        }
        let mut bytes = Vec::new();
        reply.take(MAX_ASSET_BYTES as u64 + 1).read_to_end(&mut bytes).map_err(|e| format!("Could not download the field model ({name}): {e}"))?;
        if bytes.len() > MAX_ASSET_BYTES {
            return Err(format!("The field model ({name}) is larger than expected."));
        }
        install(&downloaded(), &name, &unzip(&bytes)?)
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

    /// A zip with the given files, the first stored and the rest deflated.
    fn zip(files: &[(&str, &[u8])]) -> Vec<u8> {
        let (mut out, mut central) = (Vec::new(), Vec::new());
        for (i, (name, data)) in files.iter().enumerate() {
            let (method, packed) = if i == 0 {
                (0u16, data.to_vec())
            } else {
                let mut e = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
                e.write_all(data).unwrap();
                (8, e.finish().unwrap())
            };
            let local = out.len() as u32;
            out.extend(0x0403_4b50u32.to_le_bytes());
            out.extend([20, 0, 0, 0]);
            out.extend(method.to_le_bytes());
            out.extend([0; 8]); // time, date, crc
            out.extend((packed.len() as u32).to_le_bytes());
            out.extend((data.len() as u32).to_le_bytes());
            out.extend((name.len() as u16).to_le_bytes());
            out.extend([0, 0]);
            out.extend(name.as_bytes());
            out.extend(&packed);
            central.extend(0x0201_4b50u32.to_le_bytes());
            central.extend([20, 0, 20, 0, 0, 0]);
            central.extend(method.to_le_bytes());
            central.extend([0; 8]);
            central.extend((packed.len() as u32).to_le_bytes());
            central.extend((data.len() as u32).to_le_bytes());
            central.extend((name.len() as u16).to_le_bytes());
            central.extend([0; 12]); // extra, comment, disk, attributes
            central.extend(local.to_le_bytes());
            central.extend(name.as_bytes());
        }
        let at = out.len() as u32;
        out.extend(&central);
        out.extend(0x0605_4b50u32.to_le_bytes());
        out.extend([0, 0, 0, 0]);
        out.extend((files.len() as u16).to_le_bytes());
        out.extend((files.len() as u16).to_le_bytes());
        out.extend((central.len() as u32).to_le_bytes());
        out.extend(at.to_le_bytes());
        out.extend([0, 0]);
        out
    }

    #[test]
    fn unzip_reads_stored_and_deflated_files() {
        let glb = vec![7u8; 5000];
        let files = unzip(&zip(&[("config.json", b"{}"), ("model.glb", &glb)])).unwrap();
        assert_eq!(files, vec![("config.json".to_string(), b"{}".to_vec()), ("model.glb".to_string(), glb)]);
    }

    #[test]
    fn unzip_refuses_paths_and_junk() {
        assert!(unzip(&zip(&[("config.json", b"{}"), ("../evil.glb", b"x")])).unwrap_err().contains("unexpected file"));
        assert!(unzip(&zip(&[("config.json", b"{}"), ("C:evil.glb", b"x")])).unwrap_err().contains("unexpected file"));
        assert!(unzip(b"not a zip at all, just some bytes").is_err());
    }

    #[test]
    fn install_writes_the_whole_asset_or_nothing() {
        let dir = std::env::temp_dir().join(format!("mayhem-asset-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        assert!(install(&dir, "Field3d_TestV1", &[("config.json".into(), b"{}".to_vec())]).is_err());
        assert!(!dir.join("Field3d_TestV1").exists());
        install(&dir, "Field3d_TestV1", &[("config.json".into(), b"{}".to_vec()), ("model.glb".into(), vec![1, 2])]).unwrap();
        assert_eq!(fs::read(dir.join("Field3d_TestV1/model.glb")).unwrap(), vec![1, 2]);
        assert!(!dir.join("Field3d_TestV1.partial").exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn repo_models_are_listed_as_the_teams_and_readable() {
        let repo = std::env::temp_dir().join(format!("mayhem-repo-asset-{}", std::process::id()));
        let _ = fs::remove_dir_all(&repo);
        let robot = repo.join(REPO_ASSETS).join("Robot_Test");
        fs::create_dir_all(&robot).unwrap();
        fs::write(robot.join("config.json"), "{}").unwrap();
        fs::write(robot.join("model.glb"), [1]).unwrap();
        fs::write(robot.join("model_0.glb"), [2]).unwrap();
        fs::write(repo.join("secret.glb"), [3]).unwrap();
        let mut out = Vec::new();
        list_assets(&repo.join(REPO_ASSETS), true, &mut out);
        assert_eq!(out.len(), 1);
        assert!(out[0].team && out[0].kind == "robot" && out[0].models == ["model.glb", "model_0.glb"]);
        let canon = |p: PathBuf| fs::canonicalize(p).unwrap();
        assert!(model_allowed(&canon(robot.join("model_0.glb"))));
        assert!(!model_allowed(&canon(repo.join("secret.glb"))));
        assert!(!model_allowed(&canon(robot.join("config.json"))));
        fs::remove_dir_all(&repo).unwrap();
    }

    #[test]
    fn only_field_asset_names_are_fetched() {
        assert!(field_name_ok("Field3d_2026FRCFieldV2"));
        assert!(!field_name_ok("Robot_Manta"));
        assert!(!field_name_ok("Field3d_../../x"));
        assert!(!field_name_ok("Field3d_"));
    }
}
