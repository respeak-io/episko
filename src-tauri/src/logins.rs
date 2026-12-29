//! Whether an agent, or `gh`, is signed in, asked of the CLI itself and never read from its files.
//! A check that cannot tell says so: only a clear "no" may hold anything back (docs/setup.md).

use std::time::Duration;

use crate::platform::{augmented_path, resolve_claude};
use crate::proxy::net_command;

const LIMIT: Duration = Duration::from_secs(12);

#[derive(serde::Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum State {
    Missing, // the CLI is not on this machine
    In,
    Out,
    Unknown, // it has no check, or did not answer one
}

/// `how` is a few words for the page ("Max plan"), never an account name or an address.
#[derive(serde::Serialize, Clone, Debug, PartialEq, Eq)]
pub(crate) struct Login {
    pub(crate) state: State,
    pub(crate) how: String,
}

fn login(state: State, how: &str) -> Login {
    Login { state, how: how.to_string() }
}

/// `claude auth status` prints JSON and exits 1 when signed out; an older claude prints something else.
fn claude_says(out: &str) -> Login {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(out.trim()) else { return login(State::Unknown, "") };
    match v["loggedIn"].as_bool() {
        Some(true) => {
            let plan = v["subscriptionType"].as_str().unwrap_or_default();
            let known = !plan.is_empty() && plan.len() <= 20 && plan.chars().all(|c| c.is_ascii_alphabetic());
            let how = if known { format!("{}{} plan", plan[..1].to_ascii_uppercase(), &plan[1..]) } else { String::new() };
            Login { state: State::In, how }
        }
        Some(false) => login(State::Out, ""),
        None => login(State::Unknown, ""),
    }
}

/// `codex login status` says it in words, on stderr: "Logged in using ChatGPT", "Not logged in".
fn codex_says(ok: bool, said: &str) -> Login {
    let s = said.to_ascii_lowercase();
    if s.contains("not logged in") {
        login(State::Out, "")
    } else if ok && s.contains("logged in using chatgpt") {
        login(State::In, "ChatGPT")
    } else if ok && s.contains("api key") {
        login(State::In, "API key")
    } else {
        login(if ok { State::In } else { State::Unknown }, "")
    }
}

fn ask(bin: &str, args: &[&str]) -> Option<(bool, String, String)> {
    let mut cmd = net_command(bin);
    cmd.env("PATH", augmented_path()).args(args).stdin(std::process::Stdio::null());
    let out = crate::agent::output_within(cmd, args[0], LIMIT).ok()?;
    let text = |b: &[u8]| String::from_utf8_lossy(b).into_owned();
    Some((out.status.success(), text(&out.stdout), text(&out.stderr)))
}

fn read(id: &str) -> Login {
    let bin = match id {
        "claude" if crate::headless::claude_found() => Some(resolve_claude()),
        "claude" => None,
        "antigravity" => crate::pty::resolve_cli("agy"),
        other => crate::pty::resolve_cli(other),
    };
    let Some(bin) = bin else { return login(State::Missing, "") };
    let unanswered = login(State::Unknown, "");
    match id {
        "claude" => ask(&bin, &["auth", "status"]).map_or(unanswered, |(_, out, _)| claude_says(&out)),
        "codex" => ask(&bin, &["login", "status"]).map_or(unanswered, |(ok, out, err)| codex_says(ok, &format!("{out}\n{err}"))),
        // Its exit code is the answer, and its text names the account.
        "gh" => ask(&bin, &["auth", "status"]).map_or(unanswered, |(ok, _, _)| login(if ok { State::In } else { State::Out }, "")),
        _ => unanswered,
    }
}

/// One of the few CLIs Episko can ask; anything else has no check to run.
#[tauri::command(async)]
pub(crate) fn login_state(id: String) -> Login {
    if matches!(id.as_str(), "claude" | "codex" | "antigravity" | "gh") { read(&id) } else { login(State::Unknown, "") }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_answers_in_json_and_names_only_the_plan() {
        let yes = r#"{"loggedIn":true,"authMethod":"claude.ai","email":"a@b.c","subscriptionType":"max"}"#;
        assert_eq!(claude_says(yes), login(State::In, "Max plan"));
        assert_eq!(claude_says(r#"{"loggedIn":true,"authMethod":"api_key","subscriptionType":null}"#), login(State::In, ""));
        assert_eq!(claude_says(r#"{"loggedIn":true,"subscriptionType":"é<b>"}"#), login(State::In, ""));
        assert_eq!(claude_says("{\n \"loggedIn\": false,\n \"authMethod\": \"none\"\n}\n"), login(State::Out, ""));
    }

    #[test]
    fn an_answer_nobody_understands_is_never_a_no() {
        for s in ["", "error: unknown command 'auth'", "{}", "[]"] {
            assert_eq!(claude_says(s).state, State::Unknown, "{s}");
        }
        assert_eq!(codex_says(false, "error: unrecognized subcommand 'status'").state, State::Unknown);
    }

    #[test]
    fn codex_answers_in_words() {
        assert_eq!(codex_says(true, "\nLogged in using ChatGPT\n"), login(State::In, "ChatGPT"));
        assert_eq!(codex_says(true, "Logged in using an API key - sk-***"), login(State::In, "API key"));
        assert_eq!(codex_says(false, "\nNot logged in\n"), login(State::Out, ""));
        assert_eq!(codex_says(true, "Signed in some new way"), login(State::In, ""));
    }

    #[test]
    fn only_a_known_id_is_run() {
        assert_eq!(login_state("rm".into()), login(State::Unknown, ""));
    }
}
