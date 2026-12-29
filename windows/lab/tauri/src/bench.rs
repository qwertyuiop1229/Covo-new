use serde_json::{json, Value};
use std::{
    fs,
    sync::{LazyLock, Mutex},
};
use tauri::{Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

static STATS: LazyLock<Mutex<Value>> = LazyLock::new(|| Mutex::new(json!({})));
pub fn begin(ms: u128) {
    STATS.lock().unwrap()["internalMs"] = json!(ms);
}
fn save(stage: &str) -> std::io::Result<()> {
    let mut data = STATS.lock().unwrap();
    data["stage"] = json!(stage);
    let report = std::env::temp_dir().join(format!("covo-tauri-bench-{}.json", std::process::id()));
    fs::write(report, data.to_string())
}
fn phase(win: &WebviewWindow, step: &str, value: f64) -> tauri::Result<()> {
    match step {
        "frames" => {
            STATS.lock().unwrap()["p95FrameMs"] = json!(value);
            return Ok(());
        }
        "overlay" => {
            let overlay = WebviewWindowBuilder::new(
                win.app_handle(),
                "preview",
                WebviewUrl::App("overlay.html".into()),
            )
            .title("Covo Tauri Lab Preview")
            .inner_size(320., 150.)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .visible(false)
            .focused(false)
            .focusable(false)
            .build()?;
            overlay.set_ignore_cursor_events(true)?;
            use windows::Win32::UI::WindowsAndMessaging::{
                GetForegroundWindow, ShowWindow, SW_SHOWNOACTIVATE,
            };
            let hwnd = overlay.hwnd()?;
            // Never activate the preview over the foreground application.
            unsafe {
                let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            }
            let mut stats = STATS.lock().unwrap();
            stats["top"] = json!(overlay.is_always_on_top()?);
            stats["passive"] = json!(unsafe { GetForegroundWindow() != hwnd });
            stats["displays"] = json!(overlay.available_monitors()?.len());
        }
        "interact" => {
            if let Some(w) = win.get_webview_window("preview") {
                w.hide()?;
                w.set_focusable(true)?;
                w.set_ignore_cursor_events(false)?;
                w.set_ignore_cursor_events(true)?;
                w.set_focusable(false)?;
                w.destroy()?;
                STATS.lock().unwrap()["toggled"] = json!(true);
            }
        }
        "tray" => win.hide()?,
        "wake" => {
            use windows::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_SHOWNOACTIVATE};
            win.set_ignore_cursor_events(true)?;
            unsafe {
                let _ = ShowWindow(win.hwnd()?, SW_SHOWNOACTIVATE);
            }
        }
        "finish" => {
            STATS.lock().unwrap()["wakeMs"] = json!(value);
            let mut s = STATS.lock().unwrap();
            s["ok"] = json!(
                s["passive"] == true
                    && s["top"] == true
                    && s["toggled"] == true
                    && s["p95FrameMs"].is_number()
            );
        }
        _ => (),
    }
    Ok(())
}
#[tauri::command]
pub async fn lab_phase(window: WebviewWindow, step: String, value: f64) -> Result<(), String> {
    if window.state::<crate::Run>().mode != "bench" {
        return Err("not a bench".to_owned());
    }
    phase(&window, &step, value).map_err(|e| e.to_string())?;
    if step != "frames" {
        save(&step).map_err(|e| e.to_string())?;
    }
    if step == "finish" {
        window.app_handle().exit(0)
    }
    Ok(())
}
