#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
const APP_ID: &str = "dev.covo.lab.tauri";
mod bench;
#[path = "../../native/notice.rs"]
mod notice;
use serde_json::json;
use std::{sync::Mutex, time::Instant};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager, WebviewWindow,
};
use windows::UI::Notifications::ToastNotification;

struct Run {
    mode: String,
    start: Instant,
    active: Mutex<Vec<ToastNotification>>,
}
fn restore(win: &WebviewWindow, room: usize) {
    let _ = win.show();
    let _ = win.unminimize();
    let _ = win.set_focus();
    if room > 0 {
        let _ = win.eval(format!("window.openLabRoom({room})"));
    }
}
#[tauri::command]
fn lab_ready(
    window: WebviewWindow,
    state: tauri::State<'_, Run>,
    events: u32,
    tabs: u32,
) -> String {
    let elapsed = state.start.elapsed().as_millis();
    let mode = state.mode.clone();
    if mode == "bench" {
        bench::begin(elapsed);
        return mode;
    }
    if mode == "manual" {
        restore(&window, 0);
    } else {
        let app = window.app_handle().clone();
        let mode = mode.clone();
        std::thread::spawn(move || {
            if mode == "check" {
                let _ = window.destroy();
                for _ in 0..100 {
                    if app.get_webview_window("main").is_none() {
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(20));
                }
            }
            let renderer_closed = app.get_webview_window("main").is_none();
            let snapshot =
                notice::probe(&mode).unwrap_or_else(|e| json!({"ok":false,"error":e.to_string()}));
            let ok = (mode != "check" || renderer_closed)
                && snapshot["ok"] == true
                && events == 50
                && tabs == 9;
            let result = json!({"rendererClosed":renderer_closed,"events":events,"tabs":tabs,"rendered_ms":elapsed,"history":snapshot,"ok":ok});
            let path = std::env::temp_dir().join(format!(
                "covo-tauri-{}-{}.json",
                mode,
                std::process::id()
            ));
            let written = std::fs::write(path, result.to_string()).is_ok();
            app.exit(if ok && written { 0 } else { 1 });
        });
    }
    mode
}

#[tauri::command]
fn lab_notice(window: WebviewWindow, state: tauri::State<'_, Run>) -> Result<(), String> {
    let toast = notice::show("D", false, move || restore(&window, 2)).map_err(|e| e.to_string())?;
    let mut active = state.active.lock().unwrap();
    active.clear();
    active.push(toast);
    Ok(())
}
#[tauri::command]
fn lab_read() -> Result<(), String> {
    notice::remove("D").map_err(|e| e.to_string())
}
fn main() {
    let start = Instant::now();
    let mode = match std::env::args().nth(1).as_deref() {
        Some("--lab-bench") => "bench",
        Some("--lab-check") => "check",
        Some("--lab-restart") => "restart",
        _ => "manual",
    };
    tauri::Builder::default()
        .manage(Run {
            mode: mode.to_owned(),
            start,
            active: Mutex::new(Vec::new()),
        })
        .invoke_handler(tauri::generate_handler![
            lab_ready,
            lab_notice,
            lab_read,
            bench::lab_phase
        ])
        .setup(|app| {
            let quit = MenuItem::with_id(app, "quit", "テスト終了", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&quit])?;
            TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("Covo Tauri Lab")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| {
                    if event.id.as_ref() == "quit" {
                        let _ = notice::clear();
                        app.exit(0)
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        if let Some(win) = tray.app_handle().get_webview_window("main") {
                            restore(&win, 0)
                        }
                    }
                })
                .build(app)?;
            Ok(())
        })
        .on_window_event(|win, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = win.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("lab")
        .run(move |_, event| {
            if let tauri::RunEvent::ExitRequested {
                api, code: None, ..
            } = event
            {
                if mode == "check" {
                    api.prevent_exit()
                }
            }
        });
}
