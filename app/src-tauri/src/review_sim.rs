//! Sim proof: build a revision of the robot repo with Mayhem's probe test added, then run scripted
//! scenarios through the robot's own simulation, one process each. Builds and runs of a commit are
//! cached in ~/.mayhem/review-sim/<sha> (compiled incrementally in the repo's build-<repo> folder);
//! the working tree is rebuilt incrementally in one folder, and not at all when no file changed.
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{mpsc, Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};

const WORKTREE: &str = "WORKTREE";
const PROBE_PATH: &str = "src/test/cpp/MayhemReviewProbe.cpp";

pub(crate) fn home() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(std::env::temp_dir)
}

pub(crate) fn git(repo: &str, args: &[&str]) -> Result<String, String> {
    let out = Command::new("git").arg("-C").arg(repo).args(args).output().map_err(|e| format!("Could not run git: {e}"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

fn hash(text: &[u8]) -> String {
    format!("{:x}", Sha256::digest(text))[..16].to_string()
}

/// The GradleRIO desktop test platform for this computer.
fn platform() -> (&'static str, &'static str) {
    if cfg!(target_os = "macos") {
        ("Osxuniversal", "osxuniversal")
    } else if cfg!(target_os = "windows") {
        ("Windowsx86-64", "windowsx86-64")
    } else {
        ("Linuxx86-64", "linuxx86-64")
    }
}

/// The project's desktop test program, as its build.gradle names it: `frcUserProgramTest` in WPILib
/// 2026's template, `wpilibUserProgramCatch2Test` in 2027's.
fn test_suite(src: &Path) -> String {
    let gradle = fs::read_to_string(src.join("build.gradle")).unwrap_or_default();
    let named = gradle.split("(GoogleTestTestSuiteSpec)").next().filter(|before| before.len() < gradle.len()).map(|before| {
        let name = before.trim_end();
        &name[name.rfind(|c: char| !c.is_ascii_alphanumeric() && c != '_').map_or(0, |i| i + 1)..]
    });
    named.filter(|n| !n.is_empty()).unwrap_or("frcUserProgramTest").to_string()
}

/// Where Gradle installs that program for the desktop.
fn install_dir(src: &Path) -> PathBuf {
    src.join("build/install").join(test_suite(src))
}

fn exe_path(src: &Path) -> PathBuf {
    let (_, dir) = platform();
    let name = test_suite(src);
    let release = install_dir(src).join(dir).join("release");
    // On Windows the install folder holds a .bat launcher; the program itself is beside its DLLs in lib.
    if cfg!(target_os = "windows") { release.join("lib").join(format!("{name}.exe")) } else { release.join(name) }
}

/// Runs only the probe: GoogleTest (WPILib 2026) and Catch2 (2027) pick tests differently.
fn probe_filter(src: &Path) -> &'static str {
    let gradle = fs::read_to_string(src.join("build.gradle")).unwrap_or_default();
    if gradle.contains("deps.catch2") { "MayhemReviewProbe.Scenario" } else { "--gtest_filter=MayhemReviewProbe.*" }
}

/// Copies `paths` (relative to `from`) into `to`, rewriting only files whose content changed so
/// Gradle stays incremental, and deletes files an earlier sync copied that are gone now (`manifest`
/// lists them). Returns whether anything changed; without a manifest, always true.
fn sync_files(from: &Path, paths: &[&str], to: &Path, manifest: &Path) -> Result<bool, String> {
    let before = fs::read_to_string(manifest).ok();
    let mut changed = before.is_none();
    let mut synced = Vec::new();
    for &path in paths {
        if path == PROBE_PATH {
            continue; // written separately
        }
        let source = from.join(path);
        let Ok(text) = fs::read(&source) else { continue };
        synced.push(path);
        let dest = to.join(path);
        if fs::read(&dest).ok().as_deref() == Some(&text[..]) {
            continue;
        }
        changed = true;
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        fs::write(&dest, text).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        if let Ok(meta) = fs::metadata(&source) {
            let _ = fs::set_permissions(&dest, meta.permissions());
        }
    }
    let kept: std::collections::HashSet<&str> = synced.iter().copied().collect();
    for gone in before.iter().flat_map(|b| b.split('\0')).filter(|p| !p.is_empty() && !kept.contains(p)) {
        if fs::remove_file(to.join(gone)).is_ok() {
            changed = true;
        }
    }
    fs::create_dir_all(to).map_err(|e| e.to_string())?;
    fs::write(manifest, synced.join("\0")).map_err(|e| e.to_string())?;
    Ok(changed)
}

/// Writes the probe test into `src` unless it is already there.
fn write_probe(src: &Path, probe: &str) -> Result<(), String> {
    let path = src.join(PROBE_PATH);
    if fs::read_to_string(&path).ok().as_deref() != Some(probe) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        fs::write(&path, probe).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let dest = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_tree(&entry.path(), &dest)?;
        } else {
            fs::copy(entry.path(), dest)?; // a clone on APFS: no time or space
        }
    }
    Ok(())
}

/// Holds `<dir>/lock` while building in a folder the app and the CLI share (creating a folder is
/// atomic). A lock older than any build is left over from a crash and taken over.
struct DirLock(PathBuf);
const LOCK_STALE: std::time::Duration = std::time::Duration::from_secs(20 * 60);
impl DirLock {
    fn take(dir: &Path) -> Result<Self, String> {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let lock = dir.join("lock");
        let start = std::time::Instant::now();
        loop {
            match fs::create_dir(&lock) {
                Ok(()) => return Ok(DirLock(lock)),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    let age = fs::metadata(&lock).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok());
                    if age.is_some_and(|a| a > LOCK_STALE) {
                        let _ = fs::remove_dir(&lock);
                    } else if start.elapsed() > LOCK_STALE {
                        return Err(format!("Another sim proof has been building in {} for too long.", dir.display()));
                    } else {
                        std::thread::sleep(std::time::Duration::from_millis(500));
                    }
                }
                Err(e) => return Err(format!("Could not lock {}: {e}", dir.display())),
            }
        }
    }
}
impl Drop for DirLock {
    fn drop(&mut self) {
        let _ = fs::remove_dir(&self.0);
    }
}

/// Compilers to run at once: each robot-code compile takes about 0.5–1 GB, so one per core can run
/// a 16-core, 12 GB computer out of memory. Keeps 1.5 GB of RAM per compiler (scripts/review-sim.mjs
/// does the same).
fn build_workers(memory_bytes: u64, cores: usize) -> usize {
    ((memory_bytes as f64 / 1.5e9).floor() as usize).clamp(1, cores.max(1))
}

/// RAM free for the build right now. Sizing from total RAM picked 9 compilers on a 13 GB laptop
/// whose other apps held 6 GB: swap filled and an 18-minute build barely moved.
fn available_memory() -> Option<u64> {
    if let Ok(text) = fs::read_to_string("/proc/meminfo") {
        let field = |name: &str| text.lines().find(|l| l.starts_with(name))?.split_whitespace().nth(1)?.parse::<u64>().ok();
        return field("MemAvailable:").or_else(|| field("MemFree:")).map(|kb| kb * 1024);
    }
    if cfg!(target_os = "macos") {
        let out = Command::new("vm_stat").output().ok()?;
        return mac_available(&String::from_utf8_lossy(&out.stdout));
    }
    // Elsewhere (Windows), assume the rest of the computer uses about half.
    total_memory().map(|m| m / 2)
}

/// Free, inactive and speculative pages from `vm_stat`: what macOS can hand out without swapping.
fn mac_available(vm_stat: &str) -> Option<u64> {
    let page: u64 = vm_stat.split("page size of ").nth(1)?.split_whitespace().next()?.parse().ok()?;
    let pages = |name: &str| -> u64 {
        vm_stat
            .lines()
            .find(|l| l.starts_with(name))
            .and_then(|l| l.split(':').nth(1))
            .and_then(|v| v.trim().trim_end_matches('.').parse().ok())
            .unwrap_or(0)
    };
    Some((pages("Pages free") + pages("Pages inactive") + pages("Pages speculative")) * page)
}

/// Total RAM, when the system says.
fn total_memory() -> Option<u64> {
    if let Ok(text) = fs::read_to_string("/proc/meminfo") {
        let kb = text.lines().find(|l| l.starts_with("MemTotal:"))?.split_whitespace().nth(1)?.parse::<u64>().ok()?;
        return Some(kb * 1024);
    }
    if cfg!(target_os = "macos") {
        let out = Command::new("sysctl").args(["-n", "hw.memsize"]).output().ok()?;
        return String::from_utf8_lossy(&out.stdout).trim().parse().ok();
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let out = Command::new("powershell")
            .args(["-NoProfile", "-Command", "(Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .ok()?;
        return String::from_utf8_lossy(&out.stdout).trim().parse().ok();
    }
    #[allow(unreachable_code)]
    None
}

/// Builds the probe test program in `src`; returns the last lines of Gradle's output.
fn gradle_build(src: &Path, sha: &str) -> Result<String, String> {
    let (task_platform, _) = platform();
    let suite = test_suite(src);
    let task = format!("install{}{}{task_platform}ReleaseGoogleTestExe", suite[..1].to_uppercase(), &suite[1..]);
    let gradlew = if cfg!(target_os = "windows") { "gradlew.bat" } else { "./gradlew" };
    if !src.join(gradlew).exists() {
        return Err(format!("No Gradle wrapper ({gradlew}) at the top of the robot repository: the sim proof builds from {}.", src.display()));
    }
    let mut log = String::new();
    for offline in [true, false] {
        // By its full path on Windows: a relative program is looked up from this process's folder, not `src`.
        let mut cmd = if cfg!(target_os = "windows") { Command::new(src.join(gradlew)) } else { Command::new(gradlew) };
        cmd.current_dir(src).arg(&task).arg("-q").env("MAYHEM_BUILD_SHA", sha).env("MAYHEM_BUILD_BRANCH", "sim proof");
        if offline {
            cmd.arg("--offline");
        }
        if let Some(memory) = available_memory() {
            let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
            cmd.arg(format!("--max-workers={}", build_workers(memory, cores)));
        }
        if let Some(java) = java_home(src) {
            cmd.env("JAVA_HOME", java);
        }
        let out = cmd.output().map_err(|e| format!("Could not run Gradle in {}: {e}", src.display()))?;
        log = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
        if out.status.success() && exe_path(src).exists() {
            return Ok(tail(&log, 40));
        }
    }
    Err(format!("The robot code did not build:\n{}", tail(&log, 40)))
}

fn tail(text: &str, lines: usize) -> String {
    text.lines().rev().take(lines).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n")
}

/// Copies a commit's files into `dest`.
pub(crate) fn export(root: &str, rev: &str, dest: &Path) -> Result<(), String> {
    fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    let mut archive = Command::new("git")
        .args(["-C", root, "archive", "--format=tar", rev])
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let stdout = archive.stdout.take().ok_or("git archive output")?;
    let status = Command::new("tar").args(["-x", "-f", "-", "-C"]).arg(dest).stdin(stdout).status().map_err(|e| e.to_string())?;
    let archived = archive.wait().map_err(|e| e.to_string())?;
    if !status.success() || !archived.success() {
        return Err(format!("Could not export {rev} from the repository"));
    }
    Ok(())
}

/// The JDK to build the robot project in `src` with.
pub(crate) fn java_home(src: &Path) -> Option<PathBuf> {
    if let Some(home) = std::env::var_os("JAVA_HOME") {
        return Some(PathBuf::from(home));
    }
    let mut roots = vec![home().join("wpilib"), home().join(".local/share/wpilib")];
    if cfg!(target_os = "windows") {
        roots.push(std::env::var_os("PUBLIC").map_or_else(|| PathBuf::from("C:\\Users\\Public"), PathBuf::from).join("wpilib"));
    }
    let gradle = fs::read_to_string(src.join("build.gradle")).unwrap_or_default();
    wpilib_jdk(&roots, project_year(&gradle))
}

/// The WPILib year of a robot project, from its GradleRIO plugin version.
fn project_year(gradle: &str) -> Option<&str> {
    let plugin = &gradle[gradle.find("GradleRIO")?..];
    let version = plugin.lines().next()?.split(['"', '\'']).find(|part| part.starts_with("20"))?;
    version.get(..4)
}

/// The JDK WPILib installed for `year` (each year's Gradle needs its own: 17 in 2026, 25 in 2027),
/// or the newest one when that year is not installed.
fn wpilib_jdk(roots: &[PathBuf], year: Option<&str>) -> Option<PathBuf> {
    let mut installs: Vec<(String, PathBuf)> = roots
        .iter()
        .filter_map(|root| fs::read_dir(root).ok())
        .flatten()
        .filter_map(|e| e.ok())
        .map(|e| (e.file_name().to_string_lossy().into_owned(), e.path().join("jdk")))
        .filter(|(_, jdk)| jdk.exists())
        .collect();
    installs.sort();
    let matching = installs.iter().rev().find(|(name, _)| year.is_some_and(|y| name.starts_with(y)));
    matching.or(installs.last()).map(|(_, jdk)| jdk.clone())
}

/// Sim builds are ~200 MB each (mostly copied WPILib libraries): keep the few in use, not every
/// commit ever reviewed. Marks `dir` as just used, then deletes all but the `KEEP` most recently
/// used commit builds and anything (working copies too) unused for `MAX_AGE`. Folders used in the
/// last `BUSY` are never deleted: another proof (this app or the CLI) may be building or running
/// in them right now.
const KEEP: usize = 4;
const MAX_AGE: std::time::Duration = std::time::Duration::from_secs(10 * 24 * 3600);
const BUSY: std::time::Duration = std::time::Duration::from_secs(2 * 3600);
pub(crate) fn prune(dir: &Path) {
    touch(dir);
    let Some(root) = dir.parent() else { return };
    let Ok(entries) = fs::read_dir(root) else { return };
    // A folder without the mark is still being set up: its own age counts.
    let used = |p: &Path| fs::metadata(p.join("used")).or_else(|_| fs::metadata(p)).and_then(|m| m.modified()).ok();
    let mut builds: Vec<(std::time::SystemTime, PathBuf)> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir() && p != dir)
        .map(|p| (used(&p).unwrap_or(std::time::UNIX_EPOCH), p))
        .collect();
    builds.sort_by_key(|b| std::cmp::Reverse(b.0));
    let now = std::time::SystemTime::now();
    let mut kept_commits = 1; // `dir` itself
    for (when, path) in builds {
        let age = now.duration_since(when).unwrap_or_default();
        // One per repo, not per commit: kept until unused for MAX_AGE.
        let worktree = path.file_name().is_some_and(|n| n.to_string_lossy().starts_with("worktree-") || n.to_string_lossy().starts_with("build-"));
        if age < BUSY {
            if !worktree {
                kept_commits += 1;
            }
        } else if age > MAX_AGE || (!worktree && kept_commits >= KEEP) {
            let _ = fs::remove_dir_all(&path);
        } else if !worktree {
            kept_commits += 1;
        }
    }
}

/// Marks a sim folder as in use now, so a prune elsewhere leaves it alone.
fn touch(dir: &Path) {
    let _ = fs::create_dir_all(dir);
    let _ = fs::write(dir.join("used"), "");
}

/// One build at a time: two proofs building the same commit would export and compile over each
/// other in one folder (and each build already uses every core).
static BUILDING: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[derive(Serialize)]
pub struct Prepared {
    /// Folder holding the build (`src`) and runs (`runs`).
    dir: String,
    sha: String,
    /// The build was reused from the cache.
    cached: bool,
    /// Last lines of the build output.
    log: String,
}

#[tauri::command]
pub async fn review_sim_prepare(repo: String, rev: String, probe: String) -> Result<Prepared, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _building = BUILDING.lock().unwrap_or_else(|e| e.into_inner());
        let root = git(&repo, &["rev-parse", "--show-toplevel"])?.trim().to_string();
        let sha = if rev == WORKTREE { WORKTREE.to_string() } else { git(&root, &["rev-parse", "--verify", &format!("{rev}^{{commit}}")])?.trim().to_string() };
        let key = if rev == WORKTREE { format!("worktree-{}", hash(root.as_bytes())) } else { sha.clone() };
        let dir = home().join(".mayhem/review-sim").join(key);
        let src = dir.join("src");
        let stamp = dir.join("probe.sha");
        let probe_hash = hash(probe.as_bytes());
        let ready = || exe_path(&src).exists() && fs::read_to_string(&stamp).ok().as_deref() == Some(probe_hash.as_str());
        let done = |cached: bool, log: String| {
            prune(&dir);
            Ok(Prepared { dir: dir.display().to_string(), sha: sha.clone(), cached, log })
        };
        touch(&dir);
        if rev == WORKTREE {
            // Built in place, incrementally. Same files as last time: keep the build and its runs.
            let listed = git(&root, &["ls-files", "-z", "--cached", "--others", "--exclude-standard"])?;
            let paths: Vec<&str> = listed.split('\0').filter(|p| !p.is_empty()).collect();
            let changed = sync_files(Path::new(&root), &paths, &src, &dir.join("files"))?;
            if !changed && ready() {
                return done(true, String::new());
            }
            let _ = fs::remove_file(&stamp);
            // Earlier runs of the working tree came from other code.
            let _ = fs::remove_dir_all(dir.join("runs"));
            write_probe(&src, &probe)?;
            let log = gradle_build(&src, &sha)?;
            fs::write(&stamp, &probe_hash).map_err(|e| e.to_string())?;
            return done(false, log);
        }
        if ready() {
            return done(true, String::new());
        }
        let _ = fs::remove_file(&stamp);
        export(&root, &sha, &src)?;
        // Compile in the repo's one commit build folder, where only the files that differ from the
        // last commit built are recompiled (Gradle's C++ builds track absolute paths, so a fresh
        // folder is a full build), then copy the program next to this commit's files.
        let shared = home().join(".mayhem/review-sim").join(format!("build-{}", hash(root.as_bytes())));
        let _lock = DirLock::take(&shared)?;
        touch(&shared);
        let shared_src = shared.join("src");
        let listed = git(&root, &["ls-tree", "-r", "-z", "--name-only", &sha])?;
        let paths: Vec<&str> = listed.split('\0').filter(|p| !p.is_empty()).collect();
        sync_files(&src, &paths, &shared_src, &shared.join("files"))?;
        write_probe(&shared_src, &probe)?;
        let log = gradle_build(&shared_src, &sha)?;
        let _ = fs::remove_dir_all(install_dir(&src));
        copy_tree(&install_dir(&shared_src), &install_dir(&src)).map_err(|e| format!("Could not copy the sim build: {e}"))?;
        // The build stamp the robot logs at boot (written by the build, not committed).
        let build_json = "src/main/deploy/mayhem-build.json";
        if shared_src.join(build_json).exists() {
            let _ = fs::copy(shared_src.join(build_json), src.join(build_json));
        }
        write_probe(&src, &probe)?;
        fs::write(&stamp, &probe_hash).map_err(|e| e.to_string())?;
        done(false, log)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
pub struct Run {
    /// The scenario's .wpilog.
    log: Option<String>,
    /// The probe's summary (physics), as JSON text.
    result: Option<String>,
    ok: bool,
    cached: bool,
    output: String,
}

/// A build folder `review_sim_prepare` made: inside ~/.mayhem/review-sim, with no `..` to climb out.
fn is_sim_dir(dir: &Path) -> bool {
    dir.starts_with(home().join(".mayhem/review-sim")) && !dir.components().any(|c| matches!(c, std::path::Component::ParentDir))
}

#[tauri::command]
pub async fn review_sim_run(dir: String, id: String, scenario: String) -> Result<Run, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
            return Err(format!("Bad scenario id {id}"));
        }
        let dir = PathBuf::from(dir);
        if !is_sim_dir(&dir) {
            return Err("Not a sim proof folder".into());
        }
        let src = dir.join("src");
        if !exe_path(&src).exists() {
            return Err(format!("The sim build in {} is gone (cleaned up by another proof?). Run the sim proof again.", dir.display()));
        }
        touch(&dir);
        let out = dir.join("runs").join(&id);
        let input = out.join("scenario.json");
        let find_log = |out: &Path| -> Option<String> {
            fs::read_dir(out).ok()?.filter_map(|e| e.ok()).map(|e| e.path()).find(|p| p.extension().is_some_and(|x| x == "wpilog")).map(|p| p.display().to_string())
        };
        if fs::read_to_string(&input).ok().as_deref() == Some(scenario.as_str()) && out.join("done").exists() {
            return Ok(Run { log: find_log(&out), result: fs::read_to_string(out.join("result.json")).ok(), ok: true, cached: true, output: String::new() });
        }
        let _ = fs::remove_dir_all(&out);
        fs::create_dir_all(&out).map_err(|e| e.to_string())?;
        fs::write(&input, &scenario).map_err(|e| e.to_string())?;
        let run = Command::new(exe_path(&src))
            .current_dir(&src)
            .env("ROBOT_DEPLOY_DIR", src.join("src/main/deploy"))
            .env("ROBOT_LOG_DIR", &out)
            .env("MAYHEM_SCENARIO", &input)
            .env("MAYHEM_RESULT", out.join("result.json"))
            .arg(probe_filter(&src))
            .output()
            .map_err(|e| e.to_string())?;
        let text = format!("{}{}", String::from_utf8_lossy(&run.stdout), String::from_utf8_lossy(&run.stderr));
        let output = tail(&text, 30);
        let ok = run.status.success();
        if ok {
            fs::write(out.join("done"), "").map_err(|e| e.to_string())?;
        }
        Ok(Run { log: find_log(&out), result: fs::read_to_string(out.join("result.json")).ok(), ok, cached: false, output })
    })
    .await
    .map_err(|e| e.to_string())?
}

// Live sim: the probe kept running (MAYHEM_SESSION) and driven one request at a time from the
// Simulation page: the keyboard, a game controller, typed steps, "go to state".

struct Session {
    child: Child,
    stdin: Option<ChildStdin>,
    /// The probe's replies (the JSON after "@@mayhem "), in order.
    replies: mpsc::Receiver<String>,
    /// The program's last lines of other output, for errors.
    tail: Arc<Mutex<String>>,
    out: PathBuf,
}

impl Session {
    fn reply(&self, timeout: Duration) -> Result<String, String> {
        self.replies.recv_timeout(timeout).map_err(|e| {
            let tail = self.tail.lock().map(|t| t.clone()).unwrap_or_default();
            match e {
                mpsc::RecvTimeoutError::Timeout => format!("The simulation did not answer within {} s.\n{tail}", timeout.as_secs()),
                mpsc::RecvTimeoutError::Disconnected => format!("The simulation stopped.\n{tail}"),
            }
        })
    }
}

type Sessions = Mutex<HashMap<String, Arc<Mutex<Session>>>>;
/// The live sims running now, by id.
fn live_sessions() -> &'static Sessions {
    static SESSIONS: OnceLock<Sessions> = OnceLock::new();
    SESSIONS.get_or_init(Default::default)
}

fn keep_tail(tail: &Mutex<String>, line: &str) {
    if let Ok(mut t) = tail.lock() {
        t.push_str(line);
        t.push('\n');
        let lines: Vec<&str> = t.lines().collect();
        if lines.len() > 40 {
            *t = lines[lines.len() - 40..].join("\n") + "\n";
        }
    }
}

/// Keeps the `keep` newest session folders in `sessions` (each holds a log), deleting the rest.
fn prune_sessions(sessions: &Path, keep: usize) {
    let Ok(entries) = fs::read_dir(sessions) else { return };
    let mut dirs: Vec<(std::time::SystemTime, PathBuf)> = entries
        .filter_map(|e| e.ok())
        .filter(|e| e.path().is_dir())
        .map(|e| (e.metadata().and_then(|m| m.modified()).unwrap_or(std::time::UNIX_EPOCH), e.path()))
        .collect();
    dirs.sort_by_key(|d| std::cmp::Reverse(d.0));
    for (_, dir) in dirs.into_iter().skip(keep) {
        let _ = fs::remove_dir_all(dir);
    }
}

#[derive(Serialize)]
pub struct Started {
    id: String,
    /// The session's folder: its .wpilog is written here.
    folder: String,
    /// The robot's state once it has started, as JSON text.
    state: String,
}

#[tauri::command]
pub async fn sim_session_start(dir: String, alliance: String, field: bool) -> Result<Started, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = PathBuf::from(dir);
        if !is_sim_dir(&dir) {
            return Err("Not a sim folder".into());
        }
        let src = dir.join("src");
        if !exe_path(&src).exists() {
            return Err(format!("The sim build in {} is gone. Start the live sim again.", dir.display()));
        }
        touch(&dir);
        let id = format!("session-{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0));
        let sessions = dir.join("sessions");
        prune_sessions(&sessions, 5);
        let out = sessions.join(&id);
        fs::create_dir_all(&out).map_err(|e| e.to_string())?;
        let input = out.join("scenario.json");
        let alliance = if alliance == "red" { "red" } else { "blue" };
        fs::write(&input, serde_json::json!({ "alliance": alliance, "field": field, "steps": [] }).to_string()).map_err(|e| e.to_string())?;
        let mut child = Command::new(exe_path(&src))
            .current_dir(&src)
            .env("ROBOT_DEPLOY_DIR", src.join("src/main/deploy"))
            .env("ROBOT_LOG_DIR", &out)
            .env("MAYHEM_SCENARIO", &input)
            .env("MAYHEM_RESULT", out.join("result.json"))
            .env("MAYHEM_SESSION", "1")
            .arg(probe_filter(&src))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Could not start the simulation: {e}"))?;
        let tail = Arc::new(Mutex::new(String::new()));
        let (send, replies) = mpsc::channel();
        let stdout = child.stdout.take().ok_or("No output from the simulation")?;
        let stderr = child.stderr.take().ok_or("No output from the simulation")?;
        let t = tail.clone();
        std::thread::spawn(move || {
            for line in lossy_lines(stdout) {
                match line.strip_prefix("@@mayhem ") {
                    Some(json) => {
                        if send.send(json.to_string()).is_err() {
                            break;
                        }
                    }
                    None => keep_tail(&t, &line),
                }
            }
        });
        let t = tail.clone();
        std::thread::spawn(move || {
            for line in lossy_lines(stderr) {
                keep_tail(&t, &line);
            }
        });
        let session = Session { stdin: child.stdin.take(), child, replies, tail, out: out.clone() };
        // The robot program starts (Phoenix's wait included) before it answers the first time.
        let state = match session.reply(Duration::from_secs(180)) {
            Ok(state) => state,
            Err(e) => {
                let mut session = session;
                let _ = session.child.kill();
                return Err(e);
            }
        };
        live_sessions().lock().map_err(|e| e.to_string())?.insert(id.clone(), Arc::new(Mutex::new(session)));
        Ok(Started { id, folder: out.display().to_string(), state })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Lines of a program's output. Robot code prints what it likes, so a byte that is not UTF-8 must not
/// end the reading: the replies after it would never arrive.
fn lossy_lines(out: impl std::io::Read) -> impl Iterator<Item = String> {
    BufReader::new(out)
        .split(b'\n')
        .map_while(Result::ok)
        .map(|line| String::from_utf8_lossy(&line).trim_end_matches('\r').to_string())
}

fn session(id: &str) -> Result<Arc<Mutex<Session>>, String> {
    live_sessions().lock().map_err(|e| e.to_string())?.get(id).cloned().ok_or_else(|| "That live sim has stopped.".to_string())
}

/// Sends one request (`{ steps, read?, topics?, devices? }`, probe.cpp) and returns the robot's state after it.
#[tauri::command]
pub async fn sim_session_send(id: String, request: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let session = session(&id)?;
        let mut s = session.lock().map_err(|e| e.to_string())?;
        let line = request.replace('\n', " ");
        let stdin = s.stdin.as_mut().ok_or("The simulation is stopping.")?;
        stdin.write_all(format!("{line}\n").as_bytes()).and_then(|_| stdin.flush()).map_err(|e| format!("The simulation stopped: {e}"))?;
        // A reply that comes late would answer the next request: a session that missed one is over.
        s.reply(Duration::from_secs(300)).inspect_err(|_| {
            let _ = s.child.kill();
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
pub struct Stopped {
    /// The session's .wpilog.
    log: Option<String>,
    /// The probe's summary (physics, waits), as JSON text.
    result: Option<String>,
}

/// Ends the program: it disables the robot and closes its log.
#[tauri::command]
pub async fn sim_session_stop(id: String) -> Result<Stopped, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(session) = live_sessions().lock().map_err(|e| e.to_string())?.remove(&id) else {
            return Ok(Stopped { log: None, result: None });
        };
        let mut s = session.lock().map_err(|e| e.to_string())?;
        if let Some(mut stdin) = s.stdin.take() {
            let _ = stdin.write_all(b"{\"quit\":true}\n");
        }
        let start = Instant::now();
        while s.child.try_wait().map(|status| status.is_none()).unwrap_or(false) {
            if start.elapsed() > Duration::from_secs(20) {
                let _ = s.child.kill();
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let _ = s.child.wait();
        let log = fs::read_dir(&s.out).ok().and_then(|d| {
            d.filter_map(|e| e.ok()).map(|e| e.path()).find(|p| p.extension().is_some_and(|x| x == "wpilog")).map(|p| p.display().to_string())
        });
        Ok(Stopped { log, result: fs::read_to_string(s.out.join("result.json")).ok() })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Whether a live sim is running in any window: its robot program serves NetworkTables on this
/// computer (127.0.0.1:5810), so Studio, in this window or another, can stream from it.
#[tauri::command]
pub fn sim_session_running() -> bool {
    let sessions: Vec<_> = live_sessions().lock().map(|m| m.values().cloned().collect()).unwrap_or_default();
    // A session busy answering a request is running; one whose program exited is not.
    sessions.iter().any(|s| s.try_lock().map(|mut s| matches!(s.child.try_wait(), Ok(None))).unwrap_or(true))
}

/// Stops every live sim: the app is closing.
pub fn stop_all_sessions() {
    let sessions: Vec<_> = live_sessions().lock().map(|mut m| m.drain().map(|(_, s)| s).collect()).unwrap_or_default();
    for session in sessions {
        // One still answering a request (up to minutes) is not waited for: its program ends when
        // its input closes with this app.
        if let Ok(mut s) = session.try_lock() {
            let _ = s.child.kill();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exe_path_is_where_gradle_installs_the_test_program() {
        let path = exe_path(Path::new("src"));
        let (_, dir) = platform();
        let release = Path::new("src/build/install/frcUserProgramTest").join(dir).join("release");
        if cfg!(target_os = "windows") {
            assert_eq!(path, release.join("lib").join("frcUserProgramTest.exe"));
        } else {
            assert_eq!(path, release.join("frcUserProgramTest"));
        }
    }

    #[test]
    fn mac_available_counts_free_inactive_and_speculative_pages() {
        let out = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:                               1000.\nPages active:                             9000.\nPages inactive:                           2000.\nPages speculative:                         500.\nPages wired down:                         3000.\n";
        assert_eq!(mac_available(out), Some(3500 * 16384));
        assert_eq!(mac_available("garbage"), None);
    }

    #[test]
    fn the_test_program_is_named_by_the_project() {
        let src = std::env::temp_dir().join(format!("mayhem-suite-name-{}", std::process::id()));
        let _ = fs::remove_dir_all(&src);
        fs::create_dir_all(&src).unwrap();
        let project = |gradle: &str| fs::write(src.join("build.gradle"), gradle).unwrap();
        project("id \"edu.wpi.first.GradleRIO\" version \"2026.2.1\"\ntestSuites {\n  frcUserProgramTest(GoogleTestTestSuiteSpec) {\n    wpi.cpp.deps.googleTest(it)\n");
        assert_eq!((test_suite(&src).as_str(), probe_filter(&src)), ("frcUserProgramTest", "--gtest_filter=MayhemReviewProbe.*"));
        project("id \"org.wpilib.GradleRIO\" version \"2027.1-1.0-beta\"\ntestSuites {\n  wpilibUserProgramCatch2Test(GoogleTestTestSuiteSpec) {\n    wpi.cpp.deps.catch2(it)\n");
        assert_eq!((test_suite(&src).as_str(), probe_filter(&src)), ("wpilibUserProgramCatch2Test", "MayhemReviewProbe.Scenario"));
        fs::remove_dir_all(&src).unwrap();
    }

    #[test]
    fn each_wpilib_year_builds_with_its_own_jdk() {
        assert_eq!(project_year("plugins {\n id \"cpp\"\n id \"edu.wpi.first.GradleRIO\" version \"2026.2.1\"\n}"), Some("2026"));
        assert_eq!(project_year("id 'org.wpilib.GradleRIO' version '2027.1-1.0-beta'"), Some("2027"));
        assert_eq!(project_year("// no plugin"), None);
        let root = std::env::temp_dir().join(format!("mayhem-jdks-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let (old, new) = (root.join("home"), root.join("public"));
        for jdk in [old.join("2026"), new.join("2027_beta1")] {
            fs::create_dir_all(jdk.join("jdk")).unwrap();
        }
        fs::create_dir_all(new.join("2028")).unwrap(); // installing: no JDK yet
        let roots = [old.clone(), root.join("none"), new.clone()];
        assert_eq!(wpilib_jdk(&roots, Some("2026")), Some(old.join("2026/jdk")));
        assert_eq!(wpilib_jdk(&roots, Some("2027")), Some(new.join("2027_beta1/jdk")));
        assert_eq!(wpilib_jdk(&roots, Some("2025")), Some(new.join("2027_beta1/jdk")));
        assert_eq!(wpilib_jdk(&roots[1..2], None), None);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn build_workers_leave_room_for_each_compiler() {
        assert_eq!(build_workers(12 * 1024 * 1024 * 1024, 16), 8);
        assert_eq!(build_workers(64 * 1024 * 1024 * 1024, 16), 16);
        assert_eq!(build_workers(1024 * 1024 * 1024, 8), 1);
    }

    #[test]
    fn prune_leaves_folders_still_being_built() {
        let root = std::env::temp_dir().join(format!("mayhem-prune-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        // Five commit builds just used, plus one mid-build with no "used" mark yet.
        for i in 0..5 {
            touch(&root.join(format!("commit{i}")));
        }
        fs::create_dir_all(root.join("building/src")).unwrap();
        prune(&root.join("commit0"));
        for name in ["commit0", "commit1", "commit2", "commit3", "commit4", "building"] {
            assert!(root.join(name).exists(), "{name} was deleted while in use");
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn prune_keeps_the_repo_build_folder() {
        let root = std::env::temp_dir().join(format!("mayhem-prune-build-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        for name in ["build-repo", "a", "b", "c", "d", "e"] {
            touch(&root.join(name));
            let old = std::time::SystemTime::now() - BUSY - std::time::Duration::from_secs(60);
            fs::File::options().write(true).open(root.join(name).join("used")).unwrap().set_modified(old).unwrap();
        }
        touch(&root.join("now"));
        prune(&root.join("now"));
        assert!(root.join("build-repo").exists(), "the shared build folder counts as a commit build");
        let commits = ["a", "b", "c", "d", "e"].iter().filter(|n| root.join(n).exists()).count();
        assert_eq!(commits, KEEP - 1);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn sync_rewrites_only_changes_and_removes_deleted_files() {
        let root = std::env::temp_dir().join(format!("mayhem-sync-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let (from, to, manifest) = (root.join("from"), root.join("to"), root.join("files"));
        fs::create_dir_all(from.join("d")).unwrap();
        fs::write(from.join("a.cpp"), "a").unwrap();
        fs::write(from.join("d/b.cpp"), "b").unwrap();
        assert!(sync_files(&from, &["a.cpp", "d/b.cpp"], &to, &manifest).unwrap());
        assert!(!sync_files(&from, &["a.cpp", "d/b.cpp"], &to, &manifest).unwrap(), "nothing changed");
        // A file the build wrote (not synced) is left alone; a deleted source is removed.
        fs::write(to.join("generated.json"), "{}").unwrap();
        fs::remove_file(from.join("d/b.cpp")).unwrap();
        assert!(sync_files(&from, &["a.cpp", "d/b.cpp"], &to, &manifest).unwrap());
        assert!(!to.join("d/b.cpp").exists());
        assert!(to.join("generated.json").exists());
        fs::write(from.join("a.cpp"), "a2").unwrap();
        assert!(sync_files(&from, &["a.cpp"], &to, &manifest).unwrap());
        assert_eq!(fs::read_to_string(to.join("a.cpp")).unwrap(), "a2");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn sim_dirs_stay_inside_the_sim_folder() {
        let root = home().join(".mayhem/review-sim");
        assert!(is_sim_dir(&root.join("abc123")));
        assert!(!is_sim_dir(&root.join("../../.ssh")));
        assert!(!is_sim_dir(Path::new("/tmp/abc123")));
    }

    #[test]
    fn prune_sessions_keeps_the_newest() {
        let root = std::env::temp_dir().join(format!("mayhem-sessions-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        for i in 0..4 {
            fs::create_dir_all(root.join(format!("session-{i}"))).unwrap();
            std::thread::sleep(Duration::from_millis(20));
        }
        prune_sessions(&root, 2);
        let mut left: Vec<String> = fs::read_dir(&root).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        left.sort();
        assert_eq!(left, ["session-2", "session-3"]);
        let _ = fs::remove_dir_all(&root);
    }

    /// A session running `script` instead of the robot program.
    #[cfg(unix)]
    fn fake_session(script: &str) -> Session {
        let mut child = Command::new("sh").args(["-c", script]).stdin(Stdio::piped()).spawn().unwrap();
        let (_, replies) = mpsc::channel();
        Session { stdin: child.stdin.take(), child, replies, tail: Arc::default(), out: PathBuf::new() }
    }

    #[test]
    fn a_line_that_is_not_utf8_does_not_hide_the_replies_after_it() {
        let out: Vec<String> = lossy_lines(&b"arm at 40\xb0\r\n@@mayhem {}\nend"[..]).collect();
        assert_eq!(out, ["arm at 40\u{fffd}", "@@mayhem {}", "end"]);
    }

    #[cfg(unix)]
    #[test]
    fn closing_the_app_does_not_wait_for_a_sim_that_is_busy() {
        let (busy, idle) = (Arc::new(Mutex::new(fake_session("read line"))), Arc::new(Mutex::new(fake_session("sleep 60"))));
        for (name, s) in [("busy", &busy), ("idle", &idle)] {
            live_sessions().lock().unwrap().insert(name.into(), s.clone());
        }
        // A request being answered holds its session.
        let answering = busy.lock().unwrap();
        let (done, stopped) = mpsc::channel();
        std::thread::spawn(move || {
            stop_all_sessions();
            let _ = done.send(());
        });
        assert!(stopped.recv_timeout(Duration::from_secs(5)).is_ok(), "waited for the request");
        drop(answering);
        assert!(!idle.lock().unwrap().child.wait().unwrap().success());
        // The busy one ends by itself once its input closes.
        let mut s = busy.lock().unwrap();
        drop(s.stdin.take());
        s.child.wait().unwrap();
    }
}
