// GitHub through the `gh` CLI: issues and PRs as threads, plus the claim Episko writes
// when you dispatch an agent at one (src/claim.ts). `gh` is used for its credential, never
// the API directly. Every read degrades to `available: false`; only an explicit write fails loudly.

use std::io::{Read, Write};
use std::process::{Command, Output, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::codehost::*;
use crate::platform::augmented_path;
use crate::proxy::{net_command, redact};

const TTL: Duration = Duration::from_secs(60);

/// The active account's login, shared across repos (`gh api user` answers the same in every
/// folder) but only for TTL: `gh auth switch` is global, and a name kept past it blamed the
/// wrong account. A pinned project never reaches this cache; the pin is the answer.
static VIEWER: Mutex<Option<(Instant, Option<String>)>> = Mutex::new(None);

pub(crate) fn viewer_login(root: &str, account: Option<&str>) -> Option<String> {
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

/// Past this a call is given up on: a stalled network otherwise holds its pane for ever.
const GH_LIMIT: Duration = Duration::from_secs(90);

/// A write that was killed may still have landed, so it is never retried and never called failed.
pub(crate) const MAYBE_LANDED: &str = "no answer from GitHub; it may have gone through, so refresh before trying again";

/// One `gh` read, run as `account` when the project names one. `GH_TOKEN` is the only
/// per-call account selector gh has (`gh auth switch` is global), so the pinned account's
/// own token is handed to this one child and nothing else changes.
pub(crate) fn gh(root: &str, account: Option<&str>, args: &[&str]) -> Result<String, String> {
    let limit = GH_LIMIT.as_secs();
    run(root, account, args, None)?.ok_or_else(|| format!("GitHub did not answer within {limit}s"))
}

/// [`gh`] for a call that changes something.
pub(crate) fn gh_write(root: &str, account: Option<&str>, args: &[&str]) -> Result<String, String> {
    run(root, account, args, None)?.ok_or_else(|| MAYBE_LANDED.into())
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

/// [`gh_write`] with `stdin` piped in, for `gh api --input -`: a JSON body never rides on argv.
/// A failed API call prints GitHub's own `errors` on stdout, and that half is the actionable one.
pub(crate) fn gh_input(root: &str, account: Option<&str>, args: &[&str], stdin: &str) -> Result<String, String> {
    run(root, account, args, Some(stdin))?.ok_or_else(|| MAYBE_LANDED.into())
}

/// `None` is a call that ran out of time.
fn run(root: &str, account: Option<&str>, args: &[&str], stdin: Option<&str>) -> Result<Option<String>, String> {
    let out = finish(gh_command(root, account, args)?, stdin, GH_LIMIT).map_err(|e| format!("gh not available: {e}"))?;
    let Some(out) = out else { return Ok(None) };
    if !out.status.success() {
        let head = first_line(&String::from_utf8_lossy(&out.stderr));
        return Err(match stdin.and_then(|_| api_detail(&String::from_utf8_lossy(&out.stdout))) {
            Some(d) => format!("{head}: {d}"),
            None => head,
        });
    }
    Ok(Some(String::from_utf8_lossy(&out.stdout).to_string()))
}

/// Run `cmd` to its end, or kill it at `limit` and answer `None`. `platform::run_capped` cannot
/// serve here: it closes stdin.
fn finish(mut cmd: Command, stdin: Option<&str>, limit: Duration) -> std::io::Result<Option<Output>> {
    let mut child = cmd
        .stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    // Every pipe on its own thread, so a large answer cannot fill one while we wait on another.
    if let (Some(mut pipe), Some(body)) = (child.stdin.take(), stdin.map(str::to_string)) {
        std::thread::spawn(move || pipe.write_all(body.as_bytes()));
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let pipes: [Option<Box<dyn Read + Send>>; 2] =
        [child.stdout.take().map(|p| Box::new(p) as _), child.stderr.take().map(|p| Box::new(p) as _)];
    for (i, mut pipe) in pipes.into_iter().enumerate().filter_map(|(i, p)| Some((i, p?))) {
        let tx = tx.clone();
        std::thread::spawn(move || {
            let mut buf = vec![];
            let _ = pipe.read_to_end(&mut buf);
            let _ = tx.send((i, buf));
        });
    }
    let end = Instant::now() + limit;
    let mut got = [vec![], vec![]];
    for _ in 0..got.len() {
        let Ok((i, buf)) = rx.recv_timeout(end.saturating_duration_since(Instant::now())) else {
            let _ = child.kill();
            let _ = child.wait();
            return Ok(None);
        };
        got[i] = buf;
    }
    let [stdout, stderr] = got;
    Ok(Some(Output { status: child.wait()?, stdout, stderr }))
}

/// A GraphQL body that carries a `data` object, whatever errors ride beside it.
pub(crate) fn graphql_answered(stdout: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(stdout).ok().is_some_and(|v| v.get("data").is_some_and(|d| d.is_object()))
}

fn first_line(err: &str) -> String {
    redact(err.lines().find(|l| !l.trim().is_empty()).unwrap_or("gh failed").trim())
}

/// The `errors` of a GitHub error body, which arrive as strings or as `{message}` objects.
pub(crate) fn api_detail(stdout: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(stdout).ok()?;
    let msgs: Vec<String> = v.get("errors")?.as_array()?.iter()
        .filter_map(|e| e.as_str().or_else(|| e.get("message").and_then(|m| m.as_str())).map(str::to_string))
        .collect();
    (!msgs.is_empty()).then(|| msgs.join("; "))
}

fn gh_command(root: &str, account: Option<&str>, args: &[&str]) -> Result<Command, String> {
    let mut cmd = net_command("gh");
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
    let out = gh_quiet(&["auth", "token", "--hostname", "github.com", "--user", login])
        .map_err(|e| format!("gh not available: {e}"))?
        .ok_or_else(|| format!("gh took too long to look up its account {login}"))?;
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
    // Before the auth test below, which both of these would match on a word of their own.
    if e.contains("proxyconnect") || e.contains("proxy authentication required") {
        return "the proxy did not let this through; check Settings › Network".into();
    }
    if e.contains("resource not accessible by") {
        return "this GitHub login lacks the permission for that; a fine-grained token has to be given it".into();
    }
    if e.contains("known github host") {
        return "this project's remote is not on GitHub, and no code host is set up for it".into();
    }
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

/// A `gh` call about gh itself, in no repo.
fn gh_quiet(args: &[&str]) -> std::io::Result<Option<Output>> {
    let mut cmd = net_command("gh");
    cmd.env("PATH", augmented_path()).args(args).env("GH_PROMPT_DISABLED", "1").env("GH_NO_UPDATE_NOTIFIER", "1");
    finish(cmd, None, GH_LIMIT)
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
        let answer = match gh_quiet(&["auth", "status", "--json", "hosts"]).ok().flatten() {
            Some(o) if o.status.success() => GhAccounts {
                accounts: parse_accounts(&String::from_utf8_lossy(&o.stdout)),
                outdated: None,
            },
            Some(o) if rejects_json(&String::from_utf8_lossy(&o.stderr)) => GhAccounts {
                accounts: vec![],
                outdated: Some(
                    gh_quiet(&["--version"])
                        .ok()
                        .flatten()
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
    arr.iter().filter_map(|o| parse_thread(o, kind)).collect()
}

/// One element of `gh issue list` / `gh pr list`.
pub(crate) fn parse_thread(o: &serde_json::Value, kind: &str) -> Option<GhThread> {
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
        head_oid: o.get("headRefOid").and_then(|x| x.as_str()).filter(|s| !s.is_empty()).map(String::from),
        mergeable: None,
    })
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

#[cfg(test)]
mod tests {
    use super::*;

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
       "headRefName":"feat/worktree-quick-launch","headRefOid":"c0ffee","baseRefName":"dev","isCrossRepository":false,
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
    fn parses_prs_with_the_branch_that_links_them_to_a_local_checkout() {
        let t = parse_prs(PRS);
        assert_eq!(t[0].kind, "pr");
        assert_eq!(t[0].branch.as_deref(), Some("feat/worktree-quick-launch"));
        assert_eq!(t[0].author.as_deref(), Some("FAbrahamDev"));
        assert_eq!((t[0].head_oid.as_deref(), t[1].head_oid.as_deref()), (Some("c0ffee"), None));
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
    fn classifies_the_failures_that_need_different_answers() {
        assert!(classify("gh: command not found", None).contains("not installed"));
        assert!(classify("gh not available: No such file or directory", None).contains("not installed"));
        assert!(classify("error: not logged in to any GitHub hosts", None).contains("gh auth login"));
        assert!(classify("fatal: not a git repository", None).contains("not a GitHub repository"));
        // Logged in and refused: a new login changes nothing.
        let e = "GraphQL: Resource not accessible by personal access token (repository.pullRequests.nodes.0.statusCheckRollup)";
        assert!(classify(e, None).contains("permission") && !classify(e, None).contains("gh auth login"));
        let slow = "gh took too long to look up its account octocat";
        assert_eq!(classify(slow, None), slow);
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
    fn a_proxy_or_another_host_is_not_a_missing_login() {
        for e in [
            r#"Post "https://api.github.com/graphql": proxyconnect tcp: dial tcp 127.0.0.1:9: connect: connection refused"#,
            r#"Post "https://api.github.com/graphql": Proxy Authentication Required"#,
        ] {
            assert!(classify(e, None).contains("Settings › Network"), "{e}");
        }
        let e = "none of the git remotes configured for this repository point to a known GitHub host. To tell gh about a new GitHub host, please use `gh auth login`";
        assert!(classify(e, None).contains("not on GitHub"));
        for e in [MAYBE_LANDED, "GitHub did not answer within 90s"] {
            assert_eq!(classify(e, None), e, "a timeout keeps its own words");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_call_ends_by_itself_or_is_killed_at_its_limit() {
        let sh = |s: &str| {
            let mut c = Command::new("/bin/sh");
            c.args(["-c", s]);
            c
        };
        // More than a pipe holds, both ways, with stderr apart.
        let body = "x".repeat(300_000);
        let out = finish(sh("cat; echo oops >&2; exit 3"), Some(&body), Duration::from_secs(20)).unwrap().unwrap();
        assert_eq!((out.stdout.len(), out.stderr.as_slice(), out.status.code()), (body.len(), &b"oops\n"[..], Some(3)));
        let at = Instant::now();
        assert!(finish(sh("exec sleep 30"), None, Duration::from_millis(100)).unwrap().is_none());
        assert!(at.elapsed() < Duration::from_secs(10));
        assert!(finish(Command::new("/no/such/program"), None, Duration::from_secs(1)).is_err());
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
