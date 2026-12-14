---
paths:
  - "src-tauri/src/pty.rs"
---

# What a child process receives

- **`write_pty` is the one place that decides what a child receives**, and on Windows that is not "the bytes we were given". ConPTY re-synthesizes VT into key events, and a character it best-fits into the OEM code page arrives on a key-up record that `_getwch` (Python's `getpass`, any secret prompt) never reads. So a non-ASCII character goes out as a win32 input record (`win32_input_encode`), as Windows Terminal does.
- **ASCII and escape sequences are never rewritten, except the Esc key.** After one record, ConPTY holds a bare ESC at the end of a write as the start of a sequence (Esc went dead after a single umlaut), so Esc goes as a record too.
- Read docs/architecture.md before touching it: a hidden prompt makes every mistake here silent.
