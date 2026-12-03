//! Pull the robot repo's current branch from its upstream: fetch, then fast-forward only. A pull
//! never makes a merge commit and never touches uncommitted edits; when git can't fast-forward it
//! changes nothing and the answer says why (`PullResult` in core/review/pull.ts words it).
use crate::github::git;
use serde::Serialize;

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Pull {
    /// "upToDate", "pulled", "noBranch" (detached HEAD), "noUpstream", "diverged", "dirty" (git
    /// would overwrite uncommitted edits), "unreachable" (fetch failed: network or sign-in) or
    /// "failed". Everything but "pulled" left the checkout as it was.
    status: String,
    branch: String,
    /// The branch it pulls from, like origin/main.
    upstream: String,
    /// Commits pulled, or waiting on the remote when the pull couldn't happen.
    commits: u32,
    /// Local commits the remote doesn't have.
    ahead: u32,
    /// "dirty": the uncommitted files in the way.
    files: Vec<String>,
    /// Git's own message, when it refused.
    detail: String,
}

fn answer(status: &str, branch: &str, upstream: &str) -> Pull {
    Pull {
        status: status.into(),
        branch: branch.into(),
        upstream: upstream.into(),
        commits: 0,
        ahead: 0,
        files: vec![],
        detail: String::new(),
    }
}

/// The files git lists (indented by a tab) under "would be overwritten".
fn in_the_way(message: &str) -> Vec<String> {
    let mut listing = false;
    let mut files = vec![];
    for line in message.lines() {
        if line.contains("would be overwritten") {
            listing = true;
        } else if listing && line.starts_with('\t') {
            files.push(line.trim().to_string());
        } else {
            listing = false;
        }
    }
    files
}

pub(crate) fn pull(repo: &str) -> Result<Pull, String> {
    let root = git(repo, &["rev-parse", "--show-toplevel"])?;
    let Ok(branch) = git(&root, &["symbolic-ref", "--short", "-q", "HEAD"]) else {
        return Ok(answer("noBranch", "", ""));
    };
    let Ok(upstream) = git(
        &root,
        &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"],
    ) else {
        return Ok(answer("noUpstream", &branch, ""));
    };
    let remote = git(&root, &["config", &format!("branch.{branch}.remote")]).unwrap_or_default();
    if !remote.is_empty() && remote != "." {
        if let Err(e) = git(&root, &["fetch", "--quiet", &remote]) {
            return Ok(Pull {
                detail: e,
                ..answer("unreachable", &branch, &upstream)
            });
        }
    }
    let counts = git(&root, &["rev-list", "--left-right", "--count", "HEAD...@{upstream}"])?;
    let mut n = counts.split_whitespace().map(|c| c.parse::<u32>().unwrap_or(0));
    let (ahead, behind) = (n.next().unwrap_or(0), n.next().unwrap_or(0));
    let at = |status: &str| Pull {
        commits: behind,
        ahead,
        ..answer(status, &branch, &upstream)
    };
    if behind == 0 {
        return Ok(at("upToDate"));
    }
    if ahead > 0 {
        return Ok(at("diverged"));
    }
    // Git refuses, and changes nothing, when the new commits touch a file with uncommitted edits.
    match git(&root, &["merge", "--ff-only", "--quiet", "@{upstream}"]) {
        Ok(_) => Ok(at("pulled")),
        Err(e) => {
            let files = in_the_way(&e);
            let status = if files.is_empty() { "failed" } else { "dirty" };
            Ok(Pull {
                files,
                detail: e,
                ..at(status)
            })
        }
    }
}

/// Fetch the robot repo's current branch from its upstream and fast-forward to it.
#[tauri::command]
pub async fn review_pull(repo: String) -> Result<Pull, String> {
    tauri::async_runtime::spawn_blocking(move || pull(&repo))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        path::{Path, PathBuf},
        process::Command,
    };

    fn sh(dir: &Path, args: &[&str]) {
        let out = Command::new("git").args(args).current_dir(dir).output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    }

    /// A remote stand-in, this computer's clone ("me") and a teammate's clone ("them"), both on main.
    struct Repos {
        base: PathBuf,
        me: PathBuf,
        them: PathBuf,
    }
    impl Repos {
        fn new(name: &str) -> Repos {
            let base = std::env::temp_dir().join(format!("mayhem-pull-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&base);
            fs::create_dir_all(&base).unwrap();
            sh(&base, &["init", "-q", "--bare", "-b", "main", "origin.git"]);
            let seed = base.join("seed");
            sh(&base, &["init", "-q", "-b", "main", "seed"]);
            fs::write(seed.join("robot.mayhem.json"), "1\n").unwrap();
            sh(&seed, &["add", "."]);
            sh(&seed, &["-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "-m", "start"]);
            sh(&seed, &["push", "-q", "../origin.git", "main"]);
            for clone in ["me", "them"] {
                sh(&base, &["clone", "-q", "--config", "core.autocrlf=false", "origin.git", clone]);
                sh(&base.join(clone), &["config", "user.email", "t@example.com"]);
                sh(&base.join(clone), &["config", "user.name", "T"]);
            }
            Repos { me: base.join("me"), them: base.join("them"), base }
        }
        fn commit(&self, dir: &Path, file: &str, text: &str) {
            fs::write(dir.join(file), text).unwrap();
            sh(dir, &["add", file]);
            sh(dir, &["commit", "-q", "-m", file]);
        }
        /// The teammate pushes `n` commits to main.
        fn teammate_pushes(&self, file: &str, n: u32) {
            for i in 0..n {
                self.commit(&self.them, file, &format!("theirs {i}\n"));
            }
            sh(&self.them, &["push", "-q", "origin", "main"]);
        }
        fn pull(&self) -> Pull {
            pull(&self.me.to_string_lossy()).unwrap()
        }
        fn head(&self) -> String {
            git(&self.me.to_string_lossy(), &["rev-parse", "HEAD"]).unwrap()
        }
        fn read(&self, file: &str) -> String {
            fs::read_to_string(self.me.join(file)).unwrap()
        }
    }
    impl Drop for Repos {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.base);
        }
    }

    #[test]
    fn up_to_date_changes_nothing() {
        let r = Repos::new("same");
        let done = r.pull();
        assert_eq!((done.status.as_str(), done.commits), ("upToDate", 0), "{done:?}");
        assert_eq!((done.branch.as_str(), done.upstream.as_str()), ("main", "origin/main"));
    }

    #[test]
    fn fast_forwards_and_counts_the_commits() {
        let r = Repos::new("ff");
        r.teammate_pushes("other.txt", 3);
        let done = r.pull();
        assert_eq!((done.status.as_str(), done.commits), ("pulled", 3), "{done:?}");
        assert_eq!(r.read("other.txt"), "theirs 2\n");
        // Exactly the remote's commit: no merge commit.
        assert_eq!(r.head(), git(&r.them.to_string_lossy(), &["rev-parse", "HEAD"]).unwrap());
    }

    #[test]
    fn diverged_branches_are_left_alone() {
        let r = Repos::new("diverged");
        r.teammate_pushes("other.txt", 2);
        r.commit(&r.me, "mine.txt", "mine\n");
        let before = r.head();
        let done = r.pull();
        assert_eq!((done.status.as_str(), done.commits, done.ahead), ("diverged", 2, 1), "{done:?}");
        assert_eq!(r.head(), before);
        assert!(!r.me.join("other.txt").exists());
    }

    #[test]
    fn uncommitted_edits_in_the_way_are_never_overwritten() {
        let r = Repos::new("dirty");
        r.teammate_pushes("robot.mayhem.json", 1);
        fs::write(r.me.join("robot.mayhem.json"), "my edit\n").unwrap();
        let before = r.head();
        let done = r.pull();
        assert_eq!(done.status, "dirty", "{done:?}");
        assert_eq!(done.files, vec!["robot.mayhem.json"]);
        assert_eq!(done.commits, 1);
        assert_eq!(r.head(), before);
        assert_eq!(r.read("robot.mayhem.json"), "my edit\n");
    }

    #[test]
    fn uncommitted_edits_elsewhere_come_along() {
        let r = Repos::new("aside");
        r.teammate_pushes("other.txt", 1);
        fs::write(r.me.join("robot.mayhem.json"), "my edit\n").unwrap();
        let done = r.pull();
        assert_eq!(done.status, "pulled", "{done:?}");
        assert_eq!(r.read("robot.mayhem.json"), "my edit\n");
        assert_eq!(r.read("other.txt"), "theirs 0\n");
    }

    #[test]
    fn a_branch_without_upstream_says_so() {
        let r = Repos::new("noup");
        sh(&r.me, &["switch", "-q", "-c", "agent/try"]);
        let done = r.pull();
        assert_eq!((done.status.as_str(), done.branch.as_str()), ("noUpstream", "agent/try"), "{done:?}");
    }

    #[test]
    fn detached_head_has_no_branch_to_pull() {
        let r = Repos::new("detached");
        sh(&r.me, &["switch", "-q", "--detach"]);
        assert_eq!(r.pull().status, "noBranch");
    }

    #[test]
    fn an_unreachable_remote_changes_nothing() {
        let r = Repos::new("offline");
        sh(&r.me, &["remote", "set-url", "origin", &r.base.join("gone.git").to_string_lossy()]);
        let done = r.pull();
        assert_eq!(done.status, "unreachable", "{done:?}");
        assert!(!done.detail.is_empty());
    }

    #[test]
    fn lists_the_files_git_says_are_in_the_way() {
        let message = "error: Your local changes to the following files would be overwritten by merge:\n\ta.txt\n\tb/c.h\nPlease commit your changes or stash them before you merge.\nAborting";
        assert_eq!(in_the_way(message), vec!["a.txt", "b/c.h"]);
        assert!(in_the_way("fatal: Not possible to fast-forward, aborting.").is_empty());
    }
}
