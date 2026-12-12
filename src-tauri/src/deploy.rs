//! `[deploy]` in `.episko/episko.toml`: where a project runs (docs/maintenance.md). Read
//! forgivingly, proposed by the headless read-only agent `[stack]` uses, written only after Apply.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use crate::maint::exec::HttpReq;
use crate::maint::{Coverage, Ctx, Exec, Facts, Probe, Read};
use crate::platform::{augmented_path, resolve_claude, sys_command};

/// Committed, and never a secret: `host` is an ssh alias and `sentry` an `org/project`, each
/// used only on a click. `urls` is name → address.
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct DeployConfig {
    host: Option<String>,
    compose: Vec<String>,
    urls: BTreeMap<String, String>,
    sentry: Option<String>,
    version_url: Option<String>,
    envs: BTreeMap<String, String>, // environment → the tag, or a `*` glob, that marks what it runs
}

impl DeployConfig {
    fn is_empty(&self) -> bool {
        !self.names_prod() && self.compose.is_empty() && self.envs.is_empty()
    }

    /// Whether it names what a prod source would read; `compose` and `envs` alone are no address.
    pub(crate) fn names_prod(&self) -> bool {
        self.host.is_some() || !self.urls.is_empty() || self.sentry.is_some() || self.version_url.is_some()
    }

    pub(crate) fn envs(&self) -> &BTreeMap<String, String> {
        &self.envs
    }

    /// The ssh alias `ssh-host` reads, held to `ssh_alias` by `keep`.
    pub(crate) fn host(&self) -> Option<&str> {
        self.host.as_deref()
    }

    /// The error tracker's `org/project` `sentry-issues` reads, held to `org_project` by `keep`.
    pub(crate) fn sentry(&self) -> Option<&str> {
        self.sentry.as_deref()
    }

    /// The services expected on that host, matched on the Compose service label.
    pub(crate) fn compose(&self) -> &[String] {
        &self.compose
    }

    /// Every address `http-probe` asks, name → URL: `urls`, then `version_url` as `version`
    /// unless one of them already is it.
    pub(crate) fn targets(&self) -> Vec<(String, String)> {
        let mut out: Vec<(String, String)> = self.urls.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
        if let Some(v) = self.version_url.as_ref().filter(|v| !out.iter().any(|(_, u)| u == *v)) {
            let name = if out.iter().any(|(n, _)| n == "version") { "version_url" } else { "version" };
            out.push((name.into(), v.clone()));
        }
        out
    }
}

fn path_of(dir: &str) -> PathBuf {
    Path::new(dir).join(".episko").join("episko.toml")
}

// The file detection reads: a subfolder or a worktree of a repo answers with its main checkout's.
fn file_of(dir: &str) -> PathBuf {
    path_of(&crate::maint::root_key(dir))
}

pub(crate) fn is_http(u: &str) -> bool {
    let l = u.to_ascii_lowercase();
    let rest = l.strip_prefix("https://").or_else(|| l.strip_prefix("http://"));
    rest.is_some_and(|r| !r.is_empty()) && !u.contains(char::is_whitespace)
}

fn org_project(s: &str) -> bool {
    let part = |p: &str| p.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && p.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c));
    s.split_once('/').is_some_and(|(o, p)| part(o) && part(p))
}

fn safe_word(v: &str) -> bool {
    crate::maint::data_arg(v).is_ok()
}

/// An ssh alias or `user@host`: it reaches a shell prefill and a brief, where `;`, `$` or a backtick is a command.
pub(crate) fn ssh_alias(v: &str) -> bool {
    v.len() <= 253 && v.starts_with(|c: char| c.is_ascii_alphanumeric())
        && v.chars().all(|c| c.is_ascii_alphanumeric() || "._@-".contains(c))
}

// A bare list of addresses still reads: each is named by what follows its scheme, a port's ':' a
// space, since `keep` refuses a name holding one.
fn url_name(u: &str) -> String {
    u.split_once("://").map_or(u, |(_, r)| r).trim_end_matches('/').replace(':', " ")
}

// An environment's name reaches a prefilled brief, so it may hold no control character.
fn env_name(k: &str) -> bool {
    !k.is_empty() && k.chars().count() <= 64 && !k.chars().any(char::is_control)
}

/// Value by value, so one wrong type drops that value and not the table; `compose = "api"` is one service.
fn from_table(t: &toml::Table) -> DeployConfig {
    let word = |k: &str| t.get(k).and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    let trimmed = |v: &toml::Value| v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    let compose = match t.get("compose") {
        Some(toml::Value::Array(a)) => a.iter().filter_map(trimmed).collect(),
        Some(v) => trimmed(v).into_iter().collect(),
        None => vec![],
    };
    let urls = match t.get("urls") {
        Some(toml::Value::Table(m)) => m.iter().filter_map(|(k, v)| trimmed(v).map(|u| (k.trim().to_string(), u))).collect(),
        Some(toml::Value::Array(a)) => a.iter().filter_map(trimmed).map(|u| (url_name(&u), u)).collect(),
        _ => BTreeMap::new(),
    };
    let envs = match t.get("envs") {
        Some(toml::Value::Table(m)) => m.iter().filter_map(|(k, v)| trimmed(v).map(|p| (k.trim().to_string(), p))).collect(),
        _ => BTreeMap::new(),
    };
    DeployConfig { host: word("host"), compose, urls, sentry: word("sentry"), version_url: word("version_url"), envs }
}

/// The values safe to keep, and one line per value that is not; deploy.ts's `checkDeploy` says the same.
fn keep(d: DeployConfig) -> (DeployConfig, Vec<String>) {
    let mut out = vec![];
    let mut said = |ok: bool, line: String| {
        if !ok {
            out.push(line);
        }
        ok
    };
    let host = d.host.filter(|h| said(ssh_alias(h), format!("host = \"{h}\" is not an ssh alias or host name")));
    let compose = d.compose.into_iter().filter(|c| said(safe_word(c), format!("compose service \"{c}\" is not a name"))).collect();
    // A name is its finding's key after `prod:`; `prod:<kind>:…` belongs to the other prod sources.
    let urls = d.urls.into_iter()
        .filter(|(n, u)| said(!n.is_empty() && is_http(u), format!("url {n} = \"{u}\" is not an http(s) address"))
            && said(!n.contains(':'), format!("url name \"{n}\" may not hold ':'")))
        .collect();
    let sentry = d.sentry.filter(|s| said(org_project(s), format!("sentry = \"{s}\" is not org/project")));
    let version_url = d.version_url.filter(|u| said(is_http(u), format!("version_url = \"{u}\" is not an http(s) address")));
    let envs = d.envs.into_iter()
        .filter(|(k, p)| said(env_name(k), format!("env \"{k}\" is not a name"))
            && said(crate::maint::tag_glob(p), format!("envs.{k} = \"{p}\" is not a tag glob: * is its only wildcard")))
        .collect();
    (DeployConfig { host, compose, urls, sentry, version_url, envs }, out)
}

fn raw_deploy(text: &str) -> Option<DeployConfig> {
    text.parse::<toml::Table>().ok()?.get("deploy")?.as_table().map(from_table)
}

/// What a reader may use: unsafe values dropped, and no table (or an empty one) is `None`.
pub(crate) fn parse_deploy(text: &str) -> Option<DeployConfig> {
    raw_deploy(text).map(|d| keep(d).0).filter(|d| !d.is_empty())
}

pub(crate) fn read(dir: &str) -> Option<DeployConfig> {
    crate::maint::read_capped(&file_of(dir), crate::maint::CONFIG_CAP).ok().and_then(|t| parse_deploy(&t))
}

#[tauri::command]
pub(crate) fn deploy_config(dir: String) -> DeployConfig {
    read(&dir).unwrap_or_default()
}

/// The file `[deploy]` and `[maintenance]` are read from and written to, so every door opens that one.
#[tauri::command]
pub(crate) fn episko_toml_path(dir: String) -> String {
    file_of(&dir).to_string_lossy().into_owned()
}

// ---------- http-probe: remote, so a click only (maint.rs's gate) ----------

const PROBE_SECS: u64 = 10;
const PROBE_CAP: usize = 12;

/// What one curl report says, before it is named.
#[derive(Debug, PartialEq)]
struct CurlReport {
    code: Option<u16>,
    ms: Option<u32>,
    err: Option<String>,
    cert_not_after: Option<u64>,
    html: bool, // the answer said text/html, so its head may name a preview image
    at: String, // the URL curl ended on, which a relative og:image is read against
}

/// Seconds since the epoch for a certificate date in either spelling curl's backends print:
/// OpenSSL's `Nov  9 23:59:59 2026 GMT` and x509asn1's (Schannel, GnuTLS) `2026-11-09 23:59:59 GMT`.
fn cert_date(s: &str) -> Option<u64> {
    let w: Vec<&str> = s.split_whitespace().collect();
    let month = |m: &str| ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
        .iter().position(|x| m.eq_ignore_ascii_case(x)).map(|i| i as i64 + 1);
    let (y, m, d, time, zone): (i64, i64, i64, &str, &[&str]) = match w.as_slice() {
        [mon, d, t, y, z @ ..] if month(mon).is_some() => (y.parse().ok()?, month(mon)?, d.parse().ok()?, *t, z),
        [date, t, z @ ..] => {
            let mut p = date.split('-').map(|x| x.parse::<i64>().ok());
            (p.next()??, p.next()??, p.next()??, *t, z)
        }
        _ => return None,
    };
    if !matches!(zone, [] | ["GMT"] | ["UTC"] | ["Z"]) || !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let mut hms = time.split('.').next()?.split(':').map(|x| x.parse::<i64>().ok());
    let (h, mi, sec) = (hms.next()??, hms.next()??, hms.next().unwrap_or(Some(0))?);
    if !(0..24).contains(&h) || !(0..60).contains(&mi) || !(0..=60).contains(&sec) {
        return None;
    }
    let secs = crate::usage::days_from_civil(y, m, d) * 86_400 + h * 3600 + mi * 60 + sec;
    u64::try_from(secs).ok()
}

/// The leaf's expiry: the first certificate's `Expire date` (OpenSSL) or `Expire Date`
/// (x509asn1). Only the leaf: a server may still send a cross-signed root that expired years ago.
fn leaf_expiry(certs: &str) -> Option<u64> {
    let mut subjects = 0;
    for line in certs.lines() {
        let (k, v) = line.split_once(':').unwrap_or((line, ""));
        if k.trim().eq_ignore_ascii_case("subject") {
            subjects += 1;
            if subjects > 1 {
                return None;
            }
        } else if k.trim().eq_ignore_ascii_case("expire date") {
            return cert_date(v);
        }
    }
    None
}

/// `-w '%{json}\n%{certs}'`'s output. A failed transfer is still a report (`exitcode`,
/// `errormsg`); what is not a report at all is an error, never a probe that looks down.
fn parse_report(out: &str) -> Result<CurlReport, String> {
    let text = out.trim_start();
    let mut it = serde_json::Deserializer::from_str(text).into_iter::<serde_json::Value>();
    let v = match it.next() {
        Some(Ok(v)) if v.get("http_code").is_some() || v.get("response_code").is_some() => v,
        _ => return Err("curl printed no report".into()),
    };
    let rest = &text[it.byte_offset()..];
    let code = ["response_code", "http_code"].iter().find_map(|k| v[*k].as_u64()).filter(|c| (100..1000).contains(c));
    let exit = v["exitcode"].as_i64().unwrap_or(0);
    // 23 and 63 are the head we keep: our file or our cap, after the site had answered.
    let ours = code.is_some() && matches!(exit, 23 | 63);
    let said = v["errormsg"].as_str().map(str::trim).filter(|m| !m.is_empty() && !ours).map(String::from);
    let err = said.or_else(|| (exit != 0 && !ours).then(|| format!("curl exited {exit}")));
    // An older curl's json has no `certs`; the raw `%{certs}` after it is the same chain.
    let certs = v["certs"].as_str().filter(|c| !c.is_empty()).unwrap_or(rest);
    Ok(CurlReport {
        code: code.map(|c| c as u16),
        ms: v["time_total"].as_f64().map(|t| (t * 1000.0).round() as u32),
        err,
        cert_not_after: leaf_expiry(certs),
        html: v["content_type"].as_str().is_some_and(|t| t.to_ascii_lowercase().contains("html")),
        at: v["url_effective"].as_str().unwrap_or_default().to_string(),
    })
}

// ---------- the preview image a page names ----------

const OG_KEYS: &[&str] = &["og:image", "og:image:url", "og:image:secure_url", "twitter:image", "twitter:image:src"];

/// The preview image a page's head names (`og:image`, else `twitter:image`), resolved against the
/// URL it was read from; only an absolute http(s) URL, since that is all the image GET will take.
pub(crate) fn og_image(head: &str, base: &str) -> Option<String> {
    let base = url::Url::parse(base).ok()?;
    let metas = crate::icons::raw_tags(head, "<meta");
    let named = |k: &str| metas.iter().find_map(|t| {
        let key = crate::icons::tag_attr(t, "property").or_else(|| crate::icons::tag_attr(t, "name"))?;
        key.trim().eq_ignore_ascii_case(k).then(|| crate::icons::tag_attr(t, "content")).flatten()
    });
    let raw = OG_KEYS.iter().find_map(|k| named(k).filter(|v| !v.trim().is_empty()))?;
    let u = base.join(crate::icons::html_unescape(raw.trim()).as_str()).ok()?;
    // A page may only point the GET at its own host or a public one, never at loopback or this network.
    let reach = u.host() == base.host() || u.host().is_some_and(|h| public_host(&h));
    (matches!(u.scheme(), "http" | "https") && u.as_str().len() <= 2048 && reach).then(|| u.to_string())
}

/// A host on the public internet: no loopback, private, link-local or shared address, and no local name.
fn public_host(h: &url::Host<&str>) -> bool {
    match h {
        url::Host::Domain(d) => {
            let d = d.trim_end_matches('.').to_ascii_lowercase();
            d.contains('.') && !["localhost", "local", "internal", "lan", "home", "test"].iter().any(|t| d == *t || d.ends_with(&format!(".{t}")))
        }
        url::Host::Ipv4(a) => !(a.is_private() || a.is_loopback() || a.is_link_local() || a.is_unspecified() || a.is_broadcast()
            || (a.octets()[0] == 100 && (64..128).contains(&a.octets()[1]))),
        url::Host::Ipv6(a) => {
            let s = a.segments()[0];
            !(a.is_loopback() || a.is_unspecified() || (s & 0xfe00) == 0xfc00 || (s & 0xffc0) == 0xfe80
                || a.to_ipv4_mapped().is_some_and(|v| !public_host(&url::Host::Ipv4(v))))
        }
    }
}

static THUMB_DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
const THUMB_DAYS: u64 = 30; // a preview no check has fetched for this long is removed

/// Where previews are kept: the app's cache dir, set once at startup; the temp dir before that.
pub(crate) fn set_thumb_dir(dir: PathBuf) {
    let _ = THUMB_DIR.set(dir);
}
fn thumb_dir() -> PathBuf {
    THUMB_DIR.get().cloned().unwrap_or_else(|| std::env::temp_dir().join("cc-launcher")).join("maint-thumbs")
}

/// A stored preview's file name: its bytes' digest, so a changed image is a new name the webview has
/// not cached, and the type they say they are. Only a raster type; an SVG or an icon file is no preview.
fn thumb_name(bytes: &[u8]) -> Option<String> {
    use sha2::Digest;
    let ext = match crate::icons::sniff_mime(bytes, "")? {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        _ => return None,
    };
    let hex: String = sha2::Sha256::digest(bytes).iter().take(16).map(|b| format!("{b:02x}")).collect();
    Some(format!("{hex}.{ext}"))
}

fn valid_thumb(name: &str) -> bool {
    let (hex, ext) = name.split_once('.').unwrap_or(("", ""));
    hex.len() == 32 && hex.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) && matches!(ext, "png" | "jpg" | "gif" | "webp")
}

/// Fetches each named preview once and keeps it; the answer is each URL's stored name, or none.
fn fetch_thumbs(urls: &[String], ex: &dyn Exec) -> BTreeMap<String, String> {
    let dir = thumb_dir();
    if std::fs::create_dir_all(&dir).is_err() {
        return BTreeMap::new();
    }
    prune_thumbs(&dir);
    let got: Vec<Option<String>> = std::thread::scope(|s| {
        let jobs: Vec<_> = urls.iter().map(|u| s.spawn(|| {
            let bytes = ex.image(u, PROBE_SECS).ok()?;
            let name = thumb_name(&bytes)?;
            std::fs::write(dir.join(&name), &bytes).ok()?;
            Some(name)
        })).collect();
        jobs.into_iter().map(|j| j.join().ok().flatten()).collect()
    });
    urls.iter().cloned().zip(got).filter_map(|(u, n)| Some((u, n?))).collect()
}

fn prune_thumbs(dir: &Path) {
    let old = std::time::Duration::from_secs(THUMB_DAYS * 86_400);
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let stale = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age > old);
        if stale {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

/// A preview `http_probe` stored, as a data URI for the webview to turn into a blob; only a name it could have written.
#[tauri::command(async)]
pub(crate) fn maint_thumb(name: String) -> Result<String, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    if !valid_thumb(&name) {
        return Err(format!("{name:?} is not a preview"));
    }
    let bytes = std::fs::read(thumb_dir().join(&name)).map_err(|e| e.to_string())?;
    let mime = crate::icons::sniff_mime(&bytes, "").ok_or("not an image")?;
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(&bytes)))
}

/// `[deploy] urls` and `version_url`, each asked once, side by side. An address that does not
/// answer is a probe that says so; one curl gave no report for is a gap, and all of them the read's failure.
pub(crate) fn http_probe(ctx: &Ctx, ex: &dyn Exec) -> Result<Read, Coverage> {
    let targets = read(ctx.root).map(|d| d.targets()).unwrap_or_default();
    if targets.is_empty() {
        return Err(Coverage::Unsupported { reason: "no address in [deploy]".into() });
    }
    let truncated = targets.len() > PROBE_CAP;
    let asked = &targets[..targets.len().min(PROBE_CAP)];
    let answers: Vec<Result<(CurlReport, Option<String>), String>> = std::thread::scope(|s| {
        let jobs: Vec<_> = asked.iter().map(|(_, url)| s.spawn(move || {
            let req = HttpReq { url: url.clone(), body: None, auth: None, secs: PROBE_SECS, report: true };
            ex.http(&req).and_then(|r| {
                let rep = parse_report(&r.body)?;
                let ok = rep.html && rep.code.is_some_and(|c| (200..300).contains(&c));
                let image = ok.then(|| og_image(&r.head, if rep.at.is_empty() { url } else { &rep.at })).flatten();
                Ok((rep, image))
            })
        })).collect();
        jobs.into_iter().map(|j| j.join().unwrap_or_else(|_| Err("the probe panicked".into()))).collect()
    });
    let (mut items, mut gaps) = (vec![], vec![]);
    for ((name, url), a) in asked.iter().zip(answers) {
        match a {
            Ok((r, image)) => items.push(Probe {
                name: name.clone(), url: url.clone(), code: r.code, ms: r.ms, cert_not_after: r.cert_not_after, err: r.err, image, thumb: None,
            }),
            Err(e) => gaps.push(format!("{name}: {e}")),
        }
    }
    if items.is_empty() {
        return Err(Coverage::Error { reason: gaps.join("; ") });
    }
    // Each preview once, however many addresses name it; one that cannot be fetched is just not drawn.
    let mut wanted: Vec<String> = items.iter().filter_map(|p| p.image.clone()).collect();
    wanted.sort();
    wanted.dedup();
    let stored = fetch_thumbs(&wanted, ex);
    for p in &mut items {
        p.thumb = p.image.as_ref().and_then(|u| stored.get(u).cloned());
    }
    if truncated {
        gaps.push(format!("only the first {PROBE_CAP} addresses are asked"));
    }
    Ok(Read { facts: Facts::Probes { items }, truncated, gaps })
}

// ---------- the proposal ----------

const PROPOSE_SECS: u64 = 300;

/// What `propose_toml` reports and how it can be stopped, for a click somebody is watching; the
/// sweep's checks pass none. A step is a tool call as the agent asked for it, read by ./proposing.
pub(crate) type Watch<'a> = Option<&'a (dyn Fn(&str, &serde_json::Value) + Sync)>;

/// The reads a person is watching, dir → pid, so `stop_propose` can end one. One per project:
/// the frontend refuses a second while one is out.
fn watched() -> &'static std::sync::Mutex<std::collections::HashMap<String, u32>> {
    static W: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, u32>>> = std::sync::OnceLock::new();
    W.get_or_init(Default::default)
}

/// `propose_toml`'s answer to a read `stop_propose` ended; actions.ts matches it.
pub(crate) const STOPPED: &str = "stopped";

/// Ask a headless Claude to read the project, the way the day summary asks for a sentence: `-p`,
/// no PTY, no session. `--restricted` plus `--tools Read,Glob,Grep` means it can look and nothing
/// else: no shell, no edits, no web, no MCP, none of the user's settings (docs/stack.md).
pub(crate) fn propose_toml(dir: &str, prompt: &str, watch: Watch) -> Result<String, String> {
    use std::io::{BufRead, Read as _};
    use std::process::Stdio;
    let mut cmd = sys_command(resolve_claude());
    cmd.env("PATH", augmented_path()).current_dir(dir).args([
        "-p", prompt, "--model", "sonnet", "--restricted", "--tools", "Read,Glob,Grep",
        "--strict-mcp-config", "--no-session-persistence", "--output-format", "stream-json", "--verbose",
    ]);
    let mut child = cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()
        .map_err(|e| format!("could not start claude: {e}"))?;
    let pid = child.id();
    if watch.is_some() {
        watched().lock().unwrap().insert(dir.to_string(), pid);
    }
    let (out, mut err) = (child.stdout.take().ok_or("no stdout")?, child.stderr.take().ok_or("no stderr")?);
    let errs = std::thread::spawn(move || { let mut s = String::new(); let _ = err.read_to_string(&mut s); s });
    // A reader thread, so the deadline holds while a line is still being waited for.
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for line in std::io::BufReader::new(out).lines().map_while(Result::ok) {
            if tx.send(line).is_err() { return; }
        }
    });
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(PROPOSE_SECS);
    let (mut answer, mut late) = (None, false);
    loop {
        match rx.recv_timeout(deadline.saturating_duration_since(std::time::Instant::now())) {
            Ok(line) => match said(&line) {
                Said::Steps(steps) => if let Some(w) = watch { steps.iter().for_each(|(t, i)| w(t, i)); },
                Said::Done(r) => answer = Some(r),
                Said::Other => {}
            },
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => { crate::deps::kill_hard(pid); late = true; break; }
        }
    }
    // Gone from the map means `stop_propose` took it, which is not a failure to report.
    let stopped = watch.is_some() && watched().lock().unwrap().remove(dir).is_none();
    let status = child.wait().map_err(|e| e.to_string())?;
    if stopped { return Err(STOPPED.into()); }
    if late { return Err(format!("no proposal after {PROPOSE_SECS}s")); }
    answer.unwrap_or_else(|| Err(format!("claude exited {status}: {}", errs.join().unwrap_or_default().trim())))
}

/// Each step as a `propose-step` event, tagged with the project it reads.
pub(crate) fn step_to<'a>(app: &'a tauri::AppHandle, dir: &'a str) -> impl Fn(&str, &serde_json::Value) + Sync + 'a {
    use tauri::Emitter;
    move |tool, input| { let _ = app.emit("propose-step", serde_json::json!({ "dir": dir, "tool": tool, "input": input })); }
}

/// End the read a person started in `dir`; `false` when none is out.
#[tauri::command(async)]
pub(crate) fn stop_propose(dir: String) -> bool {
    let pid = watched().lock().unwrap().remove(&dir);
    if let Some(pid) = pid { crate::deps::kill_hard(pid); }
    pid.is_some()
}

/// One `stream-json` line: the tool calls it makes, the run's answer, or neither.
#[derive(Debug, PartialEq)]
enum Said { Steps(Vec<(String, serde_json::Value)>), Done(Result<String, String>), Other }

fn said(line: &str) -> Said {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else { return Said::Other };
    match v["type"].as_str() {
        Some("assistant") => Said::Steps(v["message"]["content"].as_array().into_iter().flatten()
            .filter(|c| c["type"] == "tool_use")
            .filter_map(|c| Some((c["name"].as_str()?.to_string(), c["input"].clone())))
            .collect()),
        Some("result") => {
            let text = v["result"].as_str().unwrap_or_default().to_string();
            Said::Done(if v["is_error"] == true || v["subtype"] != "success" {
                Err(format!("the agent stopped: {}", if text.is_empty() { v["subtype"].as_str().unwrap_or("no answer") } else { &text }))
            } else { Ok(text) })
        }
        _ => Said::Other,
    }
}

/// The answer's fenced `toml` block, and the `- ` lines after a `WHY` line; anything around them
/// is ignored. No block is a failure the dialog reports.
pub(crate) fn fenced(out: &str) -> Result<(String, Vec<String>), String> {
    let start = out.find("```toml").ok_or("the agent answered without a proposal")? + "```toml".len();
    let len = out[start..].find("```").ok_or("the agent's proposal was cut off")?;
    let why = out[start + len + 3..]
        .lines()
        .skip_while(|l| l.trim() != "WHY")
        .filter_map(|l| l.trim().strip_prefix("- ").map(str::to_string))
        .collect();
    Ok((out[start..start + len].to_string(), why))
}

/// Unchecked, so the dialog can say what it left out and why.
#[derive(serde::Serialize, Debug, PartialEq)]
pub(crate) struct DeployProposal {
    deploy: DeployConfig,
    why: Vec<String>,
}

fn parse_deploy_proposal(out: &str) -> Result<DeployProposal, String> {
    let (block, why) = fenced(out)?;
    let t = block.parse::<toml::Table>().map_err(|e| format!("the proposal is not valid TOML: {e}"))?;
    let deploy = t.get("deploy").and_then(|v| v.as_table()).map(from_table).unwrap_or_default();
    Ok(DeployProposal { deploy, why })
}

#[tauri::command]
pub(crate) async fn propose_deploy(app: tauri::AppHandle, dir: String, prompt: String) -> Result<DeployProposal, String> {
    tauri::async_runtime::spawn_blocking(move || parse_deploy_proposal(&propose_toml(&dir, &prompt, Some(&step_to(&app, &dir)))?))
        .await
        .map_err(|e| e.to_string())?
}

// ---------- the write ----------

/// `write_deploy`'s refusal when the file is missing and `create` is false; deploy.ts matches it.
pub(crate) const NO_FILE: &str = "no .episko/episko.toml here yet";

/// `compose` edited in place: only a shown service the proposal left out goes, and a value the read
/// dropped (a wrong type, an unsafe name) stays where it was, since nobody was shown it.
fn compose_item(cur: Option<&toml_edit::Item>, raw: &DeployConfig, old: &DeployConfig, d: &DeployConfig) -> Option<toml_edit::Item> {
    let has = |l: &[String], v: &toml_edit::Value| v.as_str().is_some_and(|s| l.iter().any(|x| x == s.trim()));
    let Some(mut item) = cur.filter(|i| i.is_array()).cloned() else {
        let mut compose = d.compose.clone();
        compose.extend(raw.compose.iter().filter(|c| !old.compose.contains(c) && !d.compose.contains(c)).cloned());
        return (!compose.is_empty()).then(|| toml_edit::value(compose.iter().map(String::as_str).collect::<toml_edit::Array>()));
    };
    let a = item.as_array_mut()?;
    a.retain(|v| !has(&old.compose, v) || has(&d.compose, v));
    let new: Vec<&String> = d.compose.iter().filter(|c| !a.iter().any(|v| has(std::slice::from_ref(c), v))).collect();
    for c in new {
        a.push(c.as_str());
    }
    (!a.is_empty()).then_some(item)
}

/// `urls` and `envs` edited in place by the same rule, key by key. A list becomes a table, since its
/// names were never written; what `keep` refused in it is carried over.
fn map_item(cur: Option<&toml_edit::Item>, raw: &BTreeMap<String, String>, old: &BTreeMap<String, String>, new: &BTreeMap<String, String>) -> Option<toml_edit::Item> {
    let Some(mut item) = cur.filter(|i| i.is_table_like()).cloned() else {
        let mut all = new.clone();
        for (k, v) in raw.iter().filter(|(k, _)| !old.contains_key(*k)) {
            all.entry(k.clone()).or_insert_with(|| v.clone());
        }
        let mut m = toml_edit::InlineTable::new();
        for (k, v) in &all {
            m.insert(k, v.as_str().into());
        }
        return (!m.is_empty()).then(|| toml_edit::value(m));
    };
    let t = item.as_table_like_mut()?;
    let gone: Vec<String> = t.iter().map(|(k, _)| k.to_string())
        .filter(|k| old.contains_key(k.trim()) && (k != k.trim() || !new.contains_key(k.trim())))
        .collect();
    for k in gone {
        t.remove(&k);
    }
    for (k, v) in new {
        if t.get(k).and_then(|i| i.as_str()).map(str::trim) != Some(v.as_str()) {
            t.insert(k, toml_edit::value(v.as_str()));
        }
    }
    (!t.is_empty()).then_some(item)
}

/// Only what changed is replaced, so a hand-written value and its comment survive an Apply. `raw` is
/// the table as written: what `keep` drops was never shown, so no proposal can mean to remove it.
fn set_deploy(doc: &mut toml_edit::DocumentMut, raw: &DeployConfig, d: &DeployConfig) -> Result<(), String> {
    let old = &keep(raw.clone()).0;
    if doc.get("deploy").is_some_and(|i| !i.is_table_like()) {
        return Err("deploy in .episko/episko.toml is not a table".into());
    }
    if doc.get("deploy").is_none() {
        if d.is_empty() {
            return Ok(());
        }
        doc["deploy"] = toml_edit::Item::Table(toml_edit::Table::new());
    }
    let t = doc["deploy"].as_table_like_mut().ok_or("deploy is not a table")?;
    let list = compose_item(t.get("compose"), raw, old, d);
    let urls = map_item(t.get("urls"), &raw.urls, &old.urls, &d.urls);
    let envs = map_item(t.get("envs"), &raw.envs, &old.envs, &d.envs);
    let mut put = |k: &str, same: bool, v: Option<toml_edit::Item>| match v {
        _ if same => {}
        None => {
            t.remove(k);
        }
        Some(i) => {
            t.insert(k, i);
        }
    };
    let word = |v: &Option<String>| v.as_deref().map(toml_edit::value);
    put("host", old.host == d.host, word(&d.host));
    put("compose", old.compose == d.compose, list);
    put("urls", old.urls == d.urls, urls);
    put("sentry", old.sentry == d.sentry, word(&d.sentry));
    put("version_url", old.version_url == d.version_url, word(&d.version_url));
    put("envs", old.envs == d.envs, envs);
    if t.is_empty() {
        doc.remove("deploy"); // an emptied table must not leave a bare header behind
    }
    Ok(())
}

/// One table's read-modify-write of the committed file, `[deploy]`'s and `[maintenance]`'s: `edit`
/// gets the text as written. An unchanged file writes nothing (churn lands in a diff); `create` gates a new one.
/// Answers whether it wrote.
pub(crate) fn edit_toml(dir: &str, create: bool, edit: impl FnOnce(&str, &mut toml_edit::DocumentMut) -> Result<(), String>) -> Result<bool, String> {
    let path = file_of(dir);
    let text = match std::fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && create => String::new(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(NO_FILE.into()),
        Err(e) => return Err(e.to_string()),
    };
    let mut doc = text.parse::<toml_edit::DocumentMut>().map_err(|e| format!(".episko/episko.toml does not parse: {e}"))?;
    edit(&text, &mut doc)?;
    let out = doc.to_string();
    if out == text {
        return Ok(false);
    }
    std::fs::create_dir_all(path.parent().ok_or("bad project dir")?).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("toml.tmp");
    std::fs::write(&tmp, out).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
    crate::maint::forget_detection(dir);
    Ok(true)
}

/// Reads degrade, writes fail loudly: an unsafe value is refused, never dropped in silence.
#[tauri::command]
pub(crate) fn write_deploy(dir: String, deploy: DeployConfig, create: bool) -> Result<(), String> {
    let (deploy, refused) = keep(deploy);
    if !refused.is_empty() {
        return Err(refused.join("; "));
    }
    if edit_toml(&dir, create, |text, doc| set_deploy(doc, &raw_deploy(text).unwrap_or_default(), &deploy))? {
        crate::maint::forget_deploy_reads(&dir);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::maint::exec::FakeExec;
    use crate::testutil::scratch_dir;

    fn cfg(host: &str, urls: &[(&str, &str)]) -> DeployConfig {
        DeployConfig {
            host: Some(host.into()),
            urls: urls.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
            ..Default::default()
        }
    }

    fn s(p: &Path) -> String {
        p.to_string_lossy().to_string()
    }

    /// `stream-json` is the CLI's format, not ours: a real read must still report its steps and answer.
    #[test]
    #[ignore = "runs the real claude CLI and spends tokens"]
    fn claude_cli_streams_a_proposal_with_its_steps() {
        let dir = scratch_dir();
        std::fs::write(dir.join("deploy.sh"), "ssh prod-1 'docker compose up -d'\n").unwrap();
        let steps = std::sync::Mutex::new(vec![]);
        let step = |t: &str, _: &serde_json::Value| steps.lock().unwrap().push(t.to_string());
        let prompt = "Read deploy.sh, then answer with one fenced ```toml block holding a [deploy] table whose host is the ssh host it names, and nothing else.";
        let out = propose_toml(&s(&dir), prompt, Some(&step)).unwrap();
        assert!(steps.lock().unwrap().iter().any(|t| t == "Read"), "{:?}", steps.lock().unwrap());
        assert_eq!(parse_deploy_proposal(&out).unwrap().deploy.host.as_deref(), Some("prod-1"));
    }

    #[test]
    #[ignore = "runs the real claude CLI"]
    fn stop_propose_ends_a_live_read_as_stopped() {
        let dir = s(&scratch_dir());
        let d2 = dir.clone();
        let stopper = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(3));
            stop_propose(d2)
        });
        let r = propose_toml(&dir, "Read every file here, one at a time, then write a long essay about them.", Some(&|_, _| {}));
        assert!(stopper.join().unwrap(), "nothing was out to stop");
        assert_eq!(r, Err(STOPPED.to_string()));
        assert!(!stop_propose(dir), "the read is still registered");
    }

    #[test]
    fn a_stream_line_is_a_step_an_answer_or_nothing() {
        let call = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"/p/justfile"}},{"type":"tool_use","name":"Grep","input":{"pattern":"ssh"}}]}}"#;
        let Said::Steps(steps) = said(call) else { panic!("not steps") };
        assert_eq!(steps.iter().map(|(t, _)| t.as_str()).collect::<Vec<_>>(), ["Read", "Grep"]);
        assert_eq!(steps[0].1["file_path"], "/p/justfile");
        // Prose the agent writes is not a step, and the init banner is nothing.
        assert_eq!(said(r#"{"type":"assistant","message":{"content":[{"type":"text","text":"hi"}]}}"#), Said::Steps(vec![]));
        assert_eq!(said(r#"{"type":"system","subtype":"init"}"#), Said::Other);
        assert_eq!(said("not json"), Said::Other);
        assert_eq!(said(r#"{"type":"result","subtype":"success","is_error":false,"result":"```toml\n```"}"#), Said::Done(Ok("```toml\n```".into())));
        let Said::Done(Err(e)) = said(r#"{"type":"result","subtype":"error_max_turns","is_error":true}"#) else { panic!("not a failure") };
        assert!(e.contains("error_max_turns"), "{e}");
    }

    #[test]
    fn deploy_is_read_forgivingly() {
        let d = parse_deploy(
            "[stack]\nup = \"x\"\n[deploy]\nhost = \"prod-1\"\ncompose = \"api\"\nurls = [\"https://app.example.com/\", \"ftp://x\", \"http://localhost:8080/up\"]\n\
             sentry = 7\nversion_url = \"https://api.example.com/version\"\n",
        )
        .unwrap();
        assert_eq!(d.host.as_deref(), Some("prod-1"));
        assert_eq!(d.compose, ["api"], "a string is one service");
        assert_eq!(d.urls.keys().collect::<Vec<_>>(), ["app.example.com", "localhost 8080/up"], "a list is named by host; ftp is dropped");
        let named = parse_deploy("[deploy]\nurls = { app = \"https://a.example\", \"host:disk\" = \"https://b.example\" }\n").unwrap();
        assert_eq!(named.urls.keys().collect::<Vec<_>>(), ["app"], "a name holding ':' could pass for another prod source's key");
        assert_eq!((d.sentry, d.version_url.as_deref()), (None, Some("https://api.example.com/version")), "a wrong type drops that value");
        let bad = parse_deploy("[deploy]\nhost = \"-oProxyCommand=x\"\nsentry = \"acme\"\ncompose = [\"a b\"]\n");
        assert_eq!(bad, None, "nothing safe is left, so there is no table");
        assert_eq!(parse_deploy("[deploy\nhost = "), None);
        assert_eq!(parse_deploy("[stack]\nup = \"x\"\n"), None);
    }

    #[test]
    fn checks_name_what_they_refuse() {
        let (d, out) = keep(DeployConfig {
            host: Some("-bad".into()), compose: vec!["api".into(), "".into()], sentry: Some("acme/api".into()),
            urls: [("app".to_string(), "javascript:alert(1)".to_string())].into_iter().collect(), version_url: Some("https://v.example".into()),
            ..Default::default()
        });
        assert_eq!((d.host, d.compose, d.sentry.as_deref()), (None, vec!["api".to_string()], Some("acme/api")));
        assert_eq!(out.len(), 3, "{out:?}");
        assert!(!org_project("acme") && !org_project("a/b/c") && !org_project("-a/b") && org_project("acme-co/api.web"));
        assert!(is_http("HTTPS://x.example") && !is_http("https://") && !is_http("https://a b"));
    }

    /// deploy.ts's `checkDeploy` runs the same table, so the two languages cannot drift apart.
    #[test]
    fn checks_agree_with_deploy_ts() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../test/fixtures/deploy-checks.json");
        let table: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        for case in table["cases"].as_array().unwrap() {
            let (field, v) = (case["field"].as_str().unwrap(), case["value"].as_str().unwrap().to_string());
            let mut d = DeployConfig::default();
            match field {
                "url" => { d.urls.insert("app".into(), v.clone()); }
                "url_name" => { d.urls.insert(v.clone(), "https://app.example.com".into()); }
                "version_url" => d.version_url = Some(v.clone()),
                "host" => d.host = Some(v.clone()),
                "compose" => d.compose = vec![v.clone()],
                "sentry" => d.sentry = Some(v.clone()),
                "env" => { d.envs.insert("prod".into(), v.clone()); }
                "env_name" => { d.envs.insert(v.clone(), "prod-*".into()); }
                other => panic!("no field {other}"),
            }
            let (kept, out) = keep(d);
            let want: Vec<String> = case["refused"].as_str().map(String::from).into_iter().collect();
            assert_eq!(out, want, "{field} = {v:?}");
            assert_eq!(kept.is_empty(), !want.is_empty(), "{field} = {v:?}");
        }
    }

    /// The host reaches `ssh <alias>` in a shell prefill, so a write names the value it refuses.
    #[test]
    fn a_host_that_is_no_alias_is_refused_by_name() {
        let dir = scratch_dir();
        std::fs::create_dir_all(dir.join(".episko")).unwrap();
        std::fs::write(path_of(&s(&dir)), "[deploy]\nhost = \"prod-1\"\n").unwrap();
        let e = write_deploy(s(&dir), cfg("prod;x", &[]), false).unwrap_err();
        assert_eq!(e, "host = \"prod;x\" is not an ssh alias or host name");
        assert_eq!(read(&s(&dir)).and_then(|d| d.host().map(String::from)).as_deref(), Some("prod-1"), "refused, so nothing moved");
        assert!(ssh_alias("deploy@prod-1") && ssh_alias(&"a".repeat(253)) && !ssh_alias(&"a".repeat(254)) && !ssh_alias("_x") && !ssh_alias(""));
    }

    #[test]
    fn envs_read_inline_or_as_their_own_table() {
        let inline = parse_deploy("[deploy]\nenvs = { prod = \" prod-* \", staging = \"staging\", bad = \"v[0-9]*\", \"-x\" = \"a b\", n = 3 }\n").unwrap();
        assert_eq!(inline.envs.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect::<Vec<_>>(), [("prod", "prod-*"), ("staging", "staging")], "a glob or a word; a wrong type drops that value");
        let table = parse_deploy("[deploy.envs]\n\"Production – ui\" = \"prod-*\"\n").unwrap();
        assert_eq!(table.envs.keys().collect::<Vec<_>>(), ["Production – ui"]);
        assert!(!table.names_prod(), "a tag convention names no address");
        assert_eq!(parse_deploy("[deploy]\nenvs = \"prod\"\n"), None, "only a table is a convention");
        let long = "x".repeat(65);
        assert!(parse_deploy(&format!("[deploy]\nenvs = {{ {long} = \"v*\" }}\n")).is_none(), "over 64 characters");
        assert!(parse_deploy("[deploy.envs]\n\"a\\u0007b\" = \"v*\"\n").is_none(), "a control character would reach a prefill");
    }

    #[test]
    fn envs_are_edited_key_by_key() {
        let dir = scratch_dir();
        std::fs::create_dir_all(dir.join(".episko")).unwrap();
        let before = "[deploy]\nhost = \"prod-1\"\n\n[deploy.envs]\n# the release job moves this tag\nprod = \"production\" # moved by deploy.sh\nbad = \"v[0-9]*\"\nold = \"old-*\"\n";
        std::fs::write(path_of(&s(&dir)), before).unwrap();
        let shown = read(&s(&dir)).unwrap();
        assert_eq!(shown.envs.keys().collect::<Vec<_>>(), ["old", "prod"], "the proposal never sees a refused value");
        write_deploy(s(&dir), shown.clone(), false).unwrap();
        assert_eq!(std::fs::read_to_string(path_of(&s(&dir))).unwrap(), before, "unchanged writes nothing");
        let mut d = shown;
        d.envs.remove("old");
        d.envs.insert("staging".into(), "staging-*".into());
        write_deploy(s(&dir), d.clone(), false).unwrap();
        let text = std::fs::read_to_string(path_of(&s(&dir))).unwrap();
        assert!(text.contains("prod = \"production\" # moved by deploy.sh") && text.contains("# the release job moves this tag"), "a kept entry keeps its comment: {text}");
        assert!(text.contains("bad = \"v[0-9]*\"") && !text.contains("old-*"), "only a shown entry the proposal left out goes: {text}");
        assert_eq!(parse_deploy(&text), Some(d.clone()));
        d.envs.clear();
        write_deploy(s(&dir), d, false).unwrap();
        let text = std::fs::read_to_string(path_of(&s(&dir))).unwrap();
        assert!(text.contains("bad = \"v[0-9]*\"") && !text.contains("production"), "what the read dropped is never removed: {text}");
    }

    #[test]
    fn a_proposal_is_the_toml_block_and_its_reasons() {
        let out = "Found it.\n```toml\n[deploy]\nhost = \"prod-1\"\nurls = { app = \"https://app.example.com\" }\nsentry = \"bad\"\n```\nWHY\n- host: deploy.sh runs ssh prod-1\n";
        let p = parse_deploy_proposal(out).unwrap();
        assert_eq!(p.deploy.sentry.as_deref(), Some("bad"), "unchecked, so the dialog can say what it left out");
        assert_eq!(p.why, ["host: deploy.sh runs ssh prod-1"]);
        assert_eq!(parse_deploy_proposal("```toml\n```\n").unwrap().deploy, DeployConfig::default());
        assert!(parse_deploy_proposal("nothing here").is_err());
        assert!(parse_deploy_proposal("```toml\n[deploy\n```").is_err());
    }

    #[test]
    fn writing_keeps_every_other_table_and_comment() {
        let dir = scratch_dir();
        let before = "# team settings\n[branches]\nprotect = [\"dev\"]\n\n[deploy]\nhost = \"old\" # the box under the desk\nsentry = \"acme/api\"\n";
        std::fs::create_dir_all(dir.join(".episko")).unwrap();
        std::fs::write(path_of(&s(&dir)), before).unwrap();
        let mut d = cfg("old", &[("app", "https://app.example.com")]);
        d.sentry = Some("acme/api".into());
        write_deploy(s(&dir), d.clone(), false).unwrap();
        let text = std::fs::read_to_string(path_of(&s(&dir))).unwrap();
        assert!(text.starts_with("# team settings\n[branches]\nprotect = [\"dev\"]"), "{text}");
        assert!(text.contains("host = \"old\" # the box under the desk"), "an unchanged value keeps its comment: {text}");
        assert_eq!(parse_deploy(&text), Some(d));
    }

    #[test]
    fn a_value_the_read_dropped_survives_an_apply() {
        let dir = scratch_dir();
        std::fs::create_dir_all(dir.join(".episko")).unwrap();
        let before = "[deploy]\nhost = \"-x\"\ncompose = [\"api\", \"a b\"]\n\
                      urls = { app = \"https://app.example.com\", staging = \"staging.example.com\" } # staging lacks a scheme\n";
        std::fs::write(path_of(&s(&dir)), before).unwrap();
        let shown = read(&s(&dir)).unwrap();
        assert_eq!((shown.host.as_deref(), shown.urls.len(), shown.compose.len()), (None, 1, 1), "the proposal never sees them");
        write_deploy(s(&dir), DeployConfig { sentry: Some("acme/api".into()), ..shown.clone() }, false).unwrap();
        let text = std::fs::read_to_string(path_of(&s(&dir))).unwrap();
        assert!(text.starts_with(before), "an unchanged key keeps its dropped value and comment: {text}");
        let mut more = shown;
        more.urls.insert("docs".into(), "https://docs.example.com".into());
        more.compose.push("db".into());
        write_deploy(s(&dir), more, false).unwrap();
        let raw = raw_deploy(&std::fs::read_to_string(path_of(&s(&dir))).unwrap()).unwrap();
        assert_eq!(raw.urls.keys().collect::<Vec<_>>(), ["app", "docs", "staging"], "a rewritten table carries what was never shown");
        assert_eq!((raw.compose, raw.host.as_deref()), (vec!["api".to_string(), "a b".into(), "db".into()], Some("-x")));
    }

    /// A value of the wrong type never reaches the dialog either, so a rewrite must not take it.
    #[test]
    fn a_rewrite_keeps_what_the_read_never_showed() {
        let dir = scratch_dir();
        std::fs::create_dir_all(dir.join(".episko")).unwrap();
        let before = "[deploy]\ncompose = ['api', 1, \"old\"] # services on the box\n\
                      urls = { app = \"https://a.example\", alt = [\"https://b.example\"], gone = \"https://g.example\" } # ops\n";
        std::fs::write(path_of(&s(&dir)), before).unwrap();
        let mut d = read(&s(&dir)).unwrap();
        assert_eq!((d.compose.len(), d.urls.len()), (2, 2), "1 and alt are never shown");
        d.compose = vec!["api".into(), "db".into()];
        d.urls.remove("gone");
        d.urls.insert("docs".into(), "https://docs.example".into());
        write_deploy(s(&dir), d.clone(), false).unwrap();
        let text = std::fs::read_to_string(path_of(&s(&dir))).unwrap();
        assert!(text.contains("compose = ['api', 1, \"db\"] # services on the box"), "{text}");
        assert!(text.contains("alt = [\"https://b.example\"]") && !text.contains("gone") && text.contains("} # ops"), "{text}");
        assert_eq!(parse_deploy(&text), Some(d));
    }

    #[test]
    fn an_unchanged_table_writes_nothing() {
        let dir = scratch_dir();
        std::fs::create_dir_all(dir.join(".episko")).unwrap();
        // Spelt as a person would, which a rewrite would normalise: the bytes must not move.
        let text = "[deploy]\ncompose = \"api\"\nhost   = 'prod-1'\n";
        std::fs::write(path_of(&s(&dir)), text).unwrap();
        let d = DeployConfig { compose: vec!["api".into()], ..cfg("prod-1", &[]) };
        let mtime = std::fs::metadata(path_of(&s(&dir))).unwrap().modified().unwrap();
        write_deploy(s(&dir), d, false).unwrap();
        assert_eq!(std::fs::read_to_string(path_of(&s(&dir))).unwrap(), text);
        assert_eq!(std::fs::metadata(path_of(&s(&dir))).unwrap().modified().unwrap(), mtime);
        assert!(!dir.join(".episko").join("episko.toml.tmp").exists());
    }

    #[test]
    fn an_emptied_table_is_removed() {
        let mut doc = "[stack]\nup = \"x\"\n\n[deploy]\nhost = \"prod-1\"\n".parse::<toml_edit::DocumentMut>().unwrap();
        set_deploy(&mut doc, &cfg("prod-1", &[]), &DeployConfig::default()).unwrap();
        assert_eq!(doc.to_string(), "[stack]\nup = \"x\"\n");
        let mut doc = "[stack]\nup = \"x\"\n".parse::<toml_edit::DocumentMut>().unwrap();
        set_deploy(&mut doc, &DeployConfig::default(), &DeployConfig::default()).unwrap();
        assert!(!doc.to_string().contains("deploy"), "no table is made for nothing");
        let mut bad = "deploy = 3\n".parse::<toml_edit::DocumentMut>().unwrap();
        assert!(set_deploy(&mut bad, &DeployConfig::default(), &cfg("x", &[])).is_err());
    }

    #[test]
    fn a_missing_file_is_created_only_when_asked() {
        let dir = scratch_dir();
        assert_eq!(write_deploy(s(&dir), cfg("prod-1", &[]), false), Err(NO_FILE.to_string()));
        assert!(!path_of(&s(&dir)).exists());
        write_deploy(s(&dir), DeployConfig::default(), true).unwrap();
        assert!(!path_of(&s(&dir)).exists(), "nothing to write is no new file");
        write_deploy(s(&dir), cfg("prod-1", &[]), true).unwrap();
        assert_eq!(read(&s(&dir)), Some(cfg("prod-1", &[])));
        assert!(write_deploy(s(&dir), cfg("-oProxyCommand=x", &[]), false).unwrap_err().contains("ssh alias"), "refused, not dropped");
        assert_eq!(read(&s(&dir)), Some(cfg("prod-1", &[])));
    }

    /// Detection and the write must name one file, or Apply lands where nothing reads it.
    #[test]
    fn a_write_from_a_subfolder_or_worktree_is_what_detection_reads() {
        use crate::testutil::git;
        let repo = scratch_dir();
        git(&repo, &["init", "-q", "-b", "main"]);
        git(&repo, &["-c", "user.email=t@example.com", "-c", "user.name=T", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "init"]);
        let sub = repo.join("apps").join("web");
        std::fs::create_dir_all(&sub).unwrap();
        let found = |dir: &Path, force: bool| serde_json::to_value(crate::maint::detect(&s(dir), force)).unwrap()["deploy"].clone();
        assert_eq!(found(&sub, true), serde_json::Value::Null);
        write_deploy(s(&sub), cfg("prod-1", &[]), true).unwrap();
        assert!(path_of(&s(&repo)).exists() && !path_of(&s(&sub)).exists());
        assert_eq!(found(&repo, false), serde_json::to_value(cfg("prod-1", &[])).unwrap(), "the write dropped the cached detection");
        assert_eq!(deploy_config(s(&sub)), cfg("prod-1", &[]));
        let wt = scratch_dir().join("wt");
        git(&repo, &["worktree", "add", "-q", "-b", "side", &s(&wt)]);
        write_deploy(s(&wt), cfg("prod-2", &[]), false).unwrap();
        assert_eq!(found(&wt, false), serde_json::to_value(cfg("prod-2", &[])).unwrap());
        assert!(!path_of(&s(&wt)).exists(), "a worktree shares its repo's table");
        for dir in [&sub, &wt] {
            assert!(Path::new(&episko_toml_path(s(dir))).exists(), "Open file names the file the write touched");
        }
    }

    // 2026-11-29 23:59:59 UTC and 2026-11-30 08:12:43 UTC.
    const GITHUB_LEAF: u64 = 1_795_996_799;
    const OPENSSL_LEAF: u64 = 1_796_026_363;

    #[test]
    fn a_cert_date_reads_in_every_backends_spelling() {
        assert_eq!(cert_date("2026-11-29 23:59:59 GMT"), Some(GITHUB_LEAF), "x509asn1: Schannel, GnuTLS, Rustls");
        assert_eq!(cert_date("Nov 30 08:12:43 2026 GMT"), Some(OPENSSL_LEAF), "OpenSSL");
        assert_eq!(cert_date("Dec  4 08:12:43 2026 GMT"), Some(OPENSSL_LEAF + 4 * 86_400), "a padded day");
        assert_eq!(cert_date("Jan  1 00:00:00 1970 GMT"), Some(0));
        for bad in ["", "soon", "2026-13-01 00:00:00 GMT", "Nov 30 08:12:43 2026 CET", "Foo 30 08:12:43 2026 GMT", "2026-11-29 25:00:00 GMT"] {
            assert_eq!(cert_date(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn a_curl_report_reads_from_each_tls_backend() {
        let schannel = parse_report(&FakeExec::testdata("curl-schannel.txt")).unwrap();
        assert_eq!((schannel.code, schannel.err.as_deref(), schannel.cert_not_after), (Some(200), None, Some(GITHUB_LEAF)));
        assert!(schannel.ms.is_some_and(|ms| ms > 0));
        let openssl = parse_report(&FakeExec::testdata("curl-openssl.txt")).unwrap();
        assert_eq!(openssl, CurlReport { code: Some(200), ms: Some(142), err: None, cert_not_after: Some(OPENSSL_LEAF), html: false, at: String::new() });
        assert!(schannel.html && schannel.at == "https://github.com/", "{schannel:?}");
        // No `certs` in the json: the raw block after it is read instead.
        let libressl = parse_report(&FakeExec::testdata("curl-libressl.txt")).unwrap();
        assert_eq!((libressl.code, libressl.cert_not_after), (Some(503), Some(OPENSSL_LEAF + 4 * 86_400)));
    }

    #[test]
    fn a_failed_transfer_is_a_report_and_garbage_is_not() {
        let refused = parse_report(&FakeExec::testdata("curl-refused.txt")).unwrap();
        assert_eq!(refused.code, None);
        assert!(refused.err.as_deref().is_some_and(|e| e.starts_with("Failed to connect")), "{refused:?}");
        let exit = parse_report(r#"{"http_code":0,"exitcode":28,"errormsg":null}"#).unwrap();
        assert_eq!(exit.err.as_deref(), Some("curl exited 28"), "an exit code with no message still says so");
        let plain = parse_report(&FakeExec::testdata("curl-plain-http.txt")).unwrap();
        assert_eq!((plain.code, plain.cert_not_after), (Some(200), None), "no TLS, so no certificate to read");
        // Certs a curl could not print leave the date unknown, never fine.
        // The cap and the scratch file are ours: the site answered, so it is not down.
        for ours in [23, 63] {
            let r = parse_report(&format!(r#"{{"http_code":200,"exitcode":{ours},"errormsg":"Exceeded the maximum allowed file size"}}"#)).unwrap();
            assert_eq!((r.code, r.err), (Some(200), None), "{ours}");
        }
        assert!(parse_report(r#"{"http_code":0,"exitcode":23,"errormsg":"Failure writing output"}"#).unwrap().err.is_some(), "no answer is still no answer");
        let bare = parse_report(r#"{"http_code":200,"exitcode":0}"#).unwrap();
        assert_eq!((bare.code, bare.cert_not_after), (Some(200), None));
        for junk in ["", "<html>oops</html>", "{}", "[1]", "%{json}"] {
            assert!(parse_report(junk).is_err(), "{junk:?}");
        }
    }

    #[test]
    fn only_the_leaf_dates_the_certificate() {
        let chain = "Subject:CN=app\nIssuer:CN=R11\nVersion:2\n-----BEGIN CERTIFICATE-----\nx\n-----END CERTIFICATE-----\n\
            Subject:CN=old root\nExpire Date:2021-09-30 14:01:15 GMT\n";
        assert_eq!(leaf_expiry(chain), None, "an expired cross-sign later in the chain is not the site's date");
        assert_eq!(leaf_expiry("subject:CN=app\r\nexpire date:2026-11-29 23:59:59 GMT\r\n"), Some(GITHUB_LEAF));
    }

    fn probe_repo(deploy: &str) -> String {
        let dir = scratch_dir();
        std::fs::create_dir_all(dir.join(".episko")).unwrap();
        std::fs::write(path_of(&s(&dir)), deploy).unwrap();
        s(&dir)
    }

    #[test]
    fn the_probe_asks_every_address_and_names_each_answer() {
        let root = probe_repo("[deploy]\nurls = { app = \"https://app.example.com\", api = \"https://api.example.com/health\" }\nversion_url = \"https://api.example.com/version\"\n");
        let cfg = crate::maint::read_config(&root);
        let forge = crate::forge::forge_of(None, None);
        let ctx = Ctx { root: &root, cfg: &cfg, forge: &forge, account: None, force: true, hosts: &[] };
        let refused = FakeExec::testdata("curl-refused.txt");
        let ex = FakeExec::recorded("curl-openssl.txt").on(&["curl", "https://api.example.com/health"], Ok(&refused));
        let r = http_probe(&ctx, &ex).unwrap();
        let Facts::Probes { items } = r.facts else { panic!("not probes") };
        let got: Vec<_> = items.iter().map(|p| (p.name.as_str(), p.code, p.err.is_some(), p.cert_not_after)).collect();
        assert_eq!(got, [("api", None, true, None), ("app", Some(200), false, Some(OPENSSL_LEAF)), ("version", Some(200), false, Some(OPENSSL_LEAF))]);
        assert_eq!(ex.calls().len(), 3);
        assert!(ex.calls().iter().all(|c| c.last().map(String::as_str) == Some("--report")), "{:?}", ex.calls());
        // No report is never a site drawn as down: a gap for one address, the read's failure for all.
        let one = FakeExec::recorded("curl-openssl.txt").on(&["curl", "https://app.example.com"], Ok("<html>"));
        let r = http_probe(&ctx, &one).unwrap();
        let Facts::Probes { items } = r.facts else { panic!("not probes") };
        assert_eq!((items.len(), r.gaps.as_slice()), (2, ["app: curl printed no report".to_string()].as_slice()));
        assert!(matches!(http_probe(&ctx, &FakeExec::answering(Ok("<html>"))), Err(Coverage::Error { .. })));
        let none = probe_repo("[deploy]\nhost = \"prod-1\"\n");
        let ctx = Ctx { root: &none, ..ctx };
        assert!(matches!(http_probe(&ctx, &FakeExec::answering(Ok(""))), Err(Coverage::Unsupported { .. })));
    }

    #[test]
    fn a_page_names_its_preview_image_and_only_an_http_one_counts() {
        let base = "https://app.example.com/en/";
        assert_eq!(og_image("<meta property=\"og:image\" content=\"/og.png\">", base).as_deref(), Some("https://app.example.com/og.png"));
        assert_eq!(og_image("<META name='twitter:image' content='card.jpg'/>", base).as_deref(), Some("https://app.example.com/en/card.jpg"));
        // og:image outranks twitter:image wherever each sits, and an entity in the URL is the byte it spells.
        let both = "<meta name=twitter:image content=https://cdn.example/t.png><meta property=og:image content=\"https://cdn.example/o.png?a=1&amp;b=2\">";
        assert_eq!(og_image(both, base).as_deref(), Some("https://cdn.example/o.png?a=1&b=2"));
        for none in ["", "<meta property=og:image content=\"\">", "<meta property=og:image content=\"data:image/png;base64,xx\">",
            "<meta property=og:image content=\"javascript:alert(1)\">", "<meta property=og:title content=\"/x.png\">", "<meta data-property=og:image content=/x.png>"] {
            assert_eq!(og_image(none, base), None, "{none:?}");
        }
        assert_eq!(og_image("<meta property=og:image content=/x.png>", "not a url"), None);
        // Never loopback or this network, unless that is the very host the page was read from.
        for inner in ["http://127.0.0.1:8080/x.png", "http://192.168.1.1/cgi-bin/x.png", "http://10.0.0.2/x.png", "http://localhost/x.png",
            "http://nas.local/x.png", "http://[::1]/x.png", "http://[fd00::1]/x.png", "http://169.254.169.254/x.png", "http://100.64.0.1/x.png", "http://intranet/x.png"] {
            assert_eq!(og_image(&format!("<meta property=og:image content={inner}>"), base), None, "{inner}");
        }
        assert_eq!(og_image("<meta property=og:image content=/x.png>", "http://192.168.1.5/").as_deref(), Some("http://192.168.1.5/x.png"), "a home server's own preview");
    }

    #[test]
    fn a_preview_is_stored_under_a_name_only_its_bytes_decide() {
        let gif = b"GIF89a\x01\x00";
        let name = thumb_name(gif).unwrap();
        assert!(name.ends_with(".gif") && valid_thumb(&name), "{name}");
        assert_ne!(thumb_name(b"GIF89a\x02\x00"), Some(name), "another image is another name");
        assert_eq!(thumb_name(b"<svg xmlns='x'>"), None, "an SVG is no preview");
        assert_eq!(thumb_name(b"<html>"), None);
        for bad in ["../x.png", "0123456789abcdef0123456789abcdef.svg", "0123456789ABCDEF0123456789abcdef.png", "x.png", ""] {
            assert!(!valid_thumb(bad), "{bad:?}");
            assert!(maint_thumb(bad.into()).is_err());
        }
    }

    #[test]
    fn the_probe_fetches_the_preview_its_page_names_once() {
        let root = probe_repo("[deploy]\nurls = { site = \"http://example.com/\", www = \"http://example.com/www\", api = \"http://example.com/api\" }\n");
        let cfg = crate::maint::read_config(&root);
        let forge = crate::forge::forge_of(None, None);
        let ctx = Ctx { root: &root, cfg: &cfg, forge: &forge, account: None, force: true, hosts: &[] };
        let page = format!("{}\n--HEAD--\n<head><meta property=og:image content=/og.gif></head>", FakeExec::testdata("curl-plain-http.txt"));
        let json = FakeExec::testdata("curl-openssl.txt"); // no content type: not a page, so nothing is looked for
        let ex = FakeExec::recorded("curl-openssl.txt")
            .on(&["curl", "http://example.com/"], Ok(&page)).on(&["curl", "http://example.com/www"], Ok(&page))
            .on(&["curl", "http://example.com/api"], Ok(&format!("{json}\n--HEAD--\n<meta property=og:image content=/og.gif>")))
            .on(&["curl", "http://example.com/og.gif", "--image"], Ok("GIF89a\u{1}\u{0}"));
        let r = http_probe(&ctx, &ex).unwrap();
        let Facts::Probes { items } = r.facts else { panic!("not probes") };
        let by = |n: &str| items.iter().find(|p| p.name == n).unwrap();
        assert_eq!(by("site").image.as_deref(), Some("http://example.com/og.gif"));
        assert!(by("site").thumb.as_deref().is_some_and(|t| t.ends_with(".gif")), "{:?}", by("site"));
        assert_eq!(by("www").thumb, by("site").thumb);
        assert_eq!((by("api").image.as_deref(), by("api").thumb.as_deref()), (None, None));
        assert_eq!(ex.calls().iter().filter(|c| c.last().map(String::as_str) == Some("--image")).count(), 1, "{:?}", ex.calls());
        let stored = maint_thumb(by("site").thumb.clone().unwrap()).unwrap();
        assert!(stored.starts_with("data:image/gif;base64,"), "{stored}");
    }

    #[test]
    fn version_url_joins_the_targets_once() {
        let d = parse_deploy("[deploy]\nurls = { version = \"https://a.example/v\" }\nversion_url = \"https://a.example/version\"\n").unwrap();
        assert_eq!(d.targets(), [("version".to_string(), "https://a.example/v".to_string()), ("version_url".into(), "https://a.example/version".into())]);
        let same = parse_deploy("[deploy]\nurls = { app = \"https://a.example\" }\nversion_url = \"https://a.example\"\n").unwrap();
        assert_eq!(same.targets().len(), 1, "one address is asked once");
    }

    /// Every owner reads the file through its own forgiving parse; a `[deploy]` write must leave
    /// each of their answers exactly as it was.
    #[test]
    fn deploy_round_trips_beside_every_other_table() {
        let before = "# Episko's committed settings\n[branches]\nprotect = [\"dev\", \"release/*\"]\n\n[claim]\nassign = false\n\n\
            [health]\nnesting = 8\nlong_fn = 120\n\n[stack]\nup = \"just:dev\"\ncompose = [\"db\"]\n\n[run.\"just:dev\"]\nkind = \"server\"\nhash = \"abc\"\n\n\
            [maintenance]\ntrunk = \"dev\"\noff = [\"work\"]\n[maintenance.thresholds]\nstale_branch_days = 14\n";
        let mut doc = before.parse::<toml_edit::DocumentMut>().unwrap();
        let d = DeployConfig {
            compose: vec!["api".into(), "worker".into()], sentry: Some("acme/api".into()),
            version_url: Some("https://api.example.com/version".into()),
            envs: [("prod".to_string(), "prod-*".to_string()), ("Production – ui".to_string(), "ui-*".to_string())].into_iter().collect(),
            ..cfg("prod-1", &[("app", "https://app.example.com"), ("api", "https://api.example.com/health")])
        };
        set_deploy(&mut doc, &DeployConfig::default(), &d).unwrap();
        let after = doc.to_string();
        assert!(after.starts_with(before), "{after}");
        assert_eq!(parse_deploy(&after), Some(d));
        assert_eq!(crate::stack::parse_stack(&after), crate::stack::parse_stack(before));
        assert_ne!(crate::stack::parse_stack(before), Default::default());
        assert_eq!(crate::git::parse_protect(&after), crate::git::parse_protect(before));
        assert_eq!(serde_json::to_value(crate::git::parse_protect(&after)).unwrap()["patterns"], serde_json::json!(["dev", "release/*"]));
        assert!(!crate::github::parse_allow(&after).assign);
        let h = crate::health::parse_health_policy(&after);
        assert_eq!((h.nesting, h.long_fn), (Some(8), Some(120)));
        let m = crate::maint::parse_maint(&after);
        assert_eq!(m.trunk(), Some("dev"));
        assert_eq!(m, crate::maint::parse_maint(before));
    }
}
