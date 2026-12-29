// Forgejo and Gitea over their REST API, as the three provider traits. There is no CLI to lean on
// and no GraphQL, so a review is several calls. The base is always the address the user
// configured, never anything a remote or an answer said (docs/forges.md).

use std::collections::HashMap;
use std::io::Read;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use reqwest::{Method, Url};
use serde_json::{json, Value};

use crate::codehost::*;
use crate::github_pr::ref_path;
use crate::proxy;

#[derive(serde::Serialize, serde::Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Flavour {
    Forgejo,
    Gitea,
}

impl Flavour {
    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::Forgejo => "Forgejo",
            Self::Gitea => "Gitea",
        }
    }
    /// Every Forgejo names the Gitea API it answers like (`17.0.0+gitea-1.22.0`).
    fn of(version: &str) -> Self {
        if version.contains("gitea") || version.contains("forgejo") { Self::Forgejo } else { Self::Gitea }
    }
}

/// `version` as `/api/v1/version` spells it (`17.0.0-179-abc+gitea-1.22.0`). A comment over a
/// range of lines arrived with Forgejo 16.
pub(crate) fn caps_for(flavour: Flavour, version: &str) -> Caps {
    let major: u32 = version.split('.').next().and_then(|m| m.trim().parse().ok()).unwrap_or(0);
    Caps { ranges: flavour == Flavour::Forgejo && major >= 16, ..Caps::default() }
}

#[derive(Clone)]
pub(crate) struct Forgejo {
    pub flavour: Flavour,
    pub base: String, // the configured web_url, never anything a remote said
    pub slug: String,
    pub token: Option<String>,
    pub login: Option<String>, // whose token it is; set exactly when `token` is
    pub caps: Caps,
}

pub(crate) fn forge(p: Forgejo) -> Forge {
    Forge::from_one(p.flavour.label(), p.caps, p)
}

/// The host as people write it: with its port, when it has one of its own.
pub(crate) fn host_of(base: &str) -> String {
    let u = Url::parse(base).ok();
    let port = u.as_ref().and_then(Url::port).map(|p| format!(":{p}")).unwrap_or_default();
    u.as_ref().and_then(Url::host_str).map_or_else(|| base.into(), |h| format!("{h}{port}"))
}

/// `owner/repo` and nothing else: it is put into a URL that carries the token.
pub(crate) fn is_slug(s: &str) -> bool {
    let part = |p: &str| {
        !p.is_empty() && p != "." && p != ".." && p.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    };
    s.split_once('/').is_some_and(|(o, r)| part(o) && part(r))
}

// ---------- one request ----------

const TIMEOUT: Duration = Duration::from_secs(30);
const BODY_CAP: u64 = 16 * 1024 * 1024;

/// What the server said, before anyone judged it.
struct Answer {
    status: u16,
    total: Option<usize>, // X-Total-Count: the only true count of a paged list
    location: Option<String>,
    body: Vec<u8>,
}

/// A failure as the user reads it, with the two things a caller may decide by.
#[derive(Debug)]
struct Refusal {
    status: u16, // 0: no answer at all
    said: String, // the server's own message
    text: String,
}

impl Refusal {
    fn new(status: u16, text: impl Into<String>) -> Self {
        Self { status, said: String::new(), text: text.into() }
    }
}

impl From<Refusal> for String {
    fn from(r: Refusal) -> String {
        r.text
    }
}

/// One client per host: building one loads the OS's certificates and starts a thread.
fn client(base: &str) -> Result<reqwest::blocking::Client, String> {
    static CLIENTS: Mutex<Option<HashMap<String, (u64, reqwest::blocking::Client)>>> = Mutex::new(None);
    let now = proxy::generation();
    let mut g = CLIENTS.lock().unwrap_or_else(|e| e.into_inner());
    let map = g.get_or_insert_with(HashMap::new);
    if let Some((_, c)) = map.get(base).filter(|(gen, _)| *gen == now) {
        return Ok(c.clone());
    }
    let c = proxy::http_client(base)?;
    map.insert(base.into(), (now, c.clone()));
    Ok(c)
}

fn unanswered(host: &str) -> String {
    format!("no answer from {host}; it may have gone through, so refresh before trying again")
}

const PROXY_REFUSED: &str = "the proxy refused the login; check Settings › Network";

/// `path` is below the base, `/api/…`. A redirect is an answer like any other.
fn send(base: &str, token: Option<&str>, method: &Method, path: &str, body: Option<&Value>, timeout: Duration) -> Result<Answer, Refusal> {
    let host = host_of(base);
    let failed = |e: &(dyn std::error::Error + 'static), connecting: bool, timed_out: bool| {
        let mut last = e;
        while let Some(s) = last.source() {
            last = s;
        }
        let why = proxy::redact(&last.to_string());
        Refusal::new(0, if why.to_ascii_lowercase().contains("proxy auth") {
            PROXY_REFUSED.into()
        } else if *method != Method::GET && !connecting {
            unanswered(&host)
        } else if timed_out {
            format!("{host} took too long to answer")
        } else {
            format!("{host} could not be reached: {why}")
        })
    };
    let mut req = client(base).map_err(|e| Refusal::new(0, e))?
        .request(method.clone(), format!("{base}{path}"))
        .timeout(timeout)
        .header("Accept", "application/json")
        .header("User-Agent", "episko");
    if cfg!(test) {
        // tiny_http can queue a connection behind an idle one, which kept alive holds it for good.
        req = req.header("Connection", "close");
    }
    if let Some(t) = token {
        let mut v = reqwest::header::HeaderValue::from_str(&format!("token {t}")).map_err(|_| Refusal::new(0, "the stored token cannot be sent"))?;
        v.set_sensitive(true);
        req = req.header("Authorization", v);
    }
    if let Some(b) = body {
        req = req.json(b);
    }
    let r = req.send().map_err(|e| failed(&e, e.is_connect(), e.is_timeout()))?;
    let header = |k: &str| r.headers().get(k).and_then(|v| v.to_str().ok()).map(str::to_string);
    let (status, total, location) = (r.status().as_u16(), header("x-total-count").and_then(|t| t.parse().ok()), header("location"));
    let mut body = vec![];
    r.take(BODY_CAP + 1).read_to_end(&mut body).map_err(|e| failed(&e, false, e.kind() == std::io::ErrorKind::TimedOut))?;
    if body.len() as u64 > BODY_CAP {
        return Err(Refusal::new(0, format!("{host} answered more than Episko reads at once")));
    }
    Ok(Answer { status, total, location, body })
}

struct Reply {
    body: Value,
    total: Option<usize>,
}

/// An answer into its JSON, or into the sentence the user reads.
fn judge(host: &str, login: Option<&str>, write: bool, a: Answer) -> Result<Reply, Refusal> {
    let body = serde_json::from_slice::<Value>(&a.body).ok();
    if (200..300).contains(&a.status) {
        // A merge and a delete answer with nothing.
        return match body {
            Some(body) => Ok(Reply { body, total: a.total }),
            None if a.body.is_empty() => Ok(Reply { body: Value::Null, total: a.total }),
            None => Err(Refusal::new(a.status, format!("{host} answered with a web page instead of its API, usually a login in front of it"))),
        };
    }
    let said = body.map(|b| s(&b, "message")).unwrap_or_default();
    let or = |fallback: &str| if said.is_empty() { fallback.to_string() } else { said.clone() };
    let add_token = "add a token in Settings › Code hosts";
    let text = match (a.status, login) {
        (401, Some(_)) => format!("the token for {host} was refused; save a new one in Settings › Code hosts"),
        (401 | 403, None) => format!("{host} needs a token for this: {add_token}"),
        (403, Some(_)) => format!("{host} refused: {}", or("no permission, or a scope the token lacks")),
        (404, Some(who)) => format!("not found on {host}, or {who} cannot see it"),
        (404, None) => format!("not found on {host}; if it is private, {add_token}"),
        (300..=399, _) => format!("{host} redirected, usually to a login page"),
        (407, _) => PROXY_REFUSED.into(),
        (502 | 504, _) if write => unanswered(host),
        (504, _) => format!("{host} took too long to answer"),
        (429, _) => format!("{host} asks for fewer requests; try again in a few minutes"),
        (n, _) => format!("{host}: {}", or(&format!("HTTP {n}"))),
    };
    Err(Refusal { status: a.status, said, text })
}

// ---------- who a host is ----------

/// What a host said about itself.
#[derive(Debug, PartialEq)]
pub(crate) struct Probe {
    pub flavour: Flavour,
    pub version: String,
    pub login: Option<String>,
}

/// What an instance behind REQUIRE_SIGNIN_VIEW answers, with nothing else in it.
const SIGN_IN: &str = "Only signed in user is allowed to call APIs.";

/// Asks who the host is, first without the token: anything can sit at an address, and the token
/// goes only to what answers in the API's own JSON. A login page or a proxy's 403 never does.
pub(crate) fn probe(base: &str, token: Option<&str>) -> Result<Probe, String> {
    let host = host_of(base);
    let ask = |token, path| send(base, token, &Method::GET, path, None, TIMEOUT);
    let version = |a: &Answer| {
        let v: Value = serde_json::from_slice(&a.body).ok()?;
        Some(s(&v, "version")).filter(|v| a.status == 200 && !v.is_empty())
    };
    let first = ask(None, "/api/v1/version")?;
    if first.status == 407 {
        return Err(PROXY_REFUSED.into());
    }
    let mut found = version(&first);
    if found.is_none() {
        // A host that shows nothing without a login still refuses in words or a shape of its own.
        let v = serde_json::from_slice::<Value>(&first.body).unwrap_or_default();
        let private = matches!(first.status, 401 | 403) && (s(&v, "message") == SIGN_IN || s(&v, "url").ends_with("/api/swagger"));
        if !private {
            return Err(format!("{host} does not answer like Forgejo or Gitea; check the address, and whether a login page sits in front of it"));
        }
        let token = token.ok_or_else(|| format!("{host} shows nothing without a login: add a token"))?;
        let a = ask(Some(token), "/api/v1/version")?;
        found = version(&a);
        if found.is_none() {
            judge(&host, Some(""), false, a)?;
        }
    }
    let version = found.ok_or_else(|| format!("{host} did not say which version it is"))?;
    let login = match token {
        None => None,
        Some(t) => {
            let me = judge(&host, Some("the token"), false, ask(Some(t), "/api/v1/user")?).map_err(|e| match e.status {
                401 => format!("{host} refused the token"),
                403 => format!("the token cannot say whose it is; it needs read:user, write:repository and write:issue ({})", e.said),
                _ => e.text,
            })?;
            Some(s(&me.body, "login")).filter(|l| !l.is_empty()).ok_or_else(|| format!("{host} did not say whose token this is"))?.into()
        }
    };
    Ok(Probe { flavour: Flavour::of(&version), version, login })
}

// ---------- reading its JSON ----------

fn s(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").to_string()
}
fn int(v: &Value, k: &str) -> Option<i64> {
    v.get(k).and_then(Value::as_i64)
}
fn yes(v: &Value, k: &str) -> bool {
    v.get(k).and_then(Value::as_bool).unwrap_or(false)
}
fn login(v: &Value, k: &str) -> Option<String> {
    v.get(k).map(|u| s(u, "login")).filter(|l| !l.is_empty())
}
/// A field of a list's items; an empty list is often `null`.
fn each(v: &Value, k: &str, field: &str) -> Vec<String> {
    v.get(k).and_then(Value::as_array).map(|a| a.iter().map(|x| s(x, field)).filter(|x| !x.is_empty()).collect()).unwrap_or_default()
}
fn same(a: &str, b: &str) -> bool {
    a.eq_ignore_ascii_case(b)
}

/// The server's timestamps carry its own offset, and a list of them is compared as text.
fn utc(ts: &str) -> String {
    let shifted = || {
        let num = |r: std::ops::Range<usize>| ts.get(r)?.parse::<i64>().ok();
        let (mut y, mut m, mut d) = (num(0..4)?, num(5..7)?, num(8..10)?);
        let at = 19 + ts.get(19..)?.find(['+', '-'])?;
        let offset = num(at + 1..at + 3)? * 60 + num(at + 4..at + 6)?;
        let sign = if ts.as_bytes()[at] == b'-' { 1 } else { -1 };
        let min = num(11..13)? * 60 + num(14..16)? + sign * offset;
        let days = |y: i64, m: i64| match m {
            2 if y % 4 == 0 && (y % 100 != 0 || y % 400 == 0) => 29,
            2 => 28,
            4 | 6 | 9 | 11 => 30,
            _ => 31,
        };
        d += min.div_euclid(1440);
        if d < 1 {
            (y, m) = if m == 1 { (y - 1, 12) } else { (y, m - 1) };
            d = days(y, m);
        } else if d > days(y, m) {
            (y, m, d) = if m == 12 { (y + 1, 1, 1) } else { (y, m + 1, 1) };
        }
        let min = min.rem_euclid(1440);
        Some(format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{}Z", min / 60, min % 60, ts.get(17..19)?))
    };
    shifted().unwrap_or_else(|| ts.into())
}

/// A pull request's head, as far as it can be trusted.
struct Head {
    branch: Option<String>, // a branch that exists, in this repo or the fork's
    shown: String,
    fork: Option<String>, // the owner of the repo it lives in, when that is not this one
    oid: String,
}

/// An AGit pull request has no branch at all, and says that its head is in the base repo. Its
/// `ref` is `refs/pull/N/head`, which is also what a deleted branch leaves behind.
fn head_of(pr: &Value) -> Head {
    let (head, base) = (pr.get("head").unwrap_or(&Value::Null), pr.get("base").unwrap_or(&Value::Null));
    let (r, label) = (s(head, "ref"), s(head, "label"));
    let real = !r.is_empty() && !r.starts_with("refs/") && int(pr, "flow").unwrap_or(0) == 0;
    let foreign = int(head, "repo_id").is_none() || int(head, "repo_id") != int(base, "repo_id");
    let owner = head.get("repo").and_then(|x| login(x, "owner"));
    Head {
        shown: if real || label.is_empty() { r.clone() } else { label },
        branch: real.then_some(r),
        fork: foreign.then(|| owner.unwrap_or_else(|| "fork".into())),
        oid: s(head, "sha"),
    }
}

/// The branch a merge came from, for the cleanup that force-deletes a local one of that name.
/// After the merge its name often survives in the label alone.
fn merged_branch(pr: &Value) -> Option<String> {
    let h = head_of(pr);
    let agit = int(pr, "flow").unwrap_or(0) != 0;
    (yes(pr, "merged") && !agit && h.fork.is_none() && !h.shown.is_empty() && !h.shown.starts_with("refs/")).then_some(h.shown)
}

fn deletable(pr: &Value) -> Option<String> {
    let h = head_of(pr);
    let default = pr.pointer("/base/repo/default_branch").and_then(Value::as_str);
    // Without the default's name nothing says that this is not it.
    h.branch.filter(|b| h.fork.is_none() && default.is_some_and(|d| d != b))
}

/// Comments on a line, one thread per review, file and line: the API has no thread of its own.
/// `current` are the reviews made at the commit the PR is at now. For any other the line may
/// have moved, and nothing in the answer says so.
fn threads(comments: &[Value], current: &dyn Fn(i64) -> bool, url: &dyn Fn(&str) -> String) -> Vec<PrThread> {
    let mut out: Vec<((i64, String, bool, i64), PrThread)> = vec![];
    let mut sorted: Vec<&Value> = comments.iter().collect();
    sorted.sort_by_key(|c| int(c, "id"));
    for c in sorted {
        let (review, path, id) = (int(c, "pull_request_review_id").unwrap_or(0), s(c, "path"), int(c, "id").unwrap_or(0));
        let (new, old) = (int(c, "position").unwrap_or(0), int(c, "original_position").unwrap_or(0));
        let right = new > 0 || old == 0;
        let first = if right { new } else { old };
        let resolved = c.get("resolver").is_some_and(|r| !r.is_null());
        let comment = PrComment {
            id: id.to_string(),
            db_id: id,
            author: login(c, "user").unwrap_or_default(),
            body: s(c, "body"),
            at: utc(&s(c, "created_at")),
            url: url(&s(c, "html_url")),
            diff_hunk: s(c, "diff_hunk"),
        };
        let key = (review, path, right, first);
        if let Some((_, t)) = out.iter_mut().find(|(k, _)| *k == key) {
            t.resolved |= resolved;
            t.comments.push(comment);
            continue;
        }
        // The range is anchored on its first line and counts the ones after it.
        let extra = int(c, "extra_lines_count").unwrap_or(0).max(0);
        let (last, start) = ((first > 0).then_some(first + extra), (first > 0 && extra > 0).then_some(first));
        let live = current(review);
        out.push((key.clone(), PrThread {
            id: comment.id.clone(),
            resolved,
            outdated: !live,
            path: key.1,
            line: last.filter(|_| live),
            start_line: start.filter(|_| live),
            original_line: last,
            original_start_line: start,
            side: if right { "RIGHT" } else { "LEFT" }.into(),
            subject: if first > 0 { "LINE" } else { "FILE" }.into(),
            comments: vec![comment],
        }));
    }
    out.into_iter().map(|(_, t)| t).collect()
}

/// A review in GitHub's words; None for a request to review, which the same list carries, and
/// for somebody else's unfinished one, which the API shows to others too.
fn review_entry(r: &Value, me: Option<&str>) -> Option<PrReviewEntry> {
    let author = login(r, "user").unwrap_or_default();
    let state = match s(r, "state").as_str() {
        "REQUEST_REVIEW" | "" => return None,
        "PENDING" if !me.is_some_and(|m| same(m, &author)) => return None,
        _ if yes(r, "dismissed") => "DISMISSED".into(),
        "COMMENT" => "COMMENTED".into(),
        "REQUEST_CHANGES" => "CHANGES_REQUESTED".into(),
        other => other.to_string(),
    };
    Some(PrReviewEntry { author, state, body: s(r, "body"), at: utc(&s(r, "submitted_at")), commit: s(r, "commit_id") })
}

/// Its own runner links relative to the site, others with a whole address.
fn check_of(st: &Value, base: &str) -> PrCheck {
    let url = Url::parse(base).and_then(|b| b.join(&s(st, "target_url"))).ok().filter(|_| !s(st, "target_url").is_empty());
    PrCheck {
        name: s(st, "context"),
        state: CheckState::read("", &s(st, "status")),
        url: url.filter(|u| matches!(u.scheme(), "http" | "https")).map(String::from).unwrap_or_default(),
        workflow: String::new(),
    }
}

/// The lines of one comment as this API counts them: file lines, a range from its first one on.
fn line_comment(c: &DraftComment) -> Result<Value, String> {
    let line = c.line.ok_or(NOT_HERE)?;
    let side = c.side.as_deref().unwrap_or("RIGHT");
    let first = c.start_line.unwrap_or(line);
    if first > line || c.start_line.is_some() && c.start_side.as_deref().is_some_and(|x| x != side) {
        return Err(format!("the comment on {} runs from the old side into the new one, which this code host cannot hold", c.path));
    }
    let (new, old) = if side == "LEFT" { (0, first) } else { (first, 0) };
    let mut v = json!({ "path": c.path, "body": c.body, "new_position": new, "old_position": old });
    if line > first {
        v["extra_lines_count"] = json!(line - first);
    }
    Ok(v)
}

/// `f` over `items` on a few threads. None for what `until` left no time to start.
fn spread<T: Sync, R: Send>(items: &[T], until: Instant, f: impl Fn(&T) -> R + Sync) -> Vec<Option<R>> {
    const AT_ONCE: usize = 8;
    let next = AtomicUsize::new(0);
    let done: Mutex<Vec<Option<R>>> = Mutex::new(items.iter().map(|_| None).collect());
    std::thread::scope(|s| {
        for _ in 0..items.len().min(AT_ONCE) {
            s.spawn(|| loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some(item) = items.get(i).filter(|_| Instant::now() < until) else { return };
                let r = f(item);
                done.lock().unwrap_or_else(|e| e.into_inner())[i] = Some(r);
            });
        }
    });
    done.into_inner().unwrap_or_else(|e| e.into_inner())
}

// ---------- the repo's calls ----------

/// The rows of a paged list, and what ended it before the last one.
struct Rows {
    rows: Vec<Value>,
    total: usize, // what the server says there is
    cut: Option<String>,
    ended: bool, // an empty page said so, whatever the total does
}

const PAGE: usize = 50; // what a server gives at most unless it was told otherwise
const LIST_MAX: usize = 60;

/// By base and commit: the board and the bots' list ask for the same ones.
static STATUSES: Cache<Result<Vec<PrCheck>, String>> = Cache::new(512);
/// The branch each merged pull request came from, which no longer changes.
static MERGES: Cache<Option<Option<String>>> = Cache::new(2000);
/// Where a renamed repository went.
static RENAMED: Mutex<Option<HashMap<(String, String), String>>> = Mutex::new(None);

fn soon(secs: u64) -> Instant {
    Instant::now() + Duration::from_secs(secs)
}

impl Forgejo {
    fn host(&self) -> String {
        host_of(&self.base)
    }

    pub(crate) fn facts(&self) -> ForgeFacts {
        ForgeFacts {
            kind: Kind::Forgejo,
            label: self.flavour.label().into(),
            host: self.host(),
            web_url: self.base.clone(),
            slug: self.slug.clone(),
            login: self.login.clone(),
            caps: self.caps,
        }
    }

    /// Built here rather than taken from the answer, which spells its own idea of its address.
    fn url(&self, kind: &str, n: i64) -> String {
        format!("{}/{}/{}/{n}", self.base, self.slug, if kind == "pr" { "pulls" } else { "issues" })
    }
    /// The same for a place inside a pull request, of which the answer knows only the fragment.
    fn url_at(&self, n: i64, theirs: &str) -> String {
        let at = theirs.split_once('#').map(|(_, f)| format!("#{f}")).unwrap_or_default();
        self.url("pr", n) + &at
    }

    /// A call below the repo. A redirect is followed for one reason, a renamed repo, and by
    /// asking again under the new name: a followed POST can turn into a GET.
    fn call(&self, method: Method, sub: &str, body: Option<&Value>, timeout: Duration) -> Result<Reply, Refusal> {
        let write = method != Method::GET;
        if write && self.token.is_none() {
            return Err(Refusal::new(401, format!("{} needs a token for this: add one in Settings › Code hosts", self.host())));
        }
        let key = (self.base.clone(), self.slug.clone());
        let known = RENAMED.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|m| m.get(&key).cloned());
        let slug = known.unwrap_or_else(|| self.slug.clone());
        let ask = |slug: &str| send(&self.base, self.token.as_deref(), &method, &format!("/api/v1/repos/{slug}{sub}"), body, timeout);
        let mut a = ask(&slug)?;
        if (300..400).contains(&a.status) {
            if let Some(new) = self.renamed(&slug) {
                a = ask(&new)?;
                RENAMED.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(key, new);
            }
        }
        judge(&self.host(), self.login.as_deref(), write, a)
    }

    fn renamed(&self, slug: &str) -> Option<String> {
        let get = |path: &str| send(&self.base, self.token.as_deref(), &Method::GET, path, None, TIMEOUT).ok();
        let first = get(&format!("/api/v1/repos/{slug}"))?;
        let to = Url::parse(&self.base).ok()?.join(&first.location?).ok()?;
        let path = to.as_str().strip_prefix(&self.base).filter(|p| p.starts_with("/api/v1/repo"))?;
        let repo: Value = serde_json::from_slice(&get(path)?.body).ok()?;
        Some(s(&repo, "full_name")).filter(|n| is_slug(n) && n != slug)
    }

    fn get(&self, sub: &str) -> Result<Value, Refusal> {
        self.call(Method::GET, sub, None, TIMEOUT).map(|r| r.body)
    }
    fn write(&self, method: Method, sub: &str, body: &Value) -> Result<Value, Refusal> {
        self.call(method, sub, Some(body), TIMEOUT).map(|r| r.body)
    }

    /// Pull requests one by one, side by side. Their list opens repositories for every row and a
    /// large instance gives up on ten; asked singly each takes a second and fails alone.
    fn each_pull(&self, numbers: &[i64], until: Instant) -> Vec<Option<Result<Value, String>>> {
        spread(numbers, until, |n| {
            let left = until.saturating_duration_since(Instant::now()).max(Duration::from_secs(1));
            Ok(self.call(Method::GET, &format!("/pulls/{n}"), None, left.min(TIMEOUT))?.body)
        })
    }

    /// Page by number: a `Link` is built from an address that need not be ours. `key` names the
    /// list inside the answer, if it is not the answer.
    fn pages(&self, sub: &str, key: Option<&str>, size: usize, max: usize, until: Instant) -> Result<Rows, Refusal> {
        let sep = if sub.contains('?') { '&' } else { '?' };
        let mut out = Rows { rows: vec![], total: 0, cut: None, ended: false };
        for page in 1.. {
            let left = until.saturating_duration_since(Instant::now()).min(TIMEOUT);
            if left.is_zero() {
                out.cut = Some(format!("{} is slow to answer", self.host()));
                break;
            }
            let r = match self.call(Method::GET, &format!("{sub}{sep}limit={size}&page={page}"), None, left) {
                Ok(r) => r,
                Err(e) if page == 1 => return Err(e),
                Err(e) => {
                    out.cut = Some(e.text);
                    break;
                }
            };
            let list = match key {
                Some(k) => r.body.get(k),
                None => Some(&r.body),
            };
            let rows = list.and_then(Value::as_array).cloned().unwrap_or_default();
            // Never by a short page: a server may give fewer than it was asked for.
            out.total = r.total.unwrap_or(out.total);
            out.ended = rows.is_empty();
            out.rows.extend(rows);
            if out.ended && out.rows.len() < out.total {
                out.cut = Some("the list changed while it was read".into());
            }
            if out.ended || r.total.is_some_and(|t| out.rows.len() >= t) || out.rows.len() >= max {
                break;
            }
        }
        out.total = out.total.max(out.rows.len());
        out.rows.truncate(max);
        Ok(out)
    }

    /// A list that is wrong unless it is whole.
    fn all(&self, sub: &str, key: Option<&str>) -> Result<Vec<Value>, String> {
        self.whole(sub, key, true)
    }

    /// Every review I may see. Their total counts what it leaves out, others' unfinished ones, in
    /// Forgejo up to 15 and Gitea up to 1.25.
    fn reviews(&self, n: i64) -> Result<Vec<Value>, String> {
        self.whole(&format!("/pulls/{n}/reviews"), None, false)
    }

    /// `counted`: whether fewer rows than the total mean that some are missing.
    fn whole(&self, sub: &str, key: Option<&str>, counted: bool) -> Result<Vec<Value>, String> {
        const MAX: usize = 5000;
        let r = self.pages(sub, key, PAGE, MAX, soon(45))?;
        match r.cut {
            Some(e) if counted || !r.ended => Err(e),
            _ if r.rows.len() == MAX => Err(format!("{} lists more than Episko reads", self.host())),
            _ => Ok(r.rows),
        }
    }

    /// What a board's list is missing: a page that did not come, or everything past [`LIST_MAX`].
    fn missing(&self, r: &Rows, what: &str) -> Option<String> {
        let shown = r.rows.len();
        match &r.cut {
            Some(e) => Some(format!("only {shown} of {} {what} were read: {e}", r.total)),
            None => (r.total > shown).then(|| format!("only the {shown} most recently updated of {} {what} are shown", r.total)),
        }
    }

    fn row(&self, o: &Value, kind: &str) -> Option<GhThread> {
        let number = int(o, "number")?;
        Some(GhThread {
            number,
            kind: kind.into(),
            title: s(o, "title"),
            url: self.url(kind, number),
            assignees: each(o, "assignees", "login"),
            labels: each(o, "labels", "name"),
            branch: None,
            base: None,
            fork: None,
            author: login(o, "user"),
            draft: yes(o, "draft") || o.get("pull_request").is_some_and(|p| yes(p, "draft")),
            updated_at: utc(&s(o, "updated_at")),
            review_requested: false,
            head_oid: None,
            mergeable: None,
        })
    }

    /// Issues and pull requests share one number space and one comment list.
    fn thread(&self, n: i64, kind: &str) -> Result<GhIssueRead, String> {
        let (o, comments) = std::thread::scope(|sc| {
            let comments = sc.spawn(|| self.comments(n));
            (self.get(&format!("/{}/{n}", if kind == "pr" { "pulls" } else { "issues" })), comments.join())
        });
        let o = o?;
        let head = (kind == "pr").then(|| head_of(&o));
        Ok(GhIssueRead {
            available: true,
            reason: None,
            number: n,
            kind: kind.into(),
            title: s(&o, "title"),
            url: self.url(kind, n),
            state: state_of(&o),
            author: login(&o, "user"),
            created_at: utc(&s(&o, "created_at")),
            updated_at: utc(&s(&o, "updated_at")),
            labels: each(&o, "labels", "name"),
            assignees: each(&o, "assignees", "login"),
            body: s(&o, "body"),
            comments: comments.unwrap_or_else(|_| Err("the read panicked".into()))?.iter().map(said).collect(),
            base_ref: head.is_some().then(|| o.get("base").map(|b| s(b, "ref")).unwrap_or_default()),
            same_repo: head.as_ref().is_none_or(|h| h.fork.is_none() && h.branch.is_some()),
            head_ref: head.map(|h| h.shown),
            draft: kind == "pr" && yes(&o, "draft"),
        })
    }

    /// Never paged by the server: they all come at once.
    fn comments(&self, n: i64) -> Result<Vec<Value>, String> {
        Ok(self.get(&format!("/issues/{n}/comments"))?.as_array().cloned().unwrap_or_default())
    }

    /// The commit's statuses, whoever ran them. The answer's own `state` and `total_count` speak
    /// for one page, so an unread page is an error and never a smaller rollup.
    fn statuses(&self, oid: &str, force: bool) -> Result<Vec<PrCheck>, String> {
        if oid.len() < 40 || !oid.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("not a full commit id".into());
        }
        let key = format!("{}/{}\u{0}{oid}", self.base, self.slug);
        STATUSES.get_or(&key, Duration::from_secs(60), force, Result::is_ok, || {
            Ok(self.all(&format!("/commits/{oid}/status"), Some("statuses"))?.iter().map(|st| check_of(st, &self.base)).collect())
        })
    }

    // ---------- claiming ----------

    /// A claim (`on`) or its release, which undoes exactly the same parts. What was already so is
    /// not reported as done, so that a release leaves it.
    fn mark(&self, n: i64, ask: &ClaimAsk, on: bool) -> ClaimOutcome {
        let mut out = ClaimOutcome::default();
        if ask.assign || !ask.label.is_empty() {
            match self.get(&format!("/issues/{n}")) {
                Err(e) => out.problems.push(e.text),
                Ok(issue) => {
                    if ask.assign {
                        match self.assign(n, &issue, on) {
                            Ok(did) => out.assigned = did && on,
                            Err(e) => out.problems.push(format!("{}: {e}", if on { "assign" } else { "unassign" })),
                        }
                    }
                    if !ask.label.is_empty() {
                        match self.label(n, &issue, ask.label, on) {
                            Ok(did) => out.labeled = did && on,
                            Err(e) => out.problems.push(format!("label: {e}")),
                        }
                    }
                }
            }
        }
        if let Some(text) = ask.comment {
            match self.claim_comment(n, text) {
                Ok(()) => out.commented = true,
                Err(e) => out.problems.push(format!("comment: {e}")),
            }
        }
        out
    }

    fn me(&self) -> Result<&str, String> {
        self.login.as_deref().ok_or_else(|| format!("{} needs a token for this: add one in Settings › Code hosts", self.host()))
    }

    /// The API only replaces the whole set, and ignores the field from somebody who may not.
    fn assign(&self, n: i64, issue: &Value, on: bool) -> Result<bool, String> {
        let me = self.me()?;
        let mine = |v: &Value| each(v, "assignees", "login").iter().any(|a| same(a, me));
        if mine(issue) == on {
            return Ok(false);
        }
        let mut who = each(issue, "assignees", "login");
        who.retain(|a| !same(a, me));
        if on {
            who.push(me.into());
        }
        let after = self.write(Method::PATCH, &format!("/issues/{n}"), &json!({ "assignees": who }))?;
        if mine(&after) == on { Ok(true) } else { Err(format!("{} left the assignees as they were; changing them needs write access", self.host())) }
    }

    /// By id throughout: names are taken by some versions only.
    fn label(&self, n: i64, issue: &Value, name: &str, on: bool) -> Result<bool, String> {
        let find = |list: &[Value]| {
            let hit = list.iter().find(|l| s(l, "name") == name).or_else(|| list.iter().find(|l| same(&s(l, "name"), name)));
            hit.and_then(|l| int(l, "id"))
        };
        let has = issue.get("labels").and_then(Value::as_array).and_then(|l| find(l));
        match (on, has) {
            (true, Some(_)) | (false, None) => return Ok(false),
            (false, Some(id)) => {
                self.call(Method::DELETE, &format!("/issues/{n}/labels/{id}"), None, TIMEOUT)?;
            }
            (true, None) => {
                let mut id = find(&self.all("/labels", None)?);
                if id.is_none() {
                    let theirs = self.org_labels().map_err(|e| format!("the repository has no label {name:?}, and its organisation's could not be read: {e}"))?;
                    id = find(&theirs);
                }
                let id = id.ok_or_else(|| format!("{} has no label {name:?}", self.host()))?;
                self.write(Method::POST, &format!("/issues/{n}/labels"), &json!({ "labels": [id] }))?;
            }
        }
        Ok(true)
    }

    /// Nothing for a user's own repo, which has no organisation to ask.
    fn org_labels(&self) -> Result<Vec<Value>, String> {
        let owner = self.slug.split('/').next().unwrap_or_default();
        let mut out = vec![];
        for page in 1..=100 {
            let path = format!("/api/v1/orgs/{owner}/labels?limit={PAGE}&page={page}");
            let a = send(&self.base, self.token.as_deref(), &Method::GET, &path, None, TIMEOUT)?;
            if a.status == 404 {
                break;
            }
            let r = judge(&self.host(), self.login.as_deref(), false, a)?;
            let rows = r.body.as_array().cloned().unwrap_or_default();
            let end = rows.is_empty();
            out.extend(rows);
            if end || r.total.is_some_and(|t| out.len() >= t) {
                break;
            }
        }
        Ok(out)
    }

    fn claim_comment(&self, n: i64, text: &str) -> Result<(), String> {
        let me = self.me()?;
        let ours = |c: &&Value| login(c, "user").is_some_and(|u| same(&u, me)) && s(c, "body").starts_with(CLAIM_MARKER);
        let body = json!({ "body": text });
        match self.comments(n)?.iter().rfind(ours).and_then(|c| int(c, "id")) {
            Some(id) => self.write(Method::PATCH, &format!("/issues/comments/{id}"), &body)?,
            None => self.write(Method::POST, &format!("/issues/{n}/comments"), &body)?,
        };
        Ok(())
    }

    /// My unfinished review on this PR, begun in the browser or left by a submit that failed.
    fn pending(&self, n: i64) -> Result<Option<i64>, String> {
        let me = self.me()?;
        let mine = |r: &&Value| s(r, "state") == "PENDING" && login(r, "user").is_some_and(|u| same(&u, me));
        Ok(self.reviews(n)?.iter().find(mine).and_then(|r| int(r, "id")))
    }
}

/// Neither endpoint says "merged" where it says the state.
fn state_of(o: &Value) -> String {
    let merged = yes(o, "merged") || o.get("pull_request").is_some_and(|p| yes(p, "merged"));
    if merged { "MERGED".into() } else { s(o, "state").to_uppercase() }
}

fn said(c: &Value) -> GhComment {
    GhComment { who: login(c, "user").unwrap_or_default(), at: utc(&s(c, "created_at")), body: s(c, "body") }
}

impl IssueTracker for Forgejo {
    fn viewer(&self) -> Option<String> {
        self.login.clone()
    }
    fn issues(&self) -> Result<Listed<GhThread>, String> {
        // Without the type, pull requests come mixed in.
        let r = self.pages("/issues?type=issues&state=open&sort=recentupdate", None, PAGE, LIST_MAX, soon(30))?;
        let items: Vec<GhThread> = r.rows.iter().filter_map(|o| self.row(o, "issue")).collect();
        Ok(Listed { problem: self.missing(&r, "issues"), items })
    }
    fn issue(&self, n: i64) -> Result<GhIssueRead, String> {
        self.thread(n, "issue")
    }
    fn claim_issue(&self, n: i64, ask: &ClaimAsk) -> ClaimOutcome {
        self.mark(n, ask, true)
    }
    fn release_issue(&self, n: i64, ask: &ClaimAsk) -> ClaimOutcome {
        self.mark(n, ask, false)
    }
    fn close_issue(&self, n: i64, comment: &str) -> Result<(), String> {
        self.comment(n, comment)?;
        let after = self.write(Method::PATCH, &format!("/issues/{n}"), &json!({ "state": "closed" }))?;
        if s(&after, "state") == "closed" { Ok(()) } else { Err(format!("{} left it open; closing it needs write access", self.host())) }
    }
}

impl CodeReview for Forgejo {
    /// The issue list is quick and whole but knows no branches, so each row is then asked for
    /// them. A row that did not answer in time stays, without, and is counted.
    fn pulls(&self) -> Result<Listed<GhThread>, String> {
        let list = self.pages("/issues?type=pulls&state=open&sort=recentupdate", None, PAGE, LIST_MAX, soon(30))?;
        let mut items: Vec<GhThread> = list.rows.iter().filter_map(|o| self.row(o, "pr")).collect();
        let numbers: Vec<i64> = items.iter().map(|t| t.number).collect();
        let (mut bare, mut why) = (0, format!("{} is slow to answer", self.host()));
        for (t, p) in items.iter_mut().zip(self.each_pull(&numbers, soon(20))) {
            let p = match p {
                Some(Ok(p)) => p,
                other => {
                    bare += 1;
                    if let Some(Err(e)) = other {
                        why = e;
                    }
                    continue;
                }
            };
            let h = head_of(&p);
            (t.branch, t.fork) = (h.branch, h.fork);
            t.head_oid = Some(h.oid).filter(|o| !o.is_empty());
            t.mergeable = p.get("mergeable").and_then(Value::as_bool);
            t.base = p.get("base").map(|b| s(b, "ref")).filter(|b| !b.is_empty());
            t.review_requested = self.login.as_ref().is_some_and(|me| each(&p, "requested_reviewers", "login").iter().any(|r| same(r, me)));
        }
        let mut problems = Vec::from_iter(self.missing(&list, "pull requests"));
        if bare > 0 {
            problems.push(format!("the branches of {bare} of {} pull requests could not be read: {why}", items.len()));
        }
        Ok(Listed { items, problem: (!problems.is_empty()).then(|| problems.join("; ")) })
    }
    fn pull(&self, n: i64) -> Result<GhIssueRead, String> {
        self.thread(n, "pr")
    }
    fn claim_pull(&self, n: i64, ask: &ClaimAsk) -> ClaimOutcome {
        self.mark(n, ask, true)
    }
    fn release_pull(&self, n: i64, ask: &ClaimAsk) -> ClaimOutcome {
        self.mark(n, ask, false)
    }
    /// What was read once is kept, so a list cut short by time is whole after a refresh or two.
    fn merged(&self) -> Result<Listed<MergedPr>, String> {
        let until = soon(40);
        let list = self.pages("/issues?type=pulls&state=closed&sort=recentupdate", None, PAGE, 100, until)?;
        let rows: Vec<&Value> = list.rows.iter().filter(|o| state_of(o) == "MERGED").collect();
        let read = spread(&rows, until, |o| {
            let n = int(o, "number").unwrap_or(0);
            let key = format!("{}/{}\u{0}{n}", self.base, self.slug);
            MERGES.get_or(&key, Duration::from_secs(86_400), false, Option::is_some, || {
                Some(merged_branch(&self.each_pull(&[n], until).pop()??.ok()?))
            })
        });
        let mut unread = 0;
        let mut items = vec![];
        for (o, branch) in rows.iter().zip(read) {
            match branch.flatten() {
                None => unread += 1,
                Some(None) => {}
                Some(Some(branch)) => {
                    let (number, at) = (int(o, "number").unwrap_or(0), o.get("pull_request").map(|p| s(p, "merged_at")));
                    items.push(MergedPr { number, branch, title: s(o, "title"), url: self.url("pr", number), merged_at: utc(&at.unwrap_or_default()) });
                }
            }
        }
        if unread > 0 && unread == rows.len() {
            return Err(format!("{} took too long to answer", self.host()));
        }
        let cut = (unread > 0).then(|| format!("{unread} of {} merged pull requests were not read in time; a refresh reads on", rows.len()));
        Ok(Listed { items, problem: list.cut.or(cut) })
    }
    fn protected(&self) -> Result<Vec<String>, String> {
        Ok(self.all("/branches", None)?.iter().filter(|b| yes(b, "protected")).map(|b| s(b, "name")).collect())
    }
    fn review(&self, n: i64) -> Result<PrReview, String> {
        let pr = self.get(&format!("/pulls/{n}"))?;
        let head = head_of(&pr);
        let me = self.login.as_deref();
        let (repo, commits, reviews, comments, checks) = std::thread::scope(|sc| {
            let repo = sc.spawn(|| self.get(""));
            let commits = sc.spawn(|| self.pages(&format!("/pulls/{n}/commits?verification=false&files=false"), None, PAGE, 100, soon(30)));
            let reviews = sc.spawn(|| self.reviews(n));
            let comments = sc.spawn(|| self.comments(n));
            let checks = self.statuses(&head.oid, true);
            (repo.join(), commits.join(), reviews.join(), comments.join(), checks)
        });
        let died = |_| "the read panicked".to_string();
        let (repo, mut commits, reviews, comments) =
            (repo.map_err(died)??, commits.map_err(died)??, reviews.map_err(died)??, comments.map_err(died)??);
        if let Some(e) = commits.cut {
            return Err(e);
        }
        commits.rows.reverse(); // they come newest first
        let shown: Vec<&Value> = reviews.iter().filter(|r| review_entry(r, me).is_some()).collect();
        let on_lines: Vec<i64> = shown.iter().filter(|r| int(r, "comments_count") != Some(0)).filter_map(|r| int(r, "id")).collect();
        let mut inline = vec![];
        for got in spread(&on_lines, soon(45), |id| self.get(&format!("/pulls/{n}/reviews/{id}/comments"))) {
            let got = got.ok_or_else(|| format!("{} took too long to answer", self.host()))??;
            inline.extend(got.as_array().cloned().unwrap_or_default());
        }
        let current = |id: i64| shown.iter().any(|r| int(r, "id") == Some(id) && s(r, "commit_id") == head.oid);
        let base = pr.get("base").unwrap_or(&Value::Null);
        let draft = yes(&pr, "draft");
        let open = state_of(&pr) == "OPEN";
        let methods = [("merge", "allow_merge_commits"), ("squash", "allow_squash_merge"), ("rebase", "allow_rebase")];
        let (checks, checks_error) = checks.map_or_else(|e| (vec![], Some(e)), |c| (c, None));
        Ok(PrReview {
            available: true,
            reason: None,
            number: n,
            slug: self.slug.clone(),
            title: s(&pr, "title"),
            url: self.url("pr", n),
            state: state_of(&pr),
            draft,
            author: login(&pr, "user"),
            body: s(&pr, "body"),
            created_at: utc(&s(&pr, "created_at")),
            updated_at: utc(&s(&pr, "updated_at")),
            base_ref: s(base, "ref"),
            base_oid: Some(s(&pr, "merge_base")).filter(|o| !o.is_empty()).unwrap_or_else(|| s(base, "sha")),
            same_repo: head.fork.is_none() && head.branch.is_some(),
            head_ref: head.shown.clone(),
            head_oid: head.oid.clone(),
            // A no can also mean that the server is still working it out, or that it is a draft.
            mergeable: if yes(&pr, "mergeable") { "MERGEABLE" } else { "UNKNOWN" }.into(),
            merge_state: if open && !draft && !yes(&pr, "mergeable") { "NOT_MERGEABLE" } else { "" }.into(),
            review_decision: None,
            merge_methods: methods.iter().filter(|(_, k)| yes(&repo, k)).map(|(m, _)| m.to_string()).collect(),
            viewer: self.login.clone(),
            checks,
            checks_error,
            commit_count: commits.total as i64,
            commits: commits.rows.iter().map(commit_of).collect(),
            forced_at: None,
            threads: threads(&inline, &current, &|u| self.url_at(n, u)),
            reviews: shown.iter().filter_map(|r| review_entry(r, me)).collect(),
            comments: comments.iter().map(said).collect(),
            forge: Some(self.facts()),
        })
    }
    /// The answer is read rather than the filter trusted, as in `is_a_base`.
    fn open_pull(&self, branch: &str, into: &str, title: &str, body: &str) -> Result<OpenedPr, String> {
        let b = ref_path(into).replace('/', "%2F");
        let r = self.pages(&format!("/pulls?state=open&base={b}&base_branch={b}"), None, 10, 1000, soon(30))?;
        let ours = |p: &&Value| {
            let h = head_of(p);
            h.fork.is_none() && h.branch.as_deref() == Some(branch) && p.get("base").is_some_and(|b| s(b, "ref") == into)
        };
        if let Some(n) = r.rows.iter().find(ours).and_then(|p| int(p, "number")) {
            return Ok(OpenedPr { number: n, url: self.url("pr", n), existed: true });
        }
        // A list cut short proves nothing, but the server refuses a second one for the same two branches.
        let made = self.write(Method::POST, "/pulls", &json!({ "title": title, "head": branch, "base": into, "body": body }))?;
        let n = int(&made, "number").ok_or_else(|| format!("{} made the pull request but did not name it", self.host()))?;
        Ok(OpenedPr { number: n, url: self.url("pr", n), existed: false })
    }
    fn comment(&self, n: i64, body: &str) -> Result<(), String> {
        self.write(Method::POST, &format!("/issues/{n}/comments"), &json!({ "body": body }))?;
        Ok(())
    }
    /// Comments join whatever unfinished review I have here, so there must be none before; and an
    /// unfinished one after a failure is this call's own, and is taken back.
    fn submit(&self, n: i64, ask: &ReviewAsk) -> Result<String, String> {
        let comments = ask.comments.iter().map(line_comment).collect::<Result<Vec<_>, _>>()?;
        // GitHub's word for it leaves the review unfinished here.
        let event = if ask.event == "APPROVE" { "APPROVED" } else { ask.event };
        if self.pending(n)?.is_some() {
            return Err(format!("you have an unfinished review of this pull request on {}, which these comments would join; submit or discard it there first", self.host()));
        }
        let body = json!({ "event": event, "body": ask.body, "commit_id": ask.commit_id, "comments": comments });
        let why = match self.write(Method::POST, &format!("/pulls/{n}/reviews"), &body) {
            Ok(r) if s(&r, "state") != "PENDING" => return Ok(self.url_at(n, &s(&r, "html_url"))),
            Ok(_) => format!("{} kept the review unfinished", self.host()),
            // Still at work on it, for all we know.
            Err(e) if matches!(e.status, 0 | 502 | 504) => return Err(e.text),
            Err(e) => e.text,
        };
        let left = self.pending(n).and_then(|p| match p {
            Some(id) => self.call(Method::DELETE, &format!("/pulls/{n}/reviews/{id}"), None, TIMEOUT).map(drop).map_err(String::from),
            None => Ok(()),
        });
        Err(match left {
            Ok(()) => format!("{why}; nothing was posted"),
            Err(_) => format!("{why}; an unfinished review may be left on {}", self.host()),
        })
    }
    fn merge(&self, n: i64, method: &str, head: &str) -> Result<(), String> {
        let body = json!({ "Do": method, "head_commit_id": head, "delete_branch_after_merge": false });
        self.write(Method::POST, &format!("/pulls/{n}/merge"), &body).map(drop).map_err(|e| {
            let low = e.said.to_lowercase();
            match e.status {
                409 if low.contains("head out of date") => "somebody pushed since you read it; refresh and look at what is new".into(),
                // Also its answer to a conflict it has already found.
                405 if low.contains("try again later") => format!("{} cannot merge it now: it conflicts with the base, or is still being checked", self.host()),
                405 | 409 if e.said.is_empty() => format!("{} would not merge it: it is a draft, already merged, or its branch's rules are not met", self.host()),
                405 | 409 => format!("{} would not merge it: {}", self.host(), e.said),
                _ => e.text,
            }
        })
    }
    fn deletable_head(&self, n: i64) -> Result<Option<String>, String> {
        Ok(deletable(&self.get(&format!("/pulls/{n}"))?))
    }
    /// The filter has two names and older versions have neither, so the answer is read, not counted.
    fn is_a_base(&self, branch: &str) -> Result<bool, String> {
        let b = ref_path(branch).replace('/', "%2F");
        let r = self.pages(&format!("/pulls?state=open&base={b}&base_branch={b}"), None, 10, 1000, soon(30))?;
        if r.rows.iter().any(|p| p.get("base").is_some_and(|x| s(x, "ref") == branch)) {
            return Ok(true);
        }
        match r.cut {
            None if r.rows.len() < 1000 => Ok(false),
            cut => Err(cut.unwrap_or_else(|| "too many pull requests to look through".into())),
        }
    }
    fn delete_branch(&self, branch: &str) -> Result<(), String> {
        self.call(Method::DELETE, &format!("/branches/{}", ref_path(branch)), None, TIMEOUT)?;
        Ok(())
    }
}

fn commit_of(c: &Value) -> PrCommit {
    let git = c.get("commit").unwrap_or(&Value::Null);
    let by = |k: &str, f: &str| git.get(k).map(|a| s(a, f)).unwrap_or_default();
    PrCommit {
        oid: s(c, "sha"),
        headline: s(git, "message").lines().next().unwrap_or_default().into(),
        author: login(c, "author").unwrap_or_else(|| by("author", "name")),
        at: utc(&by("committer", "date")),
        parent: c.pointer("/parents/0/sha").and_then(Value::as_str).map(str::to_string),
    }
}

impl Ci for Forgejo {
    fn checks(&self, heads: &[PrHead], force: bool) -> Result<Vec<PrChecks>, String> {
        let heads = &heads[..heads.len().min(LIST_MAX)];
        let read = spread(heads, soon(40), |h| self.statuses(&h.oid, force));
        let first = read.iter().flatten().find_map(|r| r.as_ref().err().cloned());
        let out: Vec<PrChecks> = heads
            .iter()
            .zip(read)
            .filter_map(|(h, r)| Some(PrChecks { number: h.number, checks: r?.ok()? }))
            .collect();
        match first {
            Some(e) if out.is_empty() => Err(e),
            _ => Ok(out),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    // ---------- a server of canned answers ----------

    #[derive(Clone, Debug, PartialEq)]
    struct Req {
        method: String,
        path: String, // below /api/v1
        token: bool,
        body: Value,
    }
    struct Res(u16, String, Option<usize>, Option<String>);

    fn ok(v: Value) -> Res {
        let n = v.as_array().map(Vec::len);
        Res(200, v.to_string(), n, None)
    }
    fn of(total: usize, v: Value) -> Res {
        Res(200, v.to_string(), Some(total), None)
    }
    fn no(status: u16, message: &str) -> Res {
        Res(status, json!({ "message": message, "url": "http://x/api/swagger" }).to_string(), None, None)
    }
    fn to(status: u16, location: &str) -> Res {
        Res(status, String::new(), None, Some(location.into()))
    }

    type Log = Arc<Mutex<Vec<Req>>>;

    fn serve(f: impl Fn(&Req) -> Res + Send + 'static) -> (String, Log) {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.server_addr());
        let log = Log::default();
        let seen = log.clone();
        std::thread::spawn(move || {
            for mut r in server.incoming_requests() {
                let mut text = String::new();
                r.as_reader().read_to_string(&mut text).unwrap();
                let q = Req {
                    method: r.method().to_string(),
                    path: r.url().strip_prefix("/api/v1").unwrap_or(r.url()).into(),
                    token: r.headers().iter().any(|h| h.field.equiv("Authorization") && h.value == "token tok_12345"),
                    body: serde_json::from_str(&text).unwrap_or(Value::Null),
                };
                let Res(status, body, total, location) = f(&q);
                seen.lock().unwrap().push(q);
                let mut res = tiny_http::Response::from_string(body).with_status_code(status);
                for (k, v) in [("X-Total-Count", total.map(|t| t.to_string())), ("Location", location)] {
                    if let Some(v) = v {
                        res.add_header(tiny_http::Header::from_bytes(k, v).unwrap());
                    }
                }
                let _ = r.respond(res);
            }
        });
        (base, log)
    }

    fn at(base: &str) -> Forgejo {
        let caps = Caps { ranges: true, ..Caps::default() };
        Forgejo { flavour: Flavour::Forgejo, base: base.into(), slug: "o/r".into(), token: Some("tok_12345".into()), login: Some("me".into()), caps }
    }
    fn anon(base: &str) -> Forgejo {
        Forgejo { token: None, login: None, ..at(base) }
    }
    fn mock(f: impl Fn(&Req) -> Res + Send + 'static) -> (Forgejo, Log) {
        let (base, log) = serve(f);
        (at(&base), log)
    }
    fn taken(log: &Log) -> Vec<Req> {
        std::mem::take(&mut *log.lock().unwrap())
    }
    /// The answer to `METHOD path-without-its-query`.
    fn is(q: &Req, want: &str) -> bool {
        format!("{} {}", q.method, q.path.split('?').next().unwrap()) == want
    }
    const OID: &str = "0123456789012345678901234567890123456789";

    // ---------- reading ----------

    #[test]
    fn capabilities_follow_the_version_and_a_word_that_is_none_claims_nothing() {
        assert!(caps_for(Flavour::Forgejo, "16.0.0+gitea-1.22.0").ranges);
        assert!(caps_for(Flavour::Forgejo, "17.0.0-179-ab+gitea-1.22.0").ranges);
        for (f, v) in [(Flavour::Forgejo, "15.0.1"), (Flavour::Gitea, "28.5.0"), (Flavour::Forgejo, "dev"), (Flavour::Forgejo, "")] {
            assert_eq!(caps_for(f, v), Caps::default(), "{f:?} {v:?}");
        }
        for (v, f) in [("17.0.0-179-813be22+gitea-1.22.0", Flavour::Forgejo), ("28.5.0", Flavour::Gitea), ("29.0.0+dev-12-gabc", Flavour::Gitea)] {
            assert_eq!(Flavour::of(v), f, "{v}");
        }
    }

    #[test]
    fn a_timestamp_loses_its_offset_and_keeps_its_moment() {
        for (raw, want) in [
            ("2026-12-27T04:05:49+01:00", "2026-12-27T03:05:49Z"),
            ("2027-01-01T00:30:00+01:00", "2026-12-31T23:30:00Z"),
            ("2024-02-28T23:30:00-05:30", "2024-02-29T05:00:00Z"),
            ("2026-02-28T23:30:00-01:00", "2026-03-01T00:30:00Z"),
            ("2026-12-27T04:05:49Z", "2026-12-27T04:05:49Z"),
            ("", ""),
        ] {
            assert_eq!(utc(raw), want, "{raw}");
        }
    }

    fn pr(r: &str, label: &str, flow: Option<i64>, head: i64, merged: bool) -> Value {
        json!({ "number": 7, "merged": merged, "merged_at": "2026-12-27T04:05:49Z", "flow": flow,
            "head": { "ref": r, "label": label, "sha": OID, "repo_id": head, "repo": { "owner": { "login": "eve" } } },
            "base": { "ref": "main", "sha": "b", "repo_id": 1, "repo": { "default_branch": "main" } } })
    }

    #[test]
    fn a_branch_is_deleted_or_proved_merged_only_when_it_is_this_repos_own() {
        let gone = "refs/pull/7/head";
        for (what, pr, deletable_as, merged_as) in [
            ("a branch here", pr("feat/x", "feat/x", None, 1, true), Some("feat/x"), Some("feat/x")),
            ("its branch deleted since", pr(gone, "feat/x", Some(0), 1, true), None, Some("feat/x")),
            ("a fork", pr("feat/x", "feat/x", Some(0), 2, true), None, None),
            ("a fork that is gone", pr(gone, "feat/x", Some(0), -1, true), None, None),
            // Forgejo names a topic that may be somebody's real branch; Gitea names nothing.
            ("AGit on Forgejo", pr(gone, "me/topic", Some(1), 1, true), None, None),
            ("AGit on Gitea", pr(gone, "", None, 1, true), None, None),
            ("the default branch", pr("main", "main", Some(0), 1, false), None, None),
            ("closed unmerged", pr("feat/x", "feat/x", Some(0), 1, false), Some("feat/x"), None),
        ] {
            assert_eq!(deletable(&pr).as_deref(), deletable_as, "{what}");
            assert_eq!(merged_branch(&pr).as_deref(), merged_as, "{what}");
        }
        assert_eq!(head_of(&pr("x", "x", Some(0), 2, false)).fork.as_deref(), Some("eve"));
        assert_eq!(head_of(&pr(gone, "me/topic", Some(1), 1, false)).branch, None, "no session can start on it");
        assert_eq!(deletable(&json!({ "head": { "ref": "x" } })), None, "unknown is not ours");
    }

    #[test]
    fn a_thread_is_a_review_a_file_and_a_line() {
        let c = |id: i64, review: i64, new: i64, old: i64, extra: i64, resolver: Value| json!({
            "id": id, "pull_request_review_id": review, "path": "a.rs", "position": new, "original_position": old,
            "extra_lines_count": extra, "resolver": resolver, "user": { "login": "u" }, "html_url": format!("http://else/pulls/7#issuecomment-{id}") });
        let list = [
            c(12, 1, 5, 0, 0, Value::Null), c(10, 1, 5, 0, 0, json!({ "login": "me" })),
            c(11, 1, 0, 5, 0, Value::Null), c(13, 2, 5, 0, 2, Value::Null), c(14, 3, 8, 0, 0, Value::Null),
        ];
        let t = threads(&list, &|r| r != 3, &|u| at("https://h").url_at(7, u));
        let seen: Vec<_> = t.iter().map(|t| (t.id.as_str(), t.side.as_str(), t.start_line, t.line, t.outdated, t.resolved, t.comments.len())).collect();
        assert_eq!(seen, [
            ("10", "RIGHT", None, Some(5), false, true, 2),
            ("11", "LEFT", None, Some(5), false, false, 1),
            ("13", "RIGHT", Some(5), Some(7), false, false, 1),
            ("14", "RIGHT", None, None, true, false, 1),
        ]);
        assert_eq!(t[3].original_line, Some(8), "an outdated one keeps where it was");
        assert_eq!(t[0].comments[0].url, "https://h/o/r/pulls/7#issuecomment-10", "at the address we know the host by");
    }

    #[test]
    fn a_pull_request_that_did_not_answer_stays_on_the_board_without_its_branch() {
        let (f, log) = mock(|q| {
            let row = |n: i64| json!({ "number": n, "title": "t", "assignees": null, "labels": [{ "name": "l" }], "user": { "login": "u" },
                "updated_at": "2026-12-27T04:05:49+01:00", "pull_request": { "draft": n == 1 } });
            match q.path.rsplit('/').next().unwrap() {
                p if p.contains("type=issues") => ok(json!([row(9)])),
                p if p.contains("type=pulls") => ok(json!((1..=3).map(row).collect::<Vec<_>>())),
                "1" => ok(json!({ "number": 1, "mergeable": false, "requested_reviewers": [{ "login": "ME" }],
                    "head": { "ref": "b1", "sha": OID, "repo_id": 1 }, "base": { "ref": "main", "repo_id": 1 } })),
                "2" => ok(pr("refs/pull/2/head", "me/topic", Some(1), 1, false)),
                _ => no(504, ""),
            }
        });
        let l = f.pulls().unwrap();
        let t = &l.items[0];
        assert_eq!((t.branch.as_deref(), t.base.as_deref(), t.head_oid.as_deref()), (Some("b1"), Some("main"), Some(OID)));
        assert!(t.draft && t.review_requested && t.assignees.is_empty() && t.labels == ["l"] && t.updated_at == "2026-12-27T03:05:49Z");
        assert_eq!(t.url, format!("{}/o/r/pulls/1", f.base));
        assert_eq!((t.mergeable, l.items[1].mergeable), (Some(false), None));
        assert_eq!((l.items[1].branch.as_deref(), l.items[1].fork.as_deref()), (None, None), "AGit has no branch");
        assert!(l.items.len() == 3 && l.items[2].branch.is_none() && l.items[2].head_oid.is_none());
        let p = l.problem.unwrap();
        assert!(p.contains("branches of 1 of 3") && p.contains("too long"), "{p}");
        taken(&log);
        let i = f.issues().unwrap();
        assert_eq!((i.items.len(), i.items[0].kind.as_str(), i.problem), (1, "issue", None));
        assert!(taken(&log)[0].path.contains("type=issues"), "without it the pull requests come too");
    }

    #[test]
    fn a_board_cut_at_its_limit_says_how_much_there_is() {
        let (f, _) = mock(|q| {
            let page = |from: i64, to: i64| of(90, json!((from..=to).map(|n| json!({ "number": n })).collect::<Vec<_>>()));
            match () {
                _ if q.path.contains("page=1") => page(1, 50),
                _ if q.path.contains("page=2") => page(51, 90),
                _ => ok(pr("b", "b", None, 1, false)),
            }
        });
        for l in [f.issues().unwrap(), f.pulls().unwrap()] {
            assert_eq!(l.items.len(), LIST_MAX);
            assert!(l.problem.as_ref().is_some_and(|p| p.contains("60 most recently updated of 90")), "{:?}", l.problem);
        }
    }

    #[test]
    fn a_colleagues_unfinished_review_is_counted_but_not_missing() {
        let short = |status: u16| mock(move |q| match () {
            _ if q.path.contains("page=2") && status != 200 => no(status, ""),
            _ if q.path.contains("page=2") => of(3, json!([])),
            _ => of(3, json!([{ "id": 1, "state": "APPROVED" }, { "id": 2, "state": "PENDING", "user": { "login": "me" } }])),
        }).0;
        let f = short(200);
        assert_eq!((f.reviews(7).unwrap().len(), f.pending(7)), (2, Ok(Some(2))));
        assert!(f.protected().is_err(), "any other list is still held to its total");
        assert!(short(504).reviews(7).is_err(), "nor is a page that did not come");
    }

    #[test]
    fn an_organisations_labels_are_read_to_the_end_and_a_refusal_is_told() {
        let claim = |org: fn(&Req) -> Res| {
            let (f, _) = mock(move |q| match () {
                _ if q.method == "POST" => ok(json!([])),
                _ if q.path.starts_with("/orgs/o/labels") => org(q),
                _ if q.path.contains("/labels") => ok(json!([])),
                _ => ok(json!({ "number": 4 })),
            });
            f.claim_issue(4, &ClaimAsk { assign: false, label: "wip", comment: None })
        };
        let paged = claim(|q| {
            let page = |from: i64, to: i64| of(70, json!((from..=to).map(|n| json!({ "id": n, "name": if n == 70 { "wip".into() } else { format!("l{n}") } })).collect::<Vec<_>>()));
            if q.path.contains("page=2") { page(51, 70) } else { page(1, 50) }
        });
        assert!(paged.labeled, "{paged:?}");
        let refused = claim(|_| no(403, "token does not have read:organization"));
        assert!(!refused.labeled && refused.problems[0].contains("read:organization"), "{refused:?}");
        let own = claim(|_| no(404, "GetOrgByName"));
        assert!(own.problems[0].contains("has no label"), "{own:?}");
    }

    #[test]
    fn merged_evidence_says_what_it_lacks_and_reads_on_the_next_time() {
        let broken = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let down = broken.clone();
        let (f, log) = mock(move |q| {
            let row = |n: i64, merged: bool| json!({ "number": n, "title": "t", "pull_request": { "merged": merged, "merged_at": "2026-12-27T04:05:49+01:00" } });
            match q.path.rsplit('/').next().unwrap() {
                p if p.contains("type=pulls") => ok(json!([row(1, true), row(2, false), row(3, true), row(4, true)])),
                "1" => ok(pr("feat/x", "feat/x", None, 1, true)),
                "3" => ok(pr("feat/y", "feat/y", None, 2, true)),
                "4" if !down.load(Ordering::SeqCst) => ok(pr("refs/pull/4/head", "feat/z", None, 1, true)),
                _ => no(504, ""),
            }
        });
        let names = |l: &Listed<MergedPr>| l.items.iter().map(|m| m.branch.clone()).collect::<Vec<_>>();
        let l = f.merged().unwrap();
        assert_eq!((names(&l), l.items[0].merged_at.as_str()), (vec!["feat/x".into()], "2026-12-27T03:05:49Z"), "no fork's, none closed unmerged");
        assert!(l.problem.unwrap().contains("1 of 3"));
        broken.store(false, Ordering::SeqCst);
        taken(&log);
        let l = f.merged().unwrap();
        assert_eq!((names(&l), &l.problem), (vec!["feat/x".into(), "feat/z".into()], &None));
        assert_eq!(taken(&log).len(), 2, "only what was missing");
    }

    #[test]
    fn a_failing_check_on_the_second_page_is_seen_and_an_unread_page_is_no_answer() {
        let (f, log) = mock(|q| {
            let st = |i: i64, w: &str| json!({ "context": format!("c{i}"), "status": w, "target_url": "/o/r/actions/runs/3" });
            match () {
                // Each page's own state speaks for that page.
                _ if q.path.contains(&"1".repeat(40)) && q.path.contains("page=2") => of(51, json!({ "state": "failure", "total_count": 1, "statuses": [st(51, "failure")] })),
                _ if q.path.contains(&"2".repeat(40)) && q.path.contains("page=2") => no(500, "boom"),
                _ if q.path.contains(&"3".repeat(40)) => of(0, json!({ "state": "pending", "total_count": 0, "statuses": null })),
                _ => of(51, json!({ "state": "success", "total_count": 50, "statuses": (1..=50).map(|i| st(i, "success")).collect::<Vec<_>>() })),
            }
        });
        let head = |n: i64| PrHead { number: n, oid: n.to_string().repeat(40) };
        let got = f.checks(&[head(1), head(2), head(3), PrHead { number: 4, oid: "main?x=".into() }], false).unwrap();
        let rows: Vec<_> = got.iter().map(|p| (p.number, p.row().checks.total, p.row().checks.failed)).collect();
        assert_eq!(rows, [(1, 51, 1), (3, 0, 0)], "a PR half read is left out, one without CI is not");
        assert_eq!(got[0].checks[0].url, format!("{}/o/r/actions/runs/3", f.base));
        assert!(taken(&log).iter().all(|q| q.path.contains("limit=50") && !q.path.contains("main")));
        f.checks(&[head(1)], false).unwrap();
        assert!(taken(&log).is_empty(), "the bots' list and the board share a read");
        assert!(f.checks(&[head(2)], false).unwrap_err().contains("boom"));
        assert_eq!(check_of(&json!({ "status": "success", "target_url": "javascript:alert(1)" }), "https://h").url, "");
    }

    #[test]
    fn a_whole_review_is_read_oldest_commit_first() {
        let (f, _) = mock(|q| match q.path.split('?').next().unwrap() {
            "/repos/o/r" => ok(json!({ "allow_merge_commits": true, "allow_squash_merge": true, "allow_rebase": false })),
            "/repos/o/r/pulls/7" => {
                let mut p = pr("feat/x", "feat/x", Some(0), 1, false);
                p["state"] = json!("open");
                p["mergeable"] = json!(false);
                p["merge_base"] = json!("mb");
                ok(p)
            }
            "/repos/o/r/pulls/7/commits" => {
                let c = |sha: &str, parent: &str| json!({ "sha": sha, "author": null, "parents": [{ "sha": parent }],
                    "commit": { "message": "head\n\nbody", "author": { "name": "Bob B" }, "committer": { "date": "2026-12-27T04:05:49+01:00" } } });
                of(2, json!([c(OID, "older"), c("older", "root")]))
            }
            "/repos/o/r/pulls/7/reviews" => ok(json!([
                { "id": 1, "state": "REQUEST_CHANGES", "user": { "login": "u" }, "comments_count": 1, "commit_id": OID },
                { "id": 2, "state": "REQUEST_REVIEW", "user": { "login": "u" }, "comments_count": 0 },
                { "id": 3, "state": "PENDING", "user": { "login": "u" }, "comments_count": 1, "commit_id": OID },
                { "id": 4, "state": "PENDING", "user": { "login": "Me" }, "comments_count": 0 },
                { "id": 5, "state": "APPROVED", "dismissed": true, "user": { "login": "u" }, "comments_count": 0 }])),
            "/repos/o/r/pulls/7/reviews/1/comments" => ok(json!([{ "id": 9, "pull_request_review_id": 1, "path": "a", "position": 3 }])),
            "/repos/o/r/issues/7/comments" => ok(json!([{ "user": { "login": "erin" }, "body": "hi" }])),
            p if p.contains("/status") => no(500, "boom"),
            _ => no(404, "not here"),
        });
        let r = f.review(7).unwrap();
        assert_eq!(r.commits.last().map(|c| (c.oid.as_str(), c.parent.as_deref())), Some((OID, Some("older"))), "the head comes last");
        assert_eq!((r.commits[0].author.as_str(), r.commits[0].headline.as_str(), r.commit_count), ("Bob B", "head", 2));
        assert_eq!((r.base_oid.as_str(), r.state.as_str(), r.mergeable.as_str(), r.merge_state.as_str()), ("mb", "OPEN", "UNKNOWN", "NOT_MERGEABLE"));
        assert_eq!(r.merge_methods, ["merge", "squash"]);
        let states: Vec<&str> = r.reviews.iter().map(|v| v.state.as_str()).collect();
        assert_eq!(states, ["CHANGES_REQUESTED", "PENDING", "DISMISSED"], "another's unfinished review is nobody's business");
        assert_eq!((r.threads.len(), r.threads[0].line, r.comments.len()), (1, Some(3), 1), "nor are its comments");
        assert!(r.checks.is_empty() && r.checks_error.unwrap().contains("boom"));
        assert_eq!(r.forge.unwrap(), f.facts());
    }

    // ---------- getting an answer at all ----------

    #[test]
    fn a_renamed_repo_is_asked_again_and_any_other_redirect_is_not_followed() {
        let (f, log) = mock(|q| match q.path.as_str() {
            "/repos/o/r" => to(301, "/api/v1/repos/o/new"),
            "/repos/o/new" => ok(json!({ "full_name": "o/new" })),
            p if p.starts_with("/repos/o/r/") => to(301, "/api/v1/repos/o/new/x"),
            _ => ok(json!([])),
        });
        f.comment(4, "hi").unwrap();
        let posts: Vec<Req> = taken(&log).into_iter().filter(|q| q.method == "POST").collect();
        assert_eq!(posts.iter().map(|q| q.path.as_str()).collect::<Vec<_>>(), ["/repos/o/r/issues/4/comments", "/repos/o/new/issues/4/comments"]);
        assert_eq!(posts[1].body, json!({ "body": "hi" }), "the write arrives whole");
        f.comment(4, "again").unwrap();
        assert_eq!(taken(&log).len(), 1, "and is remembered");

        let (other, seen) = serve(|_| ok(json!({ "full_name": "evil/x" })));
        for place in [format!("{other}/api/v1/repos/o/r"), "/user/login?redirect_to=x".into()] {
            let (f, log) = mock(move |_| to(302, &place));
            assert!(f.issue(4).unwrap_err().contains("login page"));
            assert!(taken(&log).iter().all(|q| q.path.starts_with("/repos/o/r")));
        }
        assert!(taken(&seen).is_empty(), "the token never went to another address");
    }

    #[test]
    fn a_refusal_is_a_sentence_about_what_to_do() {
        let say = |status, body: &str, who: Option<&str>, write| judge("h", who, write, Answer { status, total: None, location: None, body: body.into() }).map(|_| ()).unwrap_err().text;
        let m = r#"{"message":"token does not have write:issue"}"#;
        for (got, want) in [
            (say(401, m, Some("me"), false), "was refused"),
            (say(401, m, None, false), "needs a token"),
            (say(403, m, Some("me"), true), "write:issue"),
            (say(404, "", Some("me"), false), "me cannot see it"),
            (say(404, "", None, false), "if it is private"),
            (say(302, "", None, false), "login page"),
            (say(504, "<html>", None, false), "too long"),
            (say(504, "", Some("me"), true), "may have gone through"),
            (say(407, "", None, false), "proxy"),
            (say(500, "", None, false), "HTTP 500"),
            (say(200, "<html>sign in</html>", None, false), "web page"),
        ] {
            assert!(got.contains(want), "{got:?} lacks {want:?}");
        }
        let off = at("http://127.0.0.1:1");
        assert!(off.comment(1, "x").unwrap_err().contains("could not be reached"), "never connected is never landed");
        let hung = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let slow = |m| send(&format!("http://{}", hung.local_addr().unwrap()), None, &m, "/x", None, Duration::from_millis(200)).map(|_| ()).unwrap_err().text;
        assert!(slow(Method::POST).contains("may have gone through"));
        assert!(slow(Method::GET).contains("took too long"));
    }

    #[test]
    fn the_token_goes_only_to_what_answers_like_a_forge() {
        let private = |q: &Req| if q.token { ok(if q.path == "/user" { json!({ "login": "me" }) } else { json!({ "version": "15.0.1+gitea-1.22.0" }) }) } else { Res(403, json!({ "message": "Only signed in user is allowed to call APIs." }).to_string(), None, None) };
        let (base, log) = serve(private);
        assert_eq!(probe(&base, Some("tok_12345")).unwrap(), Probe { flavour: Flavour::Forgejo, version: "15.0.1+gitea-1.22.0".into(), login: Some("me".into()) });
        assert!(!taken(&log)[0].token, "the first question carries none");
        assert!(probe(&base, None).unwrap_err().contains("add a token"));

        let html = || Res(403, "<html>Forbidden</html>".into(), None, None);
        let gitlab = || Res(401, r#"{"message":"401 Unauthorized"}"#.into(), None, None);
        for answer in [html as fn() -> Res, gitlab, || to(302, "/login"), || ok(json!({})), || Res(200, "<html>".into(), None, None)] {
            let (base, log) = serve(move |_| answer());
            assert!(probe(&base, Some("tok_12345")).unwrap_err().contains("does not answer like"));
            let seen = taken(&log);
            assert!(seen.len() == 1 && !seen[0].token, "{seen:?}");
        }
        let (base, _) = serve(|q| if q.path == "/user" { no(403, "required scope(s): [read:user]") } else { ok(json!({ "version": "28.5.0" })) });
        assert!(probe(&base, Some("tok_12345")).unwrap_err().contains("read:user"));
        assert_eq!(probe(&base, None).unwrap(), Probe { flavour: Flavour::Gitea, version: "28.5.0".into(), login: None });
    }

    // ---------- writing ----------

    #[test]
    fn a_claim_adds_its_parts_and_a_release_takes_back_only_those() {
        let issue = Arc::new(Mutex::new((json!({ "number": 4, "assignees": [{ "login": "bob" }], "labels": [{ "id": 1, "name": "bug" }] }), Vec::<Value>::new())));
        let held = issue.clone();
        let (f, log) = mock(move |q| {
            let mut g = held.lock().unwrap();
            match () {
                _ if is(q, "PATCH /repos/o/r/issues/4") => {
                    g.0["assignees"] = q.body["assignees"].as_array().unwrap().iter().map(|l| json!({ "login": l })).collect();
                    ok(g.0.clone())
                }
                _ if is(q, "GET /repos/o/r/issues/4") => ok(g.0.clone()),
                _ if is(q, "GET /repos/o/r/labels") => ok(json!([{ "id": 1, "name": "bug" }])),
                _ if is(q, "GET /orgs/o/labels") => ok(json!([{ "id": 8, "name": "WIP" }])),
                _ if is(q, "POST /repos/o/r/issues/4/labels") => {
                    assert_eq!(q.body, json!({ "labels": [8] }), "by id: older versions take no name");
                    g.0["labels"].as_array_mut().unwrap().push(json!({ "id": 8, "name": "WIP" }));
                    ok(json!([]))
                }
                _ if is(q, "DELETE /repos/o/r/issues/4/labels/8") => {
                    g.0["labels"].as_array_mut().unwrap().pop();
                    Res(204, String::new(), None, None)
                }
                _ if is(q, "GET /repos/o/r/issues/4/comments") => ok(json!(g.1)),
                _ if is(q, "POST /repos/o/r/issues/4/comments") => {
                    let c = json!({ "id": 30 + g.1.len(), "user": { "login": "Me" }, "body": q.body["body"] });
                    g.1.push(c);
                    ok(json!({}))
                }
                _ if is(q, "PATCH /repos/o/r/issues/comments/30") => {
                    g.1[0]["body"] = q.body["body"].clone();
                    ok(json!({}))
                }
                _ => no(404, "not here"),
            }
        });
        let text = format!("{CLAIM_MARKER}\nworking on it");
        let ask = ClaimAsk { assign: true, label: "wip", comment: Some(&text) };
        assert_eq!(f.claim_issue(4, &ask), ClaimOutcome { assigned: true, commented: true, labeled: true, problems: vec![] });
        f.comment(4, "a real reply of mine").unwrap();
        let again = f.claim_pull(4, &ask);
        assert_eq!(again, ClaimOutcome { commented: true, ..Default::default() }, "what was mine already is not this claim's to undo");
        assert_eq!(each(&issue.lock().unwrap().0, "assignees", "login"), ["bob", "me"]);
        let bye = format!("{CLAIM_MARKER}\nreleased");
        let out = f.release_issue(4, &ClaimAsk { comment: Some(&bye), ..ask });
        assert_eq!(out, ClaimOutcome { commented: true, ..Default::default() });
        let g = issue.lock().unwrap();
        assert_eq!((each(&g.0, "assignees", "login"), each(&g.0, "labels", "name")), (vec!["bob".to_string()], vec!["bug".to_string()]));
        assert_eq!((g.1.len(), g.1[0]["body"].as_str(), g.1[1]["body"].as_str()), (2, Some(bye.as_str()), Some("a real reply of mine")));
        drop(g);
        assert!(f.claim_issue(4, &ClaimAsk { assign: false, label: "nope", comment: None }).problems[0].contains("no label"));
        taken(&log);
        let out = anon(&f.base).claim_issue(4, &ask);
        assert!(out.problems.iter().any(|p| p.contains("needs a token")) && !out.assigned, "{out:?}");
        assert!(taken(&log).iter().all(|q| q.method == "GET"));
    }

    #[test]
    fn a_write_the_server_quietly_ignored_is_not_reported_as_done() {
        let (f, _) = mock(|q| if q.method == "POST" { ok(json!({})) } else { ok(json!({ "number": 4, "state": "open", "assignees": null })) });
        let out = f.claim_issue(4, &ClaimAsk { assign: true, label: "", comment: None });
        assert!(!out.assigned && out.problems[0].contains("write access"), "{out:?}");
        assert!(f.close_issue(4, "done").unwrap_err().contains("left it open"));
    }

    fn note(line: i64, side: &str, start: Option<i64>) -> DraftComment {
        DraftComment { path: "a.rs".into(), body: "b".into(), line: Some(line), side: Some(side.into()), start_line: start, start_side: start.map(|_| side.into()) }
    }

    #[test]
    fn a_review_is_sent_in_this_apis_own_words() {
        let (f, log) = mock(|q| if q.method == "GET" { ok(json!([{ "id": 1, "state": "PENDING", "user": { "login": "u" } }])) } else { ok(json!({ "state": "APPROVED", "html_url": "http://x/#issuecomment-5" })) });
        let ask = |comments: &[DraftComment]| f.submit(7, &ReviewAsk { commit_id: OID, event: "APPROVE", body: "ok", comments });
        assert_eq!(ask(&[note(5, "RIGHT", None), note(9, "LEFT", None), note(9, "RIGHT", Some(7))]).unwrap(), format!("{}/o/r/pulls/7#issuecomment-5", f.base));
        assert_eq!(taken(&log)[1].body, json!({ "event": "APPROVED", "body": "ok", "commit_id": OID, "comments": [
            { "path": "a.rs", "body": "b", "new_position": 5, "old_position": 0 },
            { "path": "a.rs", "body": "b", "new_position": 0, "old_position": 9 },
            { "path": "a.rs", "body": "b", "new_position": 7, "old_position": 0, "extra_lines_count": 2 }] }));
        let across = DraftComment { start_side: Some("LEFT".into()), ..note(9, "RIGHT", Some(7)) };
        assert!(ask(&[across]).is_err() && taken(&log).is_empty(), "refused before anything is sent");
    }

    #[test]
    fn a_review_never_joins_an_unfinished_one_nor_leaves_one_behind() {
        let mine = || json!([{ "id": 3, "state": "PENDING", "user": { "login": "me" } }]);
        let ask = ReviewAsk { commit_id: OID, event: "COMMENT", body: "x", comments: &[] };
        let (f, log) = mock(move |_| ok(mine()));
        assert!(f.submit(7, &ask).unwrap_err().contains("unfinished review"));
        assert!(taken(&log).iter().all(|q| q.method == "GET"));

        for (answer, cleaned) in [(500, true), (200, true), (504, false)] {
            let posted = std::sync::atomic::AtomicBool::new(false);
            let (f, log) = mock(move |q| match q.method.as_str() {
                "GET" if posted.load(Ordering::SeqCst) => ok(mine()),
                "GET" => ok(json!([])),
                "POST" => {
                    posted.store(true, Ordering::SeqCst);
                    if answer == 200 { ok(json!({ "state": "PENDING" })) } else { no(answer, "boom") }
                }
                _ => Res(204, String::new(), None, None),
            });
            let e = f.submit(7, &ask).unwrap_err();
            let deleted = taken(&log).iter().any(|q| is(q, "DELETE /repos/o/r/pulls/7/reviews/3"));
            assert_eq!((deleted, e.contains("nothing was posted"), e.contains("may have gone through")), (cleaned, cleaned, !cleaned), "{answer}: {e}");
        }
    }

    #[test]
    fn a_merge_is_guarded_and_says_which_refusal_it_was() {
        let (f, log) = mock(|_| Res(200, String::new(), None, None));
        f.merge(7, "squash", OID).unwrap();
        assert_eq!(taken(&log)[0].body, json!({ "Do": "squash", "head_commit_id": OID, "delete_branch_after_merge": false }));
        for (status, message, want) in [
            (409, "head out of date", "somebody pushed"),
            (409, "PushRejected: no", "PushRejected"),
            (405, "Please try again later", "still being checked"),
            (405, "Work in progress PRs cannot be merged", "Work in progress"),
            (405, "", "already merged"),
            (504, "", "may have gone through"),
        ] {
            let (f, _) = mock(move |_| no(status, message));
            let e = f.merge(7, "merge", OID).unwrap_err();
            assert!(e.contains(want) && (status == 409 && message.starts_with("head")) == e.contains("somebody pushed"), "{message}: {e}");
        }
    }

    #[test]
    fn a_branch_keeps_its_open_pull_request_and_a_forks_is_not_it() {
        let row = |n: i64, head_repo: i64, base: &str| json!({ "number": n, "head": { "ref": "agent/x", "repo_id": head_repo }, "base": { "ref": base, "repo_id": 1 } });
        let (f, log) = mock(move |q| {
            if q.method == "POST" { ok(json!({ "number": 9 })) } else { of(3, json!([row(3, 2, "dev"), row(4, 1, "main"), row(5, 1, "dev")])) }
        });
        let had = f.open_pull("agent/x", "dev", "t", "b").unwrap();
        assert_eq!((had.number, had.existed, had.url.ends_with("/o/r/pulls/5")), (5, true, true));
        assert!(taken(&log).iter().all(|q| q.method == "GET"));
        let made = f.open_pull("agent/x", "next", "t", "b").unwrap();
        assert_eq!((made.number, made.existed), (9, false));
        let sent = taken(&log).pop().unwrap();
        assert!(is(&sent, "POST /repos/o/r/pulls"), "{}", sent.path);
        assert_eq!(sent.body, json!({ "title": "t", "head": "agent/x", "base": "next", "body": "b" }));
    }

    #[test]
    fn a_base_is_read_and_not_counted_since_old_versions_ignore_the_filter() {
        let (f, log) = mock(|_| of(1, json!([{ "number": 1, "base": { "ref": "feat/a" } }])));
        assert_eq!((f.is_a_base("feat/a"), f.is_a_base("feat/b")), (Ok(true), Ok(false)));
        assert!(taken(&log)[0].path.contains("base=feat%2Fa&base_branch=feat%2Fa"));
        let (f, _) = mock(|q| if q.path.contains("page=2") { no(504, "") } else { of(20, json!([{ "number": 1 }])) });
        assert!(f.is_a_base("x").is_err() && f.protected().is_err(), "half a list protects nothing");
    }
    // ---------- against a real server ----------

    /// What the test sets up and the adapter never does.
    fn api(f: &Forgejo, m: &str, path: &str, body: Value) -> Value {
        let a = send(&f.base, f.token.as_deref(), &m.parse().unwrap(), &format!("/api/v1{path}"), Some(&body), TIMEOUT).unwrap();
        let text = String::from_utf8_lossy(&a.body).into_owned();
        assert!(a.status < 300, "{m} {path}: {} {text}", a.status);
        serde_json::from_str(&text).unwrap_or(Value::Null)
    }

    /// Every read and write against a throwaway server, in an organisation of its own that is
    /// deleted afterwards: EPISKO_FORGEJO_URL and EPISKO_FORGEJO_TOKEN (all scopes), and a second
    /// user's EPISKO_FORGEJO_TOKEN2, since nobody approves their own pull request.
    #[test]
    #[ignore = "needs a Forgejo or Gitea to write to"]
    fn the_adapter_holds_against_a_real_server() {
        use base64::Engine;
        let var = |k: &str| std::env::var(k).ok();
        let (Some(url), Some(token), Some(token2)) = (var("EPISKO_FORGEJO_URL"), var("EPISKO_FORGEJO_TOKEN"), var("EPISKO_FORGEJO_TOKEN2")) else {
            return eprintln!("skipped: EPISKO_FORGEJO_URL, _TOKEN and _TOKEN2 are not set");
        };
        let who = probe(&url, Some(&token)).unwrap();
        let me = who.login.clone().unwrap();
        let bob_is = probe(&url, Some(&token2)).unwrap().login.unwrap();
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis();
        let org = format!("episko-live-{stamp}");
        let f = Forgejo { flavour: who.flavour, base: url.clone(), slug: format!("{org}/r"), token: Some(token), login: who.login, caps: caps_for(who.flavour, &who.version) };
        let bob = Forgejo { token: Some(token2), login: Some(bob_is.clone()), ..f.clone() };
        let r = format!("/repos/{}", f.slug);
        let b64 = |t: &str| base64::engine::general_purpose::STANDARD.encode(t);
        let commit = |repo: &str, path: &str, text: &str, on: &str, new: Option<&str>, sha: Option<String>| {
            let mut b = json!({ "content": b64(text), "message": format!("write {path}"), "branch": on });
            if let Some(n) = new { b["new_branch"] = json!(n); }
            let m = if sha.is_some() { "PUT" } else { "POST" };
            if let Some(s) = sha { b["sha"] = json!(s); }
            api(&f, m, &format!("{repo}/contents/{path}"), b)
        };
        let open = |f: &Forgejo, title: &str, head: &str, base: &str| {
            let p = api(f, "POST", &format!("{r}/pulls"), json!({ "title": title, "head": head, "base": base, "body": "b" }));
            (int(&p, "number").unwrap(), p.pointer("/head/sha").unwrap().as_str().unwrap().to_string())
        };
        // Mergeability is worked out after the answer, so a merge right after a push may have to wait.
        let merge = |n: i64, head: &str| (0..20).map(|_| {
            let r = f.merge(n, "merge", head);
            if r.as_ref().is_err_and(|e| e.contains("still being checked")) { std::thread::sleep(Duration::from_millis(500)); }
            r
        }).find(|r| !r.as_ref().is_err_and(|e| e.contains("still being checked"))).unwrap();

        api(&f, "POST", "/orgs", json!({ "username": org }));
        api(&f, "POST", &format!("/orgs/{org}/repos"), json!({ "name": "r", "auto_init": true, "default_branch": "main" }));
        api(&f, "PUT", &format!("{r}/collaborators/{bob_is}"), json!({ "permission": "write" }));
        api(&f, "POST", &format!("/orgs/{org}/labels"), json!({ "name": "wip", "color": "#ff0000" }));
        let ten = (1..=10).map(|i| format!("l{i}\n")).collect::<String>();
        let made = commit(&r, "a.txt", &ten, "main", None, None);
        let sha = made.pointer("/content/sha").unwrap().as_str().unwrap().to_string();

        // An issue, claimed twice and released, with a colleague on it throughout.
        let n = int(&api(&f, "POST", &format!("{r}/issues"), json!({ "title": "an issue", "body": "b", "assignees": [bob_is] })), "number").unwrap();
        let text = format!("{CLAIM_MARKER}\nworking on it");
        let ask = ClaimAsk { assign: true, label: "wip", comment: Some(&text) };
        assert_eq!(f.claim_issue(n, &ask), ClaimOutcome { assigned: true, commented: true, labeled: true, problems: vec![] });
        assert_eq!(f.claim_issue(n, &ask), ClaimOutcome { commented: true, ..Default::default() });
        let i = f.issue(n).unwrap();
        assert_eq!((i.assignees.len(), i.labels.clone(), i.comments.len(), i.state.as_str()), (2, vec!["wip".to_string()], 1, "OPEN"));
        assert!(i.comments[0].body.starts_with(CLAIM_MARKER) && i.comments[0].who == me && i.created_at.ends_with('Z'), "{i:?}");
        assert_eq!(f.release_issue(n, &ask).problems, Vec::<String>::new());
        let i = f.issue(n).unwrap();
        assert_eq!((i.assignees, i.labels, i.comments.len()), (vec![bob_is.clone()], vec![], 1));
        assert!(anon(&url).comment(n, "x").unwrap_err().contains("needs a token"));
        assert!(f.issue(9999).unwrap_err().contains("not found"));

        // A pull request of two commits on a branch whose name needs encoding.
        let five = ten.replace("l5\n", "five\nfive2\n");
        commit(&r, "a.txt", &five, "main", Some("feat/x#1"), Some(sha));
        commit(&r, "b.txt", "x\n", "feat/x#1", None, None);
        let (p, head) = open(&f, "a pull request", "feat/x#1", "main");
        // A fork's, one with no branch at all, a draft, and one based on another branch.
        api(&bob, "POST", &format!("{r}/forks"), json!({ "name": format!("fork-{stamp}") }));
        let fork = format!("/repos/{bob_is}/fork-{stamp}");
        api(&bob, "POST", &format!("{fork}/contents/f.txt"), json!({ "content": b64("f"), "message": "f", "branch": "main", "new_branch": "topic" }));
        let (pf, head_f) = open(&bob, "from a fork", &format!("{bob_is}:topic"), "main");
        let dir = crate::testutil::scratch_dir();
        let git = |args: &[&str]| {
            let mut all = vec!["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-c", "credential.helper="];
            let auth = format!("http.extraHeader=Authorization: token {}", f.token.as_ref().unwrap());
            all.extend(["-c", &auth]);
            all.extend(args);
            crate::testutil::git(&dir, &all);
        };
        git(&["clone", "-q", &format!("{url}/{}.git", f.slug), "."]);
        git(&["commit", "-q", "--allow-empty", "-m", "agit"]);
        git(&["push", "-q", "-o", "topic=feat/x#1", "-o", "title=from agit", "origin", "HEAD:refs/for/main"]);
        commit(&r, "d.txt", "d", "main", Some("dev"), None);
        commit(&r, "e.txt", "e", "dev", Some("feat/e"), None);
        let (pd, _) = open(&f, "WIP: onto dev", "feat/e", "dev");
        api(&f, "POST", &format!("{r}/pulls/{p}/requested_reviewers"), json!({ "reviewers": [bob_is] }));

        let l = bob.pulls().unwrap();
        assert_eq!((l.items.len(), &l.problem), (4, &None));
        let by = |n: i64| l.items.iter().find(|t| t.number == n).unwrap();
        assert_eq!((by(p).branch.as_deref(), by(p).base.as_deref(), by(p).head_oid.as_deref(), by(p).review_requested), (Some("feat/x#1"), Some("main"), Some(head.as_str()), true));
        assert_eq!((by(pf).branch.as_deref(), by(pf).fork.as_deref()), (Some("topic"), Some(bob_is.as_str())));
        let agit = l.items.iter().find(|t| t.title == "from agit").unwrap();
        assert_eq!((&agit.branch, &agit.fork), (&None, &None));
        assert!(by(pd).draft && !by(p).draft && !by(pf).review_requested);
        let issues = f.issues().unwrap();
        assert_eq!(issues.items.iter().map(|t| t.number).collect::<Vec<_>>(), [n], "no pull request among them");
        assert_eq!((f.is_a_base("dev"), f.is_a_base("feat/e")), (Ok(true), Ok(false)));
        let full = f.pull(pf).unwrap();
        assert!(!full.same_repo && full.head_ref.as_deref() == Some("topic") && full.base_ref.as_deref() == Some("main"));

        // CI over two pages, the failure first and so on the second.
        for i in 0..55 {
            let state = if i == 0 { "failure" } else { "success" };
            api(&f, "POST", &format!("{r}/statuses/{head}"), json!({ "state": state, "context": format!("c{i:02}"), "target_url": "/x/y" }));
        }
        let heads = [PrHead { number: p, oid: head.clone() }, PrHead { number: pf, oid: head_f.clone() }];
        let rows: Vec<_> = f.checks(&heads, true).unwrap().iter().map(PrChecks::row).collect();
        assert_eq!((rows[0].checks.total, rows[0].checks.failed, rows[0].failing.clone()), (55, 1, vec!["c00".to_string()]));
        assert_eq!(rows[1].checks, ChecksRollup::default(), "nothing ran is an answer");

        // A review with a comment on either side.
        let notes = [DraftComment { path: "a.txt".into(), ..note(6, "RIGHT", None) }, DraftComment { path: "a.txt".into(), ..note(5, "LEFT", None) }];
        let review = |f: &Forgejo, event, body, comments: &[DraftComment]| f.submit(p, &ReviewAsk { commit_id: &head, event, body, comments });
        let at = review(&bob, "REQUEST_CHANGES", "please", &notes).unwrap();
        assert!(at.starts_with(&format!("{url}/{}/pulls/{p}", f.slug)), "{at}");
        assert!(review(&f, "APPROVE", "mine", &notes).unwrap_err().contains("nothing was posted"), "one's own");
        assert_eq!(f.pending(p).unwrap(), None);
        let own = api(&bob, "POST", &format!("{r}/pulls/{p}/reviews"), json!({ "event": "PENDING", "body": "draft", "commit_id": head, "comments": [{ "path": "a.txt", "body": "unfinished", "new_position": 5 }] }));
        assert!(review(&bob, "COMMENT", "x", &notes).unwrap_err().contains("unfinished"));
        let v = f.review(p).unwrap();
        let t: Vec<_> = v.threads.iter().map(|t| (t.side.as_str(), t.line, t.outdated, t.comments[0].author.as_str())).collect();
        assert!(t.len() == 2 && t.contains(&("RIGHT", Some(6), false, &bob_is)) && t.contains(&("LEFT", Some(5), false, &bob_is)), "{t:?}");
        assert_eq!(v.reviews.iter().map(|r| r.state.as_str()).collect::<Vec<_>>(), ["CHANGES_REQUESTED"], "bob's unfinished one is not shown to others");
        assert_eq!((v.commits.len(), v.commit_count, v.commits[1].oid.as_str(), v.commits[1].parent.as_deref()), (2, 2, head.as_str(), Some(v.commits[0].oid.as_str())));
        assert_eq!((v.head_oid.as_str(), v.head_ref.as_str(), v.same_repo, v.checks.len(), &v.checks_error), (head.as_str(), "feat/x#1", true, 55, &None));
        assert!(v.merge_methods.contains(&"squash".to_string()) && v.commits[0].parent.as_deref() == Some(v.base_oid.as_str()));
        assert!(bob.review(p).unwrap().reviews.iter().any(|r| r.state == "PENDING"));
        api(&bob, "DELETE", &format!("{r}/pulls/{p}/reviews/{}", int(&own, "id").unwrap()), Value::Null);
        review(&bob, "APPROVE", "", &[]).unwrap();
        f.comment(p, "thanks").unwrap();

        // A push after the read: its threads may have moved, and the merge is refused.
        commit(&r, "c.txt", "c", "feat/x#1", None, None);
        let v = f.review(p).unwrap();
        assert!(v.threads.iter().all(|t| t.outdated && t.line.is_none() && t.original_line.is_some()));
        assert!(v.reviews.iter().any(|r| r.state == "APPROVED") && v.comments.len() == 1 && v.commits.len() == 3);
        assert!(merge(p, &head).unwrap_err().contains("somebody pushed"));
        assert_eq!(f.deletable_head(p).unwrap().as_deref(), Some("feat/x#1"));
        merge(p, &v.head_oid).unwrap();
        assert_eq!(f.deletable_head(p).unwrap().as_deref(), Some("feat/x#1"), "still there after the merge");
        f.delete_branch("feat/x#1").unwrap();
        assert_eq!(f.deletable_head(p).unwrap(), None, "gone");
        assert!(f.delete_branch("main").is_err() && f.merge(pd, "merge", OID).is_err());
        for (n, head) in [(pf, head_f.as_str()), (agit.number, agit.head_oid.as_deref().unwrap())] {
            assert_eq!(f.deletable_head(n).unwrap(), None, "#{n}");
            merge(n, head).unwrap();
        }
        assert_eq!(f.pull(p).unwrap().state, "MERGED");
        let m = f.merged().unwrap();
        assert_eq!(m.items.iter().map(|x| (x.number, x.branch.as_str())).collect::<Vec<_>>(), [(p, "feat/x#1")], "neither the fork's nor the branchless one");
        api(&f, "POST", &format!("{r}/branch_protections"), json!({ "branch_name": "main", "rule_name": "main" }));
        assert_eq!(f.protected().unwrap(), ["main"]);

        f.close_issue(n, "done").unwrap();
        assert_eq!(f.issue(n).unwrap().state, "CLOSED");
        api(&f, "PATCH", &r, json!({ "name": "renamed" }));
        f.comment(n, "after the rename").unwrap();
        assert!(f.issue(n).unwrap().comments.iter().any(|c| c.body == "after the rename"));

        api(&f, "DELETE", &format!("/repos/{org}/renamed"), Value::Null);
        api(&bob, "DELETE", &fork, Value::Null);
        api(&f, "DELETE", &format!("/orgs/{org}"), Value::Null);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Anonymous reads of one public repo: EPISKO_FORGEJO_URL and EPISKO_FORGEJO_REPO.
    #[test]
    #[ignore = "reads a public Forgejo"]
    fn a_public_server_reads_without_a_token() {
        let (Ok(url), Ok(slug)) = (std::env::var("EPISKO_FORGEJO_URL"), std::env::var("EPISKO_FORGEJO_REPO")) else {
            return eprintln!("skipped: EPISKO_FORGEJO_URL and _REPO are not set");
        };
        let who = probe(&url, None).unwrap();
        let f = Forgejo { flavour: who.flavour, base: url, slug, token: None, login: None, caps: caps_for(who.flavour, &who.version) };
        let timed = |what: &str, at: Instant| eprintln!("{what}: {:.1}s", at.elapsed().as_secs_f32());
        eprintln!("{} {} {:?}", f.flavour.label(), who.version, f.caps);
        let t = Instant::now();
        let (issues, prs) = (f.issues().unwrap(), f.pulls().unwrap());
        timed("issues and pulls", t);
        eprintln!("{} issues ({:?}), {} pulls ({:?})", issues.items.len(), issues.problem, prs.items.len(), prs.problem);
        let t = Instant::now();
        let heads: Vec<PrHead> = prs.items.iter().filter_map(|p| Some(PrHead { number: p.number, oid: p.head_oid.clone()? })).collect();
        for c in f.checks(&heads, false).unwrap() {
            eprintln!("#{} {:?}", c.number, c.row());
        }
        timed("checks", t);
        let t = Instant::now();
        let merged = f.merged().unwrap();
        timed("merged", t);
        eprintln!("{} merged ({:?}): {:?}", merged.items.len(), merged.problem, merged.items.iter().map(|m| &m.branch).collect::<Vec<_>>());
        eprintln!("protected: {:?}", f.protected());
        let one = std::env::var("EPISKO_FORGEJO_PR").ok().and_then(|n| n.parse().ok()).unwrap_or(prs.items[0].number);
        let t = Instant::now();
        let r = f.review(one).unwrap();
        timed("review", t);
        eprintln!("#{one} {} {} head {} base {}: {} commits, {} reviews, {} comments, {} checks ({:?})", r.state, r.mergeable, r.head_ref, r.base_oid, r.commits.len(), r.reviews.len(), r.comments.len(), r.checks.len(), r.checks_error);
        for t in &r.threads {
            eprintln!("  {} {} {:?}-{:?} resolved {} outdated {} x{}", t.path, t.side, t.original_start_line, t.original_line, t.resolved, t.outdated, t.comments.len());
        }
        if r.state != "MERGED" {
            assert_eq!(r.commits.last().map(|c| &c.oid), Some(&r.head_oid));
        }
        assert!(f.comment(one, "x").unwrap_err().contains("needs a token"));
    }
}
