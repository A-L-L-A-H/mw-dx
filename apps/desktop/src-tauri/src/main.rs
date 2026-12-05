#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod git;
mod ipc;
mod policy;
mod rpc;
mod terminal;
mod updater;

#[cfg(all(feature = "baseline", not(feature = "daemon-enhanced")))]
use serde_json::json;
use serde_json::Value;
#[cfg(all(feature = "baseline", not(feature = "daemon-enhanced")))]
use tauri::menu::{Menu, MenuItemBuilder, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Builder, Emitter, Manager, Runtime, State};

#[tauri::command(name = "tauri:features")]
fn tauri_features() -> Vec<String> {
    let mut features = Vec::new();
    #[cfg(feature = "baseline")]
    features.push("baseline".to_string());
    #[cfg(feature = "daemon-enhanced")]
    features.push("daemon-enhanced".to_string());
    features
}

#[tauri::command(name = "ipc:status")]
fn ipc_status(state: State<'_, ipc::IpcModeState>) -> Result<Value, String> {
    state.status_value().map_err(|error| error.message)
}

#[tauri::command(name = "ipc:mode:set")]
fn ipc_set_mode<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, ipc::IpcModeState>,
    request: Value,
) -> Result<Value, String> {
    let status = state
        .set_mode_value(&request)
        .map_err(|error| error.message)?;
    let _ = app.emit(ipc::IPC_MODE_EVENT, ipc::IpcModeState::event_value(&status));
    Ok(status.to_value())
}

#[tauri::command(name = "ipc:capabilities")]
fn ipc_capabilities(state: State<'_, ipc::IpcModeState>) -> Result<Value, String> {
    state.capabilities_value().map_err(|error| error.message)
}

#[cfg(not(any(feature = "baseline", feature = "daemon-enhanced")))]
fn build_app() -> tauri::App<tauri::Wry> {
    Builder::default()
        .invoke_handler(tauri::generate_handler![
            tauri_features,
            git::git_status,
            git::git_diff,
            git::git_stage,
            git::git_unstage,
            git::git_commit,
            git::git_push,
            terminal::terminal_start,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_stop,
            terminal::terminal_capabilities,
            ipc_status,
            ipc_set_mode,
            ipc_capabilities
        ])
        .setup(|app| {
            app.manage(ipc::IpcModeState::new());
            terminal::init_terminal_state(app.handle());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
}

#[cfg(all(feature = "baseline", not(feature = "daemon-enhanced")))]
fn build_app() -> tauri::App<tauri::Wry> {
    Builder::default()
        .invoke_handler(tauri::generate_handler![
            tauri_features,
            git::git_status,
            git::git_diff,
            git::git_stage,
            git::git_unstage,
            git::git_commit,
            git::git_push,
            terminal::terminal_start,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_stop,
            terminal::terminal_capabilities,
            ipc_status,
            ipc_set_mode,
            ipc_capabilities
        ])
        .on_window_event(|_window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
            }
        })
        .setup(|app| {
            app.manage(ipc::IpcModeState::new());
            let handle = app.handle();
            terminal::init_terminal_state(handle);
            setup_baseline_menu(handle)?;
            setup_pane_mount_hooks(handle)?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
}

#[cfg(feature = "daemon-enhanced")]
fn build_app() -> tauri::App<tauri::Wry> {
    Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![
            tauri_features,
            git::git_status,
            git::git_diff,
            git::git_stage,
            git::git_unstage,
            git::git_commit,
            git::git_push,
            terminal::terminal_start,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_stop,
            terminal::terminal_capabilities,
            ipc_status,
            ipc_set_mode,
            ipc_capabilities
        ])
        .setup(|app| {
            app.manage(ipc::IpcModeState::new());
            terminal::init_terminal_state(app.handle());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
}

/// Builds the native application menu for the baseline shell and forwards
/// menu activations to the WebView as `menu:action` events.
#[cfg(all(feature = "baseline", not(feature = "daemon-enhanced")))]
fn setup_baseline_menu(handle: &tauri::AppHandle) -> tauri::Result<()> {
    let new_window = MenuItemBuilder::with_id("menu:file:new_window", "New Window")
        .handler({
            let handle = handle.clone();
            move |_item, _event| {
                let _ = handle.emit(
                    "menu:action",
                    json!({ "id": "menu:file:new_window", "action": "new_window" }),
                );
            }
        })
        .build(handle)?;

    let open = MenuItemBuilder::with_id("menu:file:open", "Open…")
        .handler({
            let handle = handle.clone();
            move |_item, _event| {
                let _ = handle.emit(
                    "menu:action",
                    json!({ "id": "menu:file:open", "action": "open" }),
                );
            }
        })
        .build(handle)?;

    let separator = PredefinedMenuItem::separator(handle)?;
    let quit = PredefinedMenuItem::quit(handle, None)?;

    let file_menu = Submenu::new(handle, "File", true)?;
    file_menu.append(&new_window)?;
    file_menu.append(&open)?;
    file_menu.append(&separator)?;
    file_menu.append(&quit)?;

    let menu = Menu::new(handle)?;
    menu.append(&file_menu)?;

    handle.set_menu(menu)?;
    Ok(())
}

/// Emits `pane:mount` events for each shell pane so the frontend can hook
/// into baseline three-pane layout mounting.
#[cfg(all(feature = "baseline", not(feature = "daemon-enhanced")))]
fn setup_pane_mount_hooks(handle: &tauri::AppHandle) -> tauri::Result<()> {
    for pane in ["editor", "side-panel", "terminal"] {
        handle.emit("pane:mount", json!({ "pane": pane }))?;
    }
    Ok(())
}

fn main() {
    let app = build_app();

    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--benchmark-mode") {
        app.run(|_app_handle, event| {
            if let tauri::RunEvent::Ready = event {
                println!("MW_DX_READY");
                std::process::exit(0);
            }
        });
        return;
    }

    app.run(|_app_handle, event| {
        if let tauri::RunEvent::ExitRequested { api, .. } = event {
            api.prevent_exit();
        }
    });
}
