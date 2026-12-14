---
paths:
  - "src/terminal.ts"
  - "src/termlinks.ts"
  - "src/panes.ts"
---

# Terminals (docs/architecture.md)

- **A pane's WebGL context comes from a small LRU pool** (`attachWebgl`/`detachWebgl`, `GL_POOL_MAX` = 8). A context per pane for life and dispose-per-deactivation were both tried and are wrong.
- **A claude pane's keystrokes are filtered before the PTY** (`claudeInput`, which swallows a fast double `^C`). xterm keeps only one `attachCustomKeyEventHandler` per pane: a new key rule goes in `claudeInput`/`claudeKeys`, `shellKeys` or `clipboardKeys`, never a second handler.
- **A path in a pane is only a link once disk says so.** ./termlinks proposes readings greedily (spaces in folder names, paths the agent wrapped, a literal `\n` from `printf`); `resolve_link_path` answers which exists, and nothing is underlined before that. That check is the whole safety margin, so **no second "looks like a path?" test** at a call site.
- A relative candidate is tried against the pane's **live cwd first** (`session_cwd`), then its drift dir, its workdir, then the ancestors of its Context card files.
- **Links open on MOD+click only** (`modClick`): xterm activates on any mouseup inside the link, so focus clicks, drags and double-clicks each opened one.
- **A backslash is a separator, not an escape**, wherever the escape table cannot explain it (`\t` cut `C:\repo\tests\x.ts` short).
- `wireLinks` runs on every pane kind. The OSC 8 half stays http(s)-only, because a program chooses that URI.
- **Copy/paste in a shell or task pane is Ctrl+Shift+C/V**, through `tauri-plugin-clipboard-manager` (never `navigator.clipboard`, which raises OS prompts) and pasted via `term.paste` (never `write_pty`: bracketed paste and `\r\n`→`\r` must still apply).
