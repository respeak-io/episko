// What a code host is to the rest of the app: the shapes on the wire, the three traits a
// provider implements, the one check vocabulary, and the cache above them. Names no provider
// and does no I/O; the adapters are github_pr.rs and forgejo.rs, chosen in hosts.rs.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use crate::maint::CiStatus;

// ---------- who the forge is ----------

#[derive(serde::Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    Github,
    Forgejo, // Gitea too, told apart by its label
}

/// What differs between providers and nothing else: false hides a control, and the trait
/// method behind it answers [`NOT_HERE`].
#[derive(serde::Serialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
pub(crate) struct Caps {
    pub ranges: bool,        // a review comment over several lines
    pub review_extras: bool, // file comments, suggestions, thread reply and resolve, draft toggle
    pub advisories: bool,    // a feed of vulnerable dependencies
    pub accounts: bool,      // several logins to pick from per project
}

#[derive(serde::Serialize, Clone, PartialEq, Debug)]
pub(crate) struct ForgeFacts {
    pub kind: Kind,
    pub label: String, // "GitHub", "Forgejo", "Gitea": how the UI names it
    pub host: String,
    pub web_url: String, // no trailing slash; a subpath install keeps its path
    pub slug: String,    // owner/repo
    pub login: Option<String>,
    pub caps: Caps,
}

pub(crate) const NOT_HERE: &str = "this code host cannot do that from Episko";

// ---------- issues and pull requests ----------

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
    pub updated_at: String, // ISO-8601; the frontend parses
    pub review_requested: bool, // a PR asking for YOUR review; always false for an issue
    pub head_oid: Option<String>, // a PR's head commit, what its checks are asked for by
    #[serde(skip)]
    pub mergeable: Option<bool>, // where the list itself says so; for dep_report alone
}

#[derive(serde::Serialize, Clone, Debug)]
pub(crate) struct GhResult {
    pub available: bool, // false: no forge could answer for this repo
    pub reason: Option<String>, // shown as one quiet row, never an error dialog
    pub threads: Vec<GhThread>,
    pub viewer: Option<String>, // who the forge thinks you are; tells your claims from a colleague's
    pub problems: Vec<String>, // what is missing from a board that did answer
}

impl GhResult {
    pub(crate) fn unavailable(reason: impl Into<String>) -> Self {
        Self { available: false, reason: Some(reason.into()), threads: vec![], viewer: None, problems: vec![] }
    }
}

/// One comment, flattened to what the reader draws.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub(crate) struct GhComment {
    pub who: String,
    pub at: String, // ISO-8601; the frontend parses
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
    pub(crate) fn unavailable(number: i64, kind: &str, reason: impl Into<String>) -> Self {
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

#[derive(serde::Serialize, Clone, Debug, Default, PartialEq)]
pub(crate) struct ClaimOutcome {
    pub assigned: bool,
    pub commented: bool,
    pub labeled: bool,
    pub problems: Vec<String>, // in the user's words rather than the forge's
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

/// Branches the forge itself protects, and whether we could ask. Same rule as `MergedPrs`:
/// `available: false` must not read as "nothing is protected".
#[derive(serde::Serialize, Clone, Debug, Default)]
pub(crate) struct ProtectedBranches {
    pub available: bool,
    pub reason: Option<String>,
    pub names: Vec<String>,
}

// ---------- checks ----------
// CI is what runners report to the forge, check runs and commit statuses, whoever ran them.

#[derive(serde::Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub(crate) enum CheckState {
    Pass,
    Fail,
    Pending,
    Skip,
    Neutral,
}

impl CheckState {
    /// A check run's `status` and `conclusion`, or a commit status's `state` alone (`status`
    /// empty). The words are `maint_ci::check_status`'s; one it does not know is no verdict and
    /// waits, since read as neutral it would let a pass beside it call the pull request ready.
    pub(crate) fn read(status: &str, conclusion: &str) -> Self {
        match crate::maint_ci::check_status(status, conclusion) {
            CiStatus::Pass => Self::Pass,
            CiStatus::Fail | CiStatus::Cancelled => Self::Fail,
            CiStatus::Skip => Self::Skip,
            CiStatus::Neutral => Self::Neutral,
            CiStatus::Running | CiStatus::Unknown => Self::Pending,
        }
    }
}

#[derive(serde::Serialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChecksRollup {
    pub total: u32,
    pub passed: u32,
    pub failed: u32,
    pub pending: u32,
    pub skipped: u32,
}

impl ChecksRollup {
    /// Neutral passes, as GitHub's merge rule has it.
    pub(crate) fn of(states: impl IntoIterator<Item = CheckState>) -> Self {
        let mut r = Self::default();
        for s in states {
            r.total += 1;
            match s {
                CheckState::Pass | CheckState::Neutral => r.passed += 1,
                CheckState::Fail => r.failed += 1,
                CheckState::Pending => r.pending += 1,
                CheckState::Skip => r.skipped += 1,
            }
        }
        r
    }
}

/// A pull request whose checks are wanted; the oid is what a forge without a per-PR rollup asks by.
#[derive(serde::Deserialize, Clone, Debug, PartialEq)]
pub(crate) struct PrHead {
    pub number: i64,
    pub oid: String,
}

/// One PR's checks. A PR that could not be read is absent, never present and empty: empty
/// means the forge answered that nothing ran.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct PrChecks {
    pub number: i64,
    pub checks: Vec<PrCheck>,
}

/// What the board draws per PR.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub(crate) struct PrChecksRow {
    pub number: i64,
    pub checks: ChecksRollup,
    pub failing: Vec<String>, // names, for the tooltip
}

impl PrChecks {
    pub(crate) const FAILING_MAX: usize = 5;

    pub(crate) fn row(&self) -> PrChecksRow {
        PrChecksRow {
            number: self.number,
            checks: ChecksRollup::of(self.checks.iter().map(|c| c.state)),
            failing: self.checks.iter().filter(|c| c.state == CheckState::Fail).map(|c| c.name.clone()).take(Self::FAILING_MAX).collect(),
        }
    }
}

#[derive(serde::Serialize, Clone, Debug, Default, PartialEq)]
pub(crate) struct PrChecksRead {
    pub available: bool,
    pub reason: Option<String>, // also set beside `available: true` when only some heads were read
    pub prs: Vec<PrChecksRow>,
}

// ---------- one pull request under review ----------

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub(crate) struct PrCheck {
    pub name: String,
    pub state: CheckState,
    pub url: String,
    pub workflow: String,
}

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub(crate) struct PrCommit {
    pub oid: String,
    pub headline: String,
    pub author: String,
    pub at: String,
    pub parent: Option<String>, // first parent: the oldest commit of a 100-commit window has none in the list
}

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub(crate) struct PrComment {
    pub id: String,
    pub db_id: i64, // on GitHub, REST replies address a comment by this, GraphQL by `id`
    pub author: String,
    pub body: String,
    pub at: String,
    pub url: String,
    pub diff_hunk: String,
}

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub(crate) struct PrThread {
    pub id: String,
    pub resolved: bool,
    pub outdated: bool,
    pub path: String,
    pub line: Option<i64>, // null for a FILE subject and for an outdated thread
    pub start_line: Option<i64>,
    pub original_line: Option<i64>,
    pub original_start_line: Option<i64>,
    pub side: String,
    pub subject: String,
    pub comments: Vec<PrComment>,
}

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub(crate) struct PrReviewEntry {
    pub author: String,
    pub state: String,
    pub body: String,
    pub at: String,
    pub commit: String,
}

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub(crate) struct PrReview {
    pub available: bool,
    pub reason: Option<String>,
    pub number: i64,
    pub slug: String,
    pub title: String,
    pub url: String,
    pub state: String,
    pub draft: bool,
    pub author: Option<String>,
    pub body: String,
    pub created_at: String,
    pub updated_at: String,
    pub base_ref: String,
    pub head_ref: String,
    pub base_oid: String,
    pub head_oid: String,
    pub same_repo: bool,
    pub mergeable: String,
    pub merge_state: String,
    pub review_decision: Option<String>,
    pub merge_methods: Vec<String>,
    pub viewer: Option<String>,
    pub checks: Vec<PrCheck>,
    pub commits: Vec<PrCommit>, // the latest 100 at most; `commit_count` is the whole PR's
    pub commit_count: i64,
    pub forced_at: Option<String>, // the latest force-push: a reviewed head missing from `commits` may be gone
    pub threads: Vec<PrThread>,
    pub reviews: Vec<PrReviewEntry>,
    pub comments: Vec<GhComment>,
    pub forge: Option<ForgeFacts>, // whose rules, words and capabilities this review follows
    pub checks_error: Option<String>, // set: `checks` is empty because it was not read
}

impl PrReview {
    pub(crate) fn unavailable(number: i64, reason: impl Into<String>) -> Self {
        Self {
            available: false,
            reason: Some(reason.into()),
            number,
            slug: String::new(),
            title: String::new(),
            url: String::new(),
            state: String::new(),
            draft: false,
            author: None,
            body: String::new(),
            created_at: String::new(),
            updated_at: String::new(),
            base_ref: String::new(),
            head_ref: String::new(),
            base_oid: String::new(),
            head_oid: String::new(),
            same_repo: false,
            mergeable: String::new(),
            merge_state: String::new(),
            review_decision: None,
            merge_methods: vec![],
            viewer: None,
            checks: vec![],
            commits: vec![],
            commit_count: 0,
            forced_at: None,
            threads: vec![],
            reviews: vec![],
            comments: vec![],
            forge: None,
            checks_error: None,
        }
    }
}

#[derive(serde::Deserialize, Clone, Debug, PartialEq)]
pub(crate) struct DraftComment {
    pub path: String,
    pub body: String,
    pub line: Option<i64>, // None: a file-level comment, which GitHub's reviews endpoint cannot carry
    pub side: Option<String>,
    pub start_line: Option<i64>,
    pub start_side: Option<String>,
}

/// The pull request of a branch, found or just made.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub(crate) struct OpenedPr {
    pub number: i64,
    pub url: String,
    pub existed: bool,
}

// ---------- what a provider implements ----------
// Every error is a finished sentence for the UI; a command never re-classifies one.

/// A list, and what is missing from it when it had to be cut short.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Listed<T> {
    pub items: Vec<T>,
    pub problem: Option<String>,
}

impl<T> Listed<T> {
    pub(crate) fn whole(items: Vec<T>) -> Self {
        Self { items, problem: None }
    }
}

/// Marks the claim comment as ours: the last comment you wrote may be a real reply, and a
/// reader on the forge sees that a machine wrote this one.
pub(crate) const CLAIM_MARKER: &str = "<!-- episko:claim -->";

/// One claim or one release, which undoes exactly these parts.
pub(crate) struct ClaimAsk<'a> {
    pub assign: bool,
    pub label: &'a str,            // empty: no label
    pub comment: Option<&'a str>, // the whole text, CLAIM_MARKER first; edited in place when one exists
}

pub(crate) struct ReviewAsk<'a> {
    pub commit_id: &'a str,
    pub event: &'a str, // "COMMENT" | "APPROVE" | "REQUEST_CHANGES", mapped by the adapter
    pub body: &'a str,
    pub comments: &'a [DraftComment],
}

pub(crate) trait IssueTracker: Send + Sync {
    fn viewer(&self) -> Option<String>;
    fn issues(&self) -> Result<Listed<GhThread>, String>;
    fn issue(&self, n: i64) -> Result<GhIssueRead, String>;
    fn claim_issue(&self, n: i64, ask: &ClaimAsk) -> ClaimOutcome;
    fn release_issue(&self, n: i64, ask: &ClaimAsk) -> ClaimOutcome;
    /// Comments first, so a failed close leaves an explanation rather than a silent close.
    fn close_issue(&self, n: i64, comment: &str) -> Result<(), String>;
}

pub(crate) trait CodeReview: Send + Sync {
    fn pulls(&self) -> Result<Listed<GhThread>, String>;
    fn pull(&self, n: i64) -> Result<GhIssueRead, String>;
    fn claim_pull(&self, n: i64, ask: &ClaimAsk) -> ClaimOutcome;
    fn release_pull(&self, n: i64, ask: &ClaimAsk) -> ClaimOutcome;
    /// The evidence behind a force-delete: only what did merge. A fork's branch may be among
    /// them, since the one you pushed to your own fork is a local branch here too.
    fn merged(&self) -> Result<Listed<MergedPr>, String>;
    fn protected(&self) -> Result<Vec<String>, String>;
    /// Fills `slug`, `forge`, `checks` and `checks_error` itself.
    fn review(&self, n: i64) -> Result<PrReview, String>;
    /// The git remote holding the PR's objects.
    fn fetch_remote(&self) -> String {
        "origin".into()
    }
    fn pull_ref(&self, n: i64) -> String {
        format!("+refs/pull/{n}/head")
    }
    /// The open pull request of this repo's own `branch` into `into`, or a new one.
    fn open_pull(&self, branch: &str, into: &str, title: &str, body: &str) -> Result<OpenedPr, String>;
    fn comment(&self, n: i64, body: &str) -> Result<(), String>;
    /// Answers the review's URL.
    fn submit(&self, n: i64, ask: &ReviewAsk) -> Result<String, String>;
    /// `method` is "merge" | "squash" | "rebase"; `head` is the oid that was reviewed. Deletes
    /// no branch: review.rs decides that for every provider through the three below.
    fn merge(&self, n: i64, method: &str, head: &str) -> Result<(), String>;
    /// The head branch, only when it lives in the base repo and is not its default branch.
    fn deletable_head(&self, n: i64) -> Result<Option<String>, String>;
    fn is_a_base(&self, branch: &str) -> Result<bool, String>;
    fn delete_branch(&self, branch: &str) -> Result<(), String>;
    fn reply(&self, _n: i64, _comment_id: i64, _body: &str) -> Result<(), String> {
        Err(NOT_HERE.into())
    }
    fn resolve(&self, _thread_id: &str, _resolve: bool) -> Result<(), String> {
        Err(NOT_HERE.into())
    }
    fn set_ready(&self, _n: i64, _ready: bool) -> Result<(), String> {
        Err(NOT_HERE.into())
    }
}

pub(crate) trait Ci: Send + Sync {
    /// `force` reaches past any cache of the adapter's own.
    fn checks(&self, heads: &[PrHead], force: bool) -> Result<Vec<PrChecks>, String>;
}

/// One project's code host. Three boxes, so a tracker or a CI of another make replaces one.
pub(crate) struct Forge {
    pub label: String,
    pub caps: Caps,
    pub issues: Box<dyn IssueTracker>,
    pub pulls: Box<dyn CodeReview>,
    pub ci: Box<dyn Ci>,
}

impl Forge {
    /// One provider in all three seats.
    pub(crate) fn from_one<P>(label: impl Into<String>, caps: Caps, p: P) -> Self
    where
        P: IssueTracker + CodeReview + Ci + Clone + 'static,
    {
        Self { label: label.into(), caps, issues: Box::new(p.clone()), pulls: Box::new(p.clone()), ci: Box::new(p) }
    }
}

// ---------- the cache above them ----------

static EPOCH: AtomicU64 = AtomicU64::new(0);

/// The configured hosts changed: every cached answer may be another forge's.
pub(crate) fn bump_epoch() {
    EPOCH.fetch_add(1, Ordering::SeqCst);
}

struct Entry<T> {
    at: Instant,
    epoch: u64,
    value: T,
}

struct State<T> {
    entries: HashMap<String, Entry<T>>,
    flights: HashMap<String, Arc<Mutex<()>>>,
    drops: u64,
}

/// Answers by key: a repo root, or a root, NUL and the rest. Two callers after one key share
/// one fetch, and an answer that was overtaken by a drop or a new epoch is never kept.
pub(crate) struct Cache<T> {
    state: Mutex<Option<State<T>>>,
    max: usize,
    epoch: &'static AtomicU64, // EPOCH, but for a test that must not see another one's bump
}

fn held<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl<T: Clone> Cache<T> {
    pub(crate) const fn new(max: usize) -> Self {
        Self { state: Mutex::new(None), max, epoch: &EPOCH }
    }

    fn with<R>(&self, f: impl FnOnce(&mut State<T>) -> R) -> R {
        f(held(&self.state).get_or_insert_with(|| State { entries: HashMap::new(), flights: HashMap::new(), drops: 0 }))
    }

    /// `keep` says whether an answer is worth holding. `force` skips what was there before the
    /// call, but still joins a fetch already under way.
    pub(crate) fn get_or(
        &self, key: &str, ttl: Duration, force: bool, keep: impl Fn(&T) -> bool, fetch: impl FnOnce() -> T,
    ) -> T {
        let asked = Instant::now();
        let hit = |s: &State<T>| {
            s.entries.get(key)
                .filter(|e| e.epoch == self.epoch.load(Ordering::SeqCst))
                .filter(|e| if force { e.at >= asked } else { e.at.elapsed() < ttl || e.at >= asked })
                .map(|e| e.value.clone())
        };
        if let Some(v) = self.with(|s| hit(s)) {
            return v;
        }
        let flight = self.with(|s| s.flights.entry(key.to_string()).or_default().clone());
        let turn = held(&flight);
        let (found, drops) = self.with(|s| (hit(s), s.drops));
        let value = found.unwrap_or_else(|| {
            let epoch = self.epoch.load(Ordering::SeqCst);
            let v = fetch();
            if keep(&v) {
                self.with(|s| {
                    if s.drops == drops && epoch == self.epoch.load(Ordering::SeqCst) {
                        s.entries.insert(key.to_string(), Entry { at: Instant::now(), epoch, value: v.clone() });
                        while s.entries.len() > self.max {
                            let Some(old) = s.entries.iter().min_by_key(|(_, e)| e.at).map(|(k, _)| k.clone()) else { break };
                            s.entries.remove(&old);
                        }
                    }
                });
            }
            v
        });
        drop(turn);
        self.with(|s| {
            // Two holders are the map and us, so nobody is waiting on this flight.
            if Arc::strong_count(&flight) <= 2 {
                s.flights.remove(key);
            }
        });
        value
    }

    /// Forget a repo: its own entry and everything keyed under it.
    pub(crate) fn drop_root(&self, root: &str) {
        let under = format!("{root}\u{0}");
        self.with(|s| {
            s.drops += 1;
            s.entries.retain(|k, _| k != root && !k.starts_with(&under));
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    const TTL: Duration = Duration::from_secs(60);

    fn cache<T: Clone>(max: usize) -> Cache<T> {
        Cache { epoch: Box::leak(Box::default()), ..Cache::new(max) }
    }

    #[test]
    fn both_forges_words_land_on_one_vocabulary() {
        use CheckState::*;
        for (status, conclusion, want) in [
            ("QUEUED", "", Pending),
            ("IN_PROGRESS", "", Pending),
            ("COMPLETED", "SUCCESS", Pass),
            ("COMPLETED", "TIMED_OUT", Fail),
            ("COMPLETED", "ACTION_REQUIRED", Fail),
            ("COMPLETED", "SKIPPED", Skip),
            ("COMPLETED", "NEUTRAL", Neutral),
            // Never evidence, and never quietly beside a pass: each keeps the PR from being ready.
            ("COMPLETED", "STALE", Fail),
            ("COMPLETED", "", Pending),
            ("COMPLETED", "SOMETHING_NEW", Pending),
            ("", "EXPECTED", Pending),
            ("", "ERROR", Fail),
            ("", "success", Pass),
            ("", "failure", Fail),
            ("", "error", Fail),
            ("", "pending", Pending),
            ("", "running", Pending),
            ("", "warning", Neutral),
            ("", "skipped", Skip),
        ] {
            assert_eq!(CheckState::read(status, conclusion), want, "{status:?} {conclusion:?}");
        }
    }

    #[test]
    fn a_rollup_adds_up_and_neutral_passes() {
        use CheckState::*;
        let r = ChecksRollup::of([Pass, Fail, Pending, Skip, Neutral]);
        assert_eq!(r, ChecksRollup { total: 5, passed: 2, failed: 1, pending: 1, skipped: 1 });
        assert_eq!(ChecksRollup::of([]), ChecksRollup::default());
    }

    #[test]
    fn a_row_names_what_failed_and_only_a_few_of_them() {
        let check = |name: String, state| PrCheck { name, state, url: String::new(), workflow: String::new() };
        let mut checks: Vec<PrCheck> = (0..7).map(|i| check(format!("f{i}"), CheckState::Fail)).collect();
        checks.push(check("ok".into(), CheckState::Pass));
        let row = PrChecks { number: 4, checks }.row();
        assert_eq!((row.checks.failed, row.checks.total), (7, 8), "the counts are whole");
        assert_eq!(row.failing, ["f0", "f1", "f2", "f3", "f4"]);
    }

    #[test]
    fn the_wire_words_are_the_ones_the_frontend_reads() {
        let j = |v: serde_json::Value| v.to_string();
        assert_eq!(j(serde_json::json!([CheckState::Pass, CheckState::Neutral, Kind::Github, Kind::Forgejo])),
            r#"["pass","neutral","github","forgejo"]"#);
        let caps = serde_json::to_value(Caps::default()).unwrap();
        assert_eq!(caps.as_object().unwrap().len(), 4);
        assert_eq!(caps["review_extras"], false);
    }

    #[test]
    fn a_cached_answer_serves_until_it_is_forced_or_dropped() {
        let c: Cache<usize> = cache(usize::MAX);
        let n = AtomicUsize::new(0);
        let ask = |key: &str, force| c.get_or(key, TTL, force, |_| true, || n.fetch_add(1, Ordering::SeqCst));
        assert_eq!((ask("/r", false), ask("/r", false)), (0, 0));
        assert_eq!((ask("/r", true), ask("/r", false)), (1, 1), "a forced answer replaces the old one");
        assert_eq!((ask("/r\u{0}pr\u{0}4", false), ask("/r2", false)), (2, 3));
        c.drop_root("/r");
        assert_eq!((ask("/r", false), ask("/r\u{0}pr\u{0}4", false)), (4, 5));
        assert_eq!(ask("/r2", false), 3, "a root that merely starts the same is another project");
        assert_eq!(c.get_or("/r2", Duration::ZERO, false, |_| true, || 9), 9, "past its ttl");
        assert!(c.with(|s| s.flights.is_empty()), "no flight outlives its callers");
    }

    #[test]
    fn an_answer_not_worth_keeping_is_asked_for_again() {
        let c: Cache<Result<u8, ()>> = cache(usize::MAX);
        assert_eq!(c.get_or("/r", TTL, false, Result::is_ok, || Err(())), Err(()));
        assert_eq!(c.get_or("/r", TTL, false, Result::is_ok, || Ok(1)), Ok(1));
    }

    #[test]
    fn a_full_cache_drops_its_oldest() {
        let c: Cache<u8> = cache(2);
        for (i, k) in ["a", "b", "c"].iter().enumerate() {
            c.get_or(k, TTL, false, |_| true, || i as u8);
            std::thread::sleep(Duration::from_millis(2));
        }
        assert_eq!(c.with(|s| s.entries.len()), 2);
        assert_eq!(c.get_or("a", TTL, false, |_| true, || 9), 9, "the oldest went");
        assert_eq!(c.get_or("c", TTL, false, |_| true, || 9), 2);
    }

    #[test]
    fn an_answer_overtaken_by_a_new_host_or_a_drop_is_not_kept() {
        let c: Cache<u8> = cache(usize::MAX);
        let bump = || c.epoch.fetch_add(1, Ordering::SeqCst);
        let read = |v: u8| c.get_or("/r", TTL, false, |_| true, || v);
        assert_eq!(c.get_or("/r", TTL, false, |_| true, || { bump(); 1 }), 1);
        assert_eq!(read(2), 2, "the old configuration's answer never entered");
        bump();
        assert_eq!(read(3), 3, "nor does one from before the change survive it");
        c.drop_root("/r");
        c.get_or("/r", TTL, false, |_| true, || { c.drop_root("/r"); 4 });
        assert_eq!(read(5), 5, "a read under way while a write invalidated is stale");
    }

    #[test]
    fn callers_at_once_share_one_fetch_even_when_forced() {
        let c: Cache<usize> = cache(usize::MAX);
        let n = AtomicUsize::new(0);
        let start = std::sync::Barrier::new(4);
        std::thread::scope(|s| {
            for i in 0..4 {
                let (c, n, start) = (&c, &n, &start);
                s.spawn(move || {
                    start.wait();
                    c.get_or("/r", TTL, i % 2 == 0, |_| true, || {
                        std::thread::sleep(Duration::from_millis(150));
                        n.fetch_add(1, Ordering::SeqCst)
                    })
                });
            }
        });
        assert_eq!(n.load(Ordering::SeqCst), 1);
    }
}
