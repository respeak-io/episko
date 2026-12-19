//! Keys for the APIs Episko's model can use (docs/accounts.md): one per API entry, sealed through
//! platform's secret store under the entry's id. No command returns one; only ./headless_api opens a key.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use crate::platform::{drop_secret, open_secret, seal_secret, sealed_accounts, SecretSlot};

const SERVICE: &str = "episko-api-key";
const EXT: &str = ".key";
static DIR: OnceLock<PathBuf> = OnceLock::new();

/// `headless_api` has no `AppHandle`, so setup names the folder once.
pub(crate) fn init(dir: PathBuf) {
    let _ = DIR.set(dir);
}

/// An entry id as the frontend mints it: a keychain account and a file name as it stands.
pub(crate) fn valid_id(id: &str) -> bool {
    (1..=64).contains(&id.len()) && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Printable ASCII with no space, quote or backslash, so the keychain arm can type it unquoted.
fn key_shape(k: &str) -> Result<(), String> {
    if k.is_empty() || k.len() > 2048 {
        return Err("A key is 1 to 2048 characters. Paste it again whole.".into());
    }
    if !k.chars().all(|c| c.is_ascii_graphic() && !matches!(c, '"' | '\'' | '\\' | '`')) {
        return Err("The key has characters in it a key never has. Paste it again, without spaces or line breaks.".into());
    }
    Ok(())
}

fn with_slot<T>(base: &Path, id: &str, f: impl FnOnce(&SecretSlot) -> T) -> T {
    let file = format!("{id}{EXT}");
    f(&SecretSlot { dir: base, file: &file, service: SERVICE, account: id })
}

fn save_in(base: &Path, id: &str, key: &str) -> Result<(), String> {
    if !valid_id(id) {
        return Err(format!("{id:?} is not an API entry id"));
    }
    key_shape(key)?;
    with_slot(base, id, |s| seal_secret(s, key))
}

fn open_in(base: &Path, id: &str) -> Option<String> {
    valid_id(id).then(|| with_slot(base, id, open_secret)).flatten()
}

fn forget_in(base: &Path, id: &str) {
    if valid_id(id) {
        with_slot(base, id, drop_secret);
    }
}

fn list_in(base: &Path) -> Vec<String> {
    sealed_accounts(base, EXT, SERVICE).into_iter().filter(|a| valid_id(a)).collect()
}

/// The key saved for the entry `id`, for ./headless_api alone.
pub(crate) fn open(id: &str) -> Option<String> {
    open_in(DIR.get()?, id)
}

fn dir() -> Result<&'static Path, String> {
    DIR.get().map(PathBuf::as_path).ok_or_else(|| "the key folder is not set up".into())
}

/// The ids of every entry with a key saved, never a key.
#[tauri::command(async)]
pub(crate) fn api_keys() -> Vec<String> {
    DIR.get().map(|d| list_in(d.as_path())).unwrap_or_default()
}

#[tauri::command(async)]
pub(crate) fn api_key_save(id: String, key: String) -> Result<(), String> {
    save_in(dir()?, &id, key.trim())
}

#[tauri::command(async)]
pub(crate) fn api_key_forget(id: String) -> Result<(), String> {
    forget_in(dir()?, &id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_and_keys_are_plain() {
        for ok in ["api-k3j9x2", "a", "A_b-9", &"x".repeat(64)] {
            assert!(valid_id(ok), "{ok}");
        }
        for bad in ["", "a b", "a/b", "../x", "a.b", "a:b", &"x".repeat(65)] {
            assert!(!valid_id(bad), "{bad:?}");
        }
        assert!(key_shape("sk-proj-AbC_123.xyz=+/").is_ok());
        assert!(key_shape("ollama").is_ok(), "a local server may take any word");
        for bad in ["sk abc", "sk\"abc", "sk'abc", "sk\\abc", "sk`abc", "sk\nabc", "sk\u{e9}abc", ""] {
            assert!(key_shape(bad).is_err(), "{bad:?}");
        }
        assert!(key_shape(&"k".repeat(2049)).is_err());
    }

    // Not on macOS: that arm writes the login keychain, which a test must never touch (sync.rs's rule).
    #[cfg(not(target_os = "macos"))]
    #[test]
    fn seal_open_forget_round_trip() {
        let base = crate::testutil::scratch_dir();
        let key = format!("sk-test-{}", "c3".repeat(24));
        save_in(&base, "api-one", &key).unwrap();
        let file = base.join("api-one.key");
        #[cfg(windows)]
        assert_ne!(std::fs::read(&file).unwrap(), key.as_bytes(), "sealed, not plain");
        assert!(file.is_file());
        assert_eq!(open_in(&base, "api-one").as_deref(), Some(key.as_str()));
        assert_eq!(open_in(&base, "api-two"), None, "another entry's slot is another key");
        assert_eq!(list_in(&base), ["api-one"]);
        assert!(save_in(&base, "api-two", "has space").is_err(), "a refused shape writes nothing");
        assert!(save_in(&base, "../up", &key).is_err(), "an id never names a path");
        assert_eq!(list_in(&base).len(), 1);
        forget_in(&base, "api-one");
        assert_eq!(open_in(&base, "api-one"), None);
        assert!(list_in(&base).is_empty());
    }
}
