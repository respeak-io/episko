//! `read_agent` on an API with a small window (docs/headless.md § The API read-agent): the model
//! plans from a folded file tree, Episko reads what it chose through ./headless_tools' jail, and
//! only notes carry from one call to the next, so no request grows with the project.

use std::collections::{BTreeMap, BTreeSet, HashSet, VecDeque};
use std::sync::atomic::Ordering;
use std::time::Instant;

use serde_json::{json, Value};

use crate::headless::{Answer, ApiFormat, STOPPED};
use crate::headless_api::{json_in, schema_refused, with_instruction, Sent};
use crate::headless_tools::{specs, step, Ctx, Fill, Limits, Reply, Results, Spec, Talk, Turn};
use crate::headless_window::{fix, room, tokens, Window};

const ROUNDS: usize = 3; // the first read and two follow-ups
const PICKS: usize = 12; // files one round reads
const GREPS: usize = 4;
const PLAN_TURNS: usize = 3;
const CALLS: usize = 40; // requests one read sends at most
const ANSWER: usize = 2; // of those, kept for the answer and its retry in words
const ROUND: usize = PLAN_TURNS + 3; // what a further round takes: a plan, its retries, one note
const PER_FILE: usize = 256 * 1024;
const MIN_PART: usize = 1024; // bytes of a file one note call must at least carry
const MIN_NOTE: usize = 200; // bytes one note may always take
/// Below this window the plan gets no tools: their definitions alone would crowd out the tree.
const PLAN_TOOLS: u32 = 16_384;

const PLAN_SYSTEM: &str = "You plan a read-only look at one software project, to answer a request about it. \
You see the project's files with their sizes; a folder shown as `dir/ (N files, size)` holds more than fits here. \
Episko reads the files you choose and shows them to you, or notes taken from them. \
Give every path relative to the project. Files that may hold secrets and git's internals are never read.";
const NOTE_SYSTEM: &str = "You take notes from one software project's files, for a later answer to a request about it. \
Write only facts the text shows, each with its line numbers, in a few short lines.";
const MERGE_SYSTEM: &str = "You shorten notes taken from one software project's files, for a later answer to a request about it. \
Keep every fact the request needs, with its file and line numbers, and add nothing.";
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

/// The start of `s`, as much as takes `max` bytes in a request with the … that marks the cut.
fn trim(s: &str, max: usize) -> String {
    if wire(s) <= max {
        return s.to_string();
    }
    let (mut out, mut n) = (String::new(), '…'.len_utf8());
    for c in s.chars() {
        n += wire(c.encode_utf8(&mut [0; 4]));
        if n > max {
            break;
        }
        out.push(c);
    }
    if out.is_empty() { out } else { out + "…" }
}

/// What a note adds to a request as a line of its own: `- `, the note, an escaped newline.
fn line(n: &str) -> usize {
    wire(n) + 4
}

/// The notes as lines in at most `max` bytes. When they need more, the long ones are shortened to
/// an equal share, so no file's note is left out for being late.
fn fair(notes: &[String], max: usize) -> String {
    let mut lens: Vec<usize> = notes.iter().map(|n| line(n)).collect();
    lens.sort_unstable();
    let (mut left, mut cap) = (max, usize::MAX);
    for (i, l) in lens.iter().enumerate() {
        let each = left / (lens.len() - i);
        if *l > each {
            cap = each;
            break;
        }
        left -= l;
    }
    notes.iter().map(|n| trim(n, cap.saturating_sub(4))).filter(|n| !n.is_empty()).map(|n| format!("- {n}\n")).collect()
}

/// A note that is the word NONE alone, however it is dressed: "None of these tasks …" is a fact.
fn nothing(t: &str) -> bool {
    let t = t.trim_matches(|c: char| !c.is_alphanumeric());
    t.is_empty() || t.eq_ignore_ascii_case("none")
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

impl Picks {
    fn empty(&self) -> bool {
        self.read.is_empty() && self.grep.is_empty()
    }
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
    notices: Vec<String>, // refusals and limits, apart from the notes so they never crowd out a fact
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
        notices: Vec::new(), read: HashSet::new(), spent: 0, calls: 0, tools: window.tokens >= PLAN_TOOLS };
    if r.share() < MIN_NOTE {
        return Err(r.too_small());
    }
    let mut picks = r.plan(1)?;
    for round in 1..=ROUNDS {
        let docs = r.gather(&picks)?;
        if r.fits(&docs) {
            // Asked for more, an answer may leave every file here to be noted.
            let more = round < ROUNDS && cx.schema.is_none() && !r.short_of_time() && r.spare(0) >= ROUND.max(docs.len() + 2);
            match r.answer(&docs, more)? {
                Said::Done(a) => return Ok(a),
                Said::More(more, notes) => {
                    match notes {
                        Some(n) => r.notes.push(trim(&n, r.note_max())),
                        None => r.note(&docs)?,
                    }
                    picks = Picks { read: more, grep: Vec::new() };
                    continue;
                }
            }
        }
        r.note(&docs)?;
        if round == ROUNDS || r.short_of_time() || r.spare(0) < ROUND {
            break;
        }
        picks = r.plan(round + 1)?;
        if picks.empty() {
            break;
        }
    }
    r.condense()?;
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
        (self.room / 6).clamp(MIN_NOTE, 4000)
    }

    /// Calls left beyond the answer's and those that merge the notes, were they `extra` bytes longer.
    fn spare(&self, extra: usize) -> usize {
        let merges = if self.facts() + extra <= self.share() { 0 } else { self.batches().len() + usize::from(extra > 0) };
        CALLS.saturating_sub(self.calls + ANSWER + merges)
    }

    fn notice(&mut self, n: String) {
        if !self.notices.contains(&n) {
            self.notices.push(n);
        }
    }

    fn facts(&self) -> usize {
        self.notes.iter().map(|n| line(n)).sum()
    }

    fn notices_max(&self, max: usize) -> usize {
        (self.room / 12).min(max / 3)
    }

    /// Refusals and limits, the newest first to stay, in a small part of `max`.
    fn notices_text(&self, max: usize) -> String {
        let mut left = self.notices_max(max);
        let mut keep: Vec<String> = Vec::new();
        for n in self.notices.iter().rev() {
            let t = format!("- {n}\n");
            if wire(&t) > left {
                break;
            }
            left -= wire(&t);
            keep.push(t);
        }
        keep.reverse();
        keep.concat()
    }

    fn notes_text(&self, max: usize) -> String {
        let said = self.notices_text(max);
        fair(&self.notes, max - wire(&said)) + &said
    }

    /// What the answer has room for in notes when no file goes along and the notices are full.
    fn share(&self) -> usize {
        let free = self.answer_free(&[], false).unwrap_or(0);
        free - self.notices_max(free)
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

    /// One plan turn's request. Of what is left, the last turn's tool results get a third and the
    /// notes half the rest; the tree folds into what remains, and takes theirs when it cannot.
    fn plan_body(&self, round: usize, turn: Turn, prev: Option<&(Value, Results)>) -> Result<Value, String> {
        let schema = plan_schema();
        let words = turn == Turn::Final { typed: false };
        // In words nothing may stay typed: Anthropic's `answer` is a tool, which the server refused.
        let fill = (!words).then_some(Fill { schema: &schema, about: "Give the files to read." });
        let build = |tree: &str, notes: usize, results: usize| {
            let text = self.plan_text(round, tree, &self.notes_text(notes));
            let mut talk = Talk::with(self.cx.conn.format, PLAN_SYSTEM, self.plan_tools(), &if words { with_instruction(&text, &schema) } else { text });
            if let Some((keep, done)) = prev {
                talk.messages.push(keep.clone());
                let each = results / done.len().max(1);
                talk.results(done.iter().map(|(id, r)| (id.clone(), r.as_ref().map(|t| cut(t, each)).map_err(|e| cut(e, each)))).collect());
            }
            talk.body(&self.cx.conn.model, turn, fill.as_ref())
        };
        let free = self.room.saturating_sub(build("", 0, 0).to_string().len());
        let results = if prev.is_some() { free / 3 } else { 0 };
        let notes = if self.notes.is_empty() && self.notices.is_empty() { 0 } else { (free - results) / 2 };
        for less in [1, 2, 8, usize::MAX] {
            let (notes, results) = (notes / less, results / less);
            let mut allow = self.room.saturating_sub(build("", notes, results).to_string().len());
            for _ in 0..4 {
                let Some(tree) = render_tree(&self.files, allow) else { break };
                let body = build(&tree, notes, results);
                let n = body.to_string().len();
                if n <= self.room {
                    return Ok(body);
                }
                allow = allow.saturating_sub(n - self.room + 64);
            }
        }
        Err(self.too_small())
    }

    fn picks_of(&self, v: &Value) -> Picks {
        let read = ["read", "files", "paths"].iter().map(|k| strings(&v[k])).find(|r| !r.is_empty()).unwrap_or_default();
        Picks { read, grep: strings(&v["grep"]) }
    }

    /// What a reply's object picks, if it has the shape. Nothing to read is an answer only once
    /// there are notes: in the first round it would leave the request to be answered from nothing.
    fn usable(&self, v: &Value, round: usize) -> Option<Picks> {
        Some(self.picks_of(v)).filter(|p| !p.empty() || (round > 1 && v["read"].as_array().is_some_and(Vec::is_empty)))
    }

    /// Paths from the tree that a reply names anywhere, for a model that wrote no usable JSON.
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
                if self.spare(0) == 0 {
                    return Ok(Picks::default());
                }
                let turn = if last { Turn::Final { typed } } else { Turn::Explore };
                let body = self.plan_body(round, turn, prev.as_ref())?;
                match self.post(body) {
                    Err(Sent::Status(code, _)) if schema_refused(code) && self.tools && prev.is_none() => self.tools = false,
                    Err(Sent::Status(code, _)) if schema_refused(code) && turn == (Turn::Final { typed: true }) => typed = false,
                    // Anthropic's format offers the answer as a tool on every turn, so this server takes no tool at all.
                    Err(Sent::Status(code, _)) if schema_refused(code) && turn == Turn::Explore && !self.tools && self.cx.conn.format == ApiFormat::Anthropic =>
                        (typed, last, prev) = (false, true, None),
                    got => break self.reply(got)?,
                }
            };
            if let Some(p) = reply.answer.as_ref().and_then(|a| self.usable(a, round)) {
                return Ok(p);
            }
            // Everything it said, a call it was not offered included, may still name a file.
            let mut said = reply.text.clone();
            said.extend(reply.answer.iter().chain(reply.calls.iter().filter_map(|c| c.args.as_ref().ok())).map(|v| format!("\n{v}")));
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
            if let Some(p) = json_in(&reply.text).and_then(|j| self.usable(&j, round)) {
                return Ok(p);
            }
            let named = self.picks_in(&said);
            if !named.read.is_empty() {
                return Ok(named);
            }
            if last {
                break;
            }
            // Nothing in it names a file: the next turn asks with the typed answer it must fill.
            (prev, last) = (None, true);
        }
        if round == 1 && !self.files.is_empty() {
            return Err(format!("{} named no file to read in this project, so it has nothing to answer from: a larger model may do better", self.cx.conn.model));
        }
        Ok(Picks::default())
    }

    // ---------- read ----------

    /// The files one pick names, and whether by its own path: itself, or what a glob or a folder
    /// holds. A refusal is a notice.
    fn resolve_pick(&mut self, p: &str) -> (Vec<String>, bool) {
        let cx = self.cx;
        let halt = || cx.stop.load(Ordering::SeqCst) || Instant::now() >= cx.deadline;
        let pattern = match p {
            p if p.contains(['*', '?', '{']) => p.to_string(),
            p => match cx.jail.resolve(p) {
                Ok((real, rel)) if real.is_dir() => if rel == "." { "*".into() } else { format!("{rel}/*") },
                Ok((_, rel)) => return (vec![rel], true),
                Err(e) => { self.notice(e); return (Vec::new(), true); }
            },
        };
        self.walk_step("glob", json!({ "pattern": pattern }));
        match cx.jail.glob(&pattern, &halt) {
            Ok(list) => (list.lines().filter(|l| !l.starts_with("[…") && !l.starts_with("no file matches")).map(String::from).collect(), false),
            Err(e) => { self.notice(e); (Vec::new(), false) }
        }
    }

    fn gather(&mut self, picks: &Picks) -> Result<Vec<Doc>, String> {
        let cx = self.cx;
        let halt = || cx.stop.load(Ordering::SeqCst) || Instant::now() >= cx.deadline;
        let (mut want, mut matched): (Vec<String>, Vec<String>) = Default::default();
        for p in picks.read.iter().take(PICKS * 2) {
            self.check()?;
            let p = p.trim().trim_start_matches("./");
            if !p.is_empty() {
                let (files, named) = self.resolve_pick(p);
                (if named { &mut want } else { &mut matched }).extend(files);
            }
        }
        want.append(&mut matched); // a glob never takes the place of a file named by its path
        let mut seen = HashSet::new();
        want.retain(|w| !self.read.contains(w) && seen.insert(w.clone()));
        if want.len() > PICKS {
            let rest = &want[PICKS..];
            let names = rest.iter().take(3).map(String::as_str).collect::<Vec<_>>().join(", ");
            self.notice(format!("[{} more chosen files were not read, such as {names}: name the ones you need]", rest.len()));
        }
        let mut docs = Vec::new();
        for rel in want.into_iter().take(PICKS) {
            self.check()?;
            if self.spent >= self.budget {
                self.notice("[the read's byte budget is spent: nothing more was read]".into());
                break;
            }
            self.walk_step("read_file", json!({ "path": rel }));
            match cx.jail.numbered(&rel, PER_FILE.min(self.budget - self.spent)) {
                Ok((rel, text)) => {
                    self.spent += text.len();
                    self.read.insert(rel.clone());
                    docs.push(Doc { name: rel, text });
                }
                Err(e) => self.notice(e),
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
                Err(e) => self.notice(format!("the search for {g}: {e}")),
            }
        }
        Ok(docs)
    }

    // ---------- answer ----------

    fn answer_with(&self, docs: &[Doc], notes: &str, more: bool, typed: bool) -> Value {
        let text = {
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
        let fill = self.cx.schema.filter(|_| typed).map(|schema| Fill { schema, about: "Give the answer." });
        Talk::with(self.cx.conn.format, ANSWER_SYSTEM, Vec::new(), &text).body(&self.cx.conn.model, Turn::Final { typed }, fill.as_ref())
    }

    /// Bytes left for notes beside these files, whichever way the schema is asked for. None when
    /// the files alone are too much.
    fn answer_free(&self, docs: &[Doc], more: bool) -> Option<usize> {
        let used = |typed| self.answer_with(docs, " ", more, typed).to_string().len();
        self.room.checked_sub(used(true).max(used(false)) + 64)
    }

    fn answer_body(&self, docs: &[Doc], more: bool, typed: bool) -> Value {
        self.answer_with(docs, &self.notes_text(self.answer_free(docs, more).unwrap_or(0)), more, typed)
    }

    /// Whether the chosen files go to the answer whole, beside every note in full, in one request.
    fn fits(&self, docs: &[Doc]) -> bool {
        self.answer_free(docs, true).is_some_and(|free| self.facts() + wire(&self.notices_text(free)) <= free)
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

    fn note_body(&self, label: &str, part: &str, ask: usize) -> Value {
        let text = format!("The request the notes are for:\n\n{}\n\n{label}, with line numbers:\n{part}\n\
Write down only what this shows that the request needs, each fact with its line numbers, in a few lines of at most {ask} characters in all. \
If nothing here matters for it, write only NONE.", self.cx.prompt);
        Talk::with(self.cx.conn.format, NOTE_SYSTEM, Vec::new(), &text).body(&self.cx.conn.model, Turn::Final { typed: false }, None)
    }

    /// One request per file, or per part of a file too large for one, each answered with notes. A
    /// note is asked to keep to its part of the answer's room; `condense` sees to one that does not.
    fn note(&mut self, docs: &[Doc]) -> Result<(), String> {
        let longest = docs.iter().map(|d| d.name.len()).max().unwrap_or(0) + 20;
        let allow = self.room.saturating_sub(self.note_body(&"x".repeat(longest), "", 9999).to_string().len() + 64);
        if allow < MIN_PART {
            return Err(self.too_small());
        }
        let mut queue: Vec<(String, String)> = Vec::new();
        for d in docs {
            let parts = split(&d.text, allow);
            let n = parts.len();
            queue.extend(parts.into_iter().enumerate().map(|(i, p)| (if n > 1 { format!("{} (part {} of {n})", d.name, i + 1) } else { d.name.clone() }, p)));
        }
        let n = queue.len().min(self.spare(0)).max(1); // as many as there are calls for
        let labels: usize = queue.iter().take(n).map(|q| line(&q.0) + 2).sum();
        let (share, most) = (self.share().saturating_sub(labels), self.note_max());
        let ask = (share / (self.notes.len() + n)).clamp(MIN_NOTE, most);
        for (label, part) in queue {
            if self.short_of_time() || self.spare(line(&label) + 2 + most) == 0 {
                self.notice(format!("[{label} and what follows were not read: the read's time or request limit]"));
                return Ok(());
            }
            self.check()?;
            let got = self.post(self.note_body(&label, &part, ask));
            let t = self.reply(got)?.text.trim().to_string();
            if !nothing(&t) {
                self.notes.push(format!("{label}: {}", trim(&t, most)));
            }
        }
        Ok(())
    }

    // ---------- merging ----------

    fn merge_body(&self, notes: &str, ask: usize) -> Value {
        let text = format!("The request the notes are for:\n\n{}\n\nThe notes:\n{notes}\n\
Write these notes again in at most {ask} characters in all, every fact the request needs with its file and line numbers.", self.cx.prompt);
        Talk::with(self.cx.conn.format, MERGE_SYSTEM, Vec::new(), &text).body(&self.cx.conn.model, Turn::Final { typed: false }, None)
    }

    /// The notes one merge request can carry.
    fn carry(&self) -> usize {
        self.room.saturating_sub(self.merge_body("", 9999).to_string().len() + 64)
    }

    /// The notes in groups that each go into one merge request, in order.
    fn batches(&self) -> Vec<Vec<String>> {
        let (max, mut n) = (self.carry(), usize::MAX);
        let mut out: Vec<Vec<String>> = Vec::new();
        for note in &self.notes {
            if n.saturating_add(line(note)) > max {
                out.push(Vec::new());
                n = 0;
            }
            n += line(note);
            out.last_mut().expect("the first note opens a group").push(note.clone());
        }
        out
    }

    /// Notes longer than the answer has room for, written again shorter, each group to an equal
    /// share. `spare` kept the calls for it; what time does not allow goes to `fair` instead.
    fn condense(&mut self) -> Result<(), String> {
        let (share, max) = (self.share(), self.carry());
        if self.facts() <= share {
            return Ok(());
        }
        let groups = self.batches();
        let each = share / groups.len();
        let mut out = Vec::new();
        for g in groups {
            let late = Instant::now() + self.reserve / 2 >= self.cx.deadline;
            if late || self.calls + ANSWER >= CALLS || g.iter().map(|n| line(n)).sum::<usize>() <= each {
                out.extend(g);
                continue;
            }
            self.check()?;
            let got = self.post(self.merge_body(&fair(&g, max), each * 3 / 4));
            let t = self.reply(got)?.text;
            if nothing(&t) {
                out.extend(g);
            } else {
                out.push(trim(t.trim().trim_start_matches("- "), each.saturating_sub(4)));
            }
        }
        self.notes = out;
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
        [(PLAN_SYSTEM, "plan"), (NOTE_SYSTEM, "note"), (MERGE_SYSTEM, "merge"), (ANSWER_SYSTEM, "answer")].iter()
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

    /// The same read on either format, its scripts answering in that format's shape.
    fn both(f: impl Fn(&'static str)) {
        f("openai");
        f("anthropic");
    }

    fn kinds(seen: &Seen) -> Vec<String> {
        seen.lock().unwrap().iter().map(|s| s.0.clone()).collect()
    }

    /// Every `FACT-<n>.` in a text, as a model keeping what matters would write them.
    fn facts(t: &str) -> Vec<String> {
        let mut out: Vec<String> = t.split("FACT-").skip(1).filter_map(|r| r.split_once('.')).map(|(n, _)| format!("FACT-{n}.")).collect();
        out.dedup();
        out
    }

    /// `n` files of `bytes` each under `many/`, each with its number on its first line.
    fn many(root: &std::path::Path, n: usize, bytes: usize) {
        std::fs::create_dir_all(root.join("many")).unwrap();
        for i in 0..n {
            std::fs::write(root.join(format!("many/f{i:02}.txt")), format!("this is number {i:02}\n{}", "some filler text\n".repeat(bytes / 17))).unwrap();
        }
    }

    fn pick(files: impl Iterator<Item = usize>) -> String {
        json!({ "read": files.map(|i| format!("many/f{i:02}.txt")).collect::<Vec<_>>() }).to_string()
    }

    #[test]
    fn a_4k_window_reads_a_large_project_through_notes_and_no_request_outgrows_it() {
        both(|f| {
            let root = project();
            let script: Script = Box::new(move |k, _, b| match k {
                "plan" => says(f, r#"{"read": ["big.txt", "a.txt", "gen/*.none", "../out/secret.txt", ".env"], "grep": ["deploy target"]}"#),
                "note" if sent(b).contains("deploy target") => says(f, "line 777: the region is fra"),
                "note" => says(f, "NONE"),
                _ => says(f, "It deploys to fra."),
            });
            let (base, seen) = fake(Some(4096), script);
            let steps = Mutex::new(Vec::new());
            let w = |t: &str, _: &Value| steps.lock().unwrap().push(t.to_string());
            let a = go(&api(f, &base, Some(200_000)), &root, "Where does it deploy?", None, &AtomicBool::new(false), Some(&w)).unwrap();
            assert_eq!(a.text, "It deploys to fra.", "the running model's 4k beat the entry's 200k");
            let kinds = kinds(&seen);
            let seen = seen.lock().unwrap();
            let room = room(4096);
            assert!(seen.iter().all(|(_, n, _)| *n <= room), "{:?}", seen.iter().map(|s| (s.0.clone(), s.1)).collect::<Vec<_>>());
            assert_eq!((kinds[0].as_str(), kinds.last().unwrap().as_str()), ("plan", "answer"));
            assert!(kinds.iter().filter(|k| *k == "note").count() > 4, "big.txt went in parts: {kinds:?}");
            let plan = sent(&seen[0].2);
            assert!(plan.contains("gen/ (300 files") && plan.contains("big.txt (") && !plan.contains("gen/file_001"), "{plan}");
            assert!(!seen[0].2.to_string().contains("list_dir"), "a 4k plan has no room for tools");
            let answer = sent(&seen.last().unwrap().2);
            assert!(answer.contains("the region is fra") && !answer.contains("filler line"), "the answer gets notes, not the file: {answer}");
            assert!(answer.contains("outside the project") && answer.contains("secret"), "refusals go along: {answer}");
            assert!(seen.iter().all(|s| !s.2.to_string().contains("hunter2")));
            let steps = steps.lock().unwrap();
            assert!(steps.contains(&"Read".to_string()) && steps.contains(&"Glob".to_string()) && steps.contains(&"Grep".to_string()), "{steps:?}");
        });
    }

    #[test]
    fn a_read_that_runs_into_its_request_limit_answers_from_its_notes() {
        both(|f| for words in [1, 200] {
            let root = project();
            many(&root, 48, 16_000);
            let script: Script = Box::new(move |k, n, b| match k {
                "plan" => says(f, &pick((n - 1) * 12..n * 12)),
                "note" => says(f, &format!("{} FACT-{n}.", "more ".repeat(words))),
                "merge" => says(f, &facts(&sent(b)).join(" ")),
                _ => says(f, "Done."),
            });
            let (base, seen) = fake(Some(4096), script);
            let a = go(&api(f, &base, None), &root, "What is in there?", None, &AtomicBool::new(false), None).unwrap();
            assert_eq!(a.text, "Done.");
            let kinds = kinds(&seen);
            assert!(kinds.len() > CALLS - ROUND - ANSWER && kinds.len() <= CALLS, "{}: {kinds:?}", kinds.len());
            let seen = seen.lock().unwrap();
            assert!(seen.iter().all(|(_, n, _)| *n <= room(4096)));
            let answer = sent(&seen.last().unwrap().2);
            assert_eq!(facts(&answer).len(), kinds.iter().filter(|k| *k == "note").count(), "{answer}");
            assert!(answer.contains("the read's time or request limit"), "{answer}");
        });
    }

    #[test]
    fn notes_that_outgrow_the_answer_are_merged_and_lose_no_fact() {
        both(|f| {
            let root = project();
            many(&root, 10, 300);
            // 600 bytes each with the fact last, so a note that is cut or left out loses it.
            let script: Script = Box::new(move |k, n, b| match (k, n) {
                ("plan", 1) => says(f, &pick(0..8)),
                ("plan", _) => says(f, &pick(8..10)),
                ("note", _) => says(f, &format!("{} FACT-{n}.", "words about it ".repeat(39))),
                ("merge", _) => says(f, &facts(&sent(b)).join(" ")),
                _ => says(f, "All of it."),
            });
            let (base, seen) = fake(Some(4096), script);
            let prompt = "Describe every task. ".repeat(157);
            let a = go(&api(f, &base, None), &root, &prompt, None, &AtomicBool::new(false), None).unwrap();
            assert_eq!(a.text, "All of it.");
            let kinds = kinds(&seen);
            let seen = seen.lock().unwrap();
            assert!(seen.iter().all(|(_, n, _)| *n <= room(4096)), "{:?}", seen.iter().map(|s| (s.0.clone(), s.1)).collect::<Vec<_>>());
            assert_eq!(kinds.iter().filter(|k| *k == "note").count(), 10, "{kinds:?}");
            assert!(kinds.contains(&"merge".to_string()), "{kinds:?}");
            let again = sent(&seen.iter().filter(|s| s.0 == "plan").nth(1).unwrap().2);
            assert!((0..8).all(|i| again.contains(&format!("- many/f{i:02}.txt: words"))), "the follow-up plan sees every note: {again}");
            let answer = sent(&seen.last().unwrap().2);
            assert!((1..=10).all(|i| answer.contains(&format!("FACT-{i}."))), "{answer}");
        });
    }

    #[test]
    fn files_go_whole_only_beside_every_note_in_full() {
        // The file is about 54.5 KB in a request: within a 32k room alone, not beside a 3.8 KB note.
        both(|f| for (words, whole) in [(1, true), (270, false)] {
            let root = project();
            many(&root, 1, 37_060);
            let long = format!("{} FACT-1.", "a.txt says so ".repeat(words));
            let script: Script = Box::new(move |k, n, _| match (k, n) {
                ("plan", _) => says(f, r#"{"read": ["a.txt"]}"#),
                ("answer", 1) => says(f, &json!({ "more": ["many/f00.txt"], "notes": long }).to_string()),
                ("note", _) => says(f, "line 1: FACT-2."),
                _ => says(f, "Both."),
            });
            let (base, seen) = fake(None, script);
            let a = go(&api(f, &base, Some(32_768)), &root, "What?", None, &AtomicBool::new(false), None).unwrap();
            assert_eq!(a.text, "Both.");
            assert_eq!(kinds(&seen)[2], if whole { "answer" } else { "note" }, "{:?}", kinds(&seen));
            let seen = seen.lock().unwrap();
            let answer = sent(&seen.last().unwrap().2);
            assert!(answer.contains("FACT-1.") && answer.contains("FACT-2.") != whole && answer.contains("some filler") == whole);
        });
    }

    #[test]
    fn a_file_named_by_its_path_comes_before_a_globs_and_the_rest_is_said() {
        let root = project();
        let script: Script = Box::new(|k, _, _| match k {
            "plan" => says("openai", r#"{"read": ["gen/*.txt", "sub", "a.txt"]}"#),
            _ => says("openai", "ok"),
        });
        let (base, seen) = fake(None, script);
        go(&api("openai", &base, Some(100_000)), &root, "What?", None, &AtomicBool::new(false), None).unwrap();
        let answer = sent(&seen.lock().unwrap()[1].2);
        assert!(answer.contains("=== a.txt ===") && answer.contains("=== gen/file_010.txt ===") && !answer.contains("=== gen/file_011.txt ==="), "{answer}");
        assert!(answer.contains("more chosen files were not read, such as gen/file_011.txt"), "{answer}");
    }

    #[test]
    fn a_plan_in_the_wrong_shape_is_read_for_paths_then_asked_again() {
        let tries: [(&str, usize); 3] = [(r#"{"read": [{"path": "a.txt"}]}"#, 1), (r#"{"wanted": "a.txt"}"#, 1), (r#"{"read": []}"#, 2)];
        both(|f| for (first, plans) in tries {
            let root = project();
            let script: Script = Box::new(move |k, n, _| match (k, n) {
                ("plan", 1) => says(f, first),
                ("plan", _) => says(f, r#"{"read": ["a.txt"]}"#),
                _ => says(f, "hello"),
            });
            let (base, seen) = fake(None, script);
            go(&api(f, &base, None), &root, "What?", None, &AtomicBool::new(false), None).unwrap();
            assert_eq!(kinds(&seen).iter().filter(|k| *k == "plan").count(), plans, "{first}");
            assert!(sent(&seen.lock().unwrap().last().unwrap().2).contains("hello again"), "{first}");
        });
        let root = project();
        let (base, seen) = fake(None, Box::new(|_, _, _| says("openai", r#"{"read": []}"#)));
        let e = go(&api("openai", &base, None), &root, "What?", None, &AtomicBool::new(false), None).unwrap_err();
        assert!(e.contains("named no file") && kinds(&seen).iter().all(|k| k == "plan"), "nothing is answered from nothing: {e}");
    }

    #[test]
    fn a_server_that_takes_no_tools_is_asked_in_words_on_anthropic() {
        let schema = json!({ "type": "object", "required": ["runs"], "properties": { "runs": { "type": "string" } } });
        for window in [8_192, 32_768] {
            let root = project();
            let script: Script = Box::new(|k, _, b| match k {
                _ if b.get("tools").is_some() => json!({ "__status": 400, "error": { "message": "tools are not supported" } }),
                "plan" => says("anthropic", r#"{"read": ["sub/b.txt"]}"#),
                _ => says("anthropic", r#"{"runs": "fly"}"#),
            });
            let (base, seen) = fake(None, script);
            let a = go(&api("anthropic", &base, Some(window)), &root, "Where?", Some(&schema), &AtomicBool::new(false), None).unwrap();
            assert_eq!(a.json, Some(json!({ "runs": "fly" })), "{window}: {:?}", kinds(&seen));
        }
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
        both(|f| {
            let root = project();
            let script: Script = Box::new(move |k, n, _| match (k, n) {
                ("plan", _) => says(f, r#"{"read": ["a.txt"]}"#),
                ("answer", 1) => says(f, r#"{"more": ["sub/b.txt"], "notes": "a.txt lines 1-3 greet twice"}"#),
                ("answer", 2) => says(f, r#"{"more": ["big.txt"]}"#),
                ("note", _) => says(f, "sub/b.txt line 1: deploys on fly"),
                _ => says(f, "Greets, then deploys on fly."),
            });
            let (base, seen) = fake(None, script);
            let a = go(&api(f, &base, Some(32_768)), &root, "What does it do?", None, &AtomicBool::new(false), None).unwrap();
            assert_eq!(a.text, "Greets, then deploys on fly.");
            assert_eq!(kinds(&seen), ["plan", "answer", "answer", "note", "answer"], "asked for more without notes, so its file becomes one; the third round may not ask");
            let seen = seen.lock().unwrap();
            let second = sent(&seen[2].2);
            assert!(second.contains("a.txt lines 1-3 greet twice") && second.contains("deploy: fly") && !second.contains("hello again"), "{second}");
            let last = sent(&seen[4].2);
            assert!(last.contains("deploys on fly") && !last.contains("deploy: fly") && !last.contains("{\"more\""), "{last}");
        });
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
        both(|f| {
            let root = project();
            let script: Script = Box::new(move |k, _, _| match k {
                "plan" => says(f, r#"{"read": ["big.txt"]}"#),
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
            assert_eq!(go(&api(f, &base, None), &root, "x", None, &stop, None).unwrap_err(), STOPPED);
            assert!(t.elapsed() < Duration::from_secs(5), "{:?}", t.elapsed());
        });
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
    fn notes_share_their_room_and_none_is_only_the_word() {
        for t in ["NONE", "none.", "**None**", "`NONE`\n", "", " - "] {
            assert!(nothing(t), "{t:?}");
        }
        assert!(!nothing("None of these tasks serves a port; line 12 starts postgres") && !nothing("NONE, but line 3 sets a port"));
        let notes = ["x".repeat(500), "short".to_string(), "\"é\"".repeat(100)];
        let t = fair(&notes, 400);
        assert!(wire(&t) <= 400 && wire(&t) > 380, "{}", wire(&t));
        assert!(t.lines().count() == 3 && t.contains("- short\n") && t.matches('…').count() == 2, "{t}");
        assert_eq!(fair(&notes, 10_000), format!("- {}\n- short\n- {}\n", notes[0], notes[2]));
        assert_eq!((fair(&notes, 0).as_str(), fair(&[], 50).as_str()), ("", ""));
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
