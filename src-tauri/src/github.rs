// GitHub through the `gh` CLI: issues and PRs as threads, plus the claim Episko writes
// when you dispatch an agent at one (src/claim.ts). `gh` is used for its credential, never
// the API directly. Every read degrades to `available: false`; only an explicit write fails loudly.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::platform::{augmented_path, sys_command};

const TTL: Duration = Duration::from_secs(60);

/// One issue or PR, flattened to what a thread row needs.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub(crate) struct GhThread {
    pub number: i64,
    pub kind: String, // "issue" | "pr"
    pub title: String,
    pub url: String,
    pub assignees: Vec<String>, // logins; empty means unclaimed
    pub labels: Vec<String>,
    pub branch: Option<String>, // the PR's head branch, the join to a local checkout
    pub base: Option<String>,   // the branch it merges into
    pub fork: Option<String>,   // the head repo's owner when it is not this repo; None for an issue or same-repo PR
    pub author: Option<String>,
    pub draft: bool,
    pub updated_at: String, // ISO-8601 as gh gives it; the frontend parses
    pub review_requested: bool, // a PR asking for YOUR review; always false for an issue
}

#[derive(serde::Serialize, Clone, Debug)]
pub(crate) struct GhResult {
    pub available: bool, // false: gh absent, unauthenticated, or not a GitHub repo
    pub reason: Option<String>, // shown as one quiet row, never an error dialog
    pub threads: Vec<GhThread>,
    pub viewer: Option<String>, // who gh thinks you are; tells your claims from a colleague's
}

impl GhResult {
    fn unavailable(reason: impl Into<String>) -> Self {
        Self { available: false, reason: Some(reason.into()), threads: vec![], viewer: None }
    }
}

struct Cached { at: Instant, result: GhResult }

static CACHE: Mutex<Option<HashMap<String, Cached>>> = Mutex::new(None); // keyed by repo root

/// The active account's login, shared across repos (`gh api user` answers the same in every
/// folder) but only for TTL: `gh auth switch` is global, and a name kept past it blamed the
/// wrong account. A pinned project never reaches this cache; the pin is the answer.
static VIEWER: Mutex<Option<(Instant, Option<String>)>> = Mutex::new(None);

fn viewer_login(root: &str, account: Option<&str>) -> Option<String> {
    if let Some(login) = account {
        return Some(login.to_string());
    }
    if let Some(v) = fresh_viewer() {
        return v;
    }
    let v = gh(root, None, &["api", "user", "--jq", ".login"])
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    // A failure is cached too: an unauthenticated gh keeps failing, and a retry is a process.
    if let Ok(mut g) = VIEWER.lock() {
        *g = Some((Instant::now(), v.clone()));
    }
    v
}

/// `Some(answer)` while the last probe is younger than TTL, `None` once it is due again.
fn fresh_viewer() -> Option<Option<String>> {
    let g = VIEWER.lock().ok()?;
    g.as_ref().filter(|(at, _)| at.elapsed() < TTL).map(|(_, v)| v.clone())
}

/// One `gh` call, run as `account` when the project names one. `GH_TOKEN` is the only
/// per-call account selector gh has (`gh auth switch` is global), so the pinned account's
/// own token is handed to this one child and nothing else changes.
pub(crate) fn gh(root: &str, account: Option<&str>, args: &[&str]) -> Result<String, String> {
    let out = gh_command(root, account, args)?.output().map_err(|e| format!("gh not available: {e}"))?;
    if !out.status.success() {
        return Err(first_line(&String::from_utf8_lossy(&out.stderr)));
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

/// How long a read nobody clicked waits on `gh`: a shared cache slot every later read joins
/// must not hang on one stalled connection for the life of the app.
pub(crate) const GH_SECS: u64 = 60;

/// [`gh`] with [`GH_SECS`] as its deadline. `graphql`: a read that can half-answer, since gh exits 1
/// on any `errors[]` while `data` still arrives beside them, and what it costs is the caller's to judge.
pub(crate) fn gh_capped(root: &str, account: Option<&str>, args: &[&str], graphql: bool) -> Result<String, String> {
    let out = crate::deps::run_capped(gh_command(root, account, args)?, GH_SECS).map_err(|e| {
        if e.starts_with("no answer") { format!("gh gave no answer after {GH_SECS}s") } else { format!("gh not available: {e}") }
    })?;
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    if out.status.success() || (graphql && graphql_answered(&stdout)) {
        return Ok(stdout);
    }
    Err(first_line(&String::from_utf8_lossy(&out.stderr)))
}

/// [`gh`] with `stdin` piped in, for `gh api --input -`: a JSON body never rides on argv.
/// A failed API call prints GitHub's own `errors` on stdout, and that half is the actionable one.
pub(crate) fn gh_input(root: &str, account: Option<&str>, args: &[&str], stdin: &str) -> Result<String, String> {
    use std::io::Write;
    let mut child = gh_command(root, account, args)?
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("gh not available: {e}"))?;
    let mut pipe = child.stdin.take().ok_or("gh: no stdin")?;
    let body = stdin.to_string();
    // Written from a thread so a large answer cannot fill stdout while we are still writing.
    let writer = std::thread::spawn(move || pipe.write_all(body.as_bytes()));
    let out = child.wait_with_output().map_err(|e| format!("gh: {e}"))?;
    let _ = writer.join();
    if !out.status.success() {
        let head = first_line(&String::from_utf8_lossy(&out.stderr));
        return Err(match api_detail(&String::from_utf8_lossy(&out.stdout)) {
            Some(d) => format!("{head}: {d}"),
            None => head,
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

/// A GraphQL body that carries a `data` object, whatever errors ride beside it.
pub(crate) fn graphql_answered(stdout: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(stdout).ok().is_some_and(|v| v.get("data").is_some_and(|d| d.is_object()))
}

fn first_line(err: &str) -> String {
    err.lines().find(|l| !l.trim().is_empty()).unwrap_or("gh failed").trim().to_string()
}

/// The `errors` of a GitHub error body, which arrive as strings or as `{message}` objects.
pub(crate) fn api_detail(stdout: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(stdout).ok()?;
    let msgs: Vec<String> = v.get("errors")?.as_array()?.iter()
        .filter_map(|e| e.as_str().or_else(|| e.get("message").and_then(|m| m.as_str())).map(str::to_string))
        .collect();
    (!msgs.is_empty()).then(|| msgs.join("; "))
}

fn gh_command(root: &str, account: Option<&str>, args: &[&str]) -> Result<std::process::Command, String> {
    let mut cmd = sys_command("gh");
    cmd.env("PATH", augmented_path())
        .current_dir(root) // gh has no -C; it infers the repo from cwd
        .args(args)
        .env("GH_PROMPT_DISABLED", "1") // no terminal here: never prompt or open a browser
        .env("GH_NO_UPDATE_NOTIFIER", "1");
    if let Some(login) = account {
        cmd.env("GH_TOKEN", account_token(login)?);
    }
    Ok(cmd)
}

/// The token gh holds for one account, read from gh's own keyring. Never cached (gh
/// refreshes them, and the read is cheap beside the network call it precedes) and never
/// logged. A pin gh no longer knows is an error, never a fall-back to the active account.
fn account_token(login: &str) -> Result<String, String> {
    // The login reaches gh as an argument, so it must not read as a flag.
    if login.is_empty() || login.starts_with('-') {
        return Err(format!("{login:?} is not a GitHub account name"));
    }
    let out = sys_command("gh")
        .env("PATH", augmented_path())
        .args(["auth", "token", "--hostname", "github.com", "--user", login])
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .output()
        .map_err(|e| format!("gh not available: {e}"))?;
    let token = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if !out.status.success() || token.is_empty() {
        return Err(format!("gh is not logged in as {login}, which this project is set to use"));
    }
    Ok(token)
}

/// Map gh's stderr prose to something a person can act on: the one place stderr is
/// read, and only to classify (data paths parse `--json`). `who` is the account the call
/// ran as. GitHub answers an invisible repo exactly like a nonexistent one, so naming
/// the account is what turns that message into a fix.
pub(crate) fn classify(err: &str, who: Option<&str>) -> String {
    let e = err.to_lowercase();
    if e.contains("could not resolve to a repository") {
        return match who {
            Some(w) => format!("signed in as {w}, which cannot see this repository"),
            None => "the signed-in GitHub account cannot see this repository".into(),
        };
    }
    // `gh()` writes "not available" on a spawn failure. The looser "not found" must not
    // match gh's own HTTP prose (`gh: Not Found (HTTP 404)` is about a resource).
    let missing = e.contains("not available") || (e.contains("not found") && !e.contains("http"));
    if missing && e.contains("gh") { return "GitHub CLI (gh) is not installed".into(); }
    if e.contains("auth") || e.contains("logged in") || e.contains("token") {
        return "gh is not authenticated — run `gh auth login`".into();
    }
    if e.contains("not a git repository") || e.contains("no git remotes") || e.contains("could not determine") {
        return "not a GitHub repository".into();
    }
    err.to_string()
}

/// The login to name in a failure: the pin, else the active account's answer while recent.
/// Never a fresh probe (this path already failed, and a second call can hang); a stale name
/// falls back to the unnamed message rather than blaming an account the call never ran as.
pub(crate) fn who_for(account: Option<&str>) -> Option<String> {
    account.map(str::to_string).or_else(|| fresh_viewer().flatten())
}

// ---------- which of your accounts ----------

/// One github.com account `gh` is logged in to.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub(crate) struct GhAccount {
    pub login: String,
    pub active: bool, // gh's default when nothing is pinned; the picker marks it as such
}

/// The account list, and why it is empty when it should not be.
#[derive(serde::Serialize, Clone, Debug, Default, PartialEq)]
pub(crate) struct GhAccounts {
    pub accounts: Vec<GhAccount>,
    /// The installed gh's version when it predates `auth status --json` (gh 2.81.0): such a
    /// gh hides the picker from everyone with two accounts, so the dashboard says so.
    pub outdated: Option<String>,
}

static ACCOUNT_CACHE: Mutex<Option<(Instant, GhAccounts)>> = Mutex::new(None);

fn gh_quiet(args: &[&str]) -> Option<std::process::Output> {
    sys_command("gh")
        .env("PATH", augmented_path())
        .args(args)
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .output()
        .ok()
}

/// Every github.com account `gh` is logged in to (github.com only: `parse_remote` mints
/// slugs for nothing else). `gh auth status` tests each account against the API, so this
/// is cached, but for TTL rather than per process so a `gh auth login` shows up without a restart.
#[tauri::command]
pub(crate) async fn gh_accounts() -> GhAccounts {
    tauri::async_runtime::spawn_blocking(|| {
        if let Ok(g) = ACCOUNT_CACHE.lock() {
            if let Some((at, v)) = g.as_ref() {
                if at.elapsed() < TTL {
                    return v.clone();
                }
            }
        }
        // No gh means no accounts: the picker is simply absent, never an error dialog.
        let answer = match gh_quiet(&["auth", "status", "--json", "hosts"]) {
            Some(o) if o.status.success() => GhAccounts {
                accounts: parse_accounts(&String::from_utf8_lossy(&o.stdout)),
                outdated: None,
            },
            Some(o) if rejects_json(&String::from_utf8_lossy(&o.stderr)) => GhAccounts {
                accounts: vec![],
                outdated: Some(
                    gh_quiet(&["--version"])
                        .and_then(|v| parse_gh_version(&String::from_utf8_lossy(&v.stdout)))
                        .unwrap_or_else(|| "?".into()),
                ),
            },
            _ => GhAccounts::default(),
        };
        if let Ok(mut g) = ACCOUNT_CACHE.lock() {
            *g = Some((Instant::now(), answer.clone()));
        }
        answer
    })
    .await
    .unwrap_or_default()
}

/// gh before 2.81.0 answers `auth status --json` with `unknown flag: --json`.
fn rejects_json(stderr: &str) -> bool {
    stderr.to_lowercase().contains("unknown flag: --json")
}

/// `gh version 2.76.1 (2025-07-23)` → `2.76.1`.
fn parse_gh_version(out: &str) -> Option<String> {
    let rest = out.lines().next()?.trim().strip_prefix("gh version ")?;
    rest.split_whitespace().next().map(str::to_string)
}

/// The github.com half of `gh auth status --json hosts`:
/// `{"hosts":{"<host>":[{"login":…,"active":…}]}}`.
fn parse_accounts(json: &str) -> Vec<GhAccount> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(json) else { return vec![] };
    let Some(arr) = v.get("hosts").and_then(|h| h.get("github.com")).and_then(|a| a.as_array()) else {
        return vec![];
    };
    arr.iter()
        .filter_map(|a| {
            let login = a.get("login")?.as_str()?.trim().to_string();
            if login.is_empty() {
                return None;
            }
            Some(GhAccount { login, active: a.get("active").and_then(serde_json::Value::as_bool).unwrap_or(false) })
        })
        .collect()
}

// ---------- parsing ----------
// Split from the fetch so it can be tested against fixtures without a network.

pub(crate) fn parse_issues(json: &str) -> Vec<GhThread> {
    parse_list(json, "issue")
}
pub(crate) fn parse_prs(json: &str) -> Vec<GhThread> {
    parse_list(json, "pr")
}

fn parse_list(json: &str, kind: &str) -> Vec<GhThread> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(json) else { return vec![] };
    let Some(arr) = v.as_array() else { return vec![] };
    arr.iter()
        .filter_map(|o| {
            let number = o.get("number")?.as_i64()?;
            Some(GhThread {
                number,
                kind: kind.to_string(),
                title: o.get("title").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                url: o.get("url").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                assignees: o
                    .get("assignees")
                    .and_then(|x| x.as_array())
                    .map(|a| a.iter().filter_map(|u| u.get("login").and_then(|l| l.as_str()).map(String::from)).collect())
                    .unwrap_or_default(),
                labels: o
                    .get("labels")
                    .and_then(|x| x.as_array())
                    .map(|a| a.iter().filter_map(|l| l.get("name").and_then(|n| n.as_str()).map(String::from)).collect())
                    .unwrap_or_default(),
                branch: o.get("headRefName").and_then(|x| x.as_str()).map(String::from),
                base: o.get("baseRefName").and_then(|x| x.as_str()).filter(|s| !s.is_empty()).map(String::from),
                fork: o
                    .get("isCrossRepository")
                    .and_then(|x| x.as_bool())
                    .filter(|&cross| cross)
                    .map(|_| o.get("headRepositoryOwner").and_then(|a| a.get("login")).and_then(|l| l.as_str()).unwrap_or("fork").to_string()),
                author: o.get("author").and_then(|a| a.get("login")).and_then(|l| l.as_str()).map(String::from),
                draft: o.get("isDraft").and_then(|x| x.as_bool()).unwrap_or(false),
                updated_at: o.get("updatedAt").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                review_requested: false,
            })
        })
        .collect()
}

/// Flag the PRs a `review-requested:@me` search named (`[{"number":…}]`); output it cannot
/// read flags nothing, since the flag is a hint and its absence is the quiet answer.
pub(crate) fn mark_review_requested(threads: &mut [GhThread], json: &str) {
    let Ok(serde_json::Value::Array(a)) = serde_json::from_str::<serde_json::Value>(json) else { return };
    let asked: std::collections::HashSet<i64> = a.iter().filter_map(|o| o.get("number")?.as_i64()).collect();
    for t in threads.iter_mut().filter(|t| t.kind == "pr") {
        t.review_requested = asked.contains(&t.number);
    }
}

// ---------- reads ----------

/// Open issues and PRs for the repo at `root`, cached for TTL. `force` bypasses the
/// cache for an explicit refresh only; a repaint must never become a network call.
#[tauri::command]
pub(crate) async fn gh_threads(root: String, force: bool, account: Option<String>) -> GhResult {
    tauri::async_runtime::spawn_blocking(move || {
        if !force {
            if let Ok(guard) = CACHE.lock() {
                if let Some(hit) = guard.as_ref().and_then(|m| m.get(&root)) {
                    if hit.at.elapsed() < TTL {
                        return hit.result.clone();
                    }
                }
            }
        }

        // The four reads are independent and each is a process plus a round trip, so they
        // run concurrently. A thread scope because this is already inside `spawn_blocking`
        // with no runtime to hand work to; a panicking probe folds into its own failure only.
        let acct = account.as_deref();
        let (issues, prs, asked, viewer) = std::thread::scope(|s| {
            let i = s.spawn(|| gh(&root, acct, &[
                "issue", "list", "--state", "open", "--limit", "60",
                "--json", "number,title,url,assignees,labels,updatedAt",
            ]));
            let p = s.spawn(|| gh(&root, acct, &[
                "pr", "list", "--state", "open", "--limit", "60",
                "--json", "number,title,url,assignees,labels,updatedAt,headRefName,baseRefName,isCrossRepository,headRepositoryOwner,author,isDraft",
            ]));
            let r = s.spawn(|| gh(&root, acct, &[
                "pr", "list", "--search", "review-requested:@me", "--state", "open", "--limit", "60",
                "--json", "number",
            ]));
            let v = s.spawn(|| viewer_login(&root, acct));
            (
                i.join().unwrap_or_else(|_| Err("gh issue list panicked".into())),
                p.join().unwrap_or_else(|_| Err("gh pr list panicked".into())),
                r.join().unwrap_or_else(|_| Err("gh pr list panicked".into())),
                v.join().unwrap_or(None),
            )
        });
        let result = match issues {
            Err(e) => GhResult::unavailable(classify(&e, who_for(acct).as_deref())),
            Ok(issue_json) => {
                let mut threads = parse_issues(&issue_json);
                // A PR failure is not fatal: issues alone are still a useful board.
                if let Ok(pr_json) = prs {
                    threads.extend(parse_prs(&pr_json));
                }
                if let Ok(asked) = asked {
                    mark_review_requested(&mut threads, &asked);
                }
                GhResult { available: true, reason: None, threads, viewer }
            }
        };

        if let Ok(mut guard) = CACHE.lock() {
            guard.get_or_insert_with(HashMap::new)
                .insert(root.clone(), Cached { at: Instant::now(), result: result.clone() });
        }
        result
    })
    .await
    .unwrap_or_else(|e| GhResult::unavailable(format!("gh task failed: {e}")))
}

/// Drop a repo's cached reads so the next call goes to the network. Every cache:
/// a refresh is one question, and switching the account a project reads as must not
/// leave a board of the new identity beside a triage list of the old one.
#[tauri::command]
pub(crate) fn gh_invalidate(root: String) {
    if let Ok(mut guard) = CACHE.lock() {
        if let Some(m) = guard.as_mut() {
            m.remove(&root);
        }
    }
    if let Ok(mut guard) = EVENT_CACHE.lock() {
        if let Some(m) = guard.as_mut() {
            m.remove(&root);
        }
    }
    if let Ok(mut guard) = MERGED_CACHE.lock() {
        if let Some(m) = guard.as_mut() {
            m.remove(&root);
        }
    }
    // Read with the account like every other one here, so it goes with them: a token that
    // cannot see a ruleset would otherwise leave the old identity's answer on the new one.
    if let Ok(mut guard) = PROTECTED_CACHE.lock() {
        if let Some(m) = guard.as_mut() {
            m.remove(&root);
        }
    }
    // The reader's cache is keyed by root AND thread, so this one drops by prefix.
    if let Ok(mut guard) = ISSUE_CACHE.lock() {
        if let Some(m) = guard.as_mut() {
            let prefix = format!("{root}\u{0}");
            m.retain(|k, _| !k.starts_with(&prefix));
        }
    }
}

// ---------- writes ----------

/// Marks the sticky comment as ours: `--edit-last` edits your last comment, which may be
/// a real reply you wrote since, and a reader on GitHub sees that a machine wrote it.
const MARKER: &str = "<!-- episko:claim -->";

#[derive(serde::Serialize)]
pub(crate) struct ClaimOutcome {
    pub assigned: bool,
    pub commented: bool,
    pub labeled: bool,
    pub problems: Vec<String>, // in the user's words rather than gh's
}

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
    tauri::async_runtime::spawn_blocking(move || {
        let acct = account.as_deref();
        let who = who_for(acct);
        let noun = if kind == "pr" { "pr" } else { "issue" };
        let n = number.to_string();
        let mut out = ClaimOutcome { assigned: false, commented: false, labeled: false, problems: vec![] };

        if assign {
            match gh(&root, acct, &[noun, "edit", &n, "--add-assignee", "@me"]) {
                Ok(_) => out.assigned = true,
                Err(e) => out.problems.push(format!("assign: {}", classify(&e, who.as_deref()))),
            }
        }
        if !label.is_empty() {
            match gh(&root, acct, &[noun, "edit", &n, "--add-label", &label]) {
                Ok(_) => out.labeled = true,
                Err(e) => out.problems.push(format!("label: {}", classify(&e, who.as_deref()))),
            }
        }
        if comment {
            let text = format!("{MARKER}\n{body}");
            // --edit-last --create-if-none: one comment per thread, updated, never appended.
            let edited = gh(&root, acct, &[noun, "comment", &n, "--edit-last", "--create-if-none", "--body", &text]);
            match edited {
                Ok(_) => out.commented = true,
                Err(_) => {
                    // Older gh has no --create-if-none; fall back so the claim still lands.
                    // The FALLBACK's error is the one reported: the first is most likely that
                    // missing flag, and `classify` cannot see an auth failure through it.
                    match gh(&root, acct, &[noun, "comment", &n, "--body", &text]) {
                        Ok(_) => out.commented = true,
                        Err(e) => out.problems.push(format!("comment: {}", classify(&e, who.as_deref()))),
                    }
                }
            }
        }

        gh_invalidate(root);
        out
    })
    .await
    .unwrap_or(ClaimOutcome { assigned: false, commented: false, labeled: false, problems: vec!["claim task failed".into()] })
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
    tauri::async_runtime::spawn_blocking(move || {
        let acct = account.as_deref();
        let who = who_for(acct);
        let noun = if kind == "pr" { "pr" } else { "issue" };
        let n = number.to_string();
        let mut out = ClaimOutcome { assigned: false, commented: false, labeled: false, problems: vec![] };

        if unassign {
            if let Err(e) = gh(&root, acct, &[noun, "edit", &n, "--remove-assignee", "@me"]) {
                out.problems.push(format!("unassign: {}", classify(&e, who.as_deref())));
            }
        }
        if !label.is_empty() {
            if let Err(e) = gh(&root, acct, &[noun, "edit", &n, "--remove-label", &label]) {
                out.problems.push(format!("label: {}", classify(&e, who.as_deref())));
            }
        }
        if !body.is_empty() {
            let text = format!("{MARKER}\n{body}");
            // Reported like unassign and label above: a release comment that never landed
            // leaves the thread saying somebody is still working on this.
            if gh(&root, acct, &[noun, "comment", &n, "--edit-last", "--create-if-none", "--body", &text]).is_ok() {
                out.commented = true;
            } else {
                match gh(&root, acct, &[noun, "comment", &n, "--body", &text]) {
                    Ok(_) => out.commented = true,
                    Err(e) => out.problems.push(format!("comment: {}", classify(&e, who.as_deref()))),
                }
            }
        }
        gh_invalidate(root);
        out
    })
    .await
    .unwrap_or(ClaimOutcome { assigned: false, commented: false, labeled: false, problems: vec!["release task failed".into()] })
}

// ---------- what happened, and when ----------

/// One thing that happened to an issue or PR; the Trail buckets these by day.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub(crate) struct GhEvent {
    pub number: i64,
    pub kind: String,  // "issue" | "pr"
    pub event: String, // "opened" | "closed" | "merged"
    pub title: String,
    pub url: String,
    pub at: String, // ISO-8601; the frontend owns day bucketing (`dayKeyOf`)
}

/// Events from a list carrying `createdAt`, `closedAt` and (for PRs) `mergedAt`. One
/// item can yield two events (opened, then merged); `mergedAt` wins over `closedAt`,
/// since GitHub sets both when a PR merges.
pub(crate) fn parse_events(json: &str, kind: &str) -> Vec<GhEvent> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(json) else { return vec![] };
    let Some(arr) = v.as_array() else { return vec![] };
    let mut out = Vec::new();
    for o in arr {
        let Some(number) = o.get("number").and_then(|x| x.as_i64()) else { continue };
        let title = o.get("title").and_then(|x| x.as_str()).unwrap_or("").to_string();
        let url = o.get("url").and_then(|x| x.as_str()).unwrap_or("").to_string();
        let at = |k: &str| o.get(k).and_then(|x| x.as_str()).filter(|s| !s.is_empty()).map(String::from);
        let mk = |event: &str, when: String| GhEvent {
            number, kind: kind.to_string(), event: event.to_string(),
            title: title.clone(), url: url.clone(), at: when,
        };
        if let Some(w) = at("createdAt") { out.push(mk("opened", w)); }
        if let Some(w) = at("mergedAt") {
            out.push(mk("merged", w));
        } else if let Some(w) = at("closedAt") {
            out.push(mk("closed", w));
        }
    }
    out
}

struct CachedEvents { at: Instant, events: Vec<GhEvent> }
static EVENT_CACHE: Mutex<Option<HashMap<String, CachedEvents>>> = Mutex::new(None);

/// Everything that opened, closed or merged in this repo recently. gh has no "changed
/// since" filter, so the caller applies the window after bucketing; the limit bounds the work.
#[tauri::command]
pub(crate) async fn gh_day_activity(root: String, force: bool, account: Option<String>) -> Vec<GhEvent> {
    tauri::async_runtime::spawn_blocking(move || {
        if !force {
            if let Ok(guard) = EVENT_CACHE.lock() {
                if let Some(hit) = guard.as_ref().and_then(|m| m.get(&root)) {
                    if hit.at.elapsed() < TTL {
                        return hit.events.clone();
                    }
                }
            }
        }
        let acct = account.as_deref();
        let mut out = Vec::new();
        if let Ok(j) = gh(&root, acct, &[
            "issue", "list", "--state", "all", "--limit", "120",
            "--json", "number,title,url,createdAt,closedAt",
        ]) {
            out.extend(parse_events(&j, "issue"));
        }
        if let Ok(j) = gh(&root, acct, &[
            "pr", "list", "--state", "all", "--limit", "120",
            "--json", "number,title,url,createdAt,closedAt,mergedAt",
        ]) {
            out.extend(parse_events(&j, "pr"));
        }
        if let Ok(mut guard) = EVENT_CACHE.lock() {
            guard.get_or_insert_with(HashMap::new)
                .insert(root.clone(), CachedEvents { at: Instant::now(), events: out.clone() });
        }
        out
    })
    .await
    .unwrap_or_default()
}

/// A merged pull request, reduced to what branch cleanup needs: the branch it merged from.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub(crate) struct MergedPr {
    pub number: i64,
    pub branch: String, // head branch, the join to a local ref of the same name
    pub title: String,
    pub url: String,
    pub merged_at: String,
}

/// Merged pull requests, and whether we could ask at all. `available: false` must not
/// read as an empty list: a squash-merged branch is unidentifiable without this data,
/// and silently offering less cleanup ends in a force-delete by hand.
#[derive(serde::Serialize, Clone, Debug, Default)]
pub(crate) struct MergedPrs {
    pub available: bool,
    pub reason: Option<String>,
    pub prs: Vec<MergedPr>,
}

pub(crate) fn parse_merged_prs(json: &str) -> Vec<MergedPr> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(json) else { return vec![] };
    let Some(arr) = v.as_array() else { return vec![] };
    arr.iter()
        .filter_map(|o| {
            let number = o.get("number")?.as_i64()?;
            // The join is the branch; a PR without one is no use here.
            let branch = o.get("headRefName").and_then(|x| x.as_str()).filter(|s| !s.is_empty())?;
            // `mergedAt` is null for a PR closed unmerged. `--state merged` should never
            // return one, but the difference is a branch's whole history.
            let merged_at = o.get("mergedAt").and_then(|x| x.as_str()).filter(|s| !s.is_empty())?;
            Some(MergedPr {
                number,
                branch: branch.to_string(),
                title: o.get("title").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                url: o.get("url").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                merged_at: merged_at.to_string(),
            })
        })
        .collect()
}

struct CachedMerged { at: Instant, result: MergedPrs }
static MERGED_CACHE: Mutex<Option<HashMap<String, CachedMerged>>> = Mutex::new(None);

/// Which branches had their pull request merged: the evidence behind the deep-clean
/// pane's force-delete, since a squash merge leaves commits no local read can tell from
/// unshipped work. Cached for TTL: the pane re-reads on every repaint of its list.
#[tauri::command]
pub(crate) async fn gh_merged_prs(root: String, force: bool, account: Option<String>) -> MergedPrs {
    tauri::async_runtime::spawn_blocking(move || {
        if !force {
            if let Ok(guard) = MERGED_CACHE.lock() {
                if let Some(hit) = guard.as_ref().and_then(|m| m.get(&root)) {
                    if hit.at.elapsed() < TTL {
                        return hit.result.clone();
                    }
                }
            }
        }
        let acct = account.as_deref();
        let result = match gh(&root, acct, &[
            "pr", "list", "--state", "merged", "--limit", "100",
            "--json", "number,title,url,headRefName,mergedAt",
        ]) {
            Err(e) => MergedPrs { available: false, reason: Some(classify(&e, who_for(acct).as_deref())), prs: vec![] },
            Ok(j) => MergedPrs { available: true, reason: None, prs: parse_merged_prs(&j) },
        };
        if let Ok(mut guard) = MERGED_CACHE.lock() {
            guard.get_or_insert_with(HashMap::new)
                .insert(root.clone(), CachedMerged { at: Instant::now(), result: result.clone() });
        }
        result
    })
    .await
    .unwrap_or_default()
}

/// Branches GitHub itself protects, and whether we could ask. Same rule as `MergedPrs`:
/// `available: false` must not read as "nothing is protected".
#[derive(serde::Serialize, Clone, Debug, Default)]
pub(crate) struct ProtectedBranches {
    pub available: bool,
    pub reason: Option<String>,
    pub names: Vec<String>,
}

struct CachedProtected { at: Instant, result: ProtectedBranches }
static PROTECTED_CACHE: Mutex<Option<HashMap<String, CachedProtected>>> = Mutex::new(None);

/// What GitHub refuses to let anyone delete: a classic branch protection rule or a ruleset
/// that targets the branch. Read-only evidence — it guards the REMOTE ref and nothing local,
/// so Episko's own list (`git::list_protected_branches`) is what stops a local delete.
/// The branch listing carries the flag for every branch in one paginated read; the per-branch
/// `rules/branches/<name>` endpoint would be one request per row.
#[tauri::command]
pub(crate) async fn gh_protected_branches(root: String, force: bool, account: Option<String>) -> ProtectedBranches {
    tauri::async_runtime::spawn_blocking(move || {
        if !force {
            if let Ok(guard) = PROTECTED_CACHE.lock() {
                if let Some(hit) = guard.as_ref().and_then(|m| m.get(&root)) {
                    if hit.at.elapsed() < TTL {
                        return hit.result.clone();
                    }
                }
            }
        }
        let acct = account.as_deref();
        // `--jq` over `--paginate` emits one name per line across every page.
        let result = match gh(&root, acct, &[
            "api", "repos/{owner}/{repo}/branches", "--paginate",
            "--jq", ".[] | select(.protected) | .name",
        ]) {
            Err(e) => ProtectedBranches { available: false, reason: Some(classify(&e, who_for(acct).as_deref())), names: vec![] },
            Ok(out) => ProtectedBranches {
                available: true,
                reason: None,
                names: out.lines().map(str::trim).filter(|l| !l.is_empty()).map(str::to_string).collect(),
            },
        };
        if let Ok(mut guard) = PROTECTED_CACHE.lock() {
            guard.get_or_insert_with(HashMap::new)
                .insert(root.clone(), CachedProtected { at: Instant::now(), result: result.clone() });
        }
        result
    })
    .await
    .unwrap_or_default()
}

/// Close an issue, with a comment saying why. The only destructive GitHub write, so the
/// UI never does it on one click and the comment is required. The comment goes first:
/// a failed close then leaves an explanation, where the other order leaves a silent close.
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
        let acct = account.as_deref();
        let who = who_for(acct);
        let n = number.to_string();
        gh(&root, acct, &["issue", "comment", &n, "--body", &body]).map_err(|e| classify(&e, who.as_deref()))?;
        gh(&root, acct, &["issue", "close", &n]).map_err(|e| classify(&e, who.as_deref()))?;
        gh_invalidate(root.clone());
        Ok(())
    })
    .await
    .map_err(|e| format!("gh task failed: {e}"))?
}

// ---------- one thread, read in full ----------
// The queue's ⤢ pulls an issue or a pull request INTO the app instead of handing it to a
// browser: the body, the labels and every comment, so deciding what to start next costs no
// context switch. Read-only — every write this pane makes still goes through its own sheet.

/// One comment, flattened to what the reader draws.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub(crate) struct GhComment {
    pub who: String,
    pub at: String, // ISO-8601 as gh gives it; the frontend parses
    pub body: String,
}

/// An issue or PR with everything a reader needs. `available: false` carries the reason the
/// way `GhResult` does: a thread that cannot be read is one quiet panel, never a dialog.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub(crate) struct GhIssueRead {
    pub available: bool,
    pub reason: Option<String>,
    pub number: i64,
    pub kind: String, // "issue" | "pr", as the caller asked for it
    pub title: String,
    pub url: String,
    pub state: String,
    pub author: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub labels: Vec<String>,
    pub assignees: Vec<String>,
    pub body: String,
    pub comments: Vec<GhComment>,
    /// A pull request's branches; `None` for an issue. `same_repo: false` is a fork's head.
    pub head_ref: Option<String>,
    pub base_ref: Option<String>,
    pub same_repo: bool,
    pub draft: bool, // always false for an issue
}

impl GhIssueRead {
    /// The number and kind survive a failure: the panel is open on a thread the queue named,
    /// and a reader that forgets which one it is asking about cannot say so.
    fn unavailable(number: i64, kind: &str, reason: impl Into<String>) -> Self {
        Self {
            available: false,
            reason: Some(reason.into()),
            number,
            kind: kind.to_string(),
            title: String::new(),
            url: String::new(),
            state: String::new(),
            author: None,
            created_at: String::new(),
            updated_at: String::new(),
            labels: vec![],
            assignees: vec![],
            body: String::new(),
            comments: vec![],
            head_ref: None,
            base_ref: None,
            same_repo: true,
            draft: false,
        }
    }
}

struct CachedIssue { at: Instant, result: GhIssueRead }
static ISSUE_CACHE: Mutex<Option<HashMap<String, CachedIssue>>> = Mutex::new(None);
/// Every other cache here is keyed by repo root and so is bounded by the projects you open;
/// this one is keyed by THREAD, and a body plus its comments is the largest entry any of them
/// holds. Capped rather than left to the TTL, which never runs when nothing asks again.
const ISSUE_CACHE_MAX: usize = 64;

/// The key to drop once the cache is over its cap, or `None` while it is under. `at` is when an
/// entry was fetched, so the oldest is also the nearest to its TTL: the one with the least left
/// to give goes first. A free function so the rule is testable without a `gh` on PATH.
fn issue_cache_evict(m: &HashMap<String, CachedIssue>) -> Option<String> {
    if m.len() <= ISSUE_CACHE_MAX {
        return None;
    }
    m.iter().min_by_key(|(_, v)| v.at).map(|(k, _)| k.clone())
}

/// `gh issue view --json …` / `gh pr view --json …`, which answer one object rather than a
/// list. A field gh did not send is empty, never an error: the panel is worth drawing on a
/// title alone.
pub(crate) fn parse_issue_read(json: &str, number: i64, kind: &str) -> Option<GhIssueRead> {
    let v: serde_json::Value = serde_json::from_str(json).ok()?;
    let o = v.as_object()?;
    let str_at = |k: &str| o.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
    let logins = |k: &str| {
        o.get(k)
            .and_then(|x| x.as_array())
            .map(|a| a.iter().filter_map(|u| u.get("login").and_then(|l| l.as_str()).map(String::from)).collect())
            .unwrap_or_default()
    };
    let nonempty = |k: &str| o.get(k).and_then(|x| x.as_str()).filter(|s| !s.is_empty()).map(String::from);
    Some(GhIssueRead {
        available: true,
        reason: None,
        number: o.get("number").and_then(serde_json::Value::as_i64).unwrap_or(number),
        kind: kind.to_string(),
        title: str_at("title"),
        url: str_at("url"),
        state: str_at("state"),
        author: o.get("author").and_then(|a| a.get("login")).and_then(|l| l.as_str()).map(String::from),
        created_at: str_at("createdAt"),
        updated_at: str_at("updatedAt"),
        labels: o
            .get("labels")
            .and_then(|x| x.as_array())
            .map(|a| a.iter().filter_map(|l| l.get("name").and_then(|n| n.as_str()).map(String::from)).collect())
            .unwrap_or_default(),
        assignees: logins("assignees"),
        body: str_at("body"),
        comments: o
            .get("comments")
            .and_then(|x| x.as_array())
            .map(|a| {
                a.iter()
                    .map(|c| GhComment {
                        who: c.get("author").and_then(|x| x.get("login")).and_then(|l| l.as_str()).unwrap_or("").to_string(),
                        at: c.get("createdAt").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                        body: c.get("body").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                    })
                    .collect()
            })
            .unwrap_or_default(),
        head_ref: nonempty("headRefName"),
        base_ref: nonempty("baseRefName"),
        same_repo: !o.get("isCrossRepository").and_then(serde_json::Value::as_bool).unwrap_or(false),
        draft: o.get("isDraft").and_then(serde_json::Value::as_bool).unwrap_or(false),
    })
}

/// One issue or pull request in full. Cached on the same TTL as the board it was opened
/// from, so re-opening a thread you just closed is free and a `force` still reaches GitHub.
#[tauri::command]
pub(crate) async fn gh_issue(
    root: String,
    number: i64,
    kind: String,
    force: bool,
    account: Option<String>,
) -> GhIssueRead {
    tauri::async_runtime::spawn_blocking(move || {
        let key = format!("{root}\u{0}{kind}\u{0}{number}");
        if !force {
            if let Ok(guard) = ISSUE_CACHE.lock() {
                if let Some(hit) = guard.as_ref().and_then(|m| m.get(&key)) {
                    if hit.at.elapsed() < TTL {
                        return hit.result.clone();
                    }
                }
            }
        }
        let acct = account.as_deref();
        // `issue view` and `pr view` answer the same shape; a PR adds its branches, which
        // `issue view` would reject, and a kind we do not know is read as an issue.
        let sub = if kind == "pr" { "pr" } else { "issue" };
        let n = number.to_string();
        let common = "number,title,url,state,body,author,assignees,labels,comments,createdAt,updatedAt";
        let fields = if sub == "pr" { format!("{common},headRefName,baseRefName,isCrossRepository,isDraft") } else { common.to_string() };
        let out = gh(&root, acct, &[sub, "view", &n, "--json", &fields]);
        let result = match out {
            Err(e) => GhIssueRead::unavailable(number, &kind, classify(&e, who_for(acct).as_deref())),
            Ok(json) => parse_issue_read(&json, number, &kind)
                .unwrap_or_else(|| GhIssueRead::unavailable(number, &kind, "gh answered something this cannot read")),
        };
        if result.available {
            if let Ok(mut guard) = ISSUE_CACHE.lock() {
                let m = guard.get_or_insert_with(HashMap::new);
                m.insert(key, CachedIssue { at: Instant::now(), result: result.clone() });
                let evict = issue_cache_evict(m);
                if let Some(k) = evict {
                    m.remove(&k);
                }
            }
        }
        result
    })
    .await
    .unwrap_or_else(|e| GhIssueRead::unavailable(0, "issue", format!("gh task failed: {e}")))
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


    // Captured from `gh issue list --json …` against respeak-io/episko, trimmed.
    const ISSUES: &str = r#"[
      {"assignees":[],"labels":[{"name":"performance"},{"name":"prio: high"}],
       "number":33,"title":"renderAll() runs per telemetry event","updatedAt":"2026-07-30T07:48:37Z",
       "url":"https://github.com/respeak-io/episko/issues/33"},
      {"assignees":[{"login":"FAbrahamDev"}],"labels":[],
       "number":24,"title":"RFC: project board","updatedAt":"2026-07-27T12:26:45Z",
       "url":"https://github.com/respeak-io/episko/issues/24"}
    ]"#;

    const PRS: &str = r#"[
      {"assignees":[],"labels":[],"number":42,"title":"sidebar: a + on each worktree cluster header",
       "updatedAt":"2026-07-30T13:39:37Z","url":"https://github.com/respeak-io/episko/pull/42",
       "headRefName":"feat/worktree-quick-launch","baseRefName":"dev","isCrossRepository":false,
       "headRepositoryOwner":{"login":"respeak-io"},"author":{"login":"FAbrahamDev"},"isDraft":false},
      {"assignees":[],"labels":[],"number":43,"title":"a fork's","updatedAt":"2026-07-30T13:39:37Z","url":"u",
       "headRefName":"main","baseRefName":"main","isCrossRepository":true,"headRepositoryOwner":{"login":"ana"}}
    ]"#;

    #[test]
    fn parses_issues_including_who_already_has_them() {
        let t = parse_issues(ISSUES);
        assert_eq!(t.len(), 2);
        assert_eq!(t[0].number, 33);
        assert_eq!(t[0].kind, "issue");
        assert_eq!(t[0].labels, vec!["performance", "prio: high"]);
        assert!(t[0].assignees.is_empty());
        assert_eq!(t[1].assignees, vec!["FAbrahamDev"]);
    }

    // Captured from `gh issue view 33 --json …`, trimmed to the fields the reader draws.
    const ONE: &str = r#"{
      "number":33,"title":"renderAll() runs per telemetry event","state":"OPEN",
      "url":"https://github.com/respeak-io/episko/issues/33",
      "body":"Every statusline repaints the whole app.\n\n- [ ] coalesce",
      "author":{"login":"FAbrahamDev"},"assignees":[{"login":"tim"}],
      "labels":[{"name":"performance"}],
      "createdAt":"2026-07-20T09:00:00Z","updatedAt":"2026-07-30T07:48:37Z",
      "comments":[{"author":{"login":"tim"},"createdAt":"2026-07-21T10:00:00Z","body":"One rAF per frame?"}]
    }"#;

    #[test]
    fn reads_one_thread_with_its_body_and_comments() {
        let i = parse_issue_read(ONE, 33, "issue").unwrap();
        assert!(i.available);
        assert_eq!(i.number, 33);
        assert_eq!(i.state, "OPEN");
        assert_eq!(i.labels, vec!["performance"]);
        assert_eq!(i.assignees, vec!["tim"]);
        assert!(i.body.contains("coalesce"));
        assert_eq!(i.comments.len(), 1);
        assert_eq!(i.comments[0].who, "tim");
        assert_eq!(i.comments[0].at, "2026-07-21T10:00:00Z");
    }

    #[test]
    fn a_thread_missing_every_optional_field_is_still_worth_drawing() {
        // A `--json` set gh answered in part must not read as a failure: the panel is open
        // on a thread the queue named, and a title alone is worth the panel.
        let i = parse_issue_read(r#"{"number":7,"title":"just a title"}"#, 7, "pr").unwrap();
        assert!(i.available);
        assert_eq!(i.kind, "pr", "the caller's kind survives, whatever gh sent");
        assert!(i.body.is_empty() && i.comments.is_empty() && i.author.is_none());
        assert!(i.head_ref.is_none() && i.base_ref.is_none() && i.same_repo);
    }

    #[test]
    fn a_pull_request_names_its_branches_and_a_fork() {
        let i = parse_issue_read(
            r#"{"number":8,"headRefName":"feat/a11y","baseRefName":"dev","isCrossRepository":true}"#, 8, "pr",
        ).unwrap();
        assert_eq!(i.head_ref.as_deref(), Some("feat/a11y"));
        assert_eq!(i.base_ref.as_deref(), Some("dev"));
        assert!(!i.same_repo);
        assert!(!i.draft);
        let d = parse_issue_read(r#"{"number":9,"isDraft":true}"#, 9, "pr").unwrap();
        assert!(d.draft);
    }

    #[test]
    fn a_list_where_an_object_was_expected_is_no_read_at_all() {
        assert!(parse_issue_read(ISSUES, 33, "issue").is_none());
        assert!(parse_issue_read("not json", 33, "issue").is_none());
    }

    #[test]
    fn the_thread_cache_drops_its_oldest_rather_than_growing_without_end() {
        // Every other cache here is keyed by repo root and so is bounded by the projects you
        // open; this one is keyed by THREAD, and a body with its comments is the biggest entry
        // any of them holds, so a long session of ⤢ would grow it for ever.
        let mut m: HashMap<String, CachedIssue> = HashMap::new();
        assert_eq!(issue_cache_evict(&m), None, "an empty cache evicts nothing");
        let base = Instant::now();
        let key = |i: usize| format!("/r\u{0}issue\u{0}{i}");
        for i in 0..ISSUE_CACHE_MAX {
            m.insert(key(i), CachedIssue {
                at: base + Duration::from_millis(i as u64), // 0 is the oldest read
                result: GhIssueRead::unavailable(i as i64, "issue", "x"),
            });
        }
        assert_eq!(issue_cache_evict(&m), None, "at the cap it holds; one over is what evicts");
        m.insert(key(ISSUE_CACHE_MAX), CachedIssue {
            at: base + Duration::from_millis(ISSUE_CACHE_MAX as u64),
            result: GhIssueRead::unavailable(99, "issue", "x"),
        });
        assert_eq!(issue_cache_evict(&m).as_deref(), Some(key(0).as_str()), "the oldest goes");
    }

    #[test]
    fn parses_prs_with_the_branch_that_links_them_to_a_local_checkout() {
        let t = parse_prs(PRS);
        assert_eq!(t[0].kind, "pr");
        assert_eq!(t[0].branch.as_deref(), Some("feat/worktree-quick-launch"));
        assert_eq!(t[0].author.as_deref(), Some("FAbrahamDev"));
        assert!(!t[0].draft);
        assert_eq!((t[0].base.as_deref(), t[0].fork.as_deref()), (Some("dev"), None), "same repo names no fork");
        assert_eq!((t[1].base.as_deref(), t[1].fork.as_deref()), (Some("main"), Some("ana")), "a fork's main is not ours");
        let i = parse_issues(ISSUES);
        assert!(i.iter().all(|x| x.base.is_none() && x.fork.is_none()), "an issue has neither");
    }

    #[test]
    fn parses_merged_prs_and_drops_the_ones_that_never_merged() {
        // "closed" and "merged" are one null field apart in gh's model, and the deep-clean
        // pane force-deletes on this evidence.
        let m = parse_merged_prs(r#"[
          {"number":74,"title":"a merged one","url":"u1","headRefName":"feat/one","mergedAt":"2026-08-01T10:00:00Z"},
          {"number":75,"title":"closed unmerged","url":"u2","headRefName":"feat/two","mergedAt":null},
          {"number":76,"title":"no head branch","url":"u3","mergedAt":"2026-08-02T10:00:00Z"}
        ]"#);
        assert_eq!(m.len(), 1, "only the genuinely merged PR with a branch survives: {m:?}");
        assert_eq!(m[0].branch, "feat/one");
        assert_eq!(m[0].number, 74);

        for bad in ["", "not json", "{}", "null", "<html>"] {
            assert!(parse_merged_prs(bad).is_empty(), "should be empty for {bad:?}");
        }
    }

    #[test]
    fn a_review_request_marks_only_that_pr_and_never_an_issue() {
        let mut t = parse_issues(ISSUES);
        t.extend(parse_prs(PRS));
        assert!(t.iter().all(|x| !x.review_requested), "parsed threads start unflagged");
        mark_review_requested(&mut t, r#"[{"number":42},{"number":33}]"#);
        let flagged: Vec<(i64, &str)> = t.iter().filter(|x| x.review_requested).map(|x| (x.number, x.kind.as_str())).collect();
        assert_eq!(flagged, vec![(42, "pr")], "issue #33 shares a number space with nothing it could be asked for");
        mark_review_requested(&mut t, "not json");
        assert!(t.iter().any(|x| x.review_requested), "unreadable output changes nothing");
    }

    #[test]
    fn a_github_error_body_yields_its_messages() {
        let d = api_detail(r#"{"message":"Validation Failed","errors":["Line could not be resolved",{"message":"other"}]}"#);
        assert_eq!(d.as_deref(), Some("Line could not be resolved; other"));
        assert_eq!(api_detail(r#"{"message":"Not Found"}"#), None);
        assert_eq!(api_detail("<html>"), None);
    }

    #[test]
    fn a_graphql_failure_keeps_the_data_it_answered_beside_its_errors() {
        let half = crate::maint::exec::FakeExec::testdata("gh-work-errors.json");
        assert!(graphql_answered(&half), "gh exits 1 here, and the repository still answered");
        assert!(!graphql_answered(r#"{"data":null,"errors":[{"message":"x"}]}"#));
        assert!(!graphql_answered(r#"{"errors":[{"message":"Bad credentials"}]}"#));
        assert!(!graphql_answered("gh: Search is temporarily unavailable"));
    }

    #[test]
    fn malformed_output_yields_nothing_rather_than_panicking() {
        // gh can print a warning, an empty body, or HTML from a proxy.
        for bad in ["", "not json", "{}", "null", "[{\"no\":\"number\"}]", "<html>"] {
            assert!(parse_issues(bad).is_empty(), "should be empty for {bad:?}");
        }
    }

    #[test]
    fn tolerates_missing_optional_fields() {
        // Fields differ between issue and pr payloads and gh versions; `number` alone must do.
        let t = parse_issues(r#"[{"number":7}]"#);
        assert_eq!(t.len(), 1);
        assert_eq!(t[0].title, "");
        assert!(t[0].branch.is_none());
        assert!(!t[0].draft);
    }

    #[test]
    fn one_item_can_produce_two_events_on_different_days() {
        let e = parse_events(r#"[{"number":46,"title":"a pr","url":"u",
            "createdAt":"2026-07-31T12:09:32Z","closedAt":"2026-07-31T13:37:35Z","mergedAt":"2026-07-31T13:37:35Z"}]"#, "pr");
        assert_eq!(e.len(), 2);
        assert_eq!(e[0].event, "opened");
        // mergedAt wins: GitHub sets closedAt too when a PR merges.
        assert_eq!(e[1].event, "merged");
    }

    #[test]
    fn a_closed_but_unmerged_pr_is_closed_not_merged() {
        let e = parse_events(r#"[{"number":9,"title":"x","url":"u",
            "createdAt":"2026-07-01T00:00:00Z","closedAt":"2026-07-02T00:00:00Z","mergedAt":null}]"#, "pr");
        assert_eq!(e.iter().map(|x| x.event.as_str()).collect::<Vec<_>>(), vec!["opened", "closed"]);
    }

    #[test]
    fn an_open_issue_reports_only_its_opening() {
        let e = parse_events(r#"[{"number":47,"title":"x","url":"u",
            "createdAt":"2026-07-31T13:30:17Z","closedAt":null}]"#, "issue");
        assert_eq!(e.len(), 1);
        assert_eq!(e[0].event, "opened");
        assert_eq!(e[0].kind, "issue");
    }

    #[test]
    fn malformed_event_output_is_empty_rather_than_a_panic() {
        for bad in ["", "null", "{}", "[{\"no\":\"number\"}]"] {
            assert!(parse_events(bad, "issue").is_empty(), "{bad:?}");
        }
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

    #[test]
    fn classifies_the_failures_that_need_different_answers() {
        assert!(classify("gh: command not found", None).contains("not installed"));
        assert!(classify("gh not available: No such file or directory", None).contains("not installed"));
        assert!(classify("error: not logged in to any GitHub hosts", None).contains("gh auth login"));
        assert!(classify("fatal: not a git repository", None).contains("not a GitHub repository"));
        // Anything unrecognised passes through rather than being mangled into a guess.
        assert_eq!(classify("API rate limit exceeded", None), "API rate limit exceeded");
    }

    #[test]
    fn an_invisible_repo_names_the_account_that_could_not_see_it() {
        let err = "GraphQL: Could not resolve to a Repository with the name 'acme/secret'. (repository)";
        let said = classify(err, Some("octocat"));
        assert!(said.contains("octocat"), "{said}");
        assert!(said.contains("cannot see"), "{said}");
        // With nothing to name, the sentence must still say an account is involved.
        assert!(classify(err, None).contains("account"));
    }

    #[test]
    fn a_404_is_not_a_missing_cli() {
        assert_ne!(classify("gh: Not Found (HTTP 404)", None), "GitHub CLI (gh) is not installed");
    }

    #[test]
    fn reads_both_accounts_and_which_one_is_active() {
        let json = r#"{"hosts":{"github.com":[
            {"state":"success","active":true,"host":"github.com","login":"octocat","tokenSource":"keyring"},
            {"state":"success","active":false,"host":"github.com","login":"octocat-work","tokenSource":"keyring"}
        ]}}"#;
        let a = parse_accounts(json);
        assert_eq!(a.len(), 2);
        assert_eq!(a[0], GhAccount { login: "octocat".into(), active: true });
        assert!(!a[1].active);
    }

    #[test]
    fn other_hosts_are_not_accounts_you_can_pick() {
        let json = r#"{"hosts":{"github.example.com":[{"active":true,"login":"someone"}]}}"#;
        assert!(parse_accounts(json).is_empty());
    }

    /// Unparseable output or a blank login means "no picker", never an error.
    #[test]
    fn unreadable_account_output_is_no_accounts_rather_than_a_panic() {
        assert!(parse_accounts("").is_empty());
        assert!(parse_accounts("not json at all").is_empty());
        assert!(parse_accounts(r#"{"hosts":{"github.com":[{"active":true,"login":""}]}}"#).is_empty());
        assert!(!parse_accounts(r#"{"hosts":{"github.com":[{"login":"octocat"}]}}"#)[0].active);
    }

    /// Told apart from "no gh at all", or the picker just vanishes with nothing said.
    #[test]
    fn a_gh_too_old_for_json_is_recognised_and_its_version_read() {
        assert!(rejects_json("unknown flag: --json\n\nUsage:  gh auth status [flags]"));
        assert!(!rejects_json("You are not logged into any GitHub hosts."));
        assert_eq!(
            parse_gh_version("gh version 2.76.1 (2025-07-23)\nhttps://github.com/cli/cli/releases/tag/v2.76.1\n"),
            Some("2.76.1".into())
        );
        assert_eq!(parse_gh_version("something else"), None);
        assert_eq!(parse_gh_version(""), None);
    }
}
