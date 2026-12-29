#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod notice;
use serde_json::{json, Value};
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
    if mode == "manual" {
        restore(&window, 0);
    } else {
        let app = window.app_handle().clone();
        let mode = mode.clone();
        std::thread::spawn(move || {
            let check = || -> windows::core::Result<Value> {
                use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};
                unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
                let before = notice::history()?;
                if mode == "restart" {
                    notice::clear()?;
                    let after = notice::wait(&[])?;
                    return Ok(
                        json!({"before":before,"after":after,"ok":before==["D"] && after.is_empty()}),
                    );
                }
                notice::clear()?;
                let _a = notice::show("A", true, || {})?;
                let _b = notice::show("B", true, || {})?;
                let _d = notice::show("D", true, || {})?;
                let sent = notice::wait(&["A", "B", "D"])?;
                notice::remove("B")?;
                let removed = notice::wait(&["A", "D"])?;
                notice::remove("A")?;
                let read = notice::wait(&["D"])?;
                Ok(
                    json!({"sent":sent,"removed":removed,"read":read,"ok":sent==["A","B","D"] && removed==["A","D"] && read==["D"]}),
                )
            };
            let snapshot = check().unwrap_or_else(|e| json!({"ok":false,"error":e.to_string()}));
            let ok = snapshot["ok"] == true && events == 50 && tabs == 9;
            let result = json!({"events":events,"tabs":tabs,"rendered_ms":elapsed,"history":snapshot,"ok":ok});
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
        .invoke_handler(tauri::generate_handler![lab_ready, lab_notice, lab_read])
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
        .run(tauri::generate_context!())
        .expect("lab");
}
