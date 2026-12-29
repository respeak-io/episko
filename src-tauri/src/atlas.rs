//! The Atlas tab's backend: which captures a project's checkouts hold, and a small file server that
//! shows one in project-atlas's own viewer (vendored in `atlas-viewer/`). Reads only (docs/atlas.md).

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use serde::de::IgnoredAny;
use tauri::State;

use crate::platform::{norm_path, physical_cwd, under};
use crate::telemetry::header_value;
use crate::{git, AppState};

const FORMAT: &str = "atlas/2"; // what the vendored viewer reads
const MAX_INDEX: u64 = 64 << 20; // atlas.json; the largest seen is 1 MB
const MAX_FILE: u64 = 256 << 20;
const MAX_ANSWERS: usize = 64; // requests answered at once; a browser opens 6 connections per page
/// The viewer's files by name, vendored by scripts/vendor-atlas.mjs.
const VIEWER: &[(&str, &[u8])] = include!("../atlas-viewer/files.rs");
const KEEP: usize = 8; // addresses kept per kind, for frames a reload never closed and browser tabs

// ---------- what there is ----------

#[derive(serde::Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Checkout {
    path: String, // the folder that holds `atlas/`: a checkout, or the project's folder inside it
    branch: Option<String>,
    is_main: bool,
    head: Option<String>, // short sha
    config: bool,
}

#[derive(serde::Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Capture {
    dir: String,
    checkout: String,
    name: String, // `.out`, or `.out-<name>` for a copy somebody kept
    product: String,
    captured_at: String,
    commit: Option<String>,
    branch: Option<String>, // at capture time; the checkout may have moved on
    behind: Option<u32>,    // commits HEAD has that the capture has not; None when git cannot tell
    screens: usize,
    stories: usize,
    failed: Vec<String>, // the journeys that broke off
    compared: Option<Compared>,
    error: Option<String>,
}

/// A capture's `diff.json`: which one it was compared with, by its time, and when.
#[derive(serde::Serialize, Debug)]
struct Compared {
    with: String,
    at: u64, // ms, the file's own time
}

#[derive(serde::Serialize, Debug, Default)]
pub(crate) struct AtlasList {
    at: Option<String>, // the folder asked about, spelled as the checkouts are
    checkouts: Vec<Checkout>,
    captures: Vec<Capture>,
}

/// `atlas.json`, as far as a row needs it; the screens are counted, not kept.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Index {
    #[serde(default)]
    product: String,
    #[serde(default)]
    captured_at: String,
    commit: Option<String>,
    branch: Option<String>,
    screens: Vec<IgnoredAny>,
    #[serde(default)]
    stories: Vec<IgnoredAny>,
    #[serde(default)]
    failed: Vec<Failed>,
}

#[derive(serde::Deserialize)]
struct Failed {
    #[serde(default)]
    journey: String,
}

/// Every checkout of the project in `dir`. A project in a subfolder of its repository keeps that
/// subfolder in each; a folder outside any repository is its own only checkout.
fn checkouts(dir: &str) -> Vec<Checkout> {
    let here = norm_path(&physical_cwd(dir));
    let heads = git::worktree_heads(dir.to_string());
    let own = heads.iter().filter(|h| under(Path::new(&here), Path::new(&h.path))).max_by_key(|h| h.path.len());
    let at = |path: PathBuf, branch: Option<String>, is_main: bool| Checkout {
        config: path.join("atlas").join("atlas.config.mjs").is_file(),
        path: norm_path(&path.to_string_lossy()),
        branch,
        is_main,
        head: None,
    };
    let Some(own) = own else { return vec![at(PathBuf::from(&here), None, true)] };
    let inner = here[own.path.len()..].trim_start_matches(['/', '\\']).to_string();
    heads
        .iter()
        .filter(|h| h.exists)
        .map(|h| {
            let root = PathBuf::from(&h.path);
            at(if inner.is_empty() { root } else { root.join(&inner) }, Some(h.branch.clone()), h.is_main)
        })
        .collect()
}

/// The capture folders of one checkout: name and path, `.out` first. One that a link leads out of
/// the checkout is left out, so opening an atlas can never serve another folder.
fn folders(checkout: &str) -> Vec<(String, PathBuf)> {
    let Ok(home) = std::fs::canonicalize(checkout) else { return vec![] };
    let Ok(entries) = std::fs::read_dir(Path::new(checkout).join("atlas")) else { return vec![] };
    let mut out: Vec<(String, PathBuf)> = entries
        .flatten()
        .map(|e| (e.file_name().to_string_lossy().into_owned(), e.path()))
        .filter(|(name, _)| name == ".out" || name.starts_with(".out-"))
        .filter(|(_, p)| p.join("atlas.json").is_file())
        .filter(|(_, p)| std::fs::canonicalize(p).is_ok_and(|real| under(&real, &home)))
        .collect();
    out.sort();
    out
}

fn read_index<T: serde::de::DeserializeOwned>(file: &Path) -> Result<T, String> {
    let size = std::fs::metadata(file).map_err(|e| e.to_string())?.len();
    if size > MAX_INDEX {
        return Err(format!("atlas.json is {} MB", size >> 20));
    }
    let text = std::fs::read(file).map_err(|e| e.to_string())?;
    #[derive(serde::Deserialize)]
    struct Head {
        format: Option<String>,
    }
    let broken = |e: serde_json::Error| format!("atlas.json cannot be read: {e}");
    let head: Head = serde_json::from_slice(&text).map_err(broken)?;
    match head.format.as_deref() {
        Some(FORMAT) => serde_json::from_slice(&text).map_err(broken),
        Some(f) => Err(format!("made in the format {f}; this Episko reads {FORMAT}")),
        None => Err("atlas.json names no format".into()),
    }
}

/// A capture's commit goes into a git argument, so only a sha gets there.
fn behind(checkout: &str, commit: &str) -> Option<u32> {
    if !(4..=64).contains(&commit.len()) || !commit.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let range = format!("{commit}..HEAD");
    let out = git::git_cmd(checkout, &["rev-list", "--count", &range, "--"]).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().parse().ok())?
}

fn compared(dir: &Path) -> Option<Compared> {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Stamp {
        captured_at: String,
    }
    #[derive(serde::Deserialize)]
    struct Diff {
        before: Stamp,
    }
    let file = dir.join("diff.json");
    let meta = std::fs::metadata(&file).ok().filter(|m| m.len() <= MAX_INDEX)?;
    let at = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64;
    let diff: Diff = serde_json::from_slice(&std::fs::read(file).ok()?).ok()?;
    Some(Compared { with: diff.before.captured_at, at })
}

fn capture(at: &Checkout, name: String, dir: &Path) -> Capture {
    let row = Capture { dir: norm_path(&dir.to_string_lossy()), checkout: at.path.clone(), name, ..Default::default() };
    match read_index::<Index>(&dir.join("atlas.json")) {
        Err(e) => Capture { error: Some(e), ..row },
        Ok(x) => Capture {
            behind: x.commit.as_deref().and_then(|c| behind(&at.path, c)),
            product: x.product,
            captured_at: x.captured_at,
            commit: x.commit,
            branch: x.branch,
            screens: x.screens.len(),
            stories: x.stories.len(),
            failed: x.failed.into_iter().map(|f| f.journey).collect(),
            compared: compared(dir),
            ..row
        },
    }
}

/// Whether the tab has anything to show: files looked up, none read, since every opened project asks.
#[tauri::command(async)]
pub(crate) fn atlas_here(dir: String) -> bool {
    checkouts(&dir).iter().any(|c| c.config || !folders(&c.path).is_empty())
}

/// The same without git: every launch asks, on the window's own thread. `project` as well, since a new
/// worktree starts at its root and the atlas may lie in the project's subfolder.
pub(crate) fn beside(workdir: &str, project: &str) -> bool {
    [workdir, project].iter().any(|dir| {
        let at = Path::new(dir).join("atlas");
        at.join("atlas.config.mjs").is_file() || at.join(".out").join("atlas.json").is_file()
    })
}

#[derive(serde::Serialize, serde::Deserialize, Debug, PartialEq)]
pub(crate) struct Named {
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    steps: Vec<String>, // a story's screens
}

/// What a capture can be asked to show, by name (`show_in_atlas`).
#[derive(serde::Serialize, serde::Deserialize, Debug)]
pub(crate) struct Names {
    screens: Vec<Named>,
    #[serde(default)]
    stories: Vec<Named>,
}

#[tauri::command(async)]
pub(crate) fn atlas_index(dir: String, atlas: String) -> Result<Names, String> {
    let file = known(&dir, &atlas)?.join("atlas.json");
    read_index::<Names>(&file)
}

/// Every capture in the project's checkouts, read in full: only for a tab somebody looks at. `at` is a
/// folder to find among them: through a link it is spelled otherwise.
#[tauri::command(async)]
pub(crate) fn atlas_list(dir: String, at: Option<String>) -> AtlasList {
    let mut all = checkouts(&dir);
    let captures = std::thread::scope(|sc| {
        let jobs: Vec<_> = all
            .iter()
            .map(|c| sc.spawn(|| folders(&c.path).into_iter().map(|(name, p)| capture(c, name, &p)).collect::<Vec<_>>()))
            .collect();
        jobs.into_iter().flat_map(|j| j.join().unwrap_or_default()).collect()
    });
    for c in &mut all {
        c.head = git::git_head(c.path.clone()).map(|h| h.short);
    }
    AtlasList { at: at.map(|a| norm_path(&physical_cwd(&a))), checkouts: all, captures }
}

/// One capture in project-atlas's own history, which it keeps in the git folder for all worktrees.
#[derive(serde::Serialize, Debug, PartialEq)]
pub(crate) struct Past {
    commit: String,
    at: String,
    taken: u32,
    count: u32,
    full: bool,
    dirty: bool, // of more than the commit: a file git knows was not committed
}

/// Which commits were captured. Only the records' heads; the pages behind them are the command's to read.
#[tauri::command(async)]
pub(crate) fn atlas_past(dir: String) -> Vec<Past> {
    #[derive(serde::Deserialize)]
    struct Record {
        v: u32,
        commit: String,
        at: String,
        taken: u32,
        count: u32,
        full: bool,
        dirty: Option<serde_json::Value>,
        #[serde(default)]
        loose: Vec<String>,
    }
    let here = norm_path(&physical_cwd(&dir));
    let ask = |args: &[&str]| {
        let out = git::git_cmd(&here, args).output().ok().filter(|o| o.status.success())?;
        Some(String::from_utf8_lossy(&out.stdout).trim_end_matches(['\r', '\n']).to_string())
    };
    let Some(common) = ask(&["rev-parse", "--path-format=absolute", "--git-common-dir"]) else { return vec![] };
    let inner = ask(&["rev-parse", "--show-prefix"]).unwrap_or_default();
    let name = format!("{inner}atlas").replace('/', "+");
    let Ok(entries) = std::fs::read_dir(Path::new(&common).join("atlas").join(name).join("captures")) else { return vec![] };
    entries
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "json") && e.metadata().is_ok_and(|m| m.len() <= MAX_INDEX))
        .filter_map(|e| serde_json::from_slice::<Record>(&std::fs::read(e.path()).ok()?).ok())
        .filter(|r| r.v == 1 && r.commit.bytes().all(|b| b.is_ascii_hexdigit()))
        .map(|r| Past { commit: r.commit, at: r.at, taken: r.taken, count: r.count, full: r.full, dirty: r.dirty.is_some_and(|d| d.as_object().is_none_or(|files| files.keys().any(|f| !r.loose.contains(f)))) })
        .collect()
}

// ---------- showing one ----------

struct Shown {
    token: String,
    atlas: PathBuf, // canonical, as `before`
    before: Option<PathBuf>,
    outside: bool, // for the user's browser, so nothing here hears it close
}

/// The server's port once it runs, and the captures it answers for.
#[derive(Default)]
pub(crate) struct Shelf {
    port: Mutex<Option<u16>>,
    shown: Mutex<Vec<Shown>>,
}

/// The viewer's address for one capture, compared with `before` when given. `dir` is the project, and
/// only a folder `atlas_list` finds in it opens. `outside` is an address for the user's browser.
#[tauri::command(async)]
pub(crate) fn atlas_open(
    state: State<AppState>, dir: String, atlas: String, before: Option<String>, outside: bool,
) -> Result<String, String> {
    open(&state.atlas, &dir, &atlas, before.as_deref(), outside)
}

/// The frame left this address: it answers 404 from now on.
#[tauri::command(async)]
pub(crate) fn atlas_close(state: State<AppState>, url: String) {
    state.atlas.shown.lock().unwrap().retain(|s| !url.contains(&s.token));
}

/// A folder `atlas_list` finds in the project `dir`, canonical; any other is refused.
fn known(dir: &str, want: &str) -> Result<PathBuf, String> {
    let hit = checkouts(dir).iter().flat_map(|c| folders(&c.path)).map(|(_, p)| p).find(|p| norm_path(&p.to_string_lossy()) == want);
    hit.and_then(|p| std::fs::canonicalize(p).ok()).ok_or_else(|| format!("{want} is no atlas of this project"))
}

fn open(shelf: &Arc<Shelf>, dir: &str, atlas: &str, before: Option<&str>, outside: bool) -> Result<String, String> {
    let atlas = known(dir, atlas)?;
    let before = before.map(|b| known(dir, b)).transpose()?;
    let port = serve(shelf)?;
    let token = crate::mcp::token()?;
    let query = if before.is_some() { "?atlas=../atlas/&before=../before/" } else { "?atlas=../atlas/" };
    let url = format!("http://127.0.0.1:{port}/{token}/viewer/index.html{query}");
    let mut shown = shelf.shown.lock().unwrap();
    if shown.iter().filter(|s| s.outside == outside).count() >= KEEP {
        if let Some(oldest) = shown.iter().position(|s| s.outside == outside) {
            shown.remove(oldest);
        }
    }
    shown.push(Shown { token, atlas, before, outside });
    Ok(url)
}

/// The running server's port, starting it on the first open and again if its listener ever died.
/// A server and no `atlas:` scheme: Tauri takes a registered scheme's pages for its own and lets them
/// call every command; one from 127.0.0.1 is remote and refused (`a_page_of_this_server_…` below).
fn serve(shelf: &Arc<Shelf>) -> Result<u16, String> {
    let mut port = shelf.port.lock().unwrap();
    if let Some(p) = *port {
        return Ok(p);
    }
    let server = tiny_http::Server::http("127.0.0.1:0").map_err(|e| format!("atlas server: {e}"))?;
    let got = server.server_addr().to_ip().map(|a| a.port()).ok_or("atlas server: no port")?;
    log::info!("atlas server on 127.0.0.1:{got}");
    let mine = shelf.clone();
    std::thread::spawn(move || keep(server, got, &mine));
    *port = Some(got);
    Ok(got)
}

/// tiny_http drops its listener on any accept() error. The addresses handed out name this port, so it is
/// taken again; only when that fails does the next open start another.
fn keep(mut server: tiny_http::Server, port: u16, shelf: &Arc<Shelf>) {
    let busy = Arc::new(AtomicUsize::new(0));
    loop {
        take(&server, port, shelf, &busy);
        log::error!("atlas server on :{port} stopped");
        // A connection from before is still read by the old server and hangs unless somebody answers.
        let (old, mine, count) = (server, shelf.clone(), busy.clone());
        std::thread::spawn(move || take(&old, port, &mine, &count));
        match again(port) {
            Some(s) => server = s,
            None => break,
        }
    }
    *shelf.port.lock().unwrap() = None;
}

fn again(port: u16) -> Option<tiny_http::Server> {
    [50, 250, 1000, 5000].into_iter().find_map(|ms| {
        std::thread::sleep(std::time::Duration::from_millis(ms));
        tiny_http::Server::http(("127.0.0.1", port)).ok()
    })
}

/// Answers until the listener is gone.
fn take(server: &tiny_http::Server, port: u16, shelf: &Arc<Shelf>, busy: &Arc<AtomicUsize>) {
    while let Ok(req) = server.recv() {
        // A thread per answer: a client that stops reading holds its own answer and no other.
        if busy.fetch_add(1, Ordering::SeqCst) >= MAX_ANSWERS {
            busy.fetch_sub(1, Ordering::SeqCst);
            let _ = req.respond(tiny_http::Response::empty(503));
            continue;
        }
        let (shelf, busy) = (shelf.clone(), busy.clone());
        std::thread::spawn(move || {
            answer(&shelf, port, req);
            busy.fetch_sub(1, Ordering::SeqCst);
        });
    }
}

struct Answer {
    body: Vec<u8>,
    name: String, // the file's, which decides the headers
    ours: bool,   // the viewer's own, and nothing captured
}

fn answer(shelf: &Shelf, port: u16, req: tiny_http::Request) {
    use tiny_http::Method;
    // Another site's page may resolve its own name to this address and read along.
    let host = header_value(&req, "Host").unwrap_or_default();
    let got = if host != format!("127.0.0.1:{port}") && host != format!("localhost:{port}") {
        Err(403)
    } else if !matches!(req.method(), Method::Get | Method::Head) {
        Err(405)
    } else {
        find(shelf, req.url())
    };
    let _ = match got {
        Err(code) => req.respond(tiny_http::Response::empty(code)),
        Ok(a) => {
            // Above its threshold tiny_http would send chunks and no length.
            let mut res = tiny_http::Response::from_data(a.body).with_chunked_threshold(usize::MAX);
            for (k, v) in headers(&a.name, a.ours) {
                res.add_header(tiny_http::Header::from_bytes(k, v).unwrap());
            }
            req.respond(res)
        }
    };
}

/// Kept the same as project-atlas's src/serve.mjs, which the viewer is written against.
fn headers(name: &str, ours: bool) -> Vec<(&'static str, &'static str)> {
    let lower = name.to_ascii_lowercase();
    let ext = lower.rsplit_once('.').map_or("", |(_, e)| e);
    let mut out = vec![("Content-Type", mime(ext)), ("Cache-Control", "no-cache")];
    // A sandboxed frame has no origin of its own, and its fonts are fetched with CORS. Fonts only:
    // any website can make such a frame and would read the rest.
    if matches!(ext, "woff2" | "woff" | "ttf" | "otf") {
        out.push(("Access-Control-Allow-Origin", "null"));
    }
    // Everything but the viewer is somebody else's markup, and opened by its address it has this origin.
    if !ours && matches!(ext, "html" | "svg") {
        out.push(("Content-Security-Policy", "script-src 'none'; object-src 'none'; form-action 'none'"));
    }
    out
}

fn mime(ext: &str) -> &'static str {
    match ext {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "png" => "image/png",
        "webp" => "image/webp",
        "jpg" => "image/jpeg",
        "gif" => "image/gif",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "svg" => "image/svg+xml",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        _ => "application/octet-stream",
    }
}

/// `/<token>/viewer/…`, `/<token>/atlas/…` or `/<token>/before/…` to its bytes, or the status that says no.
fn find(shelf: &Shelf, url: &str) -> Result<Answer, u16> {
    let path = decoded(url.split(['?', '#']).next().unwrap_or("")).ok_or(400u16)?;
    let mut parts = path.strip_prefix('/').ok_or(400u16)?.splitn(3, '/');
    let (token, mount, rest) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""), parts.next().unwrap_or(""));
    let root = {
        let shown = shelf.shown.lock().unwrap();
        let s = shown.iter().find(|s| s.token == token).ok_or(404u16)?;
        match mount {
            "viewer" => None,
            "atlas" => Some(s.atlas.clone()),
            "before" => Some(s.before.clone().ok_or(404u16)?),
            _ => return Err(404),
        }
    };
    let Some(root) = root else { return viewer(rest) };
    // `:` is a drive or a second stream of a file on Windows, `\` a separator there.
    if rest.split('/').any(|p| matches!(p, "" | "." | "..") || p.contains(['\\', ':', '\0'])) {
        return Err(403);
    }
    let file = std::fs::canonicalize(root.join(rest)).map_err(|_| 404u16)?;
    if !under(&file, &root) {
        return Err(403); // a link in the folder that leads out of it
    }
    let meta = std::fs::metadata(&file).map_err(|_| 404u16)?;
    if !meta.is_file() || meta.len() > MAX_FILE {
        return Err(404);
    }
    // Read whole and closed again: Windows will not move a capture into place over an open file.
    let body = std::fs::read(&file).map_err(|_| 404u16)?;
    Ok(Answer { body, name: file.file_name().unwrap_or_default().to_string_lossy().into_owned(), ours: false })
}

fn viewer(name: &str) -> Result<Answer, u16> {
    let name = if name.is_empty() { "index.html" } else { name };
    let (_, body) = VIEWER.iter().find(|(n, _)| *n == name).ok_or(404u16)?;
    Ok(Answer { body: body.to_vec(), name: name.to_string(), ours: true })
}

/// Percent-decoded, `None` for a broken escape or bytes that are no UTF-8.
fn decoded(path: &str) -> Option<String> {
    let mut out = Vec::with_capacity(path.len());
    let mut b = path.bytes();
    while let Some(c) = b.next() {
        if c != b'%' {
            out.push(c);
            continue;
        }
        let hex = [b.next()?, b.next()?];
        if !hex.iter().all(u8::is_ascii_hexdigit) {
            return None;
        }
        out.push(u8::from_str_radix(std::str::from_utf8(&hex).ok()?, 16).ok()?);
    }
    String::from_utf8(out).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::{git, scratch_dir};
    use std::io::{Read, Write};
    use std::net::TcpStream;

    fn write(root: &Path, rel: &str, body: impl AsRef<[u8]>) {
        let p = root.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, body).unwrap();
    }

    fn index(commit: &str) -> String {
        format!(
            r#"{{"format":"atlas/2","product":"Demo","capturedAt":"2026-12-24T12:18:23.135Z","commit":"{commit}","branch":"main",
            "screens":[{{"id":"a--phone"}},{{"id":"b--phone"}}],"stories":[{{"id":"s"}}],
            "failed":[{{"journey":"pay","device":"phone","error":"timeout"}}]}}"#
        )
    }

    fn commit(dir: &Path, msg: &str) -> String {
        git(dir, &["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", msg]);
        crate::git::git_head(dir.to_string_lossy().into_owned()).unwrap().short
    }

    /// A repository with a capture in main, and a worktree with a kept copy and a broken capture.
    fn repo() -> (PathBuf, PathBuf) {
        let base = scratch_dir();
        let (main, wt) = (base.join("app"), base.join("wt"));
        std::fs::create_dir_all(&main).unwrap();
        git(&main, &["init", "-q", "-b", "main"]);
        let sha = commit(&main, "one");
        git(&main, &["worktree", "add", "-q", "-b", "feat/x", &wt.to_string_lossy()]);
        write(&main, "atlas/atlas.config.mjs", "export default {}");
        write(&main, "atlas/.out/atlas.json", index(&sha));
        write(&main, "atlas/.output/atlas.json", index(&sha)); // not a capture's name
        write(&wt, "atlas/.out-before/atlas.json", index("--output=x"));
        write(&wt, "atlas/.out/atlas.json", "{ not json");
        commit(&main, "two");
        (main, wt)
    }

    fn s(p: &Path) -> String {
        norm_path(&p.to_string_lossy())
    }

    #[test]
    fn lists_every_checkouts_captures_and_a_broken_one_as_a_row() {
        let (main, wt) = repo();
        let l = atlas_list(s(&wt), None); // asked from a worktree, answered for the repository
        assert_eq!(l.checkouts.iter().map(|c| (c.branch.as_deref().unwrap(), c.is_main, c.config)).collect::<Vec<_>>(),
            [("main", true, true), ("feat/x", false, false)]);
        assert!(l.checkouts.iter().all(|c| c.head.as_ref().is_some_and(|h| h.len() == 7)));
        assert_eq!(atlas_list(s(&main), Some(s(&wt.join(".")))).at.as_deref(), Some(l.checkouts[1].path.as_str()));
        let names: Vec<_> = l.captures.iter().map(|c| (c.checkout.clone(), c.name.as_str())).collect();
        assert_eq!(names, [(s(&main), ".out"), (s(&wt), ".out"), (s(&wt), ".out-before")]);
        let a = &l.captures[0];
        assert_eq!((a.product.as_str(), a.screens, a.stories, a.behind), ("Demo", 2, 1, Some(1)));
        assert_eq!(a.failed, ["pay"]);
        assert!(a.compared.is_none());
        write(&main, "atlas/.out/diff.json", r#"{"format":"atlas-diff/2","before":{"capturedAt":"T1","commit":null},"screens":[]}"#);
        let c = atlas_list(s(&main), None).captures.remove(0).compared.unwrap();
        assert!(c.with == "T1" && c.at > 1_700_000_000_000);
        assert!(l.captures[1].error.as_deref().unwrap().contains("cannot be read"));
        assert_eq!(l.captures[2].behind, None, "a commit that is no sha never reaches git");
        assert!(atlas_here(s(&main)));
    }

    #[test]
    fn names_what_a_capture_can_show_and_only_of_this_project() {
        let (main, wt) = repo();
        let names = atlas_index(s(&wt), s(&main.join("atlas/.out"))).unwrap();
        assert_eq!(names.screens.iter().map(|x| x.id.as_str()).collect::<Vec<_>>(), ["a--phone", "b--phone"]);
        assert_eq!(names.stories.iter().map(|x| x.id.as_str()).collect::<Vec<_>>(), ["s"]);
        assert!(atlas_index(s(&main), s(&wt.join("atlas/.out"))).unwrap_err().contains("cannot be read"));
        assert!(atlas_index(s(&main), s(&main.join("atlas"))).unwrap_err().contains("no atlas of this project"));
        let none = s(&scratch_dir());
        assert!(beside(&s(&main), &none) && beside(&none, &s(&wt)) && !beside(&none, &none));
    }

    #[test]
    fn a_plain_folder_and_a_subfolder_project_are_found_too() {
        let plain = scratch_dir();
        assert!(!atlas_here(s(&plain)));
        write(&plain, "atlas/atlas.config.mjs", "");
        assert!(atlas_here(s(&plain)));
        let l = atlas_list(s(&plain), None);
        assert_eq!((l.checkouts.len(), l.checkouts[0].config, l.captures.len()), (1, true, 0));

        let (main, wt) = repo();
        write(&main, "apps/web/atlas/.out/atlas.json", index("abcd"));
        std::fs::create_dir_all(wt.join("apps/web")).unwrap();
        let l = atlas_list(s(&main.join("apps").join("web")), None);
        assert_eq!(l.captures.iter().map(|c| c.checkout.clone()).collect::<Vec<_>>(), [s(&main.join("apps").join("web"))]);
    }

    #[test]
    fn knows_which_commits_were_captured_from_every_worktree_and_subfolder() {
        let (main, wt) = repo();
        let sha = "a".repeat(40);
        let record = |v: u32, dirty: &str| format!(r#"{{"v":{v},"at":"T","commit":"{sha}","tree":null,"dirty":{dirty},"taken":1,"count":2,"full":false,"screens":"x"}}"#);
        write(&main, ".git/atlas/atlas/captures/1.json", record(1, "null"));
        write(&main, ".git/atlas/atlas/captures/2.json", record(1, r#"{"a":null}"#));
        write(&main, ".git/atlas/atlas/captures/3.json", record(2, "null")); // a later kind
        // Only a file git does not know lay beside it: it is that commit's all the same.
        write(&main, ".git/atlas/atlas/captures/5.json", record(1, r#"{"n":"b"},"loose":["n"]"#));
        write(&main, ".git/atlas/atlas/captures/4.json", "{ not json");
        write(&main, ".git/atlas/apps+web+atlas/captures/1.json", record(1, "null"));
        let mut got = atlas_past(s(&wt));
        got.sort_by_key(|p| p.dirty);
        assert_eq!(got.iter().map(|p| p.dirty).collect::<Vec<_>>(), [false, false, true]);
        assert_eq!(got[0], Past { commit: sha, at: "T".into(), taken: 1, count: 2, full: false, dirty: false });
        std::fs::create_dir_all(main.join("apps/web")).unwrap();
        assert_eq!(atlas_past(s(&main.join("apps/web"))).len(), 1);
        assert!(atlas_past(s(&scratch_dir())).is_empty());
    }

    #[test]
    fn a_newer_format_is_named_rather_than_guessed_at() {
        let d = scratch_dir();
        write(&d, "atlas/.out/atlas.json", r#"{"format":"atlas/3","screens":{}}"#);
        assert_eq!(atlas_list(s(&d), None).captures[0].error.as_deref(), Some("made in the format atlas/3; this Episko reads atlas/2"));
    }

    // ---- the server, over a real socket ----

    struct Site {
        shelf: Arc<Shelf>,
        port: u16,
        base: String, // `/<token>`
        url: String,
        dir: PathBuf,
    }

    fn site() -> Site {
        let d = scratch_dir();
        write(&d, "atlas/.out/atlas.json", index("abcd"));
        write(&d, "atlas/.out/screens/a b/page.html", "<p>frozen</p>");
        write(&d, "atlas/.out/screens/a b/shot.webp", vec![7u8; 100_000]);
        write(&d, "atlas/.out/assets/logo.svg", "<svg/>");
        write(&d, "atlas/.out/assets/f.woff2", "font");
        write(&d, "atlas/.out-before/atlas.json", index("abcd"));
        write(&d, "atlas/secret.txt", "secret");
        let shelf = Arc::new(Shelf::default());
        let url = open(&shelf, &s(&d), &s(&d.join("atlas").join(".out")), Some(&s(&d.join("atlas").join(".out-before"))), false).unwrap();
        let rest = url.strip_prefix("http://127.0.0.1:").unwrap();
        let (port, path) = rest.split_once('/').unwrap();
        let base = format!("/{}", path.split_once('/').unwrap().0);
        Site { shelf, port: port.parse().unwrap(), base, url, dir: d }
    }

    fn raw(port: u16, text: &str) -> String {
        let mut c = TcpStream::connect(("127.0.0.1", port)).unwrap();
        c.set_read_timeout(Some(std::time::Duration::from_secs(10))).unwrap();
        c.write_all(text.as_bytes()).unwrap();
        let mut out = Vec::new();
        c.read_to_end(&mut out).unwrap();
        String::from_utf8_lossy(&out).into_owned()
    }

    fn ask(port: u16, method: &str, path: &str, host: &str) -> (u16, String) {
        let res = raw(port, &format!("{method} {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n"));
        (res.split(' ').nth(1).unwrap().parse().unwrap(), res)
    }

    impl Site {
        fn get(&self, path: &str) -> (u16, String) {
            ask(self.port, "GET", &format!("{}{path}", self.base), &format!("127.0.0.1:{}", self.port))
        }
    }

    #[test]
    fn serves_the_viewer_and_both_atlases_with_the_viewers_headers() {
        let t = site();
        assert!(t.url.ends_with("/viewer/index.html?atlas=../atlas/&before=../before/"), "{}", t.url);
        let (code, page) = t.get("/viewer/index.html?atlas=../atlas/");
        assert!(code == 200 && page.contains("Content-Type: text/html; charset=utf-8") && page.contains("./viewer.js"), "{page}");
        assert_eq!(t.get("/viewer/").0, 200);
        assert!(t.get("/viewer/viewer.js").1.contains("Content-Type: text/javascript"));
        assert_eq!(t.get("/viewer/VERSION").0, 404);
        assert_eq!((t.get("/atlas/atlas.json").0, t.get("/before/atlas.json").0), (200, 200));

        let (_, frozen) = t.get("/atlas/screens/a%20b/page.html");
        assert!(frozen.contains("Content-Security-Policy: script-src 'none'; object-src 'none'; form-action 'none'"), "{frozen}");
        assert!(t.get("/atlas/assets/logo.svg").1.contains("script-src 'none'"));
        assert!(!page.contains("Content-Security-Policy"), "the viewer runs its own script");
        let (_, shot) = t.get("/atlas/screens/a%20b/shot.webp");
        assert!(shot.contains("Content-Length: 100000") && shot.contains("Cache-Control: no-cache"), "{}", &shot[..300]);
        assert!(!shot.contains("Access-Control-Allow-Origin") && !shot.contains("Content-Security-Policy"));
        assert!(t.get("/atlas/assets/f.woff2").1.contains("Access-Control-Allow-Origin: null"));

        let (code, head) = ask(t.port, "HEAD", &format!("{}/atlas/assets/f.woff2", t.base), &format!("localhost:{}", t.port));
        assert!(code == 200 && head.contains("Content-Length: 4") && head.ends_with("\r\n\r\n"), "{head}");
    }

    #[test]
    fn answers_nobody_else_and_nothing_outside_the_folder() {
        let t = site();
        let own = format!("127.0.0.1:{}", t.port);
        let page = format!("{}/atlas/atlas.json", t.base);
        for host in ["evil.example", "127.0.0.1.evil.example", "127.0.0.1", "127.0.0.1:1"] {
            assert_eq!(ask(t.port, "GET", &page, host).0, 403, "{host}");
        }
        for method in ["POST", "PUT", "DELETE", "OPTIONS"] {
            assert_eq!(ask(t.port, method, &page, &own).0, 405, "{method}");
        }
        assert_eq!(ask(t.port, "GET", "/0123456789abcdef0123456789abcdef/atlas/atlas.json", &own).0, 404);
        assert_eq!(ask(t.port, "GET", "//atlas/atlas.json", &own).0, 404);
        for path in ["/atlas/../secret.txt", "/atlas/%2e%2e/secret.txt", "/atlas/..%2fsecret.txt", "/atlas/..%5csecret.txt",
            "/atlas/screens/a%20b/page.html::$DATA", "/atlas/C:/Windows/win.ini", "/atlas//atlas.json", "/atlas/atlas.json%00"] {
            assert_eq!(t.get(path).0, 403, "{path}");
        }
        assert_eq!((t.get("/atlas/%zz").0, t.get("/atlas/%ff").0), (400, 400));
        assert_eq!((t.get("/atlas/screens").0, t.get("/other/x").0, t.get("/viewer/../atlas/atlas.json").0), (404, 404, 404));
    }

    #[test]
    fn takes_its_own_port_again_after_the_listener_died() {
        let first = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let port = first.server_addr().to_ip().unwrap().port();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(100));
            drop(first);
        });
        assert_eq!(again(port).expect("the port is free again").server_addr().to_ip().unwrap().port(), port);
    }

    #[test]
    fn a_link_never_leads_out_of_the_folder() {
        let t = site();
        let (out, link) = (t.dir.join("atlas").join(".out"), "away");
        let away = scratch_dir();
        write(&away, "atlas.json", index("abcd"));
        #[cfg(unix)]
        let dir_link = |at: &Path| std::os::unix::fs::symlink(&away, at).unwrap();
        #[cfg(windows)] // a junction: a symlink needs a right the test has not
        let dir_link = |at: &Path| {
            assert!(std::process::Command::new("cmd").args(["/C", "mklink", "/J"]).arg(at).arg(&away).output().unwrap().status.success());
        };
        dir_link(&out.join(link));
        assert_eq!(t.get("/atlas/away/atlas.json").0, 403);
        dir_link(&t.dir.join("atlas").join(".out-away"));
        assert!(atlas_list(s(&t.dir), None).captures.iter().all(|c| c.name != ".out-away"));
        assert!(open(&t.shelf, &s(&t.dir), &s(&t.dir.join("atlas").join(".out-away")), None, false).is_err());
    }

    #[test]
    fn opens_only_what_the_list_finds_and_forgets_what_closed() {
        let t = site();
        let (dir, out) = (s(&t.dir), s(&t.dir.join("atlas").join(".out")));
        for no in [s(&t.dir), s(&t.dir.join("atlas")), format!("{out}/../.out"), s(&scratch_dir())] {
            assert!(open(&t.shelf, &dir, &no, None, false).is_err(), "{no}");
            assert!(open(&t.shelf, &dir, &out, Some(&no), false).is_err(), "{no}");
        }
        let browser = open(&t.shelf, &dir, &out, None, true).unwrap();
        assert!(browser.ends_with("?atlas=../atlas/") && browser.contains(&format!(":{}/", t.port)), "one server for all");
        // Frames never push a browser tab's address out, and the oldest of its own kind goes first.
        for _ in 0..KEEP {
            open(&t.shelf, &dir, &out, None, false).unwrap();
        }
        assert_eq!(t.get("/atlas/atlas.json").0, 404);
        assert_eq!(t.shelf.shown.lock().unwrap().iter().filter(|x| x.outside).count(), 1);
        t.shelf.shown.lock().unwrap().retain(|x| !browser.contains(&x.token));
        assert!(t.shelf.shown.lock().unwrap().iter().all(|x| !x.outside));
    }

    #[test]
    fn many_pictures_at_once_pass_a_client_that_never_reads() {
        let t = site();
        write(&t.dir.join("atlas").join(".out"), "big.png", vec![1u8; 32 << 20]);
        let host = format!("127.0.0.1:{}", t.port);
        // More than the socket buffers hold, asked for and never read.
        let stuck: Vec<_> = (0..12).map(|_| {
            let mut c = TcpStream::connect(("127.0.0.1", t.port)).unwrap();
            write!(c, "GET {}/atlas/big.png HTTP/1.1\r\nHost: {host}\r\n\r\n", t.base).unwrap();
            c
        }).collect();
        let started = std::time::Instant::now();
        std::thread::scope(|sc| {
            for _ in 0..41 {
                sc.spawn(|| for _ in 0..6 { assert_eq!(t.get("/atlas/screens/a%20b/shot.webp").0, 200); });
            }
        });
        assert!(started.elapsed() < std::time::Duration::from_secs(10), "{:?}", started.elapsed());
        drop(stuck);
    }

    // ---- why a server and not a scheme ----

    #[tauri::command]
    fn ping() -> &'static str {
        "pong"
    }

    /// The viewer's frame has this origin. Tauri must refuse it every command, plugin or app.
    #[test]
    fn a_page_of_this_server_can_call_no_command() {
        use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY};
        let app = mock_builder().invoke_handler(tauri::generate_handler![ping]).build(mock_context(noop_assets())).unwrap();
        let w = tauri::WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
        let call = |cmd: &str, url: &str| {
            get_ipc_response(&w, tauri::webview::InvokeRequest {
                cmd: cmd.into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: url.parse().unwrap(),
                body: Default::default(),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.to_string(),
            })
        };
        let own = if cfg!(windows) { "http://tauri.localhost" } else { "tauri://localhost" };
        assert!(call("ping", own).is_ok(), "the app's own page, or the refusals below prove nothing");
        for cmd in ["ping", "plugin:event|listen"] {
            assert!(call(cmd, "http://127.0.0.1:50000/abc/viewer/index.html").is_err(), "{cmd}");
        }
        // And no capability opens the door again: `remote` is the one key that could.
        for f in std::fs::read_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities")).unwrap().flatten() {
            assert!(!std::fs::read_to_string(f.path()).unwrap().contains("\"remote\""), "{:?}", f.path());
        }
    }

    /// `ATLAS_DIR=<project> cargo test -- --ignored live_atlas --nocapture`: addresses to open in a browser.
    /// Without ATLAS_DIR it does nothing, for the `--ignored` pass before a release runs it too.
    #[test]
    #[ignore = "serves a real capture until ATLAS_SECS are over"]
    fn live_atlas_in_a_browser() {
        let Ok(dir) = std::env::var("ATLAS_DIR") else { return };
        let l = atlas_list(dir.clone(), None);
        println!("LIST {}", serde_json::to_string(&l).unwrap());
        let shelf = Arc::new(Shelf::default());
        for c in l.captures.iter().filter(|c| c.error.is_none()) {
            println!("ALONE {} {}", c.dir, open(&shelf, &dir, &c.dir, None, false).unwrap());
            for b in l.captures.iter().filter(|b| b.dir != c.dir && b.error.is_none()) {
                println!("PAIR {} {} {}", c.dir, b.dir, open(&shelf, &dir, &c.dir, Some(&b.dir), true).unwrap());
            }
        }
        let secs = std::env::var("ATLAS_SECS").ok().and_then(|s| s.parse().ok()).unwrap_or(600);
        std::thread::sleep(std::time::Duration::from_secs(secs));
    }
}
