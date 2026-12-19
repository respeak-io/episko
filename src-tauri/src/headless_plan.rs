//! `read_agent` on an API with a small window (docs/headless.md § The API read-agent): the model
//! plans from a folded file tree, Episko reads what it chose through ./headless_tools' jail, and
//! only notes carry from one call to the next, so no request grows with the project.

use std::collections::{BTreeMap, BTreeSet, HashSet, VecDeque};
use std::sync::atomic::Ordering;
use std::time::Instant;

use serde_json::{json, Value};

use crate::headless::{Answer, STOPPED};
use crate::headless_api::{json_in, schema_refused, with_instruction, Sent};
use crate::headless_tools::{specs, step, Ctx, Fill, Limits, Reply, Results, Spec, Talk, Turn};
use crate::headless_window::{fix, room, tokens, Window};

const ROUNDS: usize = 3; // the first read and two follow-ups
const PICKS: usize = 12; // files one round reads
const GREPS: usize = 4;
const PLAN_TURNS: usize = 3;
const CALLS: usize = 40; // requests one read sends at most
const PER_FILE: usize = 256 * 1024;
const MIN_PART: usize = 1024; // bytes of a file one note call must at least carry
/// Below this window the plan gets no tools: their definitions alone would crowd out the tree.
const PLAN_TOOLS: u32 = 16_384;

const PLAN_SYSTEM: &str = "You plan a read-only look at one software project, to answer a request about it. \
You see the project's files with their sizes; a folder shown as `dir/ (N files, size)` holds more than fits here. \
Episko reads the files you choose and shows them to you, or notes taken from them. \
Give every path relative to the project. Files that may hold secrets and git's internals are never read.";
const NOTE_SYSTEM: &str = "You take notes from one software project's files, for a later answer to a request about it. \
Write only facts the text shows, each with its line numbers, in a few short lines.";
const ANSWER_SYSTEM: &str = "You answer a request about one software project, from its files or from notes taken from them. \
Answer exactly as the request asks.";

fn plan_schema() -> Value {
    let list = |d: &str| json!({ "type": "array", "items": { "type": "string" }, "description": d });
    json!({ "type": "object", "required": ["read"], "properties": {
        "read": list("files to read, by path or glob, at most 12"),
        "grep": list("regular expressions to search every file for"),
    } })
}

/// The folder a path is in, "" for the top.
fn parent(p: &str) -> &str {
    p.rsplit_once('/').map_or("", |(d, _)| d)
}

fn size(b: u64) -> String {
    match b {
        0..1024 => format!("{b} B"),
        1024..1_048_576 => format!("{} KB", b.div_ceil(1024)),
        _ => format!("{:.1} MB", b as f64 / 1_048_576.0),
    }
}

#[derive(Default)]
struct Dir {
    files: Vec<usize>,
    dirs: BTreeSet<String>,
    count: usize,
    bytes: u64,
}

/// One line per file, `path (size)`, with a folder folded to `dir/ (N files, size)` wherever its
/// contents would not fit in `max` bytes; shallow folders open first. None when not even the top
/// level fits.
pub(crate) fn render_tree(files: &[(String, u64)], max: usize) -> Option<String> {
    let mut dirs: BTreeMap<String, Dir> = BTreeMap::new();
    dirs.entry(String::new()).or_default();
    for (i, (path, bytes)) in files.iter().enumerate() {
        let mut cur = parent(path).to_string();
        dirs.entry(cur.clone()).or_default().files.push(i);
        loop {
            let d = dirs.entry(cur.clone()).or_default();
            (d.count, d.bytes) = (d.count + 1, d.bytes + bytes);
            if cur.is_empty() {
                break;
            }
            let up = parent(&cur).to_string();
            dirs.entry(up.clone()).or_default().dirs.insert(cur);
            cur = up;
        }
    }
    let file = |i: usize| format!("{} ({})", files[i].0, size(files[i].1));
    let folded = |d: &str| {
        let x = &dirs[d];
        format!("{}/ ({} file{}, {})", if d.is_empty() { "." } else { d }, x.count, if x.count == 1 { "" } else { "s" }, size(x.bytes))
    };
    let cost = |l: String| l.len() + 2; // the line and its escaped newline
    let mut used = cost(folded(""));
    let (mut open, mut queue) = (HashSet::new(), VecDeque::from([String::new()]));
    while let Some(d) = queue.pop_front() {
        let x = &dirs[&d];
        let inner: usize = x.files.iter().map(|i| cost(file(*i))).sum::<usize>() + x.dirs.iter().map(|c| cost(folded(c))).sum::<usize>();
        let after = used + inner - cost(folded(&d));
        if after <= max {
            used = after;
            queue.extend(x.dirs.iter().cloned());
            open.insert(d);
        } else if d.is_empty() {
            return None;
        }
    }
    if used > max {
        return None;
    }
    let mut lines: Vec<String> = Vec::new();
    for d in &open {
        lines.extend(dirs[d].files.iter().map(|i| file(*i)));
        lines.extend(dirs[d].dirs.iter().filter(|c| !open.contains(*c)).map(|c| folded(c)));
    }
    lines.sort();
    Some(if lines.is_empty() { "(no files)\n".into() } else { lines.join("\n") + "\n" })
}

/// The JSON-escaped length of `s`, which is what it adds to a request body.
fn wire(s: &str) -> usize {
    serde_json::to_string(s).map_or(s.len(), |j| j.len() - 2)
}

/// `s` cut to about `max` bytes at a character boundary, saying so.
fn cut(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    let at = (0..=max.saturating_sub(48)).rev().find(|i| s.is_char_boundary(*i)).unwrap_or(0);
    format!("{}\n[… cut to fit the model's window]", &s[..at])
}

/// A file's numbered text in parts whose escaped length stays within `max`.
fn split(text: &str, max: usize) -> Vec<String> {
    let (mut parts, mut cur, mut n) = (Vec::new(), String::new(), 0);
    for line in text.split_inclusive('\n') {
        let w = wire(line);
        if n + w > max && !cur.is_empty() {
            parts.push(std::mem::take(&mut cur));
            n = 0;
        }
        if w > max {
            parts.push(cut(line, max / 2));
            continue;
        }
        cur.push_str(line);
        n += w;
    }
    if !cur.is_empty() {
        parts.push(cur);
    }
    parts
}

struct Doc {
    name: String,
    text: String,
}

#[derive(Default)]
struct Picks {
    read: Vec<String>,
    grep: Vec<String>,
}

fn strings(v: &Value) -> Vec<String> {
    v.as_array().into_iter().flatten().filter_map(Value::as_str).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()
}

enum Said {
    Done(Answer),
    More(Vec<String>, Option<String>),
}

struct Run<'a> {
    cx: &'a Ctx<'a>,
    window: Window,
    room: usize,
    budget: usize,
    reserve: std::time::Duration,
    files: Vec<(String, u64)>,
    whole: bool,
    notes: Vec<String>,
    read: HashSet<String>,
    spent: usize,
    calls: usize,
    tools: bool,
}

/// Plan, read, and answer from the files or from notes taken from them (docs/headless.md).
pub(crate) fn run(cx: &Ctx, lim: &Limits, window: Window) -> Result<Answer, String> {
    let halt = || cx.stop.load(Ordering::SeqCst) || Instant::now() >= cx.deadline;
    let (files, whole) = cx.jail.files(&halt);
    let mut r = Run { cx, window, room: room(window.tokens), budget: lim.budget, reserve: lim.timeout / 4, files, whole, notes: Vec::new(),
        read: HashSet::new(), spent: 0, calls: 0, tools: window.tokens >= PLAN_TOOLS };
    let mut picks = r.plan(1)?;
    for round in 1..=ROUNDS {
        let last = round == ROUNDS;
        let docs = r.gather(&picks)?;
        if r.fits(&docs) {
            match r.answer(&docs, !last && cx.schema.is_none())? {
                Said::Done(a) => return Ok(a),
                Said::More(more, notes) => {
                    match notes {
                        Some(n) => r.notes.push(cut(&n, r.note_max())),
                        None => r.note(&docs)?,
                    }
                    picks = Picks { read: more, grep: Vec::new() };
                    continue;
                }
            }
        }
        r.note(&docs)?;
        if last || r.short_of_time() {
            break;
        }
        picks = r.plan(round + 1)?;
        if picks.read.is_empty() && picks.grep.is_empty() {
            break;
        }
    }
    match r.answer(&[], false)? {
        Said::Done(a) => Ok(a),
        Said::More(..) => Err("the model asked to read on after its last round".into()),
    }
}

impl Run<'_> {
    fn check(&self) -> Result<(), String> {
        if self.cx.stop.load(Ordering::SeqCst) {
            return Err(STOPPED.into());
        }
        if Instant::now() >= self.cx.deadline {
            return Err(self.cx.conn.fail(Sent::Late));
        }
        Ok(())
    }

    /// A quarter of the read's time is kept for the answer: note-taking stops short of it.
    fn short_of_time(&self) -> bool {
        Instant::now() + self.reserve >= self.cx.deadline
    }

    fn post(&mut self, body: Value) -> Result<Value, Sent> {
        if self.calls >= CALLS {
            return Err(Sent::Failed(format!("the read sent its {CALLS} requests without an answer")));
        }
        self.calls += 1;
        self.cx.conn.post(body, self.cx.stop, self.cx.deadline)
    }

    fn reply(&self, got: Result<Value, Sent>) -> Result<Reply, String> {
        let v = got.map_err(|e| self.cx.conn.fail(e))?;
        Talk::with(self.cx.conn.format, "", Vec::new(), "").read(&v)
    }

    fn too_small(&self) -> String {
        format!("{}'s context window is {} tokens, too small for this read even in pieces. {}",
            self.cx.conn.model, tokens(self.window.tokens), fix(&self.window))
    }

    fn note_max(&self) -> usize {
        (self.room / 6).clamp(200, 4000)
    }

    /// The notes so far, one line each, in at most `max` bytes.
    fn notes_text(&self, max: usize) -> String {
        let mut out = String::new();
        for (i, n) in self.notes.iter().enumerate() {
            let line = format!("- {n}\n");
            if wire(&out) + wire(&line) > max {
                out.push_str(&format!("- [… {} more notes left out]\n", self.notes.len() - i));
                break;
            }
            out.push_str(&line);
        }
        out
    }

    fn walk_step(&self, name: &str, args: Value) {
        if let (Some(w), Some((t, i))) = (self.cx.watch, step(name, &args)) {
            w(&t, &i);
        }
    }

    // ---------- plan ----------

    fn plan_text(&self, round: usize, tree: &str, notes: &str) -> String {
        let mut t = format!("The request:\n\n{}\n\nThe project's files:\n{tree}", self.cx.prompt);
        if !self.whole {
            t.push_str("[… the project has more files than this list]\n");
        }
        if !notes.is_empty() {
            t.push_str(&format!("\nNotes from what was read so far:\n{notes}"));
        }
        t.push_str("\nChoose what to read for this request: at most 12 files, by path from the list or by a glob such as src/**/*.toml, \
and if it helps, regular expressions to search every file for. Answer with only a JSON object: {\"read\": [\"path\", ...], \"grep\": [\"pattern\", ...]}.");
        if round > 1 {
            t.push_str(" If the notes already answer the request, answer {\"read\": []}.");
        }
        if self.tools {
            t.push_str(" You may look first: list a folder, find files by glob or search them.");
        }
        t
    }

    fn plan_tools(&self) -> Vec<Spec> {
        if !self.tools {
            return Vec::new();
        }
        specs().into_iter().filter(|s| s.0 != "read_file").collect()
    }

    /// One plan turn's request: the notes and the last turn's tool results get a third of what is
    /// left each, the tree the rest, folded until the whole body fits the room.
    fn plan_body(&self, round: usize, turn: Turn, prev: Option<&(Value, Results)>) -> Result<Value, String> {
        let schema = plan_schema();
        let fill = Fill { schema: &schema, about: "Give the files to read." };
        let build = |tree: &str, notes: usize, results: usize| {
            let words = turn == Turn::Final { typed: false };
            let text = self.plan_text(round, tree, &self.notes_text(notes));
            let mut talk = Talk::with(self.cx.conn.format, PLAN_SYSTEM, self.plan_tools(), &if words { with_instruction(&text, &schema) } else { text });
            if let Some((keep, done)) = prev {
                talk.messages.push(keep.clone());
                let each = results / done.len().max(1);
                talk.results(done.iter().map(|(id, r)| (id.clone(), r.as_ref().map(|t| cut(t, each)).map_err(|e| cut(e, each)))).collect());
            }
            talk.body(&self.cx.conn.model, turn, Some(&fill))
        };
        let free = self.room.saturating_sub(build("", 0, 0).to_string().len());
        let (notes, results) = (if self.notes.is_empty() { 0 } else { free / 3 }, if prev.is_some() { free / 3 } else { 0 });
        let mut allow = self.room.saturating_sub(build("", notes, results).to_string().len());
        for _ in 0..4 {
            let tree = render_tree(&self.files, allow).ok_or_else(|| self.too_small())?;
            let body = build(&tree, notes, results);
            let n = body.to_string().len();
            if n <= self.room {
                return Ok(body);
            }
            allow = allow.saturating_sub(n - self.room + 64);
        }
        Err(self.too_small())
    }

    fn picks_of(&self, v: &Value) -> Picks {
        let read = ["read", "files", "paths"].iter().map(|k| strings(&v[k])).find(|r| !r.is_empty()).unwrap_or_default();
        Picks { read, grep: strings(&v["grep"]) }
    }

    /// Paths from the tree that a reply names in prose, for a model that wrote no JSON.
    fn picks_in(&self, text: &str) -> Picks {
        let known: HashSet<&str> = self.files.iter().map(|f| f.0.as_str()).collect();
        let mut read = Vec::new();
        for w in text.split(|c: char| c.is_whitespace() || "\"'`,;()[]{}<>".contains(c)) {
            let w = w.trim_start_matches("./").trim_end_matches(['.', ':']);
            if known.contains(w) && !read.iter().any(|r| r == w) {
                read.push(w.to_string());
            }
        }
        Picks { read, grep: Vec::new() }
    }

    fn plan(&mut self, round: usize) -> Result<Picks, String> {
        let mut prev: Option<(Value, Results)> = None;
        let (mut typed, mut last) = (true, false);
        for t in 1..=PLAN_TURNS {
            self.check()?;
            last |= t == PLAN_TURNS;
            let reply = loop {
                let turn = if last { Turn::Final { typed } } else { Turn::Explore };
                let body = self.plan_body(round, turn, prev.as_ref())?;
                match self.post(body) {
                    Err(Sent::Status(code, _)) if schema_refused(code) && self.tools && prev.is_none() => self.tools = false,
                    Err(Sent::Status(code, _)) if schema_refused(code) && turn == (Turn::Final { typed: true }) => typed = false,
                    got => break self.reply(got)?,
                }
            };
            if let Some(a) = reply.answer {
                return Ok(self.picks_of(&a));
            }
            if !reply.calls.is_empty() && !last {
                let halt = || self.cx.stop.load(Ordering::SeqCst) || Instant::now() >= self.cx.deadline;
                let done = reply.calls.into_iter().map(|c| {
                    let out = c.args.and_then(|a| {
                        self.walk_step(&c.name, a.clone());
                        if c.name == "read_file" {
                            return Err("read_file is not offered here: name the file in your answer and Episko reads it".into());
                        }
                        self.cx.jail.run(&c.name, &a, &halt)
                    });
                    (c.id, out)
                }).collect();
                self.check()?;
                prev = Some((reply.keep, done));
                continue;
            }
            if let Some(j) = json_in(&reply.text) {
                return Ok(self.picks_of(&j));
            }
            let named = self.picks_in(&reply.text);
            if !named.read.is_empty() || last {
                return Ok(named);
            }
            // Prose that names no file: the next turn asks with the typed answer it must fill.
            (prev, last) = (None, true);
        }
        Ok(Picks::default())
    }

    // ---------- read ----------

    /// The files one pick names: itself, or what a glob or a folder holds. A refusal is a note.
    fn resolve_pick(&mut self, p: &str) -> Vec<String> {
        let cx = self.cx;
        let halt = || cx.stop.load(Ordering::SeqCst) || Instant::now() >= cx.deadline;
        let pattern = match p {
            p if p.contains(['*', '?', '{']) => p.to_string(),
            p => match cx.jail.resolve(p) {
                Ok((real, rel)) if real.is_dir() => if rel == "." { "*".into() } else { format!("{rel}/*") },
                Ok((_, rel)) => return vec![rel],
                Err(e) => { self.notes.push(e); return Vec::new(); }
            },
        };
        self.walk_step("glob", json!({ "pattern": pattern }));
        match cx.jail.glob(&pattern, &halt) {
            Ok(list) => list.lines().filter(|l| !l.starts_with("[…") && !l.starts_with("no file matches")).map(String::from).collect(),
            Err(e) => { self.notes.push(e); Vec::new() }
        }
    }

    fn gather(&mut self, picks: &Picks) -> Result<Vec<Doc>, String> {
        let cx = self.cx;
        let halt = || cx.stop.load(Ordering::SeqCst) || Instant::now() >= cx.deadline;
        let mut want: Vec<String> = Vec::new();
        for p in picks.read.iter().take(PICKS * 2) {
            self.check()?;
            let p = p.trim().trim_start_matches("./");
            if !p.is_empty() {
                want.extend(self.resolve_pick(p));
            }
        }
        let mut seen = HashSet::new();
        want.retain(|w| !self.read.contains(w) && seen.insert(w.clone()));
        let mut docs = Vec::new();
        for rel in want.into_iter().take(PICKS) {
            self.check()?;
            if self.spent >= self.budget {
                self.notes.push("[the read's byte budget is spent: nothing more was read]".into());
                break;
            }
            self.walk_step("read_file", json!({ "path": rel }));
            match cx.jail.numbered(&rel, PER_FILE.min(self.budget - self.spent)) {
                Ok((rel, text)) => {
                    self.spent += text.len();
                    self.read.insert(rel.clone());
                    docs.push(Doc { name: rel, text });
                }
                Err(e) => self.notes.push(e),
            }
        }
        for g in picks.grep.iter().take(GREPS) {
            self.check()?;
            if !self.read.insert(format!("search {g}")) {
                continue;
            }
            self.walk_step("grep", json!({ "pattern": g }));
            match cx.jail.grep(g, None, &halt) {
                Ok(t) => docs.push(Doc { name: format!("the search for {g}"), text: t + "\n" }),
                Err(e) => self.notes.push(format!("the search for {g}: {e}")),
            }
        }
        Ok(docs)
    }

    // ---------- answer ----------

    fn answer_body(&self, docs: &[Doc], more: bool, typed: bool) -> Value {
        let text = |notes: &str| {
            let mut t = self.cx.prompt.to_string();
            if !notes.is_empty() {
                t.push_str(&format!("\n\nNotes taken from the project's files:\n{notes}"));
            }
            if !docs.is_empty() {
                t.push_str("\n\nThe files read for this request, with line numbers:\n");
                for d in docs {
                    t.push_str(&format!("\n=== {} ===\n{}", d.name, d.text));
                }
            }
            if notes.is_empty() && docs.is_empty() {
                t.push_str("\n\nNothing in the project could be read for this.");
            }
            t.push_str("\n\nNow answer the request at the top, in exactly the form it asks for.");
            if more {
                t.push_str(" If these are not enough to answer, reply instead with only a JSON object \
{\"more\": [\"path\", ...], \"notes\": \"what these files show for the request, with paths and line numbers\"}, and Episko reads those files too.");
            }
            match (self.cx.schema, typed) {
                (Some(s), false) => with_instruction(&t, s),
                _ => t,
            }
        };
        let fill = self.cx.schema.map(|schema| Fill { schema, about: "Give the answer." });
        let build = |notes: &str| Talk::with(self.cx.conn.format, ANSWER_SYSTEM, Vec::new(), &text(notes)).body(&self.cx.conn.model, Turn::Final { typed }, fill.as_ref());
        let free = self.room.saturating_sub(build("").to_string().len());
        build(&self.notes_text(free.saturating_sub(64)))
    }

    /// Whether the chosen files go to the answer whole, beside the notes, in one request.
    fn fits(&self, docs: &[Doc]) -> bool {
        let typed = self.cx.schema.is_none();
        self.answer_body(docs, true, typed).to_string().len() <= self.room
    }

    fn answer(&mut self, docs: &[Doc], more: bool) -> Result<Said, String> {
        self.check()?;
        let mut typed = self.cx.schema.is_some();
        let reply = loop {
            match self.post(self.answer_body(docs, more, typed)) {
                Err(Sent::Status(code, _)) if typed && schema_refused(code) => typed = false,
                got => break self.reply(got)?,
            }
        };
        if let Some(a) = reply.answer {
            return Ok(Said::Done(Answer { text: a.to_string(), json: Some(a) }));
        }
        let text = reply.text.trim().to_string();
        if more {
            if let Some(j) = json_in(&text).filter(|j| !strings(&j["more"]).is_empty()) {
                return Ok(Said::More(strings(&j["more"]), j["notes"].as_str().map(str::trim).filter(|n| !n.is_empty()).map(String::from)));
            }
        }
        match self.cx.schema {
            None if text.is_empty() => Err("the answer was empty".into()),
            None => Ok(Said::Done(Answer { text, json: None })),
            Some(_) => match json_in(&text) {
                Some(j) => Ok(Said::Done(Answer { text, json: Some(j) })),
                None if typed => {
                    let again = self.post(self.answer_body(docs, false, false));
                    let t = self.reply(again)?.text.trim().to_string();
                    let j = json_in(&t).ok_or("the answer filled no schema")?;
                    Ok(Said::Done(Answer { text: t, json: Some(j) }))
                }
                None => Err("the answer filled no schema".into()),
            },
        }
    }

    // ---------- notes ----------

    fn note_body(&self, label: &str, part: &str) -> Value {
        let text = format!("The request the notes are for:\n\n{}\n\n{label}, with line numbers:\n{part}\n\
Write down only what this shows that the request needs, each fact with its line numbers, in a few lines. \
If nothing here matters for it, write only NONE.", self.cx.prompt);
        Talk::with(self.cx.conn.format, NOTE_SYSTEM, Vec::new(), &text).body(&self.cx.conn.model, Turn::Final { typed: false }, None)
    }

    /// One request per file, or per part of a file too large for one, each answered with notes.
    fn note(&mut self, docs: &[Doc]) -> Result<(), String> {
        let longest = docs.iter().map(|d| d.name.len()).max().unwrap_or(0) + 20;
        let allow = self.room.saturating_sub(self.note_body(&"x".repeat(longest), "").to_string().len() + 64);
        if allow < MIN_PART {
            return Err(self.too_small());
        }
        for d in docs {
            let parts = split(&d.text, allow);
            for (i, part) in parts.iter().enumerate() {
                if self.calls + 2 >= CALLS || self.short_of_time() {
                    self.notes.push(format!("[{} and what follows were not read: the read's time or request limit]", d.name));
                    return Ok(());
                }
                self.check()?;
                let label = if parts.len() > 1 { format!("{} (part {} of {})", d.name, i + 1, parts.len()) } else { d.name.clone() };
                let got = self.post(self.note_body(&label, part));
                let t = self.reply(got)?.text.trim().to_string();
                if !t.is_empty() && !t.to_uppercase().starts_with("NONE") {
                    self.notes.push(format!("{label}: {}", cut(&t, self.note_max())));
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::headless::{BackendSpec, Watch};
    use crate::headless_tools::{read, Jail, BUDGET, MAX_TURNS};
    use crate::headless_window::{Basis, Server};
    use std::path::PathBuf;
    use std::sync::atomic::AtomicBool;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    type Seen = Arc<Mutex<Vec<(String, usize, Value)>>>;
    type Script = Box<dyn FnMut(&str, usize, &Value) -> Value + Send>;

    fn kind(b: &Value) -> String {
        let sys = b["system"].as_str().or_else(|| b["messages"][0]["content"].as_str()).unwrap_or_default();
        [(PLAN_SYSTEM, "plan"), (NOTE_SYSTEM, "note"), (ANSWER_SYSTEM, "answer")].iter()
            .find(|(s, _)| *s == sys).map_or("other", |(_, k)| k).to_string()
    }

    /// A local API answering by the kind of call (plan, note, answer) and its count; `/api/ps`
    /// reports `ctx` for the model when given, every other probe is a 404.
    fn fake(ctx: Option<u32>, mut script: Script) -> (String, Seen) {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let port = server.server_addr().to_ip().unwrap().port();
        let seen = Seen::default();
        let log = seen.clone();
        std::thread::spawn(move || {
            let mut counts: BTreeMap<String, usize> = BTreeMap::new();
            while let Ok(Some(mut req)) = server.recv_timeout(Duration::from_secs(20)) {
                let mut body = String::new();
                let _ = req.as_reader().read_to_string(&mut body);
                let url = req.url().to_string();
                let r = if url == "/api/ps" && ctx.is_some() {
                    json!({ "models": [{ "name": "m-small:latest", "model": "m-small:latest", "context_length": ctx }] })
                } else if url.ends_with("/chat/completions") || url.ends_with("/v1/messages") {
                    let v: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
                    let k = kind(&v);
                    let n = counts.entry(k.clone()).or_default();
                    *n += 1;
                    log.lock().unwrap().push((k.clone(), body.len(), v.clone()));
                    script(&k, *n, &v)
                } else {
                    json!({ "__status": 404 })
                };
                if let Some(ms) = r["__hang"].as_u64() { std::thread::sleep(Duration::from_millis(ms)); }
                let code = r["__status"].as_u64().unwrap_or(200) as u16;
                let _ = req.respond(tiny_http::Response::from_string(r.to_string()).with_status_code(code));
            }
        });
        (format!("http://127.0.0.1:{port}"), seen)
    }

    fn api(format: &str, base: &str, window: Option<u32>) -> BackendSpec {
        let w = window.map_or(String::new(), |w| format!(r#","contextWindow":{w}"#));
        serde_json::from_str(&format!(r#"{{"kind":"api","entryId":"plan-test","format":"{format}","baseUrl":"{base}","strong":"m-small"{w}}}"#)).unwrap()
    }

    fn says(format: &str, t: &str) -> Value {
        match format {
            "openai" => json!({ "choices": [{ "message": { "role": "assistant", "content": t }, "finish_reason": "stop" }] }),
            _ => json!({ "content": [{ "type": "text", "text": t }], "stop_reason": "end_turn" }),
        }
    }

    /// What the call sent as its user text, either format.
    fn sent(b: &Value) -> String {
        let m = b["messages"].as_array().unwrap();
        m.iter().filter(|m| m["role"] == "user").map(|m| match &m["content"] {
            Value::String(s) => s.clone(),
            c => c.as_array().into_iter().flatten().filter_map(|b| b["text"].as_str()).collect(),
        }).collect()
    }

    /// The jail's test project, plus 300 generated files and a 1,000-line file far past a 4k window.
    fn project() -> PathBuf {
        let root = crate::testutil::scratch_dir().join("proj");
        for d in [root.join("sub"), root.join("gen"), root.join(".git"), root.parent().unwrap().join("out")] {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::write(root.join("a.txt"), "hello\nworld\nhello again\n").unwrap();
        std::fs::write(root.join("sub/b.txt"), "deploy: fly\n").unwrap();
        std::fs::write(root.join(".env"), "TOKEN=hunter2\n").unwrap();
        std::fs::write(root.parent().unwrap().join("out/secret.txt"), "hunter2\n").unwrap();
        for i in 0..300 {
            std::fs::write(root.join(format!("gen/file_{i:03}.txt")), "x\n".repeat(400)).unwrap();
        }
        let big: String = (1..=1000).map(|i| if i == 777 { "region = \"fra\" # deploy target\n".to_string() } else { format!("filler line {i:04} of the long file\n") }).collect();
        std::fs::write(root.join("big.txt"), big).unwrap();
        root
    }

    const LIM: Limits = Limits { turns: MAX_TURNS, budget: BUDGET, timeout: Duration::from_secs(30) };

    fn go(spec: &BackendSpec, root: &std::path::Path, prompt: &str, schema: Option<&Value>, stop: &AtomicBool, watch: Watch) -> Result<Answer, String> {
        read(spec, &root.to_string_lossy(), prompt, schema, stop, watch, &LIM)
    }

    #[test]
    fn a_4k_window_reads_a_large_project_through_notes_and_no_request_outgrows_it() {
        let root = project();
        let script: Script = Box::new(|k, _, b| match k {
            "plan" => says("openai", r#"{"read": ["big.txt", "a.txt", "gen/*.none", "../out/secret.txt", ".env"], "grep": ["deploy target"]}"#),
            "note" if sent(b).contains("deploy target") => says("openai", "line 777: the region is fra"),
            "note" => says("openai", "NONE"),
            _ => says("openai", "It deploys to fra."),
        });
        let (base, seen) = fake(Some(4096), script);
        let steps = Mutex::new(Vec::new());
        let w = |t: &str, _: &Value| steps.lock().unwrap().push(t.to_string());
        let a = go(&api("openai", &format!("{base}/v1"), Some(200_000)), &root, "Where does it deploy?", None, &AtomicBool::new(false), Some(&w)).unwrap();
        assert_eq!(a.text, "It deploys to fra.", "the running model's 4k beat the entry's 200k");
        let seen = seen.lock().unwrap();
        let room = room(4096);
        assert!(seen.iter().all(|(_, n, _)| *n <= room), "{:?}", seen.iter().map(|s| (s.0.clone(), s.1)).collect::<Vec<_>>());
        let kinds: Vec<&str> = seen.iter().map(|s| s.0.as_str()).collect();
        assert_eq!(kinds.first(), Some(&"plan"));
        assert_eq!(kinds.last(), Some(&"answer"));
        assert!(kinds.iter().filter(|k| **k == "note").count() > 4, "big.txt went in parts: {kinds:?}");
        let plan = sent(&seen[0].2);
        assert!(plan.contains("gen/ (300 files") && plan.contains("big.txt (") && !plan.contains("gen/file_001"), "{plan}");
        assert!(seen[0].2.get("tools").is_none(), "a 4k plan has no room for tools");
        let answer = sent(&seen.last().unwrap().2);
        assert!(answer.contains("the region is fra") && !answer.contains("filler line"), "the answer gets notes, not the file: {answer}");
        assert!(answer.contains("outside the project") && answer.contains("secret"), "refusals become notes");
        assert!(seen.iter().all(|s| !s.2.to_string().contains("hunter2")));
        let steps = steps.lock().unwrap();
        assert!(steps.contains(&"Read".to_string()) && steps.contains(&"Glob".to_string()) && steps.contains(&"Grep".to_string()), "{steps:?}");
    }

    #[test]
    fn files_that_fit_go_to_the_answer_whole_on_anthropic() {
        let root = project();
        let script: Script = Box::new(|k, _, _| match k {
            "plan" => says("anthropic", "I will read a.txt and sub/b.txt first."),
            _ => says("anthropic", "It says hello and deploys on fly."),
        });
        let (base, seen) = fake(None, script);
        let a = go(&api("anthropic", &base, None), &root, "What does it say?", None, &AtomicBool::new(false), None).unwrap();
        assert_eq!(a.text, "It says hello and deploys on fly.");
        let seen = seen.lock().unwrap();
        assert_eq!(seen.iter().map(|s| s.0.as_str()).collect::<Vec<_>>(), ["plan", "answer"], "paths named in prose are a plan too");
        let plan = &seen[0].2;
        assert_eq!(plan["system"], PLAN_SYSTEM);
        assert!(plan["tools"].as_array().is_some_and(|t| t.iter().any(|t| t["name"] == "glob")), "an assumed 32k plan may look around");
        let answer = &seen[1].2;
        assert_eq!((answer["system"].as_str(), answer.get("tools")), (Some(ANSWER_SYSTEM), None));
        let text = sent(answer);
        assert!(text.contains("3\thello again") && text.contains("=== sub/b.txt ===") && text.contains("{\"more\""), "{text}");
    }

    #[test]
    fn a_follow_up_round_carries_notes_never_the_earlier_files() {
        let root = project();
        let script: Script = Box::new(|k, n, _| match (k, n) {
            ("plan", _) => says("openai", r#"{"read": ["a.txt"]}"#),
            ("answer", 1) => says("openai", r#"{"more": ["sub/b.txt"], "notes": "a.txt lines 1-3 greet twice"}"#),
            ("answer", 2) => says("openai", r#"{"more": ["big.txt"]}"#),
            ("note", _) => says("openai", "sub/b.txt line 1: deploys on fly"),
            _ => says("openai", "Greets, then deploys on fly."),
        });
        let (base, seen) = fake(None, script);
        let a = go(&api("openai", &base, Some(32_768)), &root, "What does it do?", None, &AtomicBool::new(false), None).unwrap();
        assert_eq!(a.text, "Greets, then deploys on fly.");
        let seen = seen.lock().unwrap();
        let kinds: Vec<&str> = seen.iter().map(|s| s.0.as_str()).collect();
        assert_eq!(kinds, ["plan", "answer", "answer", "note", "answer"], "asked for more without notes, so its file becomes one; the third round may not ask");
        let second = sent(&seen[2].2);
        assert!(second.contains("a.txt lines 1-3 greet twice") && second.contains("deploy: fly") && !second.contains("hello again"), "{second}");
        let last = sent(&seen[4].2);
        assert!(last.contains("deploys on fly") && !last.contains("deploy: fly") && !last.contains("{\"more\""), "{last}");
    }

    #[test]
    fn a_plan_looks_around_with_only_its_last_results_then_must_give_its_list() {
        let root = project();
        let script: Script = Box::new(|k, n, _| match (k, n) {
            ("plan", 1) => json!({ "choices": [{ "message": { "role": "assistant", "content": null, "tool_calls": [
                { "id": "g1", "type": "function", "function": { "name": "glob", "arguments": "{\"pattern\":\"*.txt\"}" } },
                { "id": "r1", "type": "function", "function": { "name": "read_file", "arguments": "{\"path\":\"a.txt\"}" } }] } }] }),
            ("plan", 2) => says("openai", "Hmm, let me think."),
            ("plan", _) => says("openai", r#"{"read": ["sub/b.txt"]}"#),
            _ => says("openai", "fly"),
        });
        let (base, seen) = fake(None, script);
        let a = go(&api("openai", &base, None), &root, "Where?", None, &AtomicBool::new(false), None).unwrap();
        assert_eq!(a.text, "fly");
        let seen = seen.lock().unwrap();
        let roles = |i: usize| seen[i].2["messages"].as_array().unwrap().iter().map(|m| m["role"].as_str().unwrap()).collect::<Vec<_>>();
        assert_eq!(roles(1), ["system", "user", "assistant", "tool", "tool"]);
        let tools = seen[1].2["messages"].as_array().unwrap();
        assert!(tools[3]["content"].as_str().unwrap().contains("big.txt") && tools[4]["content"].as_str().unwrap().contains("not offered here"));
        assert_eq!(roles(2), ["system", "user"], "the last turn starts over, without the earlier results");
        assert!(seen[2].2.get("response_format").is_some() && seen[2].2["tool_choice"] == "none");
        assert!(seen.iter().all(|(_, n, _)| *n <= room(crate::headless_window::ASSUMED)));
    }

    #[test]
    fn a_stop_ends_the_read_in_the_middle_of_its_notes() {
        let root = project();
        let script: Script = Box::new(|k, _, _| match k {
            "plan" => says("openai", r#"{"read": ["big.txt"]}"#),
            _ => json!({ "__hang": 8_000 }),
        });
        let (base, seen) = fake(Some(4096), script);
        let stop = Arc::new(AtomicBool::new(false));
        let (flag, watcher) = (stop.clone(), seen.clone());
        std::thread::spawn(move || {
            while !watcher.lock().unwrap().iter().any(|s| s.0 == "note") { std::thread::sleep(Duration::from_millis(20)); }
            flag.store(true, Ordering::SeqCst);
        });
        let t = Instant::now();
        assert_eq!(go(&api("openai", &base, None), &root, "x", None, &stop, None).unwrap_err(), STOPPED);
        assert!(t.elapsed() < Duration::from_secs(5), "{:?}", t.elapsed());
    }

    #[test]
    fn a_window_too_small_to_plan_says_so_and_sends_nothing() {
        let root = project();
        let (base, seen) = fake(None, Box::new(|_, _, _| json!({})));
        let e = go(&api("openai", &base, Some(1024)), &root, &"Read it all. ".repeat(300), None, &AtomicBool::new(false), None).unwrap_err();
        assert!(e.contains("1,024 tokens") && e.contains("Context window"), "{e}");
        assert!(seen.lock().unwrap().is_empty());
    }

    #[test]
    fn a_schema_is_typed_on_both_formats_and_asked_in_words_when_refused() {
        let root = project();
        let schema = json!({ "type": "object", "required": ["runs"], "properties": { "runs": { "type": "string" } } });
        let script: Script = Box::new(|k, n, _| match (k, n) {
            ("plan", 1) => json!({ "__status": 400, "error": { "message": "tools are not supported" } }),
            ("plan", _) => says("openai", r#"{"read": ["sub/b.txt"]}"#),
            ("answer", 1) => json!({ "__status": 422 }),
            _ => says("openai", r#"Here: {"runs": "fly"}"#),
        });
        let (base, seen) = fake(None, script);
        let a = go(&api("openai", &base, None), &root, "Where?", Some(&schema), &AtomicBool::new(false), None).unwrap();
        assert_eq!(a.json, Some(json!({ "runs": "fly" })));
        let seen = seen.lock().unwrap();
        assert!(seen[0].2.get("tools").is_some() && seen[1].2.get("tools").is_none(), "a server refusing tools plans without them");
        assert!(seen[2].2.get("response_format").is_some() && seen[3].2.get("response_format").is_none());
        assert!(sent(&seen[3].2).contains("JSON Schema"));

        let script: Script = Box::new(|k, _, _| match k {
            "plan" => json!({ "content": [{ "type": "tool_use", "id": "p1", "name": "answer", "input": { "read": ["sub/b.txt"] } }] }),
            _ => json!({ "content": [{ "type": "tool_use", "id": "a1", "name": "answer", "input": { "runs": "fly" } }] }),
        });
        let (base, seen) = fake(None, script);
        let a = go(&api("anthropic", &base, None), &root, "Where?", Some(&schema), &AtomicBool::new(false), None).unwrap();
        assert_eq!(a.json, Some(json!({ "runs": "fly" })));
        let answer = &seen.lock().unwrap()[1].2;
        assert_eq!(answer["tool_choice"], json!({ "type": "tool", "name": "answer" }));
        assert_eq!(answer["tools"][0]["input_schema"], schema);
    }

    #[test]
    fn the_tree_folds_big_folders_until_it_fits() {
        let mut files: Vec<(String, u64)> = vec![("README.md".into(), 900), ("src/main.rs".into(), 5_000), ("src/lib/a.rs".into(), 40)];
        files.extend((0..200).map(|i| (format!("vendor/pkg{i}/x.js"), 3_000)));
        let all = render_tree(&files, 1 << 20).unwrap();
        assert!(all.contains("vendor/pkg7/x.js (3 KB)") && all.contains("src/lib/a.rs (40 B)"));
        let small = render_tree(&files, 400).unwrap();
        assert!(small.len() <= 400, "{}", small.len());
        assert!(small.contains("README.md (900 B)") && small.contains("vendor/ (200 files, 586 KB)") && small.contains("src/main.rs"), "{small}");
        assert!(!small.contains("pkg7"));
        assert_eq!(render_tree(&files, 20), None, "not even the top level fits");
        assert_eq!(render_tree(&[], 100).as_deref(), Some("(no files)\n"));
        let parts = split(&"0123456789\n".repeat(100), 120);
        assert!(parts.len() > 5 && parts.iter().all(|p| wire(p) <= 120) && parts.concat() == "0123456789\n".repeat(100));
    }

    #[test]
    fn the_tree_never_lists_what_the_jail_hides() {
        let root = project();
        let (files, whole) = Jail::new(&root.to_string_lossy()).unwrap().files(&|| false);
        assert!(whole);
        assert!(files.iter().any(|f| f.0 == "big.txt" && f.1 > 30_000));
        assert!(!files.iter().any(|f| f.0.contains(".env") || f.0.starts_with(".git") || f.0.contains("secret")), "{files:?}");
        assert!(fix(&Window { tokens: 4096, server: Some(Server::Ollama), basis: Basis::Running }).contains("OLLAMA_CONTEXT_LENGTH"));
    }
}
