//! Pane priority: everything a pane starts may take every idle core but yields to the desktop,
//! so a fleet running its tests at once cannot freeze the machine (docs/sessions.md § Priority).

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
#[cfg(windows)]
use std::collections::HashMap;

use tauri::State;

use crate::AppState;

/// What `nice` gives a command by default.
#[cfg(target_os = "macos")]
const NICE: libc::c_int = 10;

pub(crate) struct PanePriority {
    low: AtomicBool,
    /// Quitting Episko ends what every pane started (Settings › Launching).
    quit_kills: AtomicBool,
    /// `cc-pane-kill = "aggressive"`: a closing pane ends everything it started, windows and
    /// shared daemons included; off ("safe") spares those (external::kill_plan).
    aggressive: AtomicBool,
    /// Panes being ended right now, so a second `kill_session` for one is a no-op.
    ending: Mutex<HashSet<String>>,
    /// Every pane's process joins this job, so a switch reaches the trees already running.
    #[cfg(windows)]
    job: Option<win::Job>,
    /// One job per pane, nested in `job`: it lists a child whose parent already died, which no
    /// ppid walk reaches. Only a pane with at least one process assigned has an entry.
    #[cfg(windows)]
    panes: Mutex<HashMap<String, win::Job>>,
}

impl PanePriority {
    pub(crate) fn new(low: bool) -> Self {
        let p = PanePriority {
            low: AtomicBool::new(low),
            quit_kills: AtomicBool::new(true),
            aggressive: AtomicBool::new(false),
            ending: Mutex::new(HashSet::new()),
            #[cfg(windows)]
            job: win::Job::new(),
            #[cfg(windows)]
            panes: Mutex::new(HashMap::new()),
        };
        if let Err(e) = p.set(low) {
            log::warn!("pane priority: {e}");
        }
        p
    }

    /// Put a just-spawned process of pane `session` under the current setting and into that
    /// pane's own job. Never fails a launch.
    pub(crate) fn adopt(&self, session: &str, pid: Option<u32>) {
        let Some(pid) = pid else { return };
        #[cfg(windows)]
        {
            // The priority job first: assigned second, it would nest above the pane's.
            if let Some(job) = &self.job {
                if let Err(e) = job.assign(pid) {
                    log::warn!("pane priority: pid {pid} stays outside the job: {e}");
                }
            }
            let mut panes = self.panes.lock().unwrap();
            let fresh = if panes.contains_key(session) { None } else { win::Job::new() };
            let job = fresh.as_ref().or_else(|| panes.get(session));
            match job.map(|j| j.assign(pid)) {
                Some(Ok(())) => {
                    if let Some(job) = fresh {
                        if let Err(e) = job.kill_on_close(self.kill_on_close()) {
                            log::warn!("pane job: {e}");
                        }
                        panes.insert(session.to_string(), job);
                    }
                }
                Some(Err(e)) => log::warn!("pane job: pid {pid} stays outside {session}'s job: {e}"),
                None => {}
            }
        }
        #[cfg(not(windows))]
        let _ = session;
        #[cfg(target_os = "macos")]
        if self.low.load(Ordering::Relaxed) {
            // SAFETY: plain syscall on a pid we just spawned; failure is reported, not fatal.
            if unsafe { libc::setpriority(libc::PRIO_PROCESS, pid, NICE) } == -1 {
                log::warn!("pane priority: pid {pid}: {}", std::io::Error::last_os_error());
            }
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        let _ = pid;
    }

    /// Every process now in pane `session`'s job; empty off Windows or when it has none.
    pub(crate) fn job_pids(&self, session: &str) -> Vec<u32> {
        #[cfg(windows)]
        if let Some(job) = self.panes.lock().unwrap().get(session) {
            return job.pids();
        }
        let _ = session;
        Vec::new()
    }

    pub(crate) fn has_job(&self, session: &str) -> bool {
        #[cfg(windows)]
        {
            self.panes.lock().unwrap().contains_key(session)
        }
        #[cfg(not(windows))]
        {
            let _ = session;
            false
        }
    }

    /// The panes that still hold a job, closed ones included until `close_job`.
    pub(crate) fn jobbed(&self) -> Vec<String> {
        #[cfg(windows)]
        {
            self.panes.lock().unwrap().keys().cloned().collect()
        }
        #[cfg(not(windows))]
        {
            Vec::new()
        }
    }

    /// Lets go of pane `session`'s job, ending every process in it first when `terminate`.
    /// True only when it had a job and the kernel ended it.
    pub(crate) fn close_job(&self, session: &str, terminate: bool) -> bool {
        #[cfg(windows)]
        if let Some(job) = self.panes.lock().unwrap().remove(session) {
            return terminate && job.terminate();
        }
        let _ = (session, terminate);
        false
    }

    /// False when `session` is already being ended; the caller then does nothing.
    pub(crate) fn begin_ending(&self, session: &str) -> bool {
        self.ending.lock().unwrap().insert(session.to_string())
    }

    pub(crate) fn done_ending(&self, session: &str) {
        self.ending.lock().unwrap().remove(session);
    }

    pub(crate) fn quit_kills(&self) -> bool {
        self.quit_kills.load(Ordering::Relaxed)
    }

    pub(crate) fn aggressive(&self) -> bool {
        self.aggressive.load(Ordering::Relaxed)
    }

    /// The kernel cannot spare anything, so only an aggressive quit may leave it to the jobs.
    #[cfg(windows)]
    fn kill_on_close(&self) -> bool {
        self.quit_kills() && self.aggressive()
    }

    pub(crate) fn set_quit_kills(&self, on: bool) {
        self.quit_kills.store(on, Ordering::Relaxed);
        self.reconfigure();
    }

    pub(crate) fn set_aggressive(&self, on: bool) {
        self.aggressive.store(on, Ordering::Relaxed);
        self.reconfigure();
    }

    /// On Windows the jobs' own flag follows both switches, so an aggressive quit survives a crash.
    fn reconfigure(&self) {
        #[cfg(windows)]
        for (id, job) in self.panes.lock().unwrap().iter() {
            if let Err(e) = job.kill_on_close(self.kill_on_close()) {
                log::warn!("pane job {id}: {e}");
            }
        }
    }

    fn set(&self, low: bool) -> Result<(), String> {
        self.low.store(low, Ordering::Relaxed);
        #[cfg(windows)]
        if let Some(job) = &self.job {
            use windows_sys::Win32::System::Threading::{
                BELOW_NORMAL_PRIORITY_CLASS, NORMAL_PRIORITY_CLASS,
            };
            if low {
                return job.limit(Some(BELOW_NORMAL_PRIORITY_CLASS));
            }
            // Lift the running trees back to normal, then let go so a program may choose again.
            job.limit(Some(NORMAL_PRIORITY_CLASS))?;
            return job.limit(None);
        }
        Ok(())
    }
}

/// Settings › Launching. On macOS only panes started afterwards follow: raising a process back
/// needs root, so lowering the running ones would be a switch that cannot be undone.
#[tauri::command(async)]
pub(crate) fn set_pane_priority(state: State<AppState>, low: bool) -> Result<(), String> {
    if state.pane_priority.low.load(Ordering::Relaxed) != low {
        log::info!("pane priority · {}", if low { "below normal" } else { "normal" });
    }
    state.pane_priority.set(low)
}

/// Settings › Launching: whether quitting Episko ends what its panes started.
#[tauri::command(async)]
pub(crate) fn set_quit_kills(state: State<AppState>, on: bool) {
    if state.pane_priority.quit_kills() != on {
        log::info!("quit ends panes · {on}");
    }
    state.pane_priority.set_quit_kills(on);
}

/// Settings › Launching, *When a pane closes*: "safe" (the default, and any unknown value) or
/// "aggressive".
#[tauri::command(async)]
pub(crate) fn set_pane_kill(state: State<AppState>, mode: String) {
    let on = mode == "aggressive";
    if state.pane_priority.aggressive() != on {
        log::info!("pane kill · {}", if on { "aggressive" } else { "safe" });
    }
    state.pane_priority.set_aggressive(on);
}

#[cfg(windows)]
mod win {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectBasicProcessIdList, JobObjectExtendedLimitInformation,
        QueryInformationJobObject, SetInformationJobObject, JOBOBJECT_BASIC_PROCESS_ID_LIST,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_BREAKAWAY_OK, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOB_OBJECT_LIMIT_PRIORITY_CLASS, TerminateJobObject,
    };
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};

    pub(super) struct Job(HANDLE);
    // SAFETY: a job handle names a kernel object; every call made on it here is thread-safe.
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    fn os_err() -> String {
        std::io::Error::last_os_error().to_string()
    }

    impl Job {
        pub(super) fn new() -> Option<Job> {
            // SAFETY: no attributes and no name: an anonymous job owned by this process.
            let h = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            if h.is_null() {
                log::warn!("pane priority: no job object: {}", os_err());
                return None;
            }
            Some(Job(h))
        }

        /// `Some(class)` pins every process in the job to it, and they cannot raise themselves.
        pub(super) fn limit(&self, class: Option<u32>) -> Result<(), String> {
            self.configure(class.map_or(0, |_| JOB_OBJECT_LIMIT_PRIORITY_CLASS), class.unwrap_or(0))
        }

        /// A pane's job: the kernel ends its processes when Episko's last handle closes.
        pub(super) fn kill_on_close(&self, on: bool) -> Result<(), String> {
            self.configure(if on { JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE } else { 0 }, 0)
        }

        pub(super) fn terminate(&self) -> bool {
            // SAFETY: a live job handle; exit code 1, as taskkill /F leaves.
            unsafe { TerminateJobObject(self.0, 1) != 0 }
        }

        /// Every pid in the job, grown and retried while the kernel says the buffer is short.
        pub(super) fn pids(&self) -> Vec<u32> {
            let head_len = std::mem::offset_of!(JOBOBJECT_BASIC_PROCESS_ID_LIST, ProcessIdList) / std::mem::size_of::<usize>();
            let mut room = 256usize;
            loop {
                // usize slots keep the buffer aligned for the ULONG_PTR list the struct ends in.
                let mut buf = vec![0usize; head_len + room];
                let len = (buf.len() * std::mem::size_of::<usize>()) as u32;
                // SAFETY: `buf` outlives the call and `len` is its exact size in bytes.
                let ok = unsafe {
                    QueryInformationJobObject(
                        self.0,
                        JobObjectBasicProcessIdList,
                        buf.as_mut_ptr().cast(),
                        len,
                        std::ptr::null_mut(),
                    )
                };
                // SAFETY: the buffer starts with the struct's header and is at least that long.
                let head = unsafe { &*(buf.as_ptr() as *const JOBOBJECT_BASIC_PROCESS_ID_LIST) };
                if ok != 0 {
                    let n = (head.NumberOfProcessIdsInList as usize).min(room);
                    return buf[head_len..head_len + n].iter().map(|&p| p as u32).collect();
                }
                if head.NumberOfAssignedProcesses as usize <= room || room >= 1 << 16 {
                    log::warn!("pane job: list pids: {}", os_err());
                    return Vec::new();
                }
                room = head.NumberOfAssignedProcesses as usize + 64;
            }
        }

        fn configure(&self, flags: u32, class: u32) -> Result<(), String> {
            // SAFETY: an all-zero JOBOBJECT_EXTENDED_LIMIT_INFORMATION is "no limits".
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
            // Breakaway stays allowed: a program that asks to leave the job must still start.
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_BREAKAWAY_OK | flags;
            info.BasicLimitInformation.PriorityClass = class;
            // SAFETY: `info` outlives the call and the length is its exact size.
            let ok = unsafe {
                SetInformationJobObject(
                    self.0,
                    JobObjectExtendedLimitInformation,
                    (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
            };
            if ok == 0 { Err(format!("set job limits: {}", os_err())) } else { Ok(()) }
        }

        /// Its children follow it into the job; only what it started before this call does not.
        pub(super) fn assign(&self, pid: u32) -> Result<(), String> {
            // SAFETY: the handle is closed below on every path.
            let p = unsafe { OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid) };
            if p.is_null() {
                return Err(os_err());
            }
            let ok = unsafe { AssignProcessToJobObject(self.0, p) };
            let err = os_err();
            unsafe { CloseHandle(p) };
            if ok == 0 { Err(err) } else { Ok(()) }
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            // The priority job never kills on close; a pane's follows `set_quit_kills`.
            unsafe { CloseHandle(self.0) };
        }
    }
}

#[cfg(all(test, any(windows, target_os = "macos")))]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};

    /// A child that lives long enough to be measured, killed on drop.
    struct Sleeper(std::process::Child);
    impl Drop for Sleeper {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    fn sleeper() -> Sleeper {
        #[cfg(windows)]
        let c = Command::new("ping").args(["-n", "30", "127.0.0.1"]).stdout(Stdio::null()).spawn();
        #[cfg(not(windows))]
        let c = Command::new("sleep").arg("30").stdout(Stdio::null()).spawn();
        Sleeper(c.expect("spawn a sleeper"))
    }

    #[cfg(windows)]
    fn class_of(pid: u32) -> u32 {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{
            GetPriorityClass, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        };
        let h = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        assert!(!h.is_null(), "open pid {pid}");
        let c = unsafe { GetPriorityClass(h) };
        unsafe { CloseHandle(h) };
        c
    }

    /// Executed against real processes: the struct layout, the flags and the runtime switch are
    /// exactly what a read of the code cannot vouch for.
    #[cfg(windows)]
    #[test]
    fn job_lowers_a_pane_and_the_switch_reaches_it_while_it_runs() {
        use windows_sys::Win32::System::Threading::{BELOW_NORMAL_PRIORITY_CLASS, NORMAL_PRIORITY_CLASS};
        let p = PanePriority::new(true);
        let s = sleeper();
        // The runner's own class, not NORMAL: GitHub's Windows runner starts a step below normal.
        assert_eq!(class_of(s.0.id()), class_of(std::process::id()), "a child starts at its parent's class");
        p.adopt("t", Some(s.0.id()));
        assert_eq!(class_of(s.0.id()), BELOW_NORMAL_PRIORITY_CLASS);
        p.set(false).unwrap();
        assert_eq!(class_of(s.0.id()), NORMAL_PRIORITY_CLASS, "switching off lifts the running pane");
        p.set(true).unwrap();
        assert_eq!(class_of(s.0.id()), BELOW_NORMAL_PRIORITY_CLASS, "and on lowers it again");
    }

    #[cfg(windows)]
    #[test]
    fn a_pane_adopted_while_off_keeps_its_class() {
        let p = PanePriority::new(false);
        let s = sleeper();
        p.adopt("t", Some(s.0.id()));
        assert_eq!(class_of(s.0.id()), class_of(std::process::id()));
    }

    #[cfg(windows)]
    fn alive(pid: u32) -> bool {
        use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
        let mut sys = System::new();
        sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
        sys.process(Pid::from_u32(pid)).is_some()
    }

    /// The leak no ppid walk reaches: the grandchild's parent is dead, so nothing links it to
    /// the pane any more. Only the job still holds it.
    #[cfg(windows)]
    #[test]
    fn a_pane_job_lists_and_ends_a_grandchild_whose_parent_died() {
        use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};
        let p = PanePriority::new(false);
        let mut cmd = Command::new("cmd")
            .args(["/c", "ping -n 2 127.0.0.1 >nul & start /b ping -n 30 127.0.0.1 >nul"])
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let root = cmd.id();
        p.adopt("a", Some(root));
        cmd.wait().unwrap();
        let mut sys = System::new();
        sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
        let orphan = sys
            .processes()
            .iter()
            .find(|(_, q)| q.parent().map(|pp| pp.as_u32()) == Some(root))
            .map(|(pid, _)| pid.as_u32())
            .expect("the backgrounded ping outlived cmd");
        assert!(p.job_pids("a").contains(&orphan), "the job still lists it");
        assert!(p.close_job("a", true), "the pane had a job");
        std::thread::sleep(std::time::Duration::from_millis(500));
        assert!(!alive(orphan), "the orphan died with its pane's job");
        assert!(!p.close_job("a", true), "a job is ended once");
    }

    /// Finding 2: a job nothing was assigned to is no job, or a pane would count as ended.
    #[cfg(windows)]
    #[test]
    fn a_failed_adoption_leaves_the_pane_without_a_job() {
        let p = PanePriority::new(false);
        p.adopt("gone", Some(0xFFFF_FFF0));
        assert!(!p.has_job("gone"));
        assert!(p.job_pids("gone").is_empty());
    }

    /// The kernel cannot spare anything, so only aggressive + quit-kills may leave it the jobs.
    #[cfg(windows)]
    #[test]
    fn quitting_leaves_a_pane_to_its_job_only_when_aggressive_and_on() {
        for (kills, aggressive) in [(true, true), (true, false), (false, true), (false, false)] {
            let p = PanePriority::new(false);
            p.set_quit_kills(!kills);
            p.set_aggressive(!aggressive);
            let mut s = sleeper();
            p.adopt("a", Some(s.0.id()));
            // A change reaches the jobs already open.
            p.set_quit_kills(kills);
            p.set_aggressive(aggressive);
            drop(p);
            std::thread::sleep(std::time::Duration::from_millis(300));
            assert_eq!(s.0.try_wait().unwrap().is_some(), kills && aggressive, "kills {kills}, aggressive {aggressive}");
        }
    }

    #[test]
    fn a_pane_is_ended_once_at_a_time() {
        let p = PanePriority::new(false);
        assert!(p.begin_ending("a"));
        assert!(!p.begin_ending("a"), "a second close while the first runs is a no-op");
        assert!(p.begin_ending("b"));
        p.done_ending("a");
        assert!(p.begin_ending("a"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn nice_follows_the_setting_at_launch() {
        let nice = |pid: u32| unsafe { libc::getpriority(libc::PRIO_PROCESS, pid) };
        // Relative to the runner's own nice, which a child inherits and cannot go below.
        let own = nice(0);
        let low = sleeper();
        PanePriority::new(true).adopt("t", Some(low.0.id()));
        assert_eq!(nice(low.0.id()), NICE.max(own));
        let normal = sleeper();
        PanePriority::new(false).adopt("t", Some(normal.0.id()));
        assert_eq!(nice(normal.0.id()), own);
    }
}
