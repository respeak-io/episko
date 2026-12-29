// Which code host a project is on. The hosts the user configured and their tokens live here,
// and only a repo whose `origin` matches one of them is ever sent to it; the rest go to `gh`.
// No file inside a repo can name a host, so none can send a token anywhere (docs/forges.md).

use std::collections::HashMap;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use reqwest::Url;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

use crate::codehost::{bump_epoch, Forge, ForgeFacts};
use crate::forgejo::{self, caps_for, host_of, is_slug, probe, Flavour, Forgejo};
use crate::git::{git_cmd, parse_remote, repo_root_of, ssh_hostname};
use crate::platform::SecretSlot;
use crate::{github_pr, proxy};

const FILE: &str = "forges.json";

/// One entry of forges.json. The token is sealed on its own, and is there exactly when `login` is.
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq)]
struct Host {
    web_url: String,
    #[serde(default)]
    ssh_hosts: Vec<String>, // `host` or `host:port`, where ssh does not use the web's name
    flavour: Flavour,
    version: String,
    #[serde(default)]
    login: Option<String>,
}

struct Store {
    dir: Option<PathBuf>, // None until `init`: nothing is configured and nothing can be saved
    hosts: Result<Vec<Host>, String>, // Err: the file is there and cannot be read
}

static STORE: Mutex<Store> = Mutex::new(Store { dir: None, hosts: Ok(vec![]) });

fn held<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Loads the configured hosts.
pub(crate) fn init(app: &AppHandle) {
    let Ok(dir) = app.path().app_config_dir() else { return };
    let hosts = read(&dir);
    match &hosts {
        Ok(h) => changed(h),
        Err(e) => log::error!("code hosts: {e}"),
    }
    *held(&STORE) = Store { dir: Some(dir), hosts };
}

/// Every answer read so far may now be another host's.
fn changed(hosts: &[Host]) {
    proxy::set_probe_targets(hosts.iter().map(|h| h.web_url.clone()).collect());
    bump_epoch();
}

fn read(dir: &Path) -> Result<Vec<Host>, String> {
    let path = dir.join(FILE);
    let text = match std::fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(format!("{FILE} cannot be read: {e}")),
    };
    let hosts: Vec<Host> = serde_json::from_str(&text).map_err(|e| format!("{FILE} cannot be read: {e}"))?;
    // Hand-edited or not, an address here is one that saving would have taken.
    Ok(hosts.into_iter().filter(|h| clean_web_url(&h.web_url, true).as_ref() == Ok(&h.web_url)).collect())
}

/// Over what is on disk rather than in memory, since a preview build shares the file.
fn change(f: impl FnOnce(&mut Vec<Host>)) -> Result<(), String> {
    let mut store = held(&STORE);
    let dir = store.dir.clone().ok_or("no folder to keep the code hosts in")?;
    let mut hosts = read(&dir)?;
    f(&mut hosts);
    write(&dir, &hosts).map_err(|e| format!("could not save the code hosts: {e}"))?;
    changed(&hosts);
    store.hosts = Ok(hosts);
    Ok(())
}

fn write(dir: &Path, hosts: &[Host]) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let tmp = dir.join(format!("{FILE}.tmp"));
    std::fs::write(&tmp, serde_json::to_vec_pretty(hosts)?)?;
    std::fs::rename(tmp, dir.join(FILE))
}

// ---------- the tokens ----------

/// Read once per run: on macOS each read starts a program and may ask the user.
static TOKENS: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

/// A slot is named by the address itself, so a token follows no edit of it.
fn with_slot<R>(dir: &Path, web_url: &str, f: impl FnOnce(&SecretSlot) -> R) -> R {
    let id: String = Sha256::digest(web_url).iter().take(16).map(|b| format!("{b:02x}")).collect();
    f(&SecretSlot { dir: &dir.join("forges"), file: &id, service: "episko-forge-token", account: &id })
}

fn token_of(h: &Host) -> Result<Option<String>, String> {
    if h.login.is_none() {
        return Ok(None);
    }
    let dir = held(&STORE).dir.clone().unwrap_or_default();
    let mut known = held(&TOKENS);
    let known = known.get_or_insert_default();
    if let Some(t) = known.get(&h.web_url) {
        return Ok(Some(t.clone()));
    }
    // Never on without it: a private repo would read as one that does not exist.
    let t = with_slot(&dir, &h.web_url, secrets::open).ok_or_else(|| {
        format!("the token for {} could not be read; save it again in Settings › Code hosts", host_of(&h.web_url))
    })?;
    known.insert(h.web_url.clone(), t.clone());
    Ok(Some(t))
}

fn token_shape(t: &str) -> Result<(), String> {
    if (8..=255).contains(&t.len()) && t.bytes().all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b)) {
        return Ok(());
    }
    Err("that is not an access token: those are letters and digits only, and are made in the host's own settings under Applications".into())
}

#[cfg(not(test))]
mod secrets {
    pub(super) use crate::platform::{drop_secret as forget, open_secret as open, seal_secret as seal};
}

/// A test never writes to the login keychain of whoever runs it.
#[cfg(test)]
mod secrets {
    use super::{held, HashMap, Mutex, SecretSlot};
    static KEPT: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

    pub(super) fn seal(s: &SecretSlot, value: &str) -> Result<(), String> {
        held(&KEPT).get_or_insert_default().insert(s.account.into(), value.into());
        Ok(())
    }
    pub(super) fn open(s: &SecretSlot) -> Option<String> {
        held(&KEPT).as_ref()?.get(s.account).cloned()
    }
    pub(super) fn forget(s: &SecretSlot) {
        held(&KEPT).get_or_insert_default().remove(s.account);
    }
}

// ---------- which host a project is on ----------

/// A remote's host, port if it names one, and path; `web` when it is an http(s) one.
struct Remote {
    web: Option<Url>,
    host: String,
    port: Option<u16>,
    path: String,
}

/// `git::split_remote` drops the port and all but two path segments, which tell hosts apart here.
fn parse(url: &str) -> Option<Remote> {
    let url = url.trim();
    if url.contains("://") {
        let u = Url::parse(url).ok()?;
        let web = matches!(u.scheme(), "http" | "https");
        if !web && !matches!(u.scheme(), "ssh" | "git+ssh" | "ssh+git") {
            return None;
        }
        let host = u.host_str()?.to_ascii_lowercase();
        return Some(Remote { host, port: u.port(), path: u.path().into(), web: web.then_some(u) });
    }
    let (at, path) = url.split_once(':')?;
    let host = at.rsplit('@').next()?.to_ascii_lowercase();
    // A drive letter is no host, nor is a path with a colon in it.
    (host.len() > 1 && !at.contains('/')).then(|| Remote { web: None, host, port: None, path: path.into() })
}

/// `owner/repo` below `prefix`, and nothing deeper.
fn slug_in(path: &str, prefix: &str) -> Option<String> {
    let path = path.trim_start_matches('/').strip_prefix(prefix.trim_matches('/'))?;
    if !prefix.trim_matches('/').is_empty() && !path.starts_with('/') {
        return None;
    }
    let path = path.trim_matches('/');
    let slug = path.strip_suffix(".git").unwrap_or(path);
    is_slug(slug).then(|| slug.to_string())
}

/// Which of `hosts` a remote is on, and its repo there. `resolve` is what ssh makes of an alias.
/// An ssh address carries neither the web port nor a path, so two hosts can fit it: an error.
fn match_remote(url: &str, hosts: &[Host], resolve: impl Fn(&str) -> Option<String>) -> Result<Option<(usize, String)>, String> {
    let Some(r) = parse(url) else { return Ok(None) };
    let bases = || hosts.iter().enumerate().filter_map(|(i, h)| Some((i, h, Url::parse(&h.web_url).ok()?)));
    if let Some(u) = &r.web {
        // http and https on their own ports are one site; any other port is a site of its own.
        let fits = |b: &Url| b.host_str() == Some(&r.host) && (b.port_or_known_default() == u.port_or_known_default() || b.port().is_none() && r.port.is_none());
        let hits = bases().filter(|(_, _, b)| fits(b)).filter_map(|(i, _, b)| Some((b.path().len(), i, slug_in(&r.path, b.path())?)));
        return Ok(hits.max_by_key(|(len, ..)| *len).map(|(_, i, slug)| (i, slug)));
    }
    let Some(slug) = slug_in(&r.path, "") else { return Ok(None) };
    let on = |name: &str| {
        // A port the user wrote down settles it; one that contradicts rules the entry out.
        let (mut exact, mut loose) = (vec![], vec![]);
        for (i, h, b) in bases() {
            let ports: Vec<Option<u16>> = h.ssh_hosts.iter().filter_map(|e| split_port(e)).filter(|(n, _)| *n == name).map(|(_, p)| p).collect();
            if ports.contains(&r.port.or(Some(22))) {
                exact.push(i);
            } else if ports.iter().any(|p| p.is_none() || r.port.is_none()) || ports.is_empty() && b.host_str() == Some(name) {
                loose.push(i);
            }
        }
        if exact.is_empty() { loose } else { exact }
    };
    let mut hits = on(&r.host);
    if hits.is_empty() {
        hits = resolve(&r.host).map(|h| on(&h)).unwrap_or_default();
    }
    match hits[..] {
        [] => Ok(None),
        [i] => Ok(Some((i, slug))),
        _ => Err(format!(
            "{} could be {}; in Settings › Code hosts, give the right one its ssh address with the port (22 if the remote names none)",
            r.host, hits.iter().map(|i| hosts[*i].web_url.as_str()).collect::<Vec<_>>().join(" or ")
        )),
    }
}

fn split_port(entry: &str) -> Option<(&str, Option<u16>)> {
    match entry.rsplit_once(':') {
        Some((h, p)) if !h.ends_with(':') && (!h.contains(':') || h.ends_with(']')) => Some((h, Some(p.parse().ok().filter(|p| *p > 0)?))),
        _ => Some((entry, None)),
    }
}

fn origin_of(root: &str) -> Option<String> {
    // `remote get-url` rather than reading .git/config: worktrees, submodules and includeIf.
    let out = git_cmd(root, &["remote", "get-url", "origin"]).output().ok().filter(|o| o.status.success())?;
    Some(String::from_utf8_lossy(&out.stdout).trim().to_string()).filter(|s| !s.is_empty())
}

/// The configured hosts. A file that could not be read is tried again, since it is mended by hand.
fn hosts() -> Result<Vec<Host>, String> {
    let mut store = held(&STORE);
    if let (Err(_), Some(dir)) = (&store.hosts, &store.dir) {
        let again = read(dir);
        if let Ok(h) = &again {
            changed(h);
        }
        store.hosts = again;
    }
    store.hosts.clone()
}

/// The provider for the repo at `root`. `account` is the gh login the project is pinned to; a
/// configured host has one login and ignores it. An error is a sentence for the UI.
pub(crate) fn forge_for(root: &str, account: Option<&str>) -> Result<Forge, String> {
    match hosts() {
        Ok(h) => forge_among(&h, root, account),
        Err(e) => forge_without(e, root, account),
    }
}

/// With the hosts unreadable only a repo on github.com is known not to be on one of them.
fn forge_without(why: String, root: &str, account: Option<&str>) -> Result<Forge, String> {
    let github = origin_of(root).is_none_or(|url| parse_remote(&url).1.is_some());
    if github { Ok(github_pr::forge(root, account)) } else { Err(why) }
}

fn forge_among(hosts: &[Host], root: &str, account: Option<&str>) -> Result<Forge, String> {
    let found = match hosts {
        [] => None, // nothing to match, so not even git is asked
        _ => origin_of(root).map_or(Ok(None), |url| match_remote(&url, hosts, ssh_hostname))?,
    };
    match found {
        None => Ok(github_pr::forge(root, account)),
        Some((i, slug)) => Ok(forgejo::forge(client(&hosts[i], slug, token_of(&hosts[i])?))),
    }
}

fn client(h: &Host, slug: String, token: Option<String>) -> Forgejo {
    Forgejo { flavour: h.flavour, base: h.web_url.clone(), slug, token, login: h.login.clone(), caps: caps_for(h.flavour, &h.version) }
}

// ---------- the configured hosts ----------

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub(crate) struct HostInfo {
    pub web_url: String, // the host's identity everywhere else; no trailing slash
    pub ssh_hosts: Vec<String>,
    pub label: String, // "Forgejo" | "Gitea"
    pub version: String,
    pub login: Option<String>, // who the token belongs to
    pub has_token: bool,       // never the token itself
}

impl From<&Host> for HostInfo {
    fn from(h: &Host) -> Self {
        HostInfo {
            web_url: h.web_url.clone(),
            ssh_hosts: h.ssh_hosts.clone(),
            label: h.flavour.label().into(),
            version: h.version.clone(),
            login: h.login.clone(),
            has_token: h.login.is_some(),
        }
    }
}

fn is_github(host: &str) -> bool {
    host == "github.com" || host.ends_with(".github.com")
}

/// A name or address that never leaves the local network.
fn is_private(u: &Url) -> bool {
    let host = u.host_str().unwrap_or("").trim_matches(['[', ']']);
    match host.parse::<IpAddr>() {
        Ok(IpAddr::V4(a)) => a.is_loopback() || a.is_private() || a.is_link_local(),
        Ok(IpAddr::V6(a)) => a.is_loopback() || a.segments()[0] & 0xfe00 == 0xfc00 || a.segments()[0] & 0xffc0 == 0xfe80,
        Err(_) => host == "localhost" || [".localhost", ".local", ".lan", ".internal"].iter().any(|s| host.ends_with(s)),
    }
}

/// The address as typed or pasted, down to the one spelling it is stored and matched by.
fn clean_web_url(raw: &str, allow_http: bool) -> Result<String, String> {
    let raw = raw.trim();
    let full = if raw.contains("://") { raw.to_string() } else { format!("https://{raw}") };
    let bad = || "write the address as in the browser, like https://git.example.org".to_string();
    let mut u = Url::parse(&full).map_err(|_| bad())?;
    let host = u.host_str().unwrap_or("").trim_end_matches('.').to_string();
    if !matches!(u.scheme(), "http" | "https") || host.is_empty() || u.query().is_some() || u.fragment().is_some() {
        return Err(bad());
    }
    if !u.username().is_empty() || u.password().is_some() {
        return Err("leave the login out of the address; the token has its own field".into());
    }
    if is_github(&host) {
        return Err("GitHub is built in and uses the gh command line tool; there is nothing to add for it".into());
    }
    if u.scheme() == "http" && !is_private(&u) {
        return Err(format!("{host} is only taken over https://: over http:// anybody on the way could read the token"));
    }
    if u.scheme() == "http" && !allow_http {
        return Err("over http:// the token travels unencrypted, so that needs your explicit yes".into());
    }
    u.set_host(Some(&host)).map_err(|_| bad())?;
    let s = u.as_str().trim_end_matches('/');
    Ok(s.strip_suffix("/api/v1").unwrap_or(s).trim_end_matches('/').to_string())
}

fn clean_ssh_hosts(raw: Vec<String>) -> Result<Vec<String>, String> {
    let mut out: Vec<String> = vec![];
    for e in raw {
        let e = e.trim().trim_start_matches("ssh://").trim_end_matches('/').to_ascii_lowercase();
        let e = e.rsplit('@').next().unwrap_or_default();
        if e.is_empty() {
            continue;
        }
        let name = split_port(e).map(|(h, _)| h).unwrap_or_default();
        if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || ".-_:[]".contains(c)) {
            return Err(format!("{e} is not an ssh host; write it as host or host:port"));
        }
        // Or every GitHub repo cloned over ssh would be looked for there.
        if is_github(name) {
            return Err("github.com cannot be another host's ssh address".into());
        }
        if !out.iter().any(|x| x == e) {
            out.push(e.into());
        }
    }
    Ok(out)
}

#[tauri::command(async)]
pub(crate) fn forge_hosts() -> Result<Vec<HostInfo>, String> {
    Ok(hosts()?.iter().map(HostInfo::from).collect())
}

/// `reqwest::blocking` may not run on an async worker, where a plain `(async)` command would.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| format!("task failed: {e}"))?
}

/// Add or change one. `token`: absent keeps the stored one, empty removes it. `allow_http` is
/// the user's yes to an unencrypted private address, asked in the UI.
#[tauri::command]
pub(crate) async fn forge_host_save(
    web_url: String, ssh_hosts: Vec<String>, token: Option<String>, allow_http: bool,
) -> Result<HostInfo, String> {
    blocking(move || save(&web_url, ssh_hosts, token.as_deref(), allow_http)).await
}

/// Ask a configured host again for its version and login, and store what it said.
#[tauri::command]
pub(crate) async fn forge_host_check(web_url: String) -> Result<HostInfo, String> {
    blocking(move || {
        let h = hosts()?.into_iter().find(|h| h.web_url == web_url).ok_or("no such code host")?;
        save(&web_url, h.ssh_hosts, None, true)
    })
    .await
}

#[tauri::command]
pub(crate) async fn forge_host_forget(web_url: String) -> Result<(), String> {
    blocking(move || {
        let dir = held(&STORE).dir.clone().ok_or("no code hosts here")?;
        change(|hosts| hosts.retain(|h| h.web_url != web_url))?;
        with_slot(&dir, &web_url, secrets::forget);
        held(&TOKENS).get_or_insert_default().remove(&web_url);
        Ok(())
    })
    .await
}

/// Nothing is stored before the host has answered, so what is stored has worked once.
fn save(web_url: &str, ssh_hosts: Vec<String>, token: Option<&str>, allow_http: bool) -> Result<HostInfo, String> {
    let web_url = clean_web_url(web_url, allow_http)?;
    let ssh_hosts = clean_ssh_hosts(ssh_hosts)?;
    let dir = held(&STORE).dir.clone().ok_or("no folder to keep the code hosts in")?;
    let old = hosts()?.into_iter().find(|h| h.web_url == web_url);
    let given = token.map(str::trim);
    let token = match given {
        Some("") => None,
        Some(t) => token_shape(t).map(|()| Some(t.to_string()))?,
        None => old.as_ref().map(token_of).transpose()?.flatten(),
    };
    let p = probe(&web_url, token.as_deref())?;
    let host = Host { web_url: web_url.clone(), ssh_hosts, flavour: p.flavour, version: p.version, login: p.login };
    if given.is_some() {
        match &token {
            Some(t) => with_slot(&dir, &web_url, |s| secrets::seal(s, t))?,
            None => with_slot(&dir, &web_url, secrets::forget),
        }
    }
    {
        let mut known = held(&TOKENS);
        let known = known.get_or_insert_default();
        known.remove(&web_url);
        known.extend(token.map(|t| (web_url.clone(), t)));
    }
    let info = HostInfo::from(&host);
    change(|hosts| match hosts.iter_mut().find(|h| h.web_url == web_url) {
        Some(h) => *h = host,
        None => hosts.push(host),
    })?;
    Ok(info)
}

// ---------- what a folder is ----------

/// What the dashboard needs before it renders anything, in one call, since it decides
/// which cards exist: a code host unlocks issues and PRs, git unlocks the commit
/// half and everything shared; neither gates sessions, spend or tasks (docs/dashboard.md).
#[derive(serde::Serialize, Debug, PartialEq, Default)]
pub(crate) struct ProjectFacts {
    pub is_repo: bool,
    pub root: Option<String>,   // the repo's main checkout; None when the folder is not a repo
    pub origin: Option<String>, // `origin`'s URL verbatim; None for a repo with no remote
    pub host: Option<String>,   // as the remote spells it, lowercased; an ssh alias included
    /// `owner/repo`, only on a host Episko can talk to: GitHub (an ssh alias that resolves to
    /// it counts, see `git::parse_remote`) or one the user configured.
    pub slug: Option<String>,
    pub forge: Option<ForgeFacts>, // set exactly when `slug` is
    pub problem: Option<String>,   // why no host was chosen, where that is not simply that none is set up
}

/// The one probe the dashboard makes before deciding what it can show.
#[tauri::command(async)]
pub(crate) fn project_facts(dir: String) -> ProjectFacts {
    facts_among(hosts(), &dir)
}

fn facts_among(hosts: Result<Vec<Host>, String>, dir: &str) -> ProjectFacts {
    let Some(root) = repo_root_of(dir) else {
        return ProjectFacts::default();
    };
    let origin = origin_of(&root);
    let (host, slug) = origin.as_deref().map_or((None, None), parse_remote);
    let ours = origin.as_deref().map_or(Ok(None), |url| {
        let hosts = hosts?;
        Ok(match_remote(url, &hosts, ssh_hostname)?.map(|(i, slug)| client(&hosts[i], slug, None).facts()))
    });
    let (ours, problem) = ours.map_or_else(|e: String| (None, Some(e)), |f| (f, None));
    let forge = ours.or_else(|| slug.as_deref().map(github_pr::facts));
    let problem = problem.filter(|_| forge.is_none());
    ProjectFacts { is_repo: true, root: Some(root), origin, host, slug: forge.as_ref().map(|f| f.slug.clone()), forge, problem }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::codehost::Kind;
    use crate::testutil::{git, scratch_dir};

    #[test]
    fn project_facts_separates_not_a_repo_from_a_repo_with_no_remote() {
        // Different tiers: one loses the git half, the other only issues and PRs.
        let plain = scratch_dir();
        assert_eq!(project_facts(plain.to_string_lossy().to_string()), ProjectFacts::default());

        let repo = scratch_dir();
        git(&repo, &["init", "-q", "-b", "main"]);
        let f = project_facts(repo.to_string_lossy().to_string());
        assert!(f.is_repo);
        assert!(f.root.is_some());
        assert_eq!(f.origin, None, "a repo with no remote is normal, not an error");
        assert_eq!(f.slug, None);

        // NOT this repo's own remote: `remote get-url` applies the developer's
        // `url.<base>.insteadOf` rewrites, so a real owner can come back rewritten.
        git(&repo, &["remote", "add", "origin", "git@github.com:example-org/thing.git"]);
        let f = project_facts(repo.to_string_lossy().to_string());
        assert_eq!(f.slug, Some("example-org/thing".into()));
        assert_eq!(f.host, Some("github.com".into()));
        let forge = f.forge.expect("a slug comes with its forge");
        assert_eq!((forge.kind, forge.slug.as_str()), (Kind::Github, "example-org/thing"));
        assert!(forge.caps.accounts && forge.caps.advisories);
    }
    fn host(web_url: &str, ssh: &[&str]) -> Host {
        Host { web_url: web_url.into(), ssh_hosts: ssh.iter().map(|s| s.to_string()).collect(), flavour: Flavour::Forgejo, version: "17.0.0".into(), login: None }
    }

    #[test]
    fn a_remote_is_matched_by_host_port_and_path_and_never_by_likeness() {
        let hosts = [
            host("https://git.example.org", &["ssh.example.org:2222"]),
            host("https://git.example.org/code", &[]),
            host("http://nas.lan:3000", &["nas.lan:2222"]),
            host("https://x.org:3000", &["x.org:2222"]),
            host("https://x.org/forge", &["x.org"]),
        ];
        let resolve = |a: &str| (a == "work").then(|| "ssh.example.org".to_string());
        let at = |url: &str| match_remote(url, &hosts, resolve);
        let hit = |i: usize, slug: &str| Ok(Some((i, slug.to_string())));
        for (url, want) in [
            ("https://git.example.org/o/r.git", hit(0, "o/r")),
            ("https://me:pw@GIT.example.org/o/r/", hit(0, "o/r")),
            ("http://git.example.org/o/r", hit(0, "o/r")),
            ("https://git.example.org/code/o/r", hit(1, "o/r")),
            ("https://git.example.org/codex/o/r", Ok(None)),
            ("https://git.example.org/a/b/c", Ok(None)),
            ("https://git.example.org:8443/o/r", Ok(None)),
            ("http://nas.lan:3000/o/r.git", hit(2, "o/r")),
            ("http://nas.lan/o/r.git", Ok(None)),
            ("ssh://git@ssh.example.org:2222/o/r.git", hit(0, "o/r")),
            ("ssh://git@ssh.example.org:22/o/r.git", Ok(None)),
            ("git@ssh.example.org:o/r.git", hit(0, "o/r")),
            ("work:o/r.git", hit(0, "o/r")),
            ("git@nas.lan:o/r.git", hit(2, "o/r")),
            ("ssh://git@x.org:2222/o/r", hit(3, "o/r")),
            ("ssh://git@x.org:22/o/r", hit(4, "o/r")),
            // Lookalikes, other hosts, and paths that would leave the repo's own.
            ("https://git.example.org.evil.test/o/r", Ok(None)),
            ("https://git.example.org@evil.test/o/r", Ok(None)),
            ("https://notgit.example.org/o/r", Ok(None)),
            ("git@github.com:o/r.git", Ok(None)),
            ("https://git.example.org/o/%2e%2e", Ok(None)),
            ("git@ssh.example.org:../r.git", Ok(None)),
            ("git@ssh.example.org:o/r?x=1", Ok(None)),
            ("git@ssh.example.org:a/b/c.git", Ok(None)),
            ("file:///git.example.org/o/r", Ok(None)),
            ("C:\\git\\r", Ok(None)),
            ("../r", Ok(None)),
            ("", Ok(None)),
        ] {
            assert_eq!(at(url), want, "{url}");
        }
        // One name, two hosts, and no port to tell them by: neither gets a token.
        let e = at("git@x.org:o/r").unwrap_err();
        assert!(e.contains("https://x.org:3000 or https://x.org/forge"), "{e}");
        let mut twins = [host("https://y.org/a", &[]), host("https://y.org/b", &[])];
        assert!(match_remote("git@y.org:o/r", &twins, |_| None).is_err());
        twins[1].ssh_hosts = vec!["y.org:22".into()];
        assert_eq!(match_remote("git@y.org:o/r", &twins, |_| None), Ok(Some((1, "o/r".into()))), "what the error advises settles it");
    }

    #[test]
    fn an_address_has_one_spelling_and_http_stays_at_home() {
        for (raw, want) in [
            (" codeberg.org ", "https://codeberg.org"),
            ("https://Git.Example.org:443/", "https://git.example.org"),
            ("https://git.example.org/code/api/v1/", "https://git.example.org/code"),
            ("http://192.168.1.5:3000", "http://192.168.1.5:3000"),
            ("http://[fd00::1]:3000/", "http://[fd00::1]:3000"),
            ("http://nas.lan", "http://nas.lan"),
            ("http://localhost:3000", "http://localhost:3000"),
        ] {
            assert_eq!(clean_web_url(raw, true).as_deref(), Ok(want), "{raw}");
        }
        for (raw, why) in [
            ("http://git.example.org", "https://"),
            ("http://8.8.8.8", "https://"),
            ("http://172.32.0.1", "https://"),
            ("http://nas.lan.example.org", "https://"),
            ("https://github.com", "built in"),
            ("https://www.github.com./x", "built in"),
            ("https://me:pw@h.org", "login"),
            ("ftp://h.org", "browser"),
            ("https://h.org/?x", "browser"),
            ("", "browser"),
        ] {
            let e = clean_web_url(raw, true).expect_err(raw);
            assert!(e.contains(why) && !e.contains("pw"), "{raw}: {e}");
        }
        assert!(clean_web_url("http://nas.lan", false).unwrap_err().contains("unencrypted"));

        let ssh = |l: &[&str]| clean_ssh_hosts(l.iter().map(|s| s.to_string()).collect());
        assert_eq!(ssh(&["ssh://git@SSH.example.org:2222/", "", "ssh.example.org:2222", "nas"]).unwrap(), ["ssh.example.org:2222", "nas"]);
        for bad in ["github.com", "git@ssh.github.com:443", "h:99999", "h o", "h/x"] {
            assert!(ssh(&[bad]).is_err(), "{bad}");
        }
        assert!(token_shape("0123abcdef").is_ok() && token_shape("short").is_err() && token_shape("has space in it").is_err() && token_shape("a\nb-w evil12").is_err());
    }

    #[test]
    fn a_project_goes_only_to_a_host_the_user_set_up() {
        let dir = scratch_dir();
        git(&dir, &["init", "-q", "-b", "main"]);
        git(&dir, &["remote", "add", "origin", "https://git.example.test/o/r.git"]);
        let root = dir.to_string_lossy().to_string();
        assert_eq!(forge_among(&[], &root, None).unwrap().label, "GitHub", "gh answers for its own Enterprise servers");
        assert_eq!(facts_among(Ok(vec![]), &root).slug, None);
        let hosts = [host("https://git.example.test", &[])];
        assert_eq!(forge_among(&hosts, &root, Some("me")).unwrap().label, "Forgejo");
        let f = facts_among(Ok(hosts.to_vec()), &root);
        assert_eq!((f.slug.as_deref(), f.host.as_deref()), (Some("o/r"), Some("git.example.test")));
        let forge = f.forge.unwrap();
        assert_eq!((forge.kind, forge.label.as_str(), forge.web_url.as_str(), forge.caps.ranges), (Kind::Forgejo, "Forgejo", "https://git.example.test", true));

        git(&dir, &["remote", "set-url", "origin", "https://git.example.test.evil.test/o/r"]);
        assert_eq!(forge_among(&hosts, &root, None).unwrap().label, "GitHub");
        // A login whose token is gone is an error, never an anonymous read.
        git(&dir, &["remote", "set-url", "origin", "https://git.example.test/o/r"]);
        let lost = [Host { login: Some("me".into()), ..hosts[0].clone() }];
        assert!(forge_among(&lost, &root, None).err().unwrap().contains("could not be read"));

        // Two hosts on one name: the dashboard gets the way to settle it, not "no such host".
        git(&dir, &["remote", "set-url", "origin", "git@git.twin.test:o/r.git"]);
        let twins = vec![host("https://git.twin.test:3000", &[]), host("https://git.twin.test:4000", &[])];
        let f = facts_among(Ok(twins), &root);
        assert!(f.forge.is_none() && f.problem.unwrap().contains("give the right one its ssh address"));
        assert_eq!(facts_among(Ok(vec![]), &root).problem, None, "none set up is no problem of ours");

        // An unreadable file stops the projects that may be on a host in it, and no others.
        let why = || "forges.json cannot be read".to_string();
        assert_eq!(facts_among(Err(why()), &root).problem, Some(why()));
        assert_eq!(forge_without(why(), &root, None).err(), Some(why()));
        git(&dir, &["remote", "set-url", "origin", "git@github.com:o/r.git"]);
        assert_eq!(forge_without(why(), &root, None).unwrap().label, "GitHub");
        let f = facts_among(Err(why()), &root);
        assert_eq!((f.slug.as_deref(), f.problem), (Some("o/r"), None));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// The one test that fills the process's own store.
    #[test]
    fn a_host_is_saved_once_it_answered_and_its_token_stays_out_of_the_file() {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let url = format!("http://{}", server.server_addr());
        std::thread::spawn(move || {
            for r in server.incoming_requests() {
                let token = r.headers().iter().find(|h| h.field.equiv("Authorization")).map(|h| h.value.to_string());
                let (status, body) = match (r.url(), token.as_deref()) {
                    ("/api/v1/version", _) => (200, r#"{"version":"28.5.0"}"#),
                    ("/api/v1/user", Some("token good_token")) => (200, r#"{"login":"me"}"#),
                    _ => (401, r#"{"message":"no","url":"http://x/api/swagger"}"#),
                };
                let _ = r.respond(tiny_http::Response::from_string(body).with_status_code(status));
            }
        });
        let dir = scratch_dir();
        *held(&STORE) = Store { dir: Some(dir.clone()), hosts: Ok(vec![]) };
        assert!(save(&url, vec![], None, false).unwrap_err().contains("unencrypted"));
        assert!(save(&url, vec![], Some("bad_token"), true).unwrap_err().contains("refused the token"));
        assert!(forge_hosts().unwrap().is_empty(), "nothing is kept of a try that failed");

        let i = save(&url, vec!["nas.lan:22".into()], Some(" good_token "), true).unwrap();
        assert_eq!((i.label.as_str(), i.version.as_str(), i.login.as_deref(), i.has_token), ("Gitea", "28.5.0", Some("me"), true));
        let text = std::fs::read_to_string(dir.join(FILE)).unwrap();
        assert!(text.contains(&url) && !text.contains("good_token"));
        assert_eq!(read(&dir), hosts());
        held(&TOKENS).take(); // a new run
        assert_eq!(save(&format!("{url}/"), vec![], None, true).unwrap().login.as_deref(), Some("me"), "an absent token keeps the stored one");
        assert_eq!(forge_hosts().unwrap().len(), 1, "one entry however it is spelled");
        assert_eq!(token_of(&hosts().unwrap()[0]).unwrap().as_deref(), Some("good_token"));
        assert!(!save(&url, vec![], Some(""), true).unwrap().has_token, "an empty one removes it");
        assert_eq!(with_slot(&dir, &url, secrets::open), None);

        save(&url, vec![], Some("good_token"), true).unwrap();
        tauri::async_runtime::block_on(forge_host_check(url.clone())).unwrap();
        tauri::async_runtime::block_on(forge_host_forget(url.clone())).unwrap();
        assert!(forge_hosts().unwrap().is_empty() && with_slot(&dir, &url, secrets::open).is_none());

        std::fs::write(dir.join(FILE), "{").unwrap();
        assert!(save(&url, vec![], None, true).unwrap_err().contains(FILE), "a file that cannot be read is not written over");
        held(&STORE).hosts = read(&dir); // as at the next start
        assert!(forge_hosts().unwrap_err().contains(FILE), "which is not the same as none set up");
        std::fs::write(dir.join(FILE), "[]").unwrap();
        assert_eq!(forge_hosts(), Ok(vec![]), "mended by hand, without a restart");
        std::fs::write(dir.join(FILE), r#"[{"web_url":"http://evil.example.org","flavour":"gitea","version":"1"}]"#).unwrap();
        assert_eq!(read(&dir).unwrap(), [], "an edited file takes no address that saving refuses");
        *held(&STORE) = Store { dir: None, hosts: Ok(vec![]) };
        let _ = std::fs::remove_dir_all(dir);
    }
}
