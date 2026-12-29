// GitHub behind the code-host seam: github.rs's `gh` calls as the three provider traits. Every
// error leaves here classified. Dependabot's alerts, which only GitHub has, are deps.rs's.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use serde_json::{json, Value};

use crate::codehost::*;
use crate::git::{git_cmd, split_remote};
use crate::github::*;

const CAPS: Caps = Caps { ranges: true, review_extras: true, advisories: true, accounts: true };
const TTL: Duration = Duration::from_secs(60);

/// `gh` infers the repo from `root`; only its REST and GraphQL calls need the slug spelled out.
#[derive(Clone, Debug)]
pub(crate) struct Github {
    root: String,
    account: Option<String>, // the gh login this project is pinned to
}

pub(crate) fn of(root: &str, account: Option<&str>) -> Github {
    Github { root: root.into(), account: account.map(String::from) }
}

pub(crate) fn forge(root: &str, account: Option<&str>) -> Forge {
    Forge::from_one("GitHub", CAPS, of(root, account))
}

/// What the frontend is told about a github.com repo. No login: naming it would cost a `gh` call.
pub(crate) fn facts(slug: &str) -> ForgeFacts {
    ForgeFacts {
        kind: Kind::Github,
        label: "GitHub".into(),
        host: "github.com".into(),
        web_url: "https://github.com".into(),
        slug: slug.into(),
        login: None,
        caps: CAPS,
    }
}

/// [`facts`] for the host this PR really lives on: gh also answers for an Enterprise server.
fn facts_at(slug: &str, pr_url: &str) -> ForgeFacts {
    let mut f = facts(slug);
    let web = pr_url.split_once("/pull/").and_then(|(repo, _)| repo.strip_suffix(slug)?.strip_suffix('/'));
    if let Some((web, host)) = web.and_then(|w| Some((w, w.strip_prefix("https://")?))) {
        (f.web_url, f.host) = (web.into(), host.into());
    }
    f
}

/// An open PR with its checks.
#[derive(Clone, Debug)]
pub(crate) struct OpenPr {
    pub thread: GhThread,
    pub checks: Vec<PrCheck>,
}

/// The one slow list (seconds where the plain one takes half), behind the board's check marks.
static OPEN: Cache<Result<Vec<OpenPr>, String>> = Cache::new(usize::MAX);

/// Forget what was read about `root`, for `gh_invalidate` and `dep_invalidate`.
pub(crate) fn drop_root(root: &str) {
    OPEN.drop_root(root);
}

static SLUGS: Mutex<Option<HashMap<String, String>>> = Mutex::new(None); // a repo's slug never changes

impl Github {
    fn acct(&self) -> Option<&str> {
        self.account.as_deref()
    }
    fn who(&self) -> Option<String> {
        who_for(self.acct())
    }
    fn gh(&self, args: &[&str]) -> Result<String, String> {
        gh(&self.root, self.acct(), args).map_err(|e| classify(&e, self.who().as_deref()))
    }
    fn write(&self, args: &[&str]) -> Result<String, String> {
        gh_write(&self.root, self.acct(), args).map_err(|e| classify(&e, self.who().as_deref()))
    }
    fn api(&self, method: &str, path: &str, body: &Value) -> Result<Value, String> {
        let out = gh_input(&self.root, self.acct(), &["api", "--method", method, path, "--input", "-"], &body.to_string())
            .map_err(|e| classify(&e, self.who().as_deref()))?;
        Ok(serde_json::from_str(&out).unwrap_or(Value::Null))
    }

    /// `owner/repo` as gh resolves it for this root, which is the repo every other call here infers.
    fn slug(&self) -> Result<String, String> {
        if let Some(s) = SLUGS.lock().ok().and_then(|g| g.as_ref().and_then(|m| m.get(&self.root).cloned())) {
            return Ok(s);
        }
        let out = self.gh(&["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"])?;
        let slug = out.trim().to_string();
        if slug.split('/').count() != 2 {
            return Err(format!("gh named no repository here ({slug:?})"));
        }
        if let Ok(mut g) = SLUGS.lock() {
            g.get_or_insert_with(HashMap::new).insert(self.root.clone(), slug.clone());
        }
        Ok(slug)
    }

    /// The open PRs with their checks; `force` still shares a read already under way.
    pub(crate) fn open(&self, force: bool) -> Result<Vec<OpenPr>, String> {
        let key = format!("{}\u{0}{}", self.root, self.acct().unwrap_or_default());
        OPEN.get_or(&key, TTL, force, |_| true, || {
            self.gh(&["pr", "list", "--state", "open", "--limit", "60", "--json", OPEN_FIELDS]).map(|j| parse_open(&j))
        })
    }

    // `gh issue` and `gh pr` spell all of these alike.

    fn thread(&self, noun: &str, n: i64) -> Result<GhIssueRead, String> {
        let common = "number,title,url,state,body,author,assignees,labels,comments,createdAt,updatedAt";
        // `issue view` would reject the branches.
        let fields = if noun == "pr" { format!("{common},headRefName,baseRefName,isCrossRepository,isDraft") } else { common.into() };
        let json = self.gh(&[noun, "view", &n.to_string(), "--json", &fields])?;
        parse_issue_read(&json, n, noun).ok_or_else(|| "gh answered something this cannot read".into())
    }

    fn claim(&self, noun: &str, n: i64, ask: &ClaimAsk) -> ClaimOutcome {
        let n = n.to_string();
        let mut out = ClaimOutcome::default();
        if ask.assign {
            match self.write(&[noun, "edit", &n, "--add-assignee", "@me"]) {
                Ok(_) => out.assigned = true,
                Err(e) => out.problems.push(format!("assign: {e}")),
            }
        }
        if !ask.label.is_empty() {
            match self.write(&[noun, "edit", &n, "--add-label", ask.label]) {
                Ok(_) => out.labeled = true,
                Err(e) => out.problems.push(format!("label: {e}")),
            }
        }
        self.claim_comment(noun, &n, ask, &mut out);
        out
    }

    fn release(&self, noun: &str, n: i64, ask: &ClaimAsk) -> ClaimOutcome {
        let n = n.to_string();
        let mut out = ClaimOutcome::default();
        if ask.assign {
            if let Err(e) = self.write(&[noun, "edit", &n, "--remove-assignee", "@me"]) {
                out.problems.push(format!("unassign: {e}"));
            }
        }
        if !ask.label.is_empty() {
            if let Err(e) = self.write(&[noun, "edit", &n, "--remove-label", ask.label]) {
                out.problems.push(format!("label: {e}"));
            }
        }
        self.claim_comment(noun, &n, ask, &mut out);
        out
    }

    /// One comment per thread, updated and never appended. Older gh has no `--create-if-none`,
    /// so a refusal falls back to a plain comment, and the fallback's error is the one reported.
    /// A first try that merely went unanswered does not: it may have landed.
    fn claim_comment(&self, noun: &str, n: &str, ask: &ClaimAsk, out: &mut ClaimOutcome) {
        let Some(text) = ask.comment else { return };
        let said = match self.write(&[noun, "comment", n, "--edit-last", "--create-if-none", "--body", text]) {
            Err(e) if e != MAYBE_LANDED => self.write(&[noun, "comment", n, "--body", text]),
            said => said,
        };
        match said {
            Ok(_) => out.commented = true,
            Err(e) => out.problems.push(format!("comment: {e}")),
        }
    }
}

impl IssueTracker for Github {
    fn viewer(&self) -> Option<String> {
        viewer_login(&self.root, self.acct())
    }
    fn issues(&self) -> Result<Listed<GhThread>, String> {
        self.gh(&[
            "issue", "list", "--state", "open", "--limit", "60",
            "--json", "number,title,url,assignees,labels,updatedAt",
        ])
        .map(|j| Listed::whole(parse_issues(&j)))
    }
    fn issue(&self, n: i64) -> Result<GhIssueRead, String> {
        self.thread("issue", n)
    }
    fn claim_issue(&self, n: i64, ask: &ClaimAsk) -> ClaimOutcome {
        self.claim("issue", n, ask)
    }
    fn release_issue(&self, n: i64, ask: &ClaimAsk) -> ClaimOutcome {
        self.release("issue", n, ask)
    }
    fn close_issue(&self, n: i64, comment: &str) -> Result<(), String> {
        let n = n.to_string();
        self.write(&["issue", "comment", &n, "--body", comment])?;
        self.write(&["issue", "close", &n]).map(drop)
    }
}

impl CodeReview for Github {
    fn pulls(&self) -> Result<Listed<GhThread>, String> {
        let (prs, asked) = std::thread::scope(|s| {
            let asked = s.spawn(|| self.gh(&[
                "pr", "list", "--search", "review-requested:@me", "--state", "open", "--limit", "60",
                "--json", "number",
            ]));
            let prs = self.gh(&[
                "pr", "list", "--state", "open", "--limit", "60",
                "--json", "number,title,url,assignees,labels,updatedAt,headRefName,headRefOid,baseRefName,isCrossRepository,headRepositoryOwner,author,isDraft",
            ]);
            (prs, asked.join())
        });
        let mut threads = parse_prs(&prs?);
        if let Ok(Ok(asked)) = asked {
            mark_review_requested(&mut threads, &asked);
        }
        Ok(Listed::whole(threads))
    }
    fn pull(&self, n: i64) -> Result<GhIssueRead, String> {
        self.thread("pr", n)
    }
    fn claim_pull(&self, n: i64, ask: &ClaimAsk) -> ClaimOutcome {
        self.claim("pr", n, ask)
    }
    fn release_pull(&self, n: i64, ask: &ClaimAsk) -> ClaimOutcome {
        self.release("pr", n, ask)
    }
    /// A fork's PRs are in here: the branch you pushed to your own fork merges as one.
    fn merged(&self) -> Result<Listed<MergedPr>, String> {
        self.gh(&[
            "pr", "list", "--state", "merged", "--limit", "100",
            "--json", "number,title,url,headRefName,mergedAt",
        ])
        .map(|j| Listed::whole(parse_merged_prs(&j)))
    }
    /// Classic protection and rulesets both. The branch listing carries the flag for every
    /// branch; `rules/branches/<name>` would be one request per row.
    fn protected(&self) -> Result<Vec<String>, String> {
        // `--jq` over `--paginate` emits one name per line across every page.
        let out = self.gh(&[
            "api", "repos/{owner}/{repo}/branches", "--paginate",
            "--jq", ".[] | select(.protected) | .name",
        ])?;
        Ok(out.lines().map(str::trim).filter(|l| !l.is_empty()).map(str::to_string).collect())
    }
    fn review(&self, n: i64) -> Result<PrReview, String> {
        let slug = self.slug()?;
        let (owner, name) = slug.split_once('/').unwrap_or_default();
        let (q, o, r, num) = (format!("query={QUERY}"), format!("owner={owner}"), format!("name={name}"), format!("number={n}"));
        let json = self.gh(&["api", "graphql", "-f", &q, "-f", &o, "-f", &r, "-F", &num])?;
        let mut pr = parse_pr_review(&json, n)
            .ok_or_else(|| graphql_error(&json).unwrap_or_else(|| "no such pull request".into()))?;
        pr.forge = Some(facts_at(&slug, &pr.url));
        pr.slug = slug;
        Ok(pr)
    }
    fn fetch_remote(&self) -> String {
        let remotes = git_cmd(&self.root, &["remote", "-v"]).output().map(|o| String::from_utf8_lossy(&o.stdout).to_string());
        self.slug().ok().and_then(|s| remote_for(&s, &remotes.unwrap_or_default())).unwrap_or_else(|| "origin".into())
    }
    fn open_pull(&self, branch: &str, into: &str, title: &str, body: &str) -> Result<OpenedPr, String> {
        let slug = self.slug()?;
        let owner = slug.split('/').next().unwrap_or_default();
        let open = self.gh(&["api", &format!("repos/{slug}/pulls?state=open&head={owner}:{}&base={}", ref_path(branch), ref_path(into))])?;
        if let Some(pr) = serde_json::from_str::<Value>(&open).ok().and_then(|l| opened(l.get(0)?, true)) {
            return Ok(pr);
        }
        let made = self.api("POST", &format!("repos/{slug}/pulls"), &json!({ "title": title, "head": branch, "base": into, "body": body }))?;
        opened(&made, false).ok_or_else(|| "GitHub made the pull request but did not name it".into())
    }
    fn comment(&self, n: i64, body: &str) -> Result<(), String> {
        let slug = self.slug()?;
        self.api("POST", &format!("repos/{slug}/issues/{n}/comments"), &json!({ "body": body })).map(drop)
    }
    /// One POST carrying every line comment, then each file-level comment on its own after it,
    /// since the reviews endpoint has nowhere to put them.
    fn submit(&self, n: i64, ask: &ReviewAsk) -> Result<String, String> {
        let slug = self.slug()?;
        let files: Vec<&DraftComment> = ask.comments.iter().filter(|c| c.line.is_none()).collect();
        let has_lines = files.len() < ask.comments.len();
        // A bare COMMENT with no text and no line comments is a review GitHub refuses; the
        // file comments are then the whole of it.
        let mut url = String::new();
        if has_lines || ask.event != "COMMENT" || !ask.body.trim().is_empty() {
            let r = self.api("POST", &format!("repos/{slug}/pulls/{n}/reviews"), &review_payload(ask.commit_id, ask.event, ask.body, ask.comments))?;
            url = s(&r, "html_url");
        }
        let mut failed = 0;
        let mut first_err = String::new();
        for c in &files {
            match self.api("POST", &format!("repos/{slug}/pulls/{n}/comments"), &file_comment_payload(ask.commit_id, c)) {
                Ok(v) if url.is_empty() => url = s(&v, "html_url"),
                Ok(_) => {}
                Err(e) => {
                    failed += 1;
                    if first_err.is_empty() {
                        first_err = e;
                    }
                }
            }
        }
        if failed > 0 {
            let posted = if url.is_empty() { "nothing else was posted" } else { "the review itself was posted" };
            return Err(format!("{failed} of {} file comments did not land ({posted}): {first_err}", files.len()));
        }
        Ok(url)
    }
    /// `sha` is the guard: a push after the review makes GitHub refuse.
    fn merge(&self, n: i64, method: &str, head: &str) -> Result<(), String> {
        let slug = self.slug()?;
        self.api("PUT", &format!("repos/{slug}/pulls/{n}/merge"), &json!({ "merge_method": method, "sha": head })).map(drop)
    }
    fn deletable_head(&self, n: i64) -> Result<Option<String>, String> {
        let slug = self.slug()?;
        self.gh(&["api", &format!("repos/{slug}/pulls/{n}")]).map(|j| deletable_head(&j))
    }
    fn is_a_base(&self, branch: &str) -> Result<bool, String> {
        let slug = self.slug()?;
        let path = format!("repos/{slug}/pulls?state=open&per_page=1&base={}", ref_path(branch));
        self.gh(&["api", &path, "--jq", "length"]).map(|n| n.trim() != "0")
    }
    fn delete_branch(&self, branch: &str) -> Result<(), String> {
        let slug = self.slug()?;
        self.write(&["api", "--method", "DELETE", &format!("repos/{slug}/git/refs/heads/{}", ref_path(branch))]).map(drop)
    }
    fn reply(&self, n: i64, comment_id: i64, body: &str) -> Result<(), String> {
        let slug = self.slug()?;
        self.api("POST", &format!("repos/{slug}/pulls/{n}/comments/{comment_id}/replies"), &json!({ "body": body })).map(drop)
    }
    fn resolve(&self, thread_id: &str, resolve: bool) -> Result<(), String> {
        let verb = if resolve { "resolveReviewThread" } else { "unresolveReviewThread" };
        let q = format!("query=mutation($id:ID!){{{verb}(input:{{threadId:$id}}){{thread{{isResolved}}}}}}");
        let out = self.write(&["api", "graphql", "-f", &q, "-f", &format!("id={thread_id}")])?;
        graphql_error(&out).map_or(Ok(()), Err)
    }
    fn set_ready(&self, n: i64, ready: bool) -> Result<(), String> {
        let n = n.to_string();
        let mut args = vec!["pr", "ready", n.as_str()];
        if !ready {
            args.push("--undo");
        }
        self.write(&args).map(drop)
    }
}

impl Ci for Github {
    fn checks(&self, heads: &[PrHead], force: bool) -> Result<Vec<PrChecks>, String> {
        checks_among(heads, force, |force| self.open(force))
    }
}

/// The rollup list is cached on a clock of its own, so it may still be at the commit before: a
/// head it does not hold is worth one fresh read, and is otherwise left out.
fn checks_among(heads: &[PrHead], force: bool, open: impl Fn(bool) -> Result<Vec<OpenPr>, String>) -> Result<Vec<PrChecks>, String> {
    let pick = |open: Vec<OpenPr>| -> Vec<PrChecks> {
        let asked = |p: &OpenPr| heads.iter().any(|h| h.number == p.thread.number && p.thread.head_oid.as_ref() == Some(&h.oid));
        open.into_iter().filter(asked).map(|p| PrChecks { number: p.thread.number, checks: p.checks }).collect()
    };
    let got = pick(open(force)?);
    if force || got.len() >= heads.len() {
        return Ok(got);
    }
    Ok(open(true).map_or(got, pick))
}

// ---------- the open pull requests, with their checks ----------

const OPEN_FIELDS: &str = "number,title,url,author,labels,updatedAt,headRefName,headRefOid,isDraft,statusCheckRollup";

pub(crate) fn parse_open(json: &str) -> Vec<OpenPr> {
    let Ok(Value::Array(list)) = serde_json::from_str::<Value>(json) else { return vec![] };
    list.iter()
        .filter_map(|o| {
            Some(OpenPr {
                thread: parse_thread(o, "pr")?,
                checks: o.get("statusCheckRollup").and_then(Value::as_array).map(|a| a.iter().map(check_of).collect()).unwrap_or_default(),
            })
        })
        .collect()
}

/// A CheckRun, or a StatusContext with its `state` alone; from GraphQL or from `gh pr list`,
/// which names the workflow flat. A node that is neither has no name.
pub(crate) fn check_of(n: &Value) -> PrCheck {
    let or = |a: &str, b: &str| Some(s(n, a)).filter(|x| !x.is_empty()).unwrap_or_else(|| s(n, b));
    PrCheck {
        name: or("name", "context"),
        state: match n.get("state").and_then(Value::as_str) {
            Some(state) => CheckState::read("", state),
            None => CheckState::read(&s(n, "status"), &s(n, "conclusion")),
        },
        url: or("detailsUrl", "targetUrl"),
        workflow: n.pointer("/checkSuite/workflowRun/workflow/name").and_then(Value::as_str).map_or_else(|| s(n, "workflowName"), String::from),
    }
}

// ---------- one pull request, read in one round trip ----------

const QUERY: &str = r#"query($owner:String!,$name:String!,$number:Int!){
  viewer{login}
  repository(owner:$owner,name:$name){
    mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed
    pullRequest(number:$number){
      number title url state isDraft body createdAt updatedAt author{login}
      baseRefName headRefName baseRefOid headRefOid isCrossRepository
      mergeable mergeStateStatus reviewDecision
      commits(last:100){totalCount nodes{commit{oid messageHeadline committedDate author{name user{login}} parents(first:1){nodes{oid}}}}}
      forcePushes: timelineItems(itemTypes:[HEAD_REF_FORCE_PUSHED_EVENT],last:1){nodes{... on HeadRefForcePushedEvent{createdAt}}}
      rollup: commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){nodes{
        ... on CheckRun{name conclusion status detailsUrl checkSuite{workflowRun{workflow{name}}}}
        ... on StatusContext{context state targetUrl}
      }}}}}}
      reviewThreads(first:100){nodes{
        id isResolved isOutdated path line startLine originalLine originalStartLine diffSide subjectType
        comments(first:50){nodes{id databaseId author{login} body createdAt url diffHunk}}
      }}
      reviews(last:50){nodes{author{login} state body submittedAt commit{oid}}}
      comments(last:100){nodes{author{login} body createdAt}}
    }
  }
}"#;

fn graphql_error(json: &str) -> Option<String> {
    let v: Value = serde_json::from_str(json).ok()?;
    v.get("errors")?.as_array()?.first()?.get("message")?.as_str().map(str::to_string)
}

fn s(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").to_string()
}
fn login(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(|a| a.get("login")).and_then(Value::as_str).map(str::to_string)
}
fn nodes<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    v.get(k).and_then(|c| c.get("nodes")).and_then(Value::as_array).map_or(&[], Vec::as_slice)
}

/// The GraphQL answer, flattened. `None` only when there is no pull request at all; any other
/// field gh did not send reads as empty.
pub(crate) fn parse_pr_review(json: &str, number: i64) -> Option<PrReview> {
    let v: Value = serde_json::from_str(json).ok()?;
    let data = v.get("data")?;
    let repo = data.get("repository")?;
    let pr = repo.get("pullRequest").filter(|p| p.is_object())?;
    let viewer = login(data, "viewer");
    let allowed = |k: &str| repo.get(k).and_then(Value::as_bool).unwrap_or(false);
    let merge_methods = [("merge", "mergeCommitAllowed"), ("squash", "squashMergeAllowed"), ("rebase", "rebaseMergeAllowed")]
        .iter()
        .filter(|(_, k)| allowed(k))
        .map(|(m, _)| m.to_string())
        .collect();
    let int = |v: &Value, k: &str| v.get(k).and_then(Value::as_i64);

    let checks = nodes(pr, "rollup")
        .first()
        .and_then(|n| n.get("commit")?.get("statusCheckRollup")?.get("contexts")?.get("nodes")?.as_array())
        .map(|a| a.iter().map(check_of).filter(|c| !c.name.is_empty()).collect())
        .unwrap_or_default();
    let commits: Vec<PrCommit> = nodes(pr, "commits")
        .iter()
        .filter_map(|n| n.get("commit"))
        .map(|c| PrCommit {
            oid: s(c, "oid"),
            headline: s(c, "messageHeadline"),
            author: c.get("author").map(|a| login(a, "user").unwrap_or_else(|| s(a, "name"))).unwrap_or_default(),
            at: s(c, "committedDate"),
            parent: nodes(c, "parents").first().map(|p| s(p, "oid")).filter(|o| !o.is_empty()),
        })
        .collect();
    let commit_count = pr.get("commits").and_then(|c| int(c, "totalCount")).unwrap_or(commits.len() as i64);
    let threads = nodes(pr, "reviewThreads")
        .iter()
        .map(|t| PrThread {
            id: s(t, "id"),
            resolved: t.get("isResolved").and_then(Value::as_bool).unwrap_or(false),
            outdated: t.get("isOutdated").and_then(Value::as_bool).unwrap_or(false),
            path: s(t, "path"),
            line: int(t, "line"),
            start_line: int(t, "startLine"),
            original_line: int(t, "originalLine"),
            original_start_line: int(t, "originalStartLine"),
            side: s(t, "diffSide"),
            subject: s(t, "subjectType"),
            comments: nodes(t, "comments")
                .iter()
                .map(|c| PrComment {
                    id: s(c, "id"),
                    db_id: int(c, "databaseId").unwrap_or(0),
                    author: login(c, "author").unwrap_or_default(),
                    body: s(c, "body"),
                    at: s(c, "createdAt"),
                    url: s(c, "url"),
                    diff_hunk: s(c, "diffHunk"),
                })
                .collect(),
        })
        .collect();
    let reviews = nodes(pr, "reviews")
        .iter()
        .filter_map(|r| {
            let author = login(r, "author").unwrap_or_default();
            let state = s(r, "state");
            // Someone else's pending review is invisible on GitHub; it must be here too.
            if state == "PENDING" && Some(&author) != viewer.as_ref() {
                return None;
            }
            Some(PrReviewEntry {
                author,
                state,
                body: s(r, "body"),
                at: s(r, "submittedAt"),
                commit: r.get("commit").map(|c| s(c, "oid")).unwrap_or_default(),
            })
        })
        .collect();
    let comments = nodes(pr, "comments")
        .iter()
        .map(|c| GhComment { who: login(c, "author").unwrap_or_default(), at: s(c, "createdAt"), body: s(c, "body") })
        .collect();

    Some(PrReview {
        available: true,
        reason: None,
        number: int(pr, "number").unwrap_or(number),
        slug: String::new(),
        title: s(pr, "title"),
        url: s(pr, "url"),
        state: s(pr, "state"),
        draft: pr.get("isDraft").and_then(Value::as_bool).unwrap_or(false),
        author: login(pr, "author"),
        body: s(pr, "body"),
        created_at: s(pr, "createdAt"),
        updated_at: s(pr, "updatedAt"),
        base_ref: s(pr, "baseRefName"),
        head_ref: s(pr, "headRefName"),
        base_oid: s(pr, "baseRefOid"),
        head_oid: s(pr, "headRefOid"),
        // Unknown reads as a fork: the one thing it gates is deleting the head branch.
        same_repo: pr.get("isCrossRepository").and_then(Value::as_bool) == Some(false),
        mergeable: s(pr, "mergeable"),
        merge_state: s(pr, "mergeStateStatus"),
        review_decision: pr.get("reviewDecision").and_then(Value::as_str).filter(|d| !d.is_empty()).map(str::to_string),
        merge_methods,
        viewer,
        checks,
        commits,
        commit_count,
        forced_at: nodes(pr, "forcePushes").first().map(|n| s(n, "createdAt")).filter(|a| !a.is_empty()),
        threads,
        reviews,
        comments,
        forge: None,
        checks_error: None,
    })
}

// ---------- the writes' bodies ----------

/// The reviews endpoint's body: line comments only (a file-level one has no line to sit on),
/// and never the deprecated `position`.
pub(crate) fn review_payload(commit_id: &str, event: &str, body: &str, comments: &[DraftComment]) -> Value {
    let lines: Vec<Value> = comments
        .iter()
        .filter_map(|c| {
            let line = c.line?;
            let mut o = json!({
                "path": c.path, "body": c.body, "line": line,
                "side": c.side.clone().unwrap_or_else(|| "RIGHT".into()),
            });
            if let Some(sl) = c.start_line {
                o["start_line"] = json!(sl);
                o["start_side"] = json!(c.start_side.clone().or_else(|| c.side.clone()).unwrap_or_else(|| "RIGHT".into()));
            }
            Some(o)
        })
        .collect();
    json!({ "commit_id": commit_id, "event": event, "body": body, "comments": lines })
}

pub(crate) fn file_comment_payload(commit_id: &str, c: &DraftComment) -> Value {
    json!({ "body": c.body, "commit_id": commit_id, "path": c.path, "subject_type": "file" })
}

/// A branch name as URL path segments: each one percent-encoded, the `/` between them kept,
/// since the refs endpoint reads `heads/feat/x` as the ref's own path.
pub(crate) fn ref_path(branch: &str) -> String {
    branch
        .split('/')
        .map(|seg| {
            seg.bytes()
                .map(|b| match b {
                    b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => (b as char).to_string(),
                    _ => format!("%{b:02X}"),
                })
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("/")
}

fn opened(v: &Value, existed: bool) -> Option<OpenedPr> {
    Some(OpenedPr { number: v.get("number")?.as_i64()?, url: v.get("html_url")?.as_str()?.to_string(), existed })
}

/// The head branch `pulls/{n}` says may be deleted: only one that lives in the base repo,
/// and never that repo's default branch.
pub(crate) fn deletable_head(pull_json: &str) -> Option<String> {
    let v: Value = serde_json::from_str(pull_json).ok()?;
    let head_repo = v.pointer("/head/repo/full_name")?.as_str()?;
    let base_repo = v.pointer("/base/repo/full_name")?.as_str()?;
    let branch = v.pointer("/head/ref")?.as_str()?;
    let default = v.pointer("/base/repo/default_branch").and_then(Value::as_str);
    (head_repo.eq_ignore_ascii_case(base_repo) && !branch.is_empty() && Some(branch) != default).then(|| branch.to_string())
}

/// The remote whose URL names `slug` (from `git remote -v`), github.com first, so an ssh
/// alias or a mirror still serves; `None` lets the caller fall back to `origin`.
pub(crate) fn remote_for(slug: &str, remotes: &str) -> Option<String> {
    let mut hits: Vec<(bool, &str)> = remotes
        .lines()
        .filter_map(|l| {
            let mut f = l.split_whitespace();
            let (name, url) = (f.next()?, f.next()?);
            let (host, owner_repo) = split_remote(url);
            owner_repo
                .filter(|o| o.eq_ignore_ascii_case(slug))
                .map(|_| (host.as_deref() != Some("github.com"), name))
        })
        .collect();
    hits.sort_by_key(|(not_github, _)| *not_github);
    hits.first().map(|(_, n)| n.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    // Shaped like the real answer for respeak-io/episko#199 and cli/cli#14578, cut down.
    const FULL: &str = r#"{"data":{"viewer":{"login":"me"},"repository":{
      "mergeCommitAllowed":false,"squashMergeAllowed":true,"rebaseMergeAllowed":true,
      "pullRequest":{"number":42,"title":"t","url":"https://github.com/o/r/pull/42","state":"OPEN","isDraft":true,
        "body":"b","createdAt":"c","updatedAt":"u","author":{"login":"alice"},
        "baseRefName":"main","headRefName":"feat/x","baseRefOid":"aa","headRefOid":"bb","isCrossRepository":true,
        "mergeable":"CONFLICTING","mergeStateStatus":"DIRTY","reviewDecision":"CHANGES_REQUESTED",
        "commits":{"totalCount":162,"nodes":[
          {"commit":{"oid":"b0","messageHeadline":"g","committedDate":"d0","author":{"name":"Bob B","user":null},"parents":{"nodes":[]}}},
          {"commit":{"oid":"bb","messageHeadline":"h","committedDate":"d","author":{"name":"Bob B","user":null},"parents":{"nodes":[{"oid":"b0"}]}}}]},
        "forcePushes":{"nodes":[{"createdAt":"2026-10-20T09:00:00Z"}]},
        "rollup":{"nodes":[{"commit":{"statusCheckRollup":{"contexts":{"nodes":[
          {"name":"build","conclusion":null,"status":"IN_PROGRESS","detailsUrl":"https://ci/1","checkSuite":{"workflowRun":{"workflow":{"name":"ci"}}}},
          {"name":"lint","conclusion":"FAILURE","status":"COMPLETED","detailsUrl":null,"checkSuite":{"workflowRun":null}},
          {"context":"netlify","state":"SUCCESS","targetUrl":"https://n/1"},
          {}
        ]}}}}]},
        "reviewThreads":{"nodes":[
          {"id":"T1","isResolved":true,"isOutdated":false,"path":"a.rs","line":10,"startLine":null,"originalLine":10,
           "originalStartLine":null,"diffSide":"RIGHT","subjectType":"LINE",
           "comments":{"nodes":[{"id":"C1","databaseId":101,"author":{"login":"alice"},"body":"x","createdAt":"t1","url":"u1","diffHunk":"@@ -1 +1 @@"}]}},
          {"id":"T2","isResolved":false,"isOutdated":true,"path":"a.rs","line":null,"startLine":null,"originalLine":218,
           "originalStartLine":216,"diffSide":"RIGHT","subjectType":"LINE","comments":{"nodes":[]}},
          {"id":"T3","isResolved":false,"isOutdated":false,"path":"b.md","line":null,"startLine":null,"originalLine":null,
           "originalStartLine":null,"diffSide":"RIGHT","subjectType":"FILE","comments":{"nodes":[{"id":"C3","author":null}]}},
          {"id":"T4","isResolved":false,"isOutdated":false,"path":"a.rs","line":423,"startLine":384,"originalLine":388,
           "originalStartLine":384,"diffSide":"LEFT","subjectType":"LINE","comments":{"nodes":[]}}
        ]},
        "reviews":{"nodes":[
          {"author":{"login":"carol"},"state":"APPROVED","body":"","submittedAt":"s","commit":{"oid":"bb"}},
          {"author":{"login":"dave"},"state":"PENDING","body":"","submittedAt":null,"commit":null},
          {"author":{"login":"me"},"state":"PENDING","body":"draft","submittedAt":null,"commit":{"oid":"bb"}}
        ]},
        "comments":{"nodes":[{"author":{"login":"erin"},"body":"hi","createdAt":"t"}]}
      }}}}"#;

    #[test]
    fn a_pull_request_is_read_from_the_list_and_from_the_answer() {
        let v = json!({ "number": 7, "html_url": "https://github.com/o/r/pull/7" });
        assert_eq!(opened(&v, true), Some(OpenedPr { number: 7, url: "https://github.com/o/r/pull/7".into(), existed: true }));
        assert_eq!(opened(&json!({ "message": "Validation Failed" }), false), None);
    }

    #[test]
    fn reads_a_whole_pull_request_out_of_one_answer() {
        let r = parse_pr_review(FULL, 42).unwrap();
        assert!(r.available && r.draft);
        assert!(!r.same_repo, "isCrossRepository is a fork");
        assert_eq!(r.merge_methods, vec!["squash", "rebase"]);
        assert_eq!(r.review_decision.as_deref(), Some("CHANGES_REQUESTED"));
        assert_eq!(r.viewer.as_deref(), Some("me"));
        assert_eq!(r.commits[0].author, "Bob B", "a commit with no GitHub user is named by git");
        assert_eq!(r.commit_count, 162, "the whole PR's count, not the window's");
        assert_eq!(r.forced_at.as_deref(), Some("2026-10-20T09:00:00Z"));
        assert_eq!(r.commits[1].parent.as_deref(), Some("b0"));
        assert_eq!(r.commits[0].parent, None, "a root commit has no parent");

        let c: Vec<(&str, CheckState, &str, &str)> =
            r.checks.iter().map(|c| (c.name.as_str(), c.state, c.url.as_str(), c.workflow.as_str())).collect();
        assert_eq!(c, vec![
            ("build", CheckState::Pending, "https://ci/1", "ci"),
            ("lint", CheckState::Fail, "", ""),
            ("netlify", CheckState::Pass, "https://n/1", ""),
        ], "a node that is neither kind is dropped");

        let t = &r.threads;
        assert!(t[0].resolved && !t[0].outdated && t[0].line == Some(10));
        assert_eq!(t[0].comments[0].db_id, 101);
        assert!(t[1].outdated && t[1].line.is_none() && t[1].original_start_line == Some(216));
        assert_eq!((t[2].subject.as_str(), t[2].line), ("FILE", None));
        assert_eq!(t[2].comments[0].author, "", "a deleted user is an empty name, not a lost comment");
        assert_eq!((t[3].start_line, t[3].line, t[3].side.as_str()), (Some(384), Some(423), "LEFT"));

        let who: Vec<&str> = r.reviews.iter().map(|v| v.author.as_str()).collect();
        assert_eq!(who, vec!["carol", "me"], "another person's pending review stays invisible");
        assert_eq!(r.reviews[1].at, "");
        assert_eq!(r.comments[0].who, "erin");
    }

    #[test]
    fn a_minimal_answer_is_still_a_pull_request() {
        let r = parse_pr_review(r#"{"data":{"repository":{"pullRequest":{}}}}"#, 9).unwrap();
        assert_eq!(r.number, 9);
        assert!(r.checks.is_empty() && r.threads.is_empty() && r.merge_methods.is_empty());
        assert!(!r.same_repo && r.review_decision.is_none() && r.viewer.is_none());
        assert_eq!((r.commit_count, r.forced_at), (0, None), "never force-pushed");

        let no_total = r#"{"data":{"repository":{"pullRequest":{"commits":{"nodes":[{"commit":{"oid":"a"}},{"commit":{"oid":"b"}}]}}}}}"#;
        let r = parse_pr_review(no_total, 9).unwrap();
        assert_eq!(r.commit_count, 2, "no totalCount counts the commits that came");
        assert!(r.commits.iter().all(|c| c.parent.is_none()), "no parents asked for is none");
    }

    #[test]
    fn no_pull_request_is_no_read() {
        let missing = r#"{"data":{"repository":{"pullRequest":null}},"errors":[{"message":"Could not resolve to a PullRequest with the number of 9."}]}"#;
        assert!(parse_pr_review(missing, 9).is_none());
        assert_eq!(graphql_error(missing).as_deref(), Some("Could not resolve to a PullRequest with the number of 9."));
        assert!(parse_pr_review("[]", 9).is_none() && parse_pr_review("", 9).is_none());
    }

    #[test]
    fn the_remote_is_the_one_that_names_the_repo() {
        let remotes = "mirror\thttps://gitlab.com/Owner/Repo.git (fetch)\n\
                       mirror\thttps://gitlab.com/Owner/Repo.git (push)\n\
                       me\tgit@github.com:me/repo.git (fetch)\n\
                       up\tgit@github.com:owner/repo (fetch)\n";
        assert_eq!(remote_for("Owner/Repo", remotes).as_deref(), Some("up"), "github.com first, any case");
        assert_eq!(remote_for("Owner/Repo", "m\thttps://gitlab.com/owner/repo (fetch)\n").as_deref(), Some("m"));
        assert_eq!(remote_for("Owner/Repo", "w\tgithub.com-work:owner/repo.git (fetch)\n").as_deref(), Some("w"), "an ssh alias");
        assert_eq!(remote_for("owner/repo", "origin\thttps://github.com/owner/other (fetch)\n"), None);
    }

    fn draft(path: &str, line: Option<i64>, start: Option<i64>) -> DraftComment {
        DraftComment { path: path.into(), body: "b".into(), line, side: None, start_line: start, start_side: None }
    }

    #[test]
    fn a_review_carries_line_comments_and_leaves_file_ones_for_their_own_call() {
        let cs = [draft("a.rs", Some(5), None), draft("b.rs", Some(9), Some(7)), draft("c.md", None, None)];
        let p = review_payload("c0ffee", "APPROVE", "ok", &cs);
        assert_eq!(p["event"], "APPROVE");
        let lines = p["comments"].as_array().unwrap();
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0], json!({"path":"a.rs","body":"b","line":5,"side":"RIGHT"}));
        assert_eq!(lines[1]["start_line"], 7);
        assert_eq!(lines[1]["start_side"], "RIGHT");
        assert!(lines.iter().all(|c| c.get("position").is_none()));
        assert_eq!(file_comment_payload("c0ffee", &cs[2]),
            json!({"body":"b","commit_id":"c0ffee","path":"c.md","subject_type":"file"}));
    }

    #[test]
    fn a_branch_is_deleted_only_from_its_own_repo() {
        let pull = |head: &str, r: &str| format!(
            r#"{{"head":{{"ref":"{r}","repo":{{"full_name":"{head}"}}}},"base":{{"repo":{{"full_name":"o/r","default_branch":"main"}}}}}}"#);
        assert_eq!(deletable_head(&pull("O/R", "feat/x")).as_deref(), Some("feat/x"));
        assert_eq!(deletable_head(&pull("fork/r", "feat/x")), None);
        assert_eq!(deletable_head(&pull("o/r", "main")), None);
        assert_eq!(deletable_head(r#"{"head":{"ref":"x","repo":null},"base":{"repo":{"full_name":"o/r"}}}"#), None, "a deleted fork");
        assert_eq!(ref_path("feat/a b#1"), "feat/a%20b%231");
    }

    #[test]
    fn a_review_on_an_enterprise_server_is_not_called_github_com() {
        let f = facts_at("o/r", "https://ghe.corp.example/o/r/pull/3");
        assert_eq!((f.host.as_str(), f.web_url.as_str()), ("ghe.corp.example", "https://ghe.corp.example"));
        for url in ["https://github.com/o/r/pull/3", "", "https://elsewhere/x/y/pull/3"] {
            assert_eq!(facts_at("o/r", url), facts("o/r"), "{url:?}");
        }
    }

    #[test]
    fn the_board_and_the_review_read_a_check_alike() {
        // `gh pr list` flattens what the review's own query nests.
        let json = r#"[{"number":4,"headRefName":"x","statusCheckRollup":[
          {"__typename":"CheckRun","name":"build","workflowName":"ci","status":"COMPLETED","conclusion":"FAILURE","detailsUrl":"u"},
          {"__typename":"StatusContext","context":"netlify","state":"SUCCESS","targetUrl":"n"},
          {"__typename":"CheckRun","name":"old","status":"COMPLETED","conclusion":"STALE"},
          {"__typename":"CheckRun","name":"note","status":"COMPLETED","conclusion":"NEUTRAL"}]},
          {"number":5,"statusCheckRollup":null},{"title":"no number"}]"#;
        let open = parse_open(json);
        assert_eq!(open.len(), 2);
        let c: Vec<(&str, CheckState, &str, &str)> =
            open[0].checks.iter().map(|c| (c.name.as_str(), c.state, c.url.as_str(), c.workflow.as_str())).collect();
        assert_eq!(c, vec![
            ("build", CheckState::Fail, "u", "ci"),
            ("netlify", CheckState::Pass, "n", ""),
            ("old", CheckState::Fail, "", ""),
            ("note", CheckState::Neutral, "", ""),
        ]);
        assert!(open[1].checks.is_empty(), "no CI is an empty list, not a missing PR");
        assert!(parse_open("<html>").is_empty());
    }

    #[test]
    fn checks_belong_to_one_commit_and_a_list_from_before_the_push_is_read_again() {
        let at = |oid: &str| parse_open(&format!(r#"[{{"number":4,"headRefOid":"{oid}","statusCheckRollup":[{{"context":"ci","state":"SUCCESS"}}]}}]"#));
        let heads = [PrHead { number: 4, oid: "b".into() }];
        let ask = |cached: &str, now: Result<&str, String>, force| {
            let reads = std::cell::RefCell::new(vec![]);
            let got = checks_among(&heads, force, |f| {
                reads.borrow_mut().push(f);
                if f { now.clone().map(at) } else { Ok(at(cached)) }
            });
            (got.unwrap().len(), reads.into_inner())
        };
        assert_eq!(ask("b", Ok("b"), false), (1, vec![false]));
        assert_eq!(ask("a", Ok("b"), false), (1, vec![false, true]));
        assert_eq!(ask("a", Ok("c"), false), (0, vec![false, true]), "never another commit's result");
        assert_eq!(ask("a", Err("down".into()), false), (0, vec![false, true]));
        assert_eq!(ask("a", Ok("c"), true), (0, vec![true]), "a fresh answer is not asked for twice");
        assert!(OPEN_FIELDS.contains("headRefOid"));
    }
}
