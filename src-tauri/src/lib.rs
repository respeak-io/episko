//! Bootstrap: `run()`, `AppState`/`Session`, the window, the tray mirror, the panic hook
//! and the `invoke_handler!` list. Each session is a PTY keyed by the uuid passed to
//! `claude --session-id`, instrumented per launch via `--settings` (CLAUDE.md).

mod accounts;
mod agent;
mod api_keys;
mod atlas;
mod codehost;
mod deploy;
mod deps;
mod external;
mod files;
mod forge;
mod forgejo;
mod git;
mod github;
mod github_pr;
mod handoff;
mod headless;
mod headless_api;
mod headless_codex;
mod headless_plan;
mod headless_tools;
mod headless_window;
mod health;
mod hosts;
mod icons;
mod land;
mod imaging;
mod lockfile;
mod logins;
mod maint;
mod maint_ci;
mod maint_eol;
mod maint_err;
mod maint_git;
mod maint_host;
mod maint_pkgs;
mod maint_rdap;
mod maint_repo;
mod maint_sec;
mod maint_sweep;
mod maint_tokens;
mod mcp;
mod notes;
mod origin;
mod platform;
mod priority;
mod protocol;
mod proxy;
mod pty;
mod review;
mod stack;
mod summarize;
mod sync;
mod tasks;
mod telemetry;
#[cfg(test)]
mod testutil;
mod updates;
mod usage;
mod wake;
mod work;

pub use wake::wait_if_asked;

use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::sync::Mutex;

use portable_pty::{ChildKiller, MasterPty};
#[cfg(target_os = "macos")]
use tauri::menu::SubmenuBuilder;
use tauri::menu::{IconMenuItemBuilder, MenuBuilder, MenuItemBuilder};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager};

#[cfg(windows)]
use crate::platform::KeepAwake;

pub(crate) struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    pid: Option<u32>, // embedded PTY only; excludes our own sessions from list_external_sessions
    workdir: String, // lets remove_worktree refuse a worktree with a live session in it
    /// "agent" | "shell" | "task", kept backend-side so an orphaned PTY stays
    /// self-describing across a webview reload; agent identity is `provider`.
    kind: &'static str,
    provider: Option<String>, // "claude", "codex", ...; None for a shell/task
    /// Recent raw output, shared with the reader thread; refills a pane after a webview reload.
    scrollback: std::sync::Arc<Mutex<pty::ScrollBuf>>,
    /// Latched by the reader when ConPTY asks for win32 input records (`ESC[?9001h`);
    /// `write_pty` reads it. Never set off Windows. See `pty::win32_input_encode`.
    win32_input: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

pub(crate) struct AppState {
    /// Baked into every instrument file. Atomic because `serve_telemetry` re-binds this
    /// port after a listener dies and only falls back to a fresh one if it stays taken.
    port: std::sync::atomic::AtomicU16,
    sessions: Mutex<HashMap<String, Session>>,
    /// Provider sidecars keyed by pane id (Codex's loopback app-server). Not in `Session`
    /// because each also owns an observer thread and a JSON-RPC control plane.
    agent_runtimes: Mutex<HashMap<String, agent::AgentRuntime>>,
    /// PIDs of the `claude` processes Episko spawned, so our own sessions never list as
    /// external; by pid because /resume and /clear rewrite the registry's session id.
    owned_pids: Mutex<HashSet<u32>>,
    /// Last disk-I/O reading per owned pid: (read, written, when). `all_sessions_resources`
    /// differences per pid against this (docs/architecture.md).
    io_samples: Mutex<HashMap<u32, (u64, u64, std::time::Instant)>>,
    /// (read, written) of sessions that have exited, so closing a pane does not walk the
    /// app-wide total backwards.
    io_retired: Mutex<(u64, u64)>,
    /// (pid, port) → pane id of every listener the last `process_poll` attributed, so
    /// a server that outlives its pane stays listed (and killable) as an orphan.
    seen_ports: Mutex<HashMap<(u32, u16), String>>,
    /// pid → the pane every process was last seen under, so one that outlives it is found.
    seen_procs: Mutex<HashMap<u32, external::SeenProc>>,
    /// Pane id → its folder once it exited on its own: a later close still knows its own work.
    pane_dirs: Mutex<HashMap<String, String>>,
    /// Every process the last `process_poll` reported (pid → start time): all `kill_proc_tree` kills.
    proc_last: Mutex<HashMap<u32, u64>>,
    /// Each polled process's last CPU reading (pid and start → `CpuMark`): CPU is a difference.
    proc_cpu: Mutex<HashMap<(u32, u64), external::CpuMark>>,
    /// Where the last background-shell log resolved, so each poll does not re-walk the
    /// ladder; `pty::BgRootState` says why the root is remembered and the file never is.
    bg_root: Mutex<pty::BgRootState>,
    /// Held-open PermissionRequest HTTP requests, answered by `resolve_permission`.
    pending: Mutex<HashMap<String, tiny_http::Request>>,
    next_perm: std::sync::atomic::AtomicU64,
    /// Pane id → the bearer token its `--mcp-config` carries, and what it unlocks (mcp.rs).
    mcp_tokens: Mutex<HashMap<String, mcp::McpGrant>>,
    /// Pane id → the token and provider an agent-protocol extension reports with (protocol.rs).
    agent_tokens: Mutex<HashMap<String, protocol::AgentToken>>,
    /// Held-open MCP `tools/call` requests and their JSON-RPC ids, answered by `resolve_mcp`.
    mcp_pending: Mutex<HashMap<String, (tiny_http::Request, serde_json::Value)>>,
    /// Pane id → what an idle Claude pane is still to be told, and the hook that waits (wake.rs).
    wakes: Mutex<HashMap<String, wake::Wake>>,
    /// The `caffeinate` child; started with `-w <our pid>` so it dies with Episko.
    #[cfg(not(windows))]
    caffeinate: Mutex<Option<std::process::Child>>,
    /// Windows' `SetThreadExecutionState` assertion, the `caffeinate` equivalent.
    #[cfg(windows)]
    caffeinate: Mutex<Option<KeepAwake>>,
    /// Settings › Launching: whether pane processes run below the desktop (priority.rs).
    pane_priority: priority::PanePriority,
    /// The sync connection's control and last status; idle unless sync is set up (sync.rs).
    sync: std::sync::Arc<sync::SyncCtl>,
    /// The Atlas tab's file server and what it shows; nothing runs before the first open (atlas.rs).
    atlas: std::sync::Arc<atlas::Shelf>,
}

/// Write the frontend's debug snapshot to a fixed path so external tools can read live state.
#[tauri::command]
fn write_debug_file(contents: String) -> Result<String, String> {
    let mut dir = std::env::temp_dir();
    dir.push("cc-launcher");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("episko-debug.json");
    std::fs::write(&path, contents).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

/// Only reached from Settings > Diagnostics. The `devtools` Cargo feature is what makes
/// `open_devtools` exist in a release build; opening an already-open inspector focuses it.
#[tauri::command]
fn open_devtools(window: tauri::WebviewWindow) {
    window.open_devtools();
}

/// Tee a frontend `dlog()` line into the rolling episko.log, tagged `[ui]`, so the UI and
/// backend timelines share one file that survives a crash (the debug snapshot does not).
#[tauri::command]
fn log_frontend(level: String, msg: String) {
    match level.as_str() {
        "error" => log::error!("[ui] {msg}"),
        "warn" => log::warn!("[ui] {msg}"),
        _ => log::info!("[ui] {msg}"),
    }
}

// ---------- app quit ----------

/// The only immediate-exit paths are this and the tray's Quit: Cmd+Q is bound to our own
/// menu item (see `run`), which asks the frontend to confirm first.
#[tauri::command]
fn confirm_quit(app: AppHandle) {
    app.exit(0);
}

// ---------- macOS menu-bar (tray) ----------

/// One row of the tray menu as the frontend lays it out: order, grouping, `shape` and
/// `rgb` are the sidebar's, so the backend keeps no second copy of the palette.
#[derive(serde::Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum TrayRow {
    /// `id` is what the menu handler's `sid` catch-all turns back into a `tray-select`.
    Session {
        id: String,
        label: String,
        shape: String,
        rgb: [u8; 3],
    },
    /// A project heading, as a *disabled* item (the macOS idiom): it fires no `MenuEvent`,
    /// and the handler treats every unknown id as a session to select.
    Header {
        label: String,
    },
    Sep,
}

/// `title` is the text beside the menu-bar icon (macOS only); `tooltip` the hover text.
#[tauri::command]
fn update_tray(
    app: AppHandle,
    title: String,
    tooltip: String,
    items: Vec<TrayRow>,
) -> Result<(), String> {
    let tray = match app.tray_by_id("main") {
        Some(t) => t,
        None => return Ok(()),
    };
    let mut mb = MenuBuilder::new(&app);
    if items.is_empty() {
        mb = mb.text("none", "No active sessions");
    } else {
        for row in &items {
            mb = match row {
                TrayRow::Sep => mb.separator(),
                TrayRow::Header { label } => {
                    let it = MenuItemBuilder::new(label)
                        .enabled(false)
                        .build(&app)
                        .map_err(|e| e.to_string())?;
                    mb.item(&it)
                }
                TrayRow::Session {
                    id,
                    label,
                    shape,
                    rgb,
                } => {
                    // Not a template image: AppKit would re-tint it to the menu's text
                    // colour. (The tray icon itself in `run()` is a template on purpose.)
                    let icon = tauri::image::Image::new_owned(
                        crate::icons::glyph_rgba(shape, *rgb),
                        32,
                        32,
                    );
                    let it = IconMenuItemBuilder::with_id(id.clone(), label)
                        .icon(icon)
                        .build(&app)
                        .map_err(|e| e.to_string())?;
                    mb.item(&it)
                }
            };
        }
    }
    let menu = mb
        .separator()
        .text("show", "Show Episko")
        // Keep this trio in sync with the initial menu in `run()`: this replaces the whole menu.
        .text("check-updates", "Check for Updates…")
        .separator()
        .text("quit", "Quit Episko")
        .build()
        .map_err(|e| e.to_string())?;
    tray.set_menu(Some(menu)).map_err(|e| e.to_string())?;
    let _ = tray.set_tooltip(Some(&tooltip));
    let _ = tray.set_title(Some(&title));
    Ok(())
}

/// A panic unwinding out of `main` ends a GUI app with no crash dump, so this is the only
/// on-disk trace: through `log` (episko.log) and raw to `panic.log` in case the logger broke.
fn install_panic_hook(log_dir: std::path::PathBuf) {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let backtrace = std::backtrace::Backtrace::force_capture();
        let thread = std::thread::current();
        let msg = format!(
            "panic on thread '{}': {info}\n{backtrace}",
            thread.name().unwrap_or("<unnamed>")
        );
        log::error!("{msg}");
        let _ = std::fs::create_dir_all(&log_dir);
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(log_dir.join("panic.log"))
        {
            let secs = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let _ = writeln!(f, "[unix {secs}] {msg}\n");
        }
        prev(info);
    }));
}

/// Some(exit code) when this launch is ssh's ProxyCommand rather than the app (proxy.rs).
pub fn proxy_connect() -> Option<i32> {
    proxy::connect_cli(std::env::args().skip(1))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol(origin::SCHEME, |ctx, request, responder| {
            let assets = ctx.app_handle().asset_resolver();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(origin::serve(&assets, request.uri().path()));
            });
        })
        .plugin(
            tauri_plugin_log::Builder::new()
                .targets([
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir {
                        file_name: Some("episko".into()),
                    }),
                ])
                .level(log::LevelFilter::Info)
                .max_file_size(1_000_000)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(5))
                .timezone_strategy(tauri_plugin_log::TimezoneStrategy::UseLocal)
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // Terminal copy/paste goes through this plugin, not `navigator.clipboard`: wry
        // leaves `clipboard-read` ungranted, so the webview would raise its own prompt.
        .plugin(tauri_plugin_clipboard_manager::init())
        // Windows has no app menu, so closing the window is the quit; intercept it and run
        // the same frontend confirm flow. Only `confirm_quit` actually exits.
        .on_window_event(|window, event| {
            #[cfg(windows)]
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.emit("quit-requested", ());
            }
            #[cfg(not(windows))]
            let _ = (window, event);
        })
        .setup(|app| {
            // Before anything that can panic: from here on, panics leave a trace.
            install_panic_hook(app.path().app_log_dir()?);
            log::info!("episko v{} starting", app.package_info().version);
            // Before anything is spawned, the shell below included.
            proxy::init(app.handle());
            hosts::init(app.handle());
            // One interactive shell startup, off the main thread, before anyone needs PATH.
            platform::warm_shell_path();
            // Maintenance's sealed tokens: maint_read has no AppHandle, so the folder is named once.
            maint_tokens::init(app.path().app_config_dir().unwrap_or_default().join("maint-tokens"));
            api_keys::init(app.path().app_config_dir().unwrap_or_default().join("api-keys"));
            if let Ok(dir) = app.path().app_cache_dir() {
                deploy::set_thumb_dir(dir);
            }

            let server =
                tiny_http::Server::http("127.0.0.1:0").expect("bind telemetry server on 127.0.0.1");
            let port = server.server_addr().to_ip().map(|a| a.port()).unwrap_or(0);
            log::info!("telemetry server on 127.0.0.1:{port}");

            app.manage(AppState {
                port: std::sync::atomic::AtomicU16::new(port),
                sessions: Mutex::new(HashMap::new()),
                agent_runtimes: Mutex::new(HashMap::new()),
                owned_pids: Mutex::new(HashSet::new()),
                io_samples: Mutex::new(HashMap::new()),
                io_retired: Mutex::new((0, 0)),
                seen_ports: Mutex::new(HashMap::new()),
                seen_procs: Mutex::new(HashMap::new()),
                pane_dirs: Mutex::new(HashMap::new()),
                proc_last: Mutex::new(HashMap::new()),
                proc_cpu: Mutex::new(HashMap::new()),
                bg_root: Mutex::new(pty::BgRootState::default()),
                pending: Mutex::new(HashMap::new()),
                next_perm: std::sync::atomic::AtomicU64::new(1),
                mcp_tokens: Mutex::new(HashMap::new()),
                agent_tokens: Mutex::new(HashMap::new()),
                mcp_pending: Mutex::new(HashMap::new()),
                wakes: Mutex::new(HashMap::new()),
                caffeinate: Mutex::new(None),
                // On until the webview says otherwise: its setting ships on.
                pane_priority: priority::PanePriority::new(true),
                sync: Default::default(),
                atlas: Default::default(),
            });
            sync::init(app.handle());
            handoff::init(app.handle());

            let handle = app.handle().clone();
            // `serve_telemetry`, not `run_telemetry_server`: the inner loop ends on the first
            // accept error, silently, and only the supervisor brings it back (telemetry.rs).
            std::thread::spawn(move || telemetry::serve_telemetry(server, handle));

            // ---- The window (one title bar, not two) ----
            // Built here rather than by config (docs/native-ui.md): `decorations` is not a
            // per-platform key, and flipping it after creation leaves edges that cannot be
            // dragged. Built after `app.manage`, so no invoke can run before its state exists.
            let mut win_cfg = app
                .config()
                .app
                .windows
                .first()
                .cloned()
                .expect("main window config in tauri.conf.json");
            win_cfg.url = origin::first_page();
            #[cfg(windows)]
            {
                win_cfg.decorations = false;
            }
            tauri::WebviewWindowBuilder::from_config(app, &win_cfg)?.build()?;

            // The tray; its menu is rebuilt from the frontend via `update_tray`.
            let tray_menu = MenuBuilder::new(app)
                .text("show", "Show Episko")
                .text("check-updates", "Check for Updates…")
                .separator()
                .text("quit", "Quit Episko")
                .build()?;
            // A template image, so the `>_` glyph adapts to the light/dark menu bar.
            let tray_icon =
                tauri::image::Image::from_bytes(include_bytes!("../icons/trayTemplate.png"))
                    .unwrap_or_else(|_| app.default_window_icon().unwrap().clone());
            TrayIconBuilder::with_id("main")
                .icon_templated(tray_icon)
                .tooltip("Episko")
                .menu(&tray_menu)
                // macOS never emits DoubleClick (Windows/Linux only); there, use the menu item.
                .on_tray_icon_event(|tray, event| {
                    if let tauri::tray::TrayIconEvent::DoubleClick { .. } = event {
                        if let Some(w) = tray.app_handle().get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                })
                .on_menu_event(|app, event| {
                    let id = event.id().0.as_str();
                    match id {
                        "quit" => app.exit(0),
                        "show" | "none" => {
                            if let Some(w) = app.get_webview_window("main") {
                                let _ = w.show();
                                let _ = w.set_focus();
                            }
                        }
                        // Before the `sid` catch-all. Shown first: the check reports itself
                        // as a toast in the UI, and a hidden window would look like a no-op.
                        "check-updates" => {
                            if let Some(w) = app.get_webview_window("main") {
                                let _ = w.show();
                                let _ = w.set_focus();
                            }
                            let _ = app.emit("tray-check-updates", ());
                        }
                        // Every menu handler shares one listener list, so the app menu's
                        // Cmd+Q item lands here too; swallow it before the catch-all.
                        "quit-confirm" => {}
                        sid => {
                            if let Some(w) = app.get_webview_window("main") {
                                let _ = w.show();
                                let _ = w.set_focus();
                            }
                            let _ = app.emit("tray-select", sid.to_string());
                        }
                    }
                })
                .build(app)?;

            // ---- App menu with a Cmd+Q catcher (macOS only) ----
            // Tauri does not surface Cmd+Q reliably (tauri-apps/tauri#9198), so we own the
            // Quit item: its handler asks the frontend and only `confirm_quit` exits. The
            // replaced default menu must get its Edit submenu back, or Cmd+C/V/Z stop working.
            #[cfg(target_os = "macos")] // on Windows muda's Hide item hides the window for good
            {
                let quit_item = MenuItemBuilder::with_id("quit-confirm", "Quit Episko")
                    .accelerator("CmdOrCtrl+Q")
                    .build(app)?;
                let app_menu = SubmenuBuilder::new(app, "Episko")
                    .about(None)
                    .separator()
                    .services()
                    .separator()
                    .hide()
                    .hide_others()
                    .show_all()
                    .separator()
                    .item(&quit_item)
                    .build()?;
                let edit_menu = SubmenuBuilder::new(app, "Edit")
                    .undo()
                    .redo()
                    .separator()
                    .cut()
                    .copy()
                    .paste()
                    .select_all()
                    .build()?;
                let window_menu = SubmenuBuilder::new(app, "Window")
                    .minimize()
                    .fullscreen()
                    .separator()
                    .close_window()
                    .build()?;
                let menu = MenuBuilder::new(app)
                    .items(&[&app_menu, &edit_menu, &window_menu])
                    .build()?;
                app.set_menu(menu)?;
                app.on_menu_event(|app, event| {
                    if event.id().0.as_str() == "quit-confirm" {
                        // Show the window so the confirm has context; the frontend decides.
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                        let _ = app.emit("quit-requested", ());
                    }
                });
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            pty::spawn_claude,
            updates::check_update,
            accounts::claude_tokens,
            accounts::claude_token_save,
            accounts::claude_token_forget,
            accounts::claude_token_check,
            pty::write_pty,
            pty::resize_pty,
            pty::kill_session,
            pty::pane_kill_plan,
            pty::end_panes_in,
            pty::end_panes_for_update,
            updates::panes_ended_for_update,
            pty::live_sessions,
            pty::read_scrollback,
            pty::read_bg_log,
            external::process_poll,
            external::kill_listener,
            external::kill_proc_tree,
            git::git_branch,
            git::git_head,
            atlas::atlas_here,
            atlas::atlas_list,
            atlas::atlas_past,
            atlas::atlas_index,
            atlas::atlas_open,
            atlas::atlas_close,
            git::git_diffstat,
            git::git_working_set,
            git::git_changed,
            files::project_files,
            health::project_health,
            git::git_diff,
            git::git_graph,
            git::git_commit_message,
            git::git_contains,
            git::git_action,
            git::git_discard,
            git::git_discard_hunk,
            git::git_stash,
            git::git_stash_list,
            git::git_stash_diff,
            git::git_commit,
            pty::all_sessions_resources,
            git::create_worktree,
            platform::set_caffeinate,
            priority::set_pane_priority,
            priority::set_quit_kills,
            priority::set_pane_kill,
            platform::play_wav,
            telemetry::resolve_permission,
            mcp::resolve_mcp,
            wake::wake_session,
            mcp::drop_mcp_calls,
            mcp::fleet_dir,
            platform::loose_dir,
            pty::claude_takes_prompt,
            summarize::ask_fork,
            agent::resolve_agent_request,
            agent::refresh_agent_state,
            agent::agent_history,
            agent::antigravity_plugin_status,
            agent::antigravity_plugin_install,
            agent::antigravity_plugin_uninstall,
            git::list_worktrees,
            git::worktree_heads,
            git::remove_worktree,
            git::purge_worktree_folder,
            git::git_branch_list,
            git::delete_branch,
            git::sweep_branches,
            git::delete_remote_branches,
            git::list_protected_branches,
            git::set_protected_branch,
            git::switch_branch,
            git::git_commit_info,
            git::git_log_days,
            hosts::project_facts,
            hosts::forge_hosts,
            hosts::forge_host_save,
            hosts::forge_host_check,
            hosts::forge_host_forget,
            proxy::proxy_status,
            proxy::proxy_save,
            proxy::proxy_check,
            git::project_id,
            git::handoff_git_state,
            git::handoff_git_cleanup,
            deps::dep_report,
            deps::dep_invalidate,
            deps::dep_manifests,
            deps::dep_tools,
            deps::dep_outdated,
            maint::maint_detect,
            maint::maint_read,
            maint::maint_invalidate,
            maint::maint_setup,
            maint::propose_maint,
            maint::write_maint,
            maint_err::maint_trace,
            maint_sweep::sweep_advisory,
            maint_sweep::sweep_match,
            maint_sweep::sweep_check,
            maint_tokens::maint_tokens,
            maint_tokens::maint_token_save,
            maint_tokens::maint_token_forget,
            maint_tokens::maint_token_check,
            stack::compose_containers,
            stack::compose_stop,
            stack::stack_config,
            stack::run_infos,
            stack::propose_stack,
            stack::write_stack,
            deploy::deploy_config,
            deploy::episko_toml_path,
            deploy::maint_thumb,
            deploy::propose_deploy,
            headless::stop_propose,
            headless::episko_ask,
            headless::stop_ask,
            headless::claude_found,
            logins::login_state,
            headless_window::api_window,
            api_keys::api_keys,
            api_keys::api_key_save,
            api_keys::api_key_forget,
            deploy::write_deploy,
            work::gh_threads,
            work::gh_issue,
            github::gh_accounts,
            work::gh_invalidate,
            work::gh_claim,
            work::gh_release,
            work::gh_close_issue,
            work::gh_merged_prs,
            work::gh_protected_branches,
            work::pr_checks,
            work::claim_policy,
            work::list_kept,
            work::set_kept,
            review::pr_review,
            review::pr_diff,
            review::pr_blob,
            review::pr_submit_review,
            review::pr_reply,
            review::pr_resolve,
            review::pr_comment,
            review::pr_merge,
            land::land_state,
            land::land_push,
            land::land_pr,
            review::pr_ready,
            notes::list_shared_notes,
            notes::set_shared_note,
            pty::spawn_ghostty,
            pty::spawn_shell,
            pty::spawn_task,
            pty::spawn_agent,
            tasks::discover_runnables,
            tasks::rescan_runnables,
            tasks::read_task_source,
            tasks::save_episko_task,
            tasks::delete_episko_task,
            tasks::save_task_override,
            tasks::remove_task_override,
            tasks::list_task_overrides,
            tasks::episko_tasks_file,
            pty::available_terminals,
            pty::list_agents,
            pty::spawn_external_terminal,
            pty::open_terminal_here,
            external::list_external_sessions,
            external::focus_external_session,
            usage::read_transcript,
            usage::read_transcript_asked,
            usage::transcript_facts,
            usage::move_session_transcript,
            usage::list_past_sessions,
            usage::locate_transcripts,
            usage::list_session_history,
            usage::token_usage_by_day,
            usage::claude_usage_limits,
            usage::memory_scan,
            usage::memory_write,
            sync::sync_status,
            sync::sync_start,
            sync::sync_pair,
            sync::sync_forget,
            sync::sync_push,
            sync::sync_presence,
            sync::sync_invite,
            sync::sync_memory_replay,
            sync::sync_ack,
            sync::sync_reconnect,
            sync::sync_set_headers,
            handoff::handoff_pack,
            handoff::handoff_memories,
            handoff::handoff_send,
            handoff::handoff_claim,
            handoff::handoff_recall,
            handoff::handoff_decline,
            handoff::handoff_install,
            handoff::handoff_prune,
            handoff::handoff_settle,
            summarize::summarize_day,
            summarize::read_digest,
            summarize::has_digest,
            summarize::write_digest,
            summarize::remove_digest,
            summarize::commit_digest_removal,
            summarize::handoff_brief,
            icons::find_project_icon,
            icons::read_custom_icon,
            platform::read_legacy_localstorage,
            platform::full_disk_access,
            platform::open_privacy_pane,
            platform::reset_app_data_prompts,
            platform::privacy_asks,
            platform::open_folder,
            platform::reveal_path,
            platform::open_file,
            platform::reveal_file,
            platform::resolve_link_path,
            platform::read_markdown,
            imaging::read_md_image,
            imaging::read_image,
            imaging::list_images,
            imaging::image_thumb,
            imaging::anim_open,
            imaging::anim_frame,
            imaging::anim_close,
            pty::session_cwd,
            write_debug_file,
            origin::origin_arrive,
            origin::origin_leave,
            origin::origin_stay,
            log_frontend,
            open_devtools,
            update_tray,
            confirm_quit
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        // A log that ends without one of these lines is an abnormal termination.
        .run(|app, event| match event {
            tauri::RunEvent::ExitRequested { code, .. } => {
                log::info!(
                    "exit requested{}",
                    code.map(|c| format!(" (code {c})")).unwrap_or_default()
                );
            }
            tauri::RunEvent::Exit => {
                pty::end_all_on_quit(&app.state::<AppState>());
                protocol::forget_all(&app.state::<AppState>());
                log::info!("exit · clean shutdown");
            }
            _ => {}
        });
}
