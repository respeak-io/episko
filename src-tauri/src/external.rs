// External (non-Episko) Claude Code sessions (docs/sessions.md), read from Claude's registry
// at `~/.claude/sessions/<pid>.json`. Ours are filtered out by pid, never by session id, which
// /resume and /clear rewrite. Listing is portable via `ProcTable`; only focusing is per OS.

use std::collections::{HashMap, HashSet};

use tauri::State;

// Only the macOS focus path uses `ps_one`; an unconditional import is unused on Windows.
#[cfg(not(windows))]
use crate::platform::ps_one;
use crate::git::git_repo_info;
use crate::platform::{home_dir, norm_path};
use crate::AppState;

#[derive(serde::Serialize)]
pub(crate) struct ExternalSession {
    pid: u32,
    session_id: String,
    cwd: String,
    name: String,
    status: String,
    status_updated_at: Option<i64>,
    started_at: Option<i64>,
    version: String,
    repo_root: Option<String>, // main worktree root, what the sidebar groups by; None outside a repo
    branch: Option<String>, // None when detached or not a repo
}

/// A snapshot of the process table (pid → parent + name) via `sysinfo`: no `ps` child, and
/// only the bare list is refreshed, since the frontend polls this every ~3s.
pub(crate) struct ProcTable {
    /// pid → (ppid, lowercased process name)
    procs: std::collections::HashMap<u32, (Option<u32>, String)>,
    /// pid → start time (epoch secs); absent when the OS would not say
    started: std::collections::HashMap<u32, u64>,
}

impl ProcTable {
    fn snapshot() -> Self {
        use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};
        let mut sys = System::new();
        sys.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing(),
        );
        let procs = sys
            .processes()
            .iter()
            .filter(|(pid, _)| !crate::wake::is_waiter(pid.as_u32()))
            .map(|(pid, p)| {
                (
                    pid.as_u32(),
                    (p.parent().map(|pp| pp.as_u32()), p.name().to_string_lossy().to_lowercase()),
                )
            })
            .collect();
        let started = sys
            .processes()
            .iter()
            .filter(|(_, p)| p.start_time() > 0)
            .map(|(pid, p)| (pid.as_u32(), p.start_time()))
            .collect();
        Self { procs, started }
    }

    /// `pid`'s parent, or None at the root. Windows keeps a dead parent's pid as the ppid, so a
    /// parent that started AFTER its child is a reused pid: an unrelated process, not an ancestor.
    /// A child whose start time is hidden (wininit, services) cannot prove the order, so its
    /// dead ppid reused by a pane once made every Windows service that pane's "server".
    fn parent(&self, pid: u32) -> Option<u32> {
        let ppid = self.procs.get(&pid)?.0?;
        if ppid <= 1 || ppid == pid {
            return None;
        }
        match (self.started.get(&pid), self.started.get(&ppid)) {
            (Some(child), Some(parent)) if parent > child => None,
            (None, Some(_)) => None,
            _ => Some(ppid),
        }
    }

    /// Guards stale registry files and pid reuse. Loose match: `claude`, `claude.exe`,
    /// and a self-update's `claude.exe.old.<ts>`.
    fn is_live_claude(&self, pid: u32) -> bool {
        self.procs.get(&pid).is_some_and(|(_, name)| name.contains("claude"))
    }

    /// Walks the ppid chain. The cap also bounds the ppid cycles Windows produces after pid reuse.
    fn is_descendant_of(&self, pid: u32, ancestor: u32) -> bool {
        let mut cur = pid;
        for _ in 0..24 {
            if cur == ancestor {
                return true;
            }
            match self.parent(cur) {
                Some(ppid) => cur = ppid,
                None => return false,
            }
        }
        false
    }
}

// ---------- which ports our sessions are actually listening on ----------

// camelCase: the frontend reads `sessionId`; snake_case filed every port under `undefined`.
#[derive(serde::Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SessionPort {
    session_id: String, // the pane whose PTY child this socket descends from
    port: u16,
    pid: u32, // the leaf holding the socket, several hops below the pane
    name: String, // that leaf's name (node.exe), not what the user or agent ran
    orphan: bool, // its pane is gone: attributed from `AppState.seen_ports`, not ancestry
}

/// One row per (session, port): a server bound "everywhere" is several listeners (`0.0.0.0`,
/// `[::]`, `127.0.0.1`, a LAN address). Lowest pid wins so the row is stable across polls.
fn dedupe_ports(mut found: Vec<SessionPort>) -> Vec<SessionPort> {
    found.sort_by(|a, b| {
        (a.session_id.as_str(), a.port, a.pid).cmp(&(b.session_id.as_str(), b.port, b.pid))
    });
    found.dedup_by(|a, b| a.session_id == b.session_id && a.port == b.port);
    found
}

/// Every TCP port listened on by a descendant of a pane's PTY child: the kernel's answer,
/// the only one that sees a server nobody announced. A listener whose pane has since exited
/// is kept as an orphan only if a poll saw it under that pane first (`AppState.seen_ports`),
/// since ancestry dies with the pane. Spawn-free on every OS, because it is polled.
fn session_ports(state: &AppState, roster: &[(String, u32)], table: &ProcTable) -> Vec<SessionPort> {
    let mut seen = state.seen_ports.lock().unwrap();
    // With no panes and nothing remembered the whole scan is skipped.
    if roster.is_empty() && seen.is_empty() {
        return Vec::new();
    }
    let Ok(all) = listeners::get_all() else { return Vec::new() };
    let mut found = Vec::new();
    for l in all {
        // Listening TCP only: SSDP, NetBIOS and mDNS are UDP and would read as dev servers.
        if l.protocol != listeners::Protocol::TCP || l.state != listeners::SocketState::Listen {
            continue;
        }
        let key = (l.process.pid, l.socket.port());
        let owner = roster
            .iter()
            .find(|(_, root)| table.is_descendant_of(l.process.pid, *root))
            .map(|(id, _)| (id.clone(), false))
            .or_else(|| seen.get(&key).map(|id| (id.clone(), true)));
        let Some((id, orphan)) = owner else { continue };
        found.push(SessionPort { session_id: id, port: key.1, pid: key.0, name: l.process.name.clone(), orphan });
    }
    // Forget a closed listener at once, so a reused pid can never inherit a dead pane's port.
    seen.clear();
    for p in &found {
        seen.insert((p.pid, p.port), p.session_id.clone());
    }
    dedupe_ports(found)
}

fn pane_roots(state: &AppState) -> Vec<(String, u32)> {
    state.sessions.lock().unwrap().iter().filter_map(|(id, s)| s.pid.map(|p| (id.clone(), p))).collect()
}

/// Kill the process listening on `port` and its descendants; true once the port is free.
/// Refused unless `pid` holds that port right now AND is ours (under a live pane, or an
/// orphan `session_ports` saw under one), so a stale row cannot kill a pid that was reused.
#[tauri::command]
pub(crate) async fn kill_listener(state: State<'_, AppState>, pid: u32, port: u16) -> Result<bool, String> {
    let holds = |pid: u32, port: u16| {
        listeners::get_all().is_ok_and(|all| {
            all.iter().any(|l| {
                l.protocol == listeners::Protocol::TCP
                    && l.state == listeners::SocketState::Listen
                    && l.process.pid == pid
                    && l.socket.port() == port
            })
        })
    };
    if !holds(pid, port) {
        return Err(format!("nothing with pid {pid} is listening on port {port} any more"));
    }
    let roster = pane_roots(&state);
    let table = ProcTable::snapshot();
    let ours = roster.iter().any(|(_, root)| table.is_descendant_of(pid, *root))
        || state.seen_ports.lock().unwrap().contains_key(&(pid, port));
    if !ours {
        return Err(format!("pid {pid} was not started from an Episko pane"));
    }
    tauri::async_runtime::spawn_blocking(move || {
        if !crate::platform::kill_pid_tree(pid) {
            return Err(format!("could not kill pid {pid}"));
        }
        // taskkill and kill -9 return before the socket closes; give it a moment.
        for _ in 0..15 {
            if !holds(pid, port) {
                return Ok(true);
            }
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        Ok(false)
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------- processes a pane left behind ----------

/// A process once seen under a pane. The start time is what tells it from a later process
/// that reused its pid.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SeenProc {
    session_id: String,
    started: u64,
    /// Spared by a safe close: the user's now, never *Left behind* (`carry_out`).
    kept: bool,
}

/// A process tree still running after it lost its pane: the pane closed, or the parent
/// that tied it to one died (Windows never kills a child with its parent). `session_id` is
/// None for one no poll saw under a pane, found by its folder instead (`root`).
#[derive(serde::Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LeftBehind {
    pid: u32, // the top of the tree; killing it with its descendants ends the lot
    started: u64,
    session_id: Option<String>,
    root: Option<String>,
    procs: Vec<ProcInfo>,
}

/// Everything running under one live pane: `procs` its descendants, `root` the pane's own process.
/// `started` is the root's, so the frontend can tell what the agent launched with itself from what came later.
#[derive(serde::Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PaneProcs {
    session_id: String,
    started: u64,
    procs: Vec<ProcInfo>,
    root: Option<ProcInfo>, // the pane's own process (the agent, the shell): its CPU is the session's
}

#[derive(serde::Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProcInfo {
    pid: u32,
    ppid: Option<u32>,
    started: u64,
    name: String,
    cmd: Vec<String>,
    cwd: String,
    mem: u64, // bytes resident
    cpu: f32, // percent of ONE core since the last poll (`cpu_mark`); 0 on a process's first poll
}

/// What a stray dev tree has at its top: a runtime, or the task runner that stays its parent
/// (`uv run uvicorn`, `just dev`). Only these are matched by folder, since an editor's own
/// processes carry the project path too and must never be accused.
const RUNTIMES: &[&str] = &[
    "node", "bun", "deno", "python", "python3", "pythonw", "ruby", "java", "dotnet", "cargo", "go", "php", "esbuild",
    "uv", "uvx", "just", "make",
];

fn is_runtime(name: &str) -> bool {
    let stem = name.strip_suffix(".exe").unwrap_or(name);
    RUNTIMES.contains(&stem)
}

impl ProcTable {
    /// The pane a process currently runs under, never the pane's own root process.
    fn pane_of<'a>(&self, pid: u32, roster: &'a [(String, u32)]) -> Option<&'a str> {
        roster
            .iter()
            .find(|(_, root)| pid != *root && self.is_descendant_of(pid, *root))
            .map(|(id, _)| id.as_str())
    }

    /// Lost its parent: the recorded ppid is dead or reused, or (POSIX) init adopted it.
    fn orphaned(&self, pid: u32) -> bool {
        // No start time means no way to tell a dead parent from an unprovable one.
        if !self.started.contains_key(&pid) {
            return false;
        }
        match self.procs.get(&pid).and_then(|p| p.0) {
            Some(ppid) if ppid <= 1 => cfg!(not(windows)),
            Some(_) => self.parent(pid).is_none_or(|pp| !self.procs.contains_key(&pp)),
            None => false,
        }
    }

    fn subtree(&self, top: u32) -> Vec<u32> {
        let mut out: Vec<u32> = self.procs.keys().copied().filter(|&p| self.is_descendant_of(p, top)).collect();
        out.sort_unstable();
        out
    }
}

/// Records every process now under a pane, forgets the ones that exited (or whose pid was
/// reused), and returns the tops of the recorded trees no live pane holds any more.
fn track_left(table: &ProcTable, roster: &[(String, u32)], seen: &mut HashMap<u32, SeenProc>) -> Vec<u32> {
    let started = |pid: u32| table.started.get(&pid).copied().unwrap_or(0);
    for &pid in table.procs.keys() {
        if let Some(id) = table.pane_of(pid, roster) {
            seen.insert(pid, SeenProc { session_id: id.to_string(), started: started(pid), kept: false });
        }
    }
    seen.retain(|&pid, s| table.procs.contains_key(&pid) && started(pid) == s.started);
    let left: HashSet<u32> =
        seen.iter().filter(|(&p, s)| !s.kept && table.pane_of(p, roster).is_none()).map(|(&p, _)| p).collect();
    let mut tops: Vec<u32> =
        left.iter().copied().filter(|&p| table.parent(p).is_none_or(|pp| !left.contains(&pp))).collect();
    tops.sort_unstable();
    tops
}

// ---------- what closing a pane ends (docs/sessions.md § Closing a pane) ----------

/// One pane about to be ended: its own processes (the PTY child, a provider runtime),
/// on Windows every pid its job holds, and the folder it runs in.
pub(crate) struct PaneEnd {
    pub(crate) session: String,
    pub(crate) roots: Vec<u32>,
    pub(crate) job: Vec<u32>,
    pub(crate) dir: Option<String>,
}

/// What a plan may spare: nothing unless `safe`, and never what runs from or sits in
/// `remove`, a folder about to be deleted (a worktree's removal).
#[derive(Default)]
pub(crate) struct Rule {
    pub(crate) safe: bool,
    pub(crate) remove: Option<String>,
}

/// One row of `kill_plan`: what closing its pane ends, or spares and why. A root is never spared.
#[derive(serde::Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlannedProc {
    session: String,
    pid: u32,
    started: u64,
    name: String,
    cmd: String,
    runtime_secs: u64,
    root: bool,
    spared: bool,
    why: Option<String>,
}

impl PlannedProc {
    /// pid and start time: one process, whatever reused the pid since.
    pub(crate) fn key(&self) -> (u32, u64) {
        (self.pid, self.started)
    }
}

/// What the safe mode leaves alone by name: an editor, a browser, a file manager.
const APPS: &[(&str, &str)] = &[
    ("code", "VS Code"), ("code - insiders", "VS Code Insiders"), ("cursor", "Cursor"), ("windsurf", "Windsurf"),
    ("zed", "Zed"), ("idea", "IntelliJ IDEA"), ("idea64", "IntelliJ IDEA"), ("webstorm", "WebStorm"),
    ("webstorm64", "WebStorm"), ("pycharm", "PyCharm"), ("pycharm64", "PyCharm"), ("chrome", "Chrome"),
    ("google chrome", "Chrome"), ("msedge", "Edge"), ("microsoft edge", "Edge"), ("firefox", "Firefox"),
    ("brave", "Brave"), ("brave browser", "Brave"), ("arc", "Arc"), ("safari", "Safari"),
    ("explorer", "File Explorer"), ("finder", "Finder"),
];

/// Bundles a pane's own tooling runs from, which a Mac app's bundle path would otherwise spare.
const TERMINAL_APPS: &[&str] = &["terminal", "iterm", "iterm2", "ghostty", "wezterm", "alacritty", "kitty", "warp"];

/// Bundles that are a runtime, not an app: a framework Python, Cypress's headless runner, Electron.
const BUNDLE_RUNTIMES: &[&str] = &["python", "cypress", "electron"];

/// The outermost `.app` a process runs from, when its executable is a bundle binary and that app
/// is installed where apps live. A bundle inside a `.framework` or `node_modules` is a runtime.
fn app_bundle(exe: &str) -> Option<&str> {
    let path = exe.split_once(".app/Contents/MacOS/")?.0;
    if path.contains(".framework/") || path.contains("/node_modules/") {
        return None;
    }
    let first = path.find(".app/").map_or(path, |i| &path[..i]);
    let (dir, name) = first.rsplit_once('/')?;
    let low = name.to_lowercase();
    let installed = dir.ends_with("/Applications") || dir.contains("/Applications/");
    let tooling = low.starts_with("episko") || TERMINAL_APPS.contains(&low.as_str()) || BUNDLE_RUNTIMES.contains(&low.as_str());
    (installed && !name.is_empty() && !tooling).then_some(name)
}

/// A build daemon other panes share: Gradle, Kotlin, turbo, nx, sccache's server.
fn is_daemon(stem: &str, args: &[String]) -> bool {
    let line = args.join(" ").to_lowercase().replace('\\', "/");
    let arg = |a: &str| args.iter().skip(1).any(|x| x == a);
    line.contains("gradledaemon")
        || line.contains("kotlincompiledaemon")
        || line.contains("nx/src/daemon")
        || stem == "turbod"
        || (stem == "turbo" && arg("daemon"))
        || (stem == "sccache" && (args.len() <= 1 || arg("--start-server")))
}

/// A browser a test runner drives (Playwright, Puppeteer): the pane's work, whatever it is called.
fn is_automated(args: &[String]) -> bool {
    let flags = ["--headless", "--remote-debugging-pipe", "--remote-debugging-port"];
    args.iter().skip(1).any(|a| flags.iter().any(|f| a.starts_with(f)))
}

fn exe_stem(name: &str, exe: &str) -> String {
    let file = exe.rsplit(['/', '\\']).next().filter(|f| !f.is_empty()).unwrap_or(name).to_lowercase();
    file.strip_suffix(".exe").map(str::to_string).unwrap_or(file)
}

/// Why the safe mode spares a process on its own account; its descendants inherit the answer.
/// A window counts wherever it is (a venv's python.exe draws from its same-named child); a name
/// or bundle only at the `top` of an app's tree, so a headless Chrome's children are not spared.
/// An `own` process runs from the pane's folder (a `tauri dev` build, a project's Electron):
/// work, whatever its window says.
fn spare_reason(name: &str, exe: &str, args: &[String], windowed: bool, top: bool, own: bool) -> Option<String> {
    let stem = exe_stem(name, exe);
    if is_daemon(&stem, args) {
        return Some("shared daemon".into());
    }
    if own || is_automated(args) {
        return None;
    }
    if windowed {
        return Some("has a window".into());
    }
    if !top {
        return None;
    }
    if let Some((_, app)) = APPS.iter().find(|(n, _)| *n == stem) {
        return Some(app.to_string());
    }
    app_bundle(exe).map(str::to_string)
}

/// Visible top-level windows' owners, as a taskbar would count them: unowned, not a tool
/// window, and with an area.
#[cfg(windows)]
fn windowed_pids() -> HashSet<u32> {
    use windows_sys::Win32::Foundation::{HWND, LPARAM, RECT};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindow, GetWindowLongW, GetWindowRect, GetWindowThreadProcessId, IsWindowVisible,
        GWL_EXSTYLE, GW_OWNER, WS_EX_TOOLWINDOW,
    };
    unsafe extern "system" fn collect(hwnd: HWND, lparam: LPARAM) -> windows_sys::core::BOOL {
        unsafe {
            let out = &mut *(lparam as *mut HashSet<u32>);
            let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
            if IsWindowVisible(hwnd) != 0
                && GetWindow(hwnd, GW_OWNER).is_null()
                && (GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW) == 0
                && GetWindowRect(hwnd, &mut r) != 0
                && r.right > r.left
                && r.bottom > r.top
            {
                let mut pid = 0u32;
                GetWindowThreadProcessId(hwnd, &mut pid);
                if pid != 0 {
                    out.insert(pid);
                }
            }
        }
        1 // keep enumerating
    }
    let mut out: HashSet<u32> = HashSet::new();
    unsafe { EnumWindows(Some(collect), &mut out as *mut HashSet<u32> as LPARAM) };
    out
}

/// macOS answers "has a window" by bundle path instead (`app_bundle`).
#[cfg(not(windows))]
fn windowed_pids() -> HashSet<u32> {
    HashSet::new()
}

#[derive(Default)]
struct Detail {
    name: String,
    exe: String,
    args: Vec<String>,
    cwd: String,
}

/// The spellings of `dir` a process path is compared against, or none for a folder too broad
/// to call anyone's project: a drive root, the home folder or above it.
fn work_roots(dir: &str) -> Vec<std::path::PathBuf> {
    use crate::platform::{physical_cwd, under};
    use std::path::{Path, PathBuf};
    let home = home_dir();
    let mut out: Vec<PathBuf> = Vec::new();
    for d in [norm_path(dir), norm_path(&physical_cwd(dir))] {
        let p = PathBuf::from(&d);
        let broad = p.components().filter(|c| matches!(c, std::path::Component::Normal(_))).count() < 2
            || (!home.is_empty() && under(Path::new(&home), &p));
        if d.is_empty() || broad {
            return Vec::new();
        }
        if !out.contains(&p) {
            out.push(p);
        }
    }
    out
}

fn within(path: &str, roots: &[std::path::PathBuf]) -> bool {
    !path.is_empty() && roots.iter().any(|r| crate::platform::under(std::path::Path::new(&norm_path(path)), r))
}

/// The one answer to "what does closing these panes end": `pane_kill_plan` shows it and
/// `pty::end_pane` carries it out. A safe rule spares windows, known apps and shared daemons.
pub(crate) fn kill_plan(state: &AppState, panes: &[PaneEnd], rule: &Rule) -> Vec<PlannedProc> {
    let table = ProcTable::snapshot();
    let recorded: Vec<(u32, String)> = state
        .seen_procs
        .lock()
        .unwrap()
        .iter()
        .filter(|(pid, s)| !s.kept && table.started.get(pid).is_some_and(|&t| t == s.started))
        .map(|(pid, s)| (*pid, s.session_id.clone()))
        .collect();
    plan(&table, &recorded, panes, rule)
}

fn plan(table: &ProcTable, recorded: &[(u32, String)], panes: &[PaneEnd], rule: &Rule) -> Vec<PlannedProc> {
    let members = plan_members(table, recorded, panes);
    if members.is_empty() {
        return Vec::new();
    }
    let details = if rule.safe { plan_details(&members, rule.remove.is_some()) } else { HashMap::new() };
    let gui = if rule.safe { windowed_pids() } else { HashSet::new() };
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
    classify(table, panes, &members, &details, &gui, rule, now)
}

/// pid → (pane index, is a root) for every live process the panes own: roots, their
/// descendants (start-time-checked links), the job's pids and what a poll recorded.
fn plan_members(table: &ProcTable, recorded: &[(u32, String)], panes: &[PaneEnd]) -> std::collections::BTreeMap<u32, (usize, bool)> {
    let us = std::process::id();
    let mut out = std::collections::BTreeMap::new();
    for (i, pane) in panes.iter().enumerate() {
        for &r in pane.roots.iter().filter(|r| table.procs.contains_key(r) && **r != us) {
            out.entry(r).or_insert((i, true));
        }
    }
    for (i, pane) in panes.iter().enumerate() {
        let tree = pane.roots.iter().filter(|&&r| r != us).flat_map(|&r| table.subtree(r));
        let rec = recorded.iter().filter(|(_, s)| *s == pane.session).map(|(p, _)| *p);
        for pid in pane.job.iter().copied().chain(tree).chain(rec) {
            if pid > 4 && pid != us && table.procs.contains_key(&pid) && !table.is_descendant_of(us, pid) {
                out.entry(pid).or_insert((i, false));
            }
        }
    }
    out
}

fn plan_details(members: &std::collections::BTreeMap<u32, (usize, bool)>, cwd: bool) -> HashMap<u32, Detail> {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    let pids: Vec<Pid> = members.keys().map(|&p| Pid::from_u32(p)).collect();
    let mut sys = System::new();
    let kind = ProcessRefreshKind::nothing().with_exe(UpdateKind::Always);
    let kind = if cwd { kind.with_cwd(UpdateKind::Always) } else { kind };
    #[cfg(not(target_os = "macos"))]
    let kind = kind.with_cmd(UpdateKind::Always);
    sys.refresh_processes_specifics(ProcessesToUpdate::Some(&pids), true, kind);
    pids.iter()
        .filter_map(|pid| {
            let p = sys.process(*pid)?;
            #[cfg(target_os = "macos")]
            let args = macos_argv(pid.as_u32());
            #[cfg(not(target_os = "macos"))]
            let args = p.cmd().iter().map(|a| a.to_string_lossy().to_string()).collect();
            let exe = p.exe().map(|e| e.to_string_lossy().to_string()).unwrap_or_default();
            let cwd = p.cwd().map(|c| c.to_string_lossy().to_string()).unwrap_or_default();
            Some((pid.as_u32(), Detail { name: p.name().to_string_lossy().to_string(), exe, args, cwd }))
        })
        .collect()
}

fn classify(
    table: &ProcTable,
    panes: &[PaneEnd],
    members: &std::collections::BTreeMap<u32, (usize, bool)>,
    details: &HashMap<u32, Detail>,
    gui: &HashSet<u32>,
    rule: &Rule,
    now: u64,
) -> Vec<PlannedProc> {
    let none = Detail::default();
    let detail = |pid: u32| details.get(&pid).unwrap_or(&none);
    let app_of = |pid: u32| table.procs.get(&pid).map(|(_, n)| exe_stem(n, ""));
    let top = |pid: u32| table.parent(pid).and_then(app_of).is_none_or(|parent| Some(parent) != app_of(pid));
    let homes: Vec<Vec<std::path::PathBuf>> = panes.iter().map(|p| p.dir.as_deref().map_or_else(Vec::new, work_roots)).collect();
    let gone = rule.remove.as_deref().map_or_else(Vec::new, work_roots);
    // Own work: run from the pane's folder, or a same-named launcher's child (a venv's python).
    let own = |pid: u32| {
        let Some(roots) = members.get(&pid).map(|m| &homes[m.0]) else { return false };
        let mut cur = pid;
        for _ in 0..24 {
            if within(&detail(cur).exe, roots) {
                return true;
            }
            match table.parent(cur).filter(|_| !top(cur)) {
                Some(p) => cur = p,
                None => return false,
            }
        }
        false
    };
    let removed = |pid: u32| within(&detail(pid).exe, &gone) || within(&detail(pid).cwd, &gone);
    let direct: HashMap<u32, String> = members
        .iter()
        .filter(|(_, (_, root))| rule.safe && !root)
        .filter_map(|(&pid, _)| {
            let d = detail(pid);
            spare_reason(&d.name, &d.exe, &d.args, gui.contains(&pid), top(pid), own(pid)).map(|w| (pid, w))
        })
        .collect();
    // A spared process's descendants are spared too (VS Code's extension host has no window),
    // unless it, or what spares it, runs from or sits in the folder being removed.
    let why = |pid: u32| -> Option<String> {
        let mut cur = pid;
        for _ in 0..24 {
            if removed(cur) {
                return None;
            }
            if let Some(w) = direct.get(&cur) {
                return Some(w.clone());
            }
            if members.get(&cur).is_some_and(|m| m.1) {
                return None; // reached the pane's own root
            }
            cur = table.parent(cur)?;
        }
        None
    };
    let mut rows: Vec<PlannedProc> = members
        .iter()
        .map(|(&pid, &(i, root))| {
            let started = table.started.get(&pid).copied().unwrap_or(0);
            let d = detail(pid);
            let why = if root { None } else { why(pid) };
            PlannedProc {
                session: panes[i].session.clone(),
                pid,
                started,
                name: if d.name.is_empty() { table.procs[&pid].1.clone() } else { d.name.clone() },
                cmd: d.args.join(" "),
                runtime_secs: if started > 0 { now.saturating_sub(started) } else { 0 },
                root,
                spared: why.is_some(),
                why,
            }
        })
        .collect();
    let pane_of = |s: &str| panes.iter().position(|p| p.session == s);
    rows.sort_by_key(|r| (pane_of(&r.session), !r.root, r.pid));
    rows
}

/// What a pane's end did: the pids it ended, and the ones it kept with the reason.
#[derive(serde::Serialize, Debug, Default)]
pub(crate) struct Outcome {
    pub(crate) ended: Vec<u32>,
    pub(crate) kept: Vec<(u32, String)>,
}

/// Ends what `plan` does not spare, oldest first so a supervisor cannot restart a child.
/// Windows has no polite signal and terminates at once; elsewhere `hangup` (the PTY's SIGHUP
/// to `hung`) and SIGTERM go first, and SIGKILL follows `grace` later for what is still the
/// same process. Kept ones are marked so no poll lists them as left behind; a doomed one that
/// survived stays recorded, so it is.
pub(crate) fn carry_out(
    state: &AppState,
    plan: &[PlannedProc],
    grace: std::time::Duration,
    hung: &[u32],
    hangup: impl FnOnce(),
) -> Outcome {
    let doomed = doomed(plan);
    let reached = end_doomed(&doomed, grace, hung, hangup);
    // Not reached may still be gone: a job terminated first, or it exited on its own.
    let missed: Vec<(u32, u64)> = doomed.iter().copied().filter(|(p, _)| !reached.contains(p)).collect();
    let survivors: HashSet<u32> = crate::platform::alive_exact(&missed).into_iter().map(|(p, _)| p).collect();
    settle(&mut state.seen_procs.lock().unwrap(), plan, &survivors)
}

/// The record after an end: a kept process marked so, an ended one forgotten, and a survivor
/// recorded under its pane so the next poll lists it as left behind.
fn settle(seen: &mut HashMap<u32, SeenProc>, plan: &[PlannedProc], survivors: &HashSet<u32>) -> Outcome {
    let mut out = Outcome::default();
    for p in plan {
        let rec = |kept| SeenProc { session_id: p.session.clone(), started: p.started, kept };
        if let Some(why) = p.why.as_ref().filter(|_| p.spared) {
            log::info!("pane end · {} · spared {} (pid {}): {why}", p.session, p.name, p.pid);
            seen.insert(p.pid, rec(true));
            out.kept.push((p.pid, why.clone()));
        } else if survivors.contains(&p.pid) {
            log::warn!("pane end · {} · could not end {} (pid {})", p.session, p.name, p.pid);
            seen.insert(p.pid, rec(false));
        } else if p.started > 0 {
            seen.remove(&p.pid);
            out.ended.push(p.pid);
        }
    }
    out
}

#[cfg(windows)]
fn end_doomed(doomed: &[(u32, u64)], _grace: std::time::Duration, _hung: &[u32], hangup: impl FnOnce()) -> HashSet<u32> {
    use crate::platform::{kill_exact, Stop};
    let out = kill_exact(doomed, Stop::Force).into_iter().collect();
    hangup();
    out
}

#[cfg(not(windows))]
fn end_doomed(doomed: &[(u32, u64)], grace: std::time::Duration, hung: &[u32], hangup: impl FnOnce()) -> HashSet<u32> {
    use crate::platform::{alive_exact, kill_exact, Stop};
    hangup();
    let polite: Vec<(u32, u64)> = doomed.iter().copied().filter(|(p, _)| !hung.contains(p)).collect();
    kill_exact(&polite, Stop::Ask);
    let until = std::time::Instant::now() + grace;
    let mut left = alive_exact(doomed);
    while !left.is_empty() && std::time::Instant::now() < until {
        std::thread::sleep(std::time::Duration::from_millis(50));
        left = alive_exact(&left);
    }
    let forced: HashSet<u32> = kill_exact(&left, Stop::Force).into_iter().collect();
    doomed.iter().map(|&(p, _)| p).filter(|p| forced.contains(p) || !left.iter().any(|(q, _)| q == p)).collect()
}

fn doomed(plan: &[PlannedProc]) -> Vec<(u32, u64)> {
    let mut out: Vec<(u32, u64)> = plan.iter().filter(|p| !p.spared).map(|p| (p.pid, p.started)).collect();
    out.sort_by_key(|&(pid, t)| (t, pid));
    out
}

/// Whether a poll ever recorded a process under `session`; no snapshot, so it is cheap.
pub(crate) fn recorded_any(state: &AppState, session: &str) -> bool {
    state.seen_procs.lock().unwrap().values().any(|s| !s.kept && s.session_id == session)
}

/// The panes a poll recorded processes under, closed ones included.
pub(crate) fn recorded_panes(state: &AppState) -> HashSet<String> {
    state.seen_procs.lock().unwrap().values().filter(|s| !s.kept).map(|s| s.session_id.clone()).collect()
}

/// The servers popover's one poll (docs/stack.md): the ports panes listen on, what each pane
/// runs, and what panes left running, all off one process snapshot. `async` keeps its ~100ms
/// on Windows off the main thread, which is the one that moves and paints the window.
#[derive(serde::Serialize)]
pub(crate) struct ProcPoll {
    ports: Vec<SessionPort>,
    panes: Vec<PaneProcs>,
    left: Vec<LeftBehind>,
    cores: usize, // what a `cpu` is divided by to read as a share of the machine
}

#[tauri::command(async)]
pub(crate) fn process_poll(state: State<AppState>, roots: Vec<String>, figures: bool) -> ProcPoll {
    let roster = pane_roots(&state);
    let table = ProcTable::snapshot();
    let ports = session_ports(&state, &roster, &table);
    let (panes, left) = pane_procs(&state, &roster, &table, &roots, figures);
    ProcPoll { ports, panes, left, cores: logical_cpus() }
}

/// The machine's logical CPUs, read once: `available_parallelism` would follow affinity and cgroups.
fn logical_cpus() -> usize {
    static N: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    *N.get_or_init(|| {
        use sysinfo::{CpuRefreshKind, RefreshKind, System};
        System::new_with_specifics(RefreshKind::nothing().with_cpu(CpuRefreshKind::nothing())).cpus().len().max(1)
    })
}

/// `KERN_PROCARGS2`'s argv: argc, the exec path and its padding, then exactly argc strings.
/// Blanks count, because that is where a retitled process's argv went (docs/stack.md).
#[cfg(any(target_os = "macos", test))]
fn parse_procargs(raw: &[u8]) -> Vec<String> {
    let Some(argc) = raw.get(..4).and_then(|h| h.try_into().ok()).map(i32::from_ne_bytes) else { return Vec::new() };
    let rest = &raw[4..];
    let Some(path_end) = rest.iter().position(|&b| b == 0) else { return Vec::new() };
    let Some(pad) = rest[path_end..].iter().position(|&b| b != 0) else { return Vec::new() };
    let mut argv: Vec<String> = rest[path_end + pad..]
        .split(|&b| b == 0)
        .take(argc.max(0) as usize)
        .filter(|a| !a.is_empty())
        .map(|a| String::from_utf8_lossy(a).into_owned())
        .collect();
    // A wholly blank argv vanishes into the padding, which puts the environment here.
    if argv.first().is_some_and(|a| a.contains('=')) {
        return Vec::new();
    }
    // A title too long for its argv area leaves no blanks; only a renamed process can do that.
    let name = |p: &[u8]| p.rsplit(|&b| b == b'/').next().map(<[u8]>::to_vec);
    if argv.first().is_some_and(|a| name(a.as_bytes()) != name(&rest[..path_end])) {
        if let Some(at) = argv.iter().skip(1).position(|a| a.contains('=') && !a.starts_with('-')) {
            argv.truncate(at + 1);
        }
    }
    argv
}

/// Not sysinfo's `cmd()`: it skips the blanks and reads on into the environment, tokens included.
#[cfg(target_os = "macos")]
fn macos_argv(pid: u32) -> Vec<String> {
    let mut mib = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid as libc::c_int];
    let (null_out, null_new) = (std::ptr::null_mut(), std::ptr::null_mut());
    let mut size = 0usize;
    if unsafe { libc::sysctl(mib.as_mut_ptr(), 3, null_out, &mut size, null_new, 0) } != 0 {
        return Vec::new();
    }
    let mut buf = vec![0u8; size];
    if unsafe { libc::sysctl(mib.as_mut_ptr(), 3, buf.as_mut_ptr().cast(), &mut size, null_new, 0) } != 0 {
        return Vec::new();
    }
    buf.truncate(size);
    parse_procargs(&buf)
}

/// One process's CPU clock as the last poll read it, kept in `AppState.proc_cpu` by pid and start.
#[derive(Clone, Copy, Debug)]
pub(crate) struct CpuMark {
    ms: u64,
    at: std::time::Instant,
    pct: f32,
}

/// Percent of one core since the last reading, from CPU time over wall time on every OS: sysinfo's
/// own figure is 0 for two readings on Windows and keeps its last value while idle on macOS.
fn cpu_mark(prev: Option<CpuMark>, ms: u64, now: std::time::Instant) -> CpuMark {
    let Some(prev) = prev else { return CpuMark { ms, at: now, pct: 0.0 } };
    let wall = now.saturating_duration_since(prev.at).as_secs_f64() * 1000.0;
    // A re-poll right after a kill: over a few clock ticks the figure is noise, so keep the last.
    if wall < 500.0 {
        return prev;
    }
    CpuMark { ms, at: now, pct: (ms.saturating_sub(prev.ms) as f64 / wall * 100.0) as f32 }
}

/// Each process `sys` holds, its CPU figure; `book` is left holding exactly those processes.
fn cpu_figures(
    sys: &sysinfo::System,
    book: &mut HashMap<(u32, u64), CpuMark>,
    now: std::time::Instant,
) -> HashMap<u32, f32> {
    let next: HashMap<(u32, u64), CpuMark> = sys
        .processes()
        .iter()
        .map(|(pid, p)| {
            let key = (pid.as_u32(), p.start_time());
            (key, cpu_mark(book.get(&key).copied(), p.accumulated_cpu_time(), now))
        })
        .collect();
    let out = next.iter().map(|((pid, _), m)| (*pid, m.pct)).collect();
    *book = next;
    out
}

/// What the poll reads of each process; `with_cpu` is what fills `accumulated_cpu_time`, and
/// with figures off (Settings › Watch what sessions run) it is never read.
fn poll_kind(figures: bool) -> sysinfo::ProcessRefreshKind {
    use sysinfo::{ProcessRefreshKind, UpdateKind};
    let kind = ProcessRefreshKind::nothing().with_cwd(UpdateKind::Always).with_memory();
    let kind = if figures { kind.with_cpu() } else { kind };
    #[cfg(not(target_os = "macos"))]
    let kind = kind.with_cmd(UpdateKind::Always);
    kind
}

/// What each pane runs, and what panes have left running. A left-behind tree comes from two
/// sources: one a poll saw under a pane, and a `RUNTIMES` process whose parent is gone and whose command
/// or cwd lies in one of `roots`, which catches a stray from before this run or another terminal.
fn pane_procs(
    state: &AppState,
    roster: &[(String, u32)],
    table: &ProcTable,
    roots: &[String],
    figures: bool,
) -> (Vec<PaneProcs>, Vec<LeftBehind>) {
    use sysinfo::{Pid, ProcessesToUpdate, System};
    let us = std::process::id();
    let started = |pid: u32| table.started.get(&pid).copied().unwrap_or(0);
    let mut seen = state.seen_procs.lock().unwrap();
    let mut groups: Vec<(u32, Option<String>)> =
        track_left(table, roster, &mut seen).into_iter().map(|p| (p, Some(seen[&p].session_id.clone()))).collect();
    // What a safe close spared is the user's, so the folder match must not accuse it either.
    let kept: Vec<u32> = seen.iter().filter(|(_, s)| s.kept).map(|(&p, _)| p).collect();
    drop(seen);
    let candidates: Vec<u32> = table
        .procs
        .iter()
        .filter(|(pid, (_, name))| {
            is_runtime(name) && table.orphaned(**pid) && !groups.iter().any(|(t, _)| t == *pid)
        })
        .filter(|(pid, _)| !kept.iter().any(|&k| **pid == k || table.is_descendant_of(**pid, k)))
        .map(|(pid, _)| *pid)
        .filter(|&pid| pid != us && !table.is_descendant_of(pid, us))
        .collect();
    let live: Vec<(&str, u32, Vec<u32>)> = roster
        .iter()
        .map(|(id, root)| (id.as_str(), *root, table.subtree(*root).into_iter().filter(|p| p != root).collect()))
        .collect();
    let mut wanted: Vec<Pid> = groups
        .iter()
        .flat_map(|(t, _)| table.subtree(*t))
        .chain(candidates.iter().flat_map(|c| table.subtree(*c)))
        .chain(live.iter().flat_map(|(_, root, pids)| pids.iter().copied().chain([*root])))
        .map(Pid::from_u32)
        .collect();
    // A pid named twice (a subtree inside another) would be DROPPED: sysinfo flips its
    // "updated" flag once per mention.
    wanted.sort_unstable();
    wanted.dedup();
    if wanted.is_empty() {
        state.proc_last.lock().unwrap().clear();
        state.proc_cpu.lock().unwrap().clear();
        return (Vec::new(), Vec::new());
    }
    // A fresh `System` holds only `wanted`, so no exited process keeps a handle open; the CPU
    // history that has to outlive it is `proc_cpu`, rebuilt each poll from what is still wanted.
    let mut sys = System::new();
    sys.refresh_processes_specifics(ProcessesToUpdate::Some(&wanted), true, poll_kind(figures));
    let mut book = state.proc_cpu.lock().unwrap();
    let cpu = if figures {
        cpu_figures(&sys, &mut book, std::time::Instant::now())
    } else {
        book.clear(); // a stale clock would read as a burst the poll it is switched back on
        HashMap::new()
    };
    drop(book);
    let detail = |pid: u32| -> Option<ProcInfo> {
        let p = sys.process(Pid::from_u32(pid))?;
        #[cfg(target_os = "macos")]
        let cmd = macos_argv(pid);
        #[cfg(not(target_os = "macos"))]
        let cmd: Vec<String> = p.cmd().iter().map(|a| a.to_string_lossy().to_string()).collect();
        Some(ProcInfo {
            pid,
            ppid: table.procs.get(&pid).and_then(|x| x.0),
            started: started(pid),
            name: p.name().to_string_lossy().to_string(),
            cmd,
            cwd: p.cwd().map(|c| norm_path(&c.to_string_lossy())).unwrap_or_default(),
            mem: p.memory(),
            cpu: cpu.get(&pid).copied().unwrap_or(0.0),
        })
    };
    let roots: Vec<std::path::PathBuf> = roots.iter().filter(|r| !r.is_empty()).map(|r| norm_path(r).into()).collect();
    let root_of = |lp: &ProcInfo| {
        let hit = |s: &str| roots.iter().find(|r| crate::platform::under(std::path::Path::new(s), r));
        hit(&lp.cwd).or_else(|| lp.cmd.iter().find_map(|a| hit(a))).map(|r| r.to_string_lossy().to_string())
    };
    for &c in &candidates {
        if detail(c).as_ref().and_then(root_of).is_some() {
            groups.push((c, None));
        }
    }
    let left: Vec<LeftBehind> = groups
        .into_iter()
        .filter_map(|(top, session_id)| {
            let procs: Vec<ProcInfo> = table.subtree(top).into_iter().filter_map(detail).collect();
            if procs.is_empty() {
                return None; // exited between the snapshot and the detail read
            }
            let root = procs.iter().find_map(root_of);
            Some(LeftBehind { pid: top, started: started(top), session_id, root, procs })
        })
        .collect();
    let panes: Vec<PaneProcs> = live
        .into_iter()
        .map(|(id, root, pids)| PaneProcs {
            session_id: id.to_string(),
            started: started(root),
            procs: pids.into_iter().filter_map(detail).collect(),
            root: detail(root),
        })
        .filter(|p| !p.procs.is_empty() || p.root.is_some())
        .collect();
    let reported = panes.iter().flat_map(|p| &p.procs).chain(left.iter().flat_map(|g| &g.procs));
    *state.proc_last.lock().unwrap() = reported.map(|p| (p.pid, p.started)).collect();
    (panes, left)
}

/// Kill a process `process_poll` reported, and everything under it. Refused unless the last
/// poll reported this very pid with this start time, so a stale row cannot kill a reused pid;
/// a pane's own root is never reported, so its ✕ stays the only way to end a pane.
#[tauri::command]
pub(crate) async fn kill_proc_tree(state: State<'_, AppState>, pid: u32, started: u64) -> Result<bool, String> {
    if state.proc_last.lock().unwrap().get(&pid) != Some(&started) {
        return Err(format!("pid {pid} is no longer one Episko is showing"));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let table = ProcTable::snapshot();
        if table.started.get(&pid).copied().unwrap_or(0) != started {
            return Err(format!("pid {pid} has already exited"));
        }
        // POSIX `kill -pid` only reaches a group leader's group, so every member is named too.
        let tree = table.subtree(pid);
        crate::platform::kill_pid_tree(pid);
        for p in tree.iter().filter(|&&p| p != pid) {
            crate::platform::kill_pid_tree(*p);
        }
        std::thread::sleep(std::time::Duration::from_millis(300));
        let after = ProcTable::snapshot();
        Ok(tree.iter().all(|p| after.started.get(p) != table.started.get(p) || !after.procs.contains_key(p)))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// None for a malformed file or a non-interactive entry (`claude -p`, SDK runs).
pub(crate) fn parse_registry_entry(txt: &str) -> Option<ExternalSession> {
    let v: serde_json::Value = serde_json::from_str(txt).ok()?;
    if v.get("kind").and_then(|k| k.as_str()) != Some("interactive") {
        return None;
    }
    let pid = v.get("pid").and_then(|x| x.as_u64())? as u32;
    let session_id = v.get("sessionId").and_then(|x| x.as_str()).unwrap_or("").to_string();
    if session_id.is_empty() {
        return None;
    }
    Some(ExternalSession {
        pid,
        session_id,
        cwd: norm_path(v.get("cwd").and_then(|x| x.as_str()).unwrap_or("")),
        name: v.get("name").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        status: v.get("status").and_then(|x| x.as_str()).unwrap_or("idle").to_string(),
        status_updated_at: v.get("statusUpdatedAt").and_then(|x| x.as_i64()),
        started_at: v.get("startedAt").and_then(|x| x.as_i64()),
        version: v.get("version").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        repo_root: None,
        branch: None,
    })
}

/// Sessions running outside Episko. `exclude` (ids we own) is belt-and-braces beside the
/// pid filter below; stale files are dropped by checking the pid is still a live `claude`.
#[tauri::command(async)]
pub(crate) fn list_external_sessions(state: State<AppState>, exclude: Vec<String>) -> Vec<ExternalSession> {
    let home = home_dir();
    if home.is_empty() {
        return vec![];
    }
    let dir = std::path::Path::new(&home).join(".claude").join("sessions");
    let entries = match std::fs::read_dir(&dir) {
        Ok(e) => e,
        Err(_) => return vec![],
    };
    let exclude: std::collections::HashSet<String> =
        exclude.into_iter().map(|s| s.to_lowercase()).collect();

    let mut parsed: Vec<ExternalSession> = entries
        .flatten()
        .map(|ent| ent.path())
        .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("json"))
        .filter_map(|p| std::fs::read_to_string(p).ok())
        .filter_map(|txt| parse_registry_entry(&txt))
        .filter(|s| !exclude.contains(&s.session_id.to_lowercase()))
        .collect();
    if parsed.is_empty() {
        return parsed;
    }

    let table = ProcTable::snapshot();
    parsed.retain(|s| table.is_live_claude(s.pid));

    // `owned_pids` covers embedded PTYs; the ancestry walk catches a session launched into
    // a child terminal such as Ghostty. Never by session id: /resume and /clear rewrite it.
    let self_pid = std::process::id();
    let owned = state.owned_pids.lock().unwrap().clone();
    parsed.retain(|s| !owned.contains(&s.pid) && !table.is_descendant_of(s.pid, self_pid));

    // After the filters, so git never runs for a stale or owned pid.
    for s in parsed.iter_mut() {
        let (root, branch) = git_repo_info(&s.cwd);
        s.repo_root = root;
        s.branch = branch;
    }

    parsed.sort_by_key(|s| std::cmp::Reverse(s.status_updated_at.unwrap_or(0))); // most recently active first
    parsed
}

/// Walk up from `pid` to the first ancestor inside a `.app` bundle: (app_pid, exe path).
#[cfg(not(windows))]
fn owning_terminal(pid: u32) -> Option<(u32, String)> {
    let mut cur = pid;
    for _ in 0..16 {
        let line = ps_one(cur, "ppid=,comm=")?;
        let line = line.trim();
        let mut it = line.splitn(2, char::is_whitespace);
        let ppid = it.next()?.trim().parse::<u32>().ok()?;
        let comm = it.next().unwrap_or("").trim().to_string();
        if comm.contains(".app/Contents/MacOS/") {
            return Some((cur, comm));
        }
        if ppid <= 1 {
            return None;
        }
        cur = ppid;
    }
    None
}

#[cfg(windows)]
struct Win {
    pid: u32,
    hwnd: isize,
    title: String,
}

/// Visible top-level windows in Z-order (front to back, so a pid's first entry is its most
/// recently fronted). Filtered like a taskbar button (visible, unowned, titled), or an app
/// also answers with its message-only and tool windows. `GetWindowTextW` reads a foreign
/// window's stored caption without `WM_GETTEXT`, so a wedged terminal cannot hang this.
#[cfg(windows)]
fn top_level_windows() -> Vec<Win> {
    use windows_sys::Win32::Foundation::{HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindow, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible,
        GW_OWNER,
    };
    unsafe extern "system" fn collect(hwnd: HWND, lparam: LPARAM) -> windows_sys::core::BOOL {
        unsafe {
            let out = &mut *(lparam as *mut Vec<Win>);
            if IsWindowVisible(hwnd) != 0 && GetWindow(hwnd, GW_OWNER).is_null() {
                let len = GetWindowTextLengthW(hwnd);
                let mut pid = 0u32;
                GetWindowThreadProcessId(hwnd, &mut pid);
                if len > 0 && pid != 0 {
                    let mut buf = vec![0u16; len as usize + 1];
                    let n = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32).max(0) as usize;
                    out.push(Win { pid, hwnd: hwnd as isize, title: String::from_utf16_lossy(&buf[..n]) });
                }
            }
        }
        1 // keep enumerating
    }
    let mut out: Vec<Win> = Vec::new();
    unsafe { EnumWindows(Some(collect), &mut out as *mut Vec<Win> as LPARAM) };
    out
}

/// Z-order's first window is the default, but one process can own a window per project
/// (VS Code), so `hint` (the project folder) is matched against the caption first. A hint
/// that matches nothing falls back to the topmost; it can never cross to another process.
#[cfg(windows)]
fn pick_window(pid: u32, wins: &[Win], hint: &str) -> Option<isize> {
    let mine = || wins.iter().filter(|w| w.pid == pid);
    let hint = hint.to_lowercase();
    if !hint.is_empty() {
        if let Some(w) = mine().find(|w| w.title.to_lowercase().contains(&hint)) {
            return Some(w.hwnd);
        }
    }
    mine().next().map(|w| w.hwnd) // Z-order: this app's most recently fronted window
}

/// Ancestors that are never "its terminal". `explorer.exe` is the one that matters: a shell
/// started from the Run box has it as parent, and fronting File Explorer is a wrong answer.
#[cfg(windows)]
const NOT_A_TERMINAL: [&str; 6] = [
    "explorer.exe",
    "services.exe",
    "svchost.exe",
    "wininit.exe",
    "winlogon.exe",
    "system",
];

/// Walk up from `pid` to its host terminal's window, with the desktop passed in as data.
/// Two shapes: the terminal is an ancestor (stop at the first one that owns a window, since
/// VS Code puts a windowless pty-host `Code.exe` in between), or the console host is a child
/// (`conhost.exe` is spawned by the shell), hence the per-level child scan. The cap bounds ppid cycles.
#[cfg(windows)]
fn terminal_window_for(pid: u32, table: &ProcTable, wins: &[Win], hint: &str) -> Option<isize> {
    let mut cur = pid;
    for _ in 0..16 {
        if let Some(h) = pick_window(cur, wins, hint) {
            return Some(h);
        }
        if let Some(h) = table
            .procs
            .iter()
            .filter(|(_, (ppid, name))| *ppid == Some(cur) && (name.contains("conhost") || name.contains("openconsole")))
            .find_map(|(child, _)| pick_window(*child, wins, hint))
        {
            return Some(h);
        }
        let ppid = table.parent(cur)?;
        if table.procs.get(&ppid).is_some_and(|(_, name)| NOT_A_TERMINAL.contains(&name.as_str())) {
            return None;
        }
        cur = ppid;
    }
    None
}

/// Window-level only: Windows has no tty to match a tab by. `SetForegroundWindow` works
/// because Episko is the foreground process at the click; when it is not, Windows refuses
/// silently, so the return value is checked. The hint is re-read from the registry file
/// rather than passed in, to keep the command's signature shared with the macOS half.
#[cfg(windows)]
#[tauri::command]
pub(crate) fn focus_external_session(pid: u32) -> Result<(), String> {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::{IsIconic, SetForegroundWindow, ShowWindow, SW_RESTORE};

    let hint = std::fs::read_to_string(
        std::path::Path::new(&home_dir()).join(".claude").join("sessions").join(format!("{pid}.json")),
    )
    .ok()
    .and_then(|txt| parse_registry_entry(&txt))
    .and_then(|s| std::path::Path::new(&s.cwd).file_name().map(|n| n.to_string_lossy().into_owned()))
    .unwrap_or_default();

    let table = ProcTable::snapshot();
    let wins = top_level_windows();
    let hwnd = terminal_window_for(pid, &table, &wins, &hint)
        .ok_or_else(|| "couldn't find the terminal window for this session".to_string())?;

    let hwnd = hwnd as HWND;
    unsafe {
        // Raising a minimised window leaves it minimised, so restore first.
        if IsIconic(hwnd) != 0 {
            ShowWindow(hwnd, SW_RESTORE);
        }
        if SetForegroundWindow(hwnd) == 0 {
            return Err("Windows wouldn't bring that terminal window forward".to_string());
        }
    }
    Ok(())
}

/// Exact tab focus for Terminal.app and iTerm2 (by tty); best-effort app activation otherwise.
#[cfg(not(windows))]
#[tauri::command]
pub(crate) fn focus_external_session(pid: u32) -> Result<(), String> {
    let tty = ps_one(pid, "tty=").unwrap_or_default().trim().to_string();
    let (_app_pid, app_exe) =
        owning_terminal(pid).ok_or_else(|| "couldn't find the terminal window for this session".to_string())?;
    let lower = app_exe.to_lowercase();

    let script = if lower.contains("terminal.app") {
        format!(
            "tell application \"Terminal\"\n  activate\n  repeat with w in windows\n    repeat with t in tabs of w\n      try\n        if tty of t is \"/dev/{tty}\" then\n          set selected of t to true\n          set index of w to 1\n          set frontmost of w to true\n          return \"ok\"\n        end if\n      end try\n    end repeat\n  end repeat\nend tell"
        )
    } else if lower.contains("iterm") {
        format!(
            "tell application \"iTerm2\"\n  activate\n  repeat with w in windows\n    repeat with t in tabs of w\n      repeat with s in sessions of t\n        try\n          if tty of s ends with \"{tty}\" then\n            select t\n            select w\n            return \"ok\"\n          end if\n        end try\n      end repeat\n    end repeat\n  end repeat\nend tell"
        )
    } else {
        // Electron hosts run the shell under a helper absent from System Events' process
        // list (targeting it by unix id fails with -1719), so just open the .app bundle.
        let app_bundle = app_exe
            .split_once(".app/")
            .map(|(head, _)| format!("{head}.app"))
            .unwrap_or_else(|| app_exe.clone());
        let out = std::process::Command::new("open")
            .arg(&app_bundle)
            .output()
            .map_err(|e| format!("open: {e}"))?;
        return if out.status.success() {
            Ok(())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
        };
    };

    let out = std::process::Command::new("osascript")
        .arg("-e")
        .arg(&script)
        .output()
        .map_err(|e| format!("osascript: {e}"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;


    fn table(entries: &[(u32, Option<u32>, &str)]) -> ProcTable {
        ProcTable {
            procs: entries.iter().map(|&(pid, ppid, name)| (pid, (ppid, name.to_string()))).collect(),
            started: Default::default(),
        }
    }

    /// (pid, ppid, start time): `parent` refuses a parent that started after its child.
    fn timed(entries: &[(u32, Option<u32>, u64)]) -> ProcTable {
        ProcTable {
            procs: entries.iter().map(|&(pid, ppid, _)| (pid, (ppid, "node.exe".to_string()))).collect(),
            started: entries.iter().map(|&(pid, _, t)| (pid, t)).collect(),
        }
    }

    fn pane(id: &str, root: u32) -> Vec<(String, u32)> {
        vec![(id.to_string(), root)]
    }

    /// The shape that leaked nine `vite build --watch` on Windows: an agent's dev script
    /// died, its watcher grandchild did not, and the pane above it is still open.
    #[test]
    fn a_watcher_whose_parent_died_is_left_behind_under_a_live_pane() {
        let mut seen = HashMap::new();
        // pane 10 > sh 11 > dev.mjs 12 > cmd 13 > vite 14
        let all = timed(&[(10, None, 1), (11, Some(10), 2), (12, Some(11), 3), (13, Some(12), 4), (14, Some(13), 5)]);
        assert!(track_left(&all, &pane("a", 10), &mut seen).is_empty(), "everything still hangs off the pane");
        assert_eq!(seen.len(), 4, "the pane's root is never recorded, every process below it is");
        let after = timed(&[(10, None, 1), (11, Some(10), 2), (14, Some(13), 5)]);
        assert_eq!(track_left(&after, &pane("a", 10), &mut seen), vec![14]);
        assert_eq!(seen[&14].session_id, "a");
    }

    /// A closed pane leaves one tree, reported once at its top rather than once per process.
    #[test]
    fn a_closed_pane_reports_the_top_of_its_tree_only() {
        let mut seen = HashMap::new();
        let all = timed(&[(10, None, 1), (11, Some(10), 2), (12, Some(11), 3), (13, Some(12), 4)]);
        track_left(&all, &pane("a", 10), &mut seen);
        let gone = timed(&[(11, Some(10), 2), (12, Some(11), 3), (13, Some(12), 4)]);
        assert_eq!(track_left(&gone, &[], &mut seen), vec![11]);
    }

    /// A pid reused by an unrelated process must never inherit the pane of the one before.
    #[test]
    fn a_reused_pid_is_forgotten_not_reported() {
        let mut seen = HashMap::new();
        track_left(&timed(&[(10, None, 1), (11, Some(10), 2)]), &pane("a", 10), &mut seen);
        assert!(track_left(&timed(&[(11, Some(900), 50)]), &[], &mut seen).is_empty());
        assert!(seen.is_empty());
    }

    /// Only what a poll saw under a pane is tracked: an orphan nobody saw is not ours to name.
    #[test]
    fn a_process_never_seen_under_a_pane_is_not_tracked() {
        let mut seen = HashMap::new();
        assert!(track_left(&timed(&[(40, Some(39), 5)]), &pane("a", 10), &mut seen).is_empty());
    }

    #[test]
    fn orphaned_means_a_dead_or_reused_parent() {
        let t = timed(&[(1000, None, 1), (20, Some(1000), 5), (21, Some(77), 5), (22, Some(23), 5), (23, None, 9)]);
        assert!(!t.orphaned(20), "live parent");
        assert!(t.orphaned(21), "parent pid is gone");
        assert!(t.orphaned(22), "parent pid now belongs to a process younger than its child");
        assert!(!t.orphaned(1000), "no recorded parent at all is a root, not an orphan");
    }

    /// wininit's ppid is a long-dead smss; once a pane's root reused that pid, every service
    /// under services.exe walked up to the pane, because wininit hides its start time.
    #[test]
    fn a_hidden_start_time_never_walks_up_into_a_reused_pid() {
        let mut t = timed(&[(1616, None, 900), (1896, Some(1812), 0), (5000, Some(1896), 0)]);
        t.procs.insert(1812, (Some(1616), "wininit.exe".into()));
        for pid in [1812, 1896, 5000] {
            t.started.remove(&pid);
        }
        assert!(!t.is_descendant_of(5000, 1616), "a service is not the pane's child");
        assert!(t.is_descendant_of(5000, 1812), "hidden start times on both sides still chain");
        assert!(!t.orphaned(1812), "unprovable is not orphaned");
    }

    #[test]
    fn only_runtimes_are_matched_by_folder() {
        for n in ["node.exe", "node", "python3", "bun.exe", "uv", "uvx", "just", "make"] {
            assert!(is_runtime(n), "{n}");
        }
        for n in ["code.exe", "explorer.exe", "nodemon-helper", "pwsh.exe", "codex"] {
            assert!(!is_runtime(n), "{n}");
        }
    }

    fn procargs(argc: i32, tail: &[u8]) -> Vec<u8> {
        [&argc.to_ne_bytes()[..], b"/usr/bin/make\0\0\0\0", tail].concat()
    }

    #[test]
    fn a_retitled_process_keeps_its_title_and_none_of_its_environment() {
        let raw = procargs(3, b"chrome-devtools-mcp\0\0\0\0\0SOME_TOKEN=abc\0HOME=/u\0");
        assert_eq!(parse_procargs(&raw), ["chrome-devtools-mcp"]);
    }

    #[test]
    fn a_title_too_long_for_its_argv_area_keeps_none_of_the_environment() {
        let raw = procargs(3, b"a-title-f\0SOME_TOKEN=abc\0my.secret=abc\0");
        assert_eq!(parse_procargs(&raw), ["a-title-f"]);
        let flag = procargs(3, b"uvicorn\0--host=0.0.0.0\0HOME=/u\0");
        assert_eq!(parse_procargs(&flag), ["uvicorn", "--host=0.0.0.0"]);
    }

    #[test]
    fn a_wholly_blank_argv_gives_nothing_rather_than_the_environment() {
        assert!(parse_procargs(&procargs(2, b"\0\0\0SOME_TOKEN=abc\0HOME=/u\0")).is_empty());
        assert!(parse_procargs(&procargs(2, b"\0\0\0my.secret=abc\0")).is_empty());
    }

    #[test]
    fn a_real_argv_is_kept_whole_even_where_it_looks_like_an_environment() {
        let raw = procargs(4, b"make\0FOO=1\0-C\0/proj\0HOME=/u\0");
        assert_eq!(parse_procargs(&raw), ["make", "FOO=1", "-C", "/proj"]);
    }

    #[test]
    fn a_truncated_procargs_block_is_empty_not_a_panic() {
        assert!(parse_procargs(b"").is_empty());
        assert!(parse_procargs(&1i32.to_ne_bytes()).is_empty());
        assert!(parse_procargs(&procargs(1, b"")).is_empty());
    }

    /// The real leak on real processes: `cmd` starts a background child and exits, and the
    /// child runs on, its ppid naming a dead process. Windows only, which is where it leaks.
    #[cfg(windows)]
    #[test]
    fn a_real_grandchild_outliving_its_parent_is_found() {
        let mut cmd = std::process::Command::new("cmd")
            .args(["/c", "start /b ping -n 20 127.0.0.1 >nul & ping -n 5 127.0.0.1 >nul"])
            .spawn()
            .unwrap();
        let root = cmd.id();
        std::thread::sleep(std::time::Duration::from_millis(1500));
        let mut seen = HashMap::new();
        assert!(track_left(&ProcTable::snapshot(), &pane("a", root), &mut seen).is_empty());
        assert!(seen.len() >= 2, "both pings were seen under the pane: {seen:?}");
        cmd.wait().unwrap();
        let t = ProcTable::snapshot();
        let tops = track_left(&t, &[], &mut seen);
        for p in &tops {
            crate::platform::kill_pid_tree(*p);
        }
        assert_eq!(tops.len(), 1, "only the backgrounded ping outlived cmd: {tops:?}");
        assert!(t.procs[&tops[0]].1.starts_with("ping"));
        assert!(t.orphaned(tops[0]), "its parent is gone");
    }

    /// CPU time over wall time, and an idle process reads 0 rather than its last busy figure.
    #[test]
    fn cpu_mark_is_cpu_time_over_wall_time_and_idle_reads_zero() {
        use std::time::{Duration, Instant};
        let t0 = Instant::now();
        let first = cpu_mark(None, 1000, t0);
        assert_eq!(first.pct, 0.0, "one reading has no difference to take");
        let busy = cpu_mark(Some(first), 4000, t0 + Duration::from_secs(4));
        assert!((busy.pct - 75.0).abs() < 0.01, "3s of CPU in 4s: {}", busy.pct);
        let idle = cpu_mark(Some(busy), 4000, t0 + Duration::from_secs(8));
        assert_eq!(idle.pct, 0.0, "no CPU since the last poll");
        let soon = cpu_mark(Some(idle), 4100, t0 + Duration::from_millis(8100));
        assert_eq!((soon.ms, soon.pct), (idle.ms, idle.pct), "a 100ms gap keeps the last figure");
        assert_eq!(cpu_mark(Some(busy), 10, t0 + Duration::from_secs(9)).pct, 0.0, "never negative");
    }

    /// Watching without CPU reads none: the switch must reach sysinfo, not only the screen.
    #[test]
    fn figures_off_never_reads_the_cpu_clock() {
        assert!(poll_kind(true).cpu());
        assert!(!poll_kind(false).cpu());
        assert!(poll_kind(false).memory(), "the servers list still says what a tree holds");
    }

    /// A real busy loop read the way the poll reads it: a fresh `System` per poll, the book
    /// carried between. Several tries and a low bar, since a contended runner may starve it.
    #[test]
    fn a_busy_process_reads_as_busy_from_its_second_poll() {
        use sysinfo::{Pid, ProcessesToUpdate, System};
        #[cfg(windows)]
        let mut busy = std::process::Command::new("powershell")
            .args(["-NoProfile", "-Command", "while ($true) {}"])
            .spawn()
            .unwrap();
        #[cfg(not(windows))]
        let mut busy = std::process::Command::new("sh").args(["-c", "while :; do :; done"]).spawn().unwrap();
        let pid = busy.id();
        let mut book = HashMap::new();
        let mut read = || {
            let mut sys = System::new();
            sys.refresh_processes_specifics(ProcessesToUpdate::Some(&[Pid::from_u32(pid)]), true, poll_kind(true));
            cpu_figures(&sys, &mut book, std::time::Instant::now()).get(&pid).copied()
        };
        let first = read();
        let mut best = 0.0f32;
        for _ in 0..10 {
            std::thread::sleep(std::time::Duration::from_millis(1000));
            best = best.max(read().unwrap_or(0.0));
            if best > 5.0 {
                break;
            }
        }
        let _ = busy.kill();
        let _ = busy.wait();
        assert_eq!(first, Some(0.0), "the first poll only files the process");
        assert!(best > 5.0, "a spinning loop reads as busy: {best}");
    }

    fn sp(session: &str, port: u16, pid: u32) -> SessionPort {
        SessionPort { session_id: session.into(), port, pid, name: "node.exe".into(), orphan: false }
    }

    /// A server bound "everywhere" appears once per address and must be one row, or the
    /// header counts one `pnpm dev` as four.
    #[test]
    fn dedupe_ports_collapses_one_server_to_one_row() {
        let got = dedupe_ports(vec![
            sp("a", 5555, 64828), sp("a", 5555, 64828), sp("a", 5555, 64828),
            sp("a", 8787, 81320),
        ]);
        assert_eq!(got.len(), 2, "one row per (session, port): {got:?}");
        assert_eq!(got.iter().map(|p| p.port).collect::<Vec<_>>(), vec![5555, 8787]);
    }

    /// Two worktrees each running a dev server: the same port in two panes is two servers.
    #[test]
    fn dedupe_ports_keeps_the_same_port_in_two_panes_apart() {
        let got = dedupe_ports(vec![sp("a", 5555, 1), sp("b", 5555, 2)]);
        assert_eq!(got.len(), 2, "sessions must not collapse into each other: {got:?}");
    }

    #[test]
    fn dedupe_ports_is_stable_across_enumeration_order() {
        let a = dedupe_ports(vec![sp("s", 3000, 900), sp("s", 3000, 100)]);
        let b = dedupe_ports(vec![sp("s", 3000, 100), sp("s", 3000, 900)]);
        assert_eq!(a, b);
        assert_eq!(a[0].pid, 100);
    }

    /// `listeners` has one implementation per OS, and a broken arm would empty the header's
    /// server list with every other test still green. Opening our own socket is the one
    /// assertion that is neither vacuous (well-formed rows) nor machine-dependent (at least one).
    #[test]
    fn listeners_sees_a_socket_we_just_opened() {
        // Port 0 → the kernel picks a free one, so this cannot collide with anything.
        let sock = std::net::TcpListener::bind("127.0.0.1:0").expect("bind a local listener");
        let port = sock.local_addr().unwrap().port();
        let us = std::process::id();

        let all = listeners::get_all().expect("listeners::get_all failed on this OS");
        let mine = all.iter().find(|l| {
            l.protocol == listeners::Protocol::TCP
                && l.state == listeners::SocketState::Listen
                && l.socket.port() == port
        });
        let mine = mine.unwrap_or_else(|| {
            panic!(
                "listeners did not report a socket this process is holding open on port \
                 {port}. It saw {} listening TCP sockets. Attribution in `session_ports` \
                 is built on this, so the header's server list is empty on this OS.",
                all.iter()
                    .filter(|l| l.protocol == listeners::Protocol::TCP
                        && l.state == listeners::SocketState::Listen)
                    .count()
            )
        });
        assert_eq!(
            mine.process.pid, us,
            "the socket was found but attributed to pid {} rather than ours ({us}); \
             ancestry would then place every server under the wrong pane",
            mine.process.pid
        );
        drop(sock);
    }

    #[test]
    fn proc_table_identity_and_ancestry() {
        // episko(100) → ghostty(200) → claude(300); unrelated claude(400) under init.
        let t = table(&[
            (100, Some(1), "episko"),
            (200, Some(100), "ghostty"),
            (300, Some(200), "claude"),
            (400, Some(1), "claude.exe"),
        ]);
        assert!(t.is_descendant_of(300, 100), "grandchild via child terminal");
        assert!(t.is_descendant_of(100, 100), "a pid is its own ancestor");
        assert!(!t.is_descendant_of(400, 100), "unrelated session must stay external");
        assert!(t.is_live_claude(300));
        assert!(t.is_live_claude(400), "windows .exe name still matches");
        assert!(!t.is_live_claude(200), "live but not claude");
        assert!(!t.is_live_claude(999), "dead pid");
    }

    #[test]
    fn proc_table_ancestry_survives_ppid_cycles() {
        // Windows pid reuse can produce ppid cycles; the walk must terminate.
        let t = table(&[(10, Some(20), "a"), (20, Some(10), "b")]);
        assert!(!t.is_descendant_of(10, 99));
    }

    /// A vite started on the 18th sat under a pane launched on the 21st: its dead parent's pid
    /// had gone to that pane's MCP launcher, so a gh watcher adopted vite's port as its URL.
    #[test]
    fn proc_table_ancestry_rejects_a_parent_younger_than_its_child() {
        let mut t = table(&[(74328, Some(27252), "node.exe"), (27252, Some(55464), "sh.exe"),
            (55464, Some(89368), "cmd.exe"), (89368, Some(83984), "claude.exe")]);
        t.started = [(74328, 100), (27252, 100), (55464, 900), (89368, 895)].into_iter().collect();
        assert!(!t.is_descendant_of(74328, 89368), "a reused pid is not an ancestor");
        assert!(t.is_descendant_of(55464, 89368));
        t.started.remove(&55464);
        assert!(!t.is_descendant_of(55464, 89368), "a hidden child cannot prove it is the younger");
        assert!(t.is_descendant_of(27252, 55464), "a hidden parent still takes a child it predates");
    }

    #[test]
    fn proc_table_snapshot_sees_this_process() {
        let t = ProcTable::snapshot();
        let me = std::process::id();
        assert!(t.procs.contains_key(&me), "own pid missing from process snapshot");
        assert!(t.started.contains_key(&me), "no start time without a refresh kind asking for one");
        assert!(t.is_descendant_of(me, me));
    }

    #[cfg(windows)]
    fn wins(entries: &[(u32, isize, &str)]) -> Vec<Win> {
        entries.iter().map(|&(pid, hwnd, title)| Win { pid, hwnd, title: title.to_string() }).collect()
    }

    #[cfg(windows)]
    #[test]
    fn terminal_window_finds_the_host_in_every_shape() {
        let win = |pid: u32| wins(&[(pid, 0x1234, "a terminal")]);

        // VS Code: a windowless Code.exe pty host sits between the shell and the windowed one.
        let vscode = table(&[
            (300, Some(200), "claude.exe"),
            (200, Some(100), "code.exe"),
            (100, Some(50), "code.exe"),
            (50, Some(1), "explorer.exe"),
        ]);
        assert_eq!(terminal_window_for(300, &vscode, &win(100), ""), Some(0x1234));

        // Windows Terminal: the terminal really is an ancestor.
        let wt = table(&[
            (300, Some(200), "claude.exe"),
            (200, Some(100), "openconsole.exe"),
            (100, Some(50), "windowsterminal.exe"),
            (50, Some(1), "explorer.exe"),
        ]);
        assert_eq!(terminal_window_for(300, &wt, &win(100), ""), Some(0x1234));

        // Classic conhost: the window's owner is a child of the shell, not an ancestor.
        let conhost = table(&[
            (300, Some(200), "claude.exe"),
            (200, Some(50), "powershell.exe"),
            (400, Some(200), "conhost.exe"),
            (50, Some(1), "explorer.exe"),
        ]);
        assert_eq!(terminal_window_for(300, &conhost, &win(400), ""), Some(0x1234));
    }

    #[cfg(windows)]
    #[test]
    fn terminal_window_refuses_the_desktop_shell_and_survives_pid_reuse() {
        // A shell from the Run box: no conhost, and explorer.exe owns a real File Explorer window.
        let orphan = table(&[
            (300, Some(200), "claude.exe"),
            (200, Some(50), "powershell.exe"),
            (50, Some(1), "explorer.exe"),
        ]);
        assert_eq!(terminal_window_for(300, &orphan, &wins(&[(50, 0x1234, "Downloads")]), ""), None);

        // A ppid cycle from pid reuse; the walk must terminate.
        let cycle = table(&[(300, Some(10), "claude.exe"), (10, Some(20), "a.exe"), (20, Some(10), "b.exe")]);
        assert_eq!(terminal_window_for(300, &cycle, &[], ""), None);
    }

    /// One host process, one window per project: VS Code.
    #[cfg(windows)]
    #[test]
    fn pick_window_prefers_the_project_over_the_topmost() {
        let desktop = wins(&[
            (21388, 0x10, "Investigate CI - document_expert - Visual Studio Code"),
            (21388, 0x20, "Refactor head animation - fabraham - Visual Studio Code"),
            (76700, 0x30, "wirksam"),
        ]);
        assert_eq!(pick_window(21388, &desktop, "fabraham"), Some(0x20), "hint wins over Z-order");
        assert_eq!(pick_window(21388, &desktop, "document_expert"), Some(0x10));
        assert_eq!(pick_window(21388, &desktop, "some-other-repo"), Some(0x10), "no match → topmost");
        assert_eq!(pick_window(21388, &desktop, ""), Some(0x10), "no hint → topmost");
        assert_eq!(pick_window(76700, &desktop, "WIRKSAM"), Some(0x30), "matching is case-insensitive");
        assert_eq!(pick_window(999, &desktop, "fabraham"), None, "a hint must not cross processes");
    }

    #[test]
    fn parse_registry_entry_accepts_interactive_rejects_rest() {
        // A real registry file from Windows; the keys are identical on macOS.
        let win = r#"{"pid":41708,"sessionId":"20283E01-6874-4FBB-B696-C29A89F13CC6","cwd":"E:\\Programming\\Work\\Respeak\\episko","startedAt":1784613714619,"procStart":"639202177128968910","version":"2.1.216","peerProtocol":1,"kind":"interactive","entrypoint":"cli","name":"episko-15","nameSource":"derived","status":"busy","updatedAt":1784614124255,"statusUpdatedAt":1784614124255}"#;
        let s = parse_registry_entry(win).expect("interactive entry should parse");
        assert_eq!(s.pid, 41708);
        assert_eq!(s.cwd, r"E:\Programming\Work\Respeak\episko");
        assert_eq!(s.status, "busy");
        assert_eq!(s.status_updated_at, Some(1784614124255));

        assert!(parse_registry_entry(r#"{"pid":1,"sessionId":"x","kind":"print"}"#).is_none());
        assert!(parse_registry_entry(r#"{"sessionId":"x","kind":"interactive"}"#).is_none());
        assert!(parse_registry_entry("not json").is_none());
    }

    #[test]
    fn spare_reason_names_apps_daemons_and_windows() {
        let a = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        let spare_reason = |n: &str, e: &str, args: &[String], w: bool| spare_reason(n, e, args, w, true, false);
        assert_eq!(spare_reason("Code.exe", r"C:\Apps\VS Code\Code.exe", &[], false).as_deref(), Some("VS Code"));
        assert_eq!(spare_reason("x", r"C:\VSC\Code - Insiders.exe", &[], false).as_deref(), Some("VS Code Insiders"));
        assert_eq!(spare_reason("chrome", "", &[], false).as_deref(), Some("Chrome"), "the name when no exe");
        let gradle = a(&["java", "-cp", "gradle.jar", "org.gradle.launcher.daemon.bootstrap.GradleDaemon"]);
        assert_eq!(spare_reason("java", "/usr/bin/java", &gradle, false).as_deref(), Some("shared daemon"));
        let nx = a(&["node", r"C:\r\node_modules\nx\src\daemon\server\start.js"]);
        assert_eq!(spare_reason("node.exe", "", &nx, false).as_deref(), Some("shared daemon"));
        assert_eq!(spare_reason("turbo", "", &a(&["turbo", "daemon"]), false).as_deref(), Some("shared daemon"));
        assert_eq!(spare_reason("turbo", "", &a(&["turbo", "run", "build"]), false), None, "a turbo run is work");
        assert_eq!(spare_reason("sccache", "", &a(&["sccache"]), false).as_deref(), Some("shared daemon"));
        assert_eq!(spare_reason("sccache", "", &a(&["sccache", "rustc", "x.rs"]), false), None);
        let app = "/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper.app/Contents/MacOS/Code Helper";
        assert_eq!(spare_reason("Code Helper", app, &[], false).as_deref(), Some("Visual Studio Code"));
        assert_eq!(spare_reason("ghostty", "/Applications/Ghostty.app/Contents/MacOS/ghostty", &[], false), None);
        assert_eq!(spare_reason("episko", "/Applications/Episko Preview.app/Contents/MacOS/episko", &[], false), None);
        assert_eq!(spare_reason("docker", "/Applications/Docker.app/Contents/Resources/bin/docker", &[], false), None);
        assert_eq!(spare_reason("app.exe", r"C:\dev\app.exe", &[], true).as_deref(), Some("has a window"));
        assert_eq!(spare_reason("node.exe", r"C:\node\node.exe", &a(&["node", "vite"]), false), None);
        let home = "/Users/me/Applications/Obsidian.app/Contents/MacOS/Obsidian";
        assert_eq!(spare_reason("Obsidian", home, &[], false).as_deref(), Some("Obsidian"), "~/Applications counts");
    }

    /// A Python, a test runner's browser or an Electron in a project runs from a bundle too, and
    /// is a pane's work: a uvicorn under Homebrew's python must end with its pane.
    #[test]
    fn a_runtime_in_a_bundle_is_not_an_app() {
        let runtimes = [
            "/opt/homebrew/Cellar/python@3.12/3.12.4/Frameworks/Python.framework/Versions/3.12/Resources/Python.app/Contents/MacOS/Python",
            "/Library/Frameworks/Python.framework/Versions/3.12/Resources/Python.app/Contents/MacOS/Python",
            "/Applications/Xcode.app/Contents/Developer/Library/Frameworks/Python3.framework/Versions/3.9/Resources/Python.app/Contents/MacOS/Python",
            "/Users/me/Library/Caches/Cypress/13.6.0/Cypress.app/Contents/MacOS/Cypress",
            "/Users/me/app/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron",
            "/Applications/Python 3.12/Python.app/Contents/MacOS/Python",
        ];
        for exe in runtimes {
            assert_eq!(spare_reason("Python", exe, &[], false, true, false), None, "{exe}");
        }
    }

    /// Windows: a venv's python.exe is a launcher, and the window belongs to its same-named child.
    #[test]
    fn a_window_spares_a_process_that_is_not_the_top_of_its_tree() {
        assert_eq!(spare_reason("python.exe", "", &[], true, false, false).as_deref(), Some("has a window"));
        assert_eq!(spare_reason("chrome.exe", "", &[], false, false, false), None, "a name only at the top");
        let driven = ["chrome".to_string(), "--remote-debugging-pipe".to_string()];
        assert_eq!(spare_reason("chrome.exe", "", &driven, true, true, false), None, "a driven browser is the test's");
    }

    /// The extension host has no window and no known name: it is spared for its ancestor. The
    /// walk stops at the pane's root, which is never spared, whatever it is called.
    #[test]
    fn a_spared_process_spares_its_descendants_and_never_the_root() {
        let mut t = timed(&[(10, Some(1), 1), (20, Some(10), 2), (30, Some(20), 3), (40, Some(10), 4), (50, Some(40), 5)]);
        t.procs.get_mut(&20).unwrap().1 = "code.exe".into();
        t.procs.get_mut(&30).unwrap().1 = "code.exe".into(); // judged by its parent alone
        let panes = [PaneEnd { session: "p".into(), roots: vec![10], job: vec![], dir: None }];
        let members = plan_members(&t, &[], &panes);
        assert_eq!(members.keys().copied().collect::<Vec<_>>(), [10, 20, 30, 40, 50]);
        let code = || Detail { name: "Code.exe".into(), ..Default::default() };
        let details: HashMap<u32, Detail> = [(20, code()), (30, code())].into_iter().collect();
        let gui: HashSet<u32> = [10].into_iter().collect();
        let rows = classify(&t, &panes, &members, &details, &gui, &safe(), 100);
        let row = |pid: u32| rows.iter().find(|r| r.pid == pid).unwrap();
        assert!(row(10).root && !row(10).spared, "a windowed root still ends");
        assert_eq!(row(20).why.as_deref(), Some("VS Code"));
        assert_eq!(row(30).why.as_deref(), Some("VS Code"), "inherited");
        assert!(!row(40).spared && !row(50).spared);
        assert_eq!(row(50).runtime_secs, 95);
        assert_eq!(doomed(&rows), [(10, 1), (40, 4), (50, 5)], "oldest first");
        let rows = classify(&t, &panes, &members, &details, &gui, &Rule::default(), 100);
        assert!(rows.iter().all(|r| !r.spared), "aggressive spares nothing");
    }

    fn safe() -> Rule {
        Rule { safe: true, remove: None }
    }

    #[cfg(windows)]
    const PROJ: &str = r"C:\work\proj";
    #[cfg(not(windows))]
    const PROJ: &str = "/work/proj";

    fn at(rel: &str) -> String {
        std::path::Path::new(PROJ).join(rel).to_string_lossy().to_string()
    }

    fn exe(path: &str) -> Detail {
        let name = path.rsplit(['/', '\\']).next().unwrap_or(path).to_string();
        Detail { name, exe: path.to_string(), ..Default::default() }
    }

    #[test]
    fn an_own_process_is_never_spared_by_its_window_name_or_bundle() {
        let own = |n: &str, e: &str, args: &[String], w: bool| spare_reason(n, e, args, w, true, true);
        assert_eq!(own("app.exe", r"C:\p\target\debug\app.exe", &[], true), None, "a dev build's window");
        assert_eq!(own("Code.exe", r"C:\p\.vscode-test\Code.exe", &[], false), None, "a name");
        let bundle = "/Applications/p/node_modules/x/Foo.app/Contents/MacOS/Foo";
        assert_eq!(own("Foo", bundle, &[], false), None, "a bundle");
        let gradle = ["java".to_string(), "org.gradle.launcher.daemon.bootstrap.GradleDaemon".to_string()];
        assert_eq!(own("java", "", &gradle, false).as_deref(), Some("shared daemon"), "a daemon still is");
    }

    /// `pnpm tauri dev` from a pane: the app it builds has a window and runs from the project, so
    /// it ends with the pane; VS Code beside it does not. A venv's launcher passes its own-ness on
    /// to the same-named child that draws the window.
    #[test]
    fn work_run_from_the_project_ends_with_its_pane() {
        let mut t = timed(&[(10, Some(1), 1), (20, Some(10), 2), (30, Some(20), 3), (40, Some(10), 4), (50, Some(10), 5), (51, Some(50), 6), (60, Some(10), 7)]);
        for pid in [50, 51] {
            t.procs.get_mut(&pid).unwrap().1 = "python.exe".into();
        }
        let gradle = Detail { args: vec!["java".into(), "GradleDaemon".into()], exe: at("jdk/java"), ..Default::default() };
        let details: HashMap<u32, Detail> = [
            (30, exe(&at("src-tauri/target/debug/app.exe"))),
            (40, exe(if cfg!(windows) { r"C:\Apps\VS Code\Code.exe" } else { "/usr/share/code/code" })),
            (50, exe(&at(".venv/Scripts/python.exe"))),
            (51, exe(if cfg!(windows) { r"C:\Python312\python.exe" } else { "/usr/bin/python.exe" })),
            (60, gradle),
        ]
        .into_iter()
        .collect();
        let gui: HashSet<u32> = [30, 40, 51].into_iter().collect();
        let mut panes = [PaneEnd { session: "p".into(), roots: vec![10], job: vec![], dir: Some(PROJ.into()) }];
        let members = plan_members(&t, &[], &panes);
        let spared = |rows: &[PlannedProc], pid: u32| rows.iter().find(|r| r.pid == pid).unwrap().spared;
        let rows = classify(&t, &panes, &members, &details, &gui, &safe(), 100);
        assert!(!spared(&rows, 30), "the dev build ends");
        assert!(spared(&rows, 40), "the editor stays");
        assert!(!spared(&rows, 51), "the venv's window is the project's");
        assert!(spared(&rows, 60), "a shared daemon stays, wherever it runs from");
        panes[0].dir = None;
        let rows = classify(&t, &panes, &members, &details, &gui, &safe(), 100);
        assert!(spared(&rows, 30) && spared(&rows, 51), "no folder, no own work");
    }

    #[test]
    fn a_folder_too_broad_is_nobodys_project() {
        assert!(work_roots(if cfg!(windows) { r"C:\" } else { "/" }).is_empty());
        assert!(work_roots(if cfg!(windows) { r"C:\work" } else { "/work" }).is_empty());
        let home = home_dir();
        if !home.is_empty() {
            assert!(work_roots(&home).is_empty(), "home holds every user install");
        }
        assert!(!work_roots(PROJ).is_empty());
        assert!(within(&at("a/b.exe"), &work_roots(PROJ)));
        assert!(!within(&format!("{PROJ}x/b.exe"), &work_roots(PROJ)), "a sibling with the same prefix");
        #[cfg(windows)]
        assert!(within(r"c:/WORK/Proj/b.exe", &work_roots(PROJ)), "case and slashes do not matter");
    }

    /// Removing a worktree: what a safe close would keep is ended when it runs from or sits in
    /// that folder, and so is everything under it; the rest is kept as before.
    #[test]
    fn a_removal_ends_what_lives_in_the_folder_going() {
        let mut t = timed(&[(10, Some(1), 1), (20, Some(10), 2), (21, Some(20), 3), (30, Some(10), 4)]);
        for pid in [20, 30] {
            t.procs.get_mut(&pid).unwrap().1 = "code.exe".into();
        }
        let code = |cwd: &str| Detail { name: "Code.exe".into(), cwd: cwd.to_string(), ..Default::default() };
        let details: HashMap<u32, Detail> = [(20, code(&at("sub"))), (30, code(""))].into_iter().collect();
        let gui: HashSet<u32> = HashSet::new();
        let panes = [PaneEnd { session: "p".into(), roots: vec![10], job: vec![], dir: None }];
        let members = plan_members(&t, &[], &panes);
        let spared = |rows: &[PlannedProc], pid: u32| rows.iter().find(|r| r.pid == pid).unwrap().spared;
        let rows = classify(&t, &panes, &members, &details, &gui, &safe(), 100);
        assert!(spared(&rows, 20) && spared(&rows, 21) && spared(&rows, 30));
        let removing = Rule { safe: true, remove: Some(PROJ.into()) };
        let rows = classify(&t, &panes, &members, &details, &gui, &removing, 100);
        assert!(!spared(&rows, 20), "its cwd is in the folder");
        assert!(!spared(&rows, 21), "nor is what it spared");
        assert!(spared(&rows, 30), "an editor elsewhere stays");
    }

    #[test]
    fn settling_keeps_the_spared_out_of_left_behind_and_a_survivor_in_it() {
        let row = |pid: u32, spared: bool| PlannedProc {
            session: "p".into(), pid, started: 7, name: "x".into(), cmd: String::new(), runtime_secs: 0,
            root: false, spared, why: spared.then(|| "VS Code".into()),
        };
        let gone = || SeenProc { session_id: "p".into(), started: 7, kept: false };
        let mut seen: HashMap<u32, SeenProc> = [(1, gone()), (3, gone())].into_iter().collect();
        let plan = [row(1, false), row(2, true), row(3, false)];
        let out = settle(&mut seen, &plan, &[3].into_iter().collect());
        assert_eq!(out.ended, [1]);
        assert_eq!(out.kept, [(2, "VS Code".to_string())]);
        assert!(!seen.contains_key(&1), "an ended one is forgotten");
        assert!(seen[&2].kept, "a kept one is marked, never listed");
        assert!(!seen[&3].kept, "one that could not be ended stays to be listed");
        let roster: Vec<(String, u32)> = Vec::new();
        let t = timed(&[(2, Some(1), 7), (3, Some(1), 7)]);
        assert_eq!(track_left(&t, &roster, &mut seen), [3]);
    }

    #[test]
    fn plan_members_keeps_this_process_and_its_ancestors_out() {
        let me = std::process::id();
        let t = ProcTable::snapshot();
        let parent = t.parent(me).unwrap_or(0);
        let panes = [PaneEnd { session: "p".into(), roots: vec![me], job: vec![parent, 0, 4], dir: None }];
        assert!(plan_members(&t, &[], &panes).is_empty());
    }

    struct Proc(std::process::Child);
    impl Drop for Proc {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    fn sleeper(exe: &std::path::Path) -> Proc {
        use std::process::{Command, Stdio};
        #[cfg(windows)]
        let c = Command::new(exe).args(["/c", "ping -n 30 127.0.0.1 >nul"]).stdout(Stdio::null()).spawn();
        #[cfg(not(windows))]
        let c = Command::new(exe).arg("30").stdout(Stdio::null()).spawn();
        Proc(c.expect("spawn a sleeper"))
    }

    /// Real processes: a copy of the shell named like VS Code, with a child, beside an ordinary
    /// one. Safe ends only the ordinary one; aggressive ends all three.
    #[test]
    fn safe_spares_a_known_app_and_its_child_and_aggressive_does_not() {
        #[cfg(windows)]
        let (sys, name) = (std::path::PathBuf::from(r"C:\Windows\System32\cmd.exe"), "code.exe");
        #[cfg(not(windows))]
        let (sys, name) = (std::path::PathBuf::from("/bin/sleep"), "code");
        let dir = crate::testutil::scratch_dir();
        let code = dir.join(name);
        std::fs::copy(&sys, &code).unwrap();
        for safe in [true, false] {
            let mut app = sleeper(&code);
            let mut plain = sleeper(&sys);
            std::thread::sleep(std::time::Duration::from_millis(400));
            let t = ProcTable::snapshot();
            let mut job = vec![app.0.id(), plain.0.id()];
            job.extend(t.subtree(app.0.id()).into_iter().chain(t.subtree(plain.0.id())));
            let child = t.subtree(app.0.id()).into_iter().find(|&p| p != app.0.id());
            assert_eq!(child.is_some(), cfg!(windows), "cmd runs ping as its child");
            let panes = [PaneEnd { session: "p".into(), roots: vec![], job, dir: None }];
            let rows = plan(&t, &[], &panes, &Rule { safe, remove: None });
            let spared = |pid: u32| rows.iter().find(|r| r.pid == pid).map(|r| r.spared);
            assert_eq!(spared(app.0.id()), Some(safe), "safe = {safe}");
            if let Some(c) = child {
                assert_eq!(spared(c), Some(safe), "the child follows its app");
            }
            assert_eq!(spared(plain.0.id()), Some(false));
            assert!(!crate::platform::kill_exact(&doomed(&rows), crate::platform::Stop::Force).is_empty());
            std::thread::sleep(std::time::Duration::from_millis(400));
            assert!(plain.0.try_wait().unwrap().is_some(), "the ordinary one ended");
            assert_eq!(app.0.try_wait().unwrap().is_none(), safe, "the app survives only a safe end");
            let all: Vec<_> = rows.iter().map(|r| (r.pid, r.started)).collect();
            crate::platform::kill_exact(&all, crate::platform::Stop::Force);
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn kill_exact_refuses_a_pid_that_started_at_another_time() {
        let sys = if cfg!(windows) { r"C:\Windows\System32\cmd.exe" } else { "/bin/sleep" };
        let mut p = sleeper(std::path::Path::new(sys));
        std::thread::sleep(std::time::Duration::from_millis(200));
        let started = ProcTable::snapshot().started[&p.0.id()];
        use crate::platform::{alive_exact, kill_exact, Stop};
        let id = p.0.id();
        assert!(kill_exact(&[(id, started - 5)], Stop::Force).is_empty());
        assert!(kill_exact(&[(id, 0)], Stop::Force).is_empty(), "an unknown start time is never killed");
        std::thread::sleep(std::time::Duration::from_millis(200));
        assert!(p.0.try_wait().unwrap().is_none());
        assert_eq!(alive_exact(&[(id, started), (id, started - 5)]), [(id, started)]);
        assert_eq!(kill_exact(&[(id, started)], Stop::Force), [id]);
    }
}
