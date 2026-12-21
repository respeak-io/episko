// What `finish_session` needs of git and GitHub to bring a session's branch home once its checks
// are green (docs/mcp.md § When everything is green). Each step refuses rather than repairs.

use serde_json::{json, Value};

use crate::git::{git_cmd, git_run, list_protected_branches, protected_by};
use crate::review::{api, is_oid, remote_for, slug_for};

#[derive(serde::Serialize, Clone, Debug, Default, PartialEq)]
pub(crate) struct LandState {
    branch: String, // empty on a detached HEAD
    head: String,
    dirty: u32,
    ahead: u32,  // commits `into` on the remote does not have
    behind: u32, // and the other way round
}

fn read(dir: &str, args: &[&str]) -> Result<String, String> {
    let o = git_run(git_cmd(dir, args), 45)?;
    if o.status.success() {
        return Ok(String::from_utf8_lossy(&o.stdout).trim().to_string());
    }
    Err(String::from_utf8_lossy(&o.stderr).trim().lines().last().unwrap_or("git failed").to_string())
}

/// A branch name as an argument: git's own rules, and never an option.
fn branch_ok(dir: &str, b: &str) -> Result<(), String> {
    if b.is_empty() || b.starts_with('-') || read(dir, &["check-ref-format", "--branch", b]).is_err() {
        return Err(format!("{b:?} is not a branch name"));
    }
    Ok(())
}

fn remote(dir: &str, account: Option<&str>) -> String {
    let remotes = read(dir, &["remote", "-v"]).unwrap_or_default();
    slug_for(dir, account).ok().and_then(|s| remote_for(&s, &remotes)).unwrap_or_else(|| "origin".into())
}

fn state(dir: &str, remote: &str, into: &str) -> Result<LandState, String> {
    branch_ok(dir, into)?;
    read(dir, &["fetch", "--quiet", remote, &format!("+refs/heads/{into}:refs/remotes/{remote}/{into}")])
        .map_err(|e| format!("{into} could not be fetched from {remote}: {e}"))?;
    let counts = read(dir, &["rev-list", "--left-right", "--count", &format!("HEAD...refs/remotes/{remote}/{into}")])?;
    let mut n = counts.split_whitespace().map(|x| x.parse().unwrap_or(0));
    Ok(LandState {
        branch: read(dir, &["symbolic-ref", "--quiet", "--short", "HEAD"]).unwrap_or_default(),
        head: read(dir, &["rev-parse", "HEAD"])?,
        dirty: read(dir, &["status", "--porcelain"])?.lines().count() as u32,
        ahead: n.next().unwrap_or(0),
        behind: n.next().unwrap_or(0),
    })
}

fn push(dir: &str, remote: &str, into: &str, head: &str) -> Result<String, String> {
    let at = state(dir, remote, into)?;
    if at.branch.is_empty() || at.branch == into {
        return Err(format!("the checkout is on {}, not on a branch of its own", if at.branch.is_empty() { "no branch" } else { into }));
    }
    if at.head != head || at.dirty > 0 {
        return Err("the checkout changed since its checks ran".into());
    }
    let by = protected_by(&list_protected_branches(dir.to_string()), &at.branch);
    if !by.is_empty() {
        return Err(format!("{} is protected by {by} in .episko/episko.toml", at.branch));
    }
    // Never forced: a remote branch that moved on is somebody's work, and git refuses.
    let spec = format!("{head}:refs/heads/{}", at.branch);
    let o = git_run(git_cmd(dir, &["push", remote, &spec]), 120)?;
    if !o.status.success() {
        let err = String::from_utf8_lossy(&o.stderr);
        return Err(format!("git push was refused: {}", err.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("no reason given").trim()));
    }
    let _ = read(dir, &["branch", &format!("--set-upstream-to={remote}/{}", at.branch)]);
    Ok(at.branch)
}

#[tauri::command(async)]
pub(crate) fn land_state(workdir: String, into: String, account: Option<String>) -> Result<LandState, String> {
    state(&workdir, &remote(&workdir, account.as_deref()), &into)
}

/// Publishes the checked commit `head` under the checkout's own branch, and nothing that came after it.
#[tauri::command(async)]
pub(crate) fn land_push(workdir: String, into: String, head: String, account: Option<String>) -> Result<String, String> {
    if !is_oid(&head) {
        return Err("a push names the full commit its checks ran on".into());
    }
    push(&workdir, &remote(&workdir, account.as_deref()), &into, &head)
}

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub(crate) struct LandPr {
    number: i64,
    url: String,
    existed: bool,
}

fn pr_of(v: &Value, existed: bool) -> Option<LandPr> {
    Some(LandPr { number: v.get("number")?.as_i64()?, url: v.get("html_url")?.as_str()?.to_string(), existed })
}

/// The open pull request of `branch` into `into`, or a new one.
#[tauri::command(async)]
pub(crate) fn land_pr(root: String, branch: String, into: String, title: String, body: String, account: Option<String>) -> Result<LandPr, String> {
    branch_ok(&root, &branch)?;
    branch_ok(&root, &into)?;
    let acct = account.as_deref();
    let slug = slug_for(&root, acct)?;
    let owner = slug.split('/').next().unwrap_or_default();
    let q = |s: &str| s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-._~/".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect::<String>();
    let open = crate::github::gh(&root, acct, &["api", &format!("repos/{slug}/pulls?state=open&head={owner}:{}&base={}", q(&branch), q(&into))])?;
    if let Some(pr) = serde_json::from_str::<Value>(&open).ok().and_then(|l| pr_of(l.get(0)?, true)) {
        return Ok(pr);
    }
    let made = api(&root, acct, "POST", &format!("repos/{slug}/pulls"), &json!({ "title": title, "head": branch, "base": into, "body": body }))?;
    crate::github::gh_invalidate(root);
    pr_of(&made, false).ok_or_else(|| "GitHub made the pull request but did not name it".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git(dir: &std::path::Path, args: &[&str]) -> String {
        read(&dir.to_string_lossy(), args).unwrap_or_else(|e| panic!("git {args:?}: {e}"))
    }
    /// A bare remote with `dev`, and a clone on its own branch with one commit.
    fn setup() -> (std::path::PathBuf, String) {
        let top = crate::testutil::scratch_dir();
        let (bare, work) = (top.join("origin.git"), top.join("work"));
        git(&top, &["init", "-q", "--bare", "-b", "dev", &bare.to_string_lossy()]);
        git(&top, &["clone", "-q", &bare.to_string_lossy(), &work.to_string_lossy()]);
        for (k, v) in [("user.email", "t@example.com"), ("user.name", "t"), ("commit.gpgsign", "false")] {
            git(&work, &["config", k, v]);
        }
        git(&work, &["checkout", "-q", "-B", "dev"]);
        commit(&work, "a.txt");
        git(&work, &["push", "-q", "-u", "origin", "dev"]);
        git(&work, &["checkout", "-q", "-b", "agent/x"]);
        commit(&work, "b.txt");
        let head = git(&work, &["rev-parse", "HEAD"]);
        (work, head)
    }
    fn commit(work: &std::path::Path, name: &str) {
        std::fs::write(work.join(name), name).unwrap();
        git(work, &["add", "."]);
        git(work, &["commit", "-q", "-m", name]);
    }

    #[test]
    fn state_counts_against_the_remote_and_push_publishes_only_the_checked_commit() {
        let (work, head) = setup();
        let d = work.to_string_lossy().to_string();
        let at = state(&d, "origin", "dev").unwrap();
        assert_eq!((at.branch.as_str(), at.ahead, at.behind, at.dirty), ("agent/x", 1, 0, 0));
        assert_eq!(push(&d, "origin", "dev", &head).unwrap(), "agent/x");
        assert_eq!(git(&work, &["ls-remote", "origin", "refs/heads/agent/x"]).split_whitespace().next(), Some(head.as_str()));
        // Moved on since the checks: refused, and the remote keeps what was checked.
        commit(&work, "c.txt");
        assert!(push(&d, "origin", "dev", &head).unwrap_err().contains("changed since"));
        assert!(git(&work, &["ls-remote", "origin", "refs/heads/agent/x"]).starts_with(&head));
    }

    #[test]
    fn push_refuses_dirt_the_target_itself_and_a_protected_branch() {
        let (work, head) = setup();
        let d = work.to_string_lossy().to_string();
        std::fs::write(work.join("b.txt"), "edited").unwrap();
        assert!(push(&d, "origin", "dev", &head).unwrap_err().contains("changed since"));
        git(&work, &["checkout", "-q", "b.txt"]);
        assert!(push(&d, "origin", "--all", &head).is_err(), "a target is never an option");
        git(&work, &["checkout", "-q", "dev"]);
        let dev = git(&work, &["rev-parse", "HEAD"]);
        assert!(push(&d, "origin", "dev", &dev).unwrap_err().contains("not on a branch of its own"));

        git(&work, &["checkout", "-q", "-b", "release/1"]);
        std::fs::create_dir_all(work.join(".episko")).unwrap();
        std::fs::write(work.join(".episko/episko.toml"), "[branches]\nprotect = [\"release/*\"]\n").unwrap();
        git(&work, &["add", "."]);
        git(&work, &["commit", "-q", "-m", "protect"]);
        let rel = git(&work, &["rev-parse", "HEAD"]);
        assert!(push(&d, "origin", "dev", &rel).unwrap_err().contains("protected by release/*"));
        assert_eq!(git(&work, &["ls-remote", "origin", "refs/heads/release/1"]), "");
    }

    #[test]
    fn a_remote_branch_that_moved_on_is_never_overwritten() {
        let (work, head) = setup();
        let d = work.to_string_lossy().to_string();
        commit(&work, "theirs.txt");
        git(&work, &["push", "-q", "origin", "HEAD:refs/heads/agent/x"]);
        let theirs = git(&work, &["rev-parse", "HEAD"]);
        git(&work, &["reset", "-q", "--hard", &head]);
        commit(&work, "ours.txt");
        let ours = git(&work, &["rev-parse", "HEAD"]);
        assert!(push(&d, "origin", "dev", &ours).unwrap_err().contains("refused"));
        assert!(git(&work, &["ls-remote", "origin", "refs/heads/agent/x"]).starts_with(&theirs));
    }

    #[test]
    fn a_pull_request_is_read_from_the_list_and_from_the_answer() {
        let v = json!({ "number": 7, "html_url": "https://github.com/o/r/pull/7" });
        assert_eq!(pr_of(&v, true), Some(LandPr { number: 7, url: "https://github.com/o/r/pull/7".into(), existed: true }));
        assert_eq!(pr_of(&json!({ "message": "Validation Failed" }), false), None);
    }
}
