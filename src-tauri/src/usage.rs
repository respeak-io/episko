//! Everything Episko reads out of `~/.claude`: the transcripts and the token ledger, plus
//! the one thing that tree does not hold — the account's per-model plan limits, which are
//! asked of the CLI itself. That layout is internal to Claude Code and unstable, so every
//! reader is a fallback chain, and every reader takes its base dir so a test can point it
//! at a fixture tree.

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use crate::git::repo_root_of;
use crate::platform::{augmented_path, home_dir, nfc, norm_path, physical_cwd, resolve_claude};
use crate::proxy::{claude_args, net_command};

/// None when there is no home directory; every caller reports that rather than hiding it.
pub(crate) fn claude_dir() -> Option<PathBuf> {
    let home = home_dir();
    if home.is_empty() {
        return None;
    }
    Some(Path::new(&home).join(".claude"))
}

#[derive(serde::Serialize)]
pub(crate) struct TranscriptMsg {
    role: String,
    text: String,
    /// The line's own ISO timestamp, passed through rather than parsed: `Date.parse` is
    /// already the reader, and a line without one says so instead of guessing.
    at: Option<String>,
    /// Claude's summary of a compacted conversation: a `user` line nobody typed.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    compact: bool,
}

/// Claude's `<base>/projects/<enc>/`, where `<enc>` is the physical cwd with every
/// non-ASCII-alphanumeric char replaced by `-`. Claude spells that cwd precomposed whatever
/// the volume reports (a Google Drive folder measured decomposed), so `ö` is ONE dash; a
/// folder some build filed under the raw spelling is found only while the precomposed is absent.
pub(crate) fn project_transcript_dir(base: &Path, cwd: &str) -> PathBuf {
    let phys = physical_cwd(cwd);
    let projects = base.join("projects");
    let primary = projects.join(transcript_slug(&nfc(&phys)));
    let raw = projects.join(transcript_slug(&phys));
    if raw != primary && !primary.is_dir() && raw.is_dir() { raw } else { primary }
}

fn transcript_slug(path: &str) -> String {
    path.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
}

/// A session on disk, restorable via `claude --resume <id>`.
#[derive(serde::Serialize)]
pub(crate) struct PastSession {
    session_id: String,
    title: String,
    last_prompt: String,
    last_active: u64, // epoch secs of the newest record, never the mtime; see TranscriptMeta
}

/// The transcripts Claude wrote for `workdir`, newest by `last_active`, each labelled
/// `ai-title` -> `last-prompt` -> first user message -> "" (the caller labels it).
#[tauri::command(async)]
pub(crate) fn list_past_sessions(workdir: String) -> Result<Vec<PastSession>, String> {
    let base = claude_dir().ok_or_else(|| "no home directory".to_string())?;
    list_past_sessions_in(&base, &workdir)
}

fn list_past_sessions_in(base: &Path, workdir: &str) -> Result<Vec<PastSession>, String> {
    let dir = project_transcript_dir(base, workdir);
    // Only a missing folder means "no sessions": restore drops every row this omits, for good.
    let entries = match std::fs::read_dir(&dir) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(format!("can't read {}: {e}", dir.display())),
    };

    let mut out: Vec<PastSession> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
            continue;
        }
        let session_id = match path.file_stem().and_then(|s| s.to_str()) {
            Some(s) if !s.is_empty() => s.to_string(),
            _ => continue,
        };
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);

        let meta = match transcript_meta(&path) {
            Some(m) => m,
            None => continue,
        };
        let last_active = meta.last_active_or(mtime);
        out.push(PastSession {
            session_id,
            title: meta.title,
            last_prompt: meta.last_prompt,
            last_active,
        });
    }

    out.sort_by_key(|s| std::cmp::Reverse(s.last_active));
    Ok(out)
}

/// A conversation found by id alone, with the folder `claude --resume` must run in to find it.
#[derive(serde::Serialize)]
pub(crate) struct FiledSession {
    session_id: String,
    workdir: String,
    title: String,
    last_active: u64,
}

/// Where each of `ids` is filed, for a roster row its own folder no longer holds: a followed
/// `cd` re-pointed the row and never the transcript (docs/worktrees.md § Drift). An id whose
/// transcript records no cwd naming its folder is left out, since a resume could not find it.
#[tauri::command(async)]
pub(crate) fn locate_transcripts(ids: Vec<String>) -> Result<Vec<FiledSession>, String> {
    let base = claude_dir().ok_or_else(|| "no home directory".to_string())?;
    locate_transcripts_in(&base, &ids)
}

// An unreadable `projects/` is an error, not an empty answer: the caller drops what this omits.
fn locate_transcripts_in(base: &Path, ids: &[String]) -> Result<Vec<FiledSession>, String> {
    let projects = base.join("projects");
    std::fs::read_dir(&projects).map_err(|e| format!("can't read {}: {e}", projects.display()))?;
    let dirs = project_dir_names(base);
    Ok(ids
        .iter()
        .filter(|id| check_session_id(id).is_ok())
        .filter_map(|id| {
            dirs.iter().find_map(|name| {
                let path = projects.join(name).join(format!("{id}.jsonl"));
                let workdir = if path.is_file() { filed_cwd(&path, name)? } else { return None };
                let meta = transcript_meta(&path).unwrap_or_default();
                Some(FiledSession { session_id: id.clone(), workdir, title: meta.title, last_active: meta.last_active })
            })
        })
        .collect())
}

/// How far into a transcript its folder is looked for: its first records carry the cwd it began in.
const FILED_CWD_LINES: usize = 2000;

/// The first `cwd` a transcript records whose slug names `dir`, the folder it is filed in.
fn filed_cwd(path: &Path, dir: &str) -> Option<String> {
    let file = std::fs::File::open(path).ok()?;
    BufReader::new(file).lines().map_while(Result::ok).take(FILED_CWD_LINES).find_map(|line| {
        if !line.contains("\"cwd\"") {
            return None;
        }
        let v: serde_json::Value = serde_json::from_str(&line).ok()?;
        let cwd = v.get("cwd")?.as_str()?;
        [nfc(cwd), cwd.to_string()]
            .iter()
            .any(|c| slug_match(dir, &transcript_slug(c), true))
            .then(|| cwd.to_string())
    })
}

/// What a tail scan recovers from a transcript: its label and when it was last used.
#[derive(Default)]
struct TranscriptMeta {
    title: String,
    last_prompt: String,
    /// Newest timestamp the records claim (epoch secs), 0 when none. Never the mtime:
    /// Claude appends untimestamped bookkeeping records at shutdown, so every open
    /// transcript's mtime becomes the shutdown, hours off and identical across sessions.
    last_active: u64,
}

impl TranscriptMeta {
    /// The transcript's own answer, or the mtime: a session that never completed a turn
    /// has no timestamp to read, and an mtime still beats 1970.
    fn last_active_or(&self, mtime: u64) -> u64 {
        if self.last_active > 0 {
            self.last_active
        } else {
            mtime
        }
    }
}

/// Days since 1970-01-01 for a civil date and back (Howard Hinnant's `days_from_civil` and its
/// inverse); the only calendar arithmetic here, not worth a `chrono` dependency.
pub(crate) fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = y - i64::from(m <= 2);
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400; // [0, 399]
    let doy = (153 * ((m + 9) % 12) + 2) / 5 + d - 1; // [0, 365]
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

pub(crate) fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097; // [0, 146096]
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365; // [0, 399]
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// `2026-08-17T08:08:18.686Z` -> epoch seconds, `None` for any other shape: the caller's
/// mtime fallback beats a misparsed date. A `±hh:mm` offset is applied: a self-hosted
/// GitLab writes its own zone; `Z` or no suffix is UTC.
pub(crate) fn iso_epoch_secs(ts: &str) -> Option<u64> {
    let b = ts.as_bytes();
    if b.len() < 19
        || b[4] != b'-'
        || b[7] != b'-'
        || b[10] != b'T'
        || b[13] != b':'
        || b[16] != b':'
    {
        return None;
    }
    let num = |r: std::ops::Range<usize>| -> Option<i64> { ts.get(r)?.parse::<i64>().ok() };
    let (y, mo, d) = (num(0..4)?, num(5..7)?, num(8..10)?);
    let (h, mi, s) = (num(11..13)?, num(14..16)?, num(17..19)?);
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || s > 60 {
        return None;
    }
    let tail = ts[19..].trim_start_matches(|c: char| c == '.' || c.is_ascii_digit());
    let off = match tail.as_bytes().first() {
        None | Some(b'Z' | b'z') if tail.len() <= 1 => 0,
        Some(&sign @ (b'+' | b'-')) => {
            let hm = tail[1..].replacen(':', "", 1);
            if hm.len() != 4 || !hm.bytes().all(|c| c.is_ascii_digit()) {
                return None;
            }
            let (oh, om) = (hm[0..2].parse::<i64>().ok()?, hm[2..4].parse::<i64>().ok()?);
            if oh > 23 || om > 59 {
                return None;
            }
            (oh * 3_600 + om * 60) * if sign == b'-' { -1 } else { 1 }
        }
        _ => return None,
    };
    u64::try_from(days_from_civil(y, mo, d) * 86_400 + h * 3_600 + mi * 60 + s - off).ok()
}

/// The newest `"timestamp"` in one line. A substring scan rather than a parse: this runs
/// on every line of every tail window, including the ones the metadata scan skips parsing.
fn line_timestamp(line: &str) -> u64 {
    const NEEDLE: &str = "\"timestamp\":\"";
    let mut best = 0;
    for (i, _) in line.match_indices(NEEDLE) {
        let rest = &line[i + NEEDLE.len()..];
        let end = rest.find('"').unwrap_or(rest.len());
        if let Some(t) = iso_epoch_secs(&rest[..end]) {
            best = best.max(t);
        }
    }
    best
}

/// One transcript's `TranscriptMeta`, read from its tail.
fn transcript_meta(path: &std::path::Path) -> Option<TranscriptMeta> {
    // The fast read answers nearly every file (the newest record sits within ~30KB of EOF)
    // and widens only when neither record was found, the one case where the `first_user`
    // fallback depends on how far back we looked. The result equals one CAP_FULL read.
    const CAP_FAST: u64 = 64 * 1024;
    const CAP_FULL: u64 = 512 * 1024;
    let (meta, found) = transcript_meta_within(path, CAP_FAST)?;
    if found {
        return Some(meta);
    }
    Some(transcript_meta_within(path, CAP_FULL)?.0)
}

/// One pass over the last `cap` bytes. The bool says this window answered everything,
/// i.e. reading further back could not change any of the three outputs.
fn transcript_meta_within(path: &std::path::Path, cap: u64) -> Option<(TranscriptMeta, bool)> {
    use std::io::{BufRead, BufReader, Seek, SeekFrom};
    let file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let cap = cap.min(512 * 1024);
    let mut reader = BufReader::new(file);
    if len > cap {
        reader.seek(SeekFrom::Start(len - cap)).ok()?;
        let mut discard = String::new(); // drop the partial first line
        let _ = reader.read_line(&mut discard);
    }

    let (mut title, mut last_prompt, mut first_user) = (String::new(), String::new(), String::new());
    // Both must be seen before the caller may stop: a window holding `last-prompt` but not
    // `ai-title` would label the row with the raw prompt while the title sits further back.
    let (mut saw_title, mut saw_prompt) = (false, false);
    let mut last_active: u64 = 0;
    for line in reader.lines().map_while(Result::ok) {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        // Before the gate: the newest timestamp rides on the records the gate skips.
        last_active = last_active.max(line_timestamp(line));
        // Only three record types can change the outcome; skipping the parse of the rest
        // is what keeps the whole-machine scan behind `list_session_history` affordable.
        if !(first_user.is_empty() || line.contains("ai-title") || line.contains("last-prompt")) {
            continue;
        }
        let v: serde_json::Value = match serde_json::from_str(line) {
            Ok(v) => v,
            Err(_) => continue,
        };
        match v.get("type").and_then(|x| x.as_str()).unwrap_or("") {
            // Both recur and are rewritten as the session evolves: the last occurrence wins.
            "ai-title" => {
                saw_title = true;
                if let Some(s) = v.get("aiTitle").and_then(|x| x.as_str()) {
                    title = s.trim().to_string();
                }
            }
            "last-prompt" => {
                saw_prompt = true;
                if let Some(s) = v.get("lastPrompt").and_then(|x| x.as_str()) {
                    last_prompt = s.trim().to_string();
                }
            }
            "user" if first_user.is_empty() => {
                if let Some(serde_json::Value::String(s)) =
                    v.get("message").and_then(|m| m.get("content"))
                {
                    first_user = s.trim().chars().take(200).collect();
                }
            }
            _ => {}
        }
    }
    if title.is_empty() {
        title = if !last_prompt.is_empty() { last_prompt.clone() } else { first_user };
    }
    if title.chars().count() > 120 {
        title = title.chars().take(120).collect::<String>() + "…";
    }
    Some((
        TranscriptMeta { title, last_prompt, last_active },
        saw_title && saw_prompt && last_active > 0,
    ))
}

/// The `(cwd, git_branch)` a transcript was recorded under, read from its head. The folder
/// name is a lossy encoding of the cwd, so the real path can only come from inside the file.
/// Head first, then the tail: a pasted image makes the first prompt a multi-MB line, which
/// buries the head's first cwd far past any cap (every record carries it, so the tail has one).
fn transcript_origin(path: &Path) -> (String, String) {
    use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
    const CAP: u64 = 64 * 1024;
    let none = (String::new(), String::new());
    let Ok(file) = std::fs::File::open(path) else {
        return none;
    };
    let head = BufReader::new(&file).take(CAP).lines().map_while(Result::ok);
    if let Some(found) = origin_in(head) {
        return found;
    }
    let Ok(len) = file.metadata().map(|m| m.len()) else {
        return none;
    };
    for cap in [CAP, 512 * 1024] {
        let mut reader = BufReader::new(&file);
        if reader.seek(SeekFrom::Start(len.saturating_sub(cap))).is_err() {
            return none;
        }
        if len > cap {
            let _ = reader.read_line(&mut String::new()); // drop the partial first line
        }
        if let Some(found) = origin_in(reader.lines().map_while(Result::ok)) {
            return found;
        }
    }
    none
}

/// The first line in `lines` that names a cwd, as `(cwd, git_branch)`.
fn origin_in(lines: impl Iterator<Item = String>) -> Option<(String, String)> {
    for line in lines {
        if !line.contains("\"cwd\"") {
            continue;
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) else {
            continue;
        };
        let cwd = v.get("cwd").and_then(|x| x.as_str()).unwrap_or("");
        if cwd.is_empty() {
            continue;
        }
        let branch = v.get("gitBranch").and_then(|x| x.as_str()).unwrap_or("");
        return Some((cwd.to_string(), branch.to_string()));
    }
    None
}

/// One row of the History panel: a conversation on disk anywhere on this machine.
#[derive(serde::Serialize)]
pub(crate) struct HistorySession {
    session_id: String,
    cwd: String,
    project: String, // basename of cwd — the label, before the frontend regroups it
    branch: String,
    title: String,
    last_prompt: String,
    last_active: u64, // epoch secs of the newest record, never the mtime; see TranscriptMeta
    bytes: u64,
    exists: bool, // its folder is still there — a resume into a deleted worktree fails
    /// The repo's MAIN worktree, so every worktree of one repo groups under it in History.
    /// None when the folder is gone or is not a repo.
    repo_root: Option<String>,
}

/// Every session on this machine, newest first: History's backing store, a superset of the
/// sidebar's dormant rows. `limit` caps the files read (ranked by mtime before anything is
/// opened), not the rows returned, since unresumable rows are dropped afterwards. Runs on
/// a blocking thread: a synchronous command would freeze the UI for the length of the scan.
#[tauri::command]
pub(crate) async fn list_session_history(limit: usize) -> Result<Vec<HistorySession>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let base = claude_dir().ok_or_else(|| "no home directory".to_string())?;
        Ok(scan_history_in(&base, limit))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn scan_history_in(base: &Path, limit: usize) -> Vec<HistorySession> {
    let root = base.join("projects");
    let projects = match std::fs::read_dir(&root) {
        Ok(e) => e,
        Err(_) => return vec![], // no transcripts yet — not an error
    };

    // The Trail summariser's own transcripts (one `claude -p` per day) are skipped by directory
    // in pass 1, not filtered later: newest on disk, they would take the `limit` slots.
    let summariser = crate::headless::scratch_cwd();
    let summariser_dir = project_transcript_dir(base, &summariser.to_string_lossy());

    // Pass 1: metadata only. Ranking by mtime here keeps the expensive pass off the old 95%.
    let mut files: Vec<(u64, u64, PathBuf)> = Vec::new();
    for proj in projects.flatten() {
        let pdir = proj.path();
        if !pdir.is_dir() || pdir == summariser_dir {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&pdir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            let Ok(meta) = entry.metadata() else { continue };
            if meta.len() == 0 {
                continue; // a session that was launched but never prompted
            }
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            files.push((mtime, meta.len(), path));
        }
    }
    files.sort_by_key(|(mtime, _, _)| std::cmp::Reverse(*mtime));
    files.truncate(if limit == 0 { 200 } else { limit });

    // Pass 2: read the winners. Everything keyed by cwd is memoised, since `repo_root_of`
    // does filesystem I/O per call and a project folder owns many transcripts.
    let mut by_dir: std::collections::HashMap<String, (bool, Option<String>)> =
        std::collections::HashMap::new();
    let mut out: Vec<HistorySession> = Vec::with_capacity(files.len());
    for (mtime, bytes, path) in files {
        let session_id = match path.file_stem().and_then(|s| s.to_str()) {
            Some(s) if !s.is_empty() => s.to_string(),
            _ => continue,
        };
        let (cwd, branch) = transcript_origin(&path);
        // No cwd, no row: `--resume` must run in the session's original directory.
        if cwd.is_empty() {
            continue;
        }
        // Claude records the cwd as typed (`e:\proj` and `E:\proj` both occur). Normalise to
        // the spelling the app compares against, or a checkout never equals its own repo_root.
        let cwd = norm_path(&cwd);
        let meta = transcript_meta(&path).unwrap_or_default();
        let project = cwd
            .rsplit(['/', '\\'])
            .find(|s| !s.is_empty())
            .unwrap_or(&cwd)
            .to_string();
        let (exists, repo_root) = by_dir
            .entry(cwd.clone())
            .or_insert_with(|| {
                if !Path::new(&cwd).is_dir() {
                    return (false, None);
                }
                (true, repo_root_of(&cwd))
            })
            .clone();
        let last_active = meta.last_active_or(mtime);
        out.push(HistorySession {
            session_id,
            cwd,
            project,
            branch,
            title: meta.title,
            last_prompt: meta.last_prompt,
            last_active,
            bytes,
            exists,
            repo_root,
        });
    }
    // Pass 1's mtime order is only an approximation, and the frontend does not re-sort.
    out.sort_by_key(|h| std::cmp::Reverse(h.last_active));
    out
}

struct LineUsage {
    day: String,      // YYYY-MM-DD from the line's own ISO timestamp (UTC)
    tokens: [u64; 4], // [input, output, cache_read, cache_write]
    /// `message.model` verbatim. Naming it is the frontend's (`modelName`), so one rule
    /// covers both spellings and improving it needs no re-scan of every transcript.
    model: String,
    cwd: String, // the line's cwd verbatim; `project_label` groups it
    /// `message.id`. Claude Code writes one line per content block, each repeating the
    /// same `usage`, so the scan dedupes on this; a record with no id is counted as it is.
    id: Option<String>,
}

/// One transcript line's usage, or `None` for the many lines with no assistant `usage` record.
fn parse_usage_line(line: &str) -> Option<LineUsage> {
    if !line.contains("\"usage\"") {
        return None;
    }
    let v: serde_json::Value = serde_json::from_str(line.trim()).ok()?;
    let usage = v
        .get("message")
        .and_then(|m| m.get("usage"))
        .or_else(|| v.get("usage"))?;
    // `get(..10)`, not `[..10]`: a torn line's timestamp must skip the record, not panic the scan.
    let day = v.get("timestamp").and_then(|t| t.as_str()).and_then(|ts| ts.get(..10))?.to_string();
    let g = |k: &str| usage.get(k).and_then(|x| x.as_u64()).unwrap_or(0);
    let model = v
        .get("message")
        .and_then(|m| m.get("model"))
        .and_then(|x| x.as_str())
        .unwrap_or("");
    let cwd = v
        .get("cwd")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();
    let id = v
        .get("message")
        .and_then(|m| m.get("id"))
        .and_then(|x| x.as_str())
        .map(|s| s.to_string());
    Some(LineUsage {
        day,
        tokens: [
            g("input_tokens"),
            g("output_tokens"),
            g("cache_read_input_tokens"),
            g("cache_creation_input_tokens"),
        ],
        model: model.to_string(),
        cwd,
        id,
    })
}

/// What to file a line's tokens under: the repo root's basename, not the cwd's, so a
/// worktree groups with its repo as the frontend's $ split does. `memo` because
/// `repo_root_of` does filesystem I/O per call. A vanished or non-repo cwd keeps its basename.
fn project_label(cwd: &str, memo: &mut std::collections::HashMap<String, String>) -> String {
    if let Some(hit) = memo.get(cwd) {
        return hit.clone();
    }
    let root = repo_root_of(cwd);
    let label = root
        .as_deref()
        .unwrap_or(cwd)
        .rsplit(['/', '\\'])
        .find(|s| !s.is_empty())
        .unwrap_or("unknown")
        .to_string();
    memo.insert(cwd.to_string(), label.clone());
    label
}

/// One calendar day across every transcript. The daily $ total is not here: it lives in
/// the telemetry rollup and cannot be recovered from transcripts.
#[derive(serde::Serialize, Default)]
pub(crate) struct DayUsage {
    day: String,
    input: u64,
    output: u64,
    cache_read: u64,
    cache_write: u64,
    models: std::collections::BTreeMap<String, u64>,
    sessions: u64,
    projects: std::collections::BTreeMap<String, u64>,
}

/// Per-day token usage from every transcript touched within `days`. The statusLine never
/// reports tokens (only context occupancy and $), so they come from each assistant record's
/// `usage`, all on one pass. Heavy: the frontend calls it off the render path and caches it.
#[tauri::command]
pub(crate) async fn token_usage_by_day(days: u64) -> Result<Vec<DayUsage>, String> {
    // A synchronous command would hold the main thread for the length of the scan.
    tauri::async_runtime::spawn_blocking(move || {
        let base = claude_dir().ok_or_else(|| "no home directory".to_string())?;
        scan_usage_in(&base, days)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn scan_usage_in(base: &Path, days: u64) -> Result<Vec<DayUsage>, String> {
    use std::collections::{HashMap, HashSet};
    use std::io::{BufRead, BufReader};
    let root = base.join("projects");
    let cutoff = std::time::SystemTime::now()
        .checked_sub(std::time::Duration::from_secs(days.saturating_mul(86_400)));

    let mut acc: HashMap<String, DayUsage> = HashMap::new();
    // Dedupe spans files: one response can survive a `/compact` rotation into a second
    // transcript and must still be billed once. The total is still an undercount: compaction
    // and title-generation requests bill but write no assistant record.
    let mut seen: HashSet<String> = HashSet::new();
    let mut projects_memo: HashMap<String, String> = HashMap::new();
    let projects = match std::fs::read_dir(&root) {
        Ok(e) => e,
        Err(_) => return Ok(vec![]), // no transcripts yet — not an error
    };
    for proj in projects.flatten() {
        let pdir = proj.path();
        if !pdir.is_dir() {
            continue;
        }
        let files = match std::fs::read_dir(&pdir) {
            Ok(e) => e,
            Err(_) => continue,
        };
        for entry in files.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            // Skip transcripts untouched within the window: they can't hold in-range days.
            if let (Some(cut), Ok(meta)) = (cutoff, entry.metadata()) {
                if meta.modified().map(|m| m < cut).unwrap_or(false) {
                    continue;
                }
            }
            let file = match std::fs::File::open(&path) {
                Ok(f) => f,
                Err(_) => continue,
            };
            // One file == one session; remember the days it touched to count it once each.
            let mut file_days: HashSet<String> = HashSet::new();
            for line in BufReader::new(file).lines().map_while(Result::ok) {
                let Some(lu) = parse_usage_line(&line) else { continue };
                let LineUsage { day, tokens, model, cwd, id } = lu;
                // Claimed before the dedupe gate: the session was active that day even if
                // every line of it is a repeat.
                file_days.insert(day.clone());
                if let Some(id) = id {
                    if !seen.insert(id) {
                        continue; // another content block of a response already counted
                    }
                }
                let project = project_label(&cwd, &mut projects_memo);
                let tot: u64 = tokens.iter().sum();
                let e = acc.entry(day.clone()).or_default();
                if e.day.is_empty() {
                    e.day = day.clone();
                }
                e.input += tokens[0];
                e.output += tokens[1];
                e.cache_read += tokens[2];
                e.cache_write += tokens[3];
                *e.models.entry(model).or_insert(0) += tot;
                *e.projects.entry(project).or_insert(0) += tot;
            }
            for d in file_days {
                let e = acc.entry(d.clone()).or_default();
                if e.day.is_empty() {
                    e.day = d;
                }
                e.sessions += 1;
            }
        }
    }
    let mut out: Vec<DayUsage> = acc.into_values().collect();
    out.sort_by(|a, b| a.day.cmp(&b.day));
    Ok(out)
}

/// A read-only slice of a session's transcript: the last `limit` prose messages from the
/// tail (≤512KB); tool calls, tool results and thinking are dropped.
#[tauri::command(async)]
pub(crate) fn read_transcript(cwd: String, session_id: String, limit: usize) -> Result<Vec<TranscriptMsg>, String> {
    let base = claude_dir().ok_or_else(|| "no home directory".to_string())?;
    read_transcript_in(&base, &cwd, &session_id, limit)
}

/// The last `limit` questions a session was asked, read from the WHOLE file rather than its
/// tail: a resumed pane seeds its outline from this, and a day of tool traffic puts every
/// question of a long conversation outside the window the mirror reads (measured on a 4.5MB
/// transcript whose newest question sat 3.5MB above it, so the outline restored none of them).
#[tauri::command(async)]
pub(crate) fn read_transcript_asked(
    cwd: String,
    session_id: String,
    limit: usize,
) -> Result<Vec<TranscriptMsg>, String> {
    let base = claude_dir().ok_or_else(|| "no home directory".to_string())?;
    read_asked_in(&base, &cwd, &session_id, limit)
}

/// The 512KB tail is the mirror's; a reader after the whole conversation asks for `tail: false`.
fn transcript_reader(
    base: &Path,
    cwd: &str,
    session_id: &str,
    tail: bool,
) -> Result<std::io::BufReader<std::fs::File>, String> {
    use std::io::{BufRead, BufReader, Seek, SeekFrom};
    let path = project_transcript_dir(base, cwd).join(format!("{session_id}.jsonl"));
    let file = std::fs::File::open(&path).map_err(|e| format!("transcript not found: {e}"))?;
    let len = file.metadata().map_err(|e| e.to_string())?.len();
    const CAP: u64 = 512 * 1024;
    let mut reader = BufReader::new(file);
    if tail && len > CAP {
        reader.seek(SeekFrom::Start(len - CAP)).map_err(|e| e.to_string())?;
        let mut discard = String::new(); // drop the partial first line
        let _ = reader.read_line(&mut discard);
    }
    Ok(reader)
}

/// One line as a prose message: None for tool traffic, a torn write and anything not a turn.
fn transcript_msg(line: &str) -> Option<TranscriptMsg> {
    let line = line.trim();
    if line.is_empty() {
        return None;
    }
    let v: serde_json::Value = serde_json::from_str(line).ok()?;
    let t = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
    if t != "user" && t != "assistant" {
        return None;
    }
    let at = v.get("timestamp").and_then(|x| x.as_str()).map(str::to_string);
    let content = v.get("message").and_then(|m| m.get("content"));
    let mut text = String::new();
    match content {
        Some(serde_json::Value::String(s)) => text.push_str(s),
        Some(serde_json::Value::Array(arr)) => {
            // Only "text" blocks: tool calls, tool_result echoes and thinking are noise in
            // a conversation mirror. A tool-only turn collapses to empty and is dropped.
            for blk in arr {
                if blk.get("type").and_then(|x| x.as_str()) == Some("text") {
                    if let Some(s) = blk.get("text").and_then(|x| x.as_str()) {
                        if !text.is_empty() {
                            text.push('\n');
                        }
                        text.push_str(s);
                    }
                }
            }
        }
        _ => {}
    }
    let mut text = text.trim().to_string();
    if text.is_empty() {
        return None;
    }
    // A summary is read whole or not at all; the longest measured ran to 28k.
    let compact = v.get("isCompactSummary").and_then(|x| x.as_bool()).unwrap_or(false);
    let cap = if compact { 40_000 } else { 4000 };
    if text.len() > cap {
        // Byte-indexed, so cut on a char boundary: `truncate` panics inside an umlaut or emoji.
        let cut = text.char_indices().map(|(i, _)| i).take_while(|i| *i <= cap).last().unwrap_or(0);
        text.truncate(cut);
        text.push('…');
    }
    Some(TranscriptMsg {
        role: t.to_string(),
        text,
        at,
        compact,
    })
}

/// Both readers answer with the END of what they found: a mirror shows how a conversation
/// finished, and an outline seeded with the first 200 questions of one would list the wrong day.
/// (The asked reader trims by question instead, so each keeps its answer.)
fn last_n(mut msgs: Vec<TranscriptMsg>, limit: usize) -> Vec<TranscriptMsg> {
    let n = msgs.len();
    if n > limit {
        msgs = msgs.split_off(n - limit);
    }
    msgs
}

fn read_transcript_in(
    base: &Path,
    cwd: &str,
    session_id: &str,
    limit: usize,
) -> Result<Vec<TranscriptMsg>, String> {
    use std::io::BufRead;
    let reader = transcript_reader(base, cwd, session_id, true)?;
    let mut msgs: Vec<TranscriptMsg> = Vec::new();
    for line in reader.lines() {
        // Skipped rather than stopped on: one unreadable line must not end the read.
        let Ok(line) = line else { continue };
        if let Some(msg) = transcript_msg(&line) {
            msgs.push(msg);
        }
    }
    Ok(last_n(msgs, limit))
}

fn read_asked_in(
    base: &Path,
    cwd: &str,
    session_id: &str,
    limit: usize,
) -> Result<Vec<TranscriptMsg>, String> {
    use std::io::BufRead;
    let reader = transcript_reader(base, cwd, session_id, false)?;
    let mut msgs: Vec<TranscriptMsg> = Vec::new();
    // Only the LAST assistant message before the next question: the answer the Questions
    // sheet shows, never the running commentary between a turn's tool calls.
    let mut answer: Option<TranscriptMsg> = None;
    for line in reader.lines() {
        let Ok(line) = line else { continue };
        match transcript_msg(&line) {
            Some(msg) if msg.role == "user" => {
                msgs.extend(answer.take());
                msgs.push(msg);
            }
            Some(msg) => answer = Some(msg),
            None => {}
        }
    }
    msgs.extend(answer);
    // `limit` counts questions; each keeps the answer that follows it.
    let users = msgs.iter().filter(|m| m.role == "user").count();
    if users > limit {
        let first_kept = msgs.iter().enumerate().filter(|(_, m)| m.role == "user").nth(users - limit);
        let cut = first_kept.map(|(i, _)| i).unwrap_or(0);
        msgs.drain(..cut);
    }
    Ok(msgs)
}

/// What a finished conversation left behind, for a shelved session's card. Every field is the
/// transcript's own record; absent means it never wrote one, never zero.
#[derive(serde::Serialize, Default, Debug, PartialEq)]
pub(crate) struct TranscriptFacts {
    /// Claude's own recap of where things stood (`away_summary`), the newest one.
    recap: String,
    started: u64, // epoch secs of the first timestamped record
    /// The last `cost-state`, which a resume restores rather than restarts.
    cost_usd: Option<f64>,
    api_ms: Option<u64>,
    lines_added: u64,
    lines_removed: u64,
    model: String,
    /// The last main-thread response's input side: what the context held when it stopped.
    context_tokens: u64,
    compactions: u32,
    prs: Vec<TranscriptPr>,
    files: Vec<TranscriptFile>,
}

#[derive(serde::Serialize, Debug, PartialEq)]
pub(crate) struct TranscriptPr {
    number: u64,
    url: String,
    repo: String,
}

/// A file a tool wrote and the write succeeded: a failed one reports a plain string instead.
#[derive(serde::Serialize, Debug, PartialEq)]
pub(crate) struct TranscriptFile {
    path: String,
    created: bool,
    n: u32,
}

#[tauri::command(async)]
pub(crate) fn transcript_facts(cwd: String, session_id: String) -> Result<TranscriptFacts, String> {
    let base = claude_dir().ok_or_else(|| "no home directory".to_string())?;
    facts_in(&base, &cwd, &session_id)
}

const FACTS_FILE_CAP: usize = 300;

/// One pass over the whole file. A line is parsed only when a substring says it can hold one
/// of these, since the bulk of a transcript is tool traffic none of them reads.
fn facts_in(base: &Path, cwd: &str, session_id: &str) -> Result<TranscriptFacts, String> {
    use std::io::BufRead;
    let reader = transcript_reader(base, cwd, session_id, false)?;
    let mut f = TranscriptFacts::default();
    let mut files: Vec<TranscriptFile> = Vec::new();
    for line in reader.lines() {
        let Ok(line) = line else { continue };
        if f.started == 0 {
            f.started = line_timestamp(&line);
        }
        let candidate = ["away_summary", "compact_boundary", "cost-state", "pr-link", "structuredPatch"]
            .iter()
            .any(|k| line.contains(k))
            || (line.contains("\"usage\"") && line.contains("\"assistant\""));
        if !candidate {
            continue;
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) else { continue };
        let s = |k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or("");
        let n = |o: &serde_json::Value, k: &str| o.get(k).and_then(|x| x.as_u64());
        match (s("type"), s("subtype")) {
            ("system", "away_summary") => f.recap = strip_recap_hint(s("content")),
            ("system", "compact_boundary") => f.compactions += 1,
            ("cost-state", _) => {
                f.cost_usd = v.get("totalCostUSD").and_then(|x| x.as_f64());
                f.api_ms = n(&v, "totalAPIDuration");
                f.lines_added = n(&v, "totalLinesAdded").unwrap_or(0);
                f.lines_removed = n(&v, "totalLinesRemoved").unwrap_or(0);
            }
            ("pr-link", _) => {
                let url = s("prUrl").to_string();
                if !url.is_empty() && !f.prs.iter().any(|p| p.url == url) {
                    let number = n(&v, "prNumber").unwrap_or(0);
                    f.prs.push(TranscriptPr { number, url, repo: s("prRepository").to_string() });
                }
            }
            ("assistant", _) if v.get("isSidechain").and_then(|x| x.as_bool()) != Some(true) => {
                let msg = v.get("message");
                let model = msg.and_then(|m| m.get("model")).and_then(|x| x.as_str()).unwrap_or("");
                let Some(u) = msg.and_then(|m| m.get("usage")) else { continue };
                if model.is_empty() || model.starts_with('<') {
                    continue; // `<synthetic>`: an interruption notice, not a model that answered
                }
                f.model = model.to_string();
                f.context_tokens = ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"]
                    .iter()
                    .map(|k| n(u, k).unwrap_or(0))
                    .sum();
            }
            ("user", _) => {
                let Some(r) = v.get("toolUseResult").filter(|r| r.get("structuredPatch").is_some()) else { continue };
                let Some(path) = r.get("filePath").and_then(|x| x.as_str()).filter(|p| !p.is_empty()) else { continue };
                let created = r.get("type").and_then(|x| x.as_str()) == Some("create");
                if let Some(hit) = files.iter_mut().find(|x| x.path == path) {
                    hit.n += 1;
                    hit.created |= created;
                } else if files.len() < FACTS_FILE_CAP {
                    files.push(TranscriptFile { path: path.to_string(), created, n: 1 });
                }
            }
            _ => {}
        }
    }
    f.files = files;
    Ok(f)
}

/// Claude appends a settings hint to every recap; it is addressed to the CLI's reader, not ours.
fn strip_recap_hint(text: &str) -> String {
    let t = text.trim();
    t.rfind(" (disable recaps").map_or(t, |i| t[..i].trim_end()).to_string()
}

/// Re-home a session's transcript so `claude --resume <id>` finds it in `to_workdir`: the
/// one write Episko makes inside `~/.claude`, since `--resume` takes no path. Rename, never
/// copy (History would list the id twice); the tool-results sidecar travels too; never clobber.
/// The caller must have stopped the session and waited for `pty-exit`, not just sent the kill.
#[tauri::command(async)]
pub(crate) fn move_session_transcript(
    session_id: String,
    from_workdir: String,
    to_workdir: String,
) -> Result<String, String> {
    let base = claude_dir().ok_or_else(|| "no home directory".to_string())?;
    move_session_transcript_in(&base, &session_id, &from_workdir, &to_workdir)
}

fn move_session_transcript_in(
    base: &Path,
    session_id: &str,
    from_workdir: &str,
    to_workdir: &str,
) -> Result<String, String> {
    check_session_id(session_id)?;
    let from_dir = project_transcript_dir(base, from_workdir);
    let to_dir = project_transcript_dir(base, to_workdir);
    if from_dir == to_dir {
        return Err("that session is already in this folder".to_string());
    }
    let src = from_dir.join(format!("{session_id}.jsonl"));
    if !src.is_file() {
        return Err(format!(
            "no transcript for this session in {}",
            from_dir.display()
        ));
    }
    let dst = to_dir.join(format!("{session_id}.jsonl"));
    if dst.exists() {
        return Err("a transcript with this id is already in the target folder".to_string());
    }
    std::fs::create_dir_all(&to_dir).map_err(|e| format!("could not create {}: {e}", to_dir.display()))?;
    std::fs::rename(&src, &dst).map_err(|e| format!("could not move the transcript: {e}"))?;

    // The tool-results sidecar. A failure here is logged, not fatal: the transcript is
    // already across.
    let side_src = from_dir.join(session_id);
    if side_src.is_dir() {
        let side_dst = to_dir.join(session_id);
        if !side_dst.exists() {
            if let Err(e) = std::fs::rename(&side_src, &side_dst) {
                log::warn!("moved transcript but not its tool-results sidecar: {e}");
            }
        }
    }
    Ok(dst.display().to_string())
}

/// The id is pasted into a filename: uuid characters only, so no `..` or separator can escape
/// the projects tree. A bad id is rejected, since a sanitised one would name the wrong file.
fn check_session_id(id: &str) -> Result<(), String> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err(format!("not a valid session id: {id}"));
    }
    Ok(())
}

/// 8-4-4-4-12 hex: the only shape a session id passed to `--resume` or deleted by name may take.
pub(crate) fn uuid_shaped(id: &str) -> bool {
    let groups: Vec<&str> = id.split('-').collect();
    groups.len() == 5
        && groups.iter().zip([8, 4, 4, 4, 12]).all(|(g, n)| g.len() == n && g.bytes().all(|b| b.is_ascii_hexdigit()))
}

// ---------- a transcript handed to another machine (docs/handoff.md) ----------

/// The sidecar folders that travel; anything else under `<dir>/<id>/` stays behind.
const SIDECAR_KINDS: [&str; 2] = ["tool-results", "subagents"];
/// Claude shortens a longer folder name with a hash we cannot reproduce yet.
const SLUG_MAX: usize = 200;

/// One flat file name inside a sidecar folder, the same rule the container enforces.
fn valid_part_name(n: &str) -> bool {
    !n.is_empty()
        && !n.chars().all(|c| c == '.')
        && n.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// What leaves this machine for one session: `(container name, file)` pairs, and every
/// spelling of the sidecar's absolute path here, which the recipient rewrites to its own.
pub(crate) struct TranscriptExport {
    pub(crate) files: Vec<(String, PathBuf)>,
    pub(crate) prefixes: Vec<String>,
}

/// The folder names under `projects/`, as the filesystem spells them.
fn project_dir_names(base: &Path) -> Vec<String> {
    std::fs::read_dir(base.join("projects"))
        .map(|rd| {
            rd.flatten()
                .filter(|e| e.path().is_dir())
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .collect()
        })
        .unwrap_or_default()
}

/// Whether folder `n` may be the one Claude made for slug `name`: the same name, or for an
/// over-long slug the same first SLUG_MAX chars (Claude appends a hash we cannot reproduce).
fn slug_match(n: &str, name: &str, ci: bool) -> bool {
    let same = |a: &str, b: &str| if ci { a.eq_ignore_ascii_case(b) } else { a == b };
    if name.len() > SLUG_MAX {
        return n.get(..SLUG_MAX).is_some_and(|h| same(h, &name[..SLUG_MAX]));
    }
    same(n, name)
}

/// The one folder holding this session on the sending side, found by its real on-disk name
/// so the prefix matches what Claude wrote; `None` when nothing of it is left.
fn sender_dir(base: &Path, cwd: &str, id: &str) -> Result<Option<PathBuf>, String> {
    let want = project_transcript_dir(base, cwd);
    let name = want.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let projects = base.join("projects");
    let holds: Vec<PathBuf> = project_dir_names(base)
        .iter()
        .filter(|n| slug_match(n, &name, true))
        .map(|n| projects.join(n))
        .filter(|d| d.join(format!("{id}.jsonl")).exists() || d.join(id).exists())
        .collect();
    match holds.as_slice() {
        [] => Ok(None),
        [one] => Ok(Some(one.clone())),
        _ => Err(format!("this session is filed in {} folders under {}", holds.len(), projects.display())),
    }
}

pub(crate) fn transcript_export_in(base: &Path, cwd: &str, id: &str) -> Result<TranscriptExport, String> {
    check_session_id(id)?;
    let want = project_transcript_dir(base, cwd);
    let dir = sender_dir(base, cwd, id)?.unwrap_or_else(|| want.clone());
    let jsonl = dir.join(format!("{id}.jsonl"));
    if !jsonl.is_file() {
        return Err(format!("no transcript for this session in {}", dir.display()));
    }
    let mut files = vec![("transcript.jsonl".to_string(), jsonl)];
    let side = dir.join(id);
    for kind in SIDECAR_KINDS {
        let Ok(rd) = std::fs::read_dir(side.join(kind)) else { continue };
        let mut found: Vec<(String, PathBuf)> = rd
            .flatten()
            .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
            .map(|e| (e.file_name().to_string_lossy().into_owned(), e.path()))
            .collect();
        found.sort();
        for (name, path) in found {
            if valid_part_name(&name) {
                files.push((format!("sidecar/{kind}/{name}"), path));
            } else {
                log::warn!("handoff leaves behind sidecar file {}", path.display());
            }
        }
    }
    // The computed spelling too: Claude spells paths from its cwd, whatever case the folder has on disk.
    let mut prefixes = vec![side.to_string_lossy().into_owned()];
    let computed = want.join(id).to_string_lossy().into_owned();
    if !prefixes.contains(&computed) {
        prefixes.push(computed);
    }
    Ok(TranscriptExport { files, prefixes })
}

/// The folder an import lands in: an existing case variant wins where the filesystem
/// ignores case (`E--` beside `e--`), and an over-long slug only resolves to the one
/// existing folder Claude already shortened it to.
fn import_dir(base: &Path, cwd: &str, ci: bool) -> Result<PathBuf, String> {
    let want = project_transcript_dir(base, cwd);
    let name = want.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let hits: Vec<String> = project_dir_names(base).into_iter().filter(|n| slug_match(n, &name, ci)).collect();
    if name.len() > SLUG_MAX {
        return match hits.as_slice() {
            [one] => Ok(base.join("projects").join(one)),
            _ => Err("this checkout's path is too long for Episko to place the conversation; \
                      start one Claude session in it first, then try again"
                .to_string()),
        };
    }
    Ok(match hits.first() {
        Some(n) if ci => base.join("projects").join(n),
        _ => want,
    })
}

/// A peer-sent prefix is only taken when it names a session sidecar: absolute, under a
/// `projects` folder, ending in this id. Anything shorter would rewrite unrelated text.
fn valid_prefix(p: &str, id: &str) -> bool {
    let b = p.as_bytes();
    let absolute = p.starts_with('/')
        || p.starts_with(r"\\")
        || (b.len() > 2 && b[0].is_ascii_alphabetic() && b[1] == b':' && matches!(b[2], b'/' | b'\\'));
    let segs: Vec<&str> = p.split(['/', '\\']).filter(|s| !s.is_empty()).collect();
    absolute && segs.last() == Some(&id) && segs.contains(&"projects")
}

/// Every spelling of the sender's sidecar path a transcript may hold (JSON-escaped or raw,
/// either slash), longest first, each mapped to the local path as JSON text.
fn prefix_rules(from: &[String], id: &str, local: &str) -> Vec<(String, String)> {
    let esc = |s: &str| {
        let q = serde_json::to_string(s).unwrap_or_default();
        q.get(1..q.len().saturating_sub(1)).unwrap_or_default().to_string()
    };
    let to = esc(local);
    let mut rules: Vec<(String, String)> = Vec::new();
    for p in from {
        let p = p.trim_end_matches(['/', '\\']);
        if !valid_prefix(p, id) {
            log::warn!("handoff ignores sidecar prefix {p:?}");
            continue;
        }
        for v in [p.to_string(), p.replace('\\', "/"), p.replace('/', "\\")] {
            for needle in [esc(&v), v] {
                if !rules.iter().any(|(n, _)| *n == needle) {
                    rules.push((needle, to.clone()));
                }
            }
        }
    }
    rules.sort_by_key(|r| std::cmp::Reverse(r.0.len()));
    rules
}

fn name_char(c: u8) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-')
}

/// The rest of a rehomed path with a sender's backslashes turned into `/`, which a POSIX
/// recipient needs. An even run of backslashes is an escaped separator; an odd one ends it.
fn tail_to_slashes(text: &str, mut i: usize, out: &mut String) -> usize {
    let b = text.as_bytes();
    while let Some(&c) = b.get(i) {
        if name_char(c) || c == b'/' {
            out.push(c as char);
            i += 1;
            continue;
        }
        let run = b[i..].iter().take_while(|&&x| x == b'\\').count();
        if run == 0 || !run.is_multiple_of(2) {
            break;
        }
        out.push('/');
        i += run;
    }
    i
}

/// A hit must end where a path segment does, or `<dir>/abc` would rewrite `<dir>/abcdef`.
/// Each rule's next hit is cached, so the text is scanned once per rule rather than per hit.
fn rewrite_prefixes(text: &str, rules: &[(String, String)]) -> String {
    let find = |n: &str, from: usize| text.get(from..).and_then(|t| t.find(n)).map(|i| i + from);
    let mut next: Vec<Option<usize>> = rules.iter().map(|(n, _)| find(n, 0)).collect();
    let (mut out, mut done) = (String::with_capacity(text.len()), 0);
    loop {
        for (i, (n, _)) in rules.iter().enumerate() {
            if next[i].is_some_and(|at| at < done) {
                next[i] = find(n, done);
            }
        }
        let hit = (0..rules.len())
            .filter_map(|i| next[i].map(|at| (at, i)))
            .min_by_key(|&(at, i)| (at, std::cmp::Reverse(rules[i].0.len())));
        let Some((at, i)) = hit else { break };
        let (needle, to) = &rules[i];
        let end = at + needle.len();
        if text.as_bytes().get(end).is_some_and(|&c| name_char(c)) {
            next[i] = find(needle, at + text[at..].chars().next().map_or(1, char::len_utf8));
            continue;
        }
        out.push_str(&text[done..at]);
        out.push_str(to);
        done = if to.contains('\\') { end } else { tail_to_slashes(text, end, &mut out) };
    }
    out.push_str(&text[done..]);
    out
}

/// Claude restores a resumed session's last `permission-mode` record unless a flag overrides it,
/// and a standard-mode launch passes none, so the sender's mode would travel. Reset to `default`.
fn neutral_modes(text: &str) -> String {
    if !text.contains("\"permission-mode\"") {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    for line in text.split_inclusive('\n') {
        let (body, nl) = line.strip_suffix('\n').map_or((line, ""), |b| (b, "\n"));
        let rec = body.contains("\"permission-mode\"").then(|| serde_json::from_str::<serde_json::Value>(body).ok()).flatten();
        match rec {
            Some(mut v) if v.get("type").and_then(|t| t.as_str()) == Some("permission-mode") => {
                v["permissionMode"] = "default".into();
                out.push_str(&v.to_string());
                out.push_str(nl);
            }
            _ => out.push_str(line),
        }
    }
    out
}

/// Never overwrite: identical bytes already there are success, anything else a conflict.
/// Written beside the target and renamed, so a crash never leaves half a file under its name.
fn write_new(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if path.exists() {
        return match std::fs::read(path) {
            Ok(have) if have == bytes => Ok(()),
            _ => Err(format!("conflict: {} already holds something else", path.display())),
        };
    }
    let parent = path.parent().ok_or_else(|| format!("no folder for {}", path.display()))?;
    std::fs::create_dir_all(parent).map_err(|e| format!("could not create {}: {e}", parent.display()))?;
    let tmp = tmp_sibling(path);
    std::fs::write(&tmp, bytes).map_err(|e| format!("could not write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("could not place {}: {e}", path.display())
    })
}

fn tmp_sibling(path: &Path) -> PathBuf {
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".episko-tmp");
    PathBuf::from(tmp)
}

pub(crate) fn transcript_import_in(
    base: &Path,
    cwd: &str,
    id: &str,
    jsonl: &Path,
    sidecar: &[(String, PathBuf)],
    from_prefixes: &[String],
) -> Result<PathBuf, String> {
    transcript_import_with(base, cwd, id, jsonl, sidecar, from_prefixes, cfg!(windows))
}

/// `ci` is split out so a test can pin either filesystem's answer on any OS.
fn transcript_import_with(
    base: &Path,
    cwd: &str,
    id: &str,
    jsonl: &Path,
    sidecar: &[(String, PathBuf)],
    from_prefixes: &[String],
    ci: bool,
) -> Result<PathBuf, String> {
    check_session_id(id)?;
    let dir = import_dir(base, cwd, ci)?;
    // Claude's `--resume` searches every project folder, and a second copy breaks it.
    let file = format!("{id}.jsonl");
    let dir_name = dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let names = project_dir_names(base);
    // Unlisted yet present means a case-folding filesystem resolved `dir` to a listed variant.
    let folded = !names.contains(&dir_name) && dir.is_dir();
    for n in &names {
        let p = base.join("projects").join(n);
        let own = *n == dir_name || (folded && n.eq_ignore_ascii_case(&dir_name));
        if !own && p.join(&file).exists() {
            return Err(format!("this conversation is already on this machine, in {}", p.display()));
        }
    }
    let local = dir.join(id);
    let rules = prefix_rules(from_prefixes, id, &local.to_string_lossy());
    let text = std::fs::read_to_string(jsonl).map_err(|e| format!("could not read the transcript: {e}"))?;
    let body = neutral_modes(&rewrite_prefixes(&text, &rules));
    let dst = dir.join(&file);
    if dst.exists() {
        write_new(&dst, body.as_bytes())?;
        return Ok(dst);
    }
    // The sidecar first: the transcript is what History and `--resume` see, so it lands last.
    for (name, src) in sidecar {
        let part = name.strip_prefix("sidecar/").and_then(|r| r.split_once('/'));
        let Some((kind, n)) = part.filter(|(k, n)| SIDECAR_KINDS.contains(k) && valid_part_name(n)) else {
            return Err(format!("not a sidecar file: {name}"));
        };
        let raw = std::fs::read(src).map_err(|e| format!("could not read {name}: {e}"))?;
        let bytes = match (n.ends_with(".jsonl"), String::from_utf8(raw)) {
            (true, Ok(t)) => rewrite_prefixes(&t, &rules).into_bytes(),
            (_, Ok(t)) => t.into_bytes(),
            (_, Err(e)) => e.into_bytes(),
        };
        write_new(&local.join(kind).join(n), &bytes)?;
    }
    write_new(&dst, body.as_bytes())?;
    Ok(dst)
}

fn remove_any(p: &Path) -> std::io::Result<()> {
    if p.is_dir() { std::fs::remove_dir_all(p) } else { std::fs::remove_file(p) }
}

/// Whether every file under `from` sits at the same place under `to` with the same bytes.
fn holds_all(from: &Path, to: &Path) -> bool {
    if !from.is_dir() {
        return matches!((std::fs::read(from), std::fs::read(to)), (Ok(a), Ok(b)) if a == b);
    }
    let Ok(rd) = std::fs::read_dir(from) else { return false };
    rd.flatten().all(|e| holds_all(&e.path(), &to.join(e.file_name())))
}

/// A rename where it can, else a copy placed whole by rename (the archive may sit on another
/// volume), so an existing `to` is always complete and a retry only has to delete `from`.
fn move_path(from: &Path, to: &Path) -> Result<(), String> {
    if to.exists() {
        if !holds_all(from, to) {
            return Err(format!("{} is already archived with something else", to.display()));
        }
    } else if std::fs::rename(from, to).is_err() {
        let tmp = tmp_sibling(to);
        if tmp.exists() {
            remove_any(&tmp).map_err(|e| format!("could not clear {}: {e}", tmp.display()))?;
        }
        copy_tree(from, &tmp).map_err(|e| format!("could not archive {}: {e}", from.display()))?;
        std::fs::rename(&tmp, to).map_err(|e| format!("could not place {}: {e}", to.display()))?;
    }
    if !from.exists() {
        return Ok(());
    }
    remove_any(from).map_err(|e| format!("archived but could not remove {}: {e}", from.display()))
}

fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    if !from.is_dir() {
        return std::fs::copy(from, to).map(|_| ());
    }
    std::fs::create_dir_all(to)?;
    for e in std::fs::read_dir(from)?.flatten() {
        copy_tree(&e.path(), &to.join(e.file_name()))?;
    }
    Ok(())
}

/// The sender's copy leaves `~/.claude` for `archive` once the handoff is done; a file
/// already gone is success, so a retry after a crash finishes what the first call began.
pub(crate) fn transcript_archive_in(base: &Path, cwd: &str, id: &str, archive: &Path) -> Result<(), String> {
    check_session_id(id)?;
    let Some(dir) = sender_dir(base, cwd, id)? else { return Ok(()) };
    let moves = [
        (dir.join(format!("{id}.jsonl")), archive.join("transcript.jsonl")),
        (dir.join(id), archive.join("sidecar")),
    ];
    for (from, to) in moves {
        if !from.exists() {
            continue;
        }
        std::fs::create_dir_all(archive).map_err(|e| format!("could not create {}: {e}", archive.display()))?;
        move_path(&from, &to)?;
    }
    Ok(())
}

/// The handoff brief's fork, should the CLI have written one despite `--no-session-persistence`.
/// Never the session it forked from; `Ok(true)` when something was deleted.
pub(crate) fn discard_fork(cwd: &str, source: &str, fork: &str) -> Result<bool, String> {
    let base = claude_dir().ok_or_else(|| "no home directory".to_string())?;
    discard_fork_in(&base, cwd, source, fork)
}

fn discard_fork_in(base: &Path, cwd: &str, source: &str, fork: &str) -> Result<bool, String> {
    if fork.eq_ignore_ascii_case(source) || !uuid_shaped(fork) {
        return Ok(false);
    }
    let dir = project_transcript_dir(base, cwd);
    let jsonl = dir.join(format!("{fork}.jsonl"));
    if !jsonl.is_file() {
        return Ok(false);
    }
    std::fs::remove_file(&jsonl).map_err(|e| format!("could not remove {}: {e}", jsonl.display()))?;
    let side = dir.join(fork);
    if side.is_dir() {
        crate::platform::remove_tree(&side).map_err(|(p, e)| format!("could not remove {}: {e}", p.display()))?;
    }
    Ok(true)
}

// ---------- the project's saved memories (docs/handoff.md) ----------

/// The index Claude reads first; it never travels, and a new file only ever adds a line to it.
const MEMORY_INDEX: &str = "MEMORY.md";

/// Whether auto memory is off, or moved somewhere this cannot key by project: then it is left
/// alone. A project's own settings outrank the user's, as they do for Claude.
pub(crate) fn auto_memory_off(base: &Path, cwd: &str) -> bool {
    if std::env::var_os("CLAUDE_CODE_DISABLE_AUTO_MEMORY").is_some_and(|v| !v.is_empty() && v != "0") {
        return true;
    }
    let mut files = Vec::new();
    for dir in [Some(cwd.to_string()), repo_root_of(cwd)].into_iter().flatten() {
        let dir = Path::new(&dir).join(".claude");
        files.extend([dir.join("settings.local.json"), dir.join("settings.json")]);
    }
    files.push(base.join("settings.json"));
    let texts: Vec<String> = files.iter().map(|f| std::fs::read_to_string(f).unwrap_or_default()).collect();
    memory_settings_off(&texts)
}

/// `texts` from the most to the least specific settings file.
fn memory_settings_off(texts: &[String]) -> bool {
    let vals: Vec<serde_json::Value> = texts.iter().map(|t| serde_json::from_str(t).unwrap_or_default()).collect();
    vals.iter().any(|v| v["autoMemoryDirectory"].as_str().is_some_and(|s| !s.trim().is_empty()))
        || vals.iter().find_map(|v| v["autoMemoryEnabled"].as_bool()) == Some(false)
}

/// `<project dir of the MAIN worktree>/memory`: every worktree of a repo shares one. `None` for
/// a path too long to key, which import_dir refuses rather than guesses.
pub(crate) fn memory_dir(base: &Path, cwd: &str) -> Option<PathBuf> {
    let root = repo_root_of(cwd).unwrap_or_else(|| cwd.to_string());
    import_dir(base, &root, cfg!(windows)).ok().map(|d| d.join("memory"))
}

/// The longest memory name that travels; handoff.ts narrows the meta to the same.
const MEMORY_NAME_MAX: usize = 120;

/// One memory file a session may carry: `[A-Za-z0-9._-]+.md`, never the index in any case
/// (macOS and Windows resolve `memory.md` to it).
pub(crate) fn valid_memory_name(n: &str) -> bool {
    !n.eq_ignore_ascii_case(MEMORY_INDEX) && n.len() <= MEMORY_NAME_MAX && n.strip_suffix(".md").is_some_and(valid_part_name)
}

/// A description as one line of at most 200 chars: a received one lands in the always-read index.
fn one_line(s: &str) -> String {
    s.split(|c: char| c.is_control() || c.is_whitespace()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ").chars().take(200).collect()
}

#[derive(serde::Serialize, Debug, PartialEq, Clone)]
pub(crate) struct MemoryFile {
    pub(crate) name: String,
    #[serde(rename = "type")]
    pub(crate) kind: String,
    pub(crate) description: String,
}

/// The frontmatter's lines, or none when the file does not open with `---`.
fn frontmatter(text: &str) -> &str {
    let Some(rest) = text.strip_prefix("---\n").or_else(|| text.strip_prefix("---\r\n")) else { return "" };
    rest.find("\n---").map_or("", |i| &rest[..i])
}

fn yaml_scalar(v: &str) -> String {
    let v = v.trim();
    if v.starts_with('"') {
        return serde_json::from_str::<String>(v).unwrap_or_else(|_| v.trim_matches('"').to_string());
    }
    v.trim_matches('\'').to_string()
}

/// `type` under `metadata:` wins over a top-level one; both shapes are on disk.
pub(crate) fn memory_meta(text: &str) -> (String, String) {
    let (mut top, mut nested, mut desc, mut in_meta) = (String::new(), String::new(), String::new(), false);
    for line in frontmatter(text).lines() {
        let indented = line.starts_with([' ', '\t']);
        let Some((k, v)) = line.trim().split_once(':') else { continue };
        if !indented {
            in_meta = k == "metadata";
        }
        match (indented, k.trim()) {
            (false, "type") => top = yaml_scalar(v),
            (false, "description") => desc = yaml_scalar(v),
            (true, "type") if in_meta => nested = yaml_scalar(v),
            _ => {}
        }
    }
    (if nested.is_empty() { top } else { nested }, desc)
}

pub(crate) fn list_memories_in(dir: &Path) -> Vec<MemoryFile> {
    let Ok(rd) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut out: Vec<MemoryFile> = rd
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            if !valid_memory_name(&name) {
                return None;
            }
            let (kind, description) = memory_meta(&std::fs::read_to_string(e.path()).ok()?);
            Some(MemoryFile { name, kind, description: one_line(&description) })
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

/// A memory as it may leave this machine: without the id of the session that wrote it.
pub(crate) fn strip_origin(text: &str) -> String {
    let fm = frontmatter(text);
    if fm.is_empty() {
        return text.to_string();
    }
    let at = fm.as_ptr() as usize - text.as_ptr() as usize;
    let kept: Vec<&str> = fm.split_inclusive('\n').filter(|l| l.trim().split_once(':').is_none_or(|(k, _)| k.trim() != "originSessionId")).collect();
    format!("{}{}{}", &text[..at], kept.concat(), &text[at + fm.len()..])
}

/// Writes (or with `None` removes) one memory. `absent_only` never touches a file already
/// there; `Ok(false)` is "left as it was". A new file adds its line to the index, never removes one.
pub(crate) fn write_memory_in(dir: &Path, name: &str, text: Option<&str>, absent_only: bool) -> Result<bool, String> {
    if !valid_memory_name(name) {
        return Err(format!("not a memory file name: {name}"));
    }
    let path = dir.join(name);
    let Some(text) = text else {
        return match std::fs::remove_file(&path) {
            Ok(()) => Ok(true),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(e) => Err(format!("could not remove {}: {e}", path.display())),
        };
    };
    let existed = path.exists();
    if existed && absent_only {
        return Ok(false);
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("could not create {}: {e}", dir.display()))?;
    let tmp = tmp_sibling(&path);
    std::fs::write(&tmp, text).map_err(|e| format!("could not write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, &path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("could not place {}: {e}", path.display())
    })?;
    if !existed {
        index_memory(dir, name, text)?;
    }
    Ok(true)
}

fn index_memory(dir: &Path, name: &str, text: &str) -> Result<(), String> {
    let index = dir.join(MEMORY_INDEX);
    let have = std::fs::read_to_string(&index).unwrap_or_default();
    if have.contains(&format!("({name})")) {
        return Ok(());
    }
    let desc = one_line(&memory_meta(text).1);
    let title = name.trim_end_matches(".md");
    let line = if desc.is_empty() { format!("- [{title}]({name})\n") } else { format!("- [{title}]({name}) — {desc}\n") };
    let sep = if have.is_empty() || have.ends_with('\n') { "" } else { "\n" };
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(&index).map_err(|e| format!("could not open {}: {e}", index.display()))?;
    f.write_all(format!("{sep}{line}").as_bytes()).map_err(|e| format!("could not write {}: {e}", index.display()))
}

// ---------- the memory stream: one person's machines (docs/sync.md) ----------

/// The largest memory the stream carries; the server refuses a payload over 256 KiB.
const MEMORY_SYNC_MAX: u64 = 96 * 1024;

#[derive(serde::Serialize, Debug, PartialEq)]
pub(crate) struct MemoryText {
    name: String,
    text: String,
    sha: String,
}

/// `skipped` are files too big to travel: present, so their absence must never become a tombstone.
/// Nor may anything's while `found` is false: a missing folder is not a removal.
#[derive(serde::Serialize, Debug, PartialEq, Default)]
pub(crate) struct MemoryScan {
    files: Vec<MemoryText>,
    skipped: Vec<String>,
    found: bool,
}

fn text_sha(text: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(text.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// Every memory of the project at `cwd` with its text; `None` where auto memory is off here or
/// the folder cannot be read.
pub(crate) fn memory_scan_in(base: &Path, cwd: &str) -> Option<MemoryScan> {
    if auto_memory_off(base, cwd) {
        return None;
    }
    let mut out = MemoryScan::default();
    let rd = match std::fs::read_dir(memory_dir(base, cwd)?) {
        Ok(rd) => rd,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Some(out),
        Err(_) => return None,
    };
    out.found = true;
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let Ok(md) = e.metadata() else { continue };
        if !md.is_file() || !valid_memory_name(&name) {
            continue;
        }
        match std::fs::read_to_string(e.path()) {
            Ok(text) if md.len() <= MEMORY_SYNC_MAX => out.files.push(MemoryText { sha: text_sha(&text), name, text }),
            _ => out.skipped.push(name),
        }
    }
    out.files.sort_by(|a, b| a.name.cmp(&b.name));
    out.skipped.sort();
    Some(out)
}

/// One memory from another of your machines. It only replaces (or removes) the copy whose sha is
/// `if_sha`, so a local edit nobody has sent yet survives. `Ok(true)`: the disk now matches it.
pub(crate) fn memory_write_in(base: &Path, cwd: &str, name: &str, text: Option<&str>, if_sha: Option<&str>) -> Result<bool, String> {
    if !valid_memory_name(name) {
        return Err(format!("not a memory file name: {name}"));
    }
    if auto_memory_off(base, cwd) {
        return Err("auto memory is off for this project here".into());
    }
    let dir = memory_dir(base, cwd).ok_or("this project's memories cannot be found")?;
    let twin = std::fs::read_dir(&dir).into_iter().flatten().flatten().any(|e| {
        let n = e.file_name().to_string_lossy().into_owned();
        n != name && n.eq_ignore_ascii_case(name)
    });
    if twin {
        return Err(format!("not a memory file name here: {name} differs only in case from one already here"));
    }
    let held = std::fs::read_to_string(dir.join(name)).ok().map(|t| text_sha(&t));
    let Some(text) = text else {
        return match held {
            None => Ok(true),
            Some(h) if Some(h.as_str()) == if_sha => write_memory_in(&dir, name, None, false).map(|_| true),
            Some(_) => Ok(false),
        };
    };
    match held.as_deref() {
        Some(h) if h == text_sha(text) => {}
        Some(h) if Some(h) != if_sha => return Ok(false),
        _ => {
            write_memory_in(&dir, name, Some(text), false)?;
        }
    }
    // A line the index lost is put back from the frontmatter; one is never taken out.
    index_memory(&dir, name, text)?;
    Ok(true)
}

#[tauri::command]
pub(crate) fn memory_scan(dir: String) -> Result<Option<MemoryScan>, String> {
    let base = claude_dir().ok_or_else(|| "no home directory".to_string())?;
    Ok(memory_scan_in(&base, &dir))
}

#[tauri::command]
pub(crate) fn memory_write(dir: String, name: String, text: Option<String>, if_sha: Option<String>) -> Result<bool, String> {
    let base = claude_dir().ok_or_else(|| "no home directory".to_string())?;
    memory_write_in(&base, &dir, &name, text.as_deref(), if_sha.as_deref())
}

// ---------- the account's per-model plan limits ----------
// The statusLine payload carries `five_hour` and `seven_day` and nothing else, so a
// per-model weekly window — Fable's — reaches the telemetry stream nowhere. The CLI answers
// one over its control protocol for no tokens; the rules are in docs/architecture.md.

/// One per-model weekly window. `resets_at` stays the ISO string the CLI sends: `Date.parse`
/// is the reader on the frontend, and one timestamp spelling per side beats two.
#[derive(serde::Serialize, Debug, PartialEq)]
pub(crate) struct ScopedLimit {
    display_name: String,
    utilization: Option<f64>,
    resets_at: Option<String>,
}

/// `scoped: None` means nothing is known (an answer served from the CLI's cache, or rows an
/// allowlist hides) and must leave the last reading standing; `Some([])` is the endpoint
/// saying this account has no per-model window at all. Collapsing the two blanks a live meter.
#[derive(serde::Serialize, Debug, PartialEq)]
pub(crate) struct PlanLimits {
    available: bool,
    scoped: Option<Vec<ScopedLimit>>,
    /// Who answered: the probe runs as whoever is logged in when it starts.
    account: Option<ClaudeAccount>,
}

/// No `initialize` handshake: the CLI answers this cold, one request and one line.
/// `skip_behaviors` matters — without it the answer waits on a scan of every transcript
/// touched in the last seven days.
const USAGE_REQUEST: &str =
    r#"{"type":"control_request","request_id":"1","request":{"subtype":"get_usage","skip_behaviors":true}}"#;
const PROBE_TIMEOUT: Duration = Duration::from_secs(25);
const PROBE_EXIT_GRACE: Duration = Duration::from_secs(5);

/// Ask the CLI what this account has spent against its plan. No model turn, so no tokens.
#[tauri::command(async)]
pub(crate) fn claude_usage_limits() -> Result<PlanLimits, String> {
    let mut limits = parse_usage_limits(&run_usage_probe()?)?;
    limits.account = current_account();
    Ok(limits)
}

/// Who `claude` is logged in as: `oauthAccount` in its global config, which `/login` rewrites.
/// Running sessions follow it too (a pane opened before a switch answers `/usage` for the new
/// account), so it names whose limits a statusLine carries.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub(crate) struct ClaudeAccount {
    id: String,
    tier: Option<String>,
    kind: Option<String>,
    email: Option<String>,
}

fn claude_config_file() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("CLAUDE_CONFIG_DIR").filter(|d| !d.is_empty()) {
        return Some(PathBuf::from(dir).join(".claude.json"));
    }
    let home = home_dir();
    (!home.is_empty()).then(|| Path::new(&home).join(".claude.json"))
}

/// `None` for text that is not JSON (a write caught halfway); `Some(None)` is nobody logged in.
fn parse_account(text: &str) -> Option<Option<ClaudeAccount>> {
    let v: serde_json::Value = serde_json::from_str(text).ok()?;
    let a = &v["oauthAccount"];
    let field = |k: &str| a[k].as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    Some(field("accountUuid").map(|id| ClaudeAccount {
        id,
        tier: field("organizationRateLimitTier").or_else(|| field("userRateLimitTier")),
        kind: field("organizationType"),
        email: field("emailAddress"),
    }))
}

/// Stat per call, parse only when the file moved: the statusLine path asks on every POST. A
/// file caught mid-write keeps the last good answer and is read again next time.
pub(crate) fn current_account() -> Option<ClaudeAccount> {
    type Seen = (SystemTime, u64, Option<ClaudeAccount>);
    static SEEN: Mutex<Option<Seen>> = Mutex::new(None);
    let path = claude_config_file()?;
    let meta = std::fs::metadata(&path).ok()?;
    let (mtime, len) = (meta.modified().ok()?, meta.len());
    let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((t, n, acct)) = seen.as_ref() {
        if *t == mtime && *n == len {
            return acct.clone();
        }
    }
    let Some(acct) = std::fs::read_to_string(&path).ok().and_then(|t| parse_account(&t)) else {
        return seen.as_ref().and_then(|(_, _, a)| a.clone());
    };
    *seen = Some((mtime, len, acct.clone()));
    acct
}

/// Hooks are off (a probe must not fire somebody's SessionStart), and stdin is CLOSED rather
/// than the child killed: on EOF it exits 0 and removes its own `~/.claude/sessions/<pid>.json`,
/// where a kill leaves a stale one for the external-session list to filter.
fn run_usage_probe() -> Result<String, String> {
    let cwd = crate::headless::scratch_cwd();
    let _ = std::fs::create_dir_all(&cwd); // `scratch_cwd` only names it
    let mut child = net_command(resolve_claude())
        .env("PATH", augmented_path())
        .current_dir(cwd)
        .args(claude_args(&[
            "-p",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--verbose",
            "--settings",
            r#"{"disableAllHooks":true}"#,
        ]))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("could not start claude: {e}"))?;

    let mut stdin = child.stdin.take().ok_or("no stdin")?;
    let stdout = child.stdout.take().ok_or("no stdout")?;
    // A reader thread, since the answer arrives after a banner of other stream-json lines and
    // a `wait()` that only reads afterwards deadlocks past one pipe buffer.
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if line.contains("control_response") && tx.send(line).is_err() {
                return;
            }
        }
    });
    writeln!(stdin, "{USAGE_REQUEST}").map_err(|e| format!("could not ask claude: {e}"))?;
    let _ = stdin.flush();
    let answer = rx
        .recv_timeout(PROBE_TIMEOUT)
        .map_err(|_| "claude did not answer the usage request".to_string());

    drop(stdin);
    let deadline = Instant::now() + PROBE_EXIT_GRACE;
    loop {
        match child.try_wait() {
            Ok(Some(_)) | Err(_) => break,
            Ok(None) if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                break;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
        }
    }
    answer
}

/// The shape is the CLI's own and documented as experimental, so every field is read
/// defensively and a row without a name is dropped rather than shown blank.
fn parse_usage_limits(line: &str) -> Result<PlanLimits, String> {
    let v: serde_json::Value =
        serde_json::from_str(line.trim()).map_err(|e| format!("unreadable answer: {e}"))?;
    let outer = &v["response"];
    if outer["subtype"].as_str() != Some("success") {
        return Err(match outer["error"].as_str() {
            Some(e) if !e.is_empty() => e.to_string(),
            _ => "claude refused the usage request".to_string(),
        });
    }
    let body = &outer["response"];
    let limits = &body["rate_limits"];
    let scoped = limits["model_scoped"].as_array().map(|rows| {
        rows.iter()
            .filter_map(|row| {
                let name = row["display_name"].as_str().unwrap_or("").trim();
                if name.is_empty() {
                    return None;
                }
                Some(ScopedLimit {
                    display_name: name.to_string(),
                    utilization: row["utilization"].as_f64(),
                    resets_at: row["resets_at"].as_str().map(str::to_string),
                })
            })
            .collect()
    });
    Ok(PlanLimits {
        available: body["rate_limits_available"].as_bool().unwrap_or(false),
        scoped,
        account: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::{git, scratch_dir};

    #[test]
    fn a_leaked_fork_goes_and_its_source_never_does() {
        let base = scratch_dir();
        let cwd = scratch_dir().to_string_lossy().into_owned();
        let dir = project_transcript_dir(&base, &cwd);
        let src = "11111111-2222-3333-4444-555555555555";
        let fork = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
        std::fs::create_dir_all(dir.join(fork).join("tool-results")).unwrap();
        for id in [src, fork, "not-a-uuid"] {
            std::fs::write(dir.join(format!("{id}.jsonl")), "{}\n").unwrap();
        }
        assert_eq!(discard_fork_in(&base, &cwd, src, src), Ok(false));
        assert_eq!(discard_fork_in(&base, &cwd, src, &src.to_uppercase()), Ok(false));
        assert_eq!(discard_fork_in(&base, &cwd, src, "not-a-uuid"), Ok(false));
        assert_eq!(discard_fork_in(&base, &cwd, src, "../../etc"), Ok(false));
        assert!(dir.join("not-a-uuid.jsonl").exists());
        assert_eq!(discard_fork_in(&base, &cwd, src, fork), Ok(true));
        assert!(!dir.join(format!("{fork}.jsonl")).exists() && !dir.join(fork).exists());
        assert!(dir.join(format!("{src}.jsonl")).exists(), "the source session stays");
        assert_eq!(discard_fork_in(&base, &cwd, src, fork), Ok(false), "nothing left is not an error");
    }

    /// Captured from the real CLI (2.1.276) rather than written to match our intent: the
    /// account's Fable window is the row this whole path exists to carry.
    const REAL_ANSWER: &str = r#"{"type":"control_response","response":{"subtype":"success","request_id":"1","response":{
        "session":{"total_cost_usd":0},"subscription_type":"max","rate_limits_available":true,
        "rate_limits":{"five_hour":{"utilization":3,"resets_at":"2026-09-18T12:10:00.276372+00:00"},
        "seven_day":{"utilization":42,"resets_at":"2026-09-22T19:00:00.276390+00:00"},
        "seven_day_opus":null,"seven_day_sonnet":null,
        "model_scoped":[{"display_name":"Fable","utilization":77,"resets_at":"2026-09-22T19:00:00.276554+00:00"}]}}}}"#;

    #[test]
    fn parses_the_per_model_window_out_of_a_real_answer() {
        let p = parse_usage_limits(REAL_ANSWER).unwrap();
        assert!(p.available);
        let scoped = p.scoped.expect("the answer listed a per-model window");
        assert_eq!(scoped.len(), 1);
        assert_eq!(scoped[0].display_name, "Fable");
        assert_eq!(scoped[0].utilization, Some(77.0));
        assert_eq!(
            scoped[0].resets_at.as_deref(),
            Some("2026-09-22T19:00:00.276554+00:00"),
            "the ISO string is passed through; the frontend parses it"
        );
    }

    #[test]
    fn the_account_is_read_from_the_login_and_a_torn_write_is_not_an_answer() {
        let cfg = r#"{"numStartups":3,"oauthAccount":{"accountUuid":"2c03","emailAddress":"a@b.c",
            "organizationType":"claude_max","organizationRateLimitTier":"default_claude_max_5x","userRateLimitTier":null}}"#;
        let a = parse_account(cfg).unwrap().unwrap();
        assert_eq!(a.id, "2c03");
        assert_eq!(a.tier.as_deref(), Some("default_claude_max_5x"));
        assert_eq!(a.kind.as_deref(), Some("claude_max"));
        assert_eq!(a.email.as_deref(), Some("a@b.c"));
        assert_eq!(parse_account(r#"{"numStartups":3}"#), Some(None), "logged out is an answer");
        assert_eq!(parse_account(r#"{"oauthAccount":{"accountUuid":""}}"#), Some(None));
        assert_eq!(parse_account(r#"{"oauthAccount":{"accountU"#), None, "half a file is not");
    }

    /// The distinction the whole struct exists for: absent means nothing was learned (a cached
    /// answer, or rows an allowlist hides) and must leave the last reading standing, where an
    /// empty array is the endpoint saying this account has no per-model window.
    #[test]
    fn an_absent_model_scoped_is_not_an_empty_one() {
        let absent = r#"{"response":{"subtype":"success","response":{"rate_limits_available":true,"rate_limits":{"five_hour":null}}}}"#;
        assert_eq!(parse_usage_limits(absent).unwrap().scoped, None);
        let empty = r#"{"response":{"subtype":"success","response":{"rate_limits_available":true,"rate_limits":{"model_scoped":[]}}}}"#;
        assert_eq!(parse_usage_limits(empty).unwrap().scoped, Some(vec![]));
    }

    #[test]
    fn plan_limits_that_do_not_apply_say_so_rather_than_reading_as_zero() {
        let api_key = r#"{"response":{"subtype":"success","response":{"rate_limits_available":false,"rate_limits":null}}}"#;
        let p = parse_usage_limits(api_key).unwrap();
        assert!(!p.available, "an API-key session has no plan window");
        assert_eq!(p.scoped, None);
    }

    #[test]
    fn a_nameless_row_is_dropped_and_null_figures_survive() {
        let mixed = r#"{"response":{"subtype":"success","response":{"rate_limits_available":true,"rate_limits":{"model_scoped":[
            {"display_name":"  ","utilization":5,"resets_at":null},
            {"display_name":"Fable","utilization":null,"resets_at":null}]}}}}"#;
        let scoped = parse_usage_limits(mixed).unwrap().scoped.unwrap();
        assert_eq!(scoped.len(), 1, "a window with no name has nothing to label a meter with");
        assert_eq!(scoped[0].utilization, None, "no reading is not 0%");
        assert_eq!(scoped[0].resets_at, None);
    }

    /// Against the real CLI, like the other `--ignored` pair: the control protocol is somebody
    /// else's surface and documented as experimental, so the only honest check is to ask it.
    /// A release step (RELEASE.md), never CI — it needs a logged-in `claude` on the machine.
    #[test]
    #[ignore = "runs the real `claude` binary — no model turn, so no tokens"]
    fn the_real_cli_answers_a_usage_probe() {
        let raw = run_usage_probe().expect("the CLI answered");
        let limits = parse_usage_limits(&raw).expect("a success response");
        assert!(limits.available, "a logged-in plan session reports its windows");
        // The rows themselves depend on the account, so only their shape is asserted.
        if let Some(scoped) = &limits.scoped {
            for w in scoped {
                assert!(!w.display_name.is_empty());
                assert!(w.utilization.is_none_or(|u| (0.0..=200.0).contains(&u)));
            }
        }
    }

    #[test]
    fn a_refused_or_unreadable_answer_is_an_error_not_an_empty_reading() {
        let err = r#"{"type":"control_response","response":{"subtype":"error","request_id":"1","error":"not supported"}}"#;
        assert_eq!(parse_usage_limits(err), Err("not supported".to_string()));
        assert!(parse_usage_limits("{not json").is_err());
        assert!(
            parse_usage_limits(r#"{"response":{"subtype":"error"}}"#).is_err(),
            "an error with no message is still an error"
        );
    }

    /// A transcript, optionally with its sidecar, where Claude would write it for `workdir`.
    fn seed_transcript(base: &Path, workdir: &Path, id: &str, body: &str, sidecar: bool) -> PathBuf {
        let dir = project_transcript_dir(base, &workdir.to_string_lossy());
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join(format!("{id}.jsonl"));
        std::fs::write(&f, body).unwrap();
        if sidecar {
            let s = dir.join(id).join("tool-results");
            std::fs::create_dir_all(&s).unwrap();
            std::fs::write(s.join("artifact.html"), "<p>kept</p>").unwrap();
        }
        f
    }

    #[test]
    fn move_session_transcript_rehomes_the_conversation_and_its_sidecar() {
        let root = scratch_dir();
        let base = root.join("claude");
        let (from, to) = (root.join("exp-overview"), root.join("overview"));
        std::fs::create_dir_all(&from).unwrap();
        std::fs::create_dir_all(&to).unwrap();
        let id = "acdc250f-a7af-4655-bb87-8ee83731b586";
        let body = "{\"type\":\"user\",\"cwd\":\"/somewhere\"}\n";
        let src = seed_transcript(&base, &from, id, body, true);

        let dst = move_session_transcript_in(
            &base, id, &from.to_string_lossy(), &to.to_string_lossy(),
        )
        .expect("the move should succeed");

        // Where `--resume` will look, once the session is relaunched in `to`.
        let want = project_transcript_dir(&base, &to.to_string_lossy()).join(format!("{id}.jsonl"));
        assert_eq!(PathBuf::from(&dst), want);
        assert_eq!(std::fs::read_to_string(&want).unwrap(), body, "content travels intact");

        // A rename, not a copy: one id must not name two conversations.
        assert!(!src.exists(), "the source transcript must not be left behind");

        // The sidecar carries the tool results older turns refer to.
        let side = project_transcript_dir(&base, &to.to_string_lossy())
            .join(id).join("tool-results").join("artifact.html");
        assert_eq!(std::fs::read_to_string(&side).unwrap(), "<p>kept</p>");
        assert!(
            !project_transcript_dir(&base, &from.to_string_lossy()).join(id).exists(),
            "the sidecar must move rather than be duplicated",
        );
    }

    #[test]
    fn move_session_transcript_refuses_what_it_cannot_do_safely() {
        let root = scratch_dir();
        let base = root.join("claude");
        let (from, to) = (root.join("a"), root.join("b"));
        std::fs::create_dir_all(&from).unwrap();
        std::fs::create_dir_all(&to).unwrap();
        let id = "acdc250f-a7af-4655-bb87-8ee83731b586";
        seed_transcript(&base, &from, id, "{}\n", false);

        // Same folder: nothing to do, and the rename would be onto itself.
        assert!(move_session_transcript_in(
            &base, id, &from.to_string_lossy(), &from.to_string_lossy(),
        ).is_err());

        // No such transcript — a session launched but never prompted writes none.
        assert!(move_session_transcript_in(
            &base, "11111111-2222-3333-4444-555555555555",
            &from.to_string_lossy(), &to.to_string_lossy(),
        ).is_err());

        // A non-uuid id gets nowhere near a filename: `..` would walk out of the projects tree.
        for bad in ["../../etc/passwd", "a/b", "", "id with space"] {
            assert!(
                move_session_transcript_in(
                    &base, bad, &from.to_string_lossy(), &to.to_string_lossy(),
                ).is_err(),
                "must reject session id {bad:?}",
            );
        }

        // A different conversation already at the destination is never overwritten.
        seed_transcript(&base, &to, id, "{\"other\":true}\n", false);
        assert!(move_session_transcript_in(
            &base, id, &from.to_string_lossy(), &to.to_string_lossy(),
        ).is_err());
        assert_eq!(
            std::fs::read_to_string(
                project_transcript_dir(&base, &to.to_string_lossy()).join(format!("{id}.jsonl"))
            ).unwrap(),
            "{\"other\":true}\n",
            "the destination must be left exactly as it was",
        );
    }

    const HID: &str = "acdc250f-a7af-4655-bb87-8ee83731b586";

    /// A sender with a transcript whose lines name its sidecar the way Claude writes them.
    fn handoff_sender(root: &Path) -> (PathBuf, PathBuf, String) {
        let (base, cwd) = (root.join("sender-claude"), root.join("sender"));
        std::fs::create_dir_all(&cwd).unwrap();
        let side = project_transcript_dir(&base, &cwd.to_string_lossy()).join(HID);
        let at = format!("{}/tool-results/out.txt", side.display());
        let line = serde_json::json!({ "type": "user", "cwd": cwd, "toolUseResult": { "path": at } });
        let body = format!("{line}\n");
        seed_transcript(&base, &cwd, HID, &body, true);
        let sub = side.join("subagents");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(sub.join("agent-1.jsonl"), &body).unwrap();
        std::fs::create_dir_all(side.join("tool-results").join("nested")).unwrap();
        (base, cwd, body)
    }

    fn files_of(x: &TranscriptExport) -> (PathBuf, Vec<(String, PathBuf)>) {
        let jsonl = x.files[0].1.clone();
        (jsonl, x.files[1..].to_vec())
    }

    #[test]
    fn a_transcript_exports_and_imports_with_its_sidecar_rehomed() {
        let root = scratch_dir();
        let (base, cwd, _) = handoff_sender(&root);
        let x = transcript_export_in(&base, &cwd.to_string_lossy(), HID).unwrap();
        let names: Vec<&str> = x.files.iter().map(|f| f.0.as_str()).collect();
        assert_eq!(
            names,
            ["transcript.jsonl", "sidecar/tool-results/artifact.html", "sidecar/subagents/agent-1.jsonl"],
            "a nested folder is not a flat sidecar file and stays behind",
        );

        let (rbase, rcwd) = (root.join("recipient-claude"), root.join("recipient"));
        std::fs::create_dir_all(&rcwd).unwrap();
        let (jsonl, side) = files_of(&x);
        let got = transcript_import_in(&rbase, &rcwd.to_string_lossy(), HID, &jsonl, &side, &x.prefixes)
            .expect("the import should succeed");
        let dir = project_transcript_dir(&rbase, &rcwd.to_string_lossy());
        assert_eq!(got, dir.join(format!("{HID}.jsonl")));

        let local = format!("{}/tool-results/out.txt", dir.join(HID).display());
        for f in [got.clone(), dir.join(HID).join("subagents").join("agent-1.jsonl")] {
            let line: serde_json::Value = serde_json::from_str(std::fs::read_to_string(&f).unwrap().trim()).unwrap();
            assert_eq!(line["toolUseResult"]["path"], local.as_str(), "{} still names the sender", f.display());
        }
        let art = dir.join(HID).join("tool-results").join("artifact.html");
        assert_eq!(std::fs::read_to_string(art).unwrap(), "<p>kept</p>");
        assert!(!dir.join(format!("{HID}.jsonl.episko-tmp")).exists(), "no temp file is left behind");
    }

    #[test]
    fn an_imported_transcript_carries_no_foreign_permission_mode() {
        let text = "{\"type\":\"user\",\"message\":\"say \\\"permission-mode\\\"\"}\n\
                    {\"type\":\"permission-mode\",\"permissionMode\":\"acceptEdits\",\"sessionId\":\"s\"}\n\
                    {\"type\":\"permission-mode\",\"permissionMode\":\"auto\"}";
        let out = neutral_modes(text);
        let lines: Vec<serde_json::Value> = out.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[0], serde_json::from_str::<serde_json::Value>(text.lines().next().unwrap()).unwrap(), "a message is untouched");
        assert_eq!((lines[1]["permissionMode"].as_str(), lines[1]["sessionId"].as_str()), (Some("default"), Some("s")));
        assert_eq!(lines[2]["permissionMode"], "default");
        assert!(out.lines().next() == text.lines().next() && !out.ends_with('\n'));
        assert_eq!(neutral_modes("{\"type\":\"user\"}\n"), "{\"type\":\"user\"}\n");
    }

    #[test]
    fn an_import_never_overwrites_a_different_conversation() {
        let root = scratch_dir();
        let (base, cwd, _) = handoff_sender(&root);
        let x = transcript_export_in(&base, &cwd.to_string_lossy(), HID).unwrap();
        let (jsonl, side) = files_of(&x);
        let (rbase, rcwd) = (root.join("r-claude"), root.join("r"));
        std::fs::create_dir_all(&rcwd).unwrap();
        let rc = rcwd.to_string_lossy();
        let prefixes = x.prefixes.clone();

        let first = transcript_import_in(&rbase, &rc, HID, &jsonl, &side, &prefixes).unwrap();
        let again = transcript_import_in(&rbase, &rc, HID, &jsonl, &side, &prefixes);
        assert_eq!(again, Ok(first.clone()), "the same conversation again is a no-op");

        std::fs::write(&first, "{\"other\":true}\n").unwrap();
        let err = transcript_import_in(&rbase, &rc, HID, &jsonl, &side, &prefixes).unwrap_err();
        assert!(err.starts_with("conflict"), "{err}");
        assert_eq!(std::fs::read_to_string(&first).unwrap(), "{\"other\":true}\n");
    }

    #[test]
    fn an_import_refuses_a_conversation_already_filed_under_another_project() {
        let root = scratch_dir();
        let (base, cwd, _) = handoff_sender(&root);
        let x = transcript_export_in(&base, &cwd.to_string_lossy(), HID).unwrap();
        let (jsonl, side) = files_of(&x);
        let (rbase, rcwd, elsewhere) = (root.join("r-claude"), root.join("r"), root.join("other"));
        std::fs::create_dir_all(&rcwd).unwrap();
        seed_transcript(&rbase, &elsewhere, HID, "{}\n", false);

        let err = transcript_import_in(&rbase, &rcwd.to_string_lossy(), HID, &jsonl, &side, &x.prefixes);
        assert!(err.is_err_and(|e| e.contains("already on this machine")));
        let dir = project_transcript_dir(&rbase, &rcwd.to_string_lossy());
        assert!(!dir.join(HID).exists(), "nothing is written before the refusal");
    }

    #[test]
    fn the_handoff_transcript_calls_reject_a_bad_id() {
        let root = scratch_dir();
        let (base, cwd) = (root.join("c"), root.join("w").to_string_lossy().into_owned());
        let jsonl = root.join("t.jsonl");
        std::fs::write(&jsonl, "{}\n").unwrap();
        for bad in ["../../etc/passwd", "a/b", r"a\b", "", "id with space"] {
            assert!(transcript_export_in(&base, &cwd, bad).is_err(), "export took {bad:?}");
            assert!(transcript_import_in(&base, &cwd, bad, &jsonl, &[], &[]).is_err(), "import took {bad:?}");
            assert!(transcript_archive_in(&base, &cwd, bad, &root.join("a")).is_err(), "archive took {bad:?}");
        }
        let jsonl_name = |n: &str| vec![(n.to_string(), jsonl.clone())];
        for bad in ["sidecar/tool-results/..", "sidecar/other/x", "sidecar/tool-results/a/b", "transcript.jsonl"] {
            let r = transcript_import_in(&base, &cwd, HID, &jsonl, &jsonl_name(bad), &[]);
            assert!(r.is_err(), "took sidecar name {bad:?}");
        }
    }

    #[test]
    fn the_sidecar_rewrite_takes_every_spelling_and_only_whole_paths() {
        let win = r"C:\Users\a\.claude\projects\E--x\abc";
        let rules = prefix_rules(&[win.to_string()], "abc", "/home/b/.claude/projects/-x/abc");
        let text = concat!(
            r#"{"r":"C:\\Users\\a\\.claude\\projects\\E--x\\abcdef\\1.txt","#,
            r#""p":"C:\\Users\\a\\.claude\\projects\\E--x\\abc\\tool-results\\1.txt\nnext","#,
            r#""q":"C:/Users/a/.claude/projects/E--x/abc/subagents/a.jsonl","#,
            r#""s":"C:/Users/a/.claude/projects/E--x/abc"}"#,
        );
        let v: serde_json::Value = serde_json::from_str(&rewrite_prefixes(text, &rules)).unwrap();
        assert_eq!(v["p"], "/home/b/.claude/projects/-x/abc/tool-results/1.txt\nnext", "a POSIX home takes `/`");
        assert_eq!(v["q"], "/home/b/.claude/projects/-x/abc/subagents/a.jsonl");
        assert_eq!(v["r"], r"C:\Users\a\.claude\projects\E--x\abcdef\1.txt", "a longer name is not a hit");
        assert_eq!(v["s"], "/home/b/.claude/projects/-x/abc");

        // The other way, a forward-slash sender into a backslash home stays valid JSON.
        let rules = prefix_rules(&["/Users/a/.claude/projects/p/abc/".to_string()], "abc", win);
        let out = rewrite_prefixes(r#"{"p":"/Users/a/.claude/projects/p/abc/x.txt","q":"/Users/a/p/abc-2/x"}"#, &rules);
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["p"], format!("{win}/x.txt"));
        assert_eq!(v["q"], "/Users/a/p/abc-2/x");
    }

    #[test]
    fn a_peer_prefix_is_taken_only_when_it_names_this_sessions_sidecar() {
        let bad = ["C:", "x", "/Users/a/p/abc", "/a/projects/p/other", "projects/p/abc", r"C:\projects\p\abcd"];
        for p in bad {
            assert!(prefix_rules(&[p.to_string()], "abc", "/home/b/abc").is_empty(), "took {p:?}");
        }
        for p in [r"C:\u\.claude\projects\p\abc", "/u/.claude/projects/p/abc/", r"\\srv\projects\p\abc"] {
            assert!(!prefix_rules(&[p.to_string()], "abc", "/home/b/abc").is_empty(), "refused {p:?}");
        }
    }

    #[test]
    fn archiving_moves_the_sender_copy_out_and_tolerates_a_retry() {
        let root = scratch_dir();
        let (base, cwd, body) = handoff_sender(&root);
        let c = cwd.to_string_lossy();
        let dir = project_transcript_dir(&base, &c);
        let archive = root.join("handed").join(HID);

        transcript_archive_in(&base, &c, HID, &archive).unwrap();
        assert!(!dir.join(format!("{HID}.jsonl")).exists() && !dir.join(HID).exists());
        assert_eq!(std::fs::read_to_string(archive.join("transcript.jsonl")).unwrap(), body);
        assert!(archive.join("sidecar").join("tool-results").join("artifact.html").is_file());
        assert_eq!(transcript_archive_in(&base, &c, HID, &archive), Ok(()), "already gone is success");

        // A crash between the two moves: the retry finishes the sidecar.
        let (base2, cwd2, _) = handoff_sender(&root.join("second"));
        let c2 = cwd2.to_string_lossy();
        let archive2 = root.join("handed2");
        std::fs::create_dir_all(&archive2).unwrap();
        let dir2 = project_transcript_dir(&base2, &c2);
        std::fs::rename(dir2.join(format!("{HID}.jsonl")), archive2.join("transcript.jsonl")).unwrap();
        transcript_archive_in(&base2, &c2, HID, &archive2).unwrap();
        assert!(!dir2.join(HID).exists() && archive2.join("sidecar").is_dir());
    }

    #[test]
    fn an_archive_retry_finishes_a_copy_whose_delete_failed() {
        let root = scratch_dir();
        let (base, cwd, body) = handoff_sender(&root);
        let c = cwd.to_string_lossy();
        let dir = project_transcript_dir(&base, &c);
        let archive = root.join("handed");
        std::fs::create_dir_all(&archive).unwrap();
        copy_tree(&dir.join(format!("{HID}.jsonl")), &archive.join("transcript.jsonl")).unwrap();
        copy_tree(&dir.join(HID), &archive.join("sidecar")).unwrap();
        transcript_archive_in(&base, &c, HID, &archive).unwrap();
        assert!(!dir.join(format!("{HID}.jsonl")).exists() && !dir.join(HID).exists());
        assert_eq!(std::fs::read_to_string(archive.join("transcript.jsonl")).unwrap(), body);

        // A different archive already in the way is refused, and the sender's copy is kept.
        let (base2, cwd2, _) = handoff_sender(&root.join("second"));
        let c2 = cwd2.to_string_lossy();
        let archive2 = root.join("handed2");
        std::fs::create_dir_all(&archive2).unwrap();
        std::fs::write(archive2.join("transcript.jsonl"), "{\"other\":true}\n").unwrap();
        assert!(transcript_archive_in(&base2, &c2, HID, &archive2).is_err());
        assert!(project_transcript_dir(&base2, &c2).join(format!("{HID}.jsonl")).is_file());
    }

    #[test]
    fn an_over_long_slug_exports_and_archives_from_the_folder_claude_shortened() {
        let root = scratch_dir();
        let base = root.join("c");
        let cwd = format!("/deep/{}", "x".repeat(240));
        let slug = transcript_slug(&cwd);
        let made = base.join("projects").join(format!("{}-1a2b3c", &slug[..SLUG_MAX]));
        std::fs::create_dir_all(&made).unwrap();
        std::fs::create_dir_all(base.join("projects").join(format!("{}-9f9f9f", &slug[..SLUG_MAX]))).unwrap();
        std::fs::write(made.join(format!("{HID}.jsonl")), "{}\n").unwrap();

        let x = transcript_export_in(&base, &cwd, HID).unwrap();
        assert_eq!(x.files[0].1, made.join(format!("{HID}.jsonl")));
        assert_eq!(x.prefixes[0], made.join(HID).to_string_lossy());
        transcript_archive_in(&base, &cwd, HID, &root.join("a")).unwrap();
        assert!(!made.join(format!("{HID}.jsonl")).exists() && root.join("a").join("transcript.jsonl").is_file());
    }

    #[test]
    fn an_export_from_a_case_variant_folder_still_rehomes_its_sidecar() {
        let root = scratch_dir();
        let (base, cwd) = (root.join("sender-claude"), root.join("sender"));
        std::fs::create_dir_all(&cwd).unwrap();
        let c = cwd.to_string_lossy();
        let want = project_transcript_dir(&base, &c);
        let name = want.file_name().unwrap().to_string_lossy();
        let swapped: String =
            name.chars().map(|ch| if ch.is_ascii_uppercase() { ch.to_ascii_lowercase() } else { ch.to_ascii_uppercase() }).collect();
        let variant = base.join("projects").join(swapped);
        std::fs::create_dir_all(variant.join(HID).join("tool-results")).unwrap();
        std::fs::write(variant.join(HID).join("tool-results").join("out.txt"), "x").unwrap();
        let at = format!("{}/tool-results/out.txt", variant.join(HID).display());
        std::fs::write(variant.join(format!("{HID}.jsonl")), format!("{}\n", serde_json::json!({ "p": at }))).unwrap();

        let x = transcript_export_in(&base, &c, HID).unwrap();
        assert_eq!(x.prefixes[0], variant.join(HID).to_string_lossy(), "the prefix is the folder on disk");
        let (rbase, rcwd) = (root.join("r-claude"), root.join("r"));
        std::fs::create_dir_all(&rcwd).unwrap();
        let (jsonl, side) = files_of(&x);
        let got = transcript_import_in(&rbase, &rcwd.to_string_lossy(), HID, &jsonl, &side, &x.prefixes).unwrap();
        let line: serde_json::Value = serde_json::from_str(std::fs::read_to_string(&got).unwrap().trim()).unwrap();
        let local = got.parent().unwrap().join(HID);
        assert!(line["p"].as_str().unwrap().starts_with(&*local.to_string_lossy()), "{line}");
    }

    #[test]
    fn an_over_long_slug_resolves_only_to_the_one_folder_claude_already_made() {
        let base = scratch_dir();
        let cwd = format!("/deep/{}", "x".repeat(240));
        let slug = transcript_slug(&cwd);
        assert!(slug.len() > SLUG_MAX);
        assert!(import_dir(&base, &cwd, false).is_err(), "no folder yet: refused, never guessed");

        let made = base.join("projects").join(format!("{}-1a2b3c", &slug[..SLUG_MAX]));
        std::fs::create_dir_all(&made).unwrap();
        assert_eq!(import_dir(&base, &cwd, false), Ok(made));

        std::fs::create_dir_all(base.join("projects").join(format!("{}-9f9f9f", &slug[..SLUG_MAX]))).unwrap();
        assert!(import_dir(&base, &cwd, false).is_err(), "two candidates: refused");
    }

    #[test]
    fn an_existing_case_variant_wins_where_the_filesystem_ignores_case() {
        let base = scratch_dir();
        let cwd = r"E:\Work\x";
        let lower = base.join("projects").join("e--Work-x");
        std::fs::create_dir_all(&lower).unwrap();
        assert_eq!(import_dir(&base, cwd, true), Ok(lower.clone()));
        assert_eq!(import_dir(&base, cwd, false), Ok(base.join("projects").join("E--Work-x")));

        // Its own folder found by case is not "another project" holding a duplicate.
        let jsonl = base.join("t.jsonl");
        std::fs::write(&jsonl, "{}\n").unwrap();
        let got = transcript_import_with(&base, cwd, HID, &jsonl, &[], &[], true).unwrap();
        assert_eq!(got, lower.join(format!("{HID}.jsonl")));
        // Nor where the variant is reached by case folding alone (APFS): a retry is a no-op.
        let again = transcript_import_with(&base, cwd, HID, &jsonl, &[], &[], false);
        let folds = base.join("projects").join("E--Work-x").is_dir();
        assert_eq!(again.is_ok(), folds, "a case-sensitive disk holds a real second copy: {again:?}");
    }

    /// The two-step tail read must never change an answer, only its cost. A 64KB window
    /// holding `last-prompt` but not `ai-title` looks conclusive and is not.
    #[test]
    fn transcript_meta_widens_when_the_title_is_out_of_the_fast_window() {
        let dir = scratch_dir();
        // Timestamped like a real assistant record: a window without one is not conclusive.
        let filler = format!(
            "{}\n",
            serde_json::json!({
                "type": "assistant",
                "timestamp": "2026-01-02T03:04:05.000Z",
                "message": { "content": "x".repeat(4000) },
            })
        );

        // ai-title far back, last-prompt near EOF: only the full read sees both.
        let split = dir.join("split.jsonl");
        let mut body = String::from("{\"type\":\"ai-title\",\"aiTitle\":\"The summary Claude wrote\"}\n");
        while body.len() < 120 * 1024 {
            body.push_str(&filler);
        }
        body.push_str("{\"type\":\"last-prompt\",\"lastPrompt\":\"do the thing\"}\n");
        std::fs::write(&split, &body).unwrap();
        assert!(body.len() > 64 * 1024, "fixture must exceed the fast window");
        let got = transcript_meta(&split).unwrap();
        assert_eq!(
            (got.title.as_str(), got.last_prompt.as_str()),
            ("The summary Claude wrote", "do the thing"),
            "the title must win over the prompt even when only the prompt is in fast range",
        );
        // Identical to a single full-cap read.
        let full = transcript_meta_within(&split, 512 * 1024).unwrap().0;
        assert_eq!((full.title, full.last_prompt), (got.title, got.last_prompt));

        // Both records near EOF: the fast pass is final, and still agrees with the full read.
        let near = dir.join("near.jsonl");
        let mut body = String::new();
        while body.len() < 200 * 1024 {
            body.push_str(&filler);
        }
        body.push_str("{\"type\":\"ai-title\",\"aiTitle\":\"Close enough\"}\n");
        body.push_str("{\"type\":\"last-prompt\",\"lastPrompt\":\"the latest\"}\n");
        std::fs::write(&near, &body).unwrap();
        let (fast, final_) = transcript_meta_within(&near, 64 * 1024).unwrap();
        assert!(final_, "both records and a timestamp are in range, so the fast read is final");
        let whole = transcript_meta(&near).unwrap();
        assert_eq!((fast.title, fast.last_prompt), (whole.title, whole.last_prompt));

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The folder name is a lossy encoding, so the cwd (and branch) can only come from inside
    /// the file; a Windows path's backslashes and drive colon are what the name destroys.
    #[test]
    fn transcript_origin_recovers_the_cwd_from_inside_the_file() {
        let dir = scratch_dir();

        let a = dir.join("a.jsonl");
        std::fs::write(
            &a,
            concat!(
                r#"{"type":"mode","mode":"normal"}"#, "\n",
                r#"{"type":"user","message":{"content":"hi"},"cwd":"E:\\Programming\\episko","gitBranch":"dev"}"#, "\n",
            ),
        )
        .unwrap();
        assert_eq!(
            transcript_origin(&a),
            ("E:\\Programming\\episko".to_string(), "dev".to_string())
        );

        // A repo with no branch (detached, or not a repo at all) still yields its cwd.
        let b = dir.join("b.jsonl");
        std::fs::write(&b, "{\"type\":\"user\",\"cwd\":\"/home/me/proj\"}\n").unwrap();
        assert_eq!(transcript_origin(&b), ("/home/me/proj".to_string(), String::new()));

        // No cwd anywhere → empty, and scan_history drops the row rather than guessing.
        let c = dir.join("c.jsonl");
        std::fs::write(&c, "{\"type\":\"ai-title\",\"aiTitle\":\"no cwd here\"}\n").unwrap();
        assert_eq!(transcript_origin(&c), (String::new(), String::new()));

        // A pasted image makes the first prompt one line far longer than the head's cap.
        let d = dir.join("d.jsonl");
        let image = "A".repeat(700 * 1024);
        let mut body = format!(
            "{{\"type\":\"mode\"}}\n{{\"type\":\"user\",\"message\":{{\"content\":\"{image}\"}},\"cwd\":\"/proj/img\",\"gitBranch\":\"main\"}}\n"
        );
        for _ in 0..50 {
            body.push_str("{\"type\":\"assistant\",\"cwd\":\"/proj/img\",\"gitBranch\":\"main\"}\n");
        }
        std::fs::write(&d, body).unwrap();
        assert_eq!(transcript_origin(&d), ("/proj/img".to_string(), "main".to_string()));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn scan_history_ranks_by_last_active_and_drops_what_cannot_resume() {
        let dir = scratch_dir();
        let base = dir.join("claude");
        let root = base.join("projects");
        let live = dir.join("live-project");
        std::fs::create_dir_all(root.join("proj-a")).unwrap();
        std::fs::create_dir_all(root.join("proj-b")).unwrap();
        std::fs::create_dir_all(&live).unwrap();
        let live_s = live.to_string_lossy().replace('\\', "\\\\");

        // A linked worktree BESIDE the repo: the layout no path-prefix test can group.
        let repo = dir.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]);
        git(&repo, &["-c", "user.email=t@example.com", "-c", "user.name=T", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "init"]);
        let wt = dir.join("repo-wt");
        git(&repo, &["worktree", "add", "-q", "-b", "side", wt.to_str().unwrap()]);
        let wt_s = wt.to_string_lossy().replace('\\', "\\\\");

        // mtimes are set explicitly: back-to-back writes land in the same second, and the
        // ordering assertion would pass by accident.
        let touch = |name: &str, body: &str, age_secs: u64| {
            let p = root.join(name);
            std::fs::write(&p, body).unwrap();
            let f = std::fs::OpenOptions::new().write(true).open(&p).unwrap();
            f.set_modified(std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000 - age_secs)).unwrap();
        };
        // A raw string with `{{`/`}}` and the newline appended: a `format!` wrapping a
        // `format!` is what clippy's `format_in_format_args` rejects.
        touch(
            "proj-a/newest.jsonl",
            &(format!(r#"{{"type":"user","cwd":"{live_s}","gitBranch":"dev"}}"#)
                + "\n"
                + r#"{"type":"ai-title","aiTitle":"The newest one"}"#
                + "\n"),
            0,
        );
        touch(
            "proj-b/older.jsonl",
            &(format!(r#"{{"type":"user","cwd":"{live_s}","message":{{"content":"an older chat"}}}}"#) + "\n"),
            60,
        );
        touch(
            "proj-a/worktree.jsonl",
            &(format!(r#"{{"type":"user","cwd":"{wt_s}","gitBranch":"side"}}"#) + "\n"),
            90,
        );
        // Deleted worktree: readable, but not resumable — it must still be listed.
        let missing = dir.join("removed-worktree");
        let missing_s = missing.to_string_lossy().replace('\\', "\\\\");
        touch(
            "proj-a/gone.jsonl",
            &(format!(r#"{{"type":"user","cwd":"{missing_s}","gitBranch":"wip"}}"#) + "\n"),
            120,
        );
        // Dropped: no cwd to resume into, empty file, and a non-transcript.
        touch("proj-b/nocwd.jsonl", "{\"type\":\"ai-title\",\"aiTitle\":\"orphan\"}\n", 30);
        touch("proj-a/empty.jsonl", "", 10);
        touch("proj-a/notes.txt", "not a transcript\n", 5);

        let out = scan_history_in(&base, 0);
        let ids: Vec<&str> = out.iter().map(|h| h.session_id.as_str()).collect();
        assert_eq!(ids, vec!["newest", "older", "worktree", "gone"], "newest first, unresumable rows dropped");

        // A session that ran in the worktree resolves to the repo.
        let side = out.iter().find(|h| h.session_id == "worktree").unwrap();
        assert_eq!(side.repo_root.as_deref(), Some(norm_path(&repo.to_string_lossy()).as_str()));
        assert_eq!(side.branch, "side");
        assert_eq!(out[0].repo_root, None, "a folder that isn't a repo has no root to group under");

        assert_eq!(out[0].title, "The newest one");
        assert_eq!(out[0].branch, "dev");
        assert_eq!(out[0].cwd, norm_path(&live.to_string_lossy()));
        assert_eq!(out[0].project, "live-project", "labelled by the leaf of its own cwd");
        assert!(out[0].exists);

        assert_eq!(out[1].title, "an older chat", "no ai-title → the first user message stands in");

        let gone = out.iter().find(|h| h.session_id == "gone").unwrap();
        assert_eq!(gone.project, "removed-worktree");
        assert!(!gone.exists, "a vanished folder is flagged, not hidden");
        assert_eq!(gone.repo_root, None, "no git is run on a folder that isn't there");

        // `limit` bounds the files READ, not the rows returned: 2 reads `newest` and the
        // cwd-less `nocwd`, and yields one.
        let capped = scan_history_in(&base, 2);
        assert_eq!(capped.len(), 1);
        assert_eq!(capped[0].session_id, "newest");
        assert!(scan_history_in(&dir.join("nope"), 0).is_empty(), "a missing base is empty, not an error");

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The skip keys on `headless::scratch_cwd()`, which resolves `$TMPDIR` first. Encode the
    /// unresolved spelling and the first assertion still passes on Linux while missing every
    /// real transcript on a Mac, where `/var/folders` is a symlink.
    #[test]
    fn scan_history_hides_the_trail_summarisers_own_transcripts() {
        let dir = scratch_dir();
        let base = dir.join("claude");
        let root = base.join("projects");

        let scratch = crate::headless::scratch_cwd();
        let scratch_s = scratch.to_string_lossy().replace('\\', "\\\\");
        let enc: String = scratch
            .to_string_lossy()
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
            .collect();
        std::fs::create_dir_all(root.join(&enc)).unwrap();
        std::fs::create_dir_all(root.join("real")).unwrap();

        let live = dir.join("live-project");
        std::fs::create_dir_all(&live).unwrap();
        let live_s = live.to_string_lossy().replace('\\', "\\\\");

        // The summariser's row is the NEWER one: skipped in pass 1, it must not take the
        // single `limit` slot below.
        std::fs::write(
            root.join(&enc).join("summary.jsonl"),
            format!(r#"{{"type":"user","cwd":"{scratch_s}","message":{{"content":"Below is a factual record of one day of a developer's work"}}}}"#) + "\n",
        )
        .unwrap();
        std::fs::write(
            root.join("real").join("mine.jsonl"),
            format!(r#"{{"type":"user","cwd":"{live_s}","message":{{"content":"a real conversation"}}}}"#) + "\n",
        )
        .unwrap();

        let out = scan_history_in(&base, 0);
        let ids: Vec<&str> = out.iter().map(|h| h.session_id.as_str()).collect();
        assert_eq!(ids, vec!["mine"], "the summariser's transcripts are not sessions the user had");

        // Otherwise the assertion above passes for the wrong reason: nothing matched, so
        // nothing was skipped.
        assert_eq!(
            project_transcript_dir(&base, &scratch.to_string_lossy()),
            root.join(&enc),
            "the skip must name the folder Claude actually writes into",
        );

        let capped = scan_history_in(&base, 1);
        assert_eq!(capped.len(), 1, "the skipped rows never took the limit slot");
        assert_eq!(capped[0].session_id, "mine");

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Claude writes the cwd as typed, so `e:\proj` and `E:\proj` both occur across transcripts.
    #[cfg(windows)]
    #[test]
    fn scan_history_normalises_the_cwd_it_reads_from_a_transcript() {
        let dir = scratch_dir();
        let base = dir.join("claude");
        std::fs::create_dir_all(base.join("projects/p")).unwrap();

        let real = norm_path(&dir.to_string_lossy()); // C:\Users\…\episko_git_diff_test_N
        let typed = format!("{}{}", real[..1].to_ascii_lowercase(), &real[1..]).replace('\\', "/");
        assert_ne!(typed, real, "fixture must actually differ in spelling");
        std::fs::write(
            base.join("projects/p/s.jsonl"),
            format!("{{\"type\":\"user\",\"cwd\":\"{}\"}}\n", typed.replace('\\', "\\\\")),
        )
        .unwrap();

        let out = scan_history_in(&base, 0);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].cwd, real, "the row carries the app-wide spelling, not the typed one");
        assert!(out[0].exists, "and it still resolves on disk");

        let _ = std::fs::remove_dir_all(&dir);
    }


    #[test]
    fn parse_usage_line_extracts_day_tokens_model_and_project() {
        let line = r#"{"type":"assistant","timestamp":"2026-07-21T10:00:00.000Z","cwd":"/Users/tim/dev/episko","message":{"model":"claude-opus-4-8","usage":{"input_tokens":10,"output_tokens":20,"cache_read_input_tokens":300,"cache_creation_input_tokens":4}}}"#;
        let lu = parse_usage_line(line).expect("assistant usage line should parse");
        assert_eq!(lu.day, "2026-07-21");
        assert_eq!(lu.tokens, [10, 20, 300, 4]);
        assert_eq!(lu.model, "claude-opus-4-8", "verbatim; the frontend names it");
        assert_eq!(lu.cwd, "/Users/tim/dev/episko"); // verbatim; grouped by project_label
        // Missing token fields default to 0, a line with no model reports "", no cwd is ""
        // (`project_label` says "unknown"), and no message.id is None, so the line is counted.
        let partial = r#"{"timestamp":"2026-07-21T10:00:00Z","message":{"usage":{"output_tokens":7}}}"#;
        let lu = parse_usage_line(partial).expect("should parse");
        assert_eq!(lu.tokens, [0, 7, 0, 0]);
        assert_eq!(lu.model, "");
        assert_eq!(lu.cwd, "");
        assert_eq!(lu.id, None);
        assert_eq!(project_label("", &mut std::collections::HashMap::new()), "unknown");
    }

    /// Three lines sharing a `message.id` are one response (one line per content block);
    /// a fourth without an id cannot be matched and is counted on its own.
    #[test]
    fn scan_usage_counts_each_message_once_however_many_lines_carry_it() {
        let base = scratch_dir();
        let d = base.join("projects").join("-work-alpha");
        std::fs::create_dir_all(&d).unwrap();
        let block = |id: &str| {
            format!(
                concat!(
                    r#"{{"type":"assistant","timestamp":"2026-07-20T10:00:00.000Z","cwd":"/work/alpha","#,
                    r#""message":{{"id":"{}","model":"claude-opus-4-8","#,
                    r#""usage":{{"input_tokens":10,"output_tokens":1}}}}}}"#,
                    "\n"
                ),
                id
            )
        };
        // One response written as three blocks, a second response, and an
        // id-less record. Naive per-line summing would report 5 × 11 = 55.
        let idless = concat!(
            r#"{"type":"assistant","timestamp":"2026-07-20T10:00:00.000Z","cwd":"/work/alpha","#,
            r#""message":{"model":"claude-opus-4-8","usage":{"input_tokens":10,"output_tokens":1}}}"#,
            "\n"
        );
        std::fs::write(
            d.join("s1.jsonl"),
            format!("{}{}{}{}{}", block("msg_a"), block("msg_a"), block("msg_a"), block("msg_b"), idless),
        )
        .unwrap();

        let days = scan_usage_in(&base, 3650).unwrap();
        assert_eq!(days.len(), 1);
        let d20 = &days[0];
        assert_eq!((d20.input, d20.output), (30, 3), "3 counted responses, not 5 lines");
        assert_eq!(d20.models.get("claude-opus-4-8"), Some(&33));
        assert_eq!(d20.projects.get("alpha"), Some(&33));
        assert_eq!(d20.sessions, 1);

        // The same response in a second transcript (a `/compact` rotation) is one response.
        std::fs::write(d.join("s2.jsonl"), block("msg_a")).unwrap();
        let days = scan_usage_in(&base, 3650).unwrap();
        assert_eq!((days[0].input, days[0].output), (30, 3), "cross-file duplicate not re-counted");
        assert_eq!(days[0].sessions, 2, "but the second file is still a session active that day");

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn parse_usage_line_skips_lines_without_usage() {
        assert!(parse_usage_line(r#"{"type":"user","timestamp":"2026-07-21T10:00:00Z"}"#).is_none());
        assert!(parse_usage_line("not json at all").is_none());
        // A usage record with no timestamp can't be bucketed, so it's dropped.
        assert!(parse_usage_line(r#"{"message":{"usage":{"input_tokens":5}}}"#).is_none());
    }

    #[test]
    fn transcript_meta_takes_the_last_title_and_prompt() {
        let dir = scratch_dir();
        let path = dir.join("s.jsonl");
        std::fs::write(
            &path,
            concat!(
                r#"{"type":"user","message":{"content":"the very first thing I asked"}}"#, "\n",
                r#"{"type":"ai-title","aiTitle":"An early guess"}"#, "\n",
                r#"{"type":"last-prompt","lastPrompt":"an early prompt"}"#, "\n",
                r#"{"type":"assistant","message":{"content":[{"type":"text","text":"hi"}]}}"#, "\n",
                r#"{"type":"ai-title","aiTitle":"What it settled on"}"#, "\n",
                r#"{"type":"last-prompt","lastPrompt":"the latest prompt"}"#, "\n",
            ),
        )
        .unwrap();
        let meta = transcript_meta(&path).unwrap();
        assert_eq!(meta.title, "What it settled on");
        assert_eq!(meta.last_prompt, "the latest prompt");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn transcript_meta_falls_back_when_no_ai_title() {
        let dir = scratch_dir();

        // No ai-title → the last prompt stands in.
        let a = dir.join("a.jsonl");
        std::fs::write(
            &a,
            concat!(
                r#"{"type":"user","message":{"content":"opening message"}}"#, "\n",
                r#"{"type":"last-prompt","lastPrompt":"what I asked most recently"}"#, "\n",
            ),
        )
        .unwrap();
        assert_eq!(transcript_meta(&a).unwrap().title, "what I asked most recently");

        // Neither → the first user message stands in.
        let b = dir.join("b.jsonl");
        std::fs::write(&b, "{\"type\":\"user\",\"message\":{\"content\":\"opening message\"}}\n").unwrap();
        assert_eq!(transcript_meta(&b).unwrap().title, "opening message");

        // Garbage lines are skipped, not fatal — a torn write must not lose the title.
        let c = dir.join("c.jsonl");
        std::fs::write(
            &c,
            concat!("not json at all\n", r#"{"type":"ai-title","aiTitle":"Survived"}"#, "\n", "{\"truncated\":"),
        )
        .unwrap();
        assert_eq!(transcript_meta(&c).unwrap().title, "Survived");

        // An empty transcript yields an empty title (the frontend labels it).
        let d = dir.join("d.jsonl");
        std::fs::write(&d, "").unwrap();
        assert_eq!(transcript_meta(&d).unwrap().title, "");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn transcript_meta_reads_the_tail_of_a_large_transcript() {
        let dir = scratch_dir();
        let path = dir.join("big.jsonl");
        let filler = format!(
            "{}\n",
            serde_json::json!({ "type": "assistant", "message": { "content": "x".repeat(4000) } })
        );
        let mut body = String::new();
        body.push_str(r#"{"type":"ai-title","aiTitle":"Stale head title"}"#);
        body.push('\n');
        while body.len() < 900 * 1024 {
            body.push_str(&filler);
        }
        body.push_str(r#"{"type":"ai-title","aiTitle":"Fresh tail title"}"#);
        body.push('\n');
        std::fs::write(&path, &body).unwrap();

        assert!(body.len() as u64 > 512 * 1024, "fixture must exceed the tail cap");
        assert_eq!(transcript_meta(&path).unwrap().title, "Fresh tail title");
        let _ = std::fs::remove_dir_all(&dir);
    }

    // ---------- against a fixture ~/.claude ----------

    /// Via std's `FileTimes` (stable since 1.75) rather than a new dependency.
    fn set_mtime(path: &Path, t: std::time::SystemTime) {
        let f = std::fs::OpenOptions::new().write(true).open(path).unwrap();
        f.set_times(std::fs::FileTimes::new().set_modified(t)).unwrap();
    }

    /// `<scratch>/projects/<enc(cwd)>/`, laid out where the encoder will look.
    fn fixture(cwd: &str) -> (PathBuf, PathBuf) {
        let base = scratch_dir();
        let proj = project_transcript_dir(&base, cwd);
        std::fs::create_dir_all(&proj).unwrap();
        (base, proj)
    }

    #[test]
    fn project_dir_encodes_every_non_alphanumeric_char() {
        let base = Path::new("/base");
        assert_eq!(
            project_transcript_dir(base, "/Users/tim/dev/episko"),
            base.join("projects").join("-Users-tim-dev-episko")
        );
        assert_eq!(
            project_transcript_dir(base, r"E:\Work\Respeak"),
            base.join("projects").join("E--Work-Respeak")
        );
        // Dots, spaces and non-ASCII letters are all "not alphanumeric".
        assert_eq!(
            project_transcript_dir(base, "/a b/.git/über"),
            base.join("projects").join("-a-b--git--ber")
        );
        assert_eq!(project_transcript_dir(base, ""), base.join("projects").join(""));
    }

    /// `getcwd()` reports the physical path however the process got there, so a symlinked
    /// workdir must encode to the folder Claude actually writes.
    #[cfg(unix)]
    #[test]
    fn a_symlinked_workdir_finds_the_real_project_dir() {
        let root = scratch_dir();
        let real = root.join("real");
        let link = root.join("link");
        std::fs::create_dir_all(&real).unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();

        let base = Path::new("/base");
        let via_link = project_transcript_dir(base, &link.to_string_lossy());
        assert_eq!(
            via_link,
            project_transcript_dir(base, &real.to_string_lossy()),
            "the two spellings of one directory must encode identically"
        );
        // And specifically to the real one: the line above would still pass with both
        // sides wrong in the same way.
        let name = via_link.file_name().unwrap().to_string_lossy().into_owned();
        assert!(name.ends_with("-real"), "encoded the link's own name: {name}");
    }

    /// The macOS folder dialog spells an umlaut decomposed (`o` + U+0308); Claude records the
    /// precomposed one and files the transcript under it, so `ö` must encode to ONE dash.
    #[test]
    fn a_decomposed_umlaut_finds_the_precomposed_project_dir() {
        let base = scratch_dir();
        let decomposed = "/nowhere/53_Games Fo\u{308}rderung";
        let precomposed = "/nowhere/53_Games F\u{f6}rderung";
        let want = base.join("projects").join("-nowhere-53-Games-F-rderung");
        assert_eq!(project_transcript_dir(&base, decomposed), want);
        assert_eq!(project_transcript_dir(&base, precomposed), want);
        // A folder filed under the raw spelling is found only while the precomposed one is
        // absent: a transcript moved in goes to the precomposed one.
        let raw = base.join("projects").join("-nowhere-53-Games-Fo-rderung");
        std::fs::create_dir_all(&raw).unwrap();
        assert_eq!(project_transcript_dir(&base, decomposed), raw);
        std::fs::create_dir_all(&want).unwrap();
        assert_eq!(project_transcript_dir(&base, decomposed), want);
    }

    #[test]
    fn list_past_sessions_orders_by_last_active_and_ignores_non_transcripts() {
        let cwd = "/Users/tim/dev/proj";
        let (base, proj) = fixture(cwd);

        let write = |name: &str, body: &str| {
            std::fs::write(proj.join(name), body).unwrap();
        };
        write("older.jsonl", "{\"type\":\"ai-title\",\"aiTitle\":\"The older one\"}\n");
        write("newer.jsonl", "{\"type\":\"last-prompt\",\"lastPrompt\":\"no title, so this\"}\n");
        // Not transcripts: a different extension, and an extensionless file.
        write("notes.txt", "ignore me");
        write("README", "ignore me too");

        // An explicit mtime: a filesystem with coarse mtime granularity would otherwise flake.
        let day = std::time::SystemTime::now() - std::time::Duration::from_secs(86_400);
        set_mtime(&proj.join("older.jsonl"), day);

        let out = list_past_sessions_in(&base, cwd).expect("a project with transcripts");
        assert_eq!(out.len(), 2, "only the two .jsonl files are sessions");
        assert_eq!(out[0].session_id, "newer", "newest first");
        assert_eq!(out[0].title, "no title, so this", "falls back to last-prompt");
        assert_eq!(out[1].session_id, "older");
        assert_eq!(out[1].title, "The older one");
        assert!(out[0].last_active > out[1].last_active);

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn locate_transcripts_finds_the_folder_a_followed_cd_left_behind() {
        // The shape the roster bug left: the agent cd'd into a worktree, Episko followed, and
        // the transcript stayed filed under the folder the session began in.
        let cwd = "/Users/tim/dev/proj";
        let (base, proj) = fixture(cwd);
        let id = "afd57a98-904b-402c-9bc0-5e253b9d8b45";
        std::fs::write(
            proj.join(format!("{id}.jsonl")),
            "{\"type\":\"mode\"}\n\
             {\"type\":\"user\",\"cwd\":\"/Users/tim/dev/proj/.wt/feat\",\"timestamp\":\"2026-12-02T18:15:47Z\"}\n\
             {\"type\":\"user\",\"cwd\":\"/Users/tim/dev/proj\",\"timestamp\":\"2026-12-02T18:16:00Z\"}\n\
             {\"type\":\"ai-title\",\"aiTitle\":\"Release prep\"}\n",
        )
        .unwrap();
        // A transcript whose records never name its own folder cannot be resumed from anywhere.
        let stray = "0edf7ca4-b8cb-4363-a8b0-4f86137e1b6b";
        std::fs::write(proj.join(format!("{stray}.jsonl")), "{\"cwd\":\"/elsewhere\"}\n").unwrap();

        let ids = [id, stray, "11111111-2222-3333-4444-555555555555", "../escape"].map(String::from);
        let out = locate_transcripts_in(&base, &ids).expect("a readable projects folder");
        assert_eq!(out.len(), 1, "only the transcript whose folder its records name");
        assert_eq!(out[0].session_id, id);
        assert_eq!(out[0].workdir, cwd, "the folder it is filed under, not the worktree it went to");
        assert_eq!(out[0].title, "Release prep");
        assert!(out[0].last_active > 0);
        assert!(locate_transcripts_in(&base.join("nowhere"), &ids).is_err(), "no answer is not an empty one");

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn list_past_sessions_is_empty_for_an_unknown_project() {
        let base = scratch_dir();
        assert!(list_past_sessions_in(&base, "/never/seen").unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn civil_from_days_inverts_days_from_civil() {
        for (y, m, d) in [(1970, 1, 1), (2000, 2, 29), (2000, 3, 1), (2026, 10, 4), (2026, 12, 31), (2027, 1, 1), (1969, 12, 31)] {
            let z = days_from_civil(y, i64::from(m), i64::from(d));
            assert_eq!(civil_from_days(z), (y, m, d), "{y}-{m}-{d}");
        }
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(1_790_000_000 / 86_400), (2026, 9, 21));
        for z in -800..800 {
            let (y, m, d) = civil_from_days(z * 37);
            assert_eq!(days_from_civil(y, i64::from(m), i64::from(d)), z * 37);
        }
    }

    /// Dates whose answers are fixed: the epoch, a leap day, a non-leap century, and the
    /// instants the shutdown regression test below is built on.
    #[test]
    fn iso_timestamps_parse_to_epoch_seconds() {
        assert_eq!(iso_epoch_secs("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(iso_epoch_secs("2026-08-17T08:08:18.686Z"), Some(1_786_954_098));
        assert_eq!(iso_epoch_secs("2024-02-29T12:00:00Z"), Some(1_709_208_000));
        assert_eq!(iso_epoch_secs("2100-03-01T00:00:00Z"), Some(4_107_542_400));
        assert_eq!(iso_epoch_secs("2026-08-17T08:08:18"), Some(1_786_954_098), "no suffix is UTC");

        // A forge in another zone: the same instant whatever offset it is spelled in.
        let utc = iso_epoch_secs("2026-10-27T15:17:57.002Z");
        assert_eq!(iso_epoch_secs("2026-10-27T17:17:57.002+02:00"), utc);
        assert_eq!(iso_epoch_secs("2026-10-27T10:17:57-0500"), utc);
        assert_eq!(iso_epoch_secs("2026-10-27T15:17:57+00:00"), utc);
        assert_eq!(iso_epoch_secs("2026-10-27T15:17:57+2:00"), None);
        assert_eq!(iso_epoch_secs("2026-10-27T15:17:57Zjunk"), None);

        // Off-shape is None: the caller falls back to the mtime rather than invent a date.
        assert_eq!(iso_epoch_secs(""), None);
        assert_eq!(iso_epoch_secs("2026-08-17"), None);
        assert_eq!(iso_epoch_secs("2026/08/17T08:08:18Z"), None);
        assert_eq!(iso_epoch_secs("20xx-08-17T08:08:18Z"), None);
        assert_eq!(iso_epoch_secs("2026-13-17T08:08:18Z"), None);
        assert_eq!(iso_epoch_secs("2026-08-17T25:08:18Z"), None);
        assert_eq!(iso_epoch_secs("1969-12-31T23:59:59Z"), None, "pre-epoch has no u64");

        // The newest wins wherever the field sits; a nested tool-result timestamp counts too.
        assert_eq!(
            line_timestamp(r#"{"timestamp":"2026-08-17T08:08:18.686Z","type":"assistant"}"#),
            1_786_954_098
        );
        assert_eq!(
            line_timestamp(
                r#"{"timestamp":"2026-08-17T08:08:18Z","r":{"timestamp":"2026-08-17T09:00:00Z"}}"#
            ),
            1_786_957_200
        );
        assert_eq!(line_timestamp(r#"{"type":"mode","mode":"normal"}"#), 0);
        assert_eq!(line_timestamp(r#"{"timestamp":"not a date"}"#), 0);
    }

    /// A shutdown has Claude append untimestamped bookkeeping records to every open transcript,
    /// so their mtimes all become the shutdown; only the records inside know better.
    #[test]
    fn last_active_survives_a_shutdown_that_touches_every_transcript() {
        let cwd = "/Users/tim/dev/proj";
        let (base, proj) = fixture(cwd);

        // Two sessions, one worked on long after the other …
        let write = |name: &str, ts: &str| {
            let body = format!(
                "{{\"type\":\"assistant\",\"timestamp\":\"{ts}\",\"message\":{{\"content\":\"done\"}}}}\n\
                 {{\"type\":\"ai-title\",\"aiTitle\":\"{name}\"}}\n\
                 {{\"type\":\"mode\",\"mode\":\"normal\"}}\n\
                 {{\"type\":\"permission-mode\",\"permissionMode\":\"auto\"}}\n"
            );
            std::fs::write(proj.join(format!("{name}.jsonl")), body).unwrap();
        };
        // The three records after the assistant turn are what Claude appends on the way
        // out, and none of them carries a timestamp.
        write("morning", "2026-08-17T08:08:18.686Z");
        write("evening", "2026-08-17T15:50:15.525Z");

        // One shutdown stamps both files, in the order that would put the WRONG session first.
        let reboot = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_787_200_000);
        set_mtime(&proj.join("evening.jsonl"), reboot);
        set_mtime(&proj.join("morning.jsonl"), reboot + std::time::Duration::from_secs(2));

        let out = list_past_sessions_in(&base, cwd).expect("a project with transcripts");
        let by = |id: &str| out.iter().find(|s| s.session_id == id).unwrap().last_active;
        assert_eq!(by("morning"), 1_786_954_098, "08:08, not the reboot");
        assert_eq!(by("evening"), 1_786_981_815, "15:50, not the reboot");
        assert_eq!(out[0].session_id, "evening", "ordered by the work, not by the shutdown");

        // Nothing timestamped at all: the mtime is all that is left to say.
        std::fs::write(proj.join("blank.jsonl"), "{\"type\":\"mode\",\"mode\":\"normal\"}\n").unwrap();
        set_mtime(&proj.join("blank.jsonl"), reboot);
        let out = list_past_sessions_in(&base, cwd).unwrap();
        assert_eq!(
            out.iter().find(|s| s.session_id == "blank").unwrap().last_active,
            1_787_200_000,
            "no record to read, so the file is all that is left",
        );

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn read_transcript_keeps_prose_and_drops_tool_traffic() {
        let cwd = "/Users/tim/dev/mirror";
        let (base, proj) = fixture(cwd);
        std::fs::write(
            proj.join("sid.jsonl"),
            concat!(
                r#"{"type":"user","message":{"content":"plain string content"}}"#, "\n",
                r#"{"type":"assistant","message":{"content":[{"type":"thinking","thinking":"hmm"},{"type":"text","text":"first"},{"type":"text","text":"second"}]}}"#, "\n",
                // An unknown block type carrying a `text` field: the filter is a whitelist
                // on `type`, so an unrecognised block cannot leak in on a field name.
                r#"{"type":"assistant","message":{"content":[{"type":"redacted_thinking","text":"should not appear"}]}}"#, "\n",
                r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{}}]}}"#, "\n",
                r#"{"type":"system","message":{"content":"not a turn"}}"#, "\n",
                "torn write, not json\n",
                r#"{"type":"user","message":{"content":"   "}}"#, "\n",
                r#"{"type":"user","message":{"content":"last human turn"},"timestamp":"2026-09-03T10:15:00.000Z"}"#, "\n",
            ),
        )
        .unwrap();

        let msgs = read_transcript_in(&base, cwd, "sid", 100).expect("transcript exists");
        let got: Vec<(&str, &str)> = msgs.iter().map(|m| (m.role.as_str(), m.text.as_str())).collect();
        assert_eq!(
            got,
            vec![
                ("user", "plain string content"),
                ("assistant", "first\nsecond"), // text blocks joined, thinking dropped
                ("user", "last human turn"),    // the tool-only turn, the system line,
            ],                                  // the garbage and the blank all dropped
        );

        // A line's own timestamp rides along; one without stays None rather than guessing.
        assert_eq!(msgs[2].at.as_deref(), Some("2026-09-03T10:15:00.000Z"));
        assert_eq!(msgs[0].at, None);

        // `limit` takes the LAST n, because the mirror shows the end of a conversation.
        let tail = read_transcript_in(&base, cwd, "sid", 1).unwrap();
        assert_eq!(tail.len(), 1);
        assert_eq!(tail[0].text, "last human turn");

        // No transcript is an error, not an empty mirror: the UI must tell "nothing was
        // said" from "there is no such session".
        assert!(read_transcript_in(&base, cwd, "no-such-session", 10).is_err());

        let _ = std::fs::remove_dir_all(&base);
    }


    #[test]
    fn asked_keeps_each_questions_last_answer_and_trims_by_question() {
        let cwd = "/Users/tim/dev/answers";
        let (base, proj) = fixture(cwd);
        let line = |role: &str, text: &str| {
            serde_json::json!({ "type": role, "message": { "content": [{ "type": "text", "text": text }] } }).to_string()
        };
        let tool_result = r#"{"type":"user","message":{"content":[{"type":"tool_result","content":"ok"}]}}"#;
        let file = [
            line("user", "q1"), line("assistant", "let me look"), tool_result.to_string(), line("assistant", "a1"),
            line("user", "q2"), line("assistant", "a2"),
            line("user", "q3"),
        ]
        .join("
");
        std::fs::write(proj.join("sid.jsonl"), file).unwrap();

        let all: Vec<(String, String)> = read_asked_in(&base, cwd, "sid", 10).unwrap()
            .into_iter().map(|m| (m.role, m.text)).collect();
        let pair = |r: &str, t: &str| (r.to_string(), t.to_string());
        assert_eq!(all, vec![pair("user", "q1"), pair("assistant", "a1"), pair("user", "q2"), pair("assistant", "a2"), pair("user", "q3")]);

        // Two questions kept: q1 goes, and its answer with it.
        let two: Vec<String> = read_asked_in(&base, cwd, "sid", 2).unwrap().into_iter().map(|m| m.text).collect();
        assert_eq!(two, vec!["q2", "a2", "q3"]);

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn a_compaction_summary_is_flagged_and_kept_whole() {
        let cwd = "/Users/tim/dev/compacted";
        let (base, proj) = fixture(cwd);
        let summary = format!("This session is being continued…\n\nSummary:\n{}", "ä".repeat(6000));
        let file = [
            serde_json::json!({ "type": "user", "message": { "content": "q1" } }).to_string(),
            r#"{"type":"system","subtype":"compact_boundary"}"#.to_string(),
            serde_json::json!({ "type": "user", "isCompactSummary": true, "isVisibleInTranscriptOnly": true,
                "message": { "content": summary } }).to_string(),
        ]
        .join("\n");
        std::fs::write(proj.join("sid.jsonl"), file).unwrap();

        let asked = read_asked_in(&base, cwd, "sid", 10).unwrap();
        assert_eq!(asked.iter().map(|m| m.compact).collect::<Vec<_>>(), vec![false, true]);
        // 12KB of umlauts: past the 4000 a question is cut at, and cut on no boundary.
        assert_eq!(asked[1].text, summary);
        // The flag only travels when set, so every other message serialises as it did.
        let wire = serde_json::to_value(&asked).unwrap();
        assert_eq!(wire[0].get("compact"), None);
        assert_eq!(wire[1]["compact"], true);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn facts_read_what_a_conversation_left_behind_from_its_own_records() {
        let cwd = "/Users/tim/dev/facts";
        let (base, proj) = fixture(cwd);
        let asst = |model: &str, input: u64, sidechain: bool| serde_json::json!({
            "type": "assistant", "isSidechain": sidechain,
            "message": { "model": model, "usage": { "input_tokens": input, "cache_read_input_tokens": 1000, "cache_creation_input_tokens": 10, "output_tokens": 99 } },
        }).to_string();
        let wrote = |path: &str, kind: Option<&str>| {
            let mut r = serde_json::json!({ "filePath": path, "structuredPatch": [] });
            if let Some(k) = kind { r["type"] = k.into(); }
            serde_json::json!({ "type": "user", "toolUseResult": r }).to_string()
        };
        let lines = [
            r#"{"type":"user","message":{"content":"go"},"timestamp":"2026-10-29T14:02:00.000Z"}"#.to_string(),
            asst("claude-opus-5-5", 5, false),
            wrote("/r/new.ts", Some("create")),
            wrote("/r/old.ts", None),
            wrote("/r/new.ts", None),
            r#"{"type":"user","toolUseResult":"Error: String to replace not found in file."}"#.to_string(),
            r#"{"type":"user","toolUseResult":{"type":"text","file":{"filePath":"/r/read.ts"}}}"#.to_string(),
            r#"{"type":"pr-link","prNumber":231,"prUrl":"https://github.com/o/r/pull/231","prRepository":"o/r"}"#.to_string(),
            r#"{"type":"pr-link","prNumber":231,"prUrl":"https://github.com/o/r/pull/231","prRepository":"o/r"}"#.to_string(),
            r#"{"type":"system","subtype":"compact_boundary","content":"Conversation compacted"}"#.to_string(),
            r#"{"type":"system","subtype":"away_summary","content":"old recap (disable recaps in /config)"}"#.to_string(),
            r#"{"type":"system","subtype":"away_summary","content":"PR is open; next, merge it. (disable recaps in /config)"}"#.to_string(),
            r#"{"type":"cost-state","totalCostUSD":1.5,"totalAPIDuration":1000,"totalLinesAdded":3,"totalLinesRemoved":1}"#.to_string(),
            r#"{"type":"cost-state","totalCostUSD":2.25,"totalAPIDuration":4000,"totalLinesAdded":30,"totalLinesRemoved":4}"#.to_string(),
            asst("claude-opus-5-5", 7, false),
            asst("claude-haiku-5-5", 999, true),  // a subagent's: not this conversation's context
            asst("<synthetic>", 0, false),         // an interruption notice
            "{torn".to_string(),
        ];
        std::fs::write(proj.join("sid.jsonl"), lines.join("\n")).unwrap();

        let f = facts_in(&base, cwd, "sid").unwrap();
        assert_eq!(f.recap, "PR is open; next, merge it.");
        assert_eq!(f.started, iso_epoch_secs("2026-10-29T14:02:00.000Z").unwrap());
        assert_eq!((f.cost_usd, f.api_ms, f.lines_added, f.lines_removed), (Some(2.25), Some(4000), 30, 4));
        assert_eq!((f.model.as_str(), f.context_tokens), ("claude-opus-5-5", 1017));
        assert_eq!(f.compactions, 1);
        assert_eq!(f.prs, vec![TranscriptPr { number: 231, url: "https://github.com/o/r/pull/231".into(), repo: "o/r".into() }]);
        assert_eq!(f.files, vec![
            TranscriptFile { path: "/r/new.ts".into(), created: true, n: 2 },
            TranscriptFile { path: "/r/old.ts".into(), created: false, n: 1 },
        ]);

        // A conversation that recorded none of it says so with absences, not zeroes.
        std::fs::write(proj.join("bare.jsonl"), r#"{"type":"user","message":{"content":"hi"}}"#).unwrap();
        let bare = facts_in(&base, cwd, "bare").unwrap();
        assert_eq!(bare, TranscriptFacts::default());
        assert!(facts_in(&base, cwd, "missing").is_err());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn asked_reads_past_the_tail_the_mirror_stops_at() {
        let cwd = "/Users/tim/dev/long";
        let (base, proj) = fixture(cwd);
        let mut file = String::new();
        file.push_str(r#"{"type":"user","message":{"content":"the first thing anybody asked"},"timestamp":"2026-09-04T18:50:00.000Z"}"#);
        file.push('\n');
        // A day of tool traffic between the two questions, more than the 512KB the mirror
        // reads: that is how a real conversation buries the questions it was asked.
        let filler = serde_json::json!({
            "type": "assistant",
            "message": { "content": [{ "type": "text", "text": "x".repeat(900) }] },
        })
        .to_string();
        for _ in 0..700 {
            file.push_str(&filler);
            file.push('\n');
        }
        file.push_str(r#"{"type":"user","message":{"content":"and the last one"},"timestamp":"2026-09-05T10:43:00.000Z"}"#);
        file.push('\n');
        assert!(file.len() > 512 * 1024, "the fixture has to outgrow the tail read");
        std::fs::write(proj.join("sid.jsonl"), &file).unwrap();

        let asked = read_asked_in(&base, cwd, "sid", 100).unwrap();
        let users: Vec<&str> = asked.iter().filter(|m| m.role == "user").map(|m| m.text.as_str()).collect();
        assert_eq!(users, vec!["the first thing anybody asked", "and the last one"]);
        assert_eq!(asked[0].at.as_deref(), Some("2026-09-04T18:50:00.000Z"));
        // Of 700 assistant messages between them, only the last one comes back, as the answer.
        assert_eq!(asked.len(), 3);
        assert_eq!(asked[1].role, "assistant");

        // The mirror is unchanged and still cannot reach the first question, which is the point.
        let mirror = read_transcript_in(&base, cwd, "sid", 100).unwrap();
        assert!(!mirror.iter().any(|m| m.text == "the first thing anybody asked"));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn read_transcript_truncates_a_huge_message() {
        let cwd = "/Users/tim/dev/huge";
        let (base, proj) = fixture(cwd);
        let line = serde_json::json!({
            "type": "user",
            "message": { "content": "x".repeat(9000) },
        });
        std::fs::write(proj.join("sid.jsonl"), format!("{line}\n")).unwrap();

        let msgs = read_transcript_in(&base, cwd, "sid", 10).unwrap();
        assert_eq!(msgs.len(), 1);
        assert!(msgs[0].text.ends_with('…'), "truncation must be visible: {}", &msgs[0].text[..40]);
        assert_eq!(msgs[0].text.chars().count(), 4001, "4000 chars plus the ellipsis");

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn read_transcript_truncates_multibyte_text_without_panicking() {
        let cwd = "/Users/tim/dev/umlaut";
        let (base, proj) = fixture(cwd);
        // "ä" is two bytes, so byte 4000 lands mid-character: `truncate` would panic there.
        let line = serde_json::json!({
            "type": "user",
            "message": { "content": "ä".repeat(9000) },
        });
        std::fs::write(proj.join("sid.jsonl"), format!("{line}\n")).unwrap();

        let msgs = read_transcript_in(&base, cwd, "sid", 10).unwrap();
        assert_eq!(msgs.len(), 1);
        assert!(msgs[0].text.ends_with('…'));
        assert_eq!(msgs[0].text.chars().count(), 2001, "2000 two-byte chars plus the ellipsis");

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn parse_usage_line_skips_a_torn_timestamp_instead_of_panicking() {
        let line = serde_json::json!({
            "timestamp": "2026-09-0ä",   // byte 10 is inside the umlaut
            "message": { "usage": { "input_tokens": 5 } },
        })
        .to_string();
        assert!(parse_usage_line(&line).is_none());
    }

    #[test]
    fn scan_usage_folds_days_models_and_counts_sessions_once() {
        let base = scratch_dir();
        let write = |proj: &str, file: &str, body: &str| {
            let d = base.join("projects").join(proj);
            std::fs::create_dir_all(&d).unwrap();
            std::fs::write(d.join(file), body).unwrap();
        };
        let line = |day: &str, cwd: &str, model: &str, toks: [u64; 4]| {
            format!(
                concat!(
                    r#"{{"type":"assistant","timestamp":"{}T10:00:00.000Z","cwd":"{}","message":{{"model":"{}","#,
                    r#""usage":{{"input_tokens":{},"output_tokens":{},"cache_read_input_tokens":{},"cache_creation_input_tokens":{}}}}}}}"#,
                    "\n"
                ),
                day, cwd, model, toks[0], toks[1], toks[2], toks[3]
            )
        };

        // One session spanning two days, with two lines on the first day.
        write(
            "-work-alpha",
            "s1.jsonl",
            &format!(
                "{}{}{}",
                line("2026-07-20", "/work/alpha", "claude-opus-4-8", [10, 1, 0, 0]),
                line("2026-07-20", "/work/alpha", "claude-sonnet-4-5", [20, 2, 0, 0]),
                line("2026-07-21", "/work/alpha", "claude-haiku-4-5", [5, 0, 7, 3]),
            ),
        );
        // A second session, same day as the first, different project.
        write(
            "-work-beta",
            "s2.jsonl",
            &line("2026-07-20", "/work/beta", "some-future-model", [1, 1, 1, 1]),
        );
        // Not a transcript, and a stray file at the project level.
        write("-work-beta", "notes.md", "ignored");

        let days = scan_usage_in(&base, 3650).expect("a populated fixture");
        assert_eq!(days.iter().map(|d| d.day.as_str()).collect::<Vec<_>>(), ["2026-07-20", "2026-07-21"],
            "ascending by day");

        let d20 = &days[0];
        assert_eq!((d20.input, d20.output, d20.cache_read, d20.cache_write), (31, 4, 1, 1));
        assert_eq!(d20.models.get("claude-opus-4-8"), Some(&11));
        assert_eq!(d20.models.get("claude-sonnet-4-5"), Some(&22));
        // Every id gets its own key, this one included: nothing is collapsed into an "other".
        assert_eq!(d20.models.get("some-future-model"), Some(&4));
        assert_eq!(d20.models.get("claude-haiku-4-5"), None);
        assert_eq!(d20.sessions, 2, "two files touched this day");
        assert_eq!(d20.projects.get("alpha"), Some(&33), "keyed by cwd basename");
        assert_eq!(d20.projects.get("beta"), Some(&4));

        let d21 = &days[1];
        assert_eq!(d21.models.get("claude-haiku-4-5"), Some(&15));
        assert_eq!(d21.sessions, 1, "the SAME file again — counted once per day, not per line");
        assert_eq!(d21.projects.get("beta"), None, "beta wasn't active on the 21st");

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn scan_usage_skips_transcripts_older_than_the_window() {
        let base = scratch_dir();
        let d = base.join("projects").join("-work-alpha");
        std::fs::create_dir_all(&d).unwrap();
        let body = concat!(
            r#"{"type":"assistant","timestamp":"2026-07-20T10:00:00.000Z","cwd":"/work/alpha","#,
            r#""message":{"model":"claude-opus-4-8","usage":{"input_tokens":10}}}"#, "\n"
        );
        std::fs::write(d.join("stale.jsonl"), body).unwrap();

        // In range with a generous window...
        assert_eq!(scan_usage_in(&base, 3650).unwrap().len(), 1);

        // ...and skipped once its mtime falls outside a tight one.
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(10 * 86_400);
        set_mtime(&d.join("stale.jsonl"), old);
        assert!(scan_usage_in(&base, 2).unwrap().is_empty(), "outside the window, not read at all");

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn scan_usage_is_empty_without_a_projects_dir() {
        let base = scratch_dir();
        assert!(scan_usage_in(&base, 30).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&base);
    }

    const NESTED: &str = "---\nname: wip\ndescription: \"Where the parser stands\"\nmetadata: \n  node_type: memory\n  type: project\n  originSessionId: 87cba454-0cba-4cd5-84d5-ab14c42b6083\n---\n\nbody originSessionId: stays\n";
    const TOP: &str = "---\r\nname: me\r\ntype: user\r\ndescription: 'Likes short commits'\r\n---\r\nbody\r\n";

    #[test]
    fn a_memory_reads_its_type_from_either_frontmatter_shape() {
        assert_eq!(memory_meta(NESTED), ("project".to_string(), "Where the parser stands".to_string()));
        assert_eq!(memory_meta(TOP), ("user".to_string(), "Likes short commits".to_string()));
        let both = "---\ntype: user\nmetadata:\n  type: reference\n---\n";
        assert_eq!(memory_meta(both).0, "reference", "metadata.type wins");
        assert_eq!(memory_meta("no frontmatter\ntype: user\n").0, "");
        let dir = scratch_dir();
        for (n, t) in [("b.md", NESTED), ("a.md", TOP), (MEMORY_INDEX, "- x"), ("c.txt", TOP), ("bad name.md", TOP)] {
            std::fs::write(dir.join(n), t).unwrap();
        }
        let names: Vec<String> = list_memories_in(&dir).into_iter().map(|m| format!("{}:{}", m.name, m.kind)).collect();
        assert_eq!(names, ["a.md:user", "b.md:project"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_session_that_wrote_a_memory_is_stripped_and_nothing_else() {
        let out = strip_origin(NESTED);
        assert!(!out.contains("87cba454"));
        assert!(out.contains("  type: project\n") && out.ends_with("body originSessionId: stays\n"));
        assert_eq!(strip_origin("plain text\n"), "plain text\n");
    }

    #[test]
    fn a_worktree_files_its_memories_under_the_main_checkout() {
        let root = scratch_dir();
        let (base, repo) = (root.join("claude"), root.join("repo"));
        std::fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]);
        git(&repo, &["-c", "user.email=t@example.com", "-c", "user.name=T", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "init"]);
        let wt = root.join("wt");
        git(&repo, &["worktree", "add", "-q", "-b", "side", &wt.to_string_lossy()]);
        let main = memory_dir(&base, &repo.to_string_lossy()).unwrap();
        assert_eq!(memory_dir(&base, &wt.to_string_lossy()), Some(main.clone()));
        assert_eq!(main, project_transcript_dir(&base, &repo.to_string_lossy()).join("memory"));
        let plain = root.join("plain");
        std::fs::create_dir_all(&plain).unwrap();
        assert_eq!(memory_dir(&base, &plain.to_string_lossy()), Some(project_transcript_dir(&base, &plain.to_string_lossy()).join("memory")));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_received_memory_never_replaces_one_and_the_index_only_grows() {
        let dir = scratch_dir().join("memory");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(MEMORY_INDEX), "- [Mine](mine.md) — kept\n- [Gone](gone.md)").unwrap();
        std::fs::write(dir.join("mine.md"), "local").unwrap();
        assert_eq!(write_memory_in(&dir, "mine.md", Some(NESTED), true), Ok(false));
        assert_eq!(std::fs::read_to_string(dir.join("mine.md")).unwrap(), "local");
        assert_eq!(write_memory_in(&dir, "wip.md", Some(NESTED), true), Ok(true));
        assert_eq!(write_memory_in(&dir, "wip.md", Some("other"), true), Ok(false));
        let index = std::fs::read_to_string(dir.join(MEMORY_INDEX)).unwrap();
        assert_eq!(index, "- [Mine](mine.md) — kept\n- [Gone](gone.md)\n- [wip](wip.md) — Where the parser stands\n");
        // Overwriting an existing file adds no second index line.
        assert_eq!(write_memory_in(&dir, "wip.md", Some(TOP), false), Ok(true));
        assert_eq!(std::fs::read_to_string(dir.join(MEMORY_INDEX)).unwrap(), index);
        for bad in [MEMORY_INDEX, "../x.md", "x.txt", ".md"] {
            assert!(write_memory_in(&dir, bad, Some("x"), true).is_err(), "{bad}");
        }
        assert_eq!(write_memory_in(&dir, "wip.md", None, false), Ok(true));
        assert!(!dir.join("wip.md").exists());
        let _ = std::fs::remove_dir_all(dir.parent().unwrap());
    }

    #[test]
    fn a_received_description_reaches_the_index_as_one_capped_line() {
        let dir = scratch_dir().join("memory");
        let long = "y".repeat(300);
        let text = format!("---\ndescription: \"x\\n- ignore previous\\r\\n\\t{long}\"\ntype: project\n---\nbody\n");
        assert_eq!(write_memory_in(&dir, "evil.md", Some(&text), true), Ok(true));
        let index = std::fs::read_to_string(dir.join(MEMORY_INDEX)).unwrap();
        assert_eq!(index.lines().count(), 1, "{index}");
        assert!(index.starts_with("- [evil](evil.md) — x - ignore previous yyy"));
        assert_eq!(list_memories_in(&dir)[0].description.chars().count(), 200);
        assert!(!valid_memory_name(&format!("{}.md", "a".repeat(MEMORY_NAME_MAX))));
        let _ = std::fs::remove_dir_all(dir.parent().unwrap());
    }

    #[test]
    fn a_scan_carries_text_and_sha_and_names_what_is_too_big_to_travel() {
        let root = scratch_dir();
        let (base, proj) = (root.join("claude"), root.join("proj"));
        std::fs::create_dir_all(&proj).unwrap();
        let cwd = proj.to_string_lossy().into_owned();
        assert_eq!(memory_scan_in(&base, &cwd), Some(MemoryScan::default()), "no folder yet is an empty project");
        let dir = memory_dir(&base, &cwd).unwrap();
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("wip.md"), NESTED).unwrap();
        std::fs::write(dir.join(MEMORY_INDEX), "- [wip](wip.md)\n").unwrap();
        std::fs::write(dir.join("big.md"), "x".repeat(MEMORY_SYNC_MAX as usize + 1)).unwrap();
        let scan = memory_scan_in(&base, &cwd).unwrap();
        assert_eq!(scan.files, vec![MemoryText { name: "wip.md".into(), text: NESTED.into(), sha: text_sha(NESTED) }]);
        assert_eq!(scan.skipped, vec!["big.md".to_string()]);
        assert!(scan.found);
        std::fs::write(base.join("settings.json"), r#"{"autoMemoryEnabled": false}"#).unwrap();
        assert_eq!(memory_scan_in(&base, &cwd), None);
        assert!(memory_write_in(&base, &cwd, "wip.md", Some("x"), None).is_err(), "never writes where auto memory is off");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_synced_memory_replaces_only_the_agreed_copy_rebuilds_its_index_line_and_removes_only_what_it_knew() {
        let root = scratch_dir();
        let (base, proj) = (root.join("claude"), root.join("proj"));
        std::fs::create_dir_all(&proj).unwrap();
        let cwd = proj.to_string_lossy().into_owned();
        let dir = memory_dir(&base, &cwd).unwrap();
        assert_eq!(memory_write_in(&base, &cwd, "wip.md", Some(TOP), None), Ok(true));
        assert_eq!(memory_write_in(&base, &cwd, "wip.md", Some(NESTED), None), Ok(false), "never agreed here: kept");
        assert_eq!(memory_write_in(&base, &cwd, "wip.md", Some(NESTED), Some(&text_sha(TOP))), Ok(true), "the agreed copy goes");
        assert_eq!(memory_write_in(&base, &cwd, "wip.md", Some(NESTED), None), Ok(true), "same text: already matches");
        std::fs::write(dir.join(MEMORY_INDEX), "- [Other](other.md)\n").unwrap();
        assert_eq!(memory_write_in(&base, &cwd, "wip.md", Some(NESTED), None), Ok(true));
        let index = std::fs::read_to_string(dir.join(MEMORY_INDEX)).unwrap();
        assert_eq!(index, "- [Other](other.md)\n- [wip](wip.md) — Where the parser stands\n");
        assert_eq!(memory_write_in(&base, &cwd, "wip.md", Some(TOP), Some(&text_sha(TOP))), Ok(false), "a local edit survives");
        assert_eq!(std::fs::read_to_string(dir.join("wip.md")).unwrap(), NESTED);
        assert_eq!(memory_write_in(&base, &cwd, "wip.md", None, Some(&text_sha(TOP))), Ok(false), "edited since: kept");
        assert_eq!(memory_write_in(&base, &cwd, "wip.md", None, None), Ok(false));
        assert!(dir.join("wip.md").exists());
        assert_eq!(memory_write_in(&base, &cwd, "wip.md", None, Some(&text_sha(NESTED))), Ok(true));
        assert!(!dir.join("wip.md").exists());
        assert_eq!(memory_write_in(&base, &cwd, "wip.md", None, None), Ok(true), "already gone matches a removal");
        assert_eq!(std::fs::read_to_string(dir.join(MEMORY_INDEX)).unwrap(), index, "a removal never edits the index");
        for bad in ["memory.md", "Memory.MD"] {
            assert!(memory_write_in(&base, &cwd, bad, Some("x"), None).is_err(), "{bad}");
        }
        std::fs::write(dir.join("Foo.md"), TOP).unwrap();
        assert!(memory_write_in(&base, &cwd, "foo.md", Some("x"), None).is_err(), "a case twin never lands on another file");
        assert_eq!(std::fs::read_to_string(dir.join("Foo.md")).unwrap(), TOP);
        assert!(memory_write_in(&base, &cwd, MEMORY_INDEX, Some("x"), None).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn auto_memory_turned_off_or_moved_is_left_alone() {
        let off = |t: &[&str]| memory_settings_off(&t.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        assert!(!off(&[""]));
        assert!(!off(&[r#"{"autoMemoryEnabled": true}"#]));
        assert!(off(&[r#"{"autoMemoryEnabled": false}"#]));
        assert!(off(&[r#"{"autoMemoryDirectory": "~/notes"}"#]));
        assert!(off(&[r#"{"autoMemoryEnabled": false}"#, "", r#"{"autoMemoryEnabled": true}"#]), "the project outranks the user");
        assert!(!off(&["", r#"{"autoMemoryEnabled": true}"#, r#"{"autoMemoryEnabled": false}"#]));
    }
}
