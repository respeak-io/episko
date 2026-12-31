// The one place that knows how Episko and what it starts reach the network: the setting, the
// environment a child gets, the client and the raw dial Episko's own connections use.
// Imports nothing from the crate but platform.rs, so git.rs and everything above may call it.
// Setting, variables and what stays uncovered: docs/network.md.

use std::io::{Read, Write};
use std::net::{IpAddr, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use reqwest::Url;
use tauri::{AppHandle, Manager};

use crate::platform::sys_command;

// ---------- the wire ----------

/// A proxy variable Episko was started with.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub(crate) struct InheritedVar {
    pub name: String,
    pub value: String, // redacted
}

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub(crate) struct ProxyStatus {
    pub mode: String,                 // "env" | "manual"
    pub url: String,                  // `http://host:port`; kept while the mode is "env"
    pub bypass: String,               // comma separated, as normalised on save
    pub inherited: Vec<InheritedVar>, // what "env" means here; empty means a direct connection
    pub warnings: Vec<String>,        // e.g. a CIDR entry that agents and Node ignore
    pub error: Option<String>,        // set: the setting is unreadable and everything is blocked
}

impl Default for ProxyStatus {
    fn default() -> Self {
        Self { mode: "env".into(), url: String::new(), bypass: String::new(), inherited: vec![], warnings: vec![], error: None }
    }
}

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub(crate) struct ProxyProbe {
    pub target: String, // host:port
    pub ok: bool,
    pub via: String, // "proxy" | "direct"
    pub detail: String,
}

// ---------- the setting ----------

const CONFIG_FILE: &str = "proxy.json";
/// Where everything is sent while the setting cannot be read: a proxy nobody runs. Falling back
/// to a direct connection is the one thing a broken setting must not do.
const DEAD: &str = "http://127.0.0.1:9";
/// Both spellings of ::1, since Bun matches the bracketed one only, and literal addresses, since
/// Codex reads no ranges.
const LOOPBACK: [&str; 5] = ["localhost", "127.0.0.1", "::1", "[::1]", ".localhost"];
/// Lowercase first, which is what curl and Claude read first.
const PROXY_VARS: [&str; 6] = ["http_proxy", "https_proxy", "all_proxy", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"];
const NO_PROXY_VARS: [&str; 2] = ["no_proxy", "NO_PROXY"];

type Vars = Vec<(String, String)>;

/// proxy.json as it is on disk.
#[derive(serde::Serialize, serde::Deserialize)]
struct Saved {
    mode: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    bypass: String,
}

#[derive(Clone, Debug, Default, PartialEq)]
struct Setting {
    manual: bool,
    url: String,
    bypass: String,
    error: Option<String>, // set: `url` and `bypass` are not to be trusted
}

impl Setting {
    const ENV: Setting = Setting { manual: false, url: String::new(), bypass: String::new(), error: None };

    /// The proxy Episko itself imposes, with its bypass list. None: the environment decides.
    fn imposed(&self) -> Option<(&str, &str)> {
        match (&self.error, self.manual) {
            (Some(_), _) => Some((DEAD, "")),
            (None, true) => Some((&self.url, &self.bypass)),
            (None, false) => None,
        }
    }

    fn broken(why: impl std::fmt::Display) -> Self {
        Setting { error: Some(format!("the saved proxy setting cannot be used ({why}), so nothing connects until it is saved again")), ..Self::ENV }
    }

    fn read(dir: &Path) -> Self {
        let text = match std::fs::read_to_string(dir.join(CONFIG_FILE)) {
            Ok(t) => t,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Self::ENV,
            Err(e) => return Self::broken(e),
        };
        let made = serde_json::from_str(&text).map_err(|e| e.to_string()).and_then(|s: Saved| Self::new(&s.mode, &s.url, &s.bypass));
        made.unwrap_or_else(Self::broken)
    }

    /// In "env" mode the address is only remembered, so one that cannot be used is dropped
    /// rather than stored: it may hold a password.
    fn new(mode: &str, url: &str, bypass: &str) -> Result<Self, String> {
        let manual = match mode {
            "manual" => true,
            "env" => false,
            other => return Err(format!("unknown proxy mode {other:?}")),
        };
        let (url, bypass) = (clean_url(url), clean_bypass(bypass));
        if !manual {
            return Ok(Setting { url: url.unwrap_or_default(), bypass: bypass.unwrap_or_default(), ..Self::ENV });
        }
        Ok(Setting { manual, url: url?, bypass: bypass?, error: None })
    }

    fn write(&self, dir: &Path) -> Result<(), String> {
        let saved = Saved { mode: if self.manual { "manual" } else { "env" }.into(), url: self.url.clone(), bypass: self.bypass.clone() };
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let tmp = dir.join(format!("{CONFIG_FILE}.tmp"));
        std::fs::write(&tmp, serde_json::to_vec_pretty(&saved).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        std::fs::rename(tmp, dir.join(CONFIG_FILE)).map_err(|e| e.to_string())
    }

    fn status(&self, env: &Vars) -> ProxyStatus {
        let inherited: Vec<InheritedVar> = env
            .iter()
            .filter(|(k, v)| !v.is_empty() && PROXY_VARS.iter().chain(&NO_PROXY_VARS).any(|n| same_var(n, k)))
            // curl takes an address without a scheme, which `redact` would not know as a URL.
            .map(|(k, v)| InheritedVar { name: k.clone(), value: if v.contains("://") { redact(v) } else { redact(&format!("://{v}"))[3..].to_string() } })
            .collect();
        let mut warnings = vec![];
        if self.imposed().is_none() {
            for (k, v) in env.iter().filter(|(k, v)| !v.is_empty() && PROXY_VARS.iter().any(|n| same_var(n, k))) {
                if env_url(v).is_err() {
                    warnings.push(format!("{k} is not an address a proxy can have; some programs then connect directly"));
                }
            }
        } else if self.bypass == "*" {
            warnings.push("* on the bypass list sends every connection direct".into());
        } else if self.bypass.contains('/') {
            warnings.push("address ranges are for git and Episko itself; agents and Node still use the proxy for them".into());
        }
        let mode = if self.manual || self.error.is_some() { "manual" } else { "env" };
        ProxyStatus { mode: mode.into(), url: self.url.clone(), bypass: self.bypass.clone(), inherited, warnings, error: self.error.clone() }
    }

    /// `NO_PROXY` as children get it. `*` counts only on its own in curl.
    fn no_proxy(bypass: &str) -> String {
        if bypass == "*" { "*".into() } else { with_loopback(bypass) }
    }

    fn child_env(&self, env: &Vars) -> ChildEnv {
        let var = |k: &str| env.iter().find(|(n, v)| same_var(k, n) && !v.is_empty()).map(|(_, v)| v.as_str());
        let Some((url, bypass)) = self.imposed() else {
            // Also with no proxy in sight: one may come from Claude's own settings or a shell's rc
            // file, and it must not be handed what goes to our own port.
            // Each spelling keeps its own list, since tools differ in which they read first, and
            // a missing one stays missing: ours alone would hide the other's.
            let has = NO_PROXY_VARS.map(var);
            let set = NO_PROXY_VARS.iter().zip(has).filter(|(_, v)| v.is_some() || has == [None, None]);
            return ChildEnv {
                remove: vec![],
                set: set.map(|(k, v)| (k.to_string(), with_loopback(v.unwrap_or("")))).collect(),
            };
        };
        let none = Self::no_proxy(bypass);
        let remove = PROXY_VARS.iter().chain(&NO_PROXY_VARS).chain(&["NPM_CONFIG_PROXY", "NPM_CONFIG_HTTPS_PROXY", "NPM_CONFIG_NOPROXY"]);
        ChildEnv {
            remove: remove.map(|k| k.to_string()).collect(),
            // The lowercase spellings last: where names fold, one survives, and curl reads no HTTP_PROXY.
            set: [
                ("NODE_USE_ENV_PROXY", "1"), // Node's own fetch ignores the variables without it
                ("CARGO_HTTP_PROXY", url),
                ("npm_config_proxy", url),
                ("npm_config_https_proxy", url),
                ("npm_config_noproxy", &none),
                ("HTTP_PROXY", url),
                ("HTTPS_PROXY", url),
                ("NO_PROXY", &none),
                ("http_proxy", url),
                ("https_proxy", url),
                ("no_proxy", &none),
            ]
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .to_vec(),
        }
    }

    /// The way Episko's own HTTP client takes to `base`; None is direct.
    fn route(&self, base: &Url, env: &Vars) -> Result<Option<String>, String> {
        let host = base.host_str().ok_or("that address names no host")?;
        if let Some(e) = &self.error {
            return Err(e.clone());
        }
        if let Some((url, bypass)) = self.imposed() {
            return Ok((!bypassed(bypass, host)).then(|| url.to_string()));
        }
        let var = |names: &[&str]| names.iter().find_map(|n| env.iter().find(|(k, v)| same_var(n, k) && !v.is_empty())).map(|(_, v)| v.as_str());
        let names = if base.scheme() == "https" { ["https_proxy", "HTTPS_PROXY", "all_proxy", "ALL_PROXY"] } else { ["http_proxy", "HTTP_PROXY", "all_proxy", "ALL_PROXY"] };
        match var(&names) {
            Some(v) if !bypassed(var(&NO_PROXY_VARS).unwrap_or(""), host) => env_url(v).map(Some),
            _ => Ok(None),
        }
    }

    fn api_route(&self, host: &str) -> Result<ApiRoute, String> {
        if let Some(e) = &self.error {
            return Err(e.clone());
        }
        Ok(match self.imposed() {
            None => ApiRoute::System,
            Some((_, bypass)) if bypassed(bypass, host) => ApiRoute::Direct,
            Some((url, _)) => ApiRoute::Proxy(url.to_string()),
        })
    }

    fn dial(&self, host: &str, port: u16, timeout: Duration) -> Result<TcpStream, String> {
        if let Some(e) = &self.error {
            return Err(e.clone());
        }
        match self.imposed() {
            Some((url, bypass)) if !bypassed(bypass, host) => connect(url, host, port, timeout),
            _ => reach(host, port, timeout).map_err(|e| format!("cannot reach {host}:{port}: {e}")),
        }
    }
}

fn same_var(want: &str, name: &str) -> bool {
    if cfg!(windows) { want.eq_ignore_ascii_case(name) } else { want == name }
}

/// `http://host:port` out of what was typed, the only shape every program Episko starts can use.
fn clean_url(raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    let full = if raw.contains("://") { raw.to_string() } else { format!("http://{raw}") };
    let bad = || "write the proxy as http://host:port".to_string();
    let url = Url::parse(&full).map_err(|_| bad())?;
    if url.scheme().starts_with("socks") {
        return Err("a SOCKS proxy does not work here: Claude Code and the updater cannot use one. Give the address of an http:// proxy".into());
    }
    if url.scheme() == "https" {
        return Err("a proxy reached over https:// does not work here: several agents cannot use one. Give its http:// address; what goes through it is still encrypted".into());
    }
    if !url.username().is_empty() || url.password().is_some() || full.contains('@') {
        return Err("a proxy login cannot be stored here: every pane, npm script and transcript could read it. Run a local relay that logs in for you, such as cntlm or px, and give its address".into());
    }
    let host = url.host_str().unwrap_or("");
    let named = !host.is_empty() && host.chars().all(|c| c.is_ascii_alphanumeric() || ".-_:[]".contains(c));
    if url.scheme() != "http" || !named || url.path() != "/" || url.query().is_some() || url.fragment().is_some() {
        return Err(bad());
    }
    // The parser drops :80 as the default, but curl's default for a proxy is 1080.
    let port = full.trim_end_matches('/').rsplit_once(':').and_then(|(_, p)| p.parse::<u16>().ok()).filter(|p| *p > 0);
    let port = port.ok_or("the proxy's port is missing: write http://host:port")?;
    Ok(format!("http://{host}:{port}"))
}

/// A proxy variable as a client can use it, login and all.
fn env_url(v: &str) -> Result<String, String> {
    let full = if v.contains("://") { v.to_string() } else { format!("http://{v}") };
    match Url::parse(&full) {
        Ok(u) if u.scheme().starts_with("socks") => Err("the proxy variables name a SOCKS proxy, which this connection cannot use".into()),
        Ok(u) if matches!(u.scheme(), "http" | "https") && u.host_str().is_some() => Ok(full),
        _ => Err("the proxy variables do not hold a proxy's address".into()),
    }
}

/// One spelling of the bypass list that curl, Node, Go and Bun read alike.
fn clean_bypass(raw: &str) -> Result<String, String> {
    let mut out: Vec<String> = vec![];
    for e in raw.split(|c: char| c == ',' || c == ';' || c.is_whitespace()).filter(|e| !e.is_empty()) {
        let e = e.to_ascii_lowercase();
        if e == "*" {
            return Ok(e);
        }
        let e = e.strip_prefix("*.").map(|r| format!(".{r}")).unwrap_or(e);
        let bare = e.trim_matches(['[', ']']);
        let ok = match e.split_once('/') {
            Some((ip, bits)) => ip.parse::<IpAddr>().is_ok_and(|ip| bits.parse::<u8>().is_ok_and(|b| b <= width(ip))),
            None if bare.contains(':') && bare.parse::<IpAddr>().is_err() => return Err(format!("{e}: the bypass list takes a host without its port or scheme")),
            None => bare.contains(':') || e.chars().all(|c| c.is_ascii_alphanumeric() || ".-_".contains(c)) && e != ".",
        };
        if !ok {
            return Err(format!("{e} is not a host, a .domain or an address range"));
        }
        if !out.contains(&e) {
            out.push(e);
        }
    }
    Ok(out.join(","))
}

fn width(ip: IpAddr) -> u8 {
    if ip.is_ipv4() { 32 } else { 128 }
}

fn with_loopback(list: &str) -> String {
    let have: Vec<&str> = list.split(',').map(str::trim).filter(|e| !e.is_empty()).collect();
    if have.contains(&"*") {
        return list.to_string();
    }
    let missing = LOOPBACK.iter().filter(|l| !have.contains(l));
    have.iter().chain(missing).copied().collect::<Vec<_>>().join(",")
}

/// Whether `host` is reached without the proxy: the one matcher for every path in Rust.
fn bypassed(list: &str, host: &str) -> bool {
    let host = host.trim_matches(['[', ']']).trim_end_matches('.').to_ascii_lowercase();
    let ip = host.parse::<IpAddr>().ok();
    if host == "localhost" || host.ends_with(".localhost") || ip.is_some_and(|ip| ip.is_loopback()) {
        return true;
    }
    list.split(',').map(|e| e.trim().trim_matches(['[', ']']).to_ascii_lowercase()).filter(|e| !e.is_empty()).any(|e| match ip {
        _ if e == "*" => true,
        Some(ip) => match e.split_once('/') {
            Some((net, bits)) => net.parse().is_ok_and(|n| bits.parse().is_ok_and(|b| in_range(ip, n, b))),
            None => e.parse() == Ok(ip),
        },
        None => {
            let name = e.trim_start_matches('*').trim_start_matches('.');
            !name.is_empty() && (host == name || host.strip_suffix(name).is_some_and(|h| h.ends_with('.')))
        }
    })
}

fn in_range(ip: IpAddr, net: IpAddr, bits: u8) -> bool {
    let num = |ip| match ip {
        IpAddr::V4(a) => u128::from(u32::from(a)),
        IpAddr::V6(a) => u128::from(a),
    };
    let w = width(ip);
    w == width(net) && bits <= w && (num(ip) ^ num(net)).checked_shr(u32::from(w - bits)).unwrap_or(0) == 0
}

// ---------- what is in force ----------

static SETTING: Mutex<Setting> = Mutex::new(Setting::ENV);
static DIR: Mutex<Option<PathBuf>> = Mutex::new(None);

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// The setting, and the variables Episko itself was started with.
fn current() -> (Setting, Vars) {
    #[cfg(test)]
    if let Some(t) = tests::FAKE.with_borrow(|f| f.clone()) {
        return t;
    }
    let env = std::env::vars_os().map(|(k, v)| (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned()));
    (lock(&SETTING).clone(), env.collect())
}

/// Reads the setting. Runs before anything is spawned.
pub(crate) fn init(app: &AppHandle) {
    let Ok(dir) = app.path().app_config_dir() else { return };
    let s = Setting::read(&dir);
    match &s.error {
        Some(e) => log::error!("proxy: {e}"),
        None if s.manual => log::info!("proxy: {}", s.url),
        None => {}
    }
    *lock(&SETTING) = s;
    *lock(&DIR) = Some(dir);
}

/// Goes up with every change of setting, so a client built for the old one is not reused.
static GENERATION: AtomicU64 = AtomicU64::new(0);

pub(crate) fn generation() -> u64 {
    GENERATION.load(Ordering::SeqCst)
}

// ---------- commands ----------

#[tauri::command(async)]
pub(crate) fn proxy_status() -> ProxyStatus {
    let (s, env) = current();
    s.status(&env)
}

/// Everything already running keeps the environment it was started with.
#[tauri::command(async)]
pub(crate) fn proxy_save(mode: String, url: String, bypass: String) -> Result<ProxyStatus, String> {
    let s = Setting::new(&mode, &url, &bypass)?;
    let dir = lock(&DIR).clone().ok_or("no folder to keep the setting in")?;
    s.write(&dir).map_err(|e| format!("could not save the proxy setting: {e}"))?;
    *lock(&SETTING) = s;
    GENERATION.fetch_add(1, Ordering::SeqCst);
    Ok(proxy_status())
}

/// The hosts `proxy_check` tries beside github.com, as `host:port` or a base URL. hosts.rs hands
/// them down.
static TARGETS: Mutex<Vec<String>> = Mutex::new(Vec::new());

pub(crate) fn set_probe_targets(targets: Vec<String>) {
    *lock(&TARGETS) = targets;
}

#[tauri::command(async)]
pub(crate) fn proxy_check() -> Vec<ProxyProbe> {
    let targets = std::iter::once("github.com:443".to_string()).chain(lock(&TARGETS).clone());
    let running: Vec<_> = targets.map(|t| std::thread::spawn(move || probe(&t))).collect();
    running.into_iter().filter_map(|t| t.join().ok()).collect()
}

/// A whole request rather than a dial, so a proxy that re-signs certificates shows as one.
fn probe(target: &str) -> ProxyProbe {
    let base = match target {
        t if t.contains("://") => t.to_string(),
        t if t.ends_with(":443") => format!("https://{t}"),
        t => format!("http://{t}"),
    };
    let url = Url::parse(&base).ok();
    let shown = url.as_ref().and_then(|u| Some(format!("{}:{}", u.host_str()?, u.port_or_known_default()?)));
    let mut p = ProxyProbe { target: shown.unwrap_or_else(|| target.into()), ok: false, via: "direct".into(), detail: String::new() };
    let (s, env) = current();
    let route = url.ok_or("not an address".to_string()).and_then(|u| s.route(&u, &env));
    if !matches!(route, Ok(None)) {
        p.via = "proxy".into();
    }
    let sent = route.and_then(|r| client(r.as_deref())).and_then(|c| c.head(&base).timeout(Duration::from_secs(15)).send().map_err(failure));
    match sent {
        Err(e) => p.detail = e,
        Ok(r) if r.status() == 407 => p.detail = WANTS_LOGIN.into(),
        // Over plain http the proxy answers for a host it cannot reach.
        Ok(r) if p.via == "proxy" && base.starts_with("http://") && matches!(r.status().as_u16(), 502..=504) => {
            p.detail = format!("the proxy could not reach it (HTTP {})", r.status().as_u16());
        }
        Ok(r) => (p.ok, p.detail) = (true, format!("answered HTTP {}", r.status().as_u16())),
    }
    p
}

const WANTS_LOGIN: &str = "the proxy asks for a login, which Episko does not store; run a local relay that logs in for you, such as cntlm or px";

/// reqwest's own message stops at "error sending request"; the reason is down the chain.
fn failure(e: reqwest::Error) -> String {
    let mut parts = vec![e.to_string()];
    let mut at = std::error::Error::source(&e);
    while let Some(s) = at {
        parts.push(s.to_string());
        at = s.source();
    }
    let all = redact(&parts.join(": "));
    let low = all.to_ascii_lowercase();
    if low.contains("proxy authentication required") || low.contains("proxy authorization required") {
        WANTS_LOGIN.into()
    } else if low.contains("certificate") {
        format!("the certificate was not accepted; a proxy that inspects traffic signs its own, whose root this computer has to trust ({})", parts.last().unwrap_or(&all))
    } else {
        all
    }
}

// ---------- children ----------

/// What a child's environment needs: the removals first, then the sets in order. Windows folds
/// case, so a removal after a set of the other spelling would undo it.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct ChildEnv {
    pub remove: Vec<String>,
    pub set: Vec<(String, String)>,
}

pub(crate) fn child_env() -> ChildEnv {
    let (s, env) = current();
    s.child_env(&env)
}

/// [`child_env`] on a command built elsewhere. Last, after any copy of our own environment.
pub(crate) fn apply(cmd: &mut Command) {
    let env = child_env();
    for k in &env.remove {
        cmd.env_remove(k);
    }
    cmd.envs(env.set);
}

/// `sys_command` for a child that may reach the network. A purely local one keeps `sys_command`.
pub(crate) fn net_command<S: AsRef<std::ffi::OsStr>>(program: S) -> Command {
    let mut c = sys_command(program);
    apply(&mut c);
    c
}

/// The same for a shell script a terminal of its own runs, which inherits its login shell rather
/// than us, so what that shell exports is extended in place.
#[cfg_attr(windows, allow(dead_code))]
pub(crate) fn script_env() -> String {
    let (s, _) = current();
    if s.imposed().is_none() {
        let l = LOOPBACK.join(",");
        // `*` is everything only as an entry of its own; `*.corp` still needs ours.
        return format!(
            "if [ -z \"$no_proxy$NO_PROXY\" ]; then export no_proxy='{l}' NO_PROXY='{l}'; else\n\
             case \",$no_proxy,\" in ',,'|*',*,'*) ;; *) export no_proxy=\"$no_proxy,{l}\" ;; esac\n\
             case \",$NO_PROXY,\" in ',,'|*',*,'*) ;; *) export NO_PROXY=\"$NO_PROXY,{l}\" ;; esac\n\
             fi\n"
        );
    }
    let env = s.child_env(&vec![]);
    // `clean_url` and `clean_bypass` let no quote through.
    let sets: String = env.set.iter().map(|(k, v)| format!("export {k}='{v}'\n")).collect();
    format!("unset {}\n{sets}", env.remove.join(" "))
}

/// The `env` a Claude settings file needs so that a project's own settings cannot switch the
/// proxy off. None in "env" mode, where it would hide the user's own values.
pub(crate) fn claude_env() -> Option<serde_json::Value> {
    let (s, env) = current();
    s.imposed()?;
    Some(s.child_env(&env).set.into_iter().map(|(k, v)| (k, v.into())).collect::<serde_json::Map<_, _>>().into())
}

/// [`claude_env`] on a headless `claude`, inside the `--settings` JSON it already passes if any.
pub(crate) fn claude_args<S: AsRef<str>>(args: &[S]) -> Vec<String> {
    let mut args: Vec<String> = args.iter().map(|a| a.as_ref().to_string()).collect();
    let Some(env) = claude_env() else { return args };
    let at = args.iter().position(|a| a == "--settings").map(|i| i + 1);
    let had = at.and_then(|i| args.get(i)).and_then(|j| serde_json::from_str::<serde_json::Value>(j).ok()).filter(|v| v.is_object());
    match (at, had) {
        (Some(i), Some(mut v)) => {
            v["env"] = env;
            args[i] = v.to_string();
        }
        _ => args.extend(["--settings".to_string(), serde_json::json!({ "env": env }).to_string()]),
    }
    args
}

/// Run by git through a shell, once per connection. A way around that the user set up in their
/// own ssh config stays.
const SSH_VIA_PROXY: &str = r#"f() { if ssh -G "$@" 2>/dev/null | grep -qiE '^proxy(command|jump) '; then ssh -o BatchMode=yes "$@"; else ssh -o BatchMode=yes -o ProxyCommand="$EPISKO_PROXY_COMMAND" "$@"; fi; }; f"#;

/// Us as ssh's ProxyCommand, spelled out: ssh gives it to the user's login shell on unix, whatever
/// that is, and Windows' own ssh to no shell at all, so a variable in it may never be expanded.
fn proxy_command(exe: &str, windows: bool) -> String {
    let exe = exe.replace('%', "%%"); // ssh's own placeholders
    let exe = if windows { format!("\"{}\"", exe.replace('\\', "/")) } else { format!("'{}'", exe.replace('\'', r"'\''")) };
    format!("{exe} --proxy-connect %h %p")
}

/// What only git takes: `http.proxy` through its environment, which beats a repository's own
/// setting without showing in `ps`, and ssh's way through the proxy ([`connect_cli`]).
/// `git_cmd` calls this last, since it replaces the `GIT_SSH_COMMAND` set there.
pub(crate) fn git_env(cmd: &mut Command) {
    let (s, env) = current();
    let Some((url, bypass)) = s.imposed() else { return };
    // Appended: Episko's own environment may carry settings this way too.
    let n = env.iter().find(|(k, _)| k == "GIT_CONFIG_COUNT").and_then(|(_, v)| v.trim().parse::<usize>().ok()).unwrap_or(0);
    cmd.env("GIT_CONFIG_COUNT", (n + 1).to_string())
        .env(format!("GIT_CONFIG_KEY_{n}"), "http.proxy")
        .env(format!("GIT_CONFIG_VALUE_{n}"), url)
        .env("GIT_SSH_COMMAND", SSH_VIA_PROXY)
        .env("GIT_SSH_VARIANT", "ssh") // it cannot tell from a function's name
        .env("EPISKO_PROXY", url)
        .env("EPISKO_PROXY_BYPASS", bypass);
    if let Ok(exe) = std::env::current_exe() {
        cmd.env("EPISKO_PROXY_COMMAND", proxy_command(&exe.to_string_lossy(), cfg!(windows)));
    }
}

/// The same for an `ssh` Episko runs itself (Maintenance's server checks), before the host is
/// named. A way around in the user's own ssh config stays, as in [`SSH_VIA_PROXY`].
pub(crate) fn ssh_through(cmd: &mut Command, ssh: &Path, alias: &str) {
    let (s, _) = current();
    let Some((url, bypass)) = s.imposed() else { return };
    let own = sys_command(ssh).args(["-G", "--", alias]).stdin(std::process::Stdio::null()).output();
    if own.is_ok_and(|o| own_way(&String::from_utf8_lossy(&o.stdout))) {
        return;
    }
    // Without our own path ssh is given a command that fails: never a direct connection.
    let exe = std::env::current_exe().map(|e| e.to_string_lossy().into_owned()).unwrap_or_else(|_| "episko".into());
    cmd.arg("-o").arg(format!("ProxyCommand={}", proxy_command(&exe, cfg!(windows))));
    cmd.env("EPISKO_PROXY", url).env("EPISKO_PROXY_BYPASS", bypass);
}

/// Whether `ssh -G` names a proxy or a jump host of the user's.
fn own_way(config: &str) -> bool {
    config.lines().any(|l| {
        let l = l.to_ascii_lowercase();
        l.starts_with("proxycommand ") || l.starts_with("proxyjump ")
    })
}

/// `episko --proxy-connect <host> <port>`: ssh's ProxyCommand. Some(exit code) when that is what
/// we were started as, before anything of the app has run. There is no config folder to read
/// here, so `git_env` hands the setting over in the environment.
pub(crate) fn connect_cli(mut args: impl Iterator<Item = String>) -> Option<i32> {
    if args.next().as_deref() != Some("--proxy-connect") {
        return None;
    }
    let mut run = || {
        let (host, port) = (args.next().ok_or("no host")?, args.next().and_then(|p| p.parse().ok()).ok_or("no port")?);
        let var = |k| std::env::var(k).map_err(|_| format!("{k} is not set"));
        let s = Setting::new("manual", &var("EPISKO_PROXY")?, &var("EPISKO_PROXY_BYPASS")?)?;
        let sock = s.dial(&host, port, Duration::from_secs(20))?;
        pump(std::io::stdin(), std::io::stdout(), sock).map_err(|e| e.to_string())
    };
    Some(match run() {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("episko: {e}");
            1
        }
    })
}

/// Both ways until the far end closes; our own end of input only closes that half.
fn pump(mut from: impl Read + Send + 'static, mut to: impl Write, sock: TcpStream) -> std::io::Result<()> {
    let (mut up, mut down) = (sock.try_clone()?, sock);
    std::thread::spawn(move || {
        let _ = std::io::copy(&mut from, &mut up);
        let _ = up.shutdown(std::net::Shutdown::Write);
    });
    let mut buf = [0u8; 16 * 1024];
    loop {
        match down.read(&mut buf)? {
            0 => return Ok(()),
            n => to.write_all(&buf[..n])?,
        }
        to.flush()?; // stdout holds back a line that has no end
    }
}

// ---------- Episko's own connections ----------

/// What the updater does about a host: it keeps its own behaviour unless a proxy is imposed.
pub(crate) enum UpdaterRoute {
    Unchanged,
    Direct,
    Proxy(Url),
}

pub(crate) fn updater_route(host: &str) -> UpdaterRoute {
    match current().0.imposed() {
        None => UpdaterRoute::Unchanged,
        Some((_, bypass)) if bypassed(bypass, host) => UpdaterRoute::Direct,
        Some((url, _)) => UpdaterRoute::Proxy(Url::parse(url).unwrap_or_else(|_| Url::parse(DEAD).expect("a constant"))),
    }
}

/// A connected socket to `host:port`, through the manual proxy where one applies, which is then
/// also what resolves the name. In "env" mode always direct, as sync has always been.
pub(crate) fn dial(host: &str, port: u16, timeout: Duration) -> Result<TcpStream, String> {
    current().0.dial(host, port, timeout)
}

/// Every address the name has: a relay on `localhost` is often on 127.0.0.1 only, and ::1 is first.
fn reach(host: &str, port: u16, timeout: Duration) -> Result<TcpStream, String> {
    let addrs = (host.trim_matches(['[', ']']), port).to_socket_addrs().map_err(|e| format!("cannot resolve the name: {e}"))?;
    let mut last = "the name has no address".to_string();
    for a in addrs {
        match TcpStream::connect_timeout(&a, timeout) {
            Ok(s) => return Ok(s),
            Err(e) => last = e.to_string(),
        }
    }
    Err(last)
}

fn connect(proxy: &str, host: &str, port: u16, timeout: Duration) -> Result<TcpStream, String> {
    let host = host.trim_matches(['[', ']']);
    if host.is_empty() || host.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(format!("{host:?} is not a host"));
    }
    let (phost, pport) = proxy.trim_start_matches("http://").rsplit_once(':').and_then(|(h, p)| Some((h, p.parse().ok()?))).ok_or("the proxy has no port")?;
    let mut sock = reach(phost, pport, timeout).map_err(|e| format!("cannot reach the proxy {phost}:{pport}: {e}"))?;
    let to = if host.contains(':') { format!("[{host}]:{port}") } else { format!("{host}:{port}") };
    let io = |e: std::io::Error| format!("the proxy did not open a way to {to}: {e}");
    sock.set_read_timeout(Some(timeout)).map_err(io)?;
    sock.set_write_timeout(Some(timeout)).map_err(io)?;
    sock.write_all(format!("CONNECT {to} HTTP/1.1\r\nHost: {to}\r\n\r\n").as_bytes()).map_err(io)?;
    // A byte at a time: whatever follows the blank line is the far end's already.
    let (mut head, mut b, until) = (Vec::new(), [0u8; 1], Instant::now() + timeout);
    while !head.ends_with(b"\r\n\r\n") {
        if head.len() > 16 * 1024 || Instant::now() > until {
            return Err(format!("the proxy did not finish its answer about {to}"));
        }
        if sock.read(&mut b).map_err(io)? == 0 {
            return Err(format!("the proxy closed the connection to {to} without an answer"));
        }
        head.push(b[0]);
    }
    let line = String::from_utf8_lossy(&head).lines().next().unwrap_or("").to_string();
    match line.split_whitespace().nth(1).and_then(|c| c.parse::<u16>().ok()) {
        Some(200..=299) if line.starts_with("HTTP/") => {}
        Some(407) => return Err(WANTS_LOGIN.into()),
        Some(n) => return Err(format!("the proxy refused {to} (HTTP {n})")),
        None => return Err(format!("{phost}:{pport} does not answer like an HTTP proxy")),
    }
    sock.set_read_timeout(None).map_err(io)?;
    sock.set_write_timeout(None).map_err(io)?;
    Ok(sock)
}

/// How a request to a model's API leaves (headless_api.rs). Its client is async and reads the OS's
/// proxy settings while none is set here, which the others never do.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum ApiRoute {
    System,
    Direct,
    Proxy(String),
}

pub(crate) fn api_route(host: &str) -> Result<ApiRoute, String> {
    current().0.api_route(host)
}

/// rustls ships no crypto of its own and a client built without one panics. Deprecated for having
/// no post-quantum key exchange; aws-lc-rs, which has it, would add a C build on every platform.
#[allow(deprecated)]
pub(crate) fn ensure_crypto() {
    let _ = rustls::crypto::ring::default_provider().install_default(); // Err: one is installed
}

/// The client for a code host at `base_url`. Never follows a redirect (a followed POST can turn
/// into a GET) and never reads the OS proxy settings, which no child would see either.
pub(crate) fn http_client(base_url: &str) -> Result<reqwest::blocking::Client, String> {
    let (s, env) = current();
    let base = Url::parse(base_url).map_err(|e| format!("{base_url} is not an address: {e}"))?;
    client(s.route(&base, &env)?.as_deref())
}

fn client(proxy: Option<&str>) -> Result<reqwest::blocking::Client, String> {
    ensure_crypto();
    let mut b = reqwest::blocking::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(30));
    if let Some(p) = proxy {
        b = b.proxy(reqwest::Proxy::all(p).map_err(|e| format!("the proxy cannot be used: {}", redact(&e.to_string())))?);
    }
    b.build().map_err(|e| format!("no HTTP client: {e}"))
}

/// Credentials out of any URL in `text`. `git@` stays, being ssh's fixed user and no secret; a
/// lone user name goes, since a token is often written as one.
pub(crate) fn redact(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(i) = rest.find("://") {
        let (head, tail) = rest.split_at(i + 3);
        out.push_str(head);
        let end = tail.find(|c: char| c.is_whitespace() || "/?#'\"<>".contains(c)).unwrap_or(tail.len());
        // The last @: a password may hold one unescaped.
        rest = match tail[..end].rfind('@') {
            Some(at) if &tail[..at] != "git" => {
                out.push_str("***");
                &tail[at..]
            }
            _ => tail,
        };
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::net::{SocketAddr, TcpListener};
    use std::process::Stdio;
    use std::sync::Arc;

    thread_local! {
        /// Per thread, so no test sees another's proxy and none touches the process environment.
        pub(super) static FAKE: RefCell<Option<(Setting, Vars)>> = const { RefCell::new(None) };
    }

    fn under<T>(s: Setting, env: &[(&str, &str)], f: impl FnOnce() -> T) -> T {
        FAKE.set(Some((s, vars(env))));
        let r = f();
        FAKE.set(None);
        r
    }

    fn vars(v: &[(&str, &str)]) -> Vars {
        v.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    fn manual(url: &str, bypass: &str) -> Setting {
        Setting::new("manual", url, bypass).unwrap()
    }

    fn get<'a>(e: &'a ChildEnv, k: &str) -> Option<&'a str> {
        e.set.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str())
    }

    const L: &str = "localhost,127.0.0.1,::1,[::1],.localhost";

    #[test]
    fn credentials_leave_every_url_in_a_message() {
        for (raw, want) in [
            ("fatal: 'https://me:pw@h.example/o/r.git/' failed", "fatal: 'https://***@h.example/o/r.git/' failed"),
            ("http://ghp_token@h:3000/x and http://a:b@c", "http://***@h:3000/x and http://***@c"),
            ("https://u:p@ss@h/x", "https://***@h/x"),
            ("ssh://git@github.com/o/r", "ssh://git@github.com/o/r"),
            ("https://h/a@b", "https://h/a@b"),
            ("git@github.com: denied", "git@github.com: denied"),
            ("http://", "http://"),
            ("ü://ä:ö@ß", "ü://***@ß"),
        ] {
            assert_eq!(redact(raw), want);
        }
    }

    #[test]
    fn a_client_builds_and_follows_no_redirect() {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.server_addr());
        let t = std::thread::spawn(move || {
            let to = tiny_http::Header::from_bytes("Location", "/elsewhere").unwrap();
            server.recv().unwrap().respond(tiny_http::Response::empty(302).with_header(to)).unwrap();
        });
        let r = http_client(&base).unwrap().get(format!("{base}/x")).send().unwrap();
        assert_eq!(r.status().as_u16(), 302);
        t.join().unwrap();
    }

    #[test]
    fn only_a_plain_http_proxy_with_a_port_is_taken() {
        for (raw, want) in [
            ("http://proxy.corp:8080", "http://proxy.corp:8080"),
            (" proxy.corp:8080/ ", "http://proxy.corp:8080"),
            ("http://Proxy.Corp:80", "http://proxy.corp:80"),
            ("http://[::1]:3128", "http://[::1]:3128"),
        ] {
            assert_eq!(clean_url(raw).as_deref(), Ok(want), "{raw}");
        }
        for (raw, why) in [
            ("http://me:pw@proxy:8080", "relay"),
            ("me:pw@proxy:8080", "relay"),
            ("http://@proxy:8080", "relay"),
            ("https://proxy:8080", "https://"),
            ("socks5://proxy:1080", "SOCKS"),
            ("http://proxy", "port"),
            ("http://[::1]", "port"),
            ("http://proxy:0", "port"),
            ("http://proxy:8080/pac", "http://host:port"),
            ("http://it's:8080", "http://host:port"),
            ("ftp://proxy:21", "http://host:port"),
            ("", "http://host:port"),
        ] {
            let e = clean_url(raw).expect_err(raw);
            assert!(e.contains(why) && !e.contains("pw"), "{raw}: {e}");
        }
    }

    #[test]
    fn the_bypass_list_is_written_one_way() {
        assert_eq!(clean_bypass("*.Corp.test, nas.local\n10.0.0.0/8;::1 nas.local").unwrap(), ".corp.test,nas.local,10.0.0.0/8,::1");
        assert_eq!(clean_bypass("a.test, *").unwrap(), "*", "curl reads * only on its own");
        assert_eq!(clean_bypass("").unwrap(), "");
        for bad in ["host:8080", "http://host", "10.0.0.0/33", "a.test/8", "a*b", "it's", "."] {
            assert!(clean_bypass(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn the_matcher_knows_loopback_names_and_ranges() {
        let list = "corp.test,.lan,*.star.test,10.1.0.0/16,192.168.1.5,fd00::/8";
        for h in ["localhost", "a.localhost", "127.0.0.1", "127.9.9.9", "::1", "[::1]", "corp.test", "A.Corp.Test.", "nas.lan", "x.star.test", "10.1.200.3", "192.168.1.5", "fd12::1"] {
            assert!(bypassed(list, h), "{h}");
        }
        for h in ["github.com", "notcorp.test", "corp.test.evil", "10.2.0.1", "192.168.1.50", "fe80::1", "10.1.0.0.evil"] {
            assert!(!bypassed(list, h), "{h}");
        }
        assert!(bypassed("*", "github.com") && bypassed("0.0.0.0/0", "8.8.8.8"));
        assert!(!bypassed("", "github.com") && !bypassed("0.0.0.0/0", "::2"));
    }

    #[test]
    fn a_manual_proxy_replaces_every_inherited_variable() {
        let e = manual("http://p:1", "corp.test").child_env(&vars(&[("ALL_PROXY", "socks5://old"), ("no_proxy", "old")]));
        for k in ["http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY", "npm_config_proxy", "npm_config_https_proxy", "CARGO_HTTP_PROXY"] {
            assert_eq!(get(&e, k), Some("http://p:1"), "{k}");
        }
        for k in ["no_proxy", "NO_PROXY", "npm_config_noproxy"] {
            assert_eq!(get(&e, k), Some(format!("corp.test,{L}").as_str()), "{k}");
        }
        assert!(e.remove.contains(&"ALL_PROXY".into()) && e.remove.contains(&"all_proxy".into()) && get(&e, "ALL_PROXY").is_none());
        let last: Vec<&str> = e.set.iter().rev().take(3).map(|(k, _)| k.as_str()).collect();
        assert_eq!(last, ["no_proxy", "https_proxy", "http_proxy"], "the lowercase spelling is what survives folding");
        assert_eq!(get(&manual("http://p:1", "*").child_env(&vec![]), "no_proxy"), Some("*"));
    }

    #[test]
    fn an_inherited_proxy_only_gains_loopback() {
        let env = |v: &[(&str, &str)]| Setting::ENV.child_env(&vars(v));
        // None of ours is no proof that a child finds none: Claude's settings and rc files set them too.
        for vars in [&[("HTTPS_PROXY", "http://p:1")], &[("https_proxy", "")], &[("PATH", "/bin")]] {
            let e = env(vars);
            assert_eq!((get(&e, "no_proxy"), get(&e, "NO_PROXY"), e.set.len(), e.remove.len()), (Some(L), Some(L), 2, 0), "{vars:?}");
        }
        assert_eq!(get(&env(&[("http_proxy", "http://p:1"), ("no_proxy", "*")]), "no_proxy"), Some("*"));
        assert_eq!(get(&env(&[("NO_PROXY", "corp")]), "NO_PROXY"), Some(format!("corp,{L}").as_str()));
        // Windows folds the names: both spellings are one variable there, set twice to the same list.
        if cfg!(windows) {
            assert_eq!(get(&env(&[("NO_PROXY", "corp")]), "no_proxy"), Some(format!("corp,{L}").as_str()));
            return;
        }
        // Never one list for both: the tool that read the shorter one would skip the proxy.
        let e = env(&[("ALL_PROXY", "http://p:1"), ("no_proxy", "a"), ("NO_PROXY", "b, 127.0.0.1")]);
        assert_eq!(get(&e, "no_proxy"), Some(format!("a,{L}").as_str()));
        assert_eq!(get(&e, "NO_PROXY"), Some("b,127.0.0.1,localhost,::1,[::1],.localhost"));
        // Ours under the other name would hide theirs.
        let e = env(&[("http_proxy", "http://p:1"), ("NO_PROXY", "corp")]);
        assert_eq!((get(&e, "no_proxy"), e.set.len()), (None, 1));
    }

    #[test]
    fn a_setting_that_cannot_be_read_blocks_rather_than_goes_direct() {
        let dir = crate::testutil::scratch_dir();
        assert_eq!(Setting::read(&dir), Setting::ENV, "never saved is not broken");
        for bad in ["", "{", "[]", r#"{"mode":"manual"}"#, r#"{"mode":"system"}"#, r#"{"mode":"manual","url":"http://u:pw@p:1"}"#] {
            std::fs::write(dir.join(CONFIG_FILE), bad).unwrap();
            let s = Setting::read(&dir);
            assert_eq!(get(&s.child_env(&vec![]), "https_proxy"), Some(DEAD), "{bad}");
            assert_eq!(get(&s.child_env(&vec![]), "no_proxy"), Some(L), "telemetry still answers");
            assert!(s.dial("github.com", 443, Duration::from_secs(1)).is_err());
            assert!(s.route(&Url::parse("https://github.com").unwrap(), &vec![]).is_err());
            let st = s.status(&vec![]);
            assert!(st.mode == "manual" && st.error.is_some_and(|e| !e.contains("pw")), "{bad}");
        }
        let s = manual("p:1", "*.x");
        s.write(&dir).unwrap();
        assert_eq!(Setting::read(&dir), s);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn switching_off_remembers_the_address_but_never_a_password() {
        let s = Setting::new("env", "p:1", "a").unwrap();
        assert_eq!((s.url.as_str(), s.imposed()), ("http://p:1", None));
        assert_eq!(Setting::new("env", "http://u:pw@p:1", "").unwrap().url, "");
        assert!(Setting::new("auto", "", "").is_err());
    }

    #[test]
    fn the_status_shows_what_is_inherited_without_its_login() {
        let env = vars(&[("HTTPS_PROXY", "http://me:pw@p:1"), ("http_proxy", "me:pw@p:1"), ("NO_PROXY", "corp"), ("all_proxy", "http://"), ("HOME", "/x")]);
        let st = Setting::ENV.status(&env);
        let got: Vec<_> = st.inherited.iter().map(|v| (v.name.as_str(), v.value.as_str())).collect();
        assert_eq!(got, [("HTTPS_PROXY", "http://***@p:1"), ("http_proxy", "***@p:1"), ("NO_PROXY", "corp"), ("all_proxy", "http://")]);
        assert!(st.warnings.len() == 1 && st.warnings[0].starts_with("all_proxy"), "{:?}", st.warnings);
        assert_eq!(manual("p:1", "10.0.0.0/8").status(&vec![]).warnings.len(), 1);
    }

    #[test]
    fn a_models_api_keeps_the_oss_proxy_until_one_is_set_here() {
        assert_eq!(Setting::ENV.api_route("api.test"), Ok(ApiRoute::System));
        let s = manual("p:1", "*.corp");
        assert_eq!(s.api_route("api.test"), Ok(ApiRoute::Proxy("http://p:1".into())));
        assert_eq!(s.api_route("llm.corp"), Ok(ApiRoute::Direct));
        assert!(Setting::broken("x").api_route("api.test").is_err(), "never direct");
    }

    #[test]
    fn a_way_through_in_the_users_own_ssh_config_is_seen() {
        assert!(own_way("user git\nproxyjump bastion\n") && own_way("ProxyCommand nc %h %p\n"));
        assert!(!own_way("user git\nproxyusefdpass no\n"));
    }

    #[test]
    fn the_client_follows_the_variables_as_curl_would() {
        let env = vars(&[("https_proxy", "http://a:1"), ("ALL_PROXY", "socks5://b:2"), ("no_proxy", "corp.test")]);
        let r = |u: &str| Setting::ENV.route(&Url::parse(u).unwrap(), &env);
        assert_eq!(r("https://git.test/x"), Ok(Some("http://a:1".into())));
        assert_eq!(r("https://git.corp.test"), Ok(None));
        assert_eq!(r("http://127.0.0.1:3000"), Ok(None));
        assert!(r("http://git.test").is_err(), "a SOCKS proxy is refused, not skipped");
        assert_eq!(Setting::ENV.route(&Url::parse("https://git.test").unwrap(), &vec![]), Ok(None));
    }

    #[test]
    fn headless_claude_gets_the_proxy_in_its_settings() {
        let own = ["--settings", r#"{"disableAllHooks":true}"#, "prompt"];
        under(Setting::ENV, &[("https_proxy", "http://p:1")], || {
            assert_eq!(claude_args(&own), own, "the user's own values stay visible in env mode");
        });
        under(manual("p:1", ""), &[], || {
            let a = claude_args(&own);
            let v: serde_json::Value = serde_json::from_str(&a[1]).unwrap();
            assert_eq!((a.len(), &v["disableAllHooks"], &v["env"]["https_proxy"], &v["env"]["NO_PROXY"]), (3, &true.into(), &"http://p:1".into(), &L.into()));
            let a = claude_args(&["-p", "x"]);
            assert!(a[2] == "--settings" && a[3].contains("http://p:1"), "{a:?}");
        });
    }

    #[test]
    fn only_its_own_flag_makes_a_launch_the_ssh_helper() {
        let run = |a: &[&str]| connect_cli(a.iter().map(|s| s.to_string()));
        assert_eq!(run(&[]), None);
        assert_eq!(run(&["--other", "--proxy-connect"]), None);
        assert!(run(&["--proxy-connect"]).is_some_and(|c| c != 0), "no host to dial");
        assert!(run(&["--proxy-connect", "h", "22"]).is_some_and(|c| c != 0), "no setting, no direct dial");
    }

    // ---------- on the wire ----------

    fn serve(f: impl Fn(TcpStream) + Send + Sync + 'static) -> SocketAddr {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let at = l.local_addr().unwrap();
        let f = Arc::new(f);
        std::thread::spawn(move || {
            for s in l.incoming().flatten() {
                let f = f.clone();
                std::thread::spawn(move || f(s));
            }
        });
        at
    }

    fn head(s: &mut TcpStream) -> String {
        let (mut h, mut b) = (vec![], [0u8; 1]);
        while !h.ends_with(b"\r\n\r\n") && s.read(&mut b).is_ok_and(|n| n == 1) {
            h.push(b[0]);
        }
        String::from_utf8_lossy(&h).into_owned()
    }

    type Log = Arc<Mutex<Vec<String>>>;

    /// Knows the `.test` hosts, which nothing else resolves, and logs every first line.
    fn fake_proxy(hosts: HashMap<&'static str, SocketAddr>) -> (String, Log) {
        let log = Log::default();
        let seen = log.clone();
        let at = serve(move |mut s| {
            let h = head(&mut s);
            let first = h.lines().next().unwrap_or("").to_string();
            lock(&seen).push(first.clone());
            let target = first.split(' ').nth(1).unwrap_or("").to_string();
            let tunnel = first.starts_with("CONNECT ");
            let name = target.trim_start_matches("http://").split([':', '/']).next().unwrap_or("");
            let Some(mut far) = hosts.get(name).and_then(|a| TcpStream::connect(a).ok()) else {
                let _ = s.write_all(b"HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
                return;
            };
            if tunnel {
                let _ = s.write_all(b"HTTP/1.1 200 Connection established\r\n\r\n");
            } else {
                let _ = far.write_all(h.replacen("\r\n", "\r\nConnection: close\r\n", 1).as_bytes());
            }
            let _ = pump(s.try_clone().unwrap(), s, far);
        });
        (format!("http://{at}"), log)
    }

    fn origin(answer: &'static str) -> (SocketAddr, Log) {
        let log = Log::default();
        let seen = log.clone();
        let at = serve(move |mut s| {
            let h = head(&mut s);
            lock(&seen).push(h.lines().next().unwrap_or("").to_string());
            // Closing on an unread body is a reset, which curl reports as a failure.
            let body = h.lines().find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length: ")?.parse().ok());
            let _ = s.read_exact(&mut vec![0; body.unwrap_or(0)]);
            let _ = write!(s, "HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{answer}", answer.len());
        });
        (at, log)
    }

    fn run_with(mut c: Command, stdin: &str) -> std::process::Output {
        let mut c = c.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        c.stdin.take().unwrap().write_all(stdin.as_bytes()).unwrap();
        c.wait_with_output().unwrap()
    }

    /// Every way out of Episko that a test can drive: git, sync's socket and the code host client
    /// arrive through the proxy and nowhere else; the hooks and the statusLine never touch it.
    #[test]
    fn everything_goes_through_the_proxy_and_loopback_does_not() {
        let (git, git_log) = origin("0123456789012345678901234567890123456789\trefs/heads/main\n");
        let ws = serve(|s| {
            let _ = tungstenite::accept(s).map(|mut w| w.send("hello".into()));
        });
        let (forge, forge_log) = origin("{}");
        let (proxy, log) = fake_proxy(HashMap::from([("git.test", git), ("sync.test", ws), ("forge.test", forge)]));
        let taken = || std::mem::take(&mut *lock(&log));

        under(manual(&proxy, ""), &[], || {
            let mut c = crate::git::git_cmd(".", &["ls-remote", "http://git.test/o/r.git", "refs/heads/main"]);
            c.env("GIT_CONFIG_GLOBAL", if cfg!(windows) { "NUL" } else { "/dev/null" });
            let out = run_with(c, "");
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
            assert!(String::from_utf8_lossy(&out.stdout).contains("refs/heads/main"));
            let through = taken();
            assert!(!through.is_empty() && through.len() == lock(&git_log).len(), "{through:?}");

            let mut sock = crate::sync::open("ws://sync.test:7878/", &vec![]).unwrap();
            assert_eq!(sock.read().unwrap().to_text().unwrap(), "hello", "nothing of the far end's was eaten");
            assert_eq!(taken(), ["CONNECT sync.test:7878 HTTP/1.1"]);
            assert!(crate::sync::open("ws://unknown.test:1/", &vec![]).is_err_and(|e| e.contains("refused unknown.test:1")));
            taken();

            let r = http_client("http://forge.test").unwrap().get("http://forge.test/api/v1/version").send().unwrap();
            assert_eq!((r.status().as_u16(), taken().len(), lock(&forge_log).len()), (200, 1, 1));
            let e = http_client("https://other.test").unwrap().get("https://other.test/").send();
            assert!(e.is_err() && taken() == ["CONNECT other.test:443 HTTP/1.1"]);
            let p = probe("unknown.test:443");
            assert!(!p.ok && p.via == "proxy" && p.target == "unknown.test:443", "{p:?}");
            taken();

            // Loopback, by every path that has one.
            let l = format!("http://{forge}");
            http_client(&l).unwrap().get(&l).send().unwrap();
            let sid = format!("proxy-{}", std::process::id());
            let path = crate::telemetry::write_instrument_settings(forge.port(), &sid).unwrap();
            let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
            let _ = std::fs::remove_file(path);
            assert_eq!(v["env"]["https_proxy"], proxy.as_str());
            let before = lock(&forge_log).len();
            let leaf = &v["hooks"]["Stop"][0]["hooks"][0];
            let mut hook = Command::new(leaf["command"].as_str().unwrap());
            hook.args(leaf["args"].as_array().unwrap().iter().map(|a| a.as_str().unwrap()));
            let mut all = vec![hook];
            if cfg!(unix) {
                let mut c = Command::new("sh");
                c.args(["-c", v["statusLine"]["command"].as_str().unwrap()]);
                all.push(c);
            }
            let n = all.len();
            for mut c in all {
                // Only what would send it to the proxy, without the NO_PROXY a child also gets.
                c.env("http_proxy", &proxy).env("ALL_PROXY", &proxy).env_remove("no_proxy").env_remove("NO_PROXY");
                assert!(run_with(c, "{}").status.success());
            }
            assert_eq!(lock(&forge_log).len(), before + n);
            assert_eq!(taken(), Vec::<String>::new(), "loopback went to the proxy");
        });
    }

    #[test]
    fn a_proxy_that_refuses_is_named_and_nothing_it_says_next_is_lost() {
        for (answer, want) in [
            ("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n", "relay"),
            ("HTTP/1.1 403 Forbidden\r\n\r\n", "HTTP 403"),
            ("SSH-2.0-OpenSSH\r\n\r\n", "HTTP proxy"),
            ("HTTP/1.1 200", "without an answer"),
        ] {
            let at = serve(move |mut s| {
                head(&mut s);
                let _ = s.write_all(answer.as_bytes());
            });
            let e = connect(&format!("http://{at}"), "far.test", 22, Duration::from_secs(5)).unwrap_err();
            assert!(e.contains(want), "{answer:?}: {e}");
        }
        let at = serve(|mut s| {
            head(&mut s);
            let _ = s.write_all(b"HTTP/1.0 200 OK\r\nX-Y: z\r\n\r\nSSH-2.0-far\n");
        });
        let sock = connect(&format!("http://{at}"), "::2", 22, Duration::from_secs(5)).unwrap();
        let mut out = vec![];
        pump(std::io::empty(), &mut out, sock).unwrap();
        assert_eq!(out, b"SSH-2.0-far\n");
        assert!(connect(&format!("http://{at}"), "a\r\nX: y", 22, Duration::from_secs(5)).is_err());
    }

    /// Real git driving a stand-in ssh, which records the options it was really given.
    #[cfg(unix)]
    #[test]
    fn git_over_ssh_gets_the_proxy_unless_the_user_has_a_way_of_their_own() {
        use std::os::unix::fs::PermissionsExt;
        let dir = crate::testutil::scratch_dir();
        let ssh = dir.join("ssh");
        let mut got = vec![];
        for config in ["hostname x", "proxyjump bastion"] {
            std::fs::write(&ssh, format!("#!/bin/sh\n[ \"$1\" = -G ] && {{ echo '{config}'; exit; }}\nprintf '%s\\n' \"$@\" \"$EPISKO_PROXY\" > \"{}/args\"\n", dir.display())).unwrap();
            std::fs::set_permissions(&ssh, std::fs::Permissions::from_mode(0o755)).unwrap();
            under(manual("p:1", ""), &[], || {
                let mut c = crate::git::git_cmd(".", &["ls-remote", "ssh://git@far.test:2222/o/r"]);
                c.env("PATH", format!("{}:/usr/bin:/bin:{}", dir.display(), crate::platform::augmented_path()));
                run_with(c, "");
            });
            got.push(std::fs::read_to_string(dir.join("args")).unwrap());
        }
        let us = proxy_command(&std::env::current_exe().unwrap().to_string_lossy(), false);
        assert!(got[0].contains(&format!("ProxyCommand={us}\n")) && got[0].contains("http://p:1"), "{}", got[0]);
        assert!(!got[1].contains("ProxyCommand"), "{}", got[1]);
        for g in &got {
            assert!(g.contains("BatchMode=yes") && g.contains("2222\ngit@far.test\ngit-upload-pack '/o/r'"), "{g}");
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn ssh_is_given_our_path_and_no_variable_to_expand() {
        let win = proxy_command(r"C:\Program Files\100%\episko.exe", true);
        assert_eq!(win, r#""C:/Program Files/100%%/episko.exe" --proxy-connect %h %p"#);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let dir = crate::testutil::scratch_dir();
            let exe = dir.join("it's $HOME `x` \"q\" 5%");
            std::fs::write(&exe, "#!/bin/sh\necho \"$@\"\n").unwrap();
            std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
            // As ssh does: its placeholders filled in, then `exec` in the login shell.
            let line = proxy_command(&exe.to_string_lossy(), false).replace("%h", "far.test").replace("%p", "22").replace("%%", "%");
            let mut c = Command::new("sh");
            c.args(["-c", &format!("exec {line}")]);
            let out = run_with(c, "");
            assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "--proxy-connect far.test 22", "{}", String::from_utf8_lossy(&out.stderr));
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    #[test]
    fn git_config_from_the_environment_is_added_to_not_replaced() {
        let asked = |env: &[(&str, &str)]| {
            under(manual("p:1", ""), env, || {
                let mut c = Command::new("git");
                git_env(&mut c);
                let set = |k: &str| c.get_envs().find(|(n, _)| *n == k).and_then(|(_, v)| Some(v?.to_string_lossy().into_owned()));
                (set("GIT_CONFIG_COUNT"), set("GIT_CONFIG_KEY_0"), set("GIT_CONFIG_KEY_2"))
            })
        };
        assert_eq!(asked(&[]), (Some("1".into()), Some("http.proxy".into()), None));
        assert_eq!(asked(&[("GIT_CONFIG_COUNT", "2")]), (Some("3".into()), None, Some("http.proxy".into())));
        let mut c = Command::new("git");
        under(Setting::ENV, &[("https_proxy", "http://p:1")], || git_env(&mut c));
        assert_eq!(c.get_envs().count(), 0);
    }

    /// The `.command` script, run the way Terminal does: on top of whatever its shell exported.
    #[cfg(unix)]
    #[test]
    fn a_terminals_own_exports_survive_the_script() {
        let run = |s: Setting, env: &[(&str, &str)]| {
            let script = under(s, &[], script_env) + "echo \"$https_proxy|$ALL_PROXY|$no_proxy|$NO_PROXY\"";
            let mut c = Command::new("sh");
            c.args(["-c", &script]).env_clear().envs(env.iter().copied());
            String::from_utf8(run_with(c, "").stdout).unwrap().trim().to_string()
        };
        assert_eq!(run(Setting::ENV, &[]), format!("||{L}|{L}"), "a proxy may come from elsewhere yet");
        assert_eq!(run(Setting::ENV, &[("NO_PROXY", "corp")]), format!("|||corp,{L}"));
        assert_eq!(run(Setting::ENV, &[("no_proxy", "a,*"), ("NO_PROXY", "*.corp.test")]), format!("||a,*|*.corp.test,{L}"), "a wildcard host is not everything");
        assert_eq!(run(Setting::ENV, &[("https_proxy", "http://p")]), format!("http://p||{L}|{L}"));
        assert_eq!(run(Setting::ENV, &[("ALL_PROXY", "p"), ("NO_PROXY", "corp")]), format!("|p||corp,{L}"));
        assert_eq!(run(Setting::ENV, &[("ALL_PROXY", "p"), ("no_proxy", "*")]), "|p|*|");
        assert_eq!(run(manual("p:1", "corp"), &[("ALL_PROXY", "old"), ("NO_PROXY", "x")]), format!("http://p:1||corp,{L}|corp,{L}"));
    }

    // ---------- the source ----------

    /// Programs that reach no network, or whose own service does it for them.
    const LOCAL: [&str; 20] = [
        "\"kill\"", "\"taskkill\"", "\"where\"", "\"which\"", "\"ps\"", "\"open\"", "\"xdg-open\"", "\"osascript\"", "\"tccutil\"",
        "\"/usr/bin/log\"", "\"/usr/bin/security\"", "\"/usr/bin/caffeinate\"", "\"docker\"", "\"cmd.exe\"", "\"sleep\"",
        "\"ssh\"", "ssh", // `ssh -G` prints the config
        "&shell", "probe", // asking a shell for PATH, a tool for its version
        "format!(r\"{sysroot}\\explorer.exe\")",
    ];

    /// A new way to start a program has to be classified: `net_command`, a builder that applies
    /// the proxy itself, or the list above.
    #[test]
    fn every_network_child_gets_the_proxy() {
        let mut bad = vec![];
        for f in std::fs::read_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("src")).unwrap() {
            let p = f.unwrap().path();
            let name = p.file_name().unwrap().to_string_lossy().into_owned();
            if name == "testutil.rs" || p.extension().is_none_or(|x| x != "rs") {
                continue;
            }
            let text = std::fs::read_to_string(&p).unwrap();
            let text = text.split("\nmod tests {").next().unwrap();
            bad.extend(unproxied(text).into_iter().map(|b| format!("{name}: {b}")));
        }
        assert!(bad.is_empty(), "these start a program without the proxy; use proxy::net_command or add them to LOCAL:\n{}", bad.join("\n"));
    }

    /// Function by function: a raw spawn is fine where the proxy is laid over the same command.
    /// The two builders that return a bare command count as raw spawns where they are called.
    fn unproxied(text: &str) -> Vec<String> {
        let mut fns: Vec<Vec<&str>> = vec![vec![]];
        for line in text.lines().filter(|l| !l.trim_start().starts_with("//")) {
            let l = line.trim_start().trim_start_matches("pub(crate) ").trim_start_matches("pub ").trim_start_matches("async ");
            if l.starts_with("fn ") {
                fns.push(vec![]);
            }
            fns.last_mut().unwrap().push(line);
        }
        let mut bad = vec![];
        for f in fns {
            let head = f.first().map_or("", |l| l.trim());
            let builder = ["fn argv_command(", "fn bare_command(", "fn sys_command<", "fn net_command<"].iter().any(|b| head.contains(b));
            if builder || f.iter().any(|l| l.contains("proxy::apply(") || l.contains("pane_env(&mut")) {
                continue;
            }
            for l in &f {
                for tok in ["sys_command(", "Command::new(", "CommandBuilder::new(", "argv_command(", "bare_command("] {
                    let Some(i) = l.find(tok) else { continue };
                    let arg = &l[i + tok.len()..];
                    if !LOCAL.iter().any(|a| arg.strip_prefix(a).is_some_and(|r| r.starts_with(')'))) {
                        bad.push(l.trim().to_string());
                        break;
                    }
                }
            }
        }
        bad
    }

    #[test]
    fn the_scan_sees_a_spawn_nobody_classified() {
        assert_eq!(unproxied("fn a() {\n    sys_command(\"curl\").output();\n}\nfn b() {\n    net_command(\"curl\");\n}\n").len(), 1);
        assert_eq!(unproxied("pub(crate) fn a() {\n    let mut c = argv_command(&bin, x);\n}\n").len(), 1);
        assert_eq!(unproxied("fn a() {\n    let mut c = Command::new(bin);\n    crate::proxy::apply(&mut c);\n}\n").len(), 0);
    }
}
