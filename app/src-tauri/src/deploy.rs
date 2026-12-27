//! What's on the robot now: the build stamp the robot code deploys (deploy/mayhem-build.json), and
//! rolling the robot back by building and deploying a known-good commit from a clean export.
use crate::logs::{batch, refused_login, valid_host};
use crate::review_sim::{export, git, home, java_home};
use std::{fs, path::Path, process::Command};

/// The stamp on a roboRIO, then on SystemCore (WPILib 2027).
const STAMPS: [&str; 2] = ["/home/lvuser/deploy/mayhem-build.json", "/home/systemcore/deploy/mayhem-build.json"];

/// The robot's deploy/mayhem-build.json, or an error when the robot can't be reached.
#[tauri::command]
pub async fn robot_build_info(host: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !valid_host(&host) {
            return Err("Use a robot hostname or IPv4 address.".into());
        }
        let local = std::env::temp_dir().join(format!("mayhem-build-{}.json", std::process::id()));
        let escaped = local.to_string_lossy().replace('\\', "\\\\").replace('"', "\\\"");
        let mut result = Err(String::new());
        for stamp in STAMPS {
            result = batch(&host, &format!("get {stamp} \"{escaped}\"\n"), stamp, 0);
            // Only a robot of the other kind refuses the login: anything else is the answer.
            if !result.as_ref().is_err_and(|e| refused_login(e)) {
                break;
            }
        }
        let text = result.and_then(|_| fs::read_to_string(&local).map_err(|e| e.to_string()));
        let _ = fs::remove_file(&local);
        let text = text.map_err(|e| if e.contains("not found") || e.contains("No such file") { "The robot code on the robot predates the build stamp (deploy once with the current robot code).".into() } else { e })?;
        if text.len() > 64 * 1024 {
            return Err("Build stamp too large".into());
        }
        Ok(text)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Builds `rev` in its own folder under `folder` and deploys it; returns the end of Gradle's output.
fn deploy(repo: &str, rev: &str, team: u32, folder: &Path) -> Result<String, String> {
    let root = git(repo, &["rev-parse", "--show-toplevel"])?.trim().to_string();
    let sha = git(&root, &["rev-parse", "--verify", &format!("{rev}^{{commit}}")])?.trim().to_string();
    let src = folder.join(&sha);
    // Every time: an export that was interrupted (or edited) looks like a whole one.
    export(&root, &sha, &src)?;
    // By its full path on Windows: a relative program is looked up from this process's folder, not `src`.
    let mut cmd = if cfg!(target_os = "windows") { Command::new(src.join("gradlew.bat")) } else { Command::new("./gradlew") };
    cmd.current_dir(&src)
        .arg("deploy")
        .arg(format!("-PteamNumber={team}"))
        .arg("--offline")
        .env("MAYHEM_BUILD_SHA", &sha)
        .env("MAYHEM_BUILD_BRANCH", format!("rollback to {}", &sha[..7]));
    if let Some(java) = java_home(&src) {
        cmd.env("JAVA_HOME", java);
    }
    let out = cmd.output().map_err(|e| format!("Could not run Gradle: {e}"))?;
    let log = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    let tail: String = log.lines().rev().take(40).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n");
    if !out.status.success() {
        return Err(format!("Deploy failed:\n{tail}"));
    }
    Ok(tail)
}

/// Builds `rev` from a clean export of the robot repo and deploys it with GradleRIO.
#[tauri::command]
pub async fn robot_deploy(repo: String, rev: String, team: u32) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if team == 0 || team > 25_599 {
            return Err("Set the team number first.".into());
        }
        deploy(&repo, &rev, team, &home().join(".mayhem/deploy"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_half_exported_commit_is_exported_again() {
        let base = std::env::temp_dir().join(format!("mayhem-deploy-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let repo = base.join("robot");
        fs::create_dir_all(repo.join("src")).unwrap();
        fs::write(repo.join("build.gradle"), "// robot\n").unwrap();
        fs::write(repo.join("src/Robot.cpp"), "int main() {}\n").unwrap();
        // Stand-ins for the Gradle wrapper: "deploy" lists the sources there are.
        fs::write(repo.join("gradlew"), "#!/bin/sh\nls src\n").unwrap();
        fs::write(repo.join("gradlew.bat"), "@dir /b src\r\n").unwrap();
        let repo = repo.to_string_lossy().to_string();
        for args in [
            &["init", "-q"][..],
            &["config", "user.email", "t@example.com"],
            &["config", "user.name", "T"],
            &["add", "."],
            &["update-index", "--chmod=+x", "gradlew"],
            &["commit", "-q", "-m", "robot"],
        ] {
            git(&repo, args).unwrap();
        }
        let sha = git(&repo, &["rev-parse", "HEAD"]).unwrap().trim().to_string();
        // The app was closed while an earlier rollback was still unpacking the commit.
        let folder = base.join("deploy");
        fs::create_dir_all(folder.join(&sha)).unwrap();
        fs::write(folder.join(&sha).join("build.gradle"), "// robot\n").unwrap();
        // Read from the pipe, not from tar's default (a tape drive on Windows).
        std::env::set_var("TAPE", base.join("no-tape"));
        let out = deploy(&repo, "HEAD", 3256, &folder).unwrap();
        assert!(out.contains("Robot.cpp"), "deployed without its sources: {out}");
        fs::remove_dir_all(&base).unwrap();
    }
}
