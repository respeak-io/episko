//! The OS layer: the leaves every module calls (first half) and the OS integrations
//! nobody else wants (second half). The first half imports nothing from the crate;
//! a cfg-gated helper with a single consumer module belongs to that module instead.

use tauri::State;

use crate::AppState;

pub(crate) fn home_dir() -> String {
    #[cfg(windows)]
    {
        std::env::var("USERPROFILE").unwrap_or_default()
    }
    #[cfg(not(windows))]
    {
        std::env::var("HOME").unwrap_or_default()
    }
}

/// Canonical spelling for a path the frontend compares by exact string equality: on
/// Windows git, the folder dialog and VS Code each spell one folder differently, and on
/// macOS the folder dialog hands back a decomposed umlaut (`o` + U+0308) where Claude and
/// git write the precomposed `ö`. Every path handed to the frontend goes through here.
pub(crate) fn norm_path(p: &str) -> String {
    let p = nfc(p);
    #[cfg(windows)]
    {
        let mut s = p.replace('/', "\\");
        if s.as_bytes().get(1) == Some(&b':') && s.as_bytes()[0].is_ascii_lowercase() {
            s[..1].make_ascii_uppercase();
        }
        s
    }
    #[cfg(not(windows))]
    {
        p
    }
}

/// The precomposed (NFC) spelling; a no-op on ASCII. Split from `norm_path` for the
/// transcript-folder slug, which must not take the Windows drive-letter rewrite.
pub(crate) fn nfc(s: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    s.nfc().collect()
}

/// Windows `canonicalize` returns the verbatim form (`\\?\C:\Work`), which is not the
/// spelling Claude records. Split from `physical_cwd` so it is testable on every OS.
pub(crate) fn strip_verbatim(p: &str) -> String {
    if let Some(rest) = p.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = p.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        p.to_string()
    }
}

/// The physical spelling of `cwd`: what `getcwd()` reports through a symlink, hence
/// what Claude's transcript encoding and `git` both use. Falls back to the input when
/// the path no longer resolves (a removed worktree is a real case).
pub(crate) fn physical_cwd(cwd: &str) -> String {
    match std::fs::canonicalize(cwd) {
        Ok(p) => strip_verbatim(&p.to_string_lossy()),
        Err(_) => cwd.to_string(),
    }
}

/// `Command::new` that never flashes a console window on Windows (`CREATE_NO_WINDOW`).
pub(crate) fn sys_command<S: AsRef<std::ffi::OsStr>>(program: S) -> std::process::Command {
    let c = std::process::Command::new(program);
    #[cfg(windows)]
    let mut c = c;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        c.creation_flags(CREATE_NO_WINDOW);
    }
    c
}

// ---------- deleting a directory something else is holding ----------
// Windows refuses to delete a directory any process has open, where POSIX unlinks it
// and lets the last handle close later. The useful thing to report is who holds it.

/// One process keeping a path alive. `ours` lets a caller kill its own children
/// silently and never somebody else's editor without asking.
#[derive(serde::Serialize, Debug, Clone, PartialEq)]
pub(crate) struct PathHolder {
    pub pid: u32,
    pub name: String,      // as the OS spells it; shown verbatim
    pub why: &'static str, // "cwd" (sitting in it) or "file" (open handle)
    pub ours: bool,        // Episko itself or a descendant
}

/// `p` is `root` or beneath it; case-insensitive on Windows, where the filesystem is.
pub(crate) fn under(p: &std::path::Path, root: &std::path::Path) -> bool {
    let (a, b) = (p.to_string_lossy(), root.to_string_lossy());
    let (a, b) = if cfg!(windows) {
        (norm_path(&a).to_lowercase(), norm_path(&b).to_lowercase())
    } else {
        (a.to_string(), b.to_string())
    };
    a == b || a.starts_with(&format!("{b}{}", std::path::MAIN_SEPARATOR))
}

/// Which processes hold `dir`: by cwd everywhere, and by open handle on Windows when
/// `stuck` names the file that refused. Best-effort: this is a diagnostic shown after
/// a failure, so every probe degrades to "found nothing" rather than a second error.
pub(crate) fn path_holders(dir: &str, stuck: Option<&str>) -> Vec<PathHolder> {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    let root = std::path::PathBuf::from(norm_path(dir));
    let mut sys = System::new();
    sys.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing().with_cwd(UpdateKind::Always),
    );
    // pid → (ppid, name), both out of the one snapshot
    let procs: std::collections::HashMap<u32, (Option<u32>, String)> = sys
        .processes()
        .iter()
        .map(|(pid, p)| {
            (pid.as_u32(), (p.parent().map(|x| x.as_u32()), p.name().to_string_lossy().to_string()))
        })
        .collect();
    let us = std::process::id();
    // Same walk and cap as `ProcTable::is_descendant_of`; the cap is what stops a
    // ppid cycle, which pid reuse on Windows can produce.
    let ours = |mut pid: u32| {
        for _ in 0..24 {
            if pid == us {
                return true;
            }
            match procs.get(&pid).and_then(|(pp, _)| *pp) {
                Some(pp) if pp > 1 && pp != pid => pid = pp,
                _ => return false,
            }
        }
        false
    };

    let mut out: Vec<PathHolder> = Vec::new();
    for (pid, p) in sys.processes() {
        let pid = pid.as_u32();
        if pid == us {
            continue; // never offer to kill ourselves
        }
        if p.cwd().is_some_and(|c| under(c, &root)) {
            out.push(PathHolder {
                pid,
                name: p.name().to_string_lossy().to_string(),
                why: "cwd",
                ours: ours(pid),
            });
        }
    }
    if let Some(stuck) = stuck {
        for (pid, name) in file_handle_holders(stuck) {
            if pid != us && !out.iter().any(|h| h.pid == pid) {
                out.push(PathHolder { pid, name, why: "file", ours: ours(pid) });
            }
        }
    }
    // Ours first: the caller clears those without asking.
    out.sort_by_key(|h| (!h.ours, h.pid));
    out
}

/// Which processes have `file` open, via the Restart Manager. RM answers about files,
/// never directories, which is why `remove_tree` reports which path refused.
#[cfg(windows)]
fn file_handle_holders(file: &str) -> Vec<(u32, String)> {
    use windows_sys::Win32::System::RestartManager::{
        RmEndSession, RmGetList, RmRegisterResources, RmStartSession, CCH_RM_SESSION_KEY,
        RM_PROCESS_INFO,
    };
    // A give-up threshold, not a truncation: RmGetList refuses a short buffer outright.
    const MAX: u32 = 256;
    let wide: Vec<u16> = file.encode_utf16().chain(std::iter::once(0)).collect();
    let mut session: u32 = 0;
    let mut key = vec![0u16; CCH_RM_SESSION_KEY as usize + 1];
    unsafe {
        if RmStartSession(&mut session, 0, key.as_mut_ptr()) != 0 {
            return vec![];
        }
        let names = [wide.as_ptr() as windows_sys::core::PCWSTR];
        let mut found: Vec<(u32, String)> = vec![];
        if RmRegisterResources(session, 1, names.as_ptr(), 0, std::ptr::null(), 0, std::ptr::null()) == 0 {
            let (mut needed, mut have, mut reason) = (0u32, 0u32, 0u32);
            // Size query first; it is expected to fail with ERROR_MORE_DATA.
            RmGetList(session, &mut needed, &mut have, std::ptr::null_mut(), &mut reason);
            if needed > 0 && needed <= MAX {
                let mut infos = vec![RM_PROCESS_INFO::default(); needed as usize];
                have = needed;
                if RmGetList(session, &mut needed, &mut have, infos.as_mut_ptr(), &mut reason) == 0 {
                    for i in infos.iter().take(have as usize) {
                        let n = i.strAppName.iter().position(|c| *c == 0).unwrap_or(i.strAppName.len());
                        found.push((i.Process.dwProcessId, String::from_utf16_lossy(&i.strAppName[..n])));
                    }
                }
            }
        }
        RmEndSession(session);
        found
    }
}

/// Nothing to ask elsewhere: a directory whose files are open still deletes there.
#[cfg(not(windows))]
fn file_handle_holders(_file: &str) -> Vec<(u32, String)> {
    vec![]
}

/// Kill `pid` and its descendants: on Windows a `node` the PTY child started outlives
/// it and keeps pinning the folder. Returns whether the kill was issued, not whether
/// the process is gone; callers re-probe.
pub(crate) fn kill_pid_tree(pid: u32) -> bool {
    if pid <= 4 {
        return false; // 0 and 4 are the kernel's own on Windows
    }
    #[cfg(windows)]
    {
        sys_command("taskkill").args(["/F", "/T", "/PID", &pid.to_string()]).status().is_ok_and(|s| s.success())
    }
    #[cfg(not(windows))]
    {
        // `-pid` kills the process group (the POSIX analogue of /T); bare pid if it leads none.
        let grp = sys_command("kill").arg("-9").arg(format!("-{pid}")).status().is_ok_and(|s| s.success());
        grp || sys_command("kill").arg("-9").arg(pid.to_string()).status().is_ok_and(|s| s.success())
    }
}

/// What `kill_exact` sends off Windows: `Ask` is SIGTERM, `Force` SIGKILL. Windows has only
/// `TerminateProcess`, so both end the process there.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Stop {
    #[cfg_attr(windows, allow(dead_code))]
    Ask,
    Force,
}

/// Signal each (pid, start time) on its own, never its tree, and only while that pid is still the
/// process that started then: the plan it came from is a snapshot old. Returns the pids reached.
pub(crate) fn kill_exact(targets: &[(u32, u64)], how: Stop) -> Vec<u32> {
    let targets: Vec<(u32, u64)> = targets.iter().copied().filter(|&(pid, t)| pid > 4 && t > 0).collect();
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{TerminateProcess, PROCESS_TERMINATE};
        let _ = how;
        let mut out = Vec::new();
        for (pid, started) in targets {
            if let Some(h) = win_same_process(pid, started, PROCESS_TERMINATE) {
                // SAFETY: `h` is a live handle to exactly this process; it is closed once.
                unsafe {
                    if TerminateProcess(h, 1) != 0 {
                        out.push(pid);
                    }
                    CloseHandle(h);
                }
            }
        }
        out
    }
    #[cfg(not(windows))]
    {
        use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, Signal, System};
        // Each pid once: sysinfo drops one it is handed twice.
        let mut pids: Vec<Pid> = targets.iter().map(|&(p, _)| Pid::from_u32(p)).collect();
        pids.sort_unstable();
        pids.dedup();
        let mut sys = System::new();
        sys.refresh_processes_specifics(ProcessesToUpdate::Some(&pids), true, ProcessRefreshKind::nothing());
        let sig = if how == Stop::Ask { Signal::Term } else { Signal::Kill };
        // A direct kill(2) each, no `kill` child: this also runs on quit, where time is short.
        targets
            .iter()
            .filter(|&&(pid, started)| {
                sys.process(Pid::from_u32(pid))
                    .is_some_and(|p| p.start_time() == started && p.kill_with(sig) == Some(true))
            })
            .map(|&(pid, _)| pid)
            .collect()
    }
}

/// A handle to `pid` with `access`, only while it is still running as the process that started
/// at `started`: the handle pins the pid, so what is done with it reaches that process alone.
#[cfg(windows)]
fn win_same_process(pid: u32, started: u64, access: u32) -> Option<windows_sys::Win32::Foundation::HANDLE> {
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, STILL_ACTIVE};
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    // SAFETY: every out-pointer is a live local, and the handle is closed unless returned.
    unsafe {
        let h = OpenProcess(access | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return None;
        }
        let z = FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
        let (mut c, mut e, mut k, mut u) = (z, z, z, z);
        let ft = |f: FILETIME| ((f.dwHighDateTime as u64) << 32) | f.dwLowDateTime as u64;
        let mut code = 0u32;
        // sysinfo's own conversion, so the start time compares exactly.
        let same = GetProcessTimes(h, &mut c, &mut e, &mut k, &mut u) != 0
            && (ft(c) / 10_000_000).saturating_sub(11_644_473_600) == started
            && GetExitCodeProcess(h, &mut code) != 0
            && code == STILL_ACTIVE as u32;
        if same {
            return Some(h);
        }
        CloseHandle(h);
        None
    }
}

#[cfg(windows)]
fn win_denied(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ACCESS_DENIED};
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    // SAFETY: a handle that opens is closed at once; nothing else is touched.
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if !h.is_null() {
            CloseHandle(h);
            return false;
        }
        GetLastError() == ERROR_ACCESS_DENIED
    }
}

/// Which of `targets` are still running as the process that started then (a zombie is not).
pub(crate) fn alive_exact(targets: &[(u32, u64)]) -> Vec<(u32, u64)> {
    #[cfg(windows)]
    {
        targets
            .iter()
            .copied()
            .filter(|&(pid, started)| match win_same_process(pid, started, 0) {
                Some(h) => {
                    // SAFETY: a live handle, closed once.
                    unsafe { windows_sys::Win32::Foundation::CloseHandle(h) };
                    true
                }
                None => win_denied(pid), // a protected process cannot be looked at, so it is not gone
            })
            .collect()
    }
    #[cfg(not(windows))]
    {
        use sysinfo::{Pid, ProcessRefreshKind, ProcessStatus, ProcessesToUpdate, System};
        // Each pid once: sysinfo drops one it is handed twice.
        let mut pids: Vec<Pid> = targets.iter().map(|&(p, _)| Pid::from_u32(p)).collect();
        pids.sort_unstable();
        pids.dedup();
        let mut sys = System::new();
        sys.refresh_processes_specifics(ProcessesToUpdate::Some(&pids), true, ProcessRefreshKind::nothing());
        targets
            .iter()
            .copied()
            .filter(|&(pid, started)| {
                sys.process(Pid::from_u32(pid))
                    .is_some_and(|p| p.start_time() == started && p.status() != ProcessStatus::Zombie)
            })
            .collect()
    }
}

/// `remove_dir_all` that reports which path refused (the Restart Manager can only be
/// asked about a file) and clears the read-only attribute first (a Windows failure
/// with nothing holding the file). Never follows a link: a junction or symlink is
/// removed as the link, so its target is untouched.
pub(crate) fn remove_tree(path: &std::path::Path) -> Result<(), (std::path::PathBuf, std::io::Error)> {
    let fail = |e: std::io::Error| (path.to_path_buf(), e);
    let md = match std::fs::symlink_metadata(path) {
        Ok(m) => m,
        // Already gone is the outcome being asked for, not a failure to report.
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(fail(e)),
    };
    let ft = md.file_type();
    if ft.is_symlink() {
        // A junction needs `remove_dir`, a file symlink `remove_file`, and
        // `symlink_metadata` does not reliably tell them apart; try both.
        return std::fs::remove_dir(path).or_else(|_| std::fs::remove_file(path)).map_err(fail);
    }
    if ft.is_dir() {
        for e in std::fs::read_dir(path).map_err(fail)?.flatten() {
            remove_tree(&e.path())?;
        }
        return std::fs::remove_dir(path).map_err(fail);
    }
    #[cfg(windows)]
    if md.permissions().readonly() {
        let mut perm = md.permissions();
        // Windows-only arm: this clears one attribute bit, not Unix mode bits.
        #[allow(clippy::permissions_set_readonly_false)]
        perm.set_readonly(false);
        let _ = std::fs::set_permissions(path, perm);
    }
    std::fs::remove_file(path).map_err(fail)
}

/// GUI apps get a stripped PATH, so probe known install locations before `command -v`.
#[cfg(not(windows))]
pub(crate) fn resolve_claude() -> String {
    let home = home_dir();
    let candidates = [
        format!("{home}/.local/bin/claude"),
        format!("{home}/.claude/local/claude"),
        "/opt/homebrew/bin/claude".to_string(),
        "/usr/local/bin/claude".to_string(),
        "/usr/bin/claude".to_string(),
    ];
    for c in &candidates {
        if std::path::Path::new(c).exists() {
            return c.clone();
        }
    }
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    if let Ok(o) = sys_command(&shell).args(["-lic", "command -v claude"]).output() {
        let p = String::from_utf8_lossy(&o.stdout).trim().to_string();
        if !p.is_empty() && std::path::Path::new(&p).exists() {
            return p;
        }
    }
    "claude".to_string()
}

/// Rank `where` output by what can be STARTED. An npm global install writes three files,
/// and the extensionless sh shim sorts first: `CreateProcessW` answers it with
/// ERROR_BAD_EXE_FORMAT, so taking a line raw is how a whole install becomes unlaunchable.
/// `.ps1` is skipped for the same reason; a `.cmd` needs `argv_command`'s detour.
/// Compiled everywhere so a Mac can test it.
#[cfg_attr(not(windows), allow(dead_code))]
fn pick_launchable<'a>(lines: impl Iterator<Item = &'a str>) -> Option<String> {
    let mut shim = None;
    for l in lines.map(str::trim).filter(|l| !l.is_empty()) {
        let low = l.to_ascii_lowercase();
        if low.ends_with(".exe") || low.ends_with(".com") {
            return Some(l.to_string());
        }
        if shim.is_none() && (low.ends_with(".cmd") || low.ends_with(".bat")) {
            shim = Some(l.to_string());
        }
    }
    shim
}

/// Windows: prefer the native installer's `claude.exe` (spawnable directly, unlike the
/// npm `.cmd` shim which needs a shell), then `where`.
#[cfg(windows)]
pub(crate) fn resolve_claude() -> String {
    let home = home_dir();
    let candidates = [
        format!(r"{home}\.local\bin\claude.exe"),
        format!(r"{home}\.claude\local\claude.exe"),
        format!(r"{home}\AppData\Local\Programs\claude\claude.exe"),
    ];
    for c in &candidates {
        if std::path::Path::new(c).exists() {
            return c.clone();
        }
    }
    if let Ok(o) = sys_command("where").arg("claude").output() {
        let text = String::from_utf8_lossy(&o.stdout);
        if let Some(p) = pick_launchable(text.lines()) {
            return p;
        }
    }
    // Nothing startable was named; the bare word still lets `argv_command` walk PATHEXT.
    "claude".to_string()
}

/// Fences the PATH in a shell probe's output, so rc-file chatter is not read as PATH.
#[cfg(not(windows))]
const PATH_MARK: &str = "__EPISKO_PATH__";

/// The user's own terminal PATH, probed once per run; `None` when the probe failed.
#[cfg(not(windows))]
static SHELL_PATH: std::sync::LazyLock<Option<String>> =
    std::sync::LazyLock::new(probe_shell_path);

/// Pull the PATH out of a shell probe's stdout. Rc files print things, so the value is
/// fenced by markers; anything that is not a colon-separated list of existing dirs is
/// rejected (fish prints `$PATH` space-separated, and half a PATH shadows the fallback).
#[cfg(not(windows))]
fn path_from_probe(out: &str) -> Option<String> {
    let val = out.split(PATH_MARK).nth(1)?.trim();
    let dirs: Vec<&str> = val.split(':').filter(|d| !d.is_empty()).collect();
    if dirs.len() < 2 || !dirs.iter().any(|d| std::path::Path::new(d).is_dir()) {
        return None;
    }
    Some(val.to_string())
}

/// Ask the login shell for its PATH interactively: zsh reads `~/.zshrc` (where nvm,
/// pnpm, mise and Homebrew export) only for `-i` shells, and a plain `-l -c` misses
/// them all. Never used for a task itself, since an interactive shell prints rc noise.
#[cfg(not(windows))]
fn probe_shell_path() -> Option<String> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    let script = format!("printf '%s%s%s' '{PATH_MARK}' \"$PATH\" '{PATH_MARK}'");
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let out = std::process::Command::new(&shell)
            .args(["-i", "-l", "-c"])
            .arg(&script)
            // An rc file that reads stdin would otherwise wait forever.
            .stdin(std::process::Stdio::null())
            .output();
        let _ = tx.send(out.ok().map(|o| String::from_utf8_lossy(&o.stdout).into_owned()));
    });
    // A hung rc file must cost a fallback, not a hung UI (the git poll reaches this).
    let out = rx.recv_timeout(std::time::Duration::from_secs(5)).ok()??;
    path_from_probe(&out)
}

/// Warm `SHELL_PATH` off the UI's back; `LazyLock` blocks its first caller.
#[cfg(not(windows))]
pub(crate) fn warm_shell_path() {
    std::thread::spawn(|| {
        let _ = SHELL_PATH.as_deref();
    });
}

#[cfg(windows)]
pub(crate) fn warm_shell_path() {}

/// A PATH with the usual per-user bin dirs, for a stripped-PATH launch. `~/.cargo/bin`
/// is for the task introspectors (`just`, `mise`), not for `claude`.
#[cfg(not(windows))]
pub(crate) fn augmented_path() -> String {
    let home = home_dir();
    let fallbacks = format!(
        "{home}/.local/bin:{home}/.claude/local:{home}/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
    );
    match SHELL_PATH.as_deref() {
        // The user's own ordering first: a task must get nvm's node, not /usr/local/bin's.
        Some(p) => format!("{p}:{fallbacks}"),
        // No probe: under Finder the fallbacks do all the work.
        None => format!("{fallbacks}:{}", std::env::var("PATH").unwrap_or_default()),
    }
}

/// `;`-separated; System32 is where `curl.exe` lives.
#[cfg(windows)]
pub(crate) fn augmented_path() -> String {
    let home = home_dir();
    let base = std::env::var("PATH").unwrap_or_default();
    let sysroot = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
    format!(r"{home}\.local\bin;{home}\.claude\local;{home}\.cargo\bin;{sysroot}\System32;{base}")
}

/// Single-quote a string for safe inclusion in a POSIX shell script.
#[cfg(not(windows))]
pub(crate) fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// One `ps -o <fields>=` line for a pid, or None. Not compiled on Windows, and that is
/// load-bearing: its only caller is the macOS half of `focus_external_session`, and a
/// stub with no callers is `dead_code`, a CI failure under `-D warnings`.
#[cfg(not(windows))]
pub(crate) fn ps_one(pid: u32, fields: &str) -> Option<String> {
    let out = sys_command("ps")
        .args(["-p", &pid.to_string(), "-o", fields])
        .output()
        .ok()?;
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if s.is_empty() { None } else { Some(s) }
}

/// Open a folder in the OS file manager; refuses a vanished directory rather than
/// silently doing nothing.
#[tauri::command]
pub(crate) fn open_folder(dir: String) -> Result<(), String> {
    if !std::path::Path::new(&dir).is_dir() {
        return Err(format!("not a directory: {dir}"));
    }
    #[cfg(windows)]
    {
        // Explorer only understands backslashes; given a forward-slash path (git emits
        // `E:/…`) it silently opens Documents instead. `is_dir` accepts either form.
        let dir = dir.replace('/', "\\");
        // explorer.exe exits non-zero even when the window opened; never wait on it.
        let sysroot = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
        std::process::Command::new(format!(r"{sysroot}\explorer.exe"))
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("open Explorer: {e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("open Finder: {e}"))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("xdg-open: {e}"))?;
    }
    Ok(())
}

/// `dir/rel`, refused unless `rel` stays inside `dir`. `rel` comes from discovery data, so
/// don't trust it: a rooted (`/x`) or drive-prefixed component makes `join` replace the
/// whole base, and `/x` is not `is_absolute()` on Windows, so the component check is the guard.
pub(crate) fn project_join(dir: &str, rel: &str) -> Result<std::path::PathBuf, String> {
    let root = std::path::Path::new(dir);
    if !root.is_dir() {
        return Err(format!("not a directory: {dir}"));
    }
    let rel_path = std::path::Path::new(rel);
    if rel_path.is_absolute()
        || rel_path.components().any(|c| {
            matches!(
                c,
                std::path::Component::ParentDir
                    | std::path::Component::RootDir
                    | std::path::Component::Prefix(_)
            )
        })
    {
        return Err(format!("not a project-relative path: {rel}"));
    }
    Ok(root.join(rel_path))
}

/// Reveal `dir/rel` selected in the file manager (Reveal source on a task). `rel` is
/// repo-relative so a malformed override cannot escape the project; falls back to the
/// folder where the OS cannot select a file.
#[tauri::command]
pub(crate) fn reveal_path(dir: String, rel: String) -> Result<(), String> {
    let root = std::path::Path::new(&dir);
    let target = project_join(&dir, &rel)?;
    // A source since deleted: reveal the project folder rather than erroring.
    let exists = target.is_file();
    #[cfg(target_os = "macos")]
    {
        let mut c = std::process::Command::new("open");
        if exists {
            c.arg("-R").arg(&target);
        } else {
            c.arg(root);
        }
        c.spawn().map_err(|e| format!("open Finder: {e}"))?;
    }
    #[cfg(windows)]
    {
        let sysroot = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
        let mut c = std::process::Command::new(format!(r"{sysroot}\explorer.exe"));
        if exists {
            // /select, takes one argument: the file to highlight in its folder.
            c.arg(format!("/select,{}", target.display().to_string().replace('/', "\\")));
        } else {
            c.arg(root.display().to_string().replace('/', "\\"));
        }
        c.spawn().map_err(|e| format!("open Explorer: {e}"))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        // No portable "select the file" across Linux file managers; open the folder.
        let open_target = if exists { target.parent().unwrap_or(root) } else { root };
        std::process::Command::new("xdg-open")
            .arg(open_target)
            .spawn()
            .map_err(|e| format!("xdg-open: {e}"))?;
    }
    Ok(())
}

/// Probe ceiling per `resolve_link_path` call. Must clear `MAX_CANDS` x the base list
/// (24 x 24) with room: running out mid-list drops the tail, and the shortest reading,
/// proposed last, is the one that usually wins.
const LINK_PROBE_BUDGET: usize = 1024;

/// Which of the paths a terminal printed exists: the backend half of src/termlinks.ts.
/// `cands` arrives longest-first and the first that resolves wins; `bases` is tried in
/// order for a relative one. No globbing or fuzzy match: this is what keeps links off
/// ordinary prose. The index says how many words of the line the underline claims.
#[tauri::command(async)]
pub(crate) fn resolve_link_path(bases: Vec<String>, cands: Vec<String>) -> Option<(usize, String)> {
    let home = home_dir();
    let mut budget = LINK_PROBE_BUDGET;
    for (i, raw) in cands.iter().enumerate() {
        let c = raw.trim();
        // `.`/`..` resolve against every base; one character is leftover punctuation.
        // Counted in chars, not bytes: `ä` is two bytes and still one character.
        if c.chars().nth(1).is_none() || c == ".." {
            continue;
        }
        let cand = match c.strip_prefix("~/") {
            Some(rest) if !home.is_empty() => format!("{home}/{rest}"),
            Some(_) => continue,
            None => c.to_string(),
        };
        let p = std::path::Path::new(&cand);
        if p.is_absolute() {
            if budget == 0 {
                break;
            }
            budget -= 1;
            if p.exists() {
                return Some((i, norm_path(&cand)));
            }
            continue;
        }
        for b in &bases {
            if budget == 0 {
                break;
            }
            budget -= 1;
            let joined = std::path::Path::new(b).join(&cand);
            if joined.exists() {
                return Some((i, norm_path(&joined.to_string_lossy())));
            }
        }
    }
    None
}

/// What the markdown reader may read (src/markdown.ts's `isMarkdownPath` is the other half).
/// A second list rather than trust in the caller: this is a read of any path the UI names.
const MD_EXTS: &[&str] = &["md", "markdown", "mdown", "mkd", "mkdn", "mdx"];
const MD_READ_CAP: u64 = 4 * 1024 * 1024;
const MD_IMAGE_CAP: u64 = 12 * 1024 * 1024;
const VIEW_IMAGE_CAP: u64 = 48 * 1024 * 1024;
const LIST_IMAGES_CAP: usize = 5000;

fn ext_of(p: &std::path::Path) -> String {
    p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase()
}

#[derive(serde::Serialize)]
pub(crate) struct MdText {
    path: String,
    text: String,
    truncated: bool,
}

/// One markdown document for the in-app reader, cut at `MD_READ_CAP` rather than refused.
#[tauri::command(async)]
pub(crate) fn read_markdown(path: String) -> Result<MdText, String> {
    use std::io::Read;
    let p = std::path::Path::new(&path);
    if !MD_EXTS.contains(&ext_of(p).as_str()) {
        return Err(format!("not a markdown file: {path}"));
    }
    let f = std::fs::File::open(p).map_err(|e| format!("{path}: {e}"))?;
    let mut buf = Vec::new();
    f.take(MD_READ_CAP + 1).read_to_end(&mut buf).map_err(|e| format!("{path}: {e}"))?;
    let truncated = buf.len() as u64 > MD_READ_CAP;
    buf.truncate(MD_READ_CAP as usize);
    Ok(MdText { path: norm_path(&path), text: String::from_utf8_lossy(&buf).into_owned(), truncated })
}

fn image_mime(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        _ => return None,
    })
}

/// An image as a data URI: the webview has no asset protocol, and an `<img>` never runs an
/// SVG's scripts, so a data URI is the whole trust story. `who` names the cap in the refusal.
fn image_data_uri(path: &str, cap: u64, who: &str) -> Result<String, String> {
    use base64::Engine as _;
    let p = std::path::Path::new(path);
    let mime = image_mime(&ext_of(p)).ok_or_else(|| format!("not an image: {path}"))?;
    let len = std::fs::metadata(p).map_err(|e| format!("{path}: {e}"))?.len();
    if len > cap {
        return Err(format!("{path}: {} MiB is more than {who}", len / (1024 * 1024)));
    }
    let bytes = std::fs::read(p).map_err(|e| format!("{path}: {e}"))?;
    Ok(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

/// An image a markdown document shows.
#[tauri::command(async)]
pub(crate) fn read_md_image(path: String) -> Result<String, String> {
    image_data_uri(&path, MD_IMAGE_CAP, "the reader draws")
}

/// One image for the image viewer, which draws a single picture and so takes a larger one.
#[tauri::command(async)]
pub(crate) fn read_image(path: String) -> Result<String, String> {
    image_data_uri(&path, VIEW_IMAGE_CAP, "the viewer draws")
}

#[derive(serde::Serialize)]
pub(crate) struct ImageEntry {
    path: String,
    bytes: u64,
}

/// The images beside `path`, for the viewer's previous/next. Unsorted: src/imgview.ts orders them.
#[tauri::command(async)]
pub(crate) fn list_images(path: String) -> Result<Vec<ImageEntry>, String> {
    let dir = std::path::Path::new(&path).parent().ok_or_else(|| format!("no folder: {path}"))?;
    let mut out = Vec::new();
    for e in std::fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))?.flatten() {
        if out.len() >= LIST_IMAGES_CAP {
            break;
        }
        let p = e.path();
        if image_mime(&ext_of(&p)).is_none() {
            continue;
        }
        // `fs::metadata`, not the entry's: a symlinked screenshot is still a picture.
        match std::fs::metadata(&p) {
            Ok(m) if m.is_file() => out.push(ImageEntry { path: norm_path(&p.to_string_lossy()), bytes: m.len() }),
            _ => {}
        }
    }
    Ok(out)
}

/// Open a file with the OS handler (primary click on a Context row). Separate from
/// `reveal_path` because the trust story differs: the path is one the agent already
/// read or wrote, so it may legitimately sit outside the project. On macOS falls back
/// to revealing when no app claims the extension (a stock machine has none for `.rs`).
#[tauri::command]
pub(crate) fn open_file(path: String) -> Result<(), String> {
    let p = std::path::Path::new(&path);
    if !p.exists() {
        return Err(format!("no longer there: {path}"));
    }
    #[cfg(target_os = "macos")]
    {
        // `.status()`, not `.spawn()`: the exit code is the only signal that no app
        // claimed the file, and `open` returns it in milliseconds.
        let opened = std::process::Command::new("open")
            .arg(&path)
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !opened {
            std::process::Command::new("open")
                .arg("-R")
                .arg(&path)
                .spawn()
                .map_err(|e| format!("open Finder: {e}"))?;
        }
    }
    #[cfg(windows)]
    {
        // Same backslash rule as `open_folder`.
        let sysroot = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
        std::process::Command::new(format!(r"{sysroot}\explorer.exe"))
            .arg(path.replace('/', "\\"))
            .spawn()
            .map_err(|e| format!("open Explorer: {e}"))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("xdg-open: {e}"))?;
    }
    Ok(())
}

/// Show an absolute path selected in the file manager (the ⌂ on a Context row). Same
/// trust story as `open_file`.
#[tauri::command]
pub(crate) fn reveal_file(path: String) -> Result<(), String> {
    let p = std::path::Path::new(&path);
    if !p.exists() {
        return Err(format!("no longer there: {path}"));
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-R")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("open Finder: {e}"))?;
    }
    #[cfg(windows)]
    {
        let sysroot = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
        std::process::Command::new(format!(r"{sysroot}\explorer.exe"))
            .arg(format!("/select,{}", path.replace('/', "\\")))
            .spawn()
            .map_err(|e| format!("open Explorer: {e}"))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        // No portable "select the file" across Linux file managers; open the folder.
        let target = if p.is_dir() { p } else { p.parent().unwrap_or(p) };
        std::process::Command::new("xdg-open")
            .arg(target)
            .spawn()
            .map_err(|e| format!("xdg-open: {e}"))?;
    }
    Ok(())
}

/// A caffeinate flag worth passing through: a cluster over `-dimsu`, `-t`, or a bare
/// number (its seconds). The UI only sends presets; this guards the shell-less spawn.
#[cfg(not(windows))]
fn valid_caffeinate_flag(f: &str) -> bool {
    if let Some(rest) = f.strip_prefix('-') {
        return !rest.is_empty() && rest.chars().all(|c| "dimsut".contains(c));
    }
    !f.is_empty() && f.chars().all(|c| c.is_ascii_digit())
}

/// Toggle the macOS `caffeinate` assertion. Only one child ever runs: the existing one
/// is killed first, so a preset switch is stop+restart.
#[cfg(not(windows))]
#[tauri::command]
pub(crate) fn set_caffeinate(state: State<AppState>, active: bool, flags: Vec<String>) -> Result<(), String> {
    let mut guard = state.caffeinate.lock().unwrap();
    // Tear down whatever's running (also reaps a child that self-exited on -t).
    if let Some(mut child) = guard.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    if !active || flags.is_empty() {
        return Ok(());
    }
    if let Some(bad) = flags.iter().find(|f| !valid_caffeinate_flag(f)) {
        return Err(format!("refusing unknown caffeinate flag: {bad}"));
    }
    // `-w <our pid>`: caffeinate exits with Episko, so a crash cannot leave the display pinned.
    let mut cmd = std::process::Command::new("/usr/bin/caffeinate");
    cmd.arg("-w").arg(std::process::id().to_string());
    for f in &flags {
        cmd.arg(f);
    }
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    let child = cmd.spawn().map_err(|e| format!("caffeinate: {e}"))?;
    *guard = Some(child);
    Ok(())
}

/// A live Windows power assertion. `SetThreadExecutionState` is scoped to the calling
/// thread, so a thread is parked for as long as the assertion should hold; it dies
/// with the process, which is the safety net `caffeinate -w` gives macOS.
#[cfg(windows)]
pub(crate) struct KeepAwake {
    /// Dropping this disconnects the channel; the parked thread clears the state and exits.
    stop: Option<std::sync::mpsc::Sender<()>>,
    thread: Option<std::thread::JoinHandle<()>>,
}

#[cfg(windows)]
impl Drop for KeepAwake {
    fn drop(&mut self) {
        drop(self.stop.take());
        // Join so the state is cleared before a replacement is set up, or a preset
        // switch races the old thread's clearing call and lands on ES_CONTINUOUS.
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

/// The UI's `caffeinate` flags as Windows execution-state bits: `-d` → display (and
/// system), `-i`/`-s` → system; `-m`, `-u` and `-t` have no equivalent and are
/// dropped. 0 when nothing was requested. `ES_AWAYMODE_REQUIRED` is not mapped on
/// purpose: where away mode is off the whole call fails and asserts nothing.
#[cfg(windows)]
fn execution_state_for(flags: &[String]) -> u32 {
    use windows_sys::Win32::System::Power::{ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED};
    let mut es = 0u32;
    for f in flags {
        let Some(rest) = f.strip_prefix('-') else { continue }; // bare `-t` argument
        for c in rest.chars() {
            match c {
                'd' => es |= ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED,
                'i' | 's' => es |= ES_SYSTEM_REQUIRED,
                _ => {} // m / u / t — nothing to assert
            }
        }
    }
    es
}

/// How often the parked thread re-states its execution state: Windows does not keep
/// it across suspend/resume, and the frontend only re-invokes on a flag change. 30s is
/// under the one-minute minimum "Sleep after" Windows allows, so a resume never outruns it.
#[cfg(windows)]
const REASSERT_EVERY: std::time::Duration = std::time::Duration::from_secs(30);

/// Park a thread holding `es` until the handle drops, re-stating it every `every`.
/// Set and release must happen on the same thread. Takes the interval so a test can
/// drive the cycle without an `AppState` or a half-minute suite.
#[cfg(windows)]
fn spawn_keep_awake(
    es: u32,
    every: std::time::Duration,
    on_reassert: impl Fn() + Send + 'static,
) -> Result<KeepAwake, String> {
    use std::sync::mpsc::{channel, RecvTimeoutError};
    use windows_sys::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS};
    let (stop, rx) = channel::<()>();
    let (ready, ready_rx) = channel::<Result<(), String>>();
    let thread = std::thread::spawn(move || {
        // SAFETY: a plain flags-in/flags-out Win32 call with no pointers.
        let prev = unsafe { SetThreadExecutionState(ES_CONTINUOUS | es) };
        if prev == 0 {
            let _ = ready.send(Err("SetThreadExecutionState refused the request".into()));
            return;
        }
        let _ = ready.send(Ok(()));
        // `recv_timeout` reports `Disconnected` the moment the sender drops, not at
        // the next tick, so `Drop`'s join never stalls the caller.
        while let Err(RecvTimeoutError::Timeout) = rx.recv_timeout(every) {
            // SAFETY: same pointer-free call. Idempotent except after a resume, which is when it matters.
            unsafe { SetThreadExecutionState(ES_CONTINUOUS | es) };
            on_reassert();
        }
        // SAFETY: same call; ES_CONTINUOUS alone clears our assertion.
        unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
    });
    // A refusal is an error, or the UI paints the cup lit over a sleeping PC.
    match ready_rx.recv() {
        Ok(Ok(())) => Ok(KeepAwake { stop: Some(stop), thread: Some(thread) }),
        Ok(Err(e)) => {
            let _ = thread.join();
            Err(e)
        }
        Err(_) => Err("keep-awake thread died before asserting".into()),
    }
}

/// The Windows `caffeinate` counterpart; only one assertion is ever live.
#[cfg(windows)]
#[tauri::command]
pub(crate) fn set_caffeinate(state: State<AppState>, active: bool, flags: Vec<String>) -> Result<(), String> {
    let mut guard = state.caffeinate.lock().unwrap();
    guard.take(); // drop → releases whatever was asserted
    if !active || flags.is_empty() {
        return Ok(());
    }
    let es = execution_state_for(&flags);
    if es == 0 {
        return Err(format!("no Windows keep-awake equivalent for: {}", flags.join(" ")));
    }
    *guard = Some(spawn_keep_awake(es, REASSERT_EVERY, || {})?);
    Ok(())
}

// ---------- sound alerts, played by the host ----------
// Web Audio plays from msedgewebview2.exe, so every mixer named the app after it (docs/sounds.md).

/// `PlaySoundW` reads an `SND_ASYNC | SND_MEMORY` buffer while it plays, so it is held here.
#[cfg(windows)]
static PLAYING: std::sync::Mutex<Option<Vec<u8>>> = std::sync::Mutex::new(None);

/// Play one base64 WAV from ./sound's `renderWav`, cutting off whatever is still ringing.
#[tauri::command]
pub(crate) fn play_wav(wav: String) -> Result<(), String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(wav).map_err(|e| format!("play_wav: {e}"))?;
    play_wav_bytes(bytes)
}

#[cfg(windows)]
fn play_wav_bytes(bytes: Vec<u8>) -> Result<(), String> {
    use windows_sys::Win32::Media::Audio::{PlaySoundW, SND_ASYNC, SND_MEMORY, SND_NODEFAULT};
    let mut held = PLAYING.lock().unwrap_or_else(|e| e.into_inner());
    // SAFETY: a null sound stops playback synchronously, so the old buffer is free to drop after it.
    unsafe { PlaySoundW(std::ptr::null(), std::ptr::null_mut(), 0) };
    let buf = held.insert(bytes);
    // SAFETY: `buf` lives in PLAYING until the next call has stopped this sound.
    let ok = unsafe { PlaySoundW(buf.as_ptr().cast(), std::ptr::null_mut(), SND_MEMORY | SND_ASYNC | SND_NODEFAULT) };
    if ok == 0 { Err("PlaySoundW refused the sound".into()) } else { Ok(()) }
}

#[cfg(not(windows))]
fn play_wav_bytes(_bytes: Vec<u8>) -> Result<(), String> {
    Err("play_wav is Windows-only; this platform plays through Web Audio".into())
}

// ---------- one-time recovery of localStorage stranded by a rename ----------
// macOS keys a WKWebView's localStorage to the bundle id, so `io.respeak.cclauncher`
// -> `io.respeak.episko` left every `cc-*` key behind. This reads them off the old
// SQLite; the boot shim in `main.ts` imports only keys it does not already have.

/// WebKit stores localStorage values as UTF-16LE BLOBs (no BOM).
#[cfg(target_os = "macos")]
fn decode_utf16le(bytes: &[u8]) -> String {
    // `as_chunks`, not `chunks_exact`: clippy's `chunks_exact_to_as_chunks` is a CI gate.
    let (pairs, _) = bytes.as_chunks::<2>();
    let units: Vec<u16> = pairs.iter().copied().map(u16::from_le_bytes).collect();
    String::from_utf16_lossy(&units)
}

/// Depth-limited walk for `localstorage.sqlite3` (the origin hash dirs are minted at
/// runtime). The largest match wins: a stale empty store can sit beside the real one.
#[cfg(target_os = "macos")]
fn newest_localstorage_db(base: &std::path::Path) -> Option<std::path::PathBuf> {
    let mut best: Option<(u64, std::path::PathBuf)> = None;
    let mut stack = vec![(base.to_path_buf(), 0u8)];
    while let Some((dir, depth)) = stack.pop() {
        if depth > 6 {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for e in entries.flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push((p, depth + 1));
            } else if p.file_name().and_then(|n| n.to_str()) == Some("localstorage.sqlite3") {
                let sz = e.metadata().map(|m| m.len()).unwrap_or(0);
                if best.as_ref().is_none_or(|(b, _)| sz > *b) {
                    best = Some((sz, p));
                }
            }
        }
    }
    best.map(|(_, p)| p)
}

/// Every `cc-*` key from a WebKit `localstorage.sqlite3`, read off a private copy so
/// SQLite can fold in a stranded `-wal` without touching the original.
#[cfg(target_os = "macos")]
fn read_itemtable_cc_keys(
    db: &std::path::Path,
) -> Result<std::collections::HashMap<String, String>, String> {
    let tmp_dir = std::env::temp_dir().join("cc-launcher");
    let _ = std::fs::create_dir_all(&tmp_dir);
    let tmp = tmp_dir.join("legacy-localstorage.sqlite3");
    for ext in ["sqlite3", "sqlite3-wal", "sqlite3-shm"] {
        let _ = std::fs::remove_file(tmp.with_extension(ext));
    }
    std::fs::copy(db, &tmp).map_err(|e| format!("copy legacy store: {e}"))?;
    for ext in ["sqlite3-wal", "sqlite3-shm"] {
        let src = db.with_extension(ext);
        if src.exists() {
            let _ = std::fs::copy(&src, tmp.with_extension(ext));
        }
    }

    let read = (|| -> Result<std::collections::HashMap<String, String>, String> {
        let conn = rusqlite::Connection::open(&tmp).map_err(|e| format!("open legacy store: {e}"))?;
        let mut stmt = conn
            .prepare("SELECT key, value FROM ItemTable")
            .map_err(|e| format!("query legacy store: {e}"))?;
        let rows = stmt
            .query_map([], |row| {
                let key: String = row.get(0)?;
                let val: rusqlite::types::Value = row.get(1)?;
                Ok((key, val))
            })
            .map_err(|e| format!("read legacy rows: {e}"))?;
        let mut out = std::collections::HashMap::new();
        for (key, val) in rows.flatten() {
            if !key.starts_with("cc-") {
                continue;
            }
            let text = match val {
                rusqlite::types::Value::Blob(b) => decode_utf16le(&b),
                rusqlite::types::Value::Text(t) => t,
                _ => continue,
            };
            out.insert(key, text);
        }
        Ok(out)
    })();

    for ext in ["sqlite3", "sqlite3-wal", "sqlite3-shm"] {
        let _ = std::fs::remove_file(tmp.with_extension(ext));
    }
    read
}

#[tauri::command]
pub(crate) fn read_legacy_localstorage() -> Result<std::collections::HashMap<String, String>, String> {
    #[cfg(target_os = "macos")]
    {
        // Previous bundle ids, newest first; the `pnpm tauri dev` store is excluded on purpose.
        const LEGACY_IDS: &[&str] = &["io.respeak.cclauncher"];
        let home = home_dir();
        for id in LEGACY_IDS {
            let base = std::path::Path::new(&home)
                .join("Library/WebKit")
                .join(id)
                .join("WebsiteData/Default");
            let Some(db) = newest_localstorage_db(&base) else {
                continue;
            };
            let map = read_itemtable_cc_keys(&db)?;
            if !map.is_empty() {
                return Ok(map);
            }
        }
        Ok(std::collections::HashMap::new())
    }
    #[cfg(not(target_os = "macos"))]
    {
        // WebView2 uses LevelDB, and no pre-rename Windows build exists: nothing to recover.
        Ok(std::collections::HashMap::new())
    }
}

// ---------- what macOS asks in Episko's name ----------
// TCC keys every prompt to the *responsible* process, which for anything a pane spawns is
// Episko: an agent reading another app's data raises a dialog naming us. Full disk access
// is the only grant a user can hand over in advance (docs/macos-access.md).

/// Whether Episko holds Full Disk Access. `TCC.db` is the probe: it is gated on exactly
/// that grant, refused with EPERM rather than a prompt, and — being an attempt — is also
/// what lists the app in the pane `open_privacy_pane` opens.
#[tauri::command]
pub(crate) fn full_disk_access() -> bool {
    #[cfg(target_os = "macos")]
    {
        let db = std::path::Path::new(&home_dir())
            .join("Library/Application Support/com.apple.TCC/TCC.db");
        std::fs::File::open(db).is_ok()
    }
    // Nothing to hold, so nothing to report as missing.
    #[cfg(not(target_os = "macos"))]
    {
        true
    }
}

/// A whitelist rather than a passthrough: this is a URL scheme, reached from a settings row.
#[cfg(target_os = "macos")]
fn privacy_pane_url(pane: &str) -> Option<&'static str> {
    match pane {
        "fulldisk" => {
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")
        }
        _ => None,
    }
}

/// Open System Settings on a privacy pane. macOS grants nothing on request — a button can
/// only take you to the switch.
#[tauri::command]
pub(crate) fn open_privacy_pane(pane: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let url = privacy_pane_url(&pane).ok_or_else(|| format!("unknown pane: {pane}"))?;
        sys_command("open")
            .arg(url)
            .spawn()
            .map_err(|e| format!("open System Settings: {e}"))?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err(format!("no privacy panes on this OS: {pane}"))
    }
}

/// Bring the prompts back after a *Don't Allow*: macOS caches that answer per accessed app
/// and never asks again, and there is no pane to undo it in. `tccutil` needs no privileges
/// for the user's own store.
#[tauri::command]
pub(crate) fn reset_app_data_prompts(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let id = app.config().identifier.clone();
        let out = sys_command("tccutil")
            .args(["reset", "SystemPolicyAppData", &id])
            .output()
            .map_err(|e| format!("run tccutil: {e}"))?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(if err.is_empty() { "tccutil refused".into() } else { err });
        }
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Err("only macOS keeps these prompts".to_string())
    }
}

/// One permission check macOS made in Episko's name: when, which service, and the binary
/// that actually reached — a child of a pane, or the app itself.
#[derive(serde::Serialize)]
pub(crate) struct PrivacyAsk {
    at: String,
    service: String,
    by: String,
}

#[cfg(target_os = "macos")]
const PRIVACY_HOURS: u32 = 24;
const PRIVACY_MAX: usize = 200;

/// One `log show` line carries all three facts, so nothing is paired across lines — the
/// `AttributionChain` above it says the same thing in two more joins. The service keeps its
/// raw TCC name: naming it for a person is ./format's.
fn parse_privacy_asks(text: &str, id: &str) -> Vec<PrivacyAsk> {
    let mut out = Vec::new();
    for line in text.lines() {
        let Some((_, rest)) = line.split_once("Handling access request to kTCCService") else {
            continue;
        };
        let service: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
        // `Resp:` is the responsible half; a line naming us anywhere else is somebody
        // else's access that merely mentions the id.
        let Some((_, resp)) = rest.split_once("Resp:{") else { continue };
        let resp = resp.split_once('}').map_or(resp, |(head, _)| head);
        if !resp.contains(&format!("identifier={id},")) {
            continue;
        }
        let by = resp
            .split_once("binary_path=")
            .map(|(_, b)| b.split([',', '}']).next().unwrap_or("").trim().to_string())
            .unwrap_or_default();
        if service.is_empty() || by.is_empty() || line.len() < 19 {
            continue;
        }
        out.push(PrivacyAsk { at: line[..19].to_string(), service, by });
    }
    out.reverse(); // `log show` is oldest first; the answer is "what just happened".
    out.truncate(PRIVACY_MAX);
    out
}

/// Every permission check macOS made in Episko's name over the last day, newest first. A
/// prompt somebody saw is one of these; most are answered from TCC's cache without asking.
/// Predicated in the archive scan rather than filtered here, which is what keeps it seconds.
#[tauri::command]
pub(crate) async fn privacy_asks(app: tauri::AppHandle) -> Result<Vec<PrivacyAsk>, String> {
    #[cfg(target_os = "macos")]
    {
        let id = app.config().identifier.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let out = sys_command("/usr/bin/log")
                .args([
                    "show",
                    "--last",
                    &format!("{PRIVACY_HOURS}h"),
                    "--info",
                    "--style",
                    "compact",
                    "--predicate",
                    &format!("subsystem == \"com.apple.TCC\" AND eventMessage CONTAINS \"{id}\""),
                ])
                .output()
                .map_err(|e| format!("read the system log: {e}"))?;
            Ok(parse_privacy_asks(&String::from_utf8_lossy(&out.stdout), &id))
        })
        .await
        .map_err(|e| e.to_string())?
    }
    // No TCC to read: an empty log parses to no rows, which is the honest answer.
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Ok(parse_privacy_asks("", ""))
    }
}

// ---------- secrets, sealed per OS ----------

/// Where one secret lives: a login-keychain item on macOS, else `dir/file`, DPAPI-sealed on
/// Windows and 0600 elsewhere. Sync's token, the Claude account tokens and Maintenance's service
/// tokens go through here.
pub(crate) struct SecretSlot<'a> {
    pub(crate) dir: &'a std::path::Path,
    pub(crate) file: &'a str,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))] // the keychain's names; a file needs none
    pub(crate) service: &'a str,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub(crate) account: &'a str,
}

#[cfg(windows)]
fn dpapi(data: &[u8], seal: bool) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB};
    let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
    let mut output = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
    // SAFETY: both blobs outlive the call; the output buffer is LocalAlloc'd and freed below.
    let ok = unsafe {
        if seal { CryptProtectData(&input, std::ptr::null(), std::ptr::null(), std::ptr::null(), std::ptr::null(), 0, &mut output) }
        else { CryptUnprotectData(&input, std::ptr::null_mut(), std::ptr::null(), std::ptr::null(), std::ptr::null(), 0, &mut output) }
    };
    if ok == 0 { return Err(std::io::Error::last_os_error().to_string()); }
    // SAFETY: on success `pbData` points at `cbData` bytes owned by us until LocalFree.
    let v = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() };
    unsafe { LocalFree(output.pbData as _) };
    Ok(v)
}

/// `value` must be printable ASCII with no spaces or quotes (the keychain arm types it).
pub(crate) fn seal_secret(slot: &SecretSlot, value: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        std::fs::create_dir_all(slot.dir).map_err(|e| e.to_string())?;
        std::fs::write(slot.dir.join(slot.file), dpapi(value.as_bytes(), true)?).map_err(|e| e.to_string())
    }
    #[cfg(target_os = "macos")]
    {
        // `-i` reads the command from stdin, so the secret never appears in a process listing.
        let mut child = std::process::Command::new("/usr/bin/security").arg("-i")
            .stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::null()).spawn().map_err(|e| e.to_string())?;
        use std::io::Write;
        let line = format!("add-generic-password -U -a \"{}\" -s \"{}\" -w {value}\n", slot.account, slot.service);
        child.stdin.take().ok_or("no stdin")?.write_all(line.as_bytes()).map_err(|e| e.to_string())?;
        let st = child.wait().map_err(|e| e.to_string())?;
        if st.success() { Ok(()) } else { Err("the keychain refused the secret".into()) }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        std::fs::create_dir_all(slot.dir).map_err(|e| e.to_string())?;
        let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600)
            .open(slot.dir.join(slot.file)).map_err(|e| e.to_string())?;
        f.write_all(value.as_bytes()).map_err(|e| e.to_string())
    }
}

pub(crate) fn open_secret(slot: &SecretSlot) -> Option<String> {
    #[cfg(windows)]
    { String::from_utf8(dpapi(&std::fs::read(slot.dir.join(slot.file)).ok()?, false).ok()?).ok() }
    #[cfg(target_os = "macos")]
    {
        let o = std::process::Command::new("/usr/bin/security")
            .args(["find-generic-password", "-a", slot.account, "-s", slot.service, "-w"]).output().ok()?;
        let t = String::from_utf8(o.stdout).ok()?.trim().to_string();
        (o.status.success() && !t.is_empty()).then_some(t)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    { std::fs::read_to_string(slot.dir.join(slot.file)).ok().map(|s| s.trim().to_string()) }
}

pub(crate) fn drop_secret(slot: &SecretSlot) {
    let _ = std::fs::remove_file(slot.dir.join(slot.file));
    #[cfg(target_os = "macos")]
    { let _ = std::process::Command::new("/usr/bin/security").args(["delete-generic-password", "-a", slot.account, "-s", slot.service]).output(); }
}

/// The accounts holding a secret under `service`: on macOS the keychain's attributes (never
/// `-d`, which would print every secret), elsewhere the files in `dir` ending in `ext`.
pub(crate) fn sealed_accounts(dir: &std::path::Path, ext: &str, service: &str) -> Vec<String> {
    #[cfg(target_os = "macos")]
    {
        let _ = (dir, ext);
        let out = std::process::Command::new("/usr/bin/security").arg("dump-keychain").output();
        out.map(|o| keychain_accounts(&String::from_utf8_lossy(&o.stdout), service)).unwrap_or_default()
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = service;
        let Ok(rd) = std::fs::read_dir(dir) else { return Vec::new() };
        let mut v: Vec<String> = rd.filter_map(|e| e.ok()?.file_name().to_str()?.strip_suffix(ext).map(str::to_string)).collect();
        v.sort();
        v
    }
}

/// `security dump-keychain` prints one block per item, each opening with `keychain:`.
#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
fn keychain_accounts(dump: &str, service: &str) -> Vec<String> {
    let attr = |block: &str, key: &str| {
        let pre = format!("\"{key}\"<blob>=\"");
        block.lines().find_map(|l| l.trim().strip_prefix(pre.as_str())?.strip_suffix('"').map(str::to_string))
    };
    let mut v: Vec<String> = dump.split("keychain: ").filter(|b| attr(b, "svce").as_deref() == Some(service))
        .filter_map(|b| attr(b, "acct")).collect();
    v.sort();
    v.dedup();
    v
}

#[cfg(test)]
mod tests {
    use super::*;
    // Gated with the macOS-only test that uses them; an unused import fails clippy.
    #[cfg(target_os = "macos")]
    use crate::testutil::COUNTER;
    #[cfg(target_os = "macos")]
    use std::sync::atomic::Ordering;

    #[test]
    fn a_keychain_listing_names_only_the_items_under_its_service() {
        let dump = r#"keychain: "/Users/x/Library/Keychains/login.keychain-db"
version: 512
class: "genp"
attributes:
    "acct"<blob>="max20"
    "svce"<blob>="episko-claude-token"
keychain: "/Users/x/Library/Keychains/login.keychain-db"
class: "genp"
attributes:
    "acct"<blob>="sync"
    "svce"<blob>="Episko sync"
keychain: "/Users/x/Library/Keychains/login.keychain-db"
class: "genp"
attributes:
    "acct"<blob>="max5"
    "svce"<blob>="episko-claude-token"
"#;
        assert_eq!(keychain_accounts(dump, "episko-claude-token"), ["max20", "max5"]);
        assert!(keychain_accounts(dump, "nothing").is_empty());
    }

    /// `ours` matters as much as the find: the caller clears its own processes
    /// silently and only ever puts somebody else's in a dialog.
    #[test]
    fn path_holders_finds_a_process_sitting_in_the_folder_and_knows_it_is_ours() {
        let dir = crate::testutil::scratch_dir();
        let path = dir.to_string_lossy().to_string();
        // Something that stays alive without stdin and exists on a bare runner.
        #[cfg(windows)]
        let mut child = sys_command("cmd.exe")
            .args(["/c", "ping -n 30 127.0.0.1"])
            .current_dir(&dir)
            .stdout(std::process::Stdio::null())
            .spawn()
            .expect("spawn a child in the folder");
        #[cfg(not(windows))]
        let mut child = sys_command("sleep")
            .arg("30")
            .current_dir(&dir)
            .spawn()
            .expect("spawn a child in the folder");

        // A just-spawned child need not be in the first snapshot; retry briefly.
        let mut found = None;
        for _ in 0..20 {
            if let Some(h) = path_holders(&path, None).into_iter().find(|h| h.pid == child.id()) {
                found = Some(h);
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        let _ = child.kill();
        let _ = child.wait();
        let _ = std::fs::remove_dir_all(&dir);

        let h = found.expect("the child should be reported as holding its own cwd");
        assert_eq!(h.why, "cwd", "found by working directory, not by handle: {h:?}");
        assert!(h.ours, "a child of the test process is ours: {h:?}");
        assert!(!h.name.is_empty(), "a holder must be nameable to be shown: {h:?}");
    }

    #[test]
    fn remove_tree_deletes_a_nested_read_only_tree_and_reports_what_refuses() {
        let dir = crate::testutil::scratch_dir();
        let deep = dir.join("a").join("b");
        std::fs::create_dir_all(&deep).unwrap();
        std::fs::write(deep.join("plain.txt"), "x").unwrap();
        let ro = deep.join("locked.txt");
        std::fs::write(&ro, "x").unwrap();
        let mut perm = std::fs::metadata(&ro).unwrap().permissions();
        perm.set_readonly(true);
        std::fs::set_permissions(&ro, perm).unwrap();

        assert!(remove_tree(&dir).is_ok(), "a read-only file must not stop the delete");
        assert!(!dir.exists(), "the whole tree should be gone");

        // `ensure_folder_gone` retries, so deleting nothing is hit on every second pass.
        assert!(remove_tree(&dir).is_ok(), "deleting nothing succeeds");
    }

    /// A symlink inside a checkout (a shared `node_modules`) is ordinary, and following
    /// it would delete the target's contents.
    #[cfg(unix)]
    #[test]
    fn remove_tree_removes_a_link_and_never_what_it_points_at() {
        let dir = crate::testutil::scratch_dir();
        let outside = dir.join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("precious.txt"), "keep me").unwrap();
        let tree = dir.join("tree");
        std::fs::create_dir_all(&tree).unwrap();
        std::os::unix::fs::symlink(&outside, tree.join("link")).unwrap();

        assert!(remove_tree(&tree).is_ok());
        assert!(!tree.exists(), "the tree itself goes");
        assert!(outside.join("precious.txt").exists(), "the link's target must survive");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn norm_path_unifies_windows_spellings() {
        assert_eq!(norm_path("E:/Programming/Work/repo"), r"E:\Programming\Work\repo");
        assert_eq!(norm_path(r"e:\Programming\Work\repo"), r"E:\Programming\Work\repo");
        assert_eq!(norm_path(r"E:\already\native"), r"E:\already\native");
        assert_eq!(norm_path(r"\\server\share\x"), r"\\server\share\x");
        assert_eq!(norm_path(""), "");
        assert_eq!(norm_path("e:/Fo\u{308}rderung"), "E:\\F\u{f6}rderung");
    }

    #[cfg(not(windows))]
    #[test]
    fn shell_probe_survives_rc_file_chatter() {
        let noisy = format!(
            "  Restart Zsh to retry gitstatus initialization:\n\n    exec zsh\n\
             {PATH_MARK}/opt/homebrew/bin:/usr/bin:/bin{PATH_MARK}\n"
        );
        assert_eq!(path_from_probe(&noisy).as_deref(), Some("/opt/homebrew/bin:/usr/bin:/bin"));
    }

    #[cfg(not(windows))]
    #[test]
    fn shell_probe_refuses_what_is_not_a_path() {
        // fish: no separators at all.
        assert_eq!(path_from_probe(&format!("{PATH_MARK}/usr/bin /bin{PATH_MARK}")), None);
        // The shell died before printing, or printed only noise.
        assert_eq!(path_from_probe("command not found: printf"), None);
        assert_eq!(path_from_probe(&format!("{PATH_MARK}{PATH_MARK}")), None);
        // Colon-separated but nothing on it exists.
        assert_eq!(
            path_from_probe(&format!("{PATH_MARK}/nope/one:/nope/two{PATH_MARK}")),
            None
        );
    }

    /// The three files `npm i -g` writes, in the order `where` prints them. Taking the
    /// first line is what left every npm-installed claude unlaunchable on Windows.
    #[test]
    fn where_output_skips_the_shim_createprocess_refuses() {
        let npm = r"C:\npm\prefix\claude
C:\npm\prefix\claude.cmd
C:\npm\prefix\claude.ps1";
        assert_eq!(pick_launchable(npm.lines()).as_deref(), Some(r"C:\npm\prefix\claude.cmd"));
    }

    #[test]
    fn a_real_executable_outranks_a_shim_listed_before_it() {
        let both = r"C:\npm\prefix\claude
C:\npm\prefix\claude.cmd
C:\Users\a\.local\bin\claude.exe";
        assert_eq!(
            pick_launchable(both.lines()).as_deref(),
            Some(r"C:\Users\a\.local\bin\claude.exe")
        );
    }

    /// None rather than a guess: the caller then falls back to the bare word, which
    /// `argv_command` can still walk PATHEXT for.
    #[test]
    fn where_output_naming_nothing_startable_is_none() {
        assert_eq!(pick_launchable("C:\\p\\claude\nC:\\p\\claude.ps1".lines()), None);
        assert_eq!(pick_launchable("".lines()), None);
        assert_eq!(pick_launchable("\n  \n".lines()), None);
    }

    /// `where` prints CRLF, and an unrecognised extension must not survive the trim.
    #[test]
    fn where_output_is_trimmed_and_matched_case_insensitively() {
        assert_eq!(
            pick_launchable("  C:\\pnpm\\claude.CMD  \r\n".lines()).as_deref(),
            Some(r"C:\pnpm\claude.CMD")
        );
        assert_eq!(pick_launchable(r"C:\p\claude.cmd.bak".lines()), None);
    }

    /// Against this machine's real shell; must pass whether or not the probe lands.
    #[cfg(not(windows))]
    #[test]
    fn augmented_path_carries_the_fallback_dirs_whether_or_not_the_probe_lands() {
        let p = augmented_path();
        for dir in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"] {
            assert!(p.contains(dir), "augmented PATH lost {dir}: {p}");
        }
        assert!(p.contains(".cargo/bin"), "cargo-installed tools need this: {p}");
    }

    #[cfg(not(windows))]
    #[test]
    fn norm_path_only_precomposes_off_windows() {
        assert_eq!(norm_path("/Users/tim/dev/episko"), "/Users/tim/dev/episko");
        assert_eq!(norm_path("a\\b"), "a\\b"); // a backslash is a legal filename char here
        // The macOS folder dialog's decomposed umlaut, spelled the way Claude and git do.
        assert_eq!(norm_path("/x/53_Games Fo\u{308}rderung"), "/x/53_Games F\u{f6}rderung");
        assert_eq!(nfc("Fo\u{308}"), "F\u{f6}");
    }

    /// Pure string work, so it runs on every OS rather than only on the leg that can
    /// produce a verbatim path.
    #[test]
    fn verbatim_prefixes_are_stripped() {
        assert_eq!(strip_verbatim(r"\\?\C:\Work\Respeak"), r"C:\Work\Respeak");
        assert_eq!(strip_verbatim(r"\\?\UNC\srv\share\proj"), r"\\srv\share\proj");
        assert_eq!(strip_verbatim(r"C:\Work\Respeak"), r"C:\Work\Respeak");
        assert_eq!(strip_verbatim("/Users/tim/dev"), "/Users/tim/dev");
    }

    /// The external-terminal engines hand `open -a` a generated `.command` script, so
    /// a quote in a workdir or title must not be able to close the quoting.
    #[cfg(not(windows))]
    #[test]
    fn sh_quote_neutralises_embedded_quotes() {
        assert_eq!(sh_quote("/Users/tim/dev/episko"), "'/Users/tim/dev/episko'");
        assert_eq!(sh_quote(""), "''");
        assert_eq!(sh_quote("it's"), r"'it'\''s'");
        assert_eq!(sh_quote("a'; rm -rf /; echo '"), r"'a'\''; rm -rf /; echo '\'''");
    }
    /// Fixture mirrors the real `ItemTable` schema so no machine-specific store is needed.
    #[cfg(target_os = "macos")]
    #[test]
    fn read_itemtable_decodes_utf16le_and_filters_cc_keys() {
        let dir = std::env::temp_dir().join(format!(
            "episko-legacy-test-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::SeqCst)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("localstorage.sqlite3");
        let _ = std::fs::remove_file(&db);
        let utf16le = |s: &str| -> Vec<u8> { s.encode_utf16().flat_map(|u| u.to_le_bytes()).collect() };
        {
            let c = rusqlite::Connection::open(&db).unwrap();
            c.execute_batch(
                "CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB NOT NULL ON CONFLICT FAIL);",
            )
            .unwrap();
            c.execute(
                "INSERT INTO ItemTable(key,value) VALUES(?1,?2)",
                rusqlite::params!["cc-usage", utf16le(r#"{"2026-07-21":603.45}"#)],
            )
            .unwrap();
            c.execute(
                "INSERT INTO ItemTable(key,value) VALUES(?1,?2)",
                rusqlite::params!["not-a-cc-key", utf16le("ignore me")],
            )
            .unwrap();
        }
        let map = read_itemtable_cc_keys(&db).unwrap();
        assert_eq!(map.get("cc-usage").map(String::as_str), Some(r#"{"2026-07-21":603.45}"#));
        assert!(!map.contains_key("not-a-cc-key"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn caffeinate_flags_map_to_execution_state() {
        use windows_sys::Win32::System::Power::{ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED};
        let f = |args: &[&str]| execution_state_for(&args.iter().map(|s| s.to_string()).collect::<Vec<_>>());

        assert_eq!(f(&["-d"]), ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED);
        assert_eq!(f(&["-i"]), ES_SYSTEM_REQUIRED);
        assert_eq!(f(&["-dimsu"]), ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED);
        // `-t` and its bare seconds must not be mistaken for a flag cluster.
        assert_eq!(f(&["-di", "-t", "3600"]), ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED);
        // Nothing translatable → 0, which the command reports as an error.
        assert_eq!(f(&["-m"]), 0);
        assert_eq!(f(&[]), 0);
    }

    /// Three things at once: the assertion is re-stated, a tick is not a release, and
    /// a release is prompt. None is visible from outside, so they are counted.
    #[cfg(windows)]
    #[test]
    fn keep_awake_holds_across_reassert_ticks_and_still_releases_promptly() {
        use std::sync::atomic::{AtomicU32, Ordering};
        use std::sync::Arc;
        use std::time::{Duration, Instant};
        use windows_sys::Win32::System::Power::ES_SYSTEM_REQUIRED;
        let every = Duration::from_millis(5);
        let ticks = Arc::new(AtomicU32::new(0));
        let seen = Arc::clone(&ticks);
        let awake = spawn_keep_awake(ES_SYSTEM_REQUIRED, every, move || {
            seen.fetch_add(1, Ordering::Relaxed);
        })
        .expect("assertion refused");

        // A bare `recv()` would park and release identically; only the re-state count
        // tells the two apart.
        std::thread::sleep(every * 20);
        assert!(ticks.load(Ordering::Relaxed) > 0, "assertion was never re-stated");
        // A timeout must not be treated as a release.
        assert!(!awake.thread.as_ref().unwrap().is_finished(), "thread exited on a tick instead of holding");

        // `Drop` joins from a `#[tauri::command]`, so a release that waited for a tick
        // would freeze the UI for REASSERT_EVERY on every preset switch.
        let t = Instant::now();
        drop(awake);
        assert!(t.elapsed() < Duration::from_secs(1), "release waited for a tick: {:?}", t.elapsed());
    }

    #[cfg(not(windows))]
    #[test]
    fn caffeinate_flags_are_whitelisted() {
        for ok in ["-d", "-i", "-dimsu", "-t", "3600", "0"] {
            assert!(valid_caffeinate_flag(ok), "{ok} is one of the UI's own presets");
        }
        for bad in ["", "-", "--", "-x", "-d;", "-d -i", "36 00", "/usr/bin/evil"] {
            assert!(!valid_caffeinate_flag(bad), "{bad} must be refused");
        }
    }

    /// A folder a person named has spaces in it, so only disk knows where the path
    /// stopped and the sentence started.
    #[test]
    fn resolve_link_path_takes_the_longest_candidate_that_exists() {
        let root = crate::testutil::scratch_dir();
        let deep = root.join("I_Projekte/BA Reinickendorf/2_Kickoff");
        std::fs::create_dir_all(&deep).unwrap();
        std::fs::write(deep.join("deck.pdf"), b"pdf").unwrap();
        let base = root.to_string_lossy().to_string();

        // The order ./termlinks emits: the whole path, then each shorter reading.
        let cands = vec![
            "I_Projekte/BA Reinickendorf/2_Kickoff/deck.pdf".to_string(),
            "I_Projekte/BA Reinickendorf/2_Kickoff".to_string(),
            "I_Projekte/BA".to_string(),
        ];
        let (i, hit) = resolve_link_path(vec![base.clone()], cands).expect("the deck resolves");
        assert_eq!(i, 0, "the index says how far the underline reaches");
        assert!(hit.ends_with("deck.pdf"), "resolved to {hit}");

        // A prefix that is a directory still resolves when nothing longer does.
        let (i, hit) = resolve_link_path(
            vec![base.clone()],
            vec!["I_Projekte/BA Reinickendorf/nope.pdf".to_string(), "I_Projekte/BA Reinickendorf".to_string()],
        )
        .expect("the folder resolves");
        assert_eq!(i, 1);
        assert!(hit.ends_with("Reinickendorf"), "resolved to {hit}");
    }

    /// Nothing is a link until disk says so; an absolute candidate skips the bases.
    #[test]
    fn resolve_link_path_answers_nothing_for_what_is_not_there() {
        let root = crate::testutil::scratch_dir();
        let base = root.to_string_lossy().to_string();
        std::fs::write(root.join("notes.md"), b"x").unwrap();

        assert!(resolve_link_path(vec![base.clone()], vec!["Kurzfassung".to_string()]).is_none());
        assert!(resolve_link_path(vec![base.clone()], vec!["docs/tour.md".to_string()]).is_none());
        assert!(resolve_link_path(vec![base.clone()], vec!["..".to_string(), ".".to_string()]).is_none());
        // No bases at all is the ordinary state of a brand-new pane.
        let abs = root.join("notes.md").to_string_lossy().to_string();
        let (_, hit) = resolve_link_path(vec![], vec![abs]).expect("an absolute path needs no base");
        assert!(hit.ends_with("notes.md"), "resolved to {hit}");
    }

    #[test]
    fn read_markdown_reads_markdown_and_nothing_else() {
        let root = crate::testutil::scratch_dir();
        std::fs::write(root.join("README.md"), "# Hi
").unwrap();
        std::fs::write(root.join("secret.env"), "KEY=1").unwrap();
        let md = read_markdown(root.join("README.md").to_string_lossy().to_string()).unwrap();
        assert_eq!(md.text, "# Hi
");
        assert!(!md.truncated);
        assert!(read_markdown(root.join("secret.env").to_string_lossy().to_string()).is_err());
        assert!(read_markdown(root.join("gone.md").to_string_lossy().to_string()).is_err());
    }

    #[test]
    fn read_md_image_answers_a_data_uri_for_images_only() {
        let root = crate::testutil::scratch_dir();
        std::fs::write(root.join("a.png"), [0x89, b'P', b'N', b'G']).unwrap();
        std::fs::write(root.join("a.md"), "x").unwrap();
        let uri = read_md_image(root.join("a.png").to_string_lossy().to_string()).unwrap();
        assert!(uri.starts_with("data:image/png;base64,"), "{uri}");
        assert!(read_md_image(root.join("a.md").to_string_lossy().to_string()).is_err());
    }

    #[test]
    fn list_images_lists_the_pictures_beside_a_path() {
        let root = crate::testutil::scratch_dir();
        std::fs::write(root.join("b.PNG"), [1, 2, 3]).unwrap();
        std::fs::write(root.join("a.svg"), "<svg/>").unwrap();
        std::fs::write(root.join("notes.md"), "x").unwrap();
        std::fs::create_dir(root.join("dir.png")).unwrap();
        let mut got = list_images(root.join("a.svg").to_string_lossy().to_string()).unwrap();
        got.sort_by(|a, b| a.path.cmp(&b.path));
        let names: Vec<_> = got.iter().map(|e| e.path.rsplit(['/', '\\']).next().unwrap().to_string()).collect();
        assert_eq!(names, ["a.svg", "b.PNG"]);
        assert_eq!(got[1].bytes, 3);
        assert!(read_image(root.join("notes.md").to_string_lossy().to_string()).is_err());
        assert!(read_image(root.join("b.PNG").to_string_lossy().to_string()).unwrap().starts_with("data:image/png;base64,"));
    }

    // Real `log show` output: the shape this parser is a join with.
    const ASK: &str = "2026-09-10 15:20:10.469 I  tccd[595:2449ab] [com.apple.TCC:access] Handling access request to kTCCServiceDeveloperTool, from Sub:{io.respeak.episko}Resp:{TCCDProcess: identifier=io.respeak.episko, pid=8192, auid=501, euid=501, responsible_path=/Applications/Episko.app/Contents/MacOS/episko, binary_path=/usr/sbin/installer}, ReqResult(Auth Right: Unknown (None), promptType: 1,DB Action:None, UpdateVerifierData)";
    const CHAIN: &str = "2026-09-10 15:20:10.456 I  tccd[595:2449ab] [com.apple.TCC:access] AttributionChain: responsible={TCCDProcess: identifier=io.respeak.episko, pid=8192, binary_path=/usr/sbin/installer}, accessing={TCCDProcess: identifier=com.apple.installer, pid=8192, binary_path=/usr/sbin/installer},";

    /// The whole point of the row: macOS blames the app, and the useful fact is the child.
    #[test]
    fn parse_privacy_asks_names_the_service_and_the_binary_that_actually_reached() {
        let rows = parse_privacy_asks(&format!("{CHAIN}\n{ASK}"), "io.respeak.episko");
        assert_eq!(rows.len(), 1, "the AttributionChain line says the same thing and is skipped");
        assert_eq!(rows[0].service, "DeveloperTool");
        assert_eq!(rows[0].by, "/usr/sbin/installer");
        assert_eq!(rows[0].at, "2026-09-10 15:20:10");
    }

    /// The predicate matches the id anywhere in the line, including somebody else's `Sub:`.
    #[test]
    fn parse_privacy_asks_ignores_an_access_we_are_not_responsible_for() {
        let line = "2026-09-10 15:21:00.000 I  tccd[1:1] [com.apple.TCC:access] Handling access request to kTCCServiceCamera, from Sub:{io.respeak.episko}Resp:{TCCDProcess: identifier=com.other.app, pid=9, binary_path=/Applications/Other.app/Contents/MacOS/other}, ReqResult(...)";
        assert!(parse_privacy_asks(line, "io.respeak.episko").is_empty());
    }

    #[test]
    fn parse_privacy_asks_answers_newest_first() {
        let later = ASK.replace("15:20:10", "16:30:00").replace("DeveloperTool", "SystemPolicyAppData");
        let rows = parse_privacy_asks(&format!("{ASK}\n{later}"), "io.respeak.episko");
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].service, "SystemPolicyAppData");
    }

    /// A URL scheme reached from a settings row: an unknown name must not become a URL.
    #[cfg(target_os = "macos")]
    #[test]
    fn privacy_pane_url_answers_only_the_panes_on_the_list() {
        assert!(privacy_pane_url("fulldisk").is_some_and(|u| u.contains("Privacy_AllFiles")));
        for junk in ["", "Privacy_AllFiles", "fulldisk;rm -rf /", "https://example.com"] {
            assert!(privacy_pane_url(junk).is_none(), "{junk} became a URL");
        }
    }
}
