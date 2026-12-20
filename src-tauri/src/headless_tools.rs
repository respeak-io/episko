//! `read_agent` on an API backend (docs/headless.md): Episko runs the tool loop itself, between
//! turns of an OpenAI- or Anthropic-format API, with four read-only tools confined to one folder.
//! A window under `LOOP_MIN` reads through ./headless_plan instead, which shares the jail.

use std::io::{BufRead as _, Read as _, Seek as _};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::headless::{Answer, ApiFormat, BackendSpec, Tier, Watch, STOPPED};
use crate::headless_api::{clip, json_in, schema_refused, wait, with_instruction, Conn, Sent, MAX_TOKENS, TOOL};
use crate::headless_window::{room, settle, Window, LOOP_MIN};

pub(crate) const MAX_TURNS: usize = 12;
pub(crate) const BUDGET: usize = 512 * 1024; // bytes of tool output one run may read
const READ_CAP: usize = 64 * 1024;
const LINES: usize = 400;
const LINES_MAX: usize = 2_000;
const LINE_MAX: usize = 500;
const HITS: usize = 100;
const FOUND: usize = 300;
const VISIT: usize = 50_000; // entries one walk looks at
const GREP_FILE_MAX: u64 = 1024 * 1024;
const GREP_TOTAL: u64 = 64 * 1024 * 1024; // bytes one grep scans
const FILE_MAX: u64 = 10 * 1024 * 1024; // read_file holds a whole line in memory
const SKIP_DIRS: [&str; 3] = ["node_modules", "target", ".git"];
const DEVICES: [&str; 4] = ["con", "prn", "aux", "nul"];

/// True once the person pressed Stop or the read's time ran out: a walk checks it at every entry.
pub(crate) type Halt<'a> = &'a dyn Fn() -> bool;

// ---------- the jail ----------

/// One project folder, canonical, that every tool path must stay inside after links are followed.
pub(crate) struct Jail {
    root: PathBuf,
}

/// Why a path is refused before anything on disk is touched: a network path (Windows would
/// authenticate to it), a drive-relative or verbatim prefix, a `:` (an NTFS stream), a device name.
fn shape_problem(p: &str) -> Option<String> {
    if p.contains('\0') || p.starts_with("\\\\") || p.starts_with("//") {
        return Some(format!("{p:?} is not a path in the project"));
    }
    let path = Path::new(p);
    for c in path.components() {
        match c {
            Component::Prefix(pre) if matches!(pre.kind(), std::path::Prefix::Disk(_)) && path.has_root() => {}
            Component::Prefix(_) => return Some(format!("{p:?} is not a path in the project")),
            Component::Normal(n) => {
                let n = n.to_string_lossy().to_lowercase();
                let stem = n.split('.').next().unwrap_or_default();
                let device = DEVICES.contains(&stem) || (stem.len() == 4 && (stem.starts_with("com") || stem.starts_with("lpt")) && stem.ends_with(|c: char| c.is_ascii_digit()));
                if n.contains(':') || device {
                    return Some(format!("{p:?} is not a file name Episko reads"));
                }
            }
            _ => {}
        }
    }
    None
}

/// A name that may hold a secret, lower-cased; never read, never listed, never entered.
fn secret(name: &str) -> bool {
    name.starts_with(".env")
        || [".ssh", ".gnupg", ".aws", ".docker", ".kube"].contains(&name)
        || [".env", ".tfvars"].iter().any(|x| name.ends_with(x))
        || [".pem", ".key", ".p12", ".pfx", ".jks", ".keystore"].iter().any(|x| name.ends_with(x))
        || ["id_rsa", "id_dsa", "id_ecdsa", "id_ed25519"].iter().any(|x| name.starts_with(x))
        || [".netrc", "_netrc", ".npmrc", ".pypirc", ".git-credentials", ".mcp.json", ".dockercfg"].contains(&name)
}

fn refused(rel: &Path) -> Option<&'static str> {
    let names: Vec<String> = rel.components().filter_map(|c| match c {
        Component::Normal(n) => Some(n.to_string_lossy().to_lowercase()),
        _ => None,
    }).collect();
    if names.iter().any(|n| n == ".git") {
        return Some("git's internals are not read");
    }
    if names.iter().any(|n| secret(n)) {
        return Some("it may hold a secret, so it is not read");
    }
    None
}

fn slash(rel: &Path) -> String {
    let s = rel.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/");
    if s.is_empty() { ".".into() } else { s }
}

/// Every link followed, in the plain spelling: a verbatim `\\?\` root would not parse `/` or `..`.
fn real(p: &Path) -> std::io::Result<PathBuf> {
    std::fs::canonicalize(p).map(|r| PathBuf::from(crate::platform::strip_verbatim(&r.to_string_lossy())))
}

impl Jail {
    pub(crate) fn new(dir: &str) -> Result<Jail, String> {
        let root = real(Path::new(dir)).map_err(|e| format!("cannot open {dir}: {e}"))?;
        if !root.is_dir() {
            return Err(format!("{dir} is not a folder"));
        }
        Ok(Jail { root })
    }

    /// `path` as it really is on disk, with its spelling relative to the root; refused when it
    /// leaves the root after every link (symlink, junction, 8.3 name) is followed.
    pub(crate) fn resolve(&self, path: &str) -> Result<(PathBuf, String), String> {
        let p = path.trim();
        let p = if p.is_empty() { "." } else { p };
        if let Some(why) = shape_problem(p) {
            return Err(why);
        }
        if let Some(why) = refused(Path::new(p)) {
            return Err(format!("{p}: {why}"));
        }
        let real = real(&self.root.join(p)).map_err(|_| format!("{p}: no such file or folder in the project"))?;
        let rel = real.strip_prefix(&self.root).map_err(|_| format!("{p} is outside the project, which is all Episko reads"))?;
        if let Some(why) = refused(rel) {
            return Err(format!("{p}: {why}"));
        }
        let rel = slash(rel);
        Ok((real, rel))
    }

    /// Every file under `from` (a resolved folder), depth first in name order. Links are never
    /// followed, nor node_modules, target or .git entered; `visit` or `halt` returning stops it.
    fn walk(&self, from: &Path, halt: Halt, visit: &mut dyn FnMut(&Path, &str) -> bool) -> bool {
        let base = slash(from.strip_prefix(&self.root).unwrap_or(Path::new("")));
        let mut stack = vec![(from.to_path_buf(), if base == "." { String::new() } else { base })];
        let mut seen = 0;
        while let Some((dir, rel)) = stack.pop() {
            let Ok(rd) = std::fs::read_dir(&dir) else { continue };
            let mut entries: Vec<_> = rd.filter_map(Result::ok).collect();
            entries.sort_by_key(|e| e.file_name());
            let mut dirs = Vec::new();
            for e in entries {
                seen += 1;
                if seen > VISIT || halt() {
                    return false;
                }
                let name = e.file_name().to_string_lossy().to_string();
                let lower = name.to_lowercase();
                let Ok(ft) = e.file_type() else { continue };
                let r = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
                if ft.is_symlink() || secret(&lower) {
                    continue;
                }
                if ft.is_dir() {
                    if !SKIP_DIRS.contains(&lower.as_str()) {
                        dirs.push((e.path(), r));
                    }
                } else if ft.is_file() && !visit(&e.path(), &r) {
                    return false;
                }
            }
            stack.extend(dirs.into_iter().rev());
        }
        true
    }

    fn list_dir(&self, path: &str) -> Result<String, String> {
        let (real, rel) = self.resolve(path)?;
        if !real.is_dir() {
            return Err(format!("{rel} is a file: read it with read_file"));
        }
        let mut names: Vec<String> = std::fs::read_dir(&real).map_err(|e| format!("{rel}: {e}"))?
            .filter_map(Result::ok)
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().to_string();
                let lower = name.to_lowercase();
                if lower == ".git" || secret(&lower) { return None; }
                Some(if e.file_type().is_ok_and(|t| t.is_dir()) { format!("{name}/") } else { name })
            })
            .collect();
        names.sort();
        let more = names.len().saturating_sub(FOUND);
        names.truncate(FOUND);
        if more > 0 {
            names.push(format!("[… {more} more]"));
        }
        Ok(if names.is_empty() { format!("{rel} is empty") } else { names.join("\n") })
    }

    /// Numbered lines from `from`, at most `limit` of them and about `cap` bytes; the line it
    /// stopped before when the file goes on, and how many lines it saw.
    fn lines(&self, path: &str, from: usize, limit: usize, cap: usize) -> Result<(String, String, Option<usize>, usize), String> {
        let (real, rel) = self.resolve(path)?;
        if !real.is_file() {
            return Err(format!("{rel} is not a file: list it with list_dir"));
        }
        if std::fs::metadata(&real).is_ok_and(|m| m.len() > FILE_MAX) {
            return Err(format!("{rel} is over 10 MiB: grep it instead"));
        }
        let mut f = std::fs::File::open(&real).map_err(|e| format!("{rel}: {e}"))?;
        let mut head = [0u8; 8192];
        let n = f.read(&mut head).map_err(|e| format!("{rel}: {e}"))?;
        if head[..n].contains(&0) {
            return Err(format!("{rel} is a binary file"));
        }
        f.rewind().map_err(|e| format!("{rel}: {e}"))?;
        let (mut out, mut more) = (String::new(), None);
        let (mut reader, mut buf, mut no) = (std::io::BufReader::new(f), Vec::new(), 0usize);
        loop {
            buf.clear();
            if reader.read_until(b'\n', &mut buf).map_err(|e| format!("{rel}: {e}"))? == 0 {
                break;
            }
            no += 1;
            if no < from {
                continue;
            }
            if no >= from.saturating_add(limit) || out.len() >= cap {
                more = Some(no);
                break;
            }
            let line = String::from_utf8_lossy(&buf);
            let line = line.trim_end_matches(['\n', '\r']);
            let cut: String = line.chars().take(LINE_MAX).collect();
            out.push_str(&format!("{no:>5}\t{cut}{}\n", if cut.len() < line.len() { "…" } else { "" }));
        }
        Ok((rel, out, more, no))
    }

    fn read_file(&self, path: &str, offset: Option<usize>, limit: Option<usize>) -> Result<String, String> {
        let (from, limit) = (offset.unwrap_or(1).max(1), limit.unwrap_or(LINES).clamp(1, LINES_MAX));
        let (rel, mut out, more, no) = self.lines(path, from, limit, READ_CAP)?;
        if let Some(no) = more {
            out.push_str(&format!("[… more lines: read on with offset={no}]\n"));
        }
        Ok(if out.is_empty() { format!("{rel} has no line {from}; it has {no}") } else { out })
    }

    /// A whole text file for ./headless_plan, numbered, up to `cap` bytes: its spelling and text.
    pub(crate) fn numbered(&self, path: &str, cap: usize) -> Result<(String, String), String> {
        let (rel, mut out, more, _) = self.lines(path, 1, usize::MAX, cap)?;
        if let Some(no) = more {
            out.push_str(&format!("[… the file goes on from line {no}, not read]\n"));
        }
        Ok((rel, if out.is_empty() { "(empty)\n".into() } else { out }))
    }

    /// Every file the walk reaches, with its size, for the tree a plan starts from, and whether
    /// the walk saw everything.
    pub(crate) fn files(&self, halt: Halt) -> (Vec<(String, u64)>, bool) {
        let mut out = Vec::new();
        let whole = self.walk(&self.root, halt, &mut |p, rel| {
            out.push((rel.to_string(), std::fs::metadata(p).map_or(0, |m| m.len())));
            true
        });
        (out, whole)
    }

    pub(crate) fn glob(&self, pattern: &str, halt: Halt) -> Result<String, String> {
        let pats = glob_parse(pattern)?;
        let mut hits = Vec::new();
        let whole = self.walk(&self.root, halt, &mut |_, rel| {
            let parts: Vec<String> = rel.to_lowercase().split('/').map(String::from).collect();
            let parts: Vec<&str> = parts.iter().map(String::as_str).collect();
            if pats.iter().any(|p| path_match(p, &parts)) {
                hits.push(rel.to_string());
            }
            hits.len() < FOUND
        });
        if hits.is_empty() {
            return Ok(format!("no file matches {pattern}"));
        }
        if !whole {
            hits.push("[… stopped there: narrow the pattern]".into());
        }
        Ok(hits.join("\n"))
    }

    pub(crate) fn grep(&self, pattern: &str, path: Option<&str>, halt: Halt) -> Result<String, String> {
        let re = regex::RegexBuilder::new(pattern).size_limit(1 << 20).build().map_err(|e| format!("not a regular expression: {e}"))?;
        let (real, rel) = self.resolve(path.unwrap_or("."))?;
        let (mut hits, mut scanned) = (Vec::new(), 0u64);
        let mut search = |file: &Path, rel: &str| -> bool {
            let Ok(m) = std::fs::metadata(file) else { return true };
            if m.len() > GREP_FILE_MAX { return true; }
            scanned += m.len();
            if scanned > GREP_TOTAL { return false; }
            let Ok(bytes) = std::fs::read(file) else { return true };
            if bytes[..bytes.len().min(8192)].contains(&0) { return true; }
            for (i, line) in String::from_utf8_lossy(&bytes).lines().enumerate() {
                if re.is_match(line) {
                    hits.push(format!("{rel}:{}: {}", i + 1, line.trim().chars().take(200).collect::<String>()));
                    if hits.len() >= HITS { return false; }
                }
            }
            true
        };
        let whole = if real.is_file() { search(&real, &rel) } else { self.walk(&real, halt, &mut search) };
        if hits.is_empty() {
            return Ok(format!("nothing matches {pattern} in {rel}"));
        }
        if !whole {
            hits.push("[… stopped there: narrow the pattern or the path]".into());
        }
        Ok(hits.join("\n"))
    }

    /// One tool call as the model sent it; an `Err` goes back to it as the tool's error.
    pub(crate) fn run(&self, name: &str, args: &Value, halt: Halt) -> Result<String, String> {
        let s = |k: &str| args.get(k).and_then(Value::as_str);
        let n = |k: &str| args.get(k).and_then(|v| v.as_u64().or_else(|| v.as_str()?.trim().parse().ok())).map(|v| v as usize);
        match name {
            "list_dir" => self.list_dir(s("path").unwrap_or(".")),
            "read_file" => self.read_file(s("path").ok_or("read_file needs a path")?, n("offset"), n("limit")),
            "glob" => self.glob(s("pattern").ok_or("glob needs a pattern")?, halt),
            "grep" => self.grep(s("pattern").ok_or("grep needs a pattern")?, s("path"), halt),
            other => Err(format!("there is no tool {other:?}: use list_dir, read_file, glob or grep")),
        }
    }
}

// ---------- glob ----------

/// `{a,b}` alternatives expanded, each split into lower-case segments. A pattern with no `/`
/// matches a file's name at any depth, the way most models write `*.toml`.
fn glob_parse(pattern: &str) -> Result<Vec<Vec<String>>, String> {
    let p = pattern.trim().replace('\\', "/");
    let p = p.trim_start_matches("./");
    if p.is_empty() || p.len() > 200 || p.starts_with('/') || p.contains(':') || p.split('/').any(|s| s == "..") {
        return Err(format!("{pattern:?} is not a pattern inside the project"));
    }
    Ok(braces(p, 0).into_iter().map(|alt| {
        let alt = if alt.contains('/') { alt } else { format!("**/{alt}") };
        let mut segs: Vec<String> = Vec::new();
        for s in alt.to_lowercase().split('/').filter(|s| !s.is_empty()) {
            if !(s == "**" && segs.last().is_some_and(|l| l == "**")) { segs.push(s.into()); }
        }
        segs
    }).collect())
}

fn braces(p: &str, depth: usize) -> Vec<String> {
    let (Some(open), Some(close)) = (p.find('{'), p.find('}')) else { return vec![p.to_string()] };
    if close < open || depth > 4 {
        return vec![p.to_string()];
    }
    let (pre, body, post) = (&p[..open], &p[open + 1..close], &p[close + 1..]);
    body.split(',').flat_map(|alt| braces(&format!("{pre}{alt}{post}"), depth + 1)).take(64).collect()
}

/// Pattern segments against path segments, by table from the end: one pass per pattern segment,
/// so a pattern of many `**` costs its length times the depth, never a backtracking blow-up.
fn path_match(pat: &[String], path: &[&str]) -> bool {
    let mut ok = vec![false; path.len() + 1]; // ok[j]: the pattern's rest matches path[j..]
    ok[path.len()] = true;
    for p in pat.iter().rev() {
        let mut here = vec![false; path.len() + 1];
        for j in (0..=path.len()).rev() {
            here[j] = if p == "**" { ok[j] || (j < path.len() && here[j + 1]) } else { j < path.len() && ok[j + 1] && seg_match(p, path[j]) };
        }
        ok = here;
    }
    ok[0]
}

/// `*` and `?` within one segment, by backtracking to the last star.
fn seg_match(pat: &str, s: &str) -> bool {
    let (p, s): (Vec<char>, Vec<char>) = (pat.chars().collect(), s.chars().collect());
    let (mut i, mut j, mut star, mut mark) = (0, 0, None, 0);
    while j < s.len() {
        if i < p.len() && (p[i] == '?' || p[i] == s[j]) {
            i += 1;
            j += 1;
        } else if i < p.len() && p[i] == '*' {
            star = Some(i);
            mark = j;
            i += 1;
        } else if let Some(st) = star {
            i = st + 1;
            mark += 1;
            j = mark;
        } else {
            return false;
        }
    }
    p[i..].iter().all(|c| *c == '*')
}

// ---------- the conversation ----------

/// The tool call as ./proposing draws it, in Claude's names, so a card shows the same trail.
pub(crate) fn step(name: &str, args: &Value) -> Option<(String, Value)> {
    let a = |k: &str| args.get(k).cloned().unwrap_or(Value::Null);
    match name {
        "read_file" => Some(("Read".into(), json!({ "file_path": a("path") }))),
        "glob" => Some(("Glob".into(), json!({ "pattern": a("pattern") }))),
        "list_dir" => Some(("Glob".into(), json!({ "pattern": "*", "path": args.get("path").cloned().unwrap_or(json!(".")) }))),
        "grep" => Some(("Grep".into(), json!({ "pattern": a("pattern"), "path": a("path") }))),
        _ => None,
    }
}

const SYSTEM: &str = "You are reading one software project, read-only, to answer the request you are given. \
Your tools see only this project's folder: give every path relative to it ('.' is the project itself). \
You cannot run commands, change files or reach the network, and files that may hold secrets and git's internals are refused. \
Read what you need, then answer exactly as the request asks.";
const NUDGE: &str = "That is all the reading this job allows. Answer now, from what you have read.";
/// A small context window drops the oldest of the prompt first, so the request comes again here.
fn nudge(prompt: &str) -> String {
    format!("{NUDGE}\n\nThe request, once more:\n\n{prompt}")
}
const FILL: &str = "Now give that answer as the JSON object the schema asks for.";

pub(crate) type Spec = (&'static str, &'static str, Value);

pub(crate) fn specs() -> Vec<Spec> {
    let s = |d: &str| json!({ "type": "string", "description": d });
    let n = |d: &str| json!({ "type": "integer", "description": d });
    vec![
        ("list_dir", "List one folder of the project; folders end in /.", json!({ "type": "object", "properties": { "path": s("folder, relative to the project; '.' for its root") } })),
        ("read_file", "Read a text file, with line numbers.", json!({ "type": "object", "required": ["path"],
            "properties": { "path": s("file, relative to the project"), "offset": n("first line to read, from 1"), "limit": n("how many lines, 400 when left out") } })),
        ("glob", "Find files by a glob pattern: * and ? within a name, ** across folders, {a,b}. A pattern with no / matches names at any depth.",
            json!({ "type": "object", "required": ["pattern"], "properties": { "pattern": s("for example **/*.toml or Dockerfile") } })),
        ("grep", "Search file contents with a regular expression; answers path:line: text.", json!({ "type": "object", "required": ["pattern"],
            "properties": { "pattern": s("a regular expression"), "path": s("file or folder to search, the whole project when left out") } })),
    ]
}

/// Each tool call's id with what it gave back, or its error.
pub(crate) type Results = Vec<(String, Result<String, String>)>;

pub(crate) struct ToolCall {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) args: Result<Value, String>,
}

/// What one turn said: prose, tool calls, an Anthropic `answer` call, and the message to keep.
pub(crate) struct Reply {
    pub(crate) text: String,
    pub(crate) calls: Vec<ToolCall>,
    pub(crate) answer: Option<Value>,
    pub(crate) keep: Value,
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Turn {
    Explore,
    Final { typed: bool },
}

/// The object a last turn is made to give, and what its Anthropic tool says it is for.
pub(crate) struct Fill<'a> {
    pub(crate) schema: &'a Value,
    pub(crate) about: &'a str,
}

pub(crate) struct Talk {
    pub(crate) format: ApiFormat,
    pub(crate) messages: Vec<Value>,
    system: &'static str,
    tools: Vec<Spec>,
}

impl Talk {
    fn new(format: ApiFormat, prompt: &str) -> Talk {
        Talk::with(format, SYSTEM, specs(), prompt)
    }

    pub(crate) fn with(format: ApiFormat, system: &'static str, tools: Vec<Spec>, prompt: &str) -> Talk {
        let first = match format {
            ApiFormat::Openai => json!({ "role": "user", "content": prompt }),
            ApiFormat::Anthropic => json!({ "role": "user", "content": [{ "type": "text", "text": prompt }] }),
        };
        Talk { format, messages: vec![first], system, tools }
    }

    /// A word from Episko. Anthropic wants turns to alternate, so it joins a user turn that is last.
    pub(crate) fn say(&mut self, text: &str) {
        if self.format == ApiFormat::Anthropic {
            if let Some(last) = self.messages.last_mut().filter(|m| m["role"] == "user") {
                if let Some(blocks) = last["content"].as_array_mut() {
                    blocks.push(json!({ "type": "text", "text": text }));
                    return;
                }
            }
        }
        self.messages.push(json!({ "role": "user", "content": text }));
    }

    pub(crate) fn results(&mut self, done: Results) {
        match self.format {
            ApiFormat::Openai => self.messages.extend(done.into_iter().map(|(id, r)| {
                let content = r.unwrap_or_else(|e| format!("Error: {e}"));
                json!({ "role": "tool", "tool_call_id": id, "content": content })
            })),
            ApiFormat::Anthropic => {
                let blocks: Vec<Value> = done.into_iter().map(|(id, r)| match r {
                    Ok(t) => json!({ "type": "tool_result", "tool_use_id": id, "content": t }),
                    Err(e) => json!({ "type": "tool_result", "tool_use_id": id, "content": e, "is_error": true }),
                }).collect();
                self.messages.push(json!({ "role": "user", "content": blocks }));
            }
        }
    }

    /// The tools stay listed on the last turn: a conversation holding tool calls must declare them.
    pub(crate) fn body(&self, model: &str, turn: Turn, fill: Option<&Fill>) -> Value {
        let typed = fill.filter(|_| turn == Turn::Final { typed: true });
        match self.format {
            ApiFormat::Openai => {
                let tools: Vec<Value> = self.tools.iter()
                    .map(|(name, d, p)| json!({ "type": "function", "function": { "name": name, "description": d, "parameters": p } }))
                    .collect();
                let mut messages = vec![json!({ "role": "system", "content": self.system })];
                messages.extend(self.messages.iter().cloned());
                let mut b = json!({ "model": model, "messages": messages });
                if !tools.is_empty() {
                    b["tool_choice"] = json!(if turn == Turn::Explore { "auto" } else { "none" });
                    b["tools"] = json!(tools);
                }
                if let Some(f) = typed {
                    b["response_format"] = json!({ "type": "json_schema", "json_schema": { "name": TOOL, "schema": f.schema } });
                }
                b
            }
            ApiFormat::Anthropic => {
                let mut tools: Vec<Value> = self.tools.iter().map(|(name, d, p)| json!({ "name": name, "description": d, "input_schema": p })).collect();
                if let Some(f) = fill {
                    tools.push(json!({ "name": TOOL, "description": f.about, "input_schema": f.schema }));
                }
                let choice = match turn {
                    Turn::Explore => json!({ "type": "auto" }),
                    Turn::Final { .. } if typed.is_some() => json!({ "type": "tool", "name": TOOL }),
                    Turn::Final { .. } => json!({ "type": "none" }),
                };
                let mut b = json!({ "model": model, "max_tokens": MAX_TOKENS, "system": self.system, "messages": self.messages });
                if !tools.is_empty() {
                    (b["tools"], b["tool_choice"]) = (json!(tools), choice);
                }
                b
            }
        }
    }

    pub(crate) fn read(&self, v: &Value) -> Result<Reply, String> {
        match self.format {
            ApiFormat::Openai => {
                let msg = v["choices"].get(0).map(|c| &c["message"]).filter(|m| m.is_object()).ok_or("the API answered with no message")?;
                if let Some(r) = msg["refusal"].as_str().filter(|r| !r.is_empty()) {
                    return Err(format!("the model declined: {}", clip(r)));
                }
                let text = match &msg["content"] {
                    Value::String(s) => s.clone(),
                    Value::Array(parts) => parts.iter().filter_map(|p| p["text"].as_str()).collect(),
                    _ => String::new(),
                };
                let text = crate::headless_api::unthought(&text).to_string();
                let raw = msg["tool_calls"].as_array().cloned().unwrap_or_default();
                let calls: Vec<ToolCall> = raw.iter().enumerate().map(|(i, c)| {
                    let f = &c["function"];
                    let args = match &f["arguments"] {
                        Value::String(a) if a.trim().is_empty() => Ok(json!({})),
                        Value::String(a) => serde_json::from_str::<Value>(a).map_err(|_| "the arguments were not JSON".to_string()),
                        o @ Value::Object(_) => Ok(o.clone()),
                        _ => Ok(json!({})),
                    };
                    let id = c["id"].as_str().map_or_else(|| format!("call_{i}"), String::from);
                    ToolCall { id, name: f["name"].as_str().unwrap_or_default().to_string(), args }
                }).collect();
                let mut keep = json!({ "role": "assistant", "content": if text.is_empty() && !calls.is_empty() { Value::Null } else { json!(text) } });
                if !calls.is_empty() {
                    keep["tool_calls"] = calls.iter().map(|c| {
                        let a = match &c.args { Ok(v) => v.to_string(), Err(_) => "{}".into() };
                        json!({ "id": c.id, "type": "function", "function": { "name": c.name, "arguments": a } })
                    }).collect();
                }
                Ok(Reply { text, calls, answer: None, keep })
            }
            ApiFormat::Anthropic => {
                let blocks = v["content"].as_array().ok_or("the API answered with no content")?;
                let text = blocks.iter().filter(|b| b["type"] == "text").filter_map(|b| b["text"].as_str()).collect();
                let uses = blocks.iter().filter(|b| b["type"] == "tool_use");
                let answer = uses.clone().find(|b| b["name"] == TOOL).map(|b| b["input"].clone()).filter(Value::is_object);
                let calls = uses.filter(|b| b["name"] != TOOL).map(|b| ToolCall {
                    id: b["id"].as_str().unwrap_or_default().to_string(),
                    name: b["name"].as_str().unwrap_or_default().to_string(),
                    args: Ok(b["input"].clone()),
                }).collect();
                Ok(Reply { text, calls, answer, keep: json!({ "role": "assistant", "content": blocks }) })
            }
        }
    }
}

/// How far one run may go; the tests shrink these.
pub(crate) struct Limits {
    pub(crate) turns: usize,
    pub(crate) budget: usize,
    pub(crate) timeout: Duration,
}

/// One read and everything it runs against, for the loop here and ./headless_plan.
#[derive(Clone, Copy)]
pub(crate) struct Ctx<'a> {
    pub(crate) conn: &'a Conn,
    pub(crate) jail: &'a Jail,
    pub(crate) prompt: &'a str,
    pub(crate) schema: Option<&'a Value>,
    pub(crate) stop: &'a AtomicBool,
    pub(crate) watch: Watch<'a>,
    pub(crate) deadline: Instant,
}

/// Look around `dir` and answer `prompt`, in prose or, with `schema`, as the object it asks for.
/// The window decides how: a large one keeps the whole conversation, a small one carries notes.
pub(crate) fn read(spec: &BackendSpec, dir: &str, prompt: &str, schema: Option<&Value>, stop: &AtomicBool, watch: Watch, lim: &Limits) -> Result<Answer, String> {
    let deadline = Instant::now() + lim.timeout;
    let jail = Jail::new(dir)?;
    let conn = Conn::open(spec, Tier::Strong)?;
    let (c, entry) = (conn.clone(), spec.context_window);
    let window: Window = wait(async move { settle(&c, entry).await }, stop, deadline).map_err(|e| conn.fail(e))?;
    let cx = Ctx { conn: &conn, jail: &jail, prompt, schema, stop, watch, deadline };
    if window.tokens < LOOP_MIN {
        return crate::headless_plan::run(&cx, lim, window);
    }
    // The whole conversation goes out on every turn, so what it reads must fit beside the rest.
    let fixed = SYSTEM.len() + json!(specs().iter().map(|s| &s.2).collect::<Vec<_>>()).to_string().len() * 2 + prompt.len() * 2;
    let budget = lim.budget.min(room(window.tokens).saturating_sub(fixed + 16 * 1024));
    converse(&cx, &Limits { budget, ..*lim })
}

fn converse(cx: &Ctx, lim: &Limits) -> Result<Answer, String> {
    let Ctx { conn, jail, prompt, schema, stop, watch, deadline } = *cx;
    let halt = || stop.load(Ordering::SeqCst) || Instant::now() >= deadline;
    let fill = schema.map(|schema| Fill { schema, about: "Give the answer, once you have read enough." });
    let schema = fill.as_ref();
    let mut talk = Talk::new(conn.format, prompt);
    let (mut spent, mut fill) = (0usize, false);
    for turn in 1..=lim.turns.max(1) {
        let capped = turn == lim.turns.max(1) || spent >= lim.budget;
        let last = capped || fill;
        if capped && !fill && turn > 1 {
            talk.say(&nudge(prompt));
        }
        let kind = if last { Turn::Final { typed: schema.is_some() } } else { Turn::Explore };
        let mut got = conn.post(talk.body(&conn.model, kind, schema), stop, deadline);
        if let (Some(s), Err(Sent::Status(code, _))) = (schema, &got) {
            if last && schema_refused(*code) {
                talk.say(&with_instruction(FILL, s.schema));
                got = conn.post(talk.body(&conn.model, Turn::Final { typed: false }, schema), stop, deadline);
            }
        }
        let reply = talk.read(&got.map_err(|e| conn.fail(e))?)?;
        if let Some(a) = reply.answer {
            return Ok(Answer { text: a.to_string(), json: Some(a) });
        }
        if reply.calls.is_empty() {
            let text = reply.text.trim().to_string();
            match schema {
                None if text.is_empty() => return Err("the answer was empty".into()),
                None => return Ok(Answer { text, json: None }),
                Some(_) => {
                    if let Some(j) = json_in(&text) {
                        return Ok(Answer { text, json: Some(j) });
                    }
                    if last {
                        return Err("the answer filled no schema".into());
                    }
                    talk.messages.push(reply.keep);
                    talk.say(FILL);
                    fill = true;
                    continue;
                }
            }
        }
        if last {
            return Err(format!("the model still asked to read files after {turn} turns"));
        }
        talk.messages.push(reply.keep);
        let mut done = Vec::new();
        for c in reply.calls {
            if stop.load(Ordering::SeqCst) {
                return Err(STOPPED.into());
            }
            let out = c.args.and_then(|a| {
                if let (Some(w), Some((t, i))) = (watch, step(&c.name, &a)) { w(&t, &i); }
                if spent >= lim.budget { return Err("the reading budget is spent: answer with what you have".into()); }
                jail.run(&c.name, &a, &halt)
            });
            let out = out.map(|t| {
                let room = lim.budget.saturating_sub(spent);
                let t = if t.len() > room {
                    let cut = (0..=room).rev().find(|i| t.is_char_boundary(*i)).unwrap_or(0);
                    format!("{}\n[… the reading budget is spent: answer with what you have]", &t[..cut])
                } else { t };
                spent += t.len();
                t
            });
            done.push((c.id, out));
        }
        if stop.load(Ordering::SeqCst) {
            return Err(STOPPED.into());
        }
        if Instant::now() >= deadline {
            return Err(conn.fail(Sent::Late));
        }
        talk.results(done);
    }
    Err("the model gave no answer".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    /// root/ with a.txt, sub/b.txt, secrets and .git, beside out/ holding what must never be read.
    fn project() -> (PathBuf, PathBuf) {
        let base = crate::testutil::scratch_dir();
        let (root, out) = (base.join("proj"), base.join("out"));
        for d in [root.join("sub"), root.join(".git"), root.join("node_modules/x"), out.clone()] {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::write(root.join("a.txt"), "hello\nworld\nhello again\n").unwrap();
        std::fs::write(root.join("sub/b.txt"), "deploy: fly\n").unwrap();
        std::fs::write(root.join("Cargo.toml"), "[package]\nname = \"p\"\n").unwrap();
        std::fs::write(root.join(".env"), "TOKEN=hunter2\n").unwrap();
        std::fs::write(root.join("server.pem"), "-----BEGIN-----\n").unwrap();
        std::fs::write(root.join(".git/config"), "[core]\n").unwrap();
        std::fs::write(root.join("node_modules/x/hello.js"), "hello\n").unwrap();
        std::fs::write(out.join("secret.txt"), "hunter2\n").unwrap();
        (root, out)
    }

    fn jail(root: &Path) -> Jail {
        Jail::new(&root.to_string_lossy()).unwrap()
    }

    #[test]
    fn a_path_stays_inside_the_project() {
        let (root, out) = project();
        let j = jail(&root);
        assert_eq!(j.resolve("a.txt").unwrap().1, "a.txt");
        assert_eq!(j.resolve("sub/../a.txt").unwrap().1, "a.txt", "a .. that stays inside is fine");
        assert_eq!(j.resolve("").unwrap().1, ".");
        assert_eq!(j.resolve(&root.join("sub/b.txt").to_string_lossy()).unwrap().1, "sub/b.txt", "an absolute path inside is fine");
        assert!(j.resolve("../out/secret.txt").unwrap_err().contains("outside"));
        assert!(j.resolve(&out.join("secret.txt").to_string_lossy()).unwrap_err().contains("outside"));
        assert!(j.resolve("..").unwrap_err().contains("outside"));
        assert!(j.resolve("nope.txt").unwrap_err().contains("no such"));
        for bad in ["\\\\server\\share\\x", "//server/share/x", "C:a.txt", "a.txt:stream", "NUL", "con.txt", "sub/COM1", "a\0b"] {
            assert!(j.resolve(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn secrets_and_git_internals_are_refused_by_name() {
        let (root, _) = project();
        let j = jail(&root);
        for bad in [".env", "server.pem", ".git/config", ".git", "sub/../.env"] {
            assert!(j.resolve(bad).is_err(), "{bad:?}");
        }
        std::fs::create_dir_all(root.join(".envs/.production")).unwrap();
        std::fs::write(root.join(".envs/.production/.postgres"), "TOKEN=hunter2\n").unwrap();
        std::fs::write(root.join("prod.env"), "TOKEN=hunter2\n").unwrap();
        for bad in [".envs/.production/.postgres", ".envs/.production", "prod.env", ".mcp.json"] {
            assert!(j.resolve(bad).is_err(), "{bad:?}");
        }
        assert!(secret(".env.local") && secret("id_ed25519.pub") && secret(".npmrc") && !secret("environment.ts"));
        let listed = j.list_dir(".").unwrap();
        assert!(listed.contains("a.txt") && listed.contains("sub/") && !listed.contains(".env") && !listed.contains(".git") && !listed.contains(".pem"), "{listed}");
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_out_of_the_project_or_onto_a_secret_is_refused() {
        let (root, out) = project();
        std::os::unix::fs::symlink(&out, root.join("away")).unwrap();
        std::os::unix::fs::symlink(root.join(".env"), root.join("notes.txt")).unwrap();
        std::os::unix::fs::symlink(root.join("a.txt"), root.join("alias.txt")).unwrap();
        let j = jail(&root);
        assert!(j.resolve("away/secret.txt").unwrap_err().contains("outside"));
        assert!(j.resolve("notes.txt").unwrap_err().contains("secret"), "the target's name counts");
        assert_eq!(j.resolve("alias.txt").unwrap().1, "a.txt", "a link inside the project is fine");
        assert!(!j.glob("*.txt", &|| false).unwrap().contains("secret"), "a walk never follows a link");
    }

    #[cfg(windows)]
    #[test]
    fn a_junction_out_of_the_project_is_refused() {
        let (root, out) = project();
        let made = std::process::Command::new("cmd").arg("/C").arg("mklink").arg("/J").arg(root.join("away")).arg(&out).output().unwrap();
        assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stdout));
        let j = jail(&root);
        assert!(j.resolve("away/secret.txt").unwrap_err().contains("outside"));
        assert!(j.resolve("away").unwrap_err().contains("outside"));
        assert!(!j.glob("*.txt", &|| false).unwrap().contains("secret"), "a walk never enters a junction");
        assert!(!j.grep("hunter2", None, &|| false).unwrap().contains("secret"));
    }

    #[test]
    fn the_tools_read_find_and_search() {
        let (root, _) = project();
        let j = jail(&root);
        assert_eq!(j.read_file("a.txt", None, None).unwrap(), "    1\thello\n    2\tworld\n    3\thello again\n");
        assert_eq!(j.read_file("a.txt", Some(2), Some(1)).unwrap(), "    2\tworld\n[… more lines: read on with offset=3]\n");
        assert!(j.read_file("sub", None, None).unwrap_err().contains("not a file"));
        std::fs::write(root.join("blob.bin"), [0u8, 1, 2]).unwrap();
        assert!(j.read_file("blob.bin", None, None).unwrap_err().contains("binary"));
        assert_eq!(j.glob("*.txt", &|| false).unwrap(), "a.txt\nsub/b.txt");
        assert_eq!(j.glob("**/*.{toml,js}", &|| false).unwrap(), "Cargo.toml", "node_modules is never walked");
        assert_eq!(j.glob("sub/*", &|| false).unwrap(), "sub/b.txt");
        assert!(j.glob("../*", &|| false).is_err());
        assert_eq!(j.grep("^hello", None, &|| false).unwrap(), "a.txt:1: hello\na.txt:3: hello again");
        assert_eq!(j.grep("fly", Some("sub"), &|| false).unwrap(), "sub/b.txt:1: deploy: fly");
        std::fs::create_dir_all(j.root.join(".kube")).unwrap();
        std::fs::write(j.root.join(".kube/config"), "token: hunter2").unwrap();
        assert!(j.grep("hunter2", None, &|| false).unwrap().starts_with("nothing matches"), "secrets are not searched");
        assert!(j.grep("(", None, &|| false).unwrap_err().contains("regular expression"));
        assert!(j.run("write_file", &json!({}), &|| false).unwrap_err().contains("no tool"));
    }

    #[test]
    fn a_long_file_is_read_up_to_its_cap() {
        let (root, _) = project();
        let line = "x".repeat(400);
        std::fs::write(root.join("big.txt"), format!("{line}\n").repeat(1_000)).unwrap();
        let got = jail(&root).read_file("big.txt", None, Some(2_000)).unwrap();
        assert!(got.len() < READ_CAP + 1_000 && got.ends_with("]\n") && got.contains("offset="), "{}", got.len());
    }

    #[test]
    fn a_glob_matches_names_folders_and_alternatives() {
        let m = |p: &str, path: &str| {
            let parts: Vec<&str> = path.split('/').collect();
            glob_parse(p).unwrap().iter().any(|g| path_match(g, &parts))
        };
        assert!(m("*.rs", "src/main.rs") && m("*.rs", "main.rs"));
        assert!(m("src/*.rs", "src/main.rs") && !m("src/*.rs", "src/a/main.rs"));
        assert!(m("src/**/*.rs", "src/a/b/main.rs") && m("src/**/*.rs", "src/main.rs"));
        assert!(m("docker-compose.{yml,yaml}", "deploy/docker-compose.yaml"));
        assert!(m("Dockerfile", "dockerfile") && m("?.txt", "a.txt") && !m("?.txt", "ab.txt"));
        assert!(m("**/**/src/**/**/*.rs", "src/main.rs") && !m("**/src/**/x/**", "src/a/b"));
    }

    #[test]
    fn a_pattern_of_many_stars_stays_cheap_and_a_halt_ends_a_walk() {
        let p = format!("{}x", "**/".repeat(66));
        assert_eq!(glob_parse(&p).unwrap(), vec![vec!["**".to_string(), "x".into()]], "repeated ** fold into one");
        let many: Vec<String> = (0..60).flat_map(|_| ["**".to_string(), "*".into()]).chain(["y".into()]).collect();
        let deep: Vec<&str> = std::iter::repeat_n("d", 40).collect();
        let t = Instant::now();
        assert!(!path_match(&many, &deep));
        assert!(t.elapsed() < Duration::from_millis(500), "{:?}", t.elapsed());

        let (root, _) = project();
        let j = jail(&root);
        assert_eq!(j.glob("*.txt", &|| true).unwrap(), "no file matches *.txt", "a halted walk looks at nothing");
        assert!(j.grep("hello", None, &|| true).unwrap().starts_with("nothing matches"));
    }

    // ---------- the loop, against a scripted API ----------

    /// A local API that answers each request with the next reply and keeps every body it was
    /// sent. `{"__hang": ms}` waits that long first; `{"__status": n}` answers that status.
    fn fake(replies: Vec<Value>) -> (String, Arc<Mutex<Vec<Value>>>) {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let port = server.server_addr().to_ip().unwrap().port();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        std::thread::spawn(move || {
            let mut replies = replies.into_iter();
            while let Ok(Some(mut req)) = server.recv_timeout(Duration::from_secs(20)) {
                if !req.url().ends_with("/chat/completions") && !req.url().ends_with("/v1/messages") {
                    let _ = req.respond(tiny_http::Response::from_string("{}").with_status_code(404)); // the window probes
                    continue;
                }
                let mut body = String::new();
                let _ = req.as_reader().read_to_string(&mut body);
                log.lock().unwrap().push(serde_json::from_str::<Value>(&body).unwrap_or(Value::Null));
                let r = replies.next().unwrap_or(json!({ "__status": 500 }));
                if let Some(ms) = r["__hang"].as_u64() { std::thread::sleep(Duration::from_millis(ms)); }
                let code = r["__status"].as_u64().unwrap_or(200) as u16;
                let json = tiny_http::Header::from_bytes(&b"Content-Type"[..], &b"application/json"[..]).unwrap();
                let _ = req.respond(tiny_http::Response::from_string(r.to_string()).with_status_code(code).with_header(json));
            }
        });
        (format!("http://127.0.0.1:{port}"), seen)
    }

    fn api(format: &str, base: &str) -> BackendSpec {
        serde_json::from_str(&format!(r#"{{"kind":"api","entryId":"loop-test","format":"{format}","baseUrl":"{base}","strong":"m-big","contextWindow":200000}}"#)).unwrap()
    }

    const LIM: Limits = Limits { turns: MAX_TURNS, budget: BUDGET, timeout: Duration::from_secs(20) };

    fn oa_calls(calls: &[(&str, &str, Value)]) -> Value {
        let tc: Vec<Value> = calls.iter().map(|(id, name, a)| json!({ "id": id, "type": "function", "function": { "name": name, "arguments": a.to_string() } })).collect();
        json!({ "choices": [{ "message": { "role": "assistant", "content": null, "tool_calls": tc }, "finish_reason": "tool_calls" }] })
    }
    fn oa_text(t: &str) -> Value {
        json!({ "choices": [{ "message": { "role": "assistant", "content": t }, "finish_reason": "stop" }] })
    }

    #[test]
    fn an_openai_model_reads_is_refused_outside_and_answers() {
        let (root, _) = project();
        let (base, seen) = fake(vec![
            oa_calls(&[("c1", "read_file", json!({ "path": "a.txt" })), ("c2", "read_file", json!({ "path": "../out/secret.txt" }))]),
            oa_calls(&[("c3", "grep", json!({ "pattern": "fly" }))]),
            oa_text("```toml\n[deploy]\n```\nWHY\n- a.txt"),
        ]);
        let steps = Mutex::new(Vec::new());
        let w = |t: &str, i: &Value| steps.lock().unwrap().push((t.to_string(), i.clone()));
        let stop = AtomicBool::new(false);
        let a = read(&api("openai", &format!("{base}/v1")), &root.to_string_lossy(), "Find where it runs.", None, &stop, Some(&w), &LIM).unwrap();
        assert_eq!(a, Answer { text: "```toml\n[deploy]\n```\nWHY\n- a.txt".into(), json: None });
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 3);
        assert_eq!(seen[0]["model"], "m-big");
        assert_eq!(seen[0]["tool_choice"], "auto");
        assert_eq!(seen[0]["messages"][0]["role"], "system");
        assert_eq!(seen[0]["tools"].as_array().unwrap().len(), 4);
        let msgs = seen[1]["messages"].as_array().unwrap();
        assert_eq!(msgs[2]["tool_calls"][1]["id"], "c2");
        assert_eq!((msgs[3]["role"].as_str(), msgs[3]["tool_call_id"].as_str()), (Some("tool"), Some("c1")));
        assert!(msgs[3]["content"].as_str().unwrap().contains("1\thello"));
        assert!(msgs[4]["content"].as_str().unwrap().starts_with("Error: ") && msgs[4]["content"].as_str().unwrap().contains("outside"));
        assert!(seen.iter().all(|b| !b.to_string().contains("hunter2")), "nothing outside the project reached the API");
        let tools: Vec<String> = steps.lock().unwrap().iter().map(|(t, _)| t.clone()).collect();
        assert_eq!(tools, ["Read", "Read", "Grep"]);
    }

    fn an_use(id: &str, name: &str, input: Value) -> Value {
        json!({ "content": [{ "type": "tool_use", "id": id, "name": name, "input": input }], "stop_reason": "tool_use" })
    }

    #[test]
    fn an_anthropic_model_gets_tool_errors_then_is_made_to_fill_the_schema() {
        let (root, _) = project();
        let schema = json!({ "type": "object", "required": ["runs"], "properties": { "runs": { "type": "string" } } });
        let (base, seen) = fake(vec![
            json!({ "content": [{ "type": "text", "text": "Looking." }, { "type": "tool_use", "id": "t1", "name": "shell", "input": { "cmd": "ls" } },
                { "type": "tool_use", "id": "t2", "name": "glob", "input": { "pattern": "*.toml" } }], "stop_reason": "tool_use" }),
            json!({ "content": [{ "type": "text", "text": "It runs on fly." }], "stop_reason": "end_turn" }),
            an_use("t3", "answer", json!({ "runs": "fly" })),
        ]);
        let stop = AtomicBool::new(false);
        let a = read(&api("anthropic", &base), &root.to_string_lossy(), "Where?", Some(&schema), &stop, None, &LIM).unwrap();
        assert_eq!(a.json, Some(json!({ "runs": "fly" })));
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 3);
        assert_eq!(seen[0]["system"], SYSTEM);
        assert_eq!(seen[0]["tool_choice"], json!({ "type": "auto" }));
        assert_eq!(seen[0]["tools"].as_array().unwrap().last().unwrap()["name"], "answer", "the answer tool is offered all along");
        let results = &seen[1]["messages"][2]["content"];
        assert_eq!(results[0]["tool_use_id"], "t1");
        assert_eq!(results[0]["is_error"], true);
        assert!(results[0]["content"].as_str().unwrap().contains("no tool"));
        assert_eq!((results[1]["tool_use_id"].as_str(), results[1]["content"].as_str()), (Some("t2"), Some("Cargo.toml")));
        assert_eq!(seen[2]["tool_choice"], json!({ "type": "tool", "name": "answer" }));
        let last = seen[2]["messages"].as_array().unwrap().last().unwrap().clone();
        assert_eq!((last["role"].as_str(), last["content"].as_str()), (Some("user"), Some(FILL)));
    }

    #[test]
    fn a_model_that_keeps_reading_is_stopped_at_its_turns_and_its_budget() {
        let (root, _) = project();
        let more = oa_calls(&[("c", "read_file", json!({ "path": "a.txt" }))]);
        let (base, seen) = fake(vec![more.clone(); 6]);
        let stop = AtomicBool::new(false);
        let lim = Limits { turns: 4, ..LIM };
        let e = read(&api("openai", &base), &root.to_string_lossy(), "x", None, &stop, None, &lim).unwrap_err();
        assert!(e.contains("after 4 turns"), "{e}");
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 4);
        assert_eq!(seen[3]["tool_choice"], "none", "the last turn may only answer");
        assert_eq!(seen[3]["messages"].as_array().unwrap().last().unwrap()["content"], nudge("x"), "the request comes again with the nudge");

        let (base, seen) = fake(vec![more, oa_text("done")]);
        let lim = Limits { budget: 20, ..LIM };
        assert_eq!(read(&api("openai", &base), &root.to_string_lossy(), "x", None, &stop, None, &lim).unwrap().text, "done");
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 2, "the budget ran out on the first read");
        let first = seen[1]["messages"][3]["content"].as_str().unwrap();
        assert!(first.contains("budget is spent"), "{first}");
        assert_eq!(seen[1]["tool_choice"], "none");
    }

    #[test]
    fn a_typed_answer_the_server_refuses_is_asked_for_in_words() {
        let (root, _) = project();
        let schema = json!({ "type": "object" });
        let (base, seen) = fake(vec![oa_text("prose"), json!({ "__status": 400, "error": { "message": "no json_schema" } }), oa_text("{\"ok\":true}")]);
        let stop = AtomicBool::new(false);
        let a = read(&api("openai", &base), &root.to_string_lossy(), "x", Some(&schema), &stop, None, &LIM).unwrap();
        assert_eq!(a.json, Some(json!({ "ok": true })));
        let seen = seen.lock().unwrap();
        assert!(seen[1].get("response_format").is_some() && seen[2].get("response_format").is_none());
    }

    #[test]
    fn a_stop_or_the_deadline_ends_the_request_in_flight() {
        let (root, _) = project();
        let (base, seen) = fake(vec![oa_calls(&[("c", "list_dir", json!({}))]), json!({ "__hang": 8_000 })]);
        let stop = Arc::new(AtomicBool::new(false));
        let flag = stop.clone();
        let watcher = seen.clone();
        std::thread::spawn(move || {
            while watcher.lock().unwrap().len() < 2 { std::thread::sleep(Duration::from_millis(20)); }
            flag.store(true, Ordering::SeqCst);
        });
        let t = Instant::now();
        let e = read(&api("openai", &base), &root.to_string_lossy(), "x", None, &stop, None, &LIM).unwrap_err();
        assert_eq!(e, STOPPED);
        assert!(t.elapsed() < Duration::from_secs(5), "{:?}", t.elapsed());

        let (base, _) = fake(vec![json!({ "__hang": 8_000 })]);
        let lim = Limits { timeout: Duration::from_millis(300), ..LIM };
        let e = read(&api("openai", &base), &root.to_string_lossy(), "x", None, &AtomicBool::new(false), None, &lim).unwrap_err();
        assert!(e.contains("no answer in time"), "{e}");
    }
}
