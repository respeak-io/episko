// Dependency work: Dependabot's advisories, the update bots' pull requests, what the
// manifests declare, and what a package manager says is out of date. Reads only — every
// verb this feeds is an agent someone dispatched. Rules in src/deps.ts; docs/dependencies.md.

use std::collections::{BTreeMap, HashMap};
use std::hash::Hash;
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::codehost::*;
use crate::github::{classify, who_for};
use crate::github_pr;
use crate::hosts::forge_for;
use crate::maint::{gh_coverage, Cost, Coverage, Exec, SysExec};
use crate::platform::{self, augmented_path, sys_command};
use crate::proxy::net_command;
use crate::work;

const TTL: Duration = Duration::from_secs(120);
/// A package manager resolving against a registry is a network call, not a disk read.
const OUTDATED_SECS: u64 = 120;

// ---------- what a read answers ----------

#[derive(serde::Serialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DepAlert {
    pub number: i64,
    pub state: String,
    pub pkg: String,
    pub ecosystem: String,
    pub manifest: String,
    pub scope: String,
    pub relationship: String,
    pub severity: String,
    pub ghsa: String,
    pub cve: Option<String>,
    pub summary: String,
    pub cvss: f64,
    pub epss: f64,
    pub range: String,
    pub ranges: Vec<String>, // every range the advisory names for this package; `range` is the one GitHub matched
    pub patched: Option<String>,
    pub url: String,
    pub created_at: String,
    pub updated_at: String,
    /// What the alert's own lockfile holds of the package, read when asked (`stamp_installed`).
    pub installed: Option<Vec<String>>,
}

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DepPr {
    pub number: i64,
    pub title: String,
    pub url: String,
    pub author: String,
    pub branch: String,
    pub labels: Vec<String>,
    pub draft: bool,
    pub updated_at: String,
    pub mergeable: String,
    pub merge_state: String,
    pub checks: ChecksRollup,
    pub checks_read: bool, // false: nobody knows, and `checks` is empty for want of an answer
    pub bot: String,
}

#[derive(serde::Serialize, Clone, Debug)]
pub(crate) struct DepReport {
    pub available: bool,
    pub reason: Option<String>,
    pub alerts: Vec<DepAlert>,
    pub prs: Vec<DepPr>,
    pub enabled: bool,
}

impl DepReport {
    fn unavailable(reason: impl Into<String>) -> Self {
        Self { available: false, reason: Some(reason.into()), alerts: vec![], prs: vec![], enabled: false }
    }
}

// ---------- one read in flight per key ----------

type Slot<T> = Arc<OnceLock<T>>;
type Entries<K, T> = HashMap<K, (Instant, Slot<T>)>;

/// One read in flight per key, for any read that is shared: a second reader of a key waits on the
/// first's answer. An answer serves for `keep`, a forced read joins one younger than `force`, and
/// a read still in flight past `stall` is stuck and no longer joined (docs/maintenance.md).
pub(crate) struct Shared<K, T> {
    entries: Mutex<Option<Entries<K, T>>>,
    keep: Duration,
    force: Duration,
    stall: Duration,
}

impl<K: Eq + Hash, T: Clone> Shared<K, T> {
    pub(crate) const fn new(keep: Duration, force: Duration, stall: Duration) -> Self {
        Self { entries: Mutex::new(None), keep, force, stall }
    }

    /// The answer for `key`: a fresh one, the one in flight, or `fill`'s, which a failure is too.
    pub(crate) fn get(&self, key: K, force: bool, fill: impl FnOnce() -> T) -> T {
        let fresh = if force { self.force } else { self.keep };
        let slot = {
            let Ok(mut g) = self.entries.lock() else { return fill() };
            let m = g.get_or_insert_with(HashMap::new);
            match m.get(&key) {
                Some((at, s)) if at.elapsed() < if s.get().is_none() { self.stall } else { fresh } => s.clone(),
                _ => {
                    // An entry past every window serves nobody, so a miss sweeps them out: keys may be per package.
                    let (done, stall) = (self.keep.max(self.force), self.stall);
                    m.retain(|_, (at, s)| at.elapsed() < if s.get().is_none() { stall } else { done });
                    let s: Slot<T> = Arc::default();
                    m.insert(key, (Instant::now(), s.clone()));
                    s
                }
            }
        };
        slot.get_or_init(fill).clone()
    }

    /// Drops every key `gone` names; a reader already waiting on one still gets its answer.
    pub(crate) fn forget(&self, gone: impl Fn(&K) -> bool) {
        if let Ok(mut g) = self.entries.lock() {
            if let Some(m) = g.as_mut() {
                m.retain(|k, _| !gone(k));
            }
        }
    }

    /// Makes the entries `which` names `by` older, as time passing would.
    #[cfg(test)]
    pub(crate) fn age(&self, by: Duration, which: impl Fn(&K) -> bool) {
        let mut g = self.entries.lock().unwrap();
        for (k, (at, _)) in g.as_mut().into_iter().flatten() {
            if which(k) {
                *at = at.checked_sub(by).unwrap();
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn holds(&self, which: impl Fn(&K) -> bool) -> bool {
        self.entries.lock().unwrap().as_ref().is_some_and(|m| m.keys().any(which))
    }
}

// ---------- the shared reads ----------
// Each half has its own cache, shared by `dep_report` and the Maintenance sources: a scan's two
// bot sources ask for one `gh pr list` together, forced or not, and the second waits on the first.

type Key = (String, String, String); // root, the repo as gh is told it, account
type Dep<T> = Shared<Key, Result<T, String>>;

/// How old an answer a forced read still takes as its own: a ⟳ scan's two bot sources start
/// seconds apart behind its in-flight limit, and must still share one `gh pr list`.
const FORCE_JOIN: Duration = Duration::from_secs(15);
/// Past `gh`'s own deadline, a read still in flight is stuck, and is no longer joined.
const STALLED: Duration = Duration::from_secs(crate::github::GH_SECS + 30);

static ALERTS: Dep<(Vec<DepAlert>, bool)> = Shared::new(TTL, FORCE_JOIN, STALLED);
static BOT_PRS: Dep<(Vec<DepPr>, bool)> = Shared::new(TTL, FORCE_JOIN, STALLED);

fn forget<T: Clone>(cache: &Dep<T>, root: &str) {
    cache.forget(|(r, _, _)| r == root);
}

fn key(root: &str, repo: Option<&str>, account: Option<&str>) -> Key {
    (root.to_string(), repo.unwrap_or("").to_string(), account.unwrap_or("").to_string())
}

/// An answer that is not a JSON list is a failure, never an empty one: "" must not read as clean.
fn json_list(json: String, what: &str) -> Result<String, String> {
    match serde_json::from_str::<serde_json::Value>(&json) {
        Ok(v) if v.is_array() => Ok(json),
        _ => Err(format!("{what} answered something that is not the JSON list it promises")),
    }
}

/// Whether the page came back full, counted on the raw rows: a row the parser drops still took a place.
fn full_page(json: &str, cap: usize) -> bool {
    serde_json::from_str::<serde_json::Value>(json).ok().and_then(|v| v.as_array().map(Vec::len)).unwrap_or(0) >= cap
}

const ALERT_CAP: usize = 100;

/// The open Dependabot alerts and whether the page filled. `repo` names the repository; `None` lets
/// `gh` substitute it from cwd.
pub(crate) fn alerts_read(ex: &dyn Exec, root: &str, repo: Option<&str>, account: Option<&str>, force: bool) -> Result<(Vec<DepAlert>, bool), String> {
    ALERTS.get(key(root, repo, account), force, || {
        let path = format!("repos/{}/dependabot/alerts?state=open&per_page={ALERT_CAP}", repo.unwrap_or("{owner}/{repo}"));
        let json = json_list(ex.gh(root, account, &["api", &path])?, "gh api")?;
        Ok((parse_alerts(&json), full_page(&json, ALERT_CAP)))
    })
}

/// Every open PR a bot in the table (or `extra`, from `[maintenance] bots`) opened, and whether the
/// page filled, which makes every count a floor.
pub(crate) fn bot_prs_read(ex: &dyn Exec, root: &str, repo: Option<&str>, account: Option<&str>, extra: &[String], force: bool) -> Result<(Vec<DepPr>, bool), String> {
    BOT_PRS.get(key(root, repo, account), force, || {
        let cap = PR_CAP.to_string();
        let mut args = vec!["pr", "list", "--state", "open", "--limit", &cap, "--json", PR_FIELDS];
        if let Some(r) = repo {
            args.extend(["--repo", r]);
        }
        let json = json_list(ex.gh(root, account, &args)?, "gh pr list")?;
        Ok((parse_bot_prs(&json, extra)?, full_page(&json, PR_CAP)))
    })
}

// ---------- alerts ----------

pub(crate) fn parse_alerts(json: &str) -> Vec<DepAlert> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(json) else { return vec![] };
    let Some(arr) = v.as_array() else { return vec![] };
    arr.iter()
        .filter_map(|o| {
            let number = o.get("number")?.as_i64()?;
            let dep = o.get("dependency");
            let adv = o.get("security_advisory");
            let vuln = o.get("security_vulnerability");
            let pkg = dep
                .and_then(|d| d.get("package"))
                .or_else(|| vuln.and_then(|x| x.get("package")));
            let s = |v: Option<&serde_json::Value>, k: &str| {
                v.and_then(|x| x.get(k)).and_then(|x| x.as_str()).unwrap_or("").to_string()
            };
            Some(DepAlert {
                number,
                state: s(Some(o), "state"),
                pkg: s(pkg, "name"),
                ecosystem: s(pkg, "ecosystem"),
                manifest: s(dep, "manifest_path"),
                scope: s(dep, "scope"),
                relationship: s(dep, "relationship"),
                // The advisory's severity is the repo-wide one; the vulnerability's is per
                // package and is what the alert is actually filed at.
                severity: {
                    let per_pkg = s(vuln, "severity");
                    if per_pkg.is_empty() { s(adv, "severity") } else { per_pkg }
                },
                ghsa: s(adv, "ghsa_id"),
                cve: adv.and_then(|a| a.get("cve_id")).and_then(|x| x.as_str()).map(String::from),
                summary: s(adv, "summary"),
                cvss: adv
                    .and_then(|a| a.get("cvss"))
                    .and_then(|c| c.get("score"))
                    .and_then(serde_json::Value::as_f64)
                    .unwrap_or(0.0),
                epss: adv
                    .and_then(|a| a.get("epss"))
                    .and_then(|c| c.get("percentage"))
                    .and_then(serde_json::Value::as_f64)
                    .unwrap_or(0.0),
                range: s(vuln, "vulnerable_version_range"),
                ranges: ranges_of(adv, &s(pkg, "name"), &s(vuln, "vulnerable_version_range")),
                patched: vuln
                    .and_then(|x| x.get("first_patched_version"))
                    .and_then(|f| f.get("identifier"))
                    .and_then(|x| x.as_str())
                    .filter(|s| !s.is_empty())
                    .map(String::from),
                url: s(Some(o), "html_url"),
                created_at: s(Some(o), "created_at"),
                updated_at: s(Some(o), "updated_at"),
                installed: None,
            })
        })
        .collect()
}

/// One package often has several vulnerable spans (`< 4.1.11` and a 5.0 beta), and a copy that left
/// the matched one may sit in another, so the stale-alert verdict needs them all.
fn ranges_of(adv: Option<&serde_json::Value>, name: &str, matched: &str) -> Vec<String> {
    let all = adv.and_then(|a| a.get("vulnerabilities")).and_then(|v| v.as_array());
    let mut out: Vec<String> = all.into_iter().flatten()
        .filter(|v| v.pointer("/package/name").and_then(|n| n.as_str()) == Some(name))
        .filter_map(|v| v.get("vulnerable_version_range").and_then(|r| r.as_str()).map(String::from))
        .collect();
    if !matched.is_empty() && !out.iter().any(|r| r == matched) {
        out.push(matched.to_string());
    }
    out
}

/// Stamps each alert with its own lockfile's copies of the package, read now: the alert list is
/// cached and only as new as GitHub's last scan, which with the dependency graph off is never.
pub(crate) fn stamp_installed(root: &str, alerts: &mut [DepAlert]) {
    let mut held: HashMap<String, Option<crate::lockfile::Parsed>> = HashMap::new();
    for a in alerts.iter_mut() {
        let lock = held.entry(a.manifest.clone()).or_insert_with(|| read_lock(root, &a.manifest));
        a.installed = lock.as_ref().and_then(|p| copies_of(p, &a.pkg));
    }
}

/// Only a lockfile inside the project that parsed into something: an unknown format read nothing.
fn read_lock(root: &str, file: &str) -> Option<crate::lockfile::Parsed> {
    let rel = Path::new(file);
    let inside = rel.components().all(|c| matches!(c, std::path::Component::Normal(_)));
    let base = file.rsplit('/').next().unwrap_or(file);
    if !inside || !crate::lockfile::LOCKFILES.contains(&base) {
        return None;
    }
    let text = crate::maint::read_capped(&Path::new(root).join(rel), crate::maint_sec::LOCK_BYTES).ok()?;
    let p = crate::lockfile::parse(file, &text).ok()?;
    (!p.pkgs.is_empty() || p.gaps.is_empty()).then_some(p)
}

/// The registry copies' versions; none at all is `Some([])`, the package gone. `None` when a copy
/// came from git, a tarball or a path, since its version proves nothing.
fn copies_of(p: &crate::lockfile::Parsed, name: &str) -> Option<Vec<String>> {
    let same = |q: &crate::lockfile::Pkg| crate::maint_sweep::same_name(q.ecosystem, &q.name, name);
    if p.unpinned.iter().chain(&p.local).any(same) {
        return None;
    }
    let mut v: Vec<String> = p.pkgs.iter().filter(|q| same(q)).map(|q| q.version.clone()).collect();
    v.sort();
    v.dedup();
    Some(v)
}

// ---------- the bots' pull requests ----------

const PR_FIELDS: &str = "number,title,url,author,labels,updatedAt,headRefName,isDraft,mergeable,mergeStateStatus,statusCheckRollup";
const PR_CAP: usize = 60;
/// Whose row a `[maintenance] bots` login joins: the docs call those logins self-hosted Renovate.
const SELF_HOSTED: &str = "renovate";

/// The bots-table row a login belongs to, or `None` for a person. `[bot]` and `app/` are how
/// one App spells itself in REST and in `gh`, so they never decide.
pub(crate) fn bot_of(login: &str, extra: &[String]) -> Option<&'static str> {
    let norm = |l: &str| {
        let l = l.trim().to_lowercase();
        let l = l.strip_suffix("[bot]").unwrap_or(&l);
        l.strip_prefix("app/").unwrap_or(l).to_string()
    };
    let me = norm(login);
    if me.is_empty() {
        return None;
    }
    if let Some(b) = crate::maint::bots().iter().find(|b| b.logins.iter().any(|l| norm(l) == me)) {
        return Some(b.id.as_str());
    }
    extra.iter().any(|l| norm(l) == me).then_some(SELF_HOSTED)
}

fn roll_checks(v: Option<&serde_json::Value>) -> ChecksRollup {
    ChecksRollup::of(v.and_then(|x| x.as_array()).into_iter().flatten().map(|c| github_pr::check_of(c).state))
}

pub(crate) fn parse_bot_prs(json: &str, extra: &[String]) -> Result<Vec<DepPr>, String> {
    let v: serde_json::Value = serde_json::from_str(json).map_err(|e| format!("gh pr list: {e}"))?;
    let arr = v.as_array().ok_or("gh pr list answered no list")?;
    Ok(arr.iter()
        .filter_map(|o| {
            let author = o
                .get("author")
                .and_then(|a| a.get("login"))
                .and_then(|x| x.as_str())
                .unwrap_or("");
            // A human's PR belongs on the Open work board, not here.
            let bot = bot_of(author, extra)?;
            let s = |k: &str| o.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
            Some(DepPr {
                number: o.get("number")?.as_i64()?,
                title: s("title"),
                url: s("url"),
                author: author.to_string(),
                branch: s("headRefName"),
                labels: o
                    .get("labels")
                    .and_then(|x| x.as_array())
                    .map(|a| a.iter().filter_map(|l| l.get("name").and_then(|n| n.as_str()).map(String::from)).collect())
                    .unwrap_or_default(),
                draft: o.get("isDraft").and_then(serde_json::Value::as_bool).unwrap_or(false),
                updated_at: s("updatedAt"),
                mergeable: s("mergeable"),
                merge_state: s("mergeStateStatus"),
                checks: roll_checks(o.get("statusCheckRollup")),
                checks_read: true,
                bot: bot.to_string(),
            })
        })
        .collect())
}

/// Alerts and the bots' PRs, each through its shared cache. Degrades to `available: false` plus a
/// reason, like every other forge read; `force` is an explicit refresh, never a repaint.
#[tauri::command]
pub(crate) async fn dep_report(root: String, force: bool, account: Option<String>) -> DepReport {
    tauri::async_runtime::spawn_blocking(move || {
        let acct = account.as_deref();
        let extra = crate::maint::read_config(&root).bots().to_vec();
        match forge_for(&root, acct) {
            Err(e) => DepReport::unavailable(e),
            Ok(f) if f.caps.advisories => github_report(&root, acct, &extra, force),
            Ok(f) => forge_report(&f.label, work::pulls(&root, acct, force, &f), &extra, |heads| f.ci.checks(heads, force)),
        }
    })
    .await
    .unwrap_or_else(|e| DepReport::unavailable(format!("task failed: {e}")))
}

fn github_report(root: &str, acct: Option<&str>, extra: &[String], force: bool) -> DepReport {
    let ex = SysExec { cost: Cost::Forge };
    // Two processes and two round trips that need nothing from each other, as `gh_threads` does.
    let (alerts, prs) = std::thread::scope(|s| {
        let a = s.spawn(|| alerts_read(&ex, root, None, acct, force));
        let p = s.spawn(|| bot_prs_read(&ex, root, None, acct, extra, force));
        (
            a.join().unwrap_or_else(|_| Err("gh api panicked".into())),
            p.join().unwrap_or_else(|_| Err("gh pr list panicked".into())),
        )
    });
    let bot_prs = prs.map(|(p, _)| p).unwrap_or_default();
    match alerts {
        // A PR list that answered is still a board: the alert half is the one that
        // needs a scope most people's gh has never been granted.
        Err(e) => DepReport {
            available: !bot_prs.is_empty(),
            reason: Some(classify_deps(&e, who_for(acct).as_deref())),
            alerts: vec![],
            prs: bot_prs,
            enabled: false,
        },
        Ok((mut alerts, _)) => {
            stamp_installed(root, &mut alerts);
            DepReport { available: true, reason: None, alerts, prs: bot_prs, enabled: true }
        }
    }
}

/// A forge with no advisory feed: its bots' PRs, and in `reason` everything that is missing.
fn forge_report(
    label: &str,
    pulls: Result<Listed<GhThread>, String>,
    extra: &[String],
    checks: impl FnOnce(&[PrHead]) -> Result<Vec<PrChecks>, String>,
) -> DepReport {
    let listed = match pulls {
        Ok(l) => l,
        Err(e) => return DepReport::unavailable(e),
    };
    let mut missing = vec![format!("{label} has no advisory feed")];
    missing.extend(listed.problem);
    let bots: Vec<(GhThread, &str)> = listed
        .items
        .into_iter()
        .filter_map(|t| {
            // Off GitHub a bot is an ordinary account of any name; its branches are not.
            let renovate = || t.branch.as_deref().is_some_and(|b| b.starts_with("renovate/")).then_some(SELF_HOSTED);
            let bot = bot_of(t.author.as_deref().unwrap_or(""), extra).or_else(renovate)?;
            Some((t, bot))
        })
        .collect();
    let heads: Vec<PrHead> =
        bots.iter().filter_map(|(t, _)| Some(PrHead { number: t.number, oid: t.head_oid.clone()? })).collect();
    let mut said = false;
    let mut read: HashMap<i64, Vec<PrCheck>> = HashMap::new();
    if !heads.is_empty() {
        match checks(&heads) {
            Ok(v) => read.extend(v.into_iter().map(|c| (c.number, c.checks))),
            Err(e) => {
                said = true;
                missing.push(format!("the checks could not be read: {e}"));
            }
        }
    }
    let prs: Vec<DepPr> = bots
        .into_iter()
        .map(|(thread, bot)| {
            let checks = read.remove(&thread.number);
            // A no is also the answer while it is still being worked out, and for a draft.
            let (mergeable, merge_state) = match thread.mergeable {
                Some(true) => ("MERGEABLE", "UNKNOWN"),
                Some(false) if !thread.draft => ("UNKNOWN", "NOT_MERGEABLE"),
                _ => ("UNKNOWN", "UNKNOWN"),
            };
            DepPr {
                number: thread.number,
                title: thread.title,
                url: thread.url,
                author: thread.author.unwrap_or_default(),
                branch: thread.branch.unwrap_or_default(),
                labels: thread.labels,
                draft: thread.draft,
                updated_at: thread.updated_at,
                mergeable: mergeable.into(),
                merge_state: merge_state.into(),
                checks: ChecksRollup::of(checks.iter().flatten().map(|c| c.state)),
                checks_read: checks.is_some(),
                bot: bot.into(),
            }
        })
        .collect();
    let unread = prs.iter().filter(|p| !p.checks_read).count();
    if unread > 0 && !said {
        missing.push(format!("the checks of {unread} of {} pull requests could not be read", prs.len()));
    }
    DepReport { available: true, reason: Some(missing.join("; ")), alerts: vec![], prs, enabled: false }
}

const SCOPE_FIX: &str = "gh auth refresh -h github.com -s security_events";

fn needs_scope(e: &str) -> bool {
    e.contains("security_events") || e.contains("admin:repo_hook") || e.contains("not authorized")
}

fn switched_off(e: &str) -> bool {
    e.contains("dependabot alerts are disabled") || e.contains("advanced security")
}

/// The alerts endpoint fails in two ways nothing else does, and both read as "not found"
/// unless they are named: a token without `security_events`, and a repo with the feature off.
pub(crate) fn classify_deps(err: &str, who: Option<&str>) -> String {
    let e = err.to_lowercase();
    if needs_scope(&e) {
        return format!("gh's token cannot read security alerts — run `{SCOPE_FIX}`");
    }
    if switched_off(&e) {
        return "Dependabot alerts are switched off for this repository".into();
    }
    classify(err, who)
}

/// `classify_deps` as a coverage: the scope is an access fix, the feature switched off is `off`,
/// and both are named before `gh_coverage`, whose 403 rule would blame the account.
pub(crate) fn coverage_of(err: &str, account: Option<&str>) -> Coverage {
    let e = err.to_lowercase();
    if needs_scope(&e) {
        return Coverage::NoAccess { reason: "gh's token cannot read security alerts".into(), fix: Some(SCOPE_FIX.into()) };
    }
    if switched_off(&e) {
        return Coverage::Off { reason: "Dependabot alerts are switched off for this repository".into() };
    }
    gh_coverage(err, account)
}

#[tauri::command]
pub(crate) fn dep_invalidate(root: String) {
    forget(&ALERTS, &root);
    forget(&BOT_PRS, &root);
    github_pr::drop_root(&root);
}

// ---------- what the manifests declare ----------

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub(crate) struct DepManifest {
    pub path: String,
    pub ecosystem: String,
    pub ranges: BTreeMap<String, String>,
    pub dev: Vec<String>,
}

/// Every manifest worth reading, at the root and one level down (a workspace's members
/// live there). Never a recursive walk: `node_modules` and `target` are the common case
/// and a deep scan of either buys nothing the lockfile does not already answer.
const MANIFESTS: &[(&str, &str)] = &[
    ("package.json", "npm"),
    ("Cargo.toml", "cargo"),
    ("pyproject.toml", "pip"),
    ("requirements.txt", "pip"),
    ("go.mod", "go"),
];

#[tauri::command]
pub(crate) async fn dep_manifests(root: String) -> Vec<DepManifest> {
    tauri::async_runtime::spawn_blocking(move || read_manifests(Path::new(&root)))
        .await
        .unwrap_or_default()
}

const SKIP_DIRS: &[&str] = &["node_modules", "target", ".git", "dist", "vendor", ".venv", "venv"];

pub(crate) fn read_manifests(root: &Path) -> Vec<DepManifest> {
    let mut out = vec![];
    for (file, eco) in MANIFESTS {
        if let Some(m) = read_manifest(&root.join(file), file, eco) {
            out.push(m);
        }
    }
    let Ok(rd) = std::fs::read_dir(root) else { return out };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || SKIP_DIRS.contains(&name.as_str()) || !e.path().is_dir() {
            continue;
        }
        for (file, eco) in MANIFESTS {
            if let Some(m) = read_manifest(&e.path().join(file), &format!("{name}/{file}"), eco) {
                out.push(m);
            }
        }
    }
    out
}

fn read_manifest(path: &Path, rel: &str, eco: &str) -> Option<DepManifest> {
    let text = std::fs::read_to_string(path).ok()?;
    let (ranges, dev) = match (eco, rel.rsplit('/').next().unwrap_or(rel)) {
        ("npm", _) => parse_package_json(&text),
        ("cargo", _) => parse_cargo_toml(&text),
        ("pip", "pyproject.toml") => parse_pyproject(&text),
        ("pip", _) => parse_requirements(&text),
        ("go", _) => parse_go_mod(&text),
        _ => return None,
    };
    // An empty manifest is still a fact: it says this ecosystem is here and declares nothing
    // directly, which is what turns a transitive alert's verdict from "unknown" into "via a parent".
    Some(DepManifest { path: rel.to_string(), ecosystem: eco.to_string(), ranges, dev })
}

type Declared = (BTreeMap<String, String>, Vec<String>);

fn parse_package_json(text: &str) -> Declared {
    let mut ranges = BTreeMap::new();
    let mut dev = vec![];
    let Ok(v) = serde_json::from_str::<serde_json::Value>(text) else { return (ranges, dev) };
    for key in ["dependencies", "optionalDependencies", "peerDependencies", "devDependencies"] {
        let Some(map) = v.get(key).and_then(|x| x.as_object()) else { continue };
        for (name, spec) in map {
            let Some(range) = spec.as_str() else { continue };
            // First writer wins: a package in both dependencies and devDependencies ships.
            ranges.entry(name.clone()).or_insert_with(|| range.to_string());
            if key == "devDependencies" && !ranges.contains_key(name.as_str()) {
                dev.push(name.clone());
            }
        }
        if key == "devDependencies" {
            for name in map.keys() {
                let shipped = ["dependencies", "optionalDependencies", "peerDependencies"]
                    .iter()
                    .any(|k| v.get(k).and_then(|x| x.get(name)).is_some());
                if !shipped && !dev.contains(name) {
                    dev.push(name.clone());
                }
            }
        }
    }
    (ranges, dev)
}

/// `serde = "1"`, `serde = { version = "1", … }`, and `workspace = true`, which declares a
/// version somewhere else entirely and must not be reported as a range of its own.
fn parse_cargo_toml(text: &str) -> Declared {
    let mut ranges = BTreeMap::new();
    let mut dev = vec![];
    let Ok(doc) = text.parse::<toml::Table>() else { return (ranges, dev) };
    let mut tables: Vec<(&str, &toml::Table)> = vec![];
    for key in ["dependencies", "dev-dependencies", "build-dependencies"] {
        if let Some(t) = doc.get(key).and_then(|x| x.as_table()) {
            tables.push((key, t));
        }
        // A workspace root declares the versions its members inherit.
        if let Some(t) = doc.get("workspace").and_then(|w| w.get(key)).and_then(|x| x.as_table()) {
            tables.push((key, t));
        }
    }
    for (key, t) in tables {
        for (name, spec) in t {
            let range = match spec {
                toml::Value::String(s) => Some(s.clone()),
                toml::Value::Table(tt) => tt.get("version").and_then(|v| v.as_str()).map(String::from),
                _ => None,
            };
            let Some(range) = range else { continue };
            ranges.entry(name.clone()).or_insert(range);
            if key != "dependencies" && !dev.contains(name) {
                dev.push(name.clone());
            }
        }
    }
    dev.retain(|n| doc.get("dependencies").and_then(|d| d.get(n)).is_none());
    (ranges, dev)
}

/// PEP 621's `[project] dependencies = ["foo>=1,<2"]` plus Poetry's own table.
fn parse_pyproject(text: &str) -> Declared {
    let mut ranges = BTreeMap::new();
    let mut dev = vec![];
    let Ok(doc) = text.parse::<toml::Table>() else { return (ranges, dev) };
    let list = doc.get("project").and_then(|p| p.get("dependencies")).and_then(|d| d.as_array());
    for item in list.into_iter().flatten() {
        if let Some((name, range)) = item.as_str().and_then(split_pep508) {
            ranges.entry(name).or_insert(range);
        }
    }
    let poetry = doc.get("tool").and_then(|t| t.get("poetry"));
    for (key, is_dev) in [("dependencies", false), ("dev-dependencies", true)] {
        let Some(t) = poetry.and_then(|p| p.get(key)).and_then(|x| x.as_table()) else { continue };
        for (name, spec) in t {
            if name == "python" {
                continue;
            }
            let range = match spec {
                toml::Value::String(s) => s.clone(),
                toml::Value::Table(tt) => tt.get("version").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                _ => continue,
            };
            ranges.entry(name.clone()).or_insert(range);
            if is_dev && !dev.contains(name) {
                dev.push(name.clone());
            }
        }
    }
    (ranges, dev)
}

/// `name[extra] >= 1.0, < 2 ; marker` — the name, and everything up to the marker.
fn split_pep508(line: &str) -> Option<(String, String)> {
    let body = line.split(';').next()?.trim();
    let cut = body.find(|c: char| "<>=!~ (".contains(c)).unwrap_or(body.len());
    let name = body[..cut].split('[').next()?.trim().to_string();
    if name.is_empty() {
        return None;
    }
    Some((name, body[cut..].replace(['(', ')'], "").trim().to_string()))
}

fn parse_requirements(text: &str) -> Declared {
    let mut ranges = BTreeMap::new();
    for line in text.lines() {
        let l = line.split('#').next().unwrap_or("").trim();
        if l.is_empty() || l.starts_with('-') {
            continue;
        }
        if let Some((name, range)) = split_pep508(l) {
            ranges.entry(name).or_insert(range);
        }
    }
    (ranges, vec![])
}

/// `require foo v1.2.3` and the parenthesised block form; `// indirect` is transitive.
fn parse_go_mod(text: &str) -> Declared {
    let mut ranges = BTreeMap::new();
    let mut dev = vec![];
    let mut in_block = false;
    for line in text.lines() {
        let l = line.trim();
        if l.starts_with("require (") {
            in_block = true;
            continue;
        }
        if in_block && l == ")" {
            in_block = false;
            continue;
        }
        let body = if in_block { l } else { l.strip_prefix("require ").unwrap_or("") };
        let indirect = body.contains("// indirect");
        let body = body.split("//").next().unwrap_or("").trim();
        let mut it = body.split_whitespace();
        let (Some(name), Some(ver)) = (it.next(), it.next()) else { continue };
        if !ver.starts_with('v') {
            continue;
        }
        ranges.insert(name.to_string(), ver.to_string());
        if indirect {
            dev.push(name.to_string());
        }
    }
    (ranges, dev)
}

// ---------- what a package manager says ----------

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub(crate) struct DepTool {
    pub id: String,
    pub label: String,
    pub cmd: String,
    pub blocked: Option<String>,
}

#[derive(serde::Serialize, Clone, Debug, PartialEq, Default)]
pub(crate) struct Outdated {
    pub pkg: String,
    pub current: String,
    pub wanted: String,
    pub latest: String,
    pub kind: String,
    pub deprecated: bool,
}

#[derive(serde::Serialize, Clone, Debug)]
pub(crate) struct OutdatedRun {
    pub tool: String,
    pub ok: bool,
    pub reason: Option<String>,
    pub rows: Vec<Outdated>,
}

impl OutdatedRun {
    fn failed(tool: &str, reason: impl Into<String>) -> Self {
        Self { tool: tool.into(), ok: false, reason: Some(reason.into()), rows: vec![] }
    }
}

/// Which manager this project actually uses, from the lockfile rather than from taste: a
/// repo with a `pnpm-lock.yaml` must never be offered `npm outdated`, which would resolve
/// a tree it does not have.
fn js_tool(root: &Path) -> Option<(&'static str, &'static str, &'static str)> {
    if root.join("pnpm-lock.yaml").exists() {
        return Some(("pnpm", "pnpm", "pnpm outdated --format json"));
    }
    if root.join("yarn.lock").exists() {
        return Some(("yarn", "yarn", "yarn outdated --json"));
    }
    if root.join("package.json").exists() {
        return Some(("npm", "npm", "npm outdated --json"));
    }
    None
}

/// What could be asked here, each either runnable or blocked with the reason. A tool that
/// simply does not apply is absent; a tool that applies and cannot run says why (tasks.rs's rule).
#[tauri::command]
pub(crate) async fn dep_tools(root: String) -> Vec<DepTool> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = Path::new(&root);
        let mut out = vec![];
        if let Some((id, bin, cmd)) = js_tool(p) {
            out.push(DepTool {
                id: id.into(),
                label: format!("{id} outdated"),
                cmd: cmd.into(),
                blocked: if on_path(bin) { None } else { Some(format!("{bin} is not on PATH")) },
            });
        }
        if p.join("Cargo.toml").exists() {
            let blocked = if !on_path("cargo") {
                Some("cargo is not on PATH".to_string())
            } else if !cargo_outdated_present() {
                Some("cargo-outdated is not installed — `cargo install cargo-outdated`".to_string())
            } else {
                None
            };
            out.push(DepTool {
                id: "cargo".into(),
                label: "cargo outdated".into(),
                cmd: "cargo outdated --root-deps-only --format json".into(),
                blocked,
            });
        }
        if p.join("go.mod").exists() {
            out.push(DepTool {
                id: "go".into(),
                label: "go list -u".into(),
                cmd: "go list -m -u -json all".into(),
                blocked: if on_path("go") { None } else { Some("go is not on PATH".into()) },
            });
        }
        if p.join("requirements.txt").exists() || p.join("pyproject.toml").exists() {
            out.push(DepTool {
                id: "pip".into(),
                label: "pip outdated".into(),
                cmd: "pip list --outdated --format=json".into(),
                blocked: if on_path("pip") { None } else { Some("pip is not on PATH".into()) },
            });
        }
        out
    })
    .await
    .unwrap_or_default()
}

pub(crate) fn on_path(bin: &str) -> bool {
    let probe = if cfg!(windows) { "where" } else { "which" };
    sys_command(probe)
        .env("PATH", augmented_path())
        .arg(bin)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn cargo_outdated_present() -> bool {
    run_capped(cargo_cmd(&["outdated", "--version"], "."), 20)
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn cargo_cmd(args: &[&str], dir: &str) -> std::process::Command {
    let mut c = net_command("cargo");
    c.env("PATH", augmented_path()).current_dir(dir).args(args);
    c
}

/// [`platform::run_capped`] for what talks to a registry or a forge. A non-zero exit is DATA:
/// `npm`/`pnpm outdated` exit 1 precisely when they found something.
pub(crate) fn run_capped(cmd: std::process::Command, secs: u64) -> Result<std::process::Output, String> {
    platform::run_capped(cmd, secs, "the registry may be unreachable")
}

/// Run one package manager and read its answer. Explicit only: this resolves against a
/// registry and can take a minute, so nothing calls it on a pane's load path.
#[tauri::command]
pub(crate) async fn dep_outdated(root: String, tool: String) -> OutdatedRun {
    tauri::async_runtime::spawn_blocking(move || {
        let args: Vec<&str> = match tool.as_str() {
            "pnpm" => vec!["outdated", "--format", "json"],
            "npm" => vec!["outdated", "--json"],
            "yarn" => vec!["outdated", "--json"],
            "cargo" => vec!["outdated", "--root-deps-only", "--format", "json"],
            "go" => vec!["list", "-m", "-u", "-json", "all"],
            "pip" => vec!["list", "--outdated", "--format=json"],
            _ => return OutdatedRun::failed(&tool, format!("{tool} is not a package manager Episko runs")),
        };
        let bin = if tool == "pip" { "pip" } else { tool.as_str() };
        let mut cmd = net_command(bin);
        cmd.env("PATH", augmented_path())
            .current_dir(&root)
            .args(&args)
            // npm prints a progress spinner to a pipe otherwise, and yarn asks questions.
            .env("NO_COLOR", "1")
            .env("CI", "1");
        let out = match run_capped(cmd, OUTDATED_SECS) {
            Ok(o) => o,
            Err(e) => return OutdatedRun::failed(&tool, e),
        };
        let stdout = String::from_utf8_lossy(&out.stdout).to_string();
        let rows = match tool.as_str() {
            "pnpm" | "npm" => parse_npm_outdated(&stdout),
            "yarn" => parse_yarn_outdated(&stdout),
            "cargo" => parse_cargo_outdated(&stdout),
            "go" => parse_go_list(&stdout),
            _ => parse_pip_outdated(&stdout),
        };
        // A non-zero exit with nothing parsed is the only real failure: these tools exit 1
        // to mean "there are updates", which is the answer rather than an error.
        if rows.is_empty() && !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr);
            let first = err.lines().find(|l| !l.trim().is_empty()).unwrap_or("");
            if !first.trim().is_empty() {
                return OutdatedRun::failed(&tool, first.trim());
            }
        }
        OutdatedRun { tool, ok: true, reason: None, rows }
    })
    .await
    .unwrap_or_else(|e| OutdatedRun::failed("", format!("task failed: {e}")))
}

/// npm and pnpm agree on the shape: an object keyed by package name. npm calls the field
/// `type`, pnpm `dependencyType`; both may be absent.
pub(crate) fn parse_npm_outdated(json: &str) -> Vec<Outdated> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(json) else { return vec![] };
    let Some(map) = v.as_object() else { return vec![] };
    let mut rows: Vec<Outdated> = map
        .iter()
        .map(|(name, o)| {
            let s = |k: &str| o.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
            Outdated {
                pkg: name.clone(),
                current: s("current"),
                wanted: s("wanted"),
                latest: s("latest"),
                kind: {
                    let t = s("dependencyType");
                    if t.is_empty() { s("type") } else { t }
                },
                deprecated: o.get("isDeprecated").and_then(serde_json::Value::as_bool).unwrap_or(false),
            }
        })
        .filter(|r| !r.latest.is_empty())
        .collect();
    rows.sort_by(|a, b| a.pkg.cmp(&b.pkg));
    rows
}

/// Yarn 1 streams newline-delimited JSON and puts the table in `data.body`, one array per row:
/// `[name, current, wanted, latest, type, url]`.
pub(crate) fn parse_yarn_outdated(text: &str) -> Vec<Outdated> {
    for line in text.lines() {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else { continue };
        if v.get("type").and_then(|x| x.as_str()) != Some("table") {
            continue;
        }
        let Some(body) = v.get("data").and_then(|d| d.get("body")).and_then(|b| b.as_array()) else { continue };
        return body
            .iter()
            .filter_map(|row| {
                let c = row.as_array()?;
                let at = |i: usize| c.get(i).and_then(|x| x.as_str()).unwrap_or("").to_string();
                Some(Outdated {
                    pkg: at(0),
                    current: at(1),
                    wanted: at(2),
                    latest: at(3),
                    kind: at(4),
                    deprecated: false,
                })
            })
            .filter(|r| !r.pkg.is_empty())
            .collect();
    }
    vec![]
}

/// `cargo outdated --format json`: `{"dependencies":[{"name","project","compat","latest","kind"}]}`.
/// `project` is what is in the lockfile; `compat` is what the declared range allows, and is
/// `---` when there is nothing newer inside it.
pub(crate) fn parse_cargo_outdated(json: &str) -> Vec<Outdated> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(json) else { return vec![] };
    let Some(arr) = v.get("dependencies").and_then(|x| x.as_array()) else { return vec![] };
    let clean = |s: &str| if s == "---" || s == "Removed" { String::new() } else { s.to_string() };
    arr.iter()
        .filter_map(|o| {
            let s = |k: &str| o.get(k).and_then(|x| x.as_str()).unwrap_or("");
            let latest = clean(s("latest"));
            if latest.is_empty() {
                return None;
            }
            Some(Outdated {
                pkg: s("name").to_string(),
                current: clean(s("project")),
                wanted: clean(s("compat")),
                latest,
                kind: s("kind").to_string(),
                deprecated: false,
            })
        })
        .collect()
}

/// `go list -m -u -json all` is a stream of concatenated JSON objects, not an array; only
/// the ones carrying an `Update` are out of date.
pub(crate) fn parse_go_list(text: &str) -> Vec<Outdated> {
    let mut out = vec![];
    let mut de = serde_json::Deserializer::from_str(text).into_iter::<serde_json::Value>();
    while let Some(Ok(v)) = de.next() {
        let Some(update) = v.get("Update").and_then(|u| u.get("Version")).and_then(|x| x.as_str()) else { continue };
        let name = v.get("Path").and_then(|x| x.as_str()).unwrap_or("").to_string();
        if name.is_empty() {
            continue;
        }
        let current = v.get("Version").and_then(|x| x.as_str()).unwrap_or("").to_string();
        out.push(Outdated {
            pkg: name,
            current,
            wanted: String::new(),
            latest: update.to_string(),
            kind: if v.get("Indirect").and_then(serde_json::Value::as_bool).unwrap_or(false) { "indirect".into() } else { "direct".into() },
            deprecated: v.get("Deprecated").is_some(),
        });
    }
    out
}

/// `pip list --outdated --format=json`: `[{"name","version","latest_version","latest_filetype"}]`.
pub(crate) fn parse_pip_outdated(json: &str) -> Vec<Outdated> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(json) else { return vec![] };
    let Some(arr) = v.as_array() else { return vec![] };
    arr.iter()
        .filter_map(|o| {
            let s = |k: &str| o.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
            let latest = s("latest_version");
            if latest.is_empty() {
                return None;
            }
            let current = s("version");
            Some(Outdated { pkg: s("name"), wanted: current.clone(), current, latest, kind: String::new(), deprecated: false })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_an_alert_down_to_its_patched_version() {
        let json = r#"[{"number":5,"state":"open","html_url":"u","created_at":"c","updated_at":"d",
          "dependency":{"package":{"ecosystem":"npm","name":"vitest"},"manifest_path":"pnpm-lock.yaml",
            "scope":"development","relationship":"direct"},
          "security_advisory":{"ghsa_id":"GHSA-x","cve_id":"CVE-1","summary":"s","severity":"high",
            "cvss":{"score":5.9},"epss":{"percentage":0.00375}},
          "security_vulnerability":{"severity":"medium","vulnerable_version_range":">= 2.1.0, < 4.1.11",
            "first_patched_version":{"identifier":"4.1.11"}}}]"#;
        let a = &parse_alerts(json)[0];
        assert_eq!(a.pkg, "vitest");
        assert_eq!(a.patched.as_deref(), Some("4.1.11"));
        // The per-package severity wins over the advisory's repo-wide one.
        assert_eq!(a.severity, "medium");
        assert_eq!(a.relationship, "direct");
    }

    #[test]
    fn an_alert_carries_every_range_its_advisory_names_for_its_package() {
        let json = r#"[{"number":5,"dependency":{"package":{"ecosystem":"npm","name":"vitest"}},
          "security_advisory":{"vulnerabilities":[
            {"package":{"name":"@vitest/mocker"},"vulnerable_version_range":">= 2.1.0, < 4.1.11"},
            {"package":{"name":"vitest"},"vulnerable_version_range":">= 2.1.0, < 4.1.11"},
            {"package":{"name":"vitest"},"vulnerable_version_range":">= 5.0.0-beta.1, < 5.0.0-rc.2"}]},
          "security_vulnerability":{"vulnerable_version_range":">= 2.1.0, < 4.1.11"}}]"#;
        assert_eq!(parse_alerts(json)[0].ranges, [">= 2.1.0, < 4.1.11", ">= 5.0.0-beta.1, < 5.0.0-rc.2"]);
        // A payload with no list still has the range GitHub matched.
        let bare = r#"[{"number":1,"security_vulnerability":{"vulnerable_version_range":"< 2"}}]"#;
        assert_eq!(parse_alerts(bare)[0].ranges, ["< 2"]);
    }

    fn alert_in(manifest: &str, pkg: &str) -> DepAlert {
        DepAlert { manifest: manifest.into(), pkg: pkg.into(), ..DepAlert::default() }
    }

    #[test]
    fn an_alert_is_stamped_with_what_its_own_lockfile_holds_now() {
        let root = crate::testutil::scratch_dir();
        let pnpm = crate::maint::exec::FakeExec::testdata("lock-pnpm-v9.yaml");
        std::fs::write(root.join("pnpm-lock.yaml"), &pnpm).unwrap();
        std::fs::create_dir_all(root.join("web")).unwrap();
        std::fs::write(root.join("web/pnpm-lock.yaml"), pnpm.replace("lodash@4.17.20:", "lodash@https://example.com/lodash.tgz:")).unwrap();
        let mut alerts = [
            alert_in("pnpm-lock.yaml", "lodash"),
            alert_in("pnpm-lock.yaml", "left-pad"),
            alert_in("web/pnpm-lock.yaml", "lodash"),
            alert_in("package.json", "lodash"),
            alert_in("../pnpm-lock.yaml", "lodash"),
            alert_in("gone/pnpm-lock.yaml", "lodash"),
        ];
        stamp_installed(&root.to_string_lossy(), &mut alerts);
        let got: Vec<_> = alerts.iter().map(|a| a.installed.clone()).collect();
        assert_eq!(got[0], Some(vec!["4.17.20".to_string()]));
        assert_eq!(got[1], Some(vec![]), "read, and the package is not in it: gone, which is an answer");
        assert_eq!(got[2], None, "a tarball copy's version proves nothing");
        assert_eq!(got[3], None, "a manifest is no lockfile");
        assert_eq!(got[4], None, "nothing outside the project is read");
        assert_eq!(got[5], None, "a lockfile that is not there says nothing");
    }

    #[test]
    fn an_alert_with_no_fix_yet_says_so_rather_than_guessing() {
        let json = r#"[{"number":1,"security_vulnerability":{"vulnerable_version_range":"< 2",
          "first_patched_version":null},"security_advisory":{"severity":"low"}}]"#;
        assert_eq!(parse_alerts(json)[0].patched, None);
    }

    #[test]
    fn keeps_only_the_bots_prs_and_rolls_their_checks_up() {
        let json = r#"[
          {"number":1,"author":{"login":"dependabot[bot]"},"headRefName":"dependabot/npm_and_yarn/vitest-4.1.11",
           "title":"Bump vitest","isDraft":false,"mergeable":"MERGEABLE","mergeStateStatus":"CLEAN","labels":[],
           "statusCheckRollup":[{"status":"COMPLETED","conclusion":"SUCCESS"},{"status":"COMPLETED","conclusion":"FAILURE"},
             {"status":"IN_PROGRESS"},{"status":"COMPLETED","conclusion":"SKIPPED"}]},
          {"number":2,"author":{"login":"a-human"},"headRefName":"feat/x","title":"t","labels":[]}]"#;
        let prs = parse_bot_prs(json, &[]).unwrap();
        assert_eq!(prs.len(), 1);
        assert_eq!(prs[0].bot, "dependabot");
        assert_eq!(prs[0].checks, ChecksRollup { total: 4, passed: 1, failed: 1, pending: 1, skipped: 1 });
    }

    #[test]
    fn a_forge_without_advisories_still_shows_its_bots_and_says_what_is_missing() {
        let mut open = crate::github::parse_prs(r#"[
          {"number":1,"author":{"login":"ci-user"},"headRefName":"renovate/vitest-4.x","headRefOid":"a"},
          {"number":2,"author":{"login":"renovate-bot"},"headRefName":"deps","headRefOid":"b"},
          {"number":3,"author":{"login":"ana"},"headRefName":"feat/renovate/x","headRefOid":"c"}]"#);
        (open[0].mergeable, open[1].mergeable) = (Some(false), Some(true));
        let listed = || Ok(Listed { items: open.clone(), problem: Some("only the newest were read".into()) });
        let pass = PrCheck { name: "ci".into(), state: CheckState::Pass, url: String::new(), workflow: String::new() };
        let r = forge_report("Forgejo", listed(), &[], |heads| {
            assert_eq!(heads.iter().map(|h| h.oid.as_str()).collect::<Vec<_>>(), ["a", "b"], "a person's PR is not asked about");
            Ok(vec![PrChecks { number: 1, checks: vec![pass] }])
        });
        assert!(r.available && !r.enabled);
        assert_eq!(r.prs.iter().map(|p| (p.number, p.bot.as_str(), p.checks.passed)).collect::<Vec<_>>(), [(1, "renovate", 1), (2, "renovate", 0)]);
        assert_eq!(r.reason.as_deref(), Some("Forgejo has no advisory feed; only the newest were read; the checks of 1 of 2 pull requests could not be read"));
        assert_eq!(r.prs.iter().map(|p| p.checks_read).collect::<Vec<_>>(), [true, false], "unread is not the same as nothing ran");
        assert_eq!((r.prs[0].merge_state.as_str(), r.prs[1].mergeable.as_str(), r.prs[1].merge_state.as_str()), ("NOT_MERGEABLE", "MERGEABLE", "UNKNOWN"));

        let r = forge_report("Forgejo", listed(), &[], |_| Err("timeout".into()));
        let why = r.reason.unwrap();
        assert!(r.available && why.contains("timeout") && !why.contains("of 2"), "the list outlives its checks: {why}");
        assert!(r.prs.iter().all(|p| !p.checks_read));
        assert!(!forge_report("Forgejo", Err("no token".into()), &[], |_| unreachable!()).available);
    }

    #[test]
    fn names_the_scope_a_token_is_missing_rather_than_repeating_ghs_prose() {
        let msg = classify_deps("You are not authorized to perform this operation.", Some("me"));
        assert!(msg.contains("security_events"), "{msg}");
        assert!(classify_deps("Dependabot alerts are disabled for this repository", None).contains("switched off"));
    }

    #[test]
    fn reads_a_package_json_and_marks_only_what_never_ships() {
        let (ranges, dev) = parse_package_json(
            r#"{"dependencies":{"a":"^1.0.0","b":"~2.1"},"devDependencies":{"c":"3.x","a":"^1.0.0"}}"#);
        assert_eq!(ranges.get("a").map(String::as_str), Some("^1.0.0"));
        assert_eq!(dev, vec!["c"]); // `a` is in both, and a shipped dependency is not dev
    }

    #[test]
    fn reads_both_cargo_spellings_and_skips_an_inherited_version() {
        let (ranges, dev) = parse_cargo_toml(
            "[dependencies]\nserde = \"1\"\ntoml = { version = \"0.9\" }\nsub = { workspace = true }\n\
             [dev-dependencies]\ntauri = \"2\"\n");
        assert_eq!(ranges.get("serde").map(String::as_str), Some("1"));
        assert_eq!(ranges.get("toml").map(String::as_str), Some("0.9"));
        assert!(!ranges.contains_key("sub"), "workspace = true declares no range here");
        assert_eq!(dev, vec!["tauri"]);
    }

    #[test]
    fn reads_pep508_and_go_mod() {
        let (py, _) = parse_requirements("# c\nrequests>=2.0,<3\ndjango[argon2] == 4.2\n-e .\n");
        assert_eq!(py.get("requests").map(String::as_str), Some(">=2.0,<3"));
        assert_eq!(py.get("django").map(String::as_str), Some("== 4.2"));
        let (go, indirect) = parse_go_mod("require (\n\tgithub.com/x/y v1.2.3\n\tgithub.com/z/w v0.1.0 // indirect\n)\n");
        assert_eq!(go.get("github.com/x/y").map(String::as_str), Some("v1.2.3"));
        assert_eq!(indirect, vec!["github.com/z/w"]);
    }

    #[test]
    fn reads_every_package_managers_own_answer() {
        let npm = parse_npm_outdated(
            r#"{"vitest":{"current":"4.1.0","wanted":"4.1.0","latest":"4.1.11","dependencyType":"devDependencies"}}"#);
        assert_eq!(npm[0].latest, "4.1.11");
        assert_eq!(npm[0].kind, "devDependencies");
        // `---` is cargo-outdated's "nothing newer inside the declared range", not a version.
        let cargo = parse_cargo_outdated(
            r#"{"dependencies":[{"name":"serde","project":"1.0.1","compat":"---","latest":"2.0.0","kind":"normal"}]}"#);
        assert_eq!(cargo[0].wanted, "");
        assert_eq!(cargo[0].latest, "2.0.0");
        // Only a module carrying an Update is out of date; the stream is not an array.
        let go = parse_go_list(r#"{"Path":"a","Version":"v1"}{"Path":"b","Version":"v1","Update":{"Version":"v2"}}"#);
        assert_eq!(go.len(), 1);
        assert_eq!(go[0].pkg, "b");
        let pip = parse_pip_outdated(r#"[{"name":"requests","version":"2.0.0","latest_version":"2.32.0"}]"#);
        assert_eq!(pip[0].latest, "2.32.0");
    }

    #[test]
    fn reads_the_manifests_beside_and_one_level_under_the_root() {
        let dir = crate::testutil::scratch_dir();
        std::fs::write(dir.join("package.json"), r#"{"dependencies":{"a":"^1"}}"#).unwrap();
        std::fs::create_dir_all(dir.join("crates/core")).unwrap();
        std::fs::create_dir_all(dir.join("node_modules/evil")).unwrap();
        std::fs::write(dir.join("node_modules/evil/package.json"), r#"{"dependencies":{"no":"1"}}"#).unwrap();
        let found = read_manifests(&dir);
        assert!(found.iter().any(|m| m.path == "package.json" && m.ranges.contains_key("a")));
        assert!(!found.iter().any(|m| m.path.contains("node_modules")), "node_modules is never walked");
    }

    #[test]
    fn tells_a_bot_from_a_person_by_the_bots_table() {
        let mine = vec!["acme-renovate".to_string()];
        assert_eq!(bot_of("dependabot[bot]", &[]), Some("dependabot"));
        assert_eq!(bot_of("renovate[bot]", &[]), Some("renovate"));
        assert_eq!(bot_of("app/renovate", &[]), Some("renovate"));
        assert_eq!(bot_of("acme-renovate[bot]", &mine), Some("renovate"), "a configured self-hosted login");
        assert_eq!(bot_of("acme-renovate", &[]), None, "only when configured");
        assert_eq!(bot_of("FAbrahamDev", &mine), None);
        assert_eq!(bot_of("", &mine), None);
        assert!(crate::maint::bots().iter().any(|b| b.id == SELF_HOSTED));
        let json = r#"[{"number":3,"author":{"login":"app/acme-renovate"},"headRefName":"renovate/x"},
                       {"number":4,"author":{"login":"a-human"}}]"#;
        let prs = parse_bot_prs(json, &mine).unwrap();
        assert_eq!(prs.iter().map(|p| (p.number, p.bot.as_str())).collect::<Vec<_>>(), [(3, "renovate")]);
        assert!(parse_bot_prs("", &[]).is_err() && parse_bot_prs("{}", &[]).is_err(), "no list is no answer");
    }

    #[test]
    fn an_alert_failure_is_a_coverage_with_its_fix() {
        let Coverage::NoAccess { fix, .. } = coverage_of("HTTP 403: You are not authorized to perform this operation. Needs security_events", Some("me")) else { panic!() };
        assert_eq!(fix.as_deref(), Some(SCOPE_FIX));
        let off = coverage_of("HTTP 403: Dependabot alerts are disabled for this repository.", None);
        assert!(matches!(off, Coverage::Off { .. }), "{off:?}");
        assert!(matches!(coverage_of("HTTP 502: Bad Gateway", None), Coverage::Error { .. }));
    }

    #[test]
    fn two_readers_of_one_key_share_one_call() {
        use crate::maint::exec::FakeExec;
        use std::sync::{Arc, Mutex};
        let root = "/deps-test/shared";
        for force in [false, true] {
            let gate = Arc::new(Mutex::new(()));
            let held = gate.lock().unwrap();
            let ex = FakeExec::answering(Ok("[]")).gated(gate.clone());
            std::thread::scope(|s| {
                for _ in 0..4 {
                    s.spawn(|| bot_prs_read(&ex, root, Some(&format!("a/{force}")), None, &[], force).unwrap());
                }
                std::thread::sleep(Duration::from_millis(100)); // every reader is waiting on the slot
                drop(held);
            });
            assert_eq!(ex.calls().len(), 1, "force {force}: {:?}", ex.calls());
        }
        let ex = FakeExec::answering(Ok("[]"));
        bot_prs_read(&ex, root, Some("a/b"), None, &[], false).unwrap();
        bot_prs_read(&ex, root, Some("a/b"), Some("bob"), &[], false).unwrap();
        assert!(ex.calls()[0].ends_with(&["--repo".to_string(), "a/b".to_string()]));
        bot_prs_read(&ex, root, Some("a/b"), None, &[], true).unwrap();
        assert_eq!(ex.calls().len(), 2, "another account reads again; a force joins a fresh answer");
        age(&BOT_PRS, root, FORCE_JOIN);
        bot_prs_read(&ex, root, Some("a/b"), None, &[], true).unwrap();
        assert_eq!(ex.calls().len(), 3, "and reads past an older one");
        let bad = FakeExec::answering(Ok(""));
        assert!(alerts_read(&bad, root, Some("a/b"), None, true).is_err(), "an empty answer is no answer");
        assert!(held_for(&ALERTS, root));
        dep_invalidate(root.into());
        assert!(!held_for(&BOT_PRS, root) && !held_for(&ALERTS, root), "both halves forgotten");
    }

    #[test]
    fn a_read_stuck_past_the_deadline_is_not_joined() {
        use crate::maint::exec::FakeExec;
        use std::sync::{Arc, Mutex};
        let root = "/deps-test/stalled";
        let gate = Arc::new(Mutex::new(()));
        let held = gate.lock().unwrap();
        let stuck = FakeExec::answering(Ok("[]")).gated(gate.clone());
        std::thread::scope(|s| {
            s.spawn(|| bot_prs_read(&stuck, root, Some("a/b"), None, &[], false).unwrap());
            std::thread::sleep(Duration::from_millis(100)); // the first read is in flight
            age(&BOT_PRS, root, STALLED);
            let fresh = FakeExec::answering(Ok("[]"));
            bot_prs_read(&fresh, root, Some("a/b"), None, &[], true).unwrap();
            assert_eq!(fresh.calls().len(), 1, "a ⟳ starts its own read");
            drop(held);
        });
    }

    fn age<T: Clone>(cache: &Dep<T>, root: &str, by: Duration) {
        cache.age(by, |(r, _, _)| r == root);
    }

    fn held_for<T: Clone>(cache: &Dep<T>, root: &str) -> bool {
        cache.holds(|(r, _, _)| r == root)
    }

    #[test]
    fn a_shared_cache_takes_any_key_and_keeps_its_own_windows() {
        let s = Duration::from_secs;
        let cache: Shared<&str, u32> = Shared::new(s(60), s(5), s(20));
        assert_eq!(cache.get("a", false, || 1), 1);
        assert_eq!(cache.get("a", false, || 2), 1, "an answer serves for keep");
        assert_eq!(cache.get("b", false, || 3), 3, "per key");
        assert_eq!(cache.get("a", true, || 4), 1, "a forced read joins a young answer");
        cache.age(s(5), |k| *k == "a");
        assert_eq!(cache.get("a", true, || 5), 5, "and reads past one older than force");
        cache.age(s(60), |k| *k == "b");
        assert_eq!(cache.get("b", false, || 6), 6, "past keep, a plain read asks again");
        cache.forget(|k| *k == "a");
        assert!(!cache.holds(|k| *k == "a") && cache.holds(|k| *k == "b"));
        cache.age(s(60), |k| *k == "b");
        assert_eq!(cache.get("c", false, || 7), 7);
        assert!(!cache.holds(|k| *k == "b"), "a miss sweeps out what no window serves");
    }

    #[test]
    fn a_full_alert_page_is_full_even_when_a_row_is_dropped() {
        use crate::maint::exec::FakeExec;
        let mut rows = vec![serde_json::json!({"number": 1}); ALERT_CAP - 1];
        rows.push(serde_json::json!({"no": "number"}));
        let ex = FakeExec::answering(Ok(&serde_json::to_string(&rows).unwrap()));
        let (alerts, full) = alerts_read(&ex, "/deps-test/full", Some("a/b"), None, false).unwrap();
        assert_eq!((alerts.len(), full), (ALERT_CAP - 1, true));
    }
}
