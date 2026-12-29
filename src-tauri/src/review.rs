// A pull request reviewed inside the app: the forge's read of it, the diff from the user's own
// clone (fetching objects, never refs), and the writes a review makes. Every write is something
// the user pressed; nothing here posts on its own.

use crate::codehost::*;
use crate::git::{cap_patch_whole, git_cmd, git_run};
use crate::hosts::forge_for;
use crate::work::gh_invalidate;

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub(crate) struct PrDiff {
    pub patch: String,
    pub truncated: bool,
    pub dropped: usize, // files past even the stubs' cap: in no list, so counted here
}

// ---------- the read ----------

/// Everything the review pane draws. Never an error: a PR that cannot be read is one quiet
/// panel with the reason, the way `gh_issue` answers.
#[tauri::command]
pub(crate) async fn pr_review(root: String, number: i64, account: Option<String>) -> PrReview {
    if let Err(e) = valid_number(number) {
        return PrReview::unavailable(number, e);
    }
    tauri::async_runtime::spawn_blocking(move || {
        forge_for(&root, account.as_deref())
            .and_then(|f| f.pulls.review(number))
            .unwrap_or_else(|e| PrReview::unavailable(number, e))
    })
    .await
    .unwrap_or_else(|e| PrReview::unavailable(number, format!("task failed: {e}")))
}

// ---------- the diff, from the user's own clone ----------

/// A full object id, SHA-1 or SHA-256. Anything shorter is ambiguous and anything else could
/// reach git's argv as a flag or a revision expression.
pub(crate) fn is_oid(s: &str) -> bool {
    matches!(s.len(), 40 | 64) && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn has_commit(root: &str, oid: &str) -> bool {
    let probe = format!("{oid}^{{commit}}");
    git_cmd(root, &["cat-file", "-e", &probe]).output().is_ok_and(|o| o.status.success())
}

/// Bring `oids` into the object store without naming them: no ref is written, FETCH_HEAD
/// included, since this is the user's repo and their refs are theirs. Submodules and
/// auto-maintenance are kept out of it for the same reason.
fn fetch_objects(root: &str, remote: &str, what: &[&str]) -> Result<(), String> {
    let mut args = vec![
        "-c", "gc.auto=0", "-c", "maintenance.auto=false",
        "fetch", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", "--quiet", "--", remote,
    ];
    args.extend_from_slice(what);
    let out = git_run(git_cmd(root, &args), 45)?;
    if out.status.success() {
        return Ok(());
    }
    let err = String::from_utf8_lossy(&out.stderr);
    Err(err.lines().find(|l| !l.trim().is_empty()).unwrap_or("git fetch failed").trim().to_string())
}

fn ensure_objects(root: &str, number: i64, oids: &[&str]) -> Result<(), String> {
    let missing: Vec<&str> = oids.iter().copied().filter(|o| !has_commit(root, o)).collect();
    if missing.is_empty() {
        return Ok(());
    }
    // git needs no forge to answer, so a host nobody can name still leaves `origin`.
    let (remote, pull) = match forge_for(root, None) {
        Ok(f) => (f.pulls.fetch_remote(), f.pulls.pull_ref(number)),
        Err(_) => ("origin".to_string(), format!("+refs/pull/{number}/head")),
    };
    let by_oid = fetch_objects(root, &remote, &missing);
    // A fork's head is only reachable from the base repo through the PR's own ref.
    if by_oid.is_err() || missing.iter().any(|o| !has_commit(root, o)) {
        let _ = fetch_objects(root, &remote, &[&pull]);
    }
    match missing.iter().find(|o| !has_commit(root, o)) {
        None => Ok(()),
        Some(o) => Err(match by_oid {
            Err(e) => format!("commit {} is not in this clone and {remote} would not give it: {e}", &o[..7]),
            Ok(()) => format!("commit {} is not in this clone and {remote} does not have it", &o[..7]),
        }),
    }
}

/// The diff for a PR (`base...head`: against the merge base, as GitHub shows it and anchors
/// its comments) or for "changes since" (`from head`). Prefixes pinned against `diff.noprefix`.
pub(crate) fn diff_args<'a>(revs: &[&'a str], ignore_ws: bool) -> Vec<&'a str> {
    let mut a = vec![
        "-c", "core.quotepath=false", "--no-optional-locks", "diff", "--no-color", "--no-ext-diff", "-M",
        "--src-prefix=a/", "--dst-prefix=b/",
    ];
    if ignore_ws {
        a.push("-w");
    }
    a.extend_from_slice(revs);
    a.push("--");
    a
}

/// What a review reads at once; past it a file is its header and its counts, never cut mid-file.
const REVIEW_PATCH_CAP: usize = 16_000_000;

#[tauri::command]
pub(crate) async fn pr_diff(
    root: String,
    number: i64,
    base_oid: String,
    head_oid: String,
    from_oid: Option<String>,
    ignore_ws: bool,
) -> Result<PrDiff, String> {
    valid_number(number)?;
    tauri::async_runtime::spawn_blocking(move || pr_diff_in(&root, number, &base_oid, &head_oid, from_oid.as_deref(), ignore_ws))
        .await
        .map_err(|e| format!("git task failed: {e}"))?
}

fn pr_diff_in(root: &str, number: i64, base: &str, head: &str, from: Option<&str>, ignore_ws: bool) -> Result<PrDiff, String> {
    if ![base, head].iter().chain(from.iter()).all(|o| is_oid(o)) {
        return Err("a pull request's commits are addressed by full object ids".into());
    }
    let mut need = vec![base, head];
    need.extend(from);
    ensure_objects(root, number, &need)?;
    let range = format!("{base}...{head}");
    let revs = match from {
        Some(f) => vec![f, head],
        None => vec![range.as_str()],
    };
    let out = git_run(git_cmd(root, &diff_args(&revs, ignore_ws)), 45)?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(err.lines().find(|l| !l.trim().is_empty()).unwrap_or("git diff failed").trim().to_string());
    }
    let mut patch = String::from_utf8_lossy(&out.stdout).into_owned();
    let (truncated, dropped) = cap_patch_whole(&mut patch, REVIEW_PATCH_CAP);
    Ok(PrDiff { patch, truncated, dropped })
}

/// A path as a tree lookup takes it: relative, inside the tree, and never read as a flag.
pub(crate) fn is_tree_path(p: &str) -> bool {
    !p.is_empty()
        && !p.starts_with(['-', '/', '\\'])
        && !p.contains(':')
        && !p.split(['/', '\\']).any(|seg| seg == "..")
}

const BLOB_CAP: usize = 2_000_000;

/// One file at one commit, for "expand context". `cat-file blob` rather than `show`: the raw
/// bytes, with no textconv between the file and the diff it has to line up with.
#[tauri::command]
pub(crate) async fn pr_blob(root: String, oid: String, path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !is_oid(&oid) || !is_tree_path(&path) {
            return Err("a file is read by full commit id and a path inside the repository".into());
        }
        let spec = format!("{oid}:{path}");
        let out = git_run(git_cmd(&root, &["--no-optional-locks", "cat-file", "blob", &spec]), 20)?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr);
            return Err(err.lines().find(|l| !l.trim().is_empty()).unwrap_or("git cat-file failed").trim().to_string());
        }
        if out.stdout.len() > BLOB_CAP {
            return Err(format!("{path} is over 2 MB"));
        }
        if out.stdout.contains(&0) {
            return Err(format!("{path} is binary"));
        }
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    })
    .await
    .map_err(|e| format!("git task failed: {e}"))?
}

// ---------- the writes ----------

pub(crate) fn valid_event(event: &str) -> bool {
    matches!(event, "COMMENT" | "APPROVE" | "REQUEST_CHANGES")
}

/// One write, off the main thread. Everything read about the repo is forgotten afterwards even
/// when it failed: a write that ran out of time may still have landed.
async fn write<T: Send + 'static>(
    root: String,
    account: Option<String>,
    f: impl FnOnce(&Forge) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let said = f(&forge_for(&root, account.as_deref())?);
        gh_invalidate(root);
        said
    })
    .await
    .map_err(|e| format!("task failed: {e}"))?
}

/// Submit a review with its comments. Answers the review's URL.
#[tauri::command]
pub(crate) async fn pr_submit_review(
    root: String,
    number: i64,
    commit_id: String,
    event: String,
    body: String,
    comments: Vec<DraftComment>,
    account: Option<String>,
) -> Result<String, String> {
    valid_number(number)?;
    if !valid_event(&event) {
        return Err(format!("{event:?} is not a review verdict"));
    }
    if !is_oid(&commit_id) {
        return Err("a review is anchored to a full commit id".into());
    }
    if comments.iter().any(|c| c.path.is_empty() || c.body.trim().is_empty()) {
        return Err("every comment needs a file and some text".into());
    }
    write(root, account, move |f| {
        can_carry(&f.label, f.caps, &comments)?;
        f.pulls.submit(number, &ReviewAsk { commit_id: &commit_id, event: &event, body: &body, comments: &comments })
    })
    .await
}

/// Refused whole before anything is posted: an adapter would have to drop what it cannot place.
fn can_carry(label: &str, caps: Caps, comments: &[DraftComment]) -> Result<(), String> {
    if !caps.review_extras && comments.iter().any(|c| c.line.is_none()) {
        return Err(format!("{label} takes no comment on a whole file; put it on a line"));
    }
    if !caps.ranges && comments.iter().any(|c| c.start_line.is_some()) {
        return Err(format!("{label} takes no comment over several lines; put it on one"));
    }
    Ok(())
}

/// A number reaches gh's argv (`pr ready <n>`), where a negative one would read as a flag.
fn valid_number(n: i64) -> Result<(), String> {
    if n > 0 { Ok(()) } else { Err(format!("#{n} is not a pull request")) }
}

fn nonempty(body: &str) -> Result<(), String> {
    if body.trim().is_empty() { Err("an empty comment says nothing".into()) } else { Ok(()) }
}

#[tauri::command]
pub(crate) async fn pr_reply(root: String, number: i64, comment_id: i64, body: String, account: Option<String>) -> Result<(), String> {
    valid_number(number)?;
    nonempty(&body)?;
    write(root, account, move |f| f.pulls.reply(number, comment_id, &body)).await
}

#[tauri::command]
pub(crate) async fn pr_resolve(root: String, thread_id: String, resolve: bool, account: Option<String>) -> Result<(), String> {
    if thread_id.is_empty() {
        return Err("no thread to resolve".into());
    }
    write(root, account, move |f| f.pulls.resolve(&thread_id, resolve)).await
}

#[tauri::command]
pub(crate) async fn pr_comment(root: String, number: i64, body: String, account: Option<String>) -> Result<(), String> {
    valid_number(number)?;
    nonempty(&body)?;
    write(root, account, move |f| f.pulls.comment(number, &body)).await
}

#[tauri::command]
pub(crate) async fn pr_merge(
    root: String,
    number: i64,
    method: String,
    head_oid: String,
    delete_branch: bool,
    account: Option<String>,
) -> Result<String, String> {
    valid_number(number)?;
    if !matches!(method.as_str(), "merge" | "squash" | "rebase") {
        return Err(format!("{method:?} is not a merge method"));
    }
    if !is_oid(&head_oid) {
        return Err("a merge is guarded by the full head commit id".into());
    }
    write(root.clone(), account, move |f| merge_in(f.pulls.as_ref(), &root, number, &method, &head_oid, delete_branch)).await
}

/// Merge, guarded by the head that was reviewed, then delete the branch if every rule allows it.
/// One policy for every forge, so none may be asked to delete the branch as part of its merge;
/// and through the API, since `gh pr merge --delete-branch` switches the checkout.
fn merge_in(pulls: &dyn CodeReview, root: &str, number: i64, method: &str, head: &str, delete: bool) -> Result<String, String> {
    pulls.merge(number, method, head)?;
    let merged = format!("merged #{number} ({method})");
    if !delete {
        return Ok(merged);
    }
    let branch = match pulls.deletable_head(number) {
        Ok(Some(b)) => b,
        Ok(None) => return Ok(format!("{merged}; branch kept (it is a fork's, or the default branch)")),
        Err(e) => return Ok(format!("{merged}; branch kept, its PR could not be read: {e}")),
    };
    let by = crate::git::protected_by(&crate::git::list_protected_branches(root.to_string()), &branch);
    if !by.is_empty() {
        return Ok(format!("{merged}; {branch} kept (protected by {by} in .episko/episko.toml)"));
    }
    // A branch other PRs target is long-lived (`dev`), and deleting it closes every one of them.
    if pulls.is_a_base(&branch) != Ok(false) {
        return Ok(format!("{merged}; {branch} kept (other pull requests target it, or that could not be checked)"));
    }
    Ok(match pulls.delete_branch(&branch) {
        Ok(()) => format!("{merged}; deleted {branch}"),
        Err(e) => format!("{merged}; {branch} kept: {e}"),
    })
}

#[tauri::command]
pub(crate) async fn pr_ready(root: String, number: i64, ready: bool, account: Option<String>) -> Result<(), String> {
    valid_number(number)?;
    write(root, account, move |f| f.pulls.set_ready(number, ready)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::{git, scratch_dir};
    use std::path::Path;

    #[test]
    fn only_a_full_object_id_reaches_git() {
        let sha1 = "a".repeat(40);
        assert!(is_oid(&sha1) && is_oid(&"0".repeat(64)));
        for bad in ["--upload-pack=x", "HEAD", "abc1234", "", &"g".repeat(40), &format!("{sha1}^")] {
            assert!(!is_oid(bad), "{bad:?}");
        }
    }

    #[test]
    fn a_tree_path_stays_inside_the_tree() {
        assert!(is_tree_path("src/a.rs") && is_tree_path("a..b/c"));
        for bad in ["", "/etc/passwd", "-x", "../x", "a/../../x", "C:\\x", "a\\..\\x"] {
            assert!(!is_tree_path(bad), "{bad:?}");
        }
    }

    /// A forge that merges, then answers the three questions as it was told to.
    struct Fake {
        merge: Result<(), String>,
        head: Result<Option<String>, String>,
        base: Result<bool, String>,
        deleted: std::sync::Mutex<Vec<String>>,
    }
    #[rustfmt::skip]
    impl CodeReview for Fake {
        fn pulls(&self) -> Result<Listed<GhThread>, String> { unreachable!() }
        fn pull(&self, _: i64) -> Result<GhIssueRead, String> { unreachable!() }
        fn claim_pull(&self, _: i64, _: &ClaimAsk) -> ClaimOutcome { unreachable!() }
        fn release_pull(&self, _: i64, _: &ClaimAsk) -> ClaimOutcome { unreachable!() }
        fn merged(&self) -> Result<Listed<MergedPr>, String> { unreachable!() }
        fn protected(&self) -> Result<Vec<String>, String> { unreachable!() }
        fn review(&self, _: i64) -> Result<PrReview, String> { unreachable!() }
        fn open_pull(&self, _: &str, _: &str, _: &str, _: &str) -> Result<OpenedPr, String> {
            unreachable!()
        }
        fn comment(&self, _: i64, _: &str) -> Result<(), String> { unreachable!() }
        fn submit(&self, _: i64, _: &ReviewAsk) -> Result<String, String> { unreachable!() }
        fn merge(&self, _: i64, _: &str, _: &str) -> Result<(), String> { self.merge.clone() }
        fn deletable_head(&self, _: i64) -> Result<Option<String>, String> { self.head.clone() }
        fn is_a_base(&self, _: &str) -> Result<bool, String> { self.base.clone() }
        fn delete_branch(&self, b: &str) -> Result<(), String> { self.deleted.lock().unwrap().push(b.into()); Ok(()) }
    }

    #[test]
    fn a_merged_branch_is_deleted_only_when_every_rule_allows_it() {
        let dir = scratch_dir();
        git(&dir, &["init", "-q"]);
        std::fs::create_dir_all(dir.join(".episko")).unwrap();
        std::fs::write(dir.join(".episko/episko.toml"), "[branches]\nprotect = [\"dev\"]\n").unwrap();
        let root = dir.to_string_lossy().to_string();
        let no = |s: &str| Err(s.to_string());
        let run = |merge: Result<(), String>, head: Result<Option<&str>, String>, base, delete| {
            let f = Fake { merge, head: head.map(|h| h.map(String::from)), base, deleted: Default::default() };
            let said = merge_in(&f, &root, 7, "squash", "h", delete);
            (said, f.deleted.into_inner().unwrap())
        };
        assert_eq!(run(Ok(()), Ok(Some("feat/x")), Ok(false), true), (Ok("merged #7 (squash); deleted feat/x".into()), vec!["feat/x".to_string()]));
        assert_eq!(run(no("refused"), Ok(Some("feat/x")), Ok(false), true), (Err("refused".to_string()), vec![]), "nothing follows a merge that failed");
        for (head, base, delete, why) in [
            (Ok(Some("feat/x")), Ok(false), false, "(squash)"),
            (Ok(None), Ok(false), true, "a fork's"),
            (Err("offline".to_string()), Ok(false), true, "offline"),
            (Ok(Some("dev")), Ok(false), true, "protected by dev"),
            (Ok(Some("feat/x")), Ok(true), true, "target it"),
            (Ok(Some("feat/x")), Err("offline".to_string()), true, "could not be checked"),
        ] {
            let (said, deleted) = run(Ok(()), head, base, delete);
            let said = said.expect("the merge itself landed");
            assert!(said.contains(why) && deleted.is_empty(), "{said} {deleted:?}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_comment_the_forge_cannot_place_stops_the_whole_review() {
        let c = |line, start_line| DraftComment { path: "a".into(), body: "b".into(), line, side: None, start_line, start_side: None };
        let all = Caps { ranges: true, review_extras: true, ..Caps::default() };
        let cs = [c(Some(3), None), c(Some(9), Some(7)), c(None, None)];
        assert!(can_carry("Forgejo", all, &cs).is_ok());
        assert!(can_carry("Forgejo", Caps { ranges: true, ..Caps::default() }, &cs).unwrap_err().contains("whole file"));
        assert!(can_carry("Forgejo", Caps::default(), &cs[..2]).unwrap_err().contains("several lines"));
        assert!(can_carry("Forgejo", Caps::default(), &cs[..1]).is_ok());
    }

    #[test]
    fn only_a_known_verdict_is_sent() {
        assert!(valid_event("REQUEST_CHANGES") && !valid_event("approve") && !valid_event("DISMISS"));
    }

    fn commit(dir: &Path, msg: &str) {
        git(dir, &["add", "-A"]);
        git(dir, &["-c", "user.email=t@example.com", "-c", "user.name=T", "-c", "commit.gpgsign=false", "commit", "-q", "-m", msg]);
    }
    fn head(dir: &Path) -> String {
        let o = std::process::Command::new("git").current_dir(dir).args(["rev-parse", "HEAD"]).output().unwrap();
        String::from_utf8_lossy(&o.stdout).trim().to_string()
    }
    fn refs(dir: &Path) -> String {
        let o = std::process::Command::new("git").current_dir(dir).args(["for-each-ref"]).output().unwrap();
        String::from_utf8_lossy(&o.stdout).to_string()
    }

    #[test]
    fn a_pull_requests_diff_is_against_the_merge_base_and_fetches_without_a_ref() {
        let up = scratch_dir();
        git(&up, &["init", "-q", "-b", "main"]);
        std::fs::write(up.join("f.txt"), "one\n").unwrap();
        commit(&up, "one");
        let base_start = head(&up);
        git(&up, &["switch", "-q", "-c", "feat"]);
        std::fs::write(up.join("f.txt"), "one\ntwo\n").unwrap();
        commit(&up, "two");
        let mid = head(&up);
        std::fs::write(up.join("g.txt"), "new\n").unwrap();
        commit(&up, "three");
        let tip = head(&up);
        git(&up, &["switch", "-q", "main"]);
        std::fs::write(up.join("m.txt"), "main moved\n").unwrap();
        commit(&up, "main moves on");
        let base = head(&up);

        let clone_parent = scratch_dir();
        let src = up.to_string_lossy().to_string();
        git(&clone_parent, &["clone", "-q", "--no-local", "--single-branch", "-b", "main", &src, "c"]);
        let c = clone_parent.join("c");
        let root = c.to_string_lossy().to_string();
        let before = refs(&c);
        assert!(!has_commit(&root, &tip), "the clone starts without the PR's commits");

        let d = pr_diff_in(&root, 1, &base, &tip, None, false).unwrap();
        assert!(!d.truncated);
        assert!(d.patch.contains("diff --git a/f.txt b/f.txt") && d.patch.contains("+two"));
        assert!(d.patch.contains("diff --git a/g.txt b/g.txt"));
        assert!(!d.patch.contains("m.txt"), "three dots: main's own progress is not the PR's");
        assert_eq!(refs(&c), before, "objects were fetched, no ref was written");
        assert!(!c.join(".git/FETCH_HEAD").exists());

        let since = pr_diff_in(&root, 1, &base, &tip, Some(&mid), false).unwrap();
        assert!(since.patch.contains("g.txt") && !since.patch.contains("f.txt"), "{}", since.patch);
        assert!(pr_diff_in(&root, 1, &base_start, &tip, Some("HEAD"), false).is_err());
        assert!(pr_diff_in(&root, 1, "--upload-pack=x", &tip, None, false).is_err());
        assert!(pr_diff_in(&root, 1, &base, &tip[..12], None, false).is_err());

        let ghost = "1".repeat(40);
        let e = pr_diff_in(&root, 1, &base, &ghost, None, false).unwrap_err();
        assert!(e.contains("1111111"), "{e}");
        assert_eq!(refs(&c), before, "a failed fetch and its refs/pull retry write nothing either");

        assert_eq!(std::fs::read_to_string(c.join("f.txt")).unwrap().replace("\r\n", "\n"), "one\n", "the working tree is untouched");
        let _ = std::fs::remove_dir_all(&up);
        let _ = std::fs::remove_dir_all(&clone_parent);
    }

    #[test]
    fn a_blob_is_text_under_the_cap_or_an_error() {
        let dir = scratch_dir();
        git(&dir, &["init", "-q"]);
        std::fs::write(dir.join("a.txt"), "hello\n").unwrap();
        std::fs::write(dir.join("bin"), [0u8, 1, 2]).unwrap();
        commit(&dir, "x");
        let (root, oid) = (dir.to_string_lossy().to_string(), head(&dir));
        let read = |p: &str| tauri::async_runtime::block_on(pr_blob(root.clone(), oid.clone(), p.into()));
        assert_eq!(read("a.txt").unwrap(), "hello\n");
        assert!(read("bin").unwrap_err().contains("binary"));
        assert!(read("../a.txt").is_err() && read("nope.txt").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
