//! The address Episko's own page is served from (docs/architecture.md § The page's address).
//! Tauri's default is the same for every Tauri app, and Claude's dictation shows it to the user
//! in place of our name. localStorage is keyed to the address, so `move.html` brings it along.

use std::borrow::Cow;
use std::sync::{Mutex, PoisonError};

use tauri::http::{header::CONTENT_TYPE, Response, StatusCode};
use tauri::{AssetResolver, Runtime, Url, Webview, WebviewUrl};

pub(crate) const SCHEME: &str = "episko";
const OLD_SCHEME: &str = "tauri";
const MOVE_PAGE: &str = "move.html";

/// Windows only until someone has seen what a Mac shows for `tauri://localhost`.
const MOVED_HERE: bool = cfg!(windows);

/// The old address's store between the two pages, as the JSON text `packStore` wrote.
static CARRIED: Mutex<Option<String>> = Mutex::new(None);

/// A page as the webview names it. wry rewrites `episko://` only for a window's first URL.
fn address(scheme: &str, page: &str, windows: bool) -> Url {
    let at = if windows { format!("http://{scheme}.localhost/{page}") } else { format!("{scheme}://localhost/{page}") };
    at.parse().expect("built from constants")
}

/// The main window's first page. `tauri dev` loads Vite, an origin of its own.
pub(crate) fn first_page() -> WebviewUrl {
    if tauri::is_dev() || !MOVED_HERE {
        return WebviewUrl::default();
    }
    WebviewUrl::CustomProtocol(address(SCHEME, MOVE_PAGE, false))
}

/// What Tauri's own `tauri` protocol does for an embedded file.
pub(crate) fn serve<R: Runtime>(assets: &AssetResolver<R>, path: &str) -> Response<Cow<'static, [u8]>> {
    let Some(asset) = assets.get(path.to_string()) else {
        let mut missing = Response::new(Cow::Borrowed(&b"not found"[..]));
        *missing.status_mut() = StatusCode::NOT_FOUND;
        return missing;
    };
    let mut res = Response::builder().header(CONTENT_TYPE, asset.mime_type());
    if let Some(csp) = asset.csp_header() {
        res = res.header("Content-Security-Policy", csp);
    }
    res.body(Cow::Owned(asset.bytes().to_vec())).expect("headers from a built asset")
}

fn go(webview: &Webview, scheme: &str, page: &str) -> Result<(), String> {
    webview.navigate(address(scheme, page, cfg!(windows))).map_err(|e| e.to_string())
}

/// The new address, still empty: the old store if it was fetched, else off to fetch it.
#[tauri::command]
pub(crate) fn origin_arrive(webview: Webview) -> Result<Option<String>, String> {
    let carried = CARRIED.lock().unwrap_or_else(PoisonError::into_inner).take();
    if carried.is_none() {
        go(&webview, OLD_SCHEME, MOVE_PAGE)?;
    }
    Ok(carried)
}

/// The old address hands its store over. Nothing is deleted there.
#[tauri::command]
pub(crate) fn origin_leave(webview: Webview, data: String) -> Result<(), String> {
    *CARRIED.lock().unwrap_or_else(PoisonError::into_inner) = Some(data);
    go(&webview, SCHEME, MOVE_PAGE)
}

/// This run uses the old address, with everything there: a failed copy, or a preview ahead of stable.
#[tauri::command]
pub(crate) fn origin_stay(webview: Webview) -> Result<(), String> {
    go(&webview, OLD_SCHEME, "")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_is_named_the_way_each_webview_names_it() {
        assert_eq!(address(SCHEME, MOVE_PAGE, true).as_str(), "http://episko.localhost/move.html");
        assert_eq!(address(SCHEME, MOVE_PAGE, false).as_str(), "episko://localhost/move.html");
        // The two `isOldAddress` (src/origin.ts) knows.
        assert_eq!(address(OLD_SCHEME, "", true).host_str(), Some("tauri.localhost"));
        assert_eq!(address(OLD_SCHEME, "", false).scheme(), "tauri");
    }
}
