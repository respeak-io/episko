# The proxy

> Rules and their reasons, compressed. Trust the code over the docs when they disagree, and fix the doc in the same commit.

Settings › Network decides how Episko, and everything it starts, reaches the network. `proxy.rs` is the one place that knows. `proxyview.ts` draws the setting, which lives in `proxy.json` in the app's config folder and is read before anything is spawned.

## The two modes

- **From the environment** (the default) leaves things as they were: children inherit whatever proxy variables Episko was started with. An app opened from the Finder usually has none, because a shell's exports never reach it. Sync connects directly in this mode, and the updater follows the operating system, as before. Requests to a Forgejo host read the same variables and never the operating system's setting, so they go the way git does. An API for Episko's model is the exception: its client follows the operating system too, as it did before.
- **This proxy** is one `http://host:port` for everything below, with an optional list of hosts to reach directly.

**The address is `http://` without a login, and that is not laziness.** Every pane, npm script and transcript could read a password out of its environment, and a handoff would ship the transcript to somebody else. SOCKS and `https://` proxies fail in some agents and in the updater. All three are refused with that reason. The way in is a local relay (cntlm, px) that logs in for you.

**It fails closed.** No `proxy.json` means the default. One that cannot be read means a dead address for every child and an error for Episko's own connections. The row reads *Blocked*, and a toast says so at startup.

## What goes through it

| Path | How |
| --- | --- |
| git, `gh`, `glab`, package managers, headless Claude and Codex, task listing, Maintenance's `curl` and audit tools | `net_command` |
| every pane, the Codex App Server, Ghostty, Claude in Terminal or iTerm | `child_env` in the pane's environment, or `script_env` as exports |
| git over ssh, for Episko's own fetch, pull and push | `GIT_SSH_COMMAND` with a `ProxyCommand` that runs `episko --proxy-connect`, unless your ssh config already has a way round |
| sync | `proxy::dial` |
| the updater | `updater_route`, asked again when you install: a found update keeps the route it was found by |
| Forgejo hosts | `proxy::http_client` |
| Maintenance's own ssh checks | `ssh_through`: the same `ProxyCommand`, unless your ssh config already has a way round |
| Episko's model over an API | `proxy::api_route`; a server on this machine is always direct |

- **`net_command` is for a child that reaches the network, `sys_command` for one that does not.** A new spawn has to pick. Choosing `sys_command` for a network program is a silent direct connection.
- **Removals first, lowercase last.** Windows folds the case of variable names, so removing `http_proxy` after setting `HTTP_PROXY` undoes it. curl reads only the lowercase one for `http://`.
- **A repository can carry its own proxy settings**, and in this mode it does not win: git gets `http.proxy` through `GIT_CONFIG_COUNT`, npm and cargo get their own variables, and Claude gets an `env` block in the per-launch settings file, which outranks a project's `.claude/settings.json`. In the default mode that block is left out, since it would hide your own values.
- **Web images in the markdown reader are held back** while a proxy is set, with the reason above the page. The webview fetches them itself and knows no proxy.

## Loopback never goes through it

Hooks, the statusLine and the MCP tools talk to Episko on 127.0.0.1. With `http_proxy` set in the environment, curl used to send all of that to the proxy, prompts included, and the MCP token with it. So the generated curl commands carry `--noproxy 127.0.0.1` always, which also beats a `~/.curlrc`, and `NO_PROXY` gets the loopback names in both modes.

In the default mode that holds for every child, also when Episko itself inherited no proxy: one set in `~/.claude/settings.json` or in a shell's rc file is unknown to Episko, and would otherwise carry the MCP token off. The names are appended to each spelling on its own: the two may differ, and joining them would send a host direct that a tool used to proxy.

## The bypass list

One list has to mean the same in curl, Go, Node and Bun, which disagree. `*.x` is stored as `.x`, a port is refused, and `*` alone means everything. An address range is accepted with a warning, because agents and Node ignore it.

## What it cannot reach

The panel lists these, since a setting that claims more than it does is worse than none:

- panes that are already open
- an agent's own `ssh`
- programs that ignore the variables
- `http.<url>.proxy` and `remote.<name>.proxy` in git config, which git puts ahead of `http.proxy`
- browsers, Docker's daemon, and a plain window of another terminal

**Maintenance's site check goes through the proxy too**, so an internal address the proxy cannot reach reads as down until it is on the bypass list.

*Test* asks github.com and each configured code host for an answer with the saved setting. It reports the way it took, and tells a certificate the proxy signed itself apart from a proxy that did not answer.
