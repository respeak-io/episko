// The commands behind issues, pull requests and claims, whichever forge holds them, with the
// caches above them; plus the project's own claim policy and keep list (.episko/episko.toml).

use std::time::Duration;

use crate::codehost::*;
use crate::github_pr;
use crate::hosts::forge_for;

const TTL: Duration = Duration::from_secs(60);

static THREADS: Cache<GhResult> = Cache::new(usize::MAX);
static PULLS: Cache<Result<Listed<GhThread>, String>> = Cache::new(usize::MAX);
static MERGED: Cache<MergedPrs> = Cache::new(usize::MAX);
static PROTECTED: Cache<ProtectedBranches> = Cache::new(usize::MAX);
/// Capped where the others are bounded by the projects you open: this one is keyed by thread,
/// and a body with its comments is the largest entry any of them holds.
static ISSUES: Cache<GhIssueRead> = Cache::new(64);

/// Below the root, so [`Cache::drop_root`] finds it; by account, since each sees another repo.
pub(crate) fn cache_key(root: &str, account: Option<&str>) -> String {
    format!("{root}\u{0}{}", account.unwrap_or_default())
}

// ---------- reads ----------

/// The open pull requests, one read for the board and `dep_report`: slow on some forges.
pub(crate) fn pulls(root: &str, account: Option<&str>, force: bool, forge: &Forge) -> Result<Listed<GhThread>, String> {
    PULLS.get_or(&cache_key(root, account), TTL, force, |_| true, || forge.pulls.pulls())
}

/// Open issues and PRs for the repo at `root`, cached for TTL. `force` bypasses the
/// cache for an explicit refresh only; a repaint must never become a network call.
#[tauri::command]
pub(crate) async fn gh_threads(root: String, force: bool, account: Option<String>) -> GhResult {
    tauri::async_runtime::spawn_blocking(move || {
        let acct = account.as_deref();
        THREADS.get_or(&cache_key(&root, acct), TTL, force, |_| true, || {
            let forge = match forge_for(&root, acct) {
                Ok(f) => f,
                Err(e) => return GhResult::unavailable(e),
            };
            // Independent reads, each a round trip of its own. A panicking one folds into its
            // own failure only.
            std::thread::scope(|s| {
                let issues = s.spawn(|| forge.issues.issues());
                let prs = s.spawn(|| pulls(&root, acct, force, &forge));
                let viewer = s.spawn(|| forge.issues.viewer());
                board(
                    issues.join().unwrap_or_else(|_| Err("the read panicked".into())),
                    prs.join().unwrap_or_else(|_| Err("the read panicked".into())),
                    viewer.join().unwrap_or(None),
                )
            })
        })
    })
    .await
    .unwrap_or_else(|e| GhResult::unavailable(format!("task failed: {e}")))
}

/// Either half is still a useful board, as long as it says that the other is missing.
fn board(issues: Result<Listed<GhThread>, String>, prs: Result<Listed<GhThread>, String>, viewer: Option<String>) -> GhResult {
    if let (Err(e), Err(_)) = (&issues, &prs) {
        return GhResult::unavailable(e.clone());
    }
    let mut out = GhResult { available: true, reason: None, threads: vec![], viewer, problems: vec![] };
    for (what, half) in [("issues", issues), ("pull requests", prs)] {
        match half {
            Ok(l) => {
                out.threads.extend(l.items);
                out.problems.extend(l.problem);
            }
            Err(e) => out.problems.push(format!("the {what} could not be read: {e}")),
        }
    }
    out
}

/// Drop a repo's cached reads so the next call goes to the network. Every cache:
/// a refresh is one question, and switching the account a project reads as must not
/// leave a board of the new identity beside a triage list of the old one.
#[tauri::command]
pub(crate) fn gh_invalidate(root: String) {
    THREADS.drop_root(&root);
    PULLS.drop_root(&root);
    MERGED.drop_root(&root);
    PROTECTED.drop_root(&root);
    ISSUES.drop_root(&root);
    github_pr::drop_root(&root);
}

// ---------- writes ----------

/// Claim a thread: assign yourself and/or leave one comment that is edited in place.
/// Every part is independent and best-effort; a claim is recorded, never enforced.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri command parameters are the frontend wire format.
pub(crate) async fn gh_claim(
    root: String,
    number: i64,
    kind: String,
    assign: bool,
    comment: bool,
    label: String,
    body: String,
    account: Option<String>,
) -> ClaimOutcome {
    let body = comment.then_some(body);
    claim_write(root, account, assign, label, body, move |f, ask| {
        if kind == "pr" { f.pulls.claim_pull(number, ask) } else { f.issues.claim_issue(number, ask) }
    })
    .await
}

/// Release a claim once the agent ended without pushing: a claim never released tells a
/// colleague someone is working on what nobody is. Undoes only what the claim wrote
/// (`unassign` and `label` come from the frontend's ledger), never a blanket reset.
#[tauri::command]
pub(crate) async fn gh_release(
    root: String,
    number: i64,
    kind: String,
    unassign: bool,
    label: String,
    body: String,
    account: Option<String>,
) -> ClaimOutcome {
    let body = (!body.is_empty()).then_some(body);
    claim_write(root, account, unassign, label, body, move |f, ask| {
        if kind == "pr" { f.pulls.release_pull(number, ask) } else { f.issues.release_issue(number, ask) }
    })
    .await
}

async fn claim_write(
    root: String,
    account: Option<String>,
    assign: bool,
    label: String,
    body: Option<String>,
    f: impl FnOnce(&Forge, &ClaimAsk) -> ClaimOutcome + Send + 'static,
) -> ClaimOutcome {
    let failed = |e: String| ClaimOutcome { problems: vec![e], ..Default::default() };
    tauri::async_runtime::spawn_blocking(move || {
        let comment = body.map(|b| format!("{CLAIM_MARKER}\n{b}"));
        let ask = ClaimAsk { assign, label: &label, comment: comment.as_deref() };
        let out = forge_for(&root, account.as_deref()).map_or_else(failed, |forge| f(&forge, &ask));
        gh_invalidate(root);
        out
    })
    .await
    .unwrap_or_else(|e| failed(format!("task failed: {e}")))
}

/// Which branches had their pull request merged: the evidence behind the deep-clean
/// pane's force-delete, since a squash merge leaves commits no local read can tell from
/// unshipped work. Cached for TTL: the pane re-reads on every repaint of its list.
#[tauri::command]
pub(crate) async fn gh_merged_prs(root: String, force: bool, account: Option<String>) -> MergedPrs {
    tauri::async_runtime::spawn_blocking(move || {
        let acct = account.as_deref();
        MERGED.get_or(&cache_key(&root, acct), TTL, force, |_| true, || {
            match forge_for(&root, acct).and_then(|f| f.pulls.merged()) {
                Err(e) => MergedPrs { available: false, reason: Some(e), prs: vec![] },
                Ok(l) => MergedPrs { available: true, reason: l.problem, prs: l.items },
            }
        })
    })
    .await
    .unwrap_or_default()
}

/// What the forge refuses to let anyone delete. Read-only evidence: it guards the REMOTE ref
/// and nothing local, so Episko's own list (`git::list_protected_branches`) is what stops a
/// local delete.
#[tauri::command]
pub(crate) async fn gh_protected_branches(root: String, force: bool, account: Option<String>) -> ProtectedBranches {
    tauri::async_runtime::spawn_blocking(move || {
        let acct = account.as_deref();
        PROTECTED.get_or(&cache_key(&root, acct), TTL, force, |_| true, || {
            match forge_for(&root, acct).and_then(|f| f.pulls.protected()) {
                Err(e) => ProtectedBranches { available: false, reason: Some(e), names: vec![] },
                Ok(names) => ProtectedBranches { available: true, reason: None, names },
            }
        })
    })
    .await
    .unwrap_or_default()
}

/// Close an issue, with a comment saying why. A destructive write, so the UI never does it on
/// one click and the comment is required.
#[tauri::command]
pub(crate) async fn gh_close_issue(
    root: String,
    number: i64,
    comment: String,
    account: Option<String>,
) -> Result<(), String> {
    let body = comment.trim().to_string();
    if body.is_empty() {
        return Err("a closing comment is required".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let said = forge_for(&root, account.as_deref())?.issues.close_issue(number, &body);
        gh_invalidate(root); // on a failure too: one that ran out of time may have landed
        said
    })
    .await
    .map_err(|e| format!("task failed: {e}"))?
}

/// One issue or pull request in full, pulled INTO the app by the queue's ⤢ instead of a browser.
/// Only a success is cached, on the TTL of the board it was opened from.
#[tauri::command]
pub(crate) async fn gh_issue(
    root: String,
    number: i64,
    kind: String,
    force: bool,
    account: Option<String>,
) -> GhIssueRead {
    tauri::async_runtime::spawn_blocking(move || {
        let acct = account.as_deref();
        let key = format!("{}\u{0}{kind}\u{0}{number}", cache_key(&root, acct));
        ISSUES.get_or(&key, TTL, force, |r| r.available, || {
            forge_for(&root, acct)
                .and_then(|f| if kind == "pr" { f.pulls.pull(number) } else { f.issues.issue(number) })
                .unwrap_or_else(|e| GhIssueRead::unavailable(number, &kind, e))
        })
    })
    .await
    .unwrap_or_else(|e| GhIssueRead::unavailable(0, "issue", format!("task failed: {e}")))
}

/// The checks of the board's pull requests, asked for after it has painted.
#[tauri::command]
pub(crate) async fn pr_checks(root: String, heads: Vec<PrHead>, force: bool, account: Option<String>) -> PrChecksRead {
    if heads.is_empty() {
        return PrChecksRead { available: true, ..Default::default() };
    }
    tauri::async_runtime::spawn_blocking(move || {
        checks_read(heads.len(), forge_for(&root, account.as_deref()).and_then(|f| f.ci.checks(&heads, force)))
    })
    .await
    .unwrap_or_else(|e| PrChecksRead { available: false, reason: Some(format!("task failed: {e}")), prs: vec![] })
}

fn checks_read(asked: usize, got: Result<Vec<PrChecks>, String>) -> PrChecksRead {
    match got {
        Err(e) => PrChecksRead { available: false, reason: Some(e), prs: vec![] },
        Ok(read) => PrChecksRead {
            available: true,
            reason: (read.len() < asked).then(|| format!("not read for {} of {asked} pull requests", asked - read.len())),
            prs: read.iter().map(PrChecks::row).collect(),
        },
    }
}

// ---------- the project's own policy ----------

/// ```toml
/// [claim]            # in .episko/episko.toml; a ceiling, never a default
/// assign = false     # this team uses assignment for planning
/// ```
#[derive(serde::Serialize, Debug, PartialEq)]
pub(crate) struct ClaimAllow {
    pub assign: bool,
    pub comment: bool,
    pub label: bool,
}

impl Default for ClaimAllow {
    fn default() -> Self {
        Self { assign: true, comment: true, label: true }
    }
}

/// Every field is `Option`: absent must mean "allowed", never `false`, so a serde default
/// on a bool would turn an incomplete policy into a lockout. Unknown keys are ignored.
#[derive(serde::Deserialize, Default)]
struct RawFile { claim: Option<RawClaim> }
#[derive(serde::Deserialize, Default)]
struct RawClaim {
    assign: Option<bool>,
    comment: Option<bool>,
    label: Option<bool>,
}

pub(crate) fn parse_allow(toml_text: &str) -> ClaimAllow {
    let mut a = ClaimAllow::default();
    // A malformed file must not lock a team out of their claims; forgiving on read, as tasks.rs is.
    let Ok(file) = toml::from_str::<RawFile>(toml_text) else { return a };
    let Some(c) = file.claim else { return a };
    if let Some(x) = c.assign { a.assign = x; }
    if let Some(x) = c.comment { a.comment = x; }
    if let Some(x) = c.label { a.label = x; }
    a
}

/// The project's claim policy; a missing or unreadable file is "everything allowed".
#[tauri::command(async)]
pub(crate) fn claim_policy(root: String) -> ClaimAllow {
    std::path::Path::new(&root)
        .join(".episko")
        .join("episko.toml")
        .pipe_read()
        .map(|t| parse_allow(&t))
        .unwrap_or_default()
}

// ---------- the keep list ----------
// "We decided #24 stays open" is a project fact, so it is committed, with who decided
// so the list is auditable. Written through `toml_edit` so a hand-written `[claim]`
// block and its comments survive, as tasks.rs does for tasks.toml.

fn episko_toml(root: &str) -> std::path::PathBuf {
    std::path::Path::new(root).join(".episko").join("episko.toml")
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq)]
pub(crate) struct KeptIssue {
    pub number: i64,
    pub who: String, // who decided; a record, not an anonymous blocklist
    pub at: String,  // ISO-8601 date, day resolution; the hour only churns the diff
}

/// Issues this project has decided to keep, so triage stops suggesting them.
#[tauri::command(async)]
pub(crate) fn list_kept(root: String) -> Vec<KeptIssue> {
    let Ok(text) = std::fs::read_to_string(episko_toml(&root)) else { return vec![] };
    let Ok(doc) = text.parse::<toml_edit::DocumentMut>() else { return vec![] };
    let Some(arr) = doc.get("triage").and_then(|t| t.get("keep")).and_then(|k| k.as_array()) else {
        return vec![];
    };
    arr.iter()
        .filter_map(|v| {
            let t = v.as_inline_table()?;
            Some(KeptIssue {
                number: t.get("number")?.as_integer()?,
                who: t.get("who").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                at: t.get("at").and_then(|x| x.as_str()).unwrap_or("").to_string(),
            })
        })
        .collect()
}

/// Add or remove one. `create` gates the very first write, as the digest's does: a new
/// committable file in someone's repo is a real side effect.
#[tauri::command(async)]
pub(crate) fn set_kept(
    root: String, number: i64, who: String, at: String, keep: bool, create: bool,
) -> Result<(), String> {
    let path = episko_toml(&root);
    if !path.is_file() {
        // Un-keeping what no file records is already true, and must not create one to say so.
        if !keep {
            return Ok(());
        }
        if !create {
            return Err("no .episko/episko.toml yet".into());
        }
    }
    let text = std::fs::read_to_string(&path).unwrap_or_default();
    let mut doc = text.parse::<toml_edit::DocumentMut>().map_err(|e| e.to_string())?;
    if doc.get("triage").is_none() {
        doc["triage"] = toml_edit::Item::Table(toml_edit::Table::new());
    }
    let tri = doc["triage"].as_table_mut().ok_or("triage is not a table")?;
    if tri.get("keep").is_none() {
        tri["keep"] = toml_edit::value(toml_edit::Array::new());
    }
    let arr = tri["keep"].as_array_mut().ok_or("triage.keep is not an array")?;
    // Drop any existing entry first, so a re-keep updates and an un-keep is the removal.
    arr.retain(|v| v.as_inline_table().and_then(|t| t.get("number")).and_then(|n| n.as_integer()) != Some(number));
    if keep {
        let mut t = toml_edit::InlineTable::new();
        t.insert("number", number.into());
        t.insert("who", who.into());
        t.insert("at", at.into());
        arr.push(toml_edit::Value::InlineTable(t));
    }
    // One entry per line; a readable diff is the point of committing this.
    for item in arr.iter_mut() {
        item.decor_mut().set_prefix("\n  ");
    }
    arr.set_trailing("\n");
    if arr.is_empty() {
        // An empty `keep = []` is noise; drop the table when the last one goes.
        tri.remove("keep");
        if tri.is_empty() {
            doc.remove("triage");
        }
    }
    let dir = path.parent().ok_or("bad root")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("toml.tmp");
    std::fs::write(&tmp, doc.to_string()).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

trait PipeRead { fn pipe_read(&self) -> Option<String>; } // lets claim_policy read as one expression
impl PipeRead for std::path::PathBuf {
    fn pipe_read(&self) -> Option<String> { std::fs::read_to_string(self).ok() }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::scratch_dir;

    #[test]
    fn keep_list_round_trips_and_records_who_decided() {
        // Committed, so auditable: `who` must round-trip.
        let d = scratch_dir();
        let r = d.to_string_lossy().to_string();
        assert!(set_kept(r.clone(), 24, "Tim".into(), "2026-07-31".into(), true, false).is_err());
        set_kept(r.clone(), 24, "Tim".into(), "2026-07-31".into(), true, true).unwrap();
        let l = list_kept(r.clone());
        assert_eq!(l.len(), 1);
        assert_eq!(l[0], KeptIssue { number: 24, who: "Tim".into(), at: "2026-07-31".into() });

        set_kept(r.clone(), 24, String::new(), String::new(), false, false).unwrap();
        assert!(list_kept(r.clone()).is_empty());
        let text = std::fs::read_to_string(d.join(".episko").join("episko.toml")).unwrap();
        assert!(!text.contains("keep"), "an empty keep list is noise: {text}");
    }

    #[test]
    fn keeping_the_same_issue_twice_updates_rather_than_duplicating() {
        let d = scratch_dir();
        let r = d.to_string_lossy().to_string();
        set_kept(r.clone(), 24, "Tim".into(), "2026-07-01".into(), true, true).unwrap();
        set_kept(r.clone(), 24, "Frederic".into(), "2026-07-31".into(), true, false).unwrap();
        let l = list_kept(r);
        assert_eq!(l.len(), 1);
        assert_eq!(l[0].who, "Frederic");
    }

    #[test]
    fn a_hand_written_claim_policy_survives_a_keep() {
        // [claim] may be hand-written with comments; toml_edit is what keeps them.
        let d = scratch_dir();
        let r = d.to_string_lossy().to_string();
        std::fs::create_dir_all(d.join(".episko")).unwrap();
        std::fs::write(d.join(".episko").join("episko.toml"),
            "# we use assignment for planning\n[claim]\nassign = false\n").unwrap();
        set_kept(r.clone(), 12, "Tim".into(), "2026-07-31".into(), true, false).unwrap();
        let text = std::fs::read_to_string(d.join(".episko").join("episko.toml")).unwrap();
        assert!(text.contains("# we use assignment for planning"), "comment eaten: {text}");
        assert!(!parse_allow(&text).assign, "the policy must still parse: {text}");
        assert_eq!(list_kept(r).len(), 1);
    }

    #[test]
    fn a_malformed_file_reads_as_an_empty_keep_list() {
        let d = scratch_dir();
        std::fs::create_dir_all(d.join(".episko")).unwrap();
        std::fs::write(d.join(".episko").join("episko.toml"), "not [ valid").unwrap();
        assert!(list_kept(d.to_string_lossy().to_string()).is_empty());
    }

    #[test]
    fn half_a_board_is_drawn_and_names_the_half_that_is_missing() {
        let of = |json| Ok(Listed::whole(crate::github::parse_prs(json)));
        let no = |e: &str| Err(e.to_string());
        let one = r#"[{"number":1}]"#;
        let r = board(no("issues are disabled"), of(one), Some("me".into()));
        assert!(r.available && r.threads.len() == 1 && r.viewer.is_some());
        assert_eq!(r.problems, ["the issues could not be read: issues are disabled"]);
        let r = board(of(one), no("timeout"), None);
        assert_eq!((r.available, r.problems.as_slice()), (true, &["the pull requests could not be read: timeout".to_string()][..]));
        let cut = Ok(Listed { items: vec![], problem: Some("cut short".into()) });
        assert_eq!(board(of(one), cut, None).problems, ["cut short"]);
        let r = board(no("not logged in"), no("not logged in either"), None);
        assert!(!r.available && r.problems.is_empty());
        assert_eq!(r.reason.as_deref(), Some("not logged in"));
    }

    #[test]
    fn a_pull_request_whose_checks_were_not_read_is_absent_and_counted() {
        let r = checks_read(3, Ok(vec![PrChecks { number: 4, checks: vec![] }]));
        assert!(r.available);
        assert_eq!(r.prs.iter().map(|p| (p.number, p.checks.total)).collect::<Vec<_>>(), [(4, 0)]);
        assert_eq!(r.reason.as_deref(), Some("not read for 2 of 3 pull requests"));
        assert_eq!(checks_read(1, Ok(vec![PrChecks { number: 4, checks: vec![] }])).reason, None);
        assert!(!checks_read(1, Err("offline".into())).available);
    }

    #[test]
    fn a_project_with_no_policy_permits_everything() {
        assert_eq!(parse_allow(""), ClaimAllow::default());
        assert_eq!(parse_allow("[other]\nkey = 1"), ClaimAllow::default());
        assert_eq!(parse_allow("not { valid toml"), ClaimAllow::default());
    }

    #[test]
    fn a_project_can_withhold_one_thing_without_withholding_the_rest() {
        let a = parse_allow("[claim]\nassign = false\n");
        assert!(!a.assign);
        assert!(a.comment && a.label);
    }

    #[test]
    fn present_and_true_is_still_allowed() {
        let a = parse_allow("[claim]\nassign = true\ncomment = false\n");
        assert!(a.assign);
        assert!(!a.comment);
    }
}
